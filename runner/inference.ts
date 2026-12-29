// Shared provider transport. Callers must authenticate the runner first.
// Only the Worker receives Cloudflare credentials. Never proxy arbitrary URLs or headers.
import { z } from 'zod';
import { accountCompletion, callable, studioCatalog, type GatewayEnv } from '../src/edge/gateway';
import { cloudflareChatCap } from '../src/edge/cloudflare-models';
import { HttpError, json, readJson } from '../src/edge/http';
import { automationModelId } from '../src/site/automation';
import { readWebContext, webEnabled, type WebEnv } from '../src/edge/web-reference';
import { webChoice } from '../src/site/web-reference';
import { stepResponse } from './chat-transport';
import { captureSchema,visualMessage } from './visual-context';
import {nativeCatalog,nativeStep,type NativeEnv} from './cloudflare/ai';
import {identifier} from './cloudflare/catalog';

type Env = GatewayEnv & WebEnv & NativeEnv & { LOCAL_INFERENCE_KEY?: string };
const requestBody = z.strictObject({
  model: automationModelId,
  stream:z.boolean().default(true),
  outputLimit:z.int().min(1).max(8192).optional(),
  messages: z.array(z.object({ role: z.enum(['user','system','assistant','tool']),content:z.string().nullable() }).passthrough()).min(1).max(180),
  captures:z.array(captureSchema).max(4).optional(),
  tools: z.array(z.object({ type: z.literal('function'), function: z.record(z.string(),z.unknown()) })).max(20),
});
async function models(env: Env) {
  const catalog = await studioCatalog(env);
  const items = await Promise.all(catalog.models.filter(item => item.available && item.build !== false).map(async item => {
    const model = await callable(env,item.id,true);
    // This adapter streams neither Responses nor Messages and never translates their tool IDs.
    if (model.remote && model.remote.transport !== 'chat') return null;
    if (!identifier.test(model.upstream)||!automationModelId.safeParse(model.upstream).success) return null;
    return { id:model.upstream, label:item.label, provider:item.provider || model.upstream.split('/')[0], vision:model.vision===true, alias:item.id,
      contextTokens:model.contextTokens??model.remote?.contextTokens,outputTokens:Math.min(model.buildTokenCap??8192,model.remote?.maxOutput??Infinity) };
  }));
  return items.filter(item => item !== null);
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (!env.LOCAL_INFERENCE_KEY || url.hostname !== '127.0.0.1' || request.headers.has('Origin') || request.headers.get('Authorization') !== `Bearer ${env.LOCAL_INFERENCE_KEY}`) return json({},403);
    return inferenceResponse(request,env);
  },
};

export async function inferenceResponse(request:Request,env:Env) {
    const url=new URL(request.url);
    let stage='catalog';
    try {
      if (url.pathname === '/features' && request.method === 'GET') return json({web:webEnabled(env,false)});
      if (url.pathname === '/read' && request.method === 'POST') {
        stage='web_reader';
        const {page} = z.strictObject({page:z.string().max(400)}).parse(await readJson(request,2048));
        const choice=webChoice.parse({mode:'reference',urls:[page]});
        try {return json(await readWebContext(env,choice,false));}
        catch(error) {
          if(error instanceof HttpError&&error.status===422)return json({},422);
          throw error;
        }
      }
      const native=env.AI_MODE==='workers-ai'||env.AI_MODE==='workers-ai-catalog';
      if (url.pathname === '/models' && request.method === 'GET') {
        if(native)return json(await nativeCatalog(env));
        return json((await models(env)).map(({alias: _,...model}) => model));
      }
      if (url.pathname !== '/step' || request.method !== 'POST') return json({},404);
      stage='invalid_request';
      const input = requestBody.parse(await readJson(request, 8_000_000));
      if(new TextEncoder().encode(JSON.stringify({messages:input.messages,tools:input.tools})).length>700_000)return json({reason:'context_limit'},413);
      stage='catalog';
      if(native)return await nativeStep(env,input,request.signal);
      const selected = (await models(env)).find(row => row.id === input.model);
      if (!selected) return json({reason:'model_unavailable'},422);
      const model = await callable(env,selected.alias,true);
      const messages:unknown[]=[...input.messages];
      if(input.captures?.length) {
        if(!model.vision)return json({reason:'vision_unavailable'},422);
        messages.push(visualMessage(input.captures));
      }
      const cap = model.buildTokenCap ?? 8192;
      const upstream = model.remote ? accountCompletion(env,model,[],cap,undefined,
        await cloudflareChatCap({account:env.AI_GATEWAY_ACCOUNT!,token:env.AI_GATEWAY_TOKEN!.trim()},model.upstream)) : {
        url:`https://gateway.ai.cloudflare.com/v1/${env.AI_GATEWAY_ACCOUNT}/${env.AI_GATEWAY_ID}/compat/chat/completions`,
        headers:{'Content-Type':'application/json','cf-aig-authorization':`Bearer ${env.AI_GATEWAY_TOKEN!.trim()}`,'cf-aig-skip-cache':'true','cf-aig-collect-log':'false'},
        body:{model:model.upstream,[model.tokenParameter]:cap},
      };
      stage='transport';
      const body=JSON.stringify({...upstream.body,messages,tools:input.tools,stream:input.stream});
      return stepResponse(signal=>fetch(upstream.url,{method:'POST',headers:upstream.headers,redirect:'error',signal,body}),request.signal);
    } catch(error) {
      if(error instanceof Error&&error.name==='TimeoutError')return json({reason:stage==='catalog'?'catalog_timeout':'timeout'},504);
      if(error instanceof HttpError&&error.status===413) {
        if(stage==='invalid_request')return json({reason:'context_limit'},413);
      }
      return json({reason:stage},502);
    }
}
