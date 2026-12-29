/// <reference types="@cloudflare/workers-types" />
import {z} from 'zod';
import {automationModelId} from '../site/automation.ts';
import {debit,settle} from './commerce.ts';
import type {UsageItem} from '../site/commerce.ts';

type KV=DurableObjectStorage['kv'];
const units=z.int().min(1).max(1000000);
// Prices in integer millionths of a dollar per 1,000 tokens. Never use browser prices.
const rate=z.strictObject({input:units,output:units,maxInput:z.int().min(1).max(2000000),maxOutput:z.int().min(1).max(8192)});
const policy=z.strictObject({daily:units,mission:units,microUSDPerCredit:units,rates:z.record(automationModelId,rate)});
export type Policy=z.infer<typeof policy>;
export const chargeRequest=z.strictObject({project:z.uuid(),run:z.uuid(),step:z.uuid(),model:automationModelId,
  estimate:z.strictObject({input:z.int().positive().max(2000000),output:z.int().positive().max(8192)})});
type Request=z.infer<typeof chargeRequest>;
export const measurement=z.strictObject({input:z.int().nonnegative().max(2000000),output:z.int().nonnegative().max(1000000)}).refine(v=>v.input+v.output>0);
export const finishRequest=chargeRequest.extend({outcome:z.union([measurement,z.literal('refused'),z.literal('uncertain')])});
type Entry=UsageItem & Request & {rate:z.infer<typeof rate>;scale:number;day:number;cost?:number;uncertain?:boolean};
const date=(at:number)=>Math.floor(at/86400000);
const pendingKey='meter:pending';
const key=(id:string)=>`commerce:usage:${id}`;
const ids=(kv:KV)=>kv.get<string[]>(pendingKey)??[];
const cost=(r:Entry['rate'],input:number,output:number)=>Math.ceil((r.input*input+r.output*output)/1000);
export function parsePolicy(raw?:string){
  try{
    const p=policy.parse(JSON.parse(raw??''));
    const rates=Object.values(p.rates);
    if(!rates.length||rates.length>100||p.mission>p.daily||rates.some(r=>Math.ceil(cost(r,r.maxInput,r.maxOutput)/p.microUSDPerCredit)>Math.min(p.mission,1000)))return;
    return p;
  }catch{return;}
}
export function budget(kv:KV,p:Policy,now:number){
  const cap=kv.get<number>('meter:limit');
  return {daily:Math.min(cap??p.daily,p.daily),mission:p.mission,used:kv.get<number>(`meter:day:${date(now)}`)??0,pending:ids(kv).length};
}
// All writes in this module run inside the owning ProjectDirectory transaction.
export function hold(kv:KV,p:Policy,request:Request,now:number){
  const r=p.rates[request.model],limits=budget(kv,p,now);
  if(!r||kv.get(key(request.step)))return 'blocked';
  const pending=ids(kv);
  if(pending.length>=8||pending.some(id=>{
    const row=kv.get<Entry>(key(id));return !row||row.uncertain||now-row.at>=15*60000;
  }))return 'reconcile';
  const estimate=request.estimate;
  if(!estimate||estimate.output>r.maxOutput||estimate.input>r.maxInput)return 'blocked';
  const reserve=Math.ceil(cost(r,estimate.input,estimate.output)/p.microUSDPerCredit);
  if(reserve<=0||reserve>1000)return 'blocked';
  const runKey=`meter:run:${request.run}`,spent=kv.get<number>(runKey)??0;
  if(limits.used+reserve>limits.daily||spent+reserve>p.mission)return 'limit';
  debit(kv,request.step,reserve,request.model,now);
  kv.put(key(request.step),{...kv.get<Entry>(key(request.step)),...request,rate:r,scale:p.microUSDPerCredit,day:date(now)});
  kv.put(runKey,spent+reserve);kv.put(`meter:day:${date(now)}`,limits.used+reserve);
  kv.put(pendingKey,[...pending,request.step]);return 'approved';
}
export function complete(kv:KV,input:z.infer<typeof finishRequest>,now:number,manual=false){
  const row=kv.get<Entry>(key(input.step));
  if(!row||row.project!==input.project||row.run!==input.run||row.model!==input.model)return false;
  if(row.state!=='pending')return true;
  const usage=input.outcome;
  if(usage==='uncertain'||typeof usage==='object'&&(usage.input>row.rate.maxInput||usage.output>row.rate.maxOutput||!manual&&cost(row.rate,usage.input,usage.output)>row.units*row.scale)){
    kv.put(key(row.id),{...row,uncertain:true});return false;
  }
  const amount=usage==='refused'?0:cost(row.rate,usage.input,usage.output);
  const actual=Math.min(row.units,Math.ceil(amount/row.scale));
  settle(kv,row.id,actual>0,now,actual);
  kv.put(key(row.id),{...kv.get<Entry>(key(row.id)),...(typeof usage==='object'?usage:{}),cost:amount,uncertain:false});
  for(const counter of [`meter:day:${row.day}`,`meter:run:${row.run}`])kv.put(counter,(kv.get<number>(counter)??row.units)-row.units+actual);
  kv.put(pendingKey,ids(kv).filter(id=>id!==row.id));
  const totals=kv.get<{credits:number;microUSD:number}>('meter:totals')??{credits:0,microUSD:0};
  kv.put('meter:totals',{credits:totals.credits+actual,microUSD:totals.microUSD+amount});return true;
}
export function pendingCharges(kv:KV){return ids(kv).map(id=>{
  const {project,model,units,at,uncertain}=kv.get<Entry>(key(id))!;return {id,project,model,units,at,uncertain:!!uncertain};
});}
export function reconcile(kv:KV,id:string,outcome:'refused'|z.infer<typeof measurement>,now:number){
  const row=kv.get<Entry>(key(id));
  if(!row||row.state!=='pending'||now-row.at<15*60000)return false;
  return complete(kv,{project:row.project,run:row.run,step:id,model:row.model,estimate:row.estimate,outcome},now,true);
}
