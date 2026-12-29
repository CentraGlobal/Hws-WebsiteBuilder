/// <reference types="@cloudflare/workers-types" />
import {z} from 'zod';

export type Model = {
  id:string; label:string; provider:string; task:string; vision:boolean; contextTokens?:number; outputTokens:number;
  transport?:'chat'|'messages'|'responses'|'byok'; unavailableReason?:string; toolSupport?:'declared'|'unverified';
};
export type CatalogEnv = {
  AI?:Pick<Ai,'models'|'run'|'gateway'>; AI_GATEWAY_ID?:string; AI_MODE?:string;
  HWS_CHAT_SCHEMAS?:string[]; HWS_EXTERNAL_MODELS?:string[]; HWS_METERED?:string;HWS_MODEL_LIMITS?:Record<string,{maxInput:number;maxOutput:number}>;
};
export const gateway='hws-site-builder-staging';
export const gatewayFor=(env:CatalogEnv)=>env.HWS_METERED==='1'?'hws-site-builder-production':gateway;
const enabled=(value:unknown)=>value===true||value==='true';
const positive=(value:unknown)=>Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):undefined;
const specialized='Usage spécialisé : les agents ont besoin d’un modèle de texte.';
const noTools='Appels d’outils non pris en charge ou non déclarés.';
const identifier=/^(?:@cf\/)?[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.:+-]*$/i;
const classifier=(tags:string[])=>tags.some(t=>/^(moderation|classification|guardrails|content-filtering)$/i.test(t));

async function hosted(ai:NonNullable<CatalogEnv['AI']>,schemas:string[]){
  const models=new Map<string,Model>();
  for(let page=1;page<=10;page++){
    // Do not filter the upstream index by task: specialised models should be visible too.
    const rows=await ai.models({source:1,page,per_page:100});
    if(!Array.isArray(rows))throw Error('Invalid Workers AI catalogue');
    for(const row of rows){
      const id=row.name;
      if(row.source!==1||!id?.startsWith('@cf/')||!identifier.test(id)||id.length>220)continue;
      const info=new Map((row.properties??[]).map(p=>[p.property_id,p.value]));
      const task=row.task?.name||'Workers AI';
      const chat=schemas.includes(id)||info.get('request_format')==='chat-completions';
      const unavailableReason=enabled(info.get('deprecated'))?'Modèle obsolète.':
        task!=='Text Generation'||classifier(row.tags??[])?specialized:
        !enabled(info.get('function_calling'))?noTools:!chat?'Format des appels d’outils non vérifié.':undefined;
      const [,author,name]=id.split('/');
      models.set(id,{id,provider:author.slice(0,60),label:name.slice(0,140),task:task.slice(0,80),
        vision:enabled(info.get('vision')),toolSupport:enabled(info.get('function_calling'))?'declared':undefined,contextTokens:positive(info.get('context_window')),
        outputTokens:Math.min(8192,positive(info.get('max_output_tokens'))??8192),transport:'chat',unavailableReason});
    }
    if(rows.length<100)return [...models.values()];
  }
  throw Error('Workers AI pagination incomplete');
}

const record=z.object({model_id:z.string(),name:z.string().nullish(),task:z.string().nullish(),modality:z.string().nullish(),
  tags:z.array(z.string()).nullish(),request_formats:z.array(z.string()).nullish(),metadata:z.record(z.string(),z.unknown()).nullish(),
  context_length:z.unknown().optional(),max_output_tokens:z.unknown().optional(),deprecated:z.unknown().optional()});
const pageSchema=z.object({success:z.literal(true),result:z.array(z.unknown()).max(100),result_info:z.object({
  page:z.int().positive(),per_page:z.int().positive().max(100),total_count:z.int().min(0).max(1000)})});

function external(row:z.infer<typeof record>):Model|undefined{
  const id=row.model_id;
  // Hosted rows must come from the account binding. Never offer a programmable gateway route.
  if(id.length>220||!identifier.test(id)||/^(?:@|dynamic\/|workers-ai\/|openrouter\/|mistral\/)/i.test(id))return;
  const meta=Object.fromEntries(Object.entries(row.metadata??{}).map(([k,v])=>[k.toLowerCase().replace(/[_ -]/g,''),String(v)]));
  const tools=meta.toolcalling??meta.functioncalling??meta.tools??meta.tooluse??'';
  const declared=/^(yes|true|functions|responses api only)\b/i.test(tools);
  const formats=row.request_formats??[];
  const transport=formats.includes('chat-completions')&&!/responses (?:api )?only/i.test(tools)?'chat':
    formats.includes('responses')?'responses':formats.includes('anthropic-messages')?'messages':undefined;
  const unavailableReason=enabled(row.deprecated)||/deprecated|removed/i.test(meta.status)?'Modèle obsolète.':
    (row.modality!=='text-generation'&&row.task!=='Text Generation')||classifier(row.tags??[])?specialized:
    /^(no|false|unsupported|not supported)\b/i.test(tools)?noTools:
    !transport?'Format de conversation non pris en charge.':undefined;
  return {id,label:(row.name?.trim()||id).slice(0,140),provider:id.split('/')[0].slice(0,60),
    task:(row.task||row.modality||'AI Gateway').slice(0,80),transport,unavailableReason,toolSupport:declared?'declared':'unverified',
    vision:/\bimages?\b/i.test(meta.inputmodalities)||/^(yes|true)$/i.test(meta.vision),
    contextTokens:positive(row.context_length),outputTokens:Math.min(8192,positive(row.max_output_tokens)??8192)};
}

