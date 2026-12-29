/// <reference types="@cloudflare/workers-types" />
import {z} from 'zod';
import {artifactVersion, publicationIssue, workspacePath, type ArtifactVersion, type AutomationSnapshot, type HostingStatus, type PublicationDecision} from '../site/automation.ts';
import {HttpError,readBytes} from './http.ts';
import type {AgentRuntime} from './automation';

const types:Record<string,string>={html:'text/html',htm:'text/html',css:'text/css',js:'text/javascript',mjs:'text/javascript',json:'application/json',xml:'application/xml',txt:'text/plain',
  png:'image/png',avif:'image/avif',jpeg:'image/jpeg',jpg:'image/jpeg',svg:'image/svg+xml',webp:'image/webp',gif:'image/gif',ico:'image/x-icon',woff:'font/woff',woff2:'font/woff2',ttf:'font/ttf',
  webmanifest:'application/manifest+json',webm:'video/webm',mp4:'video/mp4',pdf:'application/pdf'};
const mime=(path:string)=>{const ext=path.split('.').at(-1)!.toLowerCase();return Object.hasOwn(types,ext)?types[ext]:undefined;};
const pathOk=(path:string)=>workspacePath(path)&&!!mime(path)&&!/[?#]/.test(path)&&!path.split('/').some(part=>part.startsWith('.'));
const entry=z.strictObject({path:z.string().refine(pathOk),offset:z.number().int().nonnegative(),size:z.number().int().min(0).max(4_000_000),digest:z.string().regex(/^[a-f0-9]{64}$/)});
const manifest=z.strictObject({rid:z.uuid(),entries:z.array(entry).min(1).max(600)});
const headSchema=z.strictObject({scope:z.string(),project:z.uuid(),generation:z.number().int(),current:z.uuid().optional(),history:z.array(artifactVersion).max(6)});
type Head=z.infer<typeof headSchema>;
export type Channel={scope:string;project:string;host:string;origin:string};
const base=(host:string)=>`agent-sites/${host}`;
const pointer=(host:string)=>`${base(host)}/head`;
const bundle=(host:string,rid:string)=>`${base(host)}/${rid}`;
const conflict=()=>new HttpError(409,'La version en ligne a changé. Actualisez avant de confirmer.');
const digest=async(data:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(data))),n=>n.toString(16).padStart(2,'0')).join('');

export async function checkPackage(data:Uint8Array,version:ArtifactVersion) {
  const invalid=()=>new HttpError(422,'Version refusée : manifeste, taille ou intégrité invalide.');
  if(data.length<5) throw invalid();
  const start=4+new DataView(data.buffer,data.byteOffset,4).getUint32(0);
  if(start>400000||start+version.bytes!==data.length) throw invalid();
  let index:z.infer<typeof manifest>;
  try {index=manifest.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(4,start))));}catch {throw invalid();}
  if(index.rid!==version.rid||index.entries.length!==version.files) throw invalid();
  let cursor=0;const seen=new Set<string>();
  for(const file of index.entries) {
    if(seen.has(file.path)||file.offset!==cursor||cursor+file.size>version.bytes||file.path==='index.html'&&!file.size) throw invalid();
    seen.add(file.path);
    if(await digest(data.subarray(start+cursor,start+cursor+file.size))!==file.digest) throw invalid();
    cursor+=file.size;
  }
  if(cursor!==version.bytes||!seen.has('index.html')) throw invalid();
  return {index,content:data.subarray(start)};
}

async function load(bucket:R2Bucket,c:Channel) {
  const object=await bucket.get(pointer(c.host));
  const head:Head=object?headSchema.parse(await object.json()):{scope:c.scope,project:c.project,generation:0,history:[]};
  if(head.scope!==c.scope||head.project!==c.project) throw new HttpError(403,'Canal non autorisé.');
  return {head,etag:object?.etag};
}
export async function hostingStatus(bucket:R2Bucket,c:Channel,canPublish:boolean):Promise<HostingStatus> {
  const {head}=await load(bucket,c);
  return {canPublish,generation:head.generation,current:head.current,history:head.history,...(head.current?{url:c.origin+'/'}:{})};
}

