import {Buffer} from 'node:buffer';
import {createHash,randomBytes} from 'node:crypto';
import {assetPath,mime,resolveAsset} from '../sandbox/assets.mjs';
import {scopedAsset} from '../scoped-asset.mjs';
import {artifactVersion} from '../../src/site/automation.ts';
import {HttpError,imageType} from '../../src/edge/http.ts';
import {normalizedImage,journey,proof} from '../kit-contract.mjs';
import {mediaIssue} from './media.mjs';
import {ReferenceFailure} from './reference.mjs';

const digest=data=>createHash('sha256').update(data).digest('hex');
const root=s=>`sites/${s.scope}/${s.id}/`;
const release=(s,id)=>`${root(s)}versions/${id}`;
const media=(s,id)=>`${root(s)}media/${id}`;
const binary=(data,type='application/octet-stream')=>new Response(data,{headers:{'Content-Type':type,'Cache-Control':'no-store'}});
const missing=()=>new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
export async function saveImage(bucket,s,files,path,result){
  normalizedImage.parse(result);
  const data=Buffer.from(result.data,'base64');
  if(imageType(data)!==mime(path)||data.toString('base64')!==result.data)throw new HttpError(415,'Invalid image');
  const stored=await saveMedia(bucket,s,files,data);
  return {...stored,width:result.width,height:result.height};
}
export async function saveBinary(bucket,s,files,path,{type,body}){
  const expected=mime(path);
  const signatures={'font/woff':'774f4646','font/woff2':'774f4632','font/ttf':'00010000','video/webm':'1a45dfa3'};
  if(type==='application/font-woff')type='font/woff';
  const valid=type==='video/mp4'?body.toString('ascii',4,8)==='ftyp'&&/^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(body.toString('ascii',8,12)):
    body.subarray(0,4).toString('hex')===signatures[type];
  if(type!==expected||!valid||body.length<32)throw new HttpError(415,'Invalid media');
  return {...await saveMedia(bucket,s,files,body),binary:true,type};
}
async function saveMedia(bucket,s,files,data){
  if(data.length>4000000||files.reduce((n,[,value])=>n+(value.bytes??0),0)+data.length>12000000)throw new HttpError(413,'Media limit');
  const hash=digest(data);
  await bucket.put(media(s,hash),data);
  return {bytes:data.length,hash};
}
export async function sourceFiles(bucket,s,files){
  const out=[];
  for(const [path,value] of files){
    if(typeof value==='string')out.push([path,value]);
    else {
      const object=await bucket.get(media(s,value.hash));
      if(!object)throw Error('Missing media');
      const data=Buffer.from(await object.arrayBuffer());
      if(digest(data)!==value.hash)throw Error('Media mismatch');
      out.push([path,{base64:data.toString('base64')}]);
    }
  }
  return out;
}
export async function imageResponse(bucket,s,value){
  const object=await bucket.get(media(s,value.hash));
  return object?binary(object.body):missing();
}

