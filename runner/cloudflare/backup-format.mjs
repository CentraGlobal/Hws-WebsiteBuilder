import {Buffer} from 'node:buffer';
import {createHash,hkdfSync} from 'node:crypto';
import {z} from 'zod';
import {agentIds,artifactVersion,automationModelId,conversationMessage,workspacePath} from '../../src/site/automation.ts';
import {assetPath} from '../sandbox/assets.mjs';

export const digest=data=>createHash('sha256').update(data).digest('hex');
const hash=z.string().regex(/^[a-f0-9]{64}$/),integer=z.int().nonnegative();
export const owner=z.strictObject({scope:hash,id:z.uuid()});
export const point=owner.extend({snapshot:z.uuid()});
export const maxPart=12_400_000,maxParts=768,maxTotal=256_000_000;
export const slot=z.union([z.literal('manifest'),z.int().min(0).lt(maxParts)]);
export const prefix=p=>`v1/${p.scope}/${p.id}/${p.snapshot}/`;
export const nameOf=(p,index)=>prefix(point.parse(p))+slot.parse(index)+'.bin';
export function keyFor(secret,path){
  if(typeof secret!=='string'||!/^[a-f0-9]{64}$/.test(secret)||/^([a-f0-9])\1+$/.test(secret))throw Error('Vault key unavailable');
  return hkdfSync('sha256',Buffer.from(secret,'hex'),'hws-vault-v1',path,32);
}
export const tables={
  messages:conversationMessage,
  receipts:z.strictObject({id:z.uuid(),digest:hash}),
  project_briefs:z.strictObject({seq:z.int().positive(),prompt:z.string().max(24000),legacy:z.int().min(0).max(1)}),
  memory_passages:z.strictObject({seq:z.int().positive(),part:z.int().positive(),text:z.string().max(1000),
    kind:z.enum(['unclassified','persistent','task','decision','superseded','cancelled']),priority:integer.max(1),archived:integer.max(1),changed_by:integer.nullable()}),
};
const media=z.object({hash,bytes:z.int().positive().max(4000000),binary:z.literal(true).optional(),type:z.string().max(80).optional(),
  width:integer.optional(),height:integer.optional(),credit:z.object({source:z.string().max(400),license:z.enum(['cc0','pdm']),author:z.string().max(120)}).optional()});
const files=z.array(z.tuple([z.string().refine(p=>workspacePath(p)&&!/[?#]/.test(p)),z.union([z.string().max(90000),media])])).max(200)
  .refine(rows=>new Set(rows.map(([p])=>p)).size===rows.length&&rows.reduce((n,[,v])=>n+(v.bytes??0),0)<=12000000);
// Explicit projection: do not copy authentication, pending tool calls, temporary
// URLs, private system instructions, repository permissions or approval flags.
export const project=z.object({scope:hash,id:z.uuid(),version:integer,turn:integer,conversationSize:integer,model:automationModelId,
  agent:z.enum(agentIds),directory:z.string().max(120).regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/).optional(),
  previousRevision:integer.optional(),versions:z.array(artifactVersion).max(6),selected:z.uuid().optional(),
  imagesAdded:z.boolean().optional(),guideVersion:hash.optional(),
}).refine(s=>!s.selected||s.versions.some(v=>v.rid===s.selected&&v.revision<=s.version));
export const documents=z.strictObject({state:project,files,previous:z.object({files,directory:project.shape.directory}).nullable()});
const kind=z.enum(['documents',...Object.keys(tables),'object']);
export const manifest=point.extend({format:z.literal(1),at:integer,revision:integer,
  parts:z.array(z.strictObject({kind,object:z.string().max(100).optional(),size:z.int().positive().max(maxPart),sha256:hash})).min(1).max(maxParts)});

// The recovery process derives this list independently. No untrusted path is
// ever used as a destination on the operator's filesystem.
export function objects({state,files,previous}){
  const result=new Map();
  for(const [,file] of [...files,...(previous?.files??[])])if(typeof file!=='string'){
    const path=`media/${file.hash}`;
    if(result.has(path)&&result.get(path).size!==file.bytes)throw Error('Inconsistent media');
    result.set(path,{size:file.bytes,sha256:file.hash});
  }
  for(const version of state.versions){
    const path=`versions/${version.rid}`;
    if(result.has(path))throw Error('Duplicate version');
    result.set(path,{version});
    result.set(`${path}.json`,{index:true});
    for(const width of [390,1440])result.set(`${path}.${width}`,{capture:true});
  }
  return result;
}

export function checkObject(spec,data,expectedIndex){
  if(!spec||!data.length||data.length>maxPart)throw Error('Invalid object');
  if(spec.sha256&&(data.length!==spec.size||digest(data)!==spec.sha256))throw Error('Invalid media');
  if(spec.capture&&(data.length>1350000||data[0]!==255||data[1]!==216||data[2]!==255))throw Error('Invalid proof');
  if(spec.index&&(!expectedIndex||digest(data)!==expectedIndex))throw Error('Invalid version index');
  if(!spec.version)return;
  const start=data.readUInt32BE(0)+4;
  if(start>400000||data.length-start!==spec.version.bytes)throw Error('Invalid bundle');
  const {rid,entries}=JSON.parse(data.subarray(4,start).toString());
  if(rid!==spec.version.rid||!Array.isArray(entries)||entries.length!==spec.version.files)throw Error('Invalid bundle index');
  let offset=0;const seen=new Set();
  for(const e of entries){
    if(!assetPath(e.path)||seen.has(e.path)||offset!==e.offset||!Number.isSafeInteger(e.size)||e.size<0||e.size>4000000||
      digest(data.subarray(start+offset,start+offset+e.size))!==e.digest)throw Error('Invalid bundle entry');
    seen.add(e.path);offset+=e.size;
  }
  if(offset!==spec.version.bytes||!seen.has('index.html'))throw Error('Incomplete bundle');
  return digest(JSON.stringify({entries,start}));
}
