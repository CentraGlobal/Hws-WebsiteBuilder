/// <reference types="@cloudflare/workers-types" />
import {stepResponse} from '../chat-transport.ts';
import {captureSchema,visualMessage,type Capture} from '../visual-context.ts';

// These binding schemas have Chat Completions output with tool-call IDs.
// The search API also lists models using Responses or legacy tool formats.
type ChatModel = {[K in keyof AiModels]: AiModels[K]['postProcessedOutputs'] extends ChatCompletionsOutput ? K : never}[keyof AiModels];
const supported = new Set<string>([
  '@cf/moonshotai/kimi-k2.5','@cf/moonshotai/kimi-k2.6','@cf/moonshotai/kimi-k2.7-code',
  '@cf/zai-org/glm-4.7-flash','@cf/zai-org/glm-5.2','@cf/zai-org/glm-5.3','@cf/zai-org/glm-5.3-flash',
  '@cf/deepseek-ai/deepseek-v4-flash-0731','@cf/deepseek-ai/deepseek-v4-pro-0813',
  '@cf/google/gemma-4-26b-a4b-it','@cf/nvidia/nemotron-3-120b-a12b','@cf/qwen/qwen3.8-27b',
] satisfies ChatModel[]);

export type NativeEnv={AI?:Pick<Ai,'models'|'run'>; AI_GATEWAY_ID?:string; AI_MODE?:string};
const gateway='hws-site-builder-staging';
const enabled=(value:unknown)=>value===true||value==='true';
type Model={id:string;label:string;provider:string;vision:boolean;contextTokens?:number;outputTokens:number};
// Cache data, never a request-bound promise, a binding or a user's messages.
const cache=new WeakMap<NonNullable<NativeEnv['AI']>,{expires:number;models:Model[]}>();

export async function nativeCatalog(env:NativeEnv){
  const ai=env.AI;
  if(!ai||typeof ai.run!=='function'||env.AI_GATEWAY_ID!==gateway||
    !['workers-ai-catalog','workers-ai'].includes(env.AI_MODE??''))throw Error('Workers AI non configuré');
  const previous=cache.get(ai);
  if(previous&&previous.expires>Date.now())return previous.models;
  const models=new Map<string,Model>();
  const pageSize=100;
  for(let page=1;page<=10;page++){
    const rows=await ai.models({source:1,task:'Text Generation',page,per_page:pageSize});
    if(!Array.isArray(rows))throw Error('Catalogue Workers AI invalide');
    for(const row of rows){
      if(!supported.has(row.name)||row.task?.name!=='Text Generation'||row.source!==1)continue;
      const info=new Map((row.properties??[]).map(p=>[p.property_id,p.value]));
      if(!enabled(info.get('function_calling'))||enabled(info.get('deprecated')))continue;
      const [,provider,label]=row.name.split('/');
      const context=Number(info.get('context_window'));
      const max=Number(info.get('max_output_tokens'));
      models.set(row.name,{id:row.name,label,provider,vision:enabled(info.get('vision')),
        contextTokens:Number.isSafeInteger(context)&&context>0?context:undefined,
        outputTokens:Number.isSafeInteger(max)&&max>0?Math.min(8192,max):8192});
    }
    if(rows.length<pageSize){
      const result=[...models.values()].sort((a,b)=>a.id.localeCompare(b.id));
      if(result.length)cache.set(ai,{expires:Date.now()+15*60000,models:result});
      return result;
    }
  }
  throw Error('Pagination Workers AI incomplète');
}

type Step={model:string;messages:unknown[];tools:unknown[];stream:boolean;captures?:Capture[]};
const reject=(reason:string,status:number)=>Response.json({reason},{status});

export async function nativeStep(env:NativeEnv,input:Step,signal:AbortSignal){
  // Recheck at execution time as an alarm may outlive the deployment that queued it.
  if(env.AI_MODE!=='workers-ai'||!env.AI||env.AI_GATEWAY_ID!==gateway)return reject('access_denied',403);
  const ai=env.AI;
  const selected=(await nativeCatalog(env)).find(m=>m.id===input.model);
  if(!selected)return reject('model_unavailable',422);
  const messages=[...input.messages];
  if(input.captures?.length){
    if(!selected.vision)return reject('vision_unavailable',422);
    messages.push(visualMessage(captureSchema.array().max(4).parse(input.captures)));
  }
  return stepResponse(async abort=>{
    const response=await ai.run(selected.id,{
      messages,tools:input.tools,stream:input.stream,max_tokens:selected.outputTokens,
    },{signal:abort,returnRawResponse:true,gateway:{id:gateway,collectLog:false,skipCache:true,retries:{maxAttempts:1}}});
    if(!(response instanceof Response))throw Error('Réponse Workers AI invalide');
    return response;
  },signal);
}
