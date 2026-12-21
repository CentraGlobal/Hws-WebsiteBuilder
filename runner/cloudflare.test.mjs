import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {unstable_dev} from 'wrangler';
import {isolatedKit} from './isolated.mjs';
import preview from './cloudflare/preview.mjs';

test('Cloudflare : aucune commande du moteur ni cookie via le Worker des aperçus',async()=>{
  const PREVIEW_ORIGIN='https://preview.example.test';
  const env={PREVIEW_ORIGIN,RENDER:{fetch:req=>{assert.equal(req.headers.has('cookie'),false);return new Response('ok');}}};
  const route=`/__hws_preview/${'a'.repeat(64)}/${'b'.repeat(48)}/`;
  for(const path of ['/v1/capabilities','/api/projects','/','/__hws_preview/invalid/'])assert.equal((await preview.fetch(new Request(PREVIEW_ORIGIN+path),env)).status,404);
  assert.equal((await preview.fetch(new Request(PREVIEW_ORIGIN+route,{method:'POST'}),env)).status,404);
  assert.equal((await preview.fetch(new Request(PREVIEW_ORIGIN+route,{headers:{cookie:'omit'}}),env)).status,200);
});

test('Cloudflare local : Durable Object, alarme, D1, R2, compilation, restauration, isolation et redémarrage',{timeout:140000},async t=>{
  const kit=await isolatedKit(),key=randomUUID(),scope='a'.repeat(64);
  const server=createServer(async(req,res)=>{
    if(req.headers.authorization!==`Bearer ${key}`)return res.writeHead(403).end();
    try{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const input=JSON.parse(Buffer.concat(chunks));
      const signal=AbortSignal.timeout(70000);
      const data=input.task==='compile'?await kit.build(input.files,input.output,signal):input.task==='image'?await kit.image(input,input.format,signal):await kit.inspect(input.assets,{width:input.width,route:input.route,actions:input.actions},signal);
      res.end(JSON.stringify(data));
    }catch{res.writeHead(502).end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  await mkdir('.wrangler',{recursive:true});
  const path=await mkdtemp('.wrangler/native-check-');
  let worker;
  const start=()=>unstable_dev('runner/cloudflare/fixture.mjs',{config:'runner/cloudflare/fixture.jsonc',local:true,ip:'127.0.0.1',port:0,inspectorPort:0,logLevel:'none',envFiles:['/dev/null'],persist:true,persistTo:path,
    vars:{TEST_KEY:key,TEST_KIT:`http://127.0.0.1:${server.address().port}/`,TEST_VITE:kit.installed.vite,PREVIEW_ORIGIN:'https://preview.example.test'},
    experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}});
  t.after(async()=>{await worker?.stop();await rm(path,{recursive:true,force:true});});
  worker=await start();
  const contract=await fetch(`http://127.0.0.1:${worker.port}/contract`,{headers:{Authorization:`Bearer ${key}`}});
  assert.deepEqual(await contract.json(),{
    busy:{ok:false,events:['kit-0','kit-1']},
    second:{ok:true,events:['kit-0','kit-1','start','exec','destroy']},
    lost:{ok:false,events:['kit-0','start','exec','destroy']},
    failed:{ok:false,events:['kit-0','start','exec','destroy']},
  });
  const project=`/v1/workspaces/${randomUUID()}`;
  const send=(path='',method='GET',data,space=scope)=>fetch(`http://127.0.0.1:${worker.port}`+(path.startsWith('/__')||path==='/replica'?path:project+path),{method,headers:{Authorization:`Bearer ${key}`,'X-HWS-Agent-Scope':space,'content-type':'application/json'},body:JSON.stringify(data)});
  const settle=async(space=scope)=>{
    for(let i=0;i<280;i++){
      const response=await send('','GET',undefined,space);assert.equal(response.status,200);
      const state=await response.json();
      if(!['running','queued'].includes(state.state))return state;
      await wait(150);
    }
    assert.fail('Session non terminée');
  };
  const input={model:'fixture/cloudflare',requestId:randomUUID(),prompt:'Recette',name:'Essai'};
  assert.equal((await send('','PUT',input,'c'.repeat(64))).status,403);
  assert.equal((await send('','PUT',input)).status,202);
  assert.equal((await send('','PUT',input)).status,202);
  assert.equal((await send('','GET',undefined,'b'.repeat(64))).status,404);
  const first=await settle();assert.equal(first.state,'idle');assert.equal(first.build?.phase,'ready');
  assert.equal(first.calls,2);assert.equal(first.revision,2);
  const url=new URL(first.preview);assert.equal(url.origin,'https://preview.example.test');
  assert.match(await (await send(url.pathname)).text(),/Initial/);
  assert.equal((await send(`/proofs/${first.selected}/390`)).status,200);
  assert.equal((await send(`/artifacts/${first.selected}`)).status,200);
  for(let i=0;i<50&&(await (await send('/replica')).json()).n<2;i++)await wait(100);
  assert.equal((await (await send('/replica')).json()).n,2);
  const edit={action:'save',revision:2,path:'index.html',text:'<html lang="fr"><title>Test</title><h1>Modifié</h1></html>'};
  assert.equal((await send('/sources','POST',edit)).status,202);
  assert.equal((await send('/sources','POST',edit)).status,409);
  const edited=await settle();assert.equal(edited.build.phase,'ready');
  assert.match(await (await send(new URL(edited.preview).pathname)).text(),/Modifié/);
  assert.equal((await send(url.pathname)).status,404);
  await worker.stop();worker=await start();
  assert.equal((await settle()).revision,3);
  assert.match(await (await send(new URL(edited.preview).pathname)).text(),/Modifié/);
  assert.equal((await send('/sources','POST',{action:'restore',revision:3})).status,202);
  const restored=await settle();assert.equal(restored.revision,4);assert.equal(restored.build.phase,'ready');
  assert.match(await (await send(new URL(restored.preview).pathname)).text(),/Initial/);
  const turn=(prompt,expectedTurn,agent)=>send('/prompts','POST',{model:input.model,requestId:randomUUID(),prompt,expectedTurn,agent});
  assert.equal((await turn('plan',1,'plan')).status,202);assert.equal((await settle()).revision,4);
  assert.equal((await send('/file?path=forbidden.txt')).status,404);
  assert.equal((await turn('quota',2,'build')).status,202);
  const paused=await settle();assert.equal(paused.pauseReason,'quota');assert.ok(paused.canRetry);
  assert.equal((await send('/conversation')).status,200);
  const revoked='d'.repeat(64);
  assert.equal((await send('','PUT',input,revoked)).status,202);
  const denied=await settle(revoked);
  assert.equal(denied.pauseReason,'access');assert.equal(denied.calls,0);
  const retry={requestId:randomUUID(),expectedTurn:3,revision:4};
  assert.equal((await send('/retry','POST',retry)).status,202);
  assert.equal((await send('/retry','POST',retry)).status,202);
  const retried=await settle();assert.equal(retried.turn,4);assert.equal(retried.pauseReason,'quota');
  assert.equal(retried.conversationSize,paused.conversationSize);
  assert.equal((await turn('navigation',4,'build')).status,202);
  const inspected=await settle();assert.equal(inspected.inspection?.rid,restored.selected);
  assert.equal(inspected.inspection.actions,1);assert.equal(inspected.inspection.errors,0);
  assert.equal((await turn('arrêt',5,'build')).status,202);
  let current;
  for(let i=0;i<50;i++){
    current=await (await send()).json();if(current.state==='running')break;
    await wait(100);
  }
  assert.equal(current.state,'running');
  assert.equal((await send('/abort','POST',{runId:randomUUID()})).status,409);
  assert.equal((await send('/abort','POST',{runId:current.runId})).status,202);
  assert.equal((await settle()).state,'failed');
  const photo={path:'public/images/test.webp',type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='};
  assert.equal((await send('/image','POST',photo)).status,202);
  assert.equal((await send('/image','POST',photo)).status,409);
  const image=await send(`/image?path=${photo.path}`);
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('ascii',8,12),'WEBP');
  assert.equal((await send(`/image?path=${photo.path}`,'GET',undefined,revoked)).status,404);
  assert.equal((await send('/file?path=forbidden.txt')).status,404);
  assert.equal((await settle()).revision,5);
});
