import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeCatalog,nativeStep,prepareStep} from './ai.ts';
import {requestStep} from '../chat-transport.ts';
import {measuredStep} from './metering.mjs';

const refs=['openai/example','anthropic/example'];
const row=id=>({model_id:id,modality:'text-generation',context_length:128000,request_formats:['chat-completions',id.startsWith('openai/')?'responses':'anthropic-messages']});
const page=(result,n=1,total=result.length)=>Response.json({success:true,result,result_info:{page:n,per_page:100,total_count:total}});
const signal=new AbortController().signal;
const data=model=>({model,stream:false,messages:[{role:'system',content:'Test'},{role:'user',content:'Bonjour'}],tools:[{type:'function',function:{name:'list_files',description:'List',parameters:{type:'object',properties:{}}}}]});
function envFor(run){return {AI_MODE:'workers-ai',HWS_METERED:'1',AI_GATEWAY_ID:'hws-site-builder-production',HWS_EXTERNAL_MODELS:refs,
  HWS_MODEL_LIMITS:Object.fromEntries(refs.map(id=>[id,{maxInput:128000,maxOutput:8192}])),AI:{gateway:id=>{assert.equal(id,'hws-site-builder-production');return {run};},run:()=>assert.fail('Unapproved fallback')}};}
test('Catalogue : uniquement OpenAI Responses et Anthropic Messages, même après pagination',async()=>{
  let visits=0;const env=envFor(()=>assert.fail());
  const result=await nativeCatalog(env,async(url,opts)=>{
    assert.equal(opts.redirect,'error');assert.equal(opts.headers,undefined);assert.equal(opts.body,undefined);
    return ++visits===1?page([row('google/example'),row(refs[0]),row('openrouter/example')],1,6):page([row(refs[1]),row('@cf/test/chat'),row('dynamic/private')],2,6);
  });
  assert.equal(visits,2);assert.deepEqual(result.models.map(m=>m.id),[refs[1],refs[0]]);
  for(const id of ['google/example','openrouter/example','openai/other','@cf/openai/gpt-oss'])await assert.rejects(prepareStep(env,data(id),'write',signal),{reason:'access_denied'});
  assert.equal((await nativeStep(env,data(refs[0]),signal)).status,403);
});
test('Catalogue : reprise de découverte sans inférence ni fournisseur de substitution',async()=>{
  const env=envFor(()=>assert.fail());let tries=0;
  const result=await nativeCatalog(env,async()=>++tries===1?new Response(null,{status:503}):page([row(refs[0])]));
  assert.equal(tries,2);assert.equal(result.models.length,1);
  await assert.rejects(nativeCatalog(env,async()=>page([row(refs[0]),row(refs[0])])));
  await assert.rejects(prepareStep({...env,AI_GATEWAY_ID:'invalid'},data(refs[0]),'write',signal));
});
for(const model of refs){
  const openai=model.startsWith('openai/'),prefix=openai?'v1/responses':'v1/messages',count=openai?prefix+'/input_tokens':prefix+'/count_tokens';
  test(`${model} : même contexte, comptage officiel avant réservation, solde après réponse`,async()=>{
    const events=[];let counted;
    const env=envFor(async({provider,endpoint,query,headers},options)=>{
      assert.equal(options.gateway.collectLog,false);assert.equal(options.gateway.retries.maxAttempts,1);assert.ok(options.signal);
      assert.equal(provider,model.split('/')[0]);assert.equal(query.model,'example');
      if(!openai)assert.equal(headers['anthropic-version'],'2023-06-01');
      events.push(endpoint);
      if(endpoint===count){counted=structuredClone(query);return Response.json({object:'response.input_tokens',input_tokens:1000});}
      const {max_tokens,max_output_tokens,store,stream,...common}=query;
      assert.deepEqual(common,counted);assert.equal(max_tokens??max_output_tokens,2048);
      return Response.json(openai?{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'OK'}]}],usage:{input_tokens:1000,output_tokens:200,output_tokens_details:{reasoning_tokens:30},input_tokens_details:{cached_tokens:200}}}:
        {role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:'OK'}],usage:{input_tokens:800,cache_creation_input_tokens:50,cache_read_input_tokens:150,output_tokens:200}});
    });
    await nativeCatalog(env,async()=>page([row(model)]));
    const {generate,estimate}=await prepareStep(env,data(model),'planning',signal);
    assert.deepEqual(estimate,{input:1050,output:2048});
    const service={reserveStep:async()=>{events.push('reserve');return 'approved';},finishStep:async({outcome})=>{events.push('settle');assert.deepEqual(outcome,{input:1000,output:200});return {ok:true,credits:0};}};
    const state={model};const message=await measuredStep(service,state,signal,()=>requestStep(generate,signal),estimate);
    assert.deepEqual(events,[count,'reserve',prefix,'settle']);assert.equal(state.creditsRemaining,0);assert.equal(message.content,'OK');assert.equal(message.usage,undefined);
  });
  test(`${model} : comptage invalide ou indisponible, aucune génération`,async()=>{
    const paths=[];
    for(const result of [new Response(null,{status:429}),Response.json({input_tokens:-1}),Response.json({object:'response.input_tokens',input_tokens:999999})]){
      const env=envFor(async({endpoint})=>{paths.push(endpoint);return result;});
      await nativeCatalog(env,async()=>page([row(model)]));await assert.rejects(prepareStep(env,data(model),'write',signal));
    }
    assert.deepEqual(paths,[count,count,count]);
  });
  test(`${model} : appel outil et refus de réponse incomplète`,async()=>{
    const input=data(model),tool={id:'a1',type:'function',function:{name:'list_files',arguments:'{}'}};let calls=0;
    const env=envFor(async({endpoint,query})=>{
      if(endpoint===count)return Response.json({object:'response.input_tokens',input_tokens:500});
      calls++;if(calls===2)assert.match(JSON.stringify(query),/a1.*result-ok/);
      return Response.json(openai?{status:calls===1?'completed':'incomplete',output:[{type:'function_call',call_id:'a1',...tool.function}]}:
        {role:'assistant',stop_reason:calls===1?'tool_use':'max_tokens',content:[{type:'tool_use',id:'a1',name:'list_files',input:{}}]});
    });
    await nativeCatalog(env,async()=>page([row(model)]));
    const first=await prepareStep(env,input,'write',signal);const answer=await requestStep(first.generate,signal);
    assert.deepEqual(answer.tool_calls,[tool]);input.messages.push({role:'assistant',...answer},{role:'tool',tool_call_id:'a1',content:'result-ok'});
    const second=await prepareStep(env,input,'write',signal);await assert.rejects(requestStep(second.generate,signal));assert.equal(calls,2);
  });
}