function pack(rid,assets){
  if(!Array.isArray(assets)||!assets.length||assets.length>600)throw Error('Invalid export');
  const paths=new Set(),entries=[],files=[];let bytes=0;
  for(const item of assets){
    if(!Array.isArray(item)||item.length!==2)throw Error('Invalid asset');
    const [path,body]=item;
    if(!assetPath(path)||paths.has(path)||typeof body!=='string')throw Error('Invalid asset');
    const data=Buffer.from(body,'base64');
    if(data.toString('base64')!==body||data.length>4000000||bytes+data.length>12000000)throw Error('Invalid size');
    entries.push({path,size:data.length,offset:bytes,digest:digest(data)});
    files.push(data);bytes+=data.length;paths.add(path);
  }
  if(!paths.has('index.html'))throw Error('Missing entry');
  const header=Buffer.from(JSON.stringify({rid,entries}));
  if(header.length>399996)throw Error('Manifest too large');
  const size=Buffer.alloc(4);size.writeUInt32BE(header.length);
  return {index:{entries,start:4+header.length},bytes,body:Buffer.concat([size,header,...files])};
}
// The same evidence is required for a new candidate and for a later read-only
// audit of a manually built export. Basic preview checks alone are insufficient.
export function auditIssues(report,mission){
  const issues=[],views=report.views??[];
  if(report.errors.length||report.overflow||!report.text.trim())issues.push(`${report.width}px: check page content, errors and overflow`);
  for(const width of report.width===390?[320,375,390,430,768]:[1024,1366,1440,1920]){
    if(!views.some(v=>v.width===width&&v.path===report.path))issues.push(`Missing viewport evidence ${width}`);
  }
  for(const view of views)for(const item of view.issues)issues.push(`${view.path} ${view.width}px: ${item}`);
  for(const lang of mission.languages){
    if(!views.some(v=>v.width===report.width&&(v.lang.toLowerCase()===lang.toLowerCase()||v.lang.toLowerCase().startsWith(lang.toLowerCase()+'-'))))issues.push(`No rendered ${lang} page at ${report.width}px`);
  }
  return issues;
}
export async function compile({bucket,task,s,files,directory,progress,guard,expectMedia=false,mission}){
  const started=Date.now();
  const input=await sourceFiles(bucket,s,files);guard();
  const compiled=await task({task:'compile',files:input,output:directory,diagnostics:true});guard();
  if(typeof compiled?.problem==='string')throw new ReferenceFailure('Build diagnostic (untrusted): '+compiled.problem.slice(0,1500));
  const {assets}=compiled;
  const rid=crypto.randomUUID();
  const bundle=pack(rid,assets),checks=[],captures=[],reports=[];
  const key=release(s,rid);
  for(const width of [390,1440]){
    progress(width);
    let baseline;
    if(mission&&s.selected){
      const prior=await bucket.get(`${release(s,s.selected)}.${width}`);guard();
      if(prior&&prior.size<=1350000)baseline=Buffer.from(await prior.arrayBuffer()).toString('base64');
    }
    const {report,capture}=await inspect(task,assets,{width,route:'/',actions:[]},mission?{routes:mission.routes,consent:true,baseline}:undefined);guard();
    reports.push(report);
    checks.push({width,title:report.title,lang:report.lang,h1:report.h1,overflow:false});
    captures.push({source:'preview',revision:s.version,width,jpeg:capture});
  }
  const issues=reports.flatMap(report=>{
    const issue=mediaIssue(report,expectMedia);
    return issue?[`${report.width}px: ${issue}`]:[];
  });
  if(issues.length)throw Object.assign(new ReferenceFailure(issues.join(' ').slice(0,235)),{reports,media:true});
  for(const report of reports){
    if(!mission){
      if(report.errors.length||report.overflow||!report.text.trim())issues.push(`${report.width}px: check page content, errors and overflow`);
      continue;
    }
    const views=report.views??[];
    if(report.change&&(report.change.meanDelta>20||report.change.regions.some(delta=>delta>45))){
      views[0]?.warnings.push(`Large visual difference vs last preview: RGB mean ${report.change.meanDelta}, regions ${report.change.regions.join(', ')}`);
    }
    issues.push(...auditIssues(report,mission));
  }
  if(issues.length)throw Object.assign(new ReferenceFailure(issues.join(' ').slice(0,235)),{reports});
  const meta=artifactVersion.parse({rid,checks,revision:s.version,files:assets.length,bytes:bundle.bytes,
    duration:Date.now()-started,createdAt:new Date().toISOString()});
  // No selected version changes until the entire immutable bundle is readable.
  await bucket.put(key,bundle.body);
  await bucket.put(key+'.json',JSON.stringify(bundle.index));
  for(const c of captures)await bucket.put(`${key}.${c.width}`,Buffer.from(c.jpeg,'base64'));
  guard();
  return {meta,captures,reports};
}
async function inspect(task,assets,options,audit){
  const {report,capture}=proof.parse(await task({task:'browser',assets,...journey.parse(options),audit}));
  if(report.width!==options.width||report.actions!==options.actions.length||imageType(Buffer.from(capture,'base64'))!=='image/jpeg')throw Error('Invalid proof');
  return {report,capture};
}

