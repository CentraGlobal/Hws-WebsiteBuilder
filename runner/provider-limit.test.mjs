import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {unstable_dev} from 'wrangler';
import {localAgent} from './local-agent.mjs';
import {localReplica} from './conversations.mjs';
import {fitContext,localAccess} from './agent-session.mjs';
import {parseCompletion,providerLimit} from './provider-limit.ts';
import {receiveCompletion,requestStep,stepResponse} from './chat-transport.ts';
import {workspacePath} from '../src/site/automation.ts';

const encoder=new TextEncoder();
const event=(delta,finish_reason=null)=>`data: ${JSON.stringify({choices:[{index:0,delta,finish_reason}]})}\r\n\r\n`;
const sse=body=>new Response(body,{headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
const relay=send=>requestStep(async signal=>stepResponse(send,signal),new AbortController().signal);

test('flux : texte UTF-8 et outils entrelacés, sans fuite des champs privés',async()=>{
  const data=encoder.encode(': keepalive\r\n\r\n'+event({reasoning_content:'private fixture data'})+event({content:'Résumé'})+
    event({tool_calls:[{index:1,id:'b',type:'function',function:{name:'list_files',arguments:'{'}},{index:0,id:'a',type:'function',function:{name:'write_',arguments:'{"path":'}}]})+
    event({tool_calls:[{index:0,function:{name:'file',arguments:'"page.txt","content":"été"}'}},{index:1,function:{arguments:'}'}}]})+event({},'tool_calls')+'data: [DONE]\n\n');
  const result=await relay(async()=>sse(new ReadableStream({start(out){for(const byte of data)out.enqueue(Uint8Array.of(byte));out.close();}})));
  assert.deepEqual(result,{content:'Résumé',tool_calls:[
    {id:'a',type:'function',function:{name:'write_file',arguments:'{"path":"page.txt","content":"été"}'}},
    {id:'b',type:'function',function:{name:'list_files',arguments:'{}'}},
  ]});
});

test('flux : aucune opération partielle sur coupure, 504 amont, troncature ou filtre ; JSON ordinaire accepté',async()=>{
  const partial=event({tool_calls:[{index:0,id:'a',type:'function',function:{name:'write_file',arguments:'{"path":"x"}'}}]});
  for(const [response,reason] of [[sse(partial),'stream_interrupted'],[sse(partial+'data: [DONE]\n\n'),'stream_interrupted'],
    [sse(partial+event({},'length')),'output_limit'],[sse(partial+event({},'content_filter')),'filtered'],
    [new Response('private fixture data',{status:504}),'upstream_timeout']]) {
    let calls=0;
    await assert.rejects(relay(async()=>{calls++;return response;}),error=>error.reason===reason&&!error.message.includes('private fixture'));
    assert.equal(calls,1);
  }
  assert.deepEqual(await relay(async()=>Response.json({choices:[{message:{content:'OK'}}]})),{content:'OK'});
  assert.equal(providerLimit(400,{message:'streaming is not supported'},null).reason,'stream_unsupported');
});

test('flux : une réponse active dépasse les anciens délais ; un commentaire ne prolonge pas un silence',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  let out;
  const source=async()=>sse(new ReadableStream({start(controller){out=controller;}}));
  const beats=[];
  const result=requestStep(async signal=>stepResponse(source,signal),new AbortController().signal,active=>beats.push(active));
  await flush();
  for(let n=0;n<18;n++) {
    t.mock.timers.tick(15_000);await flush();
    if(n===7||n===13){out.enqueue(encoder.encode(event({content:'OK'})));await flush();}
  }
  out.enqueue(encoder.encode(event({},'stop')));
  assert.equal((await result).content,'OKOK');assert.ok(beats.includes(true));
  for(const active of [false,true]) {
    const pending=receiveCompletion(source,new AbortController().signal,()=>{});await flush();
    if(active){out.enqueue(encoder.encode(event({content:'partial'})));await flush();}
    t.mock.timers.tick(90_000);out.enqueue(encoder.encode(': heartbeat\n\n'));await flush();
    t.mock.timers.tick(active?30_001:90_001);await flush();
    assert.equal((await pending).payload.reason,active?'stream_idle':'first_response_timeout');
  }
});

test('arrêt manuel pendant la réception : propagation au fournisseur et abandon de la réponse',async()=>{
  const abort=new AbortController();let cancelled=false;
  const result=receiveCompletion(async()=>sse(new ReadableStream({cancel(){cancelled=true;}})),abort.signal,()=>{});
  await new Promise(resolve=>setImmediate(resolve));abort.abort();
  await assert.rejects(result,{name:'AbortError'});assert.equal(cancelled,true);
});

test('contexte long : conserver la consigne et les paires d’outils',()=>{
  const messages=[{role:'system',content:'Instructions'},{role:'user',content:'Brief'}];
  for(let i=0;i<100;i++)messages.push({role:'assistant',tool_calls:[{id:i,function:{arguments:'x'.repeat(80000)}}]},{role:'tool',tool_call_id:i,content:'ok'});
  fitContext(messages);
  assert.ok(JSON.stringify(messages).length<660000);assert.equal(messages[1].content,'Brief');
  assert.equal(messages.at(-1).tool_call_id,99);
  for(let i=2;i<messages.length;i+=2)assert.equal(messages[i].tool_calls[0].id,messages[i+1].tool_call_id);
});

test('quota prioritaire sur Retry-After, débit temporaire et refus ambigu distincts',()=>{
  for(const [status,message] of [[402,''],[429,'insufficient_quota'],[403,'billing_hard_limit_reached'],[400,'Your credit balance is too low'],[429,'usage limit reached']]) {
    assert.deepEqual(providerLimit(status,{error:{message}},'1'),{reason:'quota'});
  }
  assert.deepEqual(providerLimit(429,{},null),{});
  assert.deepEqual(providerLimit(429,{error:{type:'rate_limit_exceeded'}},'7'),{reason:'throttle',retryAfter:7});
});

test('réponses IA : distinguer taille, contexte, refus et protocole sans exposer la réponse brute',()=>{
  const payload={error:{message:'private fixture data',code:'context_length_exceeded'}};
  assert.deepEqual(providerLimit(400,payload,null),{reason:'context_limit'});
  assert.deepEqual(providerLimit(504,payload,null),{reason:'timeout'});
  assert.deepEqual(providerLimit(403,payload,null),{reason:'access_denied'});
  assert.deepEqual(providerLimit(400,{message:'Model does not support image inputs'},null),{reason:'vision_unavailable'});
  assert.deepEqual(providerLimit(400,{message:'Model does not support tools'},null),{reason:'tools_unavailable'});
  const message={content:'private fixture data',tool_calls:[{function:{arguments:'{'}}]};
  assert.deepEqual(parseCompletion({choices:[{finish_reason:'length',message}]}),{reason:'output_limit'});
  assert.deepEqual(parseCompletion({choices:[{finish_reason:'content_filter'}]}),{reason:'filtered'});
  assert.deepEqual(parseCompletion({choices:[{message}]}),{reason:'invalid_response'});
  assert.deepEqual(parseCompletion({choices:[{message:{content:null}}]}),{reason:'empty_response'});
  assert.deepEqual(parseCompletion({choices:[{message:{content:'OK'}}]}),{message:{content:'OK'}});
});

test('Studio → modèle simulé : 40 réponses sans débit HWS, pause sur quota, reprise explicite et arrêt', {timeout:60000},async()=>{
  const token=randomUUID(),port=8826,origin=`http://127.0.0.1:${port}`,model='fixture/agent';
  let calls=0,mode='work',worker,copied=0;
  const replicate=localReplica(port,token);
  const engine=localAgent({token,previewOrigin:'http://localhost:8827',database:':memory:',safePath:workspacePath,allowed:localAccess(port,token),
    replicate:async rows=>{await replicate(rows);await replicate(rows);copied+=rows.length;},
    inference:async(action,input,signal)=>{
      if(action==='models')return [{id:model,label:'Recette',provider:'Test'}];
      calls++;
      if(mode==='wait')await wait(20000,null,{signal});
      if(mode==='throttle'){mode='done';throw Object.assign(Error(),{status:429,reason:'throttle'});}
      if(mode==='done')return {content:'OK'};
      if(calls>40)throw Object.assign(Error(),{status:429,reason:'quota'});
      return {tool_calls:[{id:randomUUID(),type:'function',function:{name:'write_file',arguments:JSON.stringify({path:`${calls}.txt`,content:'OK'})}}]};
    }});
  engine.server.listen(0,'127.0.0.1');await once(engine.server,'listening');
  try {
    worker=await unstable_dev('src/edge/index.ts',{config:'wrangler.jsonc',envFiles:['/dev/null'],local:true,ip:'127.0.0.1',port,inspectorPort:0,logLevel:'none',persist:false,
      vars:{DEMO_MODE:'1',HWS_COMMERCE:'trial',HWS_LOCAL_MULTISITE:'1',AI_MODE:'off',HWS_AGENT_LOCAL_ORIGIN:`http://127.0.0.1:${engine.server.address().port}`,HWS_AGENT_LOCAL_TOKEN:token},
      experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}});
    const init=await fetch(origin+'/api/projects');
    const cookie=init.headers.get('set-cookie').split(';')[0];
    const api=(path,data)=>fetch(origin+path,{method:data?'POST':'GET',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(data)});
    const balance=async()=> (await (await api('/api/commerce')).json()).credits;
    assert.equal((await api('/__hws_agent_access',{})).ok,false);
    assert.equal((await api('/__hws_conversations',[])).ok,false);
    assert.equal((await (await api('/api/automation')).json()).capabilities.generationMode,'provider');
    const before=await balance();
    const input={kind:'automation',name:'Essai',model,prompt:'Recette',requestId:randomUUID()};
    const created=await api('/api/projects',input);assert.equal(created.status,201);
    const {id}=await created.json();const path=`/api/projects/${id}/automation`;
    async function until(predicate) {
      for(let i=0;i<200;i++) {
        const s=await (await api(path)).json();if(predicate(s))return s;
        await wait(30);
      }
      throw Error('Agent timeout');
    }
    const done=await until(s=>s.state==='paused');
    assert.equal(done.pauseReason,'quota');assert.equal(calls,41);assert.equal(done.calls,40);assert.equal(done.revision,40);
    assert.equal((await api('/api/projects',input)).status,201);assert.equal(calls,41);
    const send=async()=>api(path+'/prompts',{model,prompt:'Suite',requestId:randomUUID(),expectedTurn:(await (await api(path)).json()).turn});
    mode='throttle';assert.equal((await send()).status,202);
    const resumed=await until(s=>s.state==='idle');assert.equal(resumed.calls,1);assert.equal(calls,43);
    mode='wait';assert.equal((await send()).status,202);const running=await until(s=>s.state==='running'&&calls===44);
    assert.equal((await api(path+'/abort',{runId:randomUUID()})).status,409);
    assert.equal((await api(path+'/abort',{runId:running.runId})).status,200);
    await until(s=>s.state==='failed');assert.equal(await balance(),before);
    mode='done';
    const second=await api('/api/projects',{...input,name:'Second projet privé',requestId:randomUUID()});
    assert.equal(second.status,201);assert.notEqual((await second.json()).id,id);
    const access=await (await api('/api/commerce')).json();
    assert.equal(access.projects,2);assert.equal(access.limit,24);assert.equal(access.canPublish,false);
    assert.equal((await (await api(path)).json()).revision,40);
    const page=await (await api(path+'/conversation')).json();
    assert.equal(page.source,'runtime');assert.deepEqual(page.messages.map(m=>m.text),['Recette','Suite','OK','Suite']);
    for(let i=0;i<100&&copied<6;i++)await wait(40);
    assert.equal(copied,6);
    engine.server.close();engine.server.closeAllConnections();
    const copy=await (await api(path+'/conversation')).json();
    assert.equal(copy.source,'replica');assert.deepEqual(copy.messages,page.messages);
  } finally {await engine.stop();await worker?.stop();}
});
