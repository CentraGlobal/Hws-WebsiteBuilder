import test from 'node:test';
import assert from 'node:assert/strict';
import {checkFreeGlm,nativeCatalog,nativeStep} from './ai.ts';
import {requestStep} from '../chat-transport.ts';

const model='@cf/moonshotai/kimi-k2.6';
const row={name:model,source:1,task:{name:'Text Generation'},properties:[
  {property_id:'function_calling',value:'true'},{property_id:'context_window',value:'262144'},
]};
const input={model,stream:true,messages:[{role:'user',content:'Bonjour'}],tools:[{type:'function',function:{name:'list_files'}}]};
const envFor=run=>({AI_MODE:'workers-ai',AI_GATEWAY_ID:'hws-site-builder-staging',HWS_CHAT_SCHEMAS:[model],AI:{models:async()=>[row],run}});
const step=(env,data=input)=>requestStep(signal=>nativeStep(env,data,signal),new AbortController().signal);
const listed=(model_id,format='chat-completions')=>({model_id,modality:'text-generation',request_formats:[format]});
const page=(result,n=1,total=result.length)=>Response.json({success:true,result,result_info:{page:n,per_page:100,total_count:total}});
test.beforeEach(t=>{t.mock.method(globalThis,'fetch',async()=>page([]));});

test('Workers AI : lecture du catalogue sans dépense, refus des modèles absents et des destinations imprévues',async()=>{
  let runs=0;
  const env=envFor(()=>{runs++;});
  env.AI_MODE='workers-ai-catalog';
  env.AI.models=async()=>[row,{...row,name:'@cf/openai/gpt-oss-120b'},
    {...row,name:'@cf/zai-org/glm-5.3',properties:[]},{...row,name:'dynamic/route'}];
  const {models}=await nativeCatalog(env);
  assert.deepEqual(models.filter(m=>!m.unavailableReason).map(m=>m.id),[model]);assert.equal(models[0].contextTokens,262144);
  assert.equal(models.length,3);
  await assert.rejects(step(env),{status:403});
  env.AI_MODE='workers-ai';
  await assert.rejects(step(env,{...input,model:'@cf/zai-org/glm-5.3'}),{status:422});
  await assert.rejects(step(env,{...input,captures:[{}]}),{reason:'vision_unavailable'});
  await assert.rejects(step({...env,AI_GATEWAY_ID:'other'}),{status:403});
  assert.equal(runs,0);
});

test('Catalogue dynamique paginé, dédoublonné, sans identifiants ni requête de génération',async()=>{
  const env=envFor(()=>assert.fail());env.AI_MODE='workers-ai-catalog';
  env.AI.models=async()=>[row,{...row,name:'@cf/test/new-model',properties:[...row.properties,{property_id:'request_format',value:'chat-completions'}]}];
  const pages=[[listed('openai/new'),listed('dynamic/private'),listed(model)],[{...listed('media/image'),modality:'image'},{...listed('test/unsupported'),metadata:{Tools:'No'}}]];
  const urls=[];
  const {models,catalogStatus}=await nativeCatalog(env,async(url,options)=>{
    urls.push(url);assert.equal(options.redirect,'error');assert.equal(options.headers,undefined);assert.equal(options.body,undefined);
    return page(pages[urls.length-1],urls.length,5);
  });
  assert.equal(catalogStatus,'complete');assert.equal(urls.length,2);
  assert.equal(models.length,5);
  assert.deepEqual(models.filter(m=>!m.unavailableReason).map(m=>m.id),[model,'@cf/test/new-model','openai/new']);
  await assert.rejects(step(env,{...input,model:'openai/new'}),{status:403});
  env.AI_MODE='workers-ai';
  await assert.rejects(step(env,{...input,model:'openai/new'}),{status:422});
});

