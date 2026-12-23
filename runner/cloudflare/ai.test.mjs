import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeCatalog,nativeStep} from './ai.ts';
import {requestStep} from '../chat-transport.ts';

const model='@cf/moonshotai/kimi-k2.6';
const row={name:model,source:1,task:{name:'Text Generation'},properties:[
  {property_id:'function_calling',value:'true'},{property_id:'context_window',value:'262144'},
]};
const input={model,stream:true,messages:[{role:'user',content:'Bonjour'}],tools:[{type:'function',function:{name:'list_files'}}]};
const envFor=run=>({AI_MODE:'workers-ai',AI_GATEWAY_ID:'hws-site-builder-staging',AI:{models:async()=>[row],run}});
const step=(env,data=input)=>requestStep(signal=>nativeStep(env,data,signal),new AbortController().signal);

test('Workers AI : lecture du catalogue sans dépense, refus des modèles absents et des destinations imprévues',async()=>{
  let runs=0;
  const env=envFor(()=>{runs++;});
  env.AI_MODE='workers-ai-catalog';
  env.AI.models=async()=>[row,{...row,name:'@cf/openai/gpt-oss-120b'},
    {...row,name:'@cf/zai-org/glm-5.3',properties:[]},{...row,name:'dynamic/route'}];
  const models=await nativeCatalog(env);
  assert.deepEqual(models.map(m=>m.id),[model]);assert.equal(models[0].contextTokens,262144);
  await assert.rejects(step(env),{status:403});
  env.AI_MODE='workers-ai';
  await assert.rejects(step(env,{...input,model:'@cf/zai-org/glm-5.3'}),{status:422});
  await assert.rejects(step(env,{...input,captures:[{}]}),{reason:'vision_unavailable'});
  await assert.rejects(step({...env,AI_GATEWAY_ID:'other'}),{status:403});
  assert.equal(runs,0);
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