// Interactions run against immutable, hash-checked bytes, not the draft or a public URL.
export async function inspectSelected(bucket,s,options,task,audit){
  const version=s.versions.find(v=>v.rid===s.selected&&v.revision===s.version);
  if(!version)throw Error('Build this revision first');
  const object=await bucket.get(release(s,version.rid));
  if(!object||object.size>12400000)throw Error('Missing export');
  const body=Buffer.from(await object.arrayBuffer()),start=4+body.readUInt32BE(0);
  if(start>400000||body.length-start!==version.bytes)throw Error('Invalid length');
  const {rid,entries}=JSON.parse(body.subarray(4,start).toString());
  if(rid!==version.rid||entries.length!==version.files)throw Error('Invalid index');
  let cursor=0;
  const assets=entries.map(({path,size,offset,digest:expected})=>{
    if(offset!==cursor||!Number.isSafeInteger(size)||size<0||size>4000000||!assetPath(path))throw Error('Invalid entry');
    const bytes=body.subarray(start+offset,start+offset+size);
    if(bytes.length!==size||digest(bytes)!==expected)throw Error('Asset mismatch');
    cursor+=size;return [path,bytes.toString('base64')];
  });
  if(cursor!==version.bytes)throw Error('Incomplete export');
  return inspect(task,assets,options,audit);
}
export async function download(bucket,s,op){
  const [kind,rid,width]=op.split('/');
  if(!s.versions.some(v=>v.rid===rid))return missing();
  const object=await bucket.get(release(s,rid)+(kind==='proofs'?`.${width}`:''));
  return object?binary(object.body):missing();
}
export function newTicket(){return {key:randomBytes(24).toString('hex'),expires:Date.now()+1800000};}
export function prefix(id,ticket){return `/__hws_preview/${id}/${ticket.key}/`;}
// One immutable release index per live CloudProject. Share simultaneous reads,
// never the ticket, response headers or file bodies.
export function previewIndex(){
  let current;
  return async (bucket,key)=>{
    if(current?.key===key)return current.pending;
    const pending=(async()=>{
      const manifest=await bucket.get(key+'.json');
      if(!manifest)return null;
      const {entries,start}=await manifest.json();
      return {index:new Map(entries.map(row=>[row.path,row])),start};
    })();
    current={key,pending};
    let result;
    try{return result=await pending;}
    finally{if(!result&&current?.pending===pending)current=undefined;}
  };
}
export async function servePreview(req,bucket,s,id,origin,loadIndex=previewIndex()){
  if(!s?.selected||!s.ticket||s.ticket.expires<=Date.now())return missing();
  const path=new URL(req.url).pathname,base=prefix(id,s.ticket);
  if(!path.startsWith(base))return missing();
  const key=release(s,s.selected),manifest=await loadIndex(bucket,key);
  if(!manifest)return missing();
  const {index,start}=manifest;
  const file=resolveAsset(index,path.slice(base.length-1));
  if(!file)return missing();
  const entry=index.get(file),type=mime(file);
  const source=origin+base;
  const headers={'Content-Type':type,'Content-Security-Policy':`sandbox allow-scripts; default-src 'none'; script-src ${source} 'unsafe-inline'; style-src ${source} 'unsafe-inline'; img-src ${source} data:; media-src ${source}; font-src ${source} data:; connect-src ${source}; base-uri 'none'; form-action 'none'; worker-src 'none'`,
    'Referrer-Policy':'no-referrer','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*','X-Robots-Tag':'noindex, nofollow'};
  if(type.startsWith('text/'))headers['Content-Type']=type+'; charset=utf-8';
  if(type.startsWith('video/'))headers['Accept-Ranges']='bytes';
  if(req.method==='HEAD'||!entry.size)return new Response(null,{headers});
  const object=await bucket.get(key,{range:{offset:start+entry.offset,length:entry.size}});
  if(!object)return missing();
  const data=Buffer.from(await object.arrayBuffer());
  if(digest(data)!==entry.digest)return missing();
  const range=type.startsWith('video/')&&req.headers.get('range')?.match(/^bytes=(\d{1,10})-(\d{0,10})$/);
  if(range){
    const first=Number(range[1]),last=Math.min(data.length-1,Number(range[2]||data.length-1));
    if(first>last)return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${data.length}`}});
    return new Response(data.subarray(first,last+1),{status:206,headers:{...headers,'Content-Range':`bytes ${first}-${last}/${data.length}`}});
  }
  return new Response(scopedAsset(data,type,base,index),{headers});
}