test('Une panne du catalogue public laisse les modèles natifs consultables',async()=>{
  const data=await nativeCatalog(envFor(()=>assert.fail()),async()=>new Response(null,{status:503}));
  assert.equal(data.catalogStatus,'hosted-only');assert.deepEqual(data.models.map(m=>m.id),[model]);
});

for(const [ref,format] of [['openai/new','responses'],['anthropic/new','anthropic-messages'],['google/new','chat-completions']]){
  test(`AI Gateway simulé : ${format}, aller-retour outil et refus des réponses partielles`,async()=>{
    const fn={name:'list_files',description:'List',parameters:{type:'object',properties:{}}};
    const tool={id:'a1',type:'function',function:{name:fn.name,arguments:'{}'}};
    const args={...input,model:ref,tools:[{type:'function',function:fn}],messages:[{role:'system',content:'system'},...input.messages]};
    let runs=0;
    const env=envFor(async(id,body,options)=>{
      assert.equal(id,ref);assert.equal(options.gateway.collectLog,false);assert.equal(options.gateway.retries.maxAttempts,1);
      runs++;
      if(runs===2)assert.match(JSON.stringify(body),/a1.*result-ok/);
      if(format==='responses')return Response.json({status:runs===1?'completed':'incomplete',output:[{type:'function_call',call_id:'a1',...tool.function}]});
      if(format==='anthropic-messages')return Response.json({role:'assistant',stop_reason:runs===1?'tool_use':'max_tokens',content:[{type:'tool_use',id:'a1',name:fn.name,input:{}}]});
      return Response.json({choices:[{finish_reason:runs===1?'tool_calls':'length',message:{content:null,tool_calls:[tool]}}]});
    });
    env.HWS_EXTERNAL_MODELS=[ref];
    await nativeCatalog(env,async()=>page([listed(ref,format)]));
    const answer=await step(env,args);
    assert.deepEqual(answer.tool_calls,[tool]);
    args.messages.push({role:'assistant',...answer},{role:'tool',tool_call_id:'a1',content:'result-ok'});
    await assert.rejects(step(env,args));assert.equal(runs,2);
  });
}

test('Les connecteurs BYOK utilisent uniquement le fournisseur configuré et la passerelle HWS',async()=>{
  const env=envFor(()=>assert.fail());const called=[];
  env.HWS_EXTERNAL_MODELS=['mistral/model','openrouter/vendor/model'];
  env.AI.gateway=id=>({run:async({provider,endpoint,query})=>{
    called.push([id,provider,endpoint,query.model]);
    return Response.json({choices:[{finish_reason:'stop',message:{content:'OK'}}]});
  }});
  for(const ref of env.HWS_EXTERNAL_MODELS)assert.equal((await step(env,{...input,model:ref})).content,'OK');
  await assert.rejects(step(env,{...input,model:'openrouter/other/model'}),{status:422});
  assert.deepEqual(called,[[env.AI_GATEWAY_ID,'mistral','v1/chat/completions','model'],[env.AI_GATEWAY_ID,'openrouter','v1/chat/completions','vendor/model']]);
});

test('GLM Free : outils sans relais payant, arrêt au quota et retrait immédiat',async()=>{
  const id='openrouter/z-ai/glm-5.3:free';
  const env=envFor(()=>assert.fail('Unexpected native fallback'));
  const requests=[];
  const tool={id:'test-1',type:'function',function:{name:'list_files',arguments:'{}'}};
  env.AI.gateway=()=>({run:async req=>{
    requests.push(req);
    return requests.length===1?Response.json({choices:[{message:{content:null,tool_calls:[tool]},finish_reason:'tool_calls'}]}):new Response(null,{status:429});
  }});
  const data={...input,model:id};
  await assert.rejects(step(env,data),{status:422});
  env.HWS_EXTERNAL_MODELS=[id,'openai/gpt-6.2-sol'];
  assert.equal((await nativeCatalog(env)).models.find(m=>m.id===id).vision,false);
  await assert.rejects(step(env,{...data,captures:[{}]}),{reason:'vision_unavailable'});
  assert.deepEqual((await step(env,data)).tool_calls,[tool]);
  assert.equal(requests[0].provider,'openrouter');
  assert.equal(requests[0].query.model,'z-ai/glm-5.3:free');
  assert.equal(requests[0].query.provider.allow_fallbacks,false);
  assert.deepEqual(requests[0].query.provider.max_price,{prompt:0,completion:0,request:0});
  await assert.rejects(step(env,data),{status:429});
  env.HWS_EXTERNAL_MODELS=[];
  await assert.rejects(step(env,data),{status:422});
  assert.equal(requests.length,2);
});

