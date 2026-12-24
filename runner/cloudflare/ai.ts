/// <reference types="@cloudflare/workers-types" />
import {requestStep,stepResponse} from '../chat-transport.ts';
import {freeGlmId} from '../../src/site/automation.ts';
import {captureSchema} from '../visual-context.ts';
import {inventory,gateway,type CatalogEnv} from './catalog.ts';
import {gatewayInput,gatewayOutput,type Step} from './gateway-adapters.ts';

export type NativeEnv=CatalogEnv;
export const nativeCatalog=inventory;
const reject=(reason:string,status:number)=>Response.json({reason},{status});

// Fixed preproduction check: no project context and no executable tool calls.
export async function checkFreeGlm(env:NativeEnv){
  try {
    const reply=await requestStep(signal=>nativeStep(env,{
      model:freeGlmId,stream:true,
      messages:[{role:'user',content:'For a fictional website, return only the HTML heading <h1>Riad Test</h1>. No tools.'}],
      tools:[{type:'function',function:{name:'check_heading',description:'Check a heading',parameters:{type:'object',properties:{}}}}],
    },signal),AbortSignal.timeout(24000));
    return {status:200,verified:reply.content?.includes('<h1>Riad Test</h1>')===true&&!reply.tool_calls?.length};
  }catch(e){
    const status=e instanceof Error&&'status' in e&&typeof e.status==='number'?e.status:503;
    return {status,verified:false};
  }
}

export async function nativeStep(env:NativeEnv,input:Step,signal:AbortSignal){
  // An alarm may outlive an approval or a configuration change. Never trust the UI or a queued model.
  if(env.AI_MODE!=='workers-ai'||!env.AI||env.AI_GATEWAY_ID!==gateway)return reject('access_denied',403);
  const ai=env.AI;
  const selected=(await inventory(env)).models.find(m=>m.id===input.model);
  if(!selected?.transport||selected.unavailableReason)return reject('model_unavailable',422);
  if(!selected.id.startsWith('@cf/')&&!env.HWS_EXTERNAL_MODELS?.includes(selected.id))return reject('access_denied',403);
  if(input.captures?.length){
    if(!selected.vision)return reject('vision_unavailable',422);
    captureSchema.array().max(4).parse(input.captures);
  }
  const body=gatewayInput(selected,input);
  if(selected.id===freeGlmId){
    // Constrain OpenRouter routing independently of the Gateway spending policy.
    body.provider={allow_fallbacks:false,require_parameters:true,data_collection:'deny',max_price:{prompt:0,completion:0,request:0}};
    body.reasoning={effort:'low',exclude:true};
  }
  const options={id:gateway,collectLog:false,skipCache:true,retries:{maxAttempts:1 as const}};
  return stepResponse(async abort=>{
    const response=selected.transport==='byok'
      ?await ai.gateway(gateway).run({provider:selected.provider,endpoint:'v1/chat/completions',headers:{'Content-Type':'application/json'},
        query:{...body,model:selected.id.slice(selected.provider.length+1)}},{signal:abort,gateway:options})
      :await ai.run(selected.id,body,{signal:abort,returnRawResponse:true,gateway:options});
    if(!(response instanceof Response))throw Error('Réponse Workers AI invalide');
    return gatewayOutput(selected,response);
  },signal);
}
