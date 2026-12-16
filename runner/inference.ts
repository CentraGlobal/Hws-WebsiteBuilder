// Private loopback transport for the local agent, not an API served by the Studio.
// Only the Worker receives Cloudflare credentials. Never proxy arbitrary URLs or headers.
import { z } from 'zod';
import { accountCompletion, callable, studioCatalog, type GatewayEnv } from '../src/edge/gateway';
import { cloudflareChatCap } from '../src/edge/cloudflare-models';
import { json, readJson } from '../src/edge/http';
import { automationModelId } from '../src/site/automation';
import { readWebContext, webEnabled, type WebEnv } from '../src/edge/web-reference';
import { webChoice } from '../src/site/web-reference';

type Env = GatewayEnv & WebEnv & { LOCAL_INFERENCE_KEY?: string };
const requestBody = z.strictObject({
  model: automationModelId,
  messages: z.array(z.object({ role: z.enum(['user','system','assistant','tool']) }).passthrough()).min(1).max(180),
  tools: z.array(z.object({ type: z.literal('function'), function: z.record(z.string(),z.unknown()) })).max(20),
});
async function models(env: Env) {
  const catalog = await studioCatalog(env);
  const items = await Promise.all(catalog.models.filter(item => item.available && item.build !== false).map(async item => {
    const model = await callable(env,item.id,true);
    // This adapter streams neither Responses nor Messages and never translates their tool IDs.
    if (model.remote && model.remote.transport !== 'chat') return null;
    if (!automationModelId.safeParse(model.upstream).success) return null;
    return { id:model.upstream, label:item.label, provider:item.provider || model.upstream.split('/')[0], alias:item.id };
  }));
  return items.filter(item => item !== null);
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (!env.LOCAL_INFERENCE_KEY || url.hostname !== '127.0.0.1' || request.headers.has('Origin') || request.headers.get('Authorization') !== `Bearer ${env.LOCAL_INFERENCE_KEY}`) return json({},403);
    try {
      if (url.pathname === '/features' && request.method === 'GET') return json({web:webEnabled(env,false)});
      if (url.pathname === '/read' && request.method === 'POST') {
        const {page} = z.strictObject({page:z.string().max(400)}).parse(await readJson(request,2048));
        const choice=webChoice.parse({mode:'reference',urls:[page]});
        return json(await readWebContext(env,choice,false));
      }
      const menu = await models(env);
      if (url.pathname === '/models' && request.method === 'GET') return json(menu.map(({alias: _,...model}) => model));
      if (url.pathname !== '/step' || request.method !== 'POST') return json({},404);
      const input = requestBody.parse(await readJson(request, 700_000));
      const selected = menu.find(row => row.id === input.model);
      if (!selected) return json({},422);
      const model = await callable(env,selected.alias,true);
      const cap = model.buildTokenCap ?? 8192;
      const upstream = model.remote ? accountCompletion(env,model,[],cap,undefined,
        await cloudflareChatCap({account:env.AI_GATEWAY_ACCOUNT!,token:env.AI_GATEWAY_TOKEN!.trim()},model.upstream)) : {
        url:`https://gateway.ai.cloudflare.com/v1/${env.AI_GATEWAY_ACCOUNT}/${env.AI_GATEWAY_ID}/compat/chat/completions`,
        headers:{'Content-Type':'application/json','cf-aig-authorization':`Bearer ${env.AI_GATEWAY_TOKEN!.trim()}`,'cf-aig-skip-cache':'true','cf-aig-collect-log':'false'},
        body:{model:model.upstream,[model.tokenParameter]:cap,stream:false},
      };
      const response = await fetch(upstream.url,{method:'POST',headers:upstream.headers,redirect:'error',signal:AbortSignal.timeout(85_000),
        body:JSON.stringify({...upstream.body,messages:input.messages,tools:input.tools})});
      if (!response.ok) { await response.body?.cancel(); return json({},response.status); }
      const result = z.object({choices:z.array(z.object({finish_reason:z.string().nullish(),message:z.object({
        content:z.string().nullish(),tool_calls:z.array(z.object({id:z.string().max(160),type:z.literal('function'),function:z.object({name:z.string().max(80),arguments:z.string().max(120000)})})).max(20).nullish(),
      })})).min(1)}).parse(await readJson(response, 500_000));
      const {message,finish_reason} = result.choices[0];
      if (finish_reason === 'length' || finish_reason === 'content_filter' || !message.tool_calls?.length && !message.content?.trim()) return json({},502);
      return json(message);
    } catch { return json({},502); }
  },
};