test('GLM : distinguer plafond de clé, compte et saturation sans exposer le message du fournisseur',async()=>{
  const id='openrouter/z-ai/glm-5.3:free';
  const env=envFor(()=>assert.fail('Unexpected native fallback'));
  env.HWS_EXTERNAL_MODELS=[id];
  for(const [status,limit_source,reason] of [[402,'openrouter_key_limit','key_limit'],[403,'openrouter_key_limit','key_limit'],[402,'openrouter_credits','credit_limit'],[402,'openrouter_in_flight_budget','throttle'],[403,'openrouter_workspace_budget','workspace_limit'],[429,'openrouter_guardrail_rate_limit','throttle']]){
    env.AI.gateway=()=>({run:async()=>Response.json({error:{message:'private test',metadata:{limit_source}}},{status,headers:{'retry-after':'15'}})});
    await assert.rejects(step(env,{...input,model:id}),e=>e.status===status&&e.reason===reason&&!JSON.stringify(e).includes('private test'));
  }
});

test('Diagnostic gratuit : vérifie le titre sans relayer de contenu ni lancer un modèle de secours',async()=>{
  const env=envFor(()=>assert.fail());
  const calls=[];
  env.AI.gateway=()=>({run:async ({query})=>{
    calls.push(query);
    return Response.json({choices:[{message:{content:'<h1>Riad Test</h1>'},finish_reason:'stop'}]});
  }});
  assert.deepEqual(await checkFreeGlm(env),{status:422,verified:false});
  env.HWS_EXTERNAL_MODELS=['openrouter/z-ai/glm-5.3:free'];
  assert.deepEqual(await checkFreeGlm(env),{status:200,verified:true});
  assert.equal(calls.length,1);assert.equal(calls[0].model,'z-ai/glm-5.3:free');
  assert.equal(calls[0].provider.max_price.completion,0);
});

test('Workers AI : appel natif privé et conservation des identifiants des outils',async()=>{
  let options,args,id;
  const tool={id:'call-1',type:'function',function:{name:'list_files',arguments:'{}'}};
  const env=envFor(async(name,body,opts)=>{
    id=name;args=body;options=opts;
    return Response.json({choices:[{message:{tool_calls:[tool],content:null,reasoning:'private'},finish_reason:'tool_calls'}]});
  });
  assert.deepEqual(await step(env),{tool_calls:[tool],content:null});
  assert.equal(id,model);assert.deepEqual(args.tools,input.tools);assert.deepEqual(args.messages,input.messages);
  assert.equal(options.returnRawResponse,true);assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(options.gateway,{id:env.AI_GATEWAY_ID,skipCache:true,collectLog:false,retries:{maxAttempts:1}});
});

test('Workers AI : quota et flux tronqué ne déclenchent ni réessai ni exécution partielle',async()=>{
  let count=0;
  const env=envFor(async()=>++count===1?new Response('quota',{status:402}):
    new Response('data: {"choices":[{"delta":{"content":"incomplet"}}]}\n\n',{headers:{'Content-Type':'text/event-stream'}}));
  await assert.rejects(step(env),{reason:'quota'});
  await assert.rejects(step(env),{reason:'stream_interrupted'});
  assert.equal(count,2);
});