// Anonymous Cloudflare inventory only. No project data, account identifiers or credentials.
export async function gatewayModels(fetcher:typeof fetch=fetch){
  const signal=AbortSignal.timeout(10000);
  const models=new Map<string,Model>();
  const seen=new Set<string>();
  let total:number|undefined;
  for(let page=1;page<=10;page++){
    const response=await fetcher(`https://api.cloudflare.com/client/v4/ai/catalog/models?page=${page}&per_page=100`,{redirect:'error',signal});
    if(!response.ok){await response.body?.cancel();throw Error('Gateway catalogue unavailable');}
    const {result,result_info:info}=pageSchema.parse(await response.json());
    total??=info.total_count;
    if(info.page!==page||total!==info.total_count||(!result.length&&seen.size<total))throw Error('Invalid catalogue page');
    for(const raw of result){
      const parsed=record.parse(raw);
      if(seen.has(parsed.model_id))throw Error('Repeated catalogue entry');
      seen.add(parsed.model_id);
      const model=external(parsed);
      if(model)models.set(model.id,model);
    }
    if(seen.size===total)return [...models.values()];
  }
  throw Error('Gateway pagination incomplete');
}

type Inventory={models:Model[];catalogStatus:'complete'|'hosted-only'|'gateway-only'};
async function discoverGateway(fetcher:typeof fetch){
  // Retry discovery only. Discard any partial pagination; inference must never be replayed here.
  try{return await gatewayModels(fetcher);}
  catch{
    await new Promise(resolve=>setTimeout(resolve,350));
    return gatewayModels(fetcher).catch(()=>null);
  }
}
// Cache settled metadata only. Bindings, promises and request signals must not cross requests.
const cache=new WeakMap<NonNullable<CatalogEnv['AI']>,{expires:number;data:Inventory}>();
export async function inventory(env:CatalogEnv,fetcher:typeof fetch=fetch,usePartialCache=false):Promise<Inventory>{
  const ai=env.AI;
  if(!ai||typeof ai.run!=='function'||env.AI_GATEWAY_ID!==gatewayFor(env)||!['workers-ai-catalog','workers-ai'].includes(env.AI_MODE??''))throw Error('Workers AI non configuré');
  let data=cache.get(ai);
  // An explicit catalogue check must see recovery immediately, even in a warm Worker.
  if(!data||data.expires<=Date.now()||(!usePartialCache&&data.data.catalogStatus!=='complete')){
    const [native,publicRows]=await Promise.all([hosted(ai,env.HWS_CHAT_SCHEMAS??[]).catch(()=>null),discoverGateway(fetcher)]);
    if(!native&&!publicRows)throw Error('Catalogue indisponible');
    const catalogStatus=!native?'gateway-only':!publicRows?'hosted-only':'complete';
    data={expires:Date.now()+(catalogStatus==='complete'?900000:30000),data:{models:[...(native??[]),...(publicRows??[])],catalogStatus}};
    cache.set(ai,data);
  }
  const allowed=new Set(Array.isArray(env.HWS_EXTERNAL_MODELS)?env.HWS_EXTERNAL_MODELS:[]);
  const models=data.data.models.map(m=>{
    if(m.id.startsWith('@cf/')||m.unavailableReason||env.AI_MODE==='workers-ai-catalog'||allowed.has(m.id))return m;
    return {...m,unavailableReason:'Ce modèle externe n’est pas autorisé pour la génération.'};
  });
  // Provider-native, operator-configured Chat Completions with a default BYOK credential in Gateway.
  for(const id of allowed){
    if(!/^(?:mistral|openrouter)\/[a-z0-9][a-z0-9_.:+-]*(?:\/[a-z0-9][a-z0-9_.:+-]*)?$/i.test(id)||id.length>220)continue;
    models.push({id,provider:id.split('/')[0],label:id.slice(id.indexOf('/')+1,140),task:'Chat · clé fournisseur',vision:false,outputTokens:8192,transport:'byok',toolSupport:'unverified',
      unavailableReason:typeof ai.gateway==='function'?undefined:'Passerelle fournisseur indisponible.'});
  }
  const priced=env.HWS_METERED!=='1'?models:models.map(m=>{
    const limit=env.HWS_MODEL_LIMITS?.[m.id];
    if(!limit||!Number.isSafeInteger(limit.maxInput)||!Number.isSafeInteger(limit.maxOutput)||limit.maxOutput<=0||limit.maxOutput>8192||!m.contextTokens||m.contextTokens>limit.maxInput)return {...m,unavailableReason:'Tarification ou plafond de contexte indisponible.'};
    return {...m,outputTokens:Math.min(m.outputTokens,limit.maxOutput)};
  });
  return {models:priced.sort((a,b)=>a.id.localeCompare(b.id)),catalogStatus:data.data.catalogStatus};
}