export function checkedVersion(snap:AutomationSnapshot,rid:string,requireReview:boolean) {
  const issue=publicationIssue(snap,rid,requireReview);
  if(issue)throw new HttpError(422,issue);
  return snap.versions!.find(v=>v.rid===rid)!;
}

type Probe={path:string;digest:string};
export type Verification={previous:Head;homepage:string;resources?:Probe[]};
// Bound public probes independently of the uploaded manifest. Check each
// category before filling remaining slots with other scripts and styles.
function probes(entries:z.infer<typeof entry>[]){
  const files=entries.filter(e=>e.path!=='index.html'&&/\.(?:html?|css|m?js)$/i.test(e.path));
  const selected=new Set<z.infer<typeof entry>>();
  for(const pattern of [/\.css$/i,/\.m?js$/i,/\.html?$/i]){
    const file=files.find(f=>pattern.test(f.path));if(file)selected.add(file);
  }
  return [...new Set([...selected,...files])].slice(0,8).map(({path,digest})=>({path,digest}));
}
// Also used by the alarm after a restart between the pointer write and the public GET.
export async function verifyActivation(bucket:R2Bucket,c:Channel,rid:string,{previous,homepage,resources=[]}:Verification,authorized:()=>boolean,onFailure?:()=>void) {
  const {head,etag}=await load(bucket,c);
  if(!etag||head.current!==rid||head.generation!==previous.generation-1)throw conflict();
  try {
    if(!authorized())throw conflict();
    const local=new URL(c.origin).hostname.endsWith('.localhost');
    const signal=AbortSignal.timeout(25000);
    for(const file of [{path:'',digest:homepage},...resources]){
      if(!authorized()||file.path&&!pathOk(file.path))throw conflict();
      const request=new Request(c.origin+'/'+file.path.split('/').map(encodeURIComponent).join('/'),{redirect:'error',signal,headers:{'Cache-Control':'no-cache'}});
      const check=local?await deliverSite(bucket,request,c.host,async scope=>scope===c.scope&&authorized(),true):await fetch(request);
      const type=check.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      if(check.status!==200||check.headers.get('X-HWS-Release')!==rid||type!==mime(file.path||'index.html')||
        await digest(await readBytes(check,4000000))!==file.digest||!authorized())throw conflict();
    }
  } catch {
    onFailure?.();
    // Never undo someone else's newer release during a failed health check.
    if(!await bucket.put(pointer(c.host),JSON.stringify(previous),{onlyIf:{etagMatches:etag}}))throw conflict();
    throw new HttpError(502,'Vérification de la page en ligne impossible. L’état précédent a été rétabli.');
  }
  const status=await hostingStatus(bucket,c,true);
  if(status.current!==rid||status.generation!==head.generation)throw conflict();
  return status;
}

