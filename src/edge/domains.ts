/// <reference types="@cloudflare/workers-types" />
import {z} from 'zod';
import {HttpError} from './http.ts';
import type {Domain} from '../site/domains.ts';

export type DomainEnv={HWS_CUSTOM_ZONE?:string;HWS_CUSTOM_TOKEN?:string;HWS_CNAME_TARGET?:string;HWS_RESERVED_HOSTS?:string[]};
const hostname=z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,63}$/);
const command=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('add'),host:hostname}),
  z.strictObject({action:z.enum(['check','remove']),proof:z.uuid()}),
]);
type State=Domain & {external?:string};
type Target={project:string;scope:string;channel:string};
const binding=z.strictObject({project:z.uuid(),scope:z.string().regex(/^[a-f0-9]{64}$/),channel:z.uuid(),proof:z.uuid()});
const unavailable=()=>new HttpError(503,'Le service de domaines est momentanément indisponible.');
const conflict=()=>new HttpError(409,'Domaine indisponible ou état modifié. Actualisez les versions.');
const key=(host:string)=>`customer-domains/${host}`;
export function acceptsHost(env:DomainEnv,host:string){
  return !!env.HWS_CNAME_TARGET&&!!env.HWS_CUSTOM_TOKEN&&/^[0-9a-f]{32}$/.test(env.HWS_CUSTOM_ZONE??'')&&
    !!env.HWS_RESERVED_HOSTS?.length&&hostname.safeParse(host).success&&
    ![...env.HWS_RESERVED_HOSTS,'workers.dev','pages.dev','localhost','local','internal','invalid','test'].some(h=>h===host||host.endsWith('.'+h));
}
export async function mappedHost(bucket:R2Bucket,host:string){
  const record=await bucket.get(key(host));return record?binding.parse(await record.json()):null;
}
async function dns(host:string,type:'TXT'|'CNAME',expected:string,transport:typeof fetch){
  const response=await transport(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`,{headers:{accept:'application/dns-json'},redirect:'error',signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw unavailable();
  const data=z.object({Status:z.number(),Answer:z.array(z.object({name:z.string(),type:z.number(),data:z.string()})).optional()}).parse(await response.json());
  return data.Status===0&&data.Answer?.some(a=>a.type===(type==='TXT'?16:5)&&a.name.toLowerCase().replace(/\.$/,'')===host&&
    (type==='TXT'?a.data.replace(/^"|"$/g,''):a.data.toLowerCase().replace(/\.$/,''))===expected);
}
export async function manageDomain(env:DomainEnv,bucket:R2Bucket,kv:DurableObjectStorage['kv'],target:Target,value:unknown,allowed:()=>boolean,transport:typeof fetch=fetch){
  const slot=`domain:${target.project}`;
  let current=kv.get<State>(slot);
  const view=(s?:State)=>s?{host:s.host,target:s.target,status:s.status,proof:s.proof,records:s.records}:null;
  if(!allowed())throw new HttpError(403,'Accès au domaine refusé.');
  if(value===undefined)return view(current);
  const input=command.parse(value);
  if(input.action==='add'){
    if(current||!acceptsHost(env,input.host))throw conflict();
    current={host:input.host,status:'dns',proof:crypto.randomUUID(),target:hostname.parse(env.HWS_CNAME_TARGET)};
    kv.put(slot,current);return view(current);
  }
  if(!current||current.proof!==input.proof||!acceptsHost(env,current.host))throw conflict();
  const s=current;
  const guard=()=>{if(!allowed()||kv.get<State>(slot)?.proof!==s.proof)throw conflict();};
  const api=async(method:string,body?:object)=>{
    guard();
    const suffix=s.external?'/'+z.uuid().parse(s.external):'';
    const response=await transport(`https://api.cloudflare.com/client/v4/zones/${env.HWS_CUSTOM_ZONE}/custom_hostnames${suffix}`,{method,redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Authorization:`Bearer ${env.HWS_CUSTOM_TOKEN}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
    if(!response.ok)throw unavailable();
    const data=z.object({success:z.literal(true),result:z.unknown()}).parse(await response.json());
    return data.result;
  };
  const owner=binding.parse({...target,proof:s.proof});
  const route=await mappedHost(bucket,s.host);
  const ours=route&&route.project===target.project&&route.scope===target.scope&&route.channel===target.channel&&route.proof===s.proof;
  if(input.action==='remove'){
    if(route&&!ours&&s.external)throw conflict();
    guard();s.status='removing';kv.put(slot,s);
    // The project no longer authorizes serving this hostname, even on API failure.
    if(ours)await bucket.delete(key(s.host));
    if(s.external)await api('DELETE');
    guard();kv.delete(slot);return null;
  }
  if(s.status==='removing'||route&&!ours)throw conflict();
  if(!await dns('_hws.'+s.host,'TXT',s.proof,transport)||!await dns(s.host,'CNAME',s.target,transport)){
    guard();s.status='dns';kv.put(slot,s);throw new HttpError(409,'Les deux enregistrements DNS ne sont pas encore confirmés.');
  }
  const result=z.object({id:z.uuid(),hostname:z.literal(s.host),status:z.string(),ssl:z.object({status:z.string(),validation_records:z.array(z.object({txt_name:z.string().optional(),txt_value:z.string().optional()})).optional()}),
    ownership_verification:z.object({name:z.string(),value:z.string()}).optional()}).parse(await (s.external?api('GET'):api('POST',{hostname:s.host,ssl:{method:'txt',type:'dv',settings:{min_tls_version:'1.2'}}})));
  if(s.external&&s.external!==result.id)throw conflict();
  guard();s.external=result.id;s.status='pending';
  s.records=[...(result.ownership_verification?[result.ownership_verification]:[]),...(result.ssl.validation_records??[]).flatMap(r=>r.txt_name&&r.txt_value?[{name:r.txt_name,value:r.txt_value}]:[])];
  kv.put(slot,s);guard();
  if(result.status==='active'&&result.ssl.status==='active'){
    if(!ours&&!await bucket.put(key(s.host),JSON.stringify(owner),{onlyIf:{etagDoesNotMatch:'*'}}))throw conflict();
    guard();s.status='active';kv.put(slot,s);
  }
  return view(s);
}
