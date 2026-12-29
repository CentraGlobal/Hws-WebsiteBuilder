/// <reference types="@cloudflare/workers-types" />
import {z} from 'zod';
import {measurement,pendingCharges,reconcile} from './metering.ts';
import {HttpError} from './http.ts';
import {status,wallet} from './commerce.ts';

type KV=DurableObjectStorage['kv'];
export type OpsEnv=import('./domains.ts').DomainEnv & {HWS_METER_POLICY?:string;HWS_SUPPORT?:{resolveEditor:(context:string,project:string)=>Promise<string|null>;list:(cursor:string)=>Promise<{id:string;email:string}[]>;send:(workspace:string,type:string,operator:boolean)=>Promise<boolean>}};
export const workspace=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const eventSchema=z.strictObject({id:z.uuid(),project:z.uuid(),kind:z.enum(['ready','paused','failed','online','publication_failed','backup_failed','billing','email_failed']),reason:z.string().regex(/^[a-z_]{1,40}$/).optional()});
type Event=z.infer<typeof eventSchema> & {at:number;resolved?:number};
const action=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('suspend')}),z.strictObject({action:z.literal('resume')}),
  z.strictObject({action:z.literal('limit'),units:z.int().min(0).max(1000000)}),
  z.strictObject({action:z.literal('credit'),units:z.int().min(1).max(1000)}),
  z.strictObject({action:z.literal('resolve'),id:z.uuid()}),
  z.strictObject({action:z.literal('reconcile'),id:z.uuid(),outcome:z.union([measurement,z.literal('refused')])}),
]);
export const intervention=z.strictObject({actor:z.email(),requestId:z.uuid(),version:z.int().nonnegative(),change:action});
export const suspended=(kv:KV)=>kv.get('ops:suspended')===true;
export const events=(kv:KV)=>kv.get<Event[]>('ops:events')??[];
const version=(kv:KV)=>kv.get<number>('ops:version')??0;
type Audit={actor:string;requestId:string;change:z.infer<typeof action>;at:number};
const audit=(kv:KV)=>kv.get<Audit[]>('ops:audit')??[];
export function recordEvent(kv:KV,data:unknown){
  const event=eventSchema.parse(data),prior=events(kv);
  if(prior.some(e=>e.id===event.id))return false;
  kv.put('ops:events',[{...event,at:Date.now()},...prior].slice(0,100));return true;
}
export function overview(kv:KV,now:number){
  const projects=kv.get<{id:string;archived:boolean;automation?:{name:string}}[]>('projects')??[];
  return {version:version(kv),suspended:suspended(kv),access:status(kv,true,now,false),wallet:wallet(kv,now),
    limit:kv.get<number>('meter:limit'),totals:kv.get<{credits:number;microUSD:number}>('meter:totals'),pending:pendingCharges(kv),events:events(kv),audit:audit(kv),
    projects:projects.map(p=>({id:p.id,name:p.automation?.name??'Projet',archived:p.archived,phase:kv.get<{phase:string}>(`deploy:${p.id}`)?.phase}))};
}
export function intervene(kv:KV,input:unknown,now:number){
  const {actor,requestId,version:expected,change}=intervention.parse(input);
  if(kv.get(`ops:done:${requestId}`))return;
  const conflict=()=>new HttpError(409,'Actualisez avant cette opération.');
  if(expected!==version(kv))throw conflict();
  switch(change.action){
    case 'suspend':case 'resume':kv.put('ops:suspended',change.action==='suspend');break;
    case 'limit':kv.put('meter:limit',change.units);break;
    case 'credit':{
      const packs=kv.get<{expiresAt:number|null}[]>('commerce:wallet')?.filter(p=>p.expiresAt===null||p.expiresAt>now)??[];
      if(packs.length>=128)throw conflict();
      kv.put('commerce:wallet',[...packs,{id:requestId,kind:'adjustment',balance:change.units,expiresAt:now+90*86400000}]);break;
    }
    case 'resolve':{
      const list=events(kv),row=list.find(e=>e.id===change.id);if(!row||row.resolved)throw conflict();
      row.resolved=now;kv.put('ops:events',list);break;
    }
    case 'reconcile':if(!reconcile(kv,change.id,change.outcome,now))throw conflict();break;
  }
  kv.put('ops:version',expected+1);kv.put(`ops:done:${requestId}`,true);
  const entry={actor,requestId,change,at:now};kv.put(`ops:audit:${expected+1}`,entry);kv.put('ops:audit',[entry,...audit(kv)].slice(0,50));
}
