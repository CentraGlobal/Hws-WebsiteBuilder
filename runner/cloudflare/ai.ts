/// <reference types="@cloudflare/workers-types" />
import {z} from 'zod';
import {stepResponse} from '../chat-transport.ts';
import {captureSchema} from '../visual-context.ts';
import {inventory,gatewayFor,identifier,type CatalogEnv} from './catalog.ts';
import {gatewayInput,gatewayOutput,type Step} from './gateway-adapters.ts';
import {readBytes} from '../../src/edge/http.ts';

export type NativeEnv=CatalogEnv;
export const nativeCatalog=inventory;
const reject=(reason:string,status:number)=>Response.json({reason},{status});
const caps={compare:512,planning:2048,advice:2048,audit:3072,review:4096,write:8192};
const fail=(reason='count_unavailable')=>Object.assign(Error('Preflight unavailable'),{reason});

// Prepare ONCE. The same provider, model, instructions, tools and visual inputs
// are reused after the wallet transaction. No client-supplied endpoint or fallback.
export async function prepareStep(env:NativeEnv,input:Step,phase:keyof typeof caps,signal:AbortSignal){
  const ai=env.AI,gateway=gatewayFor(env);
  if(!ai||env.AI_MODE!=='workers-ai'||env.AI_GATEWAY_ID!==gateway||!identifier.test(input.model)||!env.HWS_EXTERNAL_MODELS?.includes(input.model))throw fail('access_denied');
  const selected=(await inventory(env,fetch,true)).models.find(m=>m.id===input.model);
  if(!selected||selected.unavailableReason)throw fail('model_unavailable');
  if(input.captures?.length){
    if(!selected.vision)throw fail('vision_unavailable');
    captureSchema.array().max(4).parse(input.captures);
  }
  const provider=selected.provider,openai=provider==='openai',limit=env.HWS_MODEL_LIMITS?.[input.model];
  const output=Math.min(selected.outputTokens,caps[phase],input.outputLimit??8192);
  const body=gatewayInput({...selected,outputTokens:output},{...input,stream:false});
  const options={id:gateway,collectLog:false,skipCache:true,retries:{maxAttempts:1 as const}};
  const headers:Record<string,string>={'Content-Type':'application/json'};
  if(!openai)headers['anthropic-version']='2023-06-01';
  const model=input.model.slice(provider.length+1);
  const endpoint=openai?'v1/responses':'v1/messages';
  const run=(path:string,query:Record<string,unknown>,abort:AbortSignal)=>ai.gateway(gateway).run({provider,endpoint:path,headers,query:{...query,model}},{signal:abort,gateway:options});
  const generate=(transport=signal)=>stepResponse(async abort=>{
    const response=env.HWS_METERED==='1'?await run(endpoint,body,abort):await ai.run(input.model,body,{signal:abort,returnRawResponse:true,gateway:options});
    if(!(response instanceof Response))throw Error('Invalid response');
    return gatewayOutput(selected,response);
  },transport);
  if(env.HWS_METERED!=='1')return {generate};
  if(!limit||!Object.hasOwn(caps,phase)||!Number.isSafeInteger(output)||output<=0)throw fail();
  let count:number;
  try{
    signal.throwIfAborted();
    const query=openai?{instructions:body.instructions,input:body.input,tools:body.tools}:{system:body.system,messages:body.messages,tools:body.tools};
    const res=await run(openai?'v1/responses/input_tokens':'v1/messages/count_tokens',query,AbortSignal.any([signal,AbortSignal.timeout(15000)]));
    if(!res.ok){await res.body?.cancel();throw fail();}
    const raw=JSON.parse(new TextDecoder().decode(await readBytes(res,16384)));
    if(raw.error||openai&&raw.object!=='response.input_tokens')throw fail();
    count=z.int().positive().max(2000000).parse(raw.input_tokens);
  }catch{signal.throwIfAborted();throw fail();}
  if(count>limit.maxInput||count+output>selected.contextTokens!)throw Object.assign(fail('context_limit'),{status:413});
  return {generate,estimate:{input:Math.min(limit.maxInput,Math.ceil(count*1.05)),output}};
}

export async function nativeStep(env:NativeEnv,input:Step,signal:AbortSignal){
  // Metered calls can only be dispatched by CloudProject after a reservation.
  if(env.HWS_METERED==='1')return reject('access_denied',403);
  try{return (await prepareStep(env,input,'write',signal)).generate();}
  catch(error){const reason=(error as {reason?:string}).reason??'catalog_timeout';return reject(reason,reason==='access_denied'?403:422);}
}
