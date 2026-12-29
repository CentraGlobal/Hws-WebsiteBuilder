/// <reference types="@cloudflare/workers-types" />
import {z} from 'zod';
export type Model={id:string;label:string;provider:'openai'|'anthropic';task:string;vision:boolean;contextTokens?:number;outputTokens:number;
  transport:'responses'|'messages';unavailableReason?:string;toolSupport?:'declared'|'unverified'};
export type CatalogEnv={AI?:Pick<Ai,'run'|'gateway'>;AI_GATEWAY_ID?:string;AI_MODE?:string;HWS_EXTERNAL_MODELS?:string[];
  HWS_METERED?:string;HWS_MODEL_LIMITS?:Record<string,{maxInput:number;maxOutput:number}>};
export const gateway='hws-site-builder-staging';
export const gatewayFor=(env:CatalogEnv)=>env.HWS_METERED==='1'?'hws-site-builder-production':gateway;
export const identifier=/^(openai|anthropic)\/[a-z0-9][a-z0-9_.:+-]{0,199}$/;
const record=z.object({model_id:z.string(),name:z.string().nullish(),task:z.string().nullish(),modality:z.string().nullish(),
  request_formats:z.array(z.string()).nullish(),metadata:z.record(z.string(),z.unknown()).nullish(),context_length:z.unknown().optional(),max_output_tokens:z.unknown().optional(),deprecated:z.unknown().optional()});
const positive=(n:unknown)=>Number.isSafeInteger(Number(n))&&Number(n)>0?Number(n):undefined;
const pageSchema=z.object({success:z.literal(true),result:z.array(z.unknown()).max(100),result_info:z.object({page:z.int().positive(),total_count:z.int().min(0).max(1000)})});
export async function gatewayModels(fetcher:typeof fetch=fetch){
  const signal=AbortSignal.timeout(10000),models:Model[]=[],seen=new Set<string>();
  let total:number|undefined;
  for(let page=1;page<=10;page++){
    const response=await fetcher(`https://api.cloudflare.com/client/v4/ai/catalog/models?page=${page}&per_page=100`,{redirect:'error',signal});
    if(!response.ok){await response.body?.cancel();throw Error('Catalogue indisponible');}
    const {result,result_info:info}=pageSchema.parse(await response.json());total??=info.total_count;
    if(info.page!==page||total!==info.total_count||(!result.length&&seen.size<total))throw Error('Catalogue incomplet');
    for(const raw of result){
      const row=record.parse(raw),id=row.model_id;
      if(seen.has(id))throw Error('Doublon');seen.add(id);
      if(!identifier.test(id)||!['Text Generation','text-generation'].includes(row.modality??row.task??'')||/^(true|1|yes)$/i.test(String(row.deprecated)))continue;
      const provider=id.startsWith('openai/')?'openai':'anthropic';
      if(!row.request_formats?.includes(provider==='openai'?'responses':'anthropic-messages'))continue;
      const meta=Object.fromEntries(Object.entries(row.metadata??{}).map(([k,v])=>[k.toLowerCase().replace(/[_ -]/g,''),String(v)]));
      const tools=meta.toolcalling??meta.functioncalling??meta.tools??meta.tooluse??'';
      if(/^(no|false|unsupported|not supported)\b/i.test(tools)||/deprecated|removed/i.test(meta.status))continue;
      models.push({id,provider,label:(row.name?.trim()||id).slice(0,140),task:'Génération de texte',transport:provider==='openai'?'responses':'messages',
        contextTokens:positive(row.context_length),outputTokens:Math.min(8192,positive(row.max_output_tokens)??8192),
        vision:/\bimages?\b/i.test(meta.inputmodalities)||/^(yes|true)$/i.test(meta.vision),toolSupport:tools?'declared':'unverified'});
    }
    if(seen.size===total)return models;
  }
  throw Error('Catalogue incomplet');
}
const cache=new WeakMap<object,{expires:number;models:Model[]}>();
export async function inventory(env:CatalogEnv,fetcher:typeof fetch=fetch,useCache=false){
  const ai=env.AI;
  if(!ai||env.AI_GATEWAY_ID!==gatewayFor(env)||!['workers-ai-catalog','workers-ai'].includes(env.AI_MODE??''))throw Error('Passerelle non configurée');
  let data=cache.get(ai);
  if(!useCache||!data||data.expires<=Date.now()){
    const models=await gatewayModels(fetcher).catch(async()=>{await new Promise(r=>setTimeout(r,350));return gatewayModels(fetcher);});
    data={models,expires:Date.now()+900000};cache.set(ai,data);
  }
  const allowed=new Set(env.HWS_EXTERNAL_MODELS??[]);
  const models=data.models.filter(m=>env.AI_MODE==='workers-ai-catalog'||allowed.has(m.id)).map(m=>{
    if(env.HWS_METERED!=='1')return m;
    const limit=env.HWS_MODEL_LIMITS?.[m.id];
    if(!limit||!positive(limit.maxInput)||!positive(limit.maxOutput)||!m.contextTokens||typeof ai.gateway!=='function')return {...m,unavailableReason:'Modèle non configuré.'};
    return {...m,outputTokens:Math.min(m.outputTokens,limit.maxOutput)};
  });
  return {models:models.sort((a,b)=>a.id.localeCompare(b.id)),catalogStatus:'complete' as const};
}