/** Upload once, then atomically switch the channel. An interrupted transfer cannot replace an active release. */
export async function changeHosting(bucket:R2Bucket,c:Channel,agent:AgentRuntime,input:PublicationDecision,authorized:()=>boolean,beforeSwitch?:(value:Verification)=>void,onFailure?:()=>void) {
  const {head,etag}=await load(bucket,c);
  const previous={...head,generation:head.generation+2};
  const local=new URL(c.origin).hostname.endsWith('.localhost');
  let homepage:string|undefined,resources:Probe[]=[];
  const {action,rid}=input;
  if(input.generation!==head.generation) throw conflict();
  if(action==='offline') {
    if(head.current!==rid) throw conflict();
    delete head.current;
  } else {
    const key=bundle(c.host,rid);
    if(action==='publish') {
      const snap=await agent.snapshot(c.project);
      if((!local||snap.repository)&&snap.repository!=='synced')throw new HttpError(409,'La synchronisation du dépôt privé doit être terminée avant le déploiement.');
      const version=checkedVersion(snap,rid,!local);
      const {index,content}=await checkPackage(await agent.artifact(c.project,rid),version);
      homepage=index.entries.find(file=>file.path==='index.html')!.digest;
      resources=probes(index.entries);
      const checksum=await digest(content);
      const saved=await bucket.put(key,content,{onlyIf:{etagDoesNotMatch:'*'},customMetadata:{checksum}});
      if(!saved && (await bucket.head(key))?.customMetadata?.checksum!==checksum) throw conflict();
      const encoded=JSON.stringify(index);
      const stored=await bucket.put(key+'.json',encoded,{onlyIf:{etagDoesNotMatch:'*'}});
      if(!stored && await (await bucket.get(key+'.json'))?.text()!==encoded) throw conflict();
      const latest=await agent.snapshot(c.project);
      if(checkedVersion(latest,rid,!local).revision!==version.revision||latest.repository!==snap.repository)throw conflict();
      head.history=[version,...head.history.filter(v=>v.rid!==rid)].slice(0,6);
    } else {
      const version=head.history.find(row=>row.rid===rid);
      const table=version&&await bucket.get(key+'.json');
      if(!version||!table||!await bucket.head(key)) throw new HttpError(404,'Version de restauration introuvable.');
      const index=manifest.parse(await table.json());
      homepage=index.entries.find(file=>file.path==='index.html')?.digest;
      if(index.rid!==rid||!homepage||index.entries.length!==version.files)throw conflict();
      resources=probes(index.entries);
      head.history=[...head.history.filter(v=>v.rid===rid),...head.history.filter(v=>v.rid!==rid)];
    }
    head.current=rid;
  }
  if(!authorized()) throw new HttpError(403,'L’autorisation de diffusion a changé.');
  head.generation++;
  if(homepage)beforeSwitch?.({previous,homepage,resources});
  const switched=await bucket.put(pointer(c.host),JSON.stringify(head),{onlyIf:etag?{etagMatches:etag}:{etagDoesNotMatch:'*'}});
  if(!switched)throw conflict();
  if(homepage)return verifyActivation(bucket,c,rid,{previous,homepage,resources},authorized,onFailure);
  return hostingStatus(bucket,c,true);
}

export async function deliverSite(bucket:R2Bucket,request:Request,host:string,allowed:(scope:string,project:string)=>Promise<boolean>,local:boolean,expectedProject?:string) {
  const absent=()=>new Response('Page introuvable.',{status:404,headers:{'Cache-Control':'no-store'}});
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
  const record=await bucket.get(pointer(host));if(!record) return absent();
  const head=headSchema.parse(await record.json());
  if(!head.current||expectedProject&&head.project!==expectedProject||!await allowed(head.scope,head.project))return absent();
  const key=bundle(host,head.current);
  const table=await bucket.get(key+'.json');if(!table) return absent();
  const index=manifest.parse(await table.json());if(index.rid!==head.current) return absent();
  let path:string;
  try {path=decodeURIComponent(new URL(request.url).pathname.slice(1));}catch{return absent();}
  const candidates=!path||path.endsWith('/')?[path+'index.html']:[path,path+'.html',path+'/index.html'];
  const file=candidates.map(name=>index.entries.find(item=>item.path===name)).find(Boolean);
  if(!file) return absent();
  const headers=new Headers({'Content-Type':mime(file.path)!,'X-Content-Type-Options':'nosniff','Cache-Control':'no-cache','Referrer-Policy':'strict-origin-when-cross-origin',
    'Content-Security-Policy':"base-uri 'self'; frame-ancestors 'none'; object-src 'none'; worker-src 'none'",'ETag':`"${file.digest}"`});
  headers.set('X-HWS-Release',head.current);
  const type=mime(file.path)!;
  if(type.startsWith('text/'))headers.set('Content-Type',type+'; charset=utf-8');
  if(local) headers.set('X-Robots-Tag','noindex, nofollow');
  if(request.headers.get('If-None-Match')===headers.get('ETag'))return new Response(null,{status:304,headers});
  if(request.method==='HEAD'||!file.size)return new Response(null,{headers});
  const data=await bucket.get(key,{range:{offset:file.offset,length:file.size}});
  if(!data)return absent();
  const bytes=await readBytes(new Response(data.body),file.size);
  if(bytes.length!==file.size||await digest(bytes)!==file.digest)return absent();
  return new Response(new Uint8Array(bytes),{headers});
}
