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
import {chromium} from 'playwright';
import {authorize,destinations,resourceReader,renderReference} from './cloudflare/reference.mjs';
import {mediaIssue,searchImages} from './cloudflare/media.mjs';
import {previewIndex,saveBinary,servePreview} from './cloudflare/versions.mjs';
import {projectPages} from './cloudflare/reference.mjs';

const reference='https://hotel.example.org/';
const prompt=`Référence fictive ${reference} avec mes photos du jardin.`;
const fixtureHtml=`<html lang="fr"><head><title>Rivage</title><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/theme.css"></head>
  <body><h1>Les jardins</h1><button onclick="this.textContent='Ouvert'">Menu</button><img src="/jardin.png"><img src="/bad.png?blocked=1"></body></html>`;
async function externalView(options){
  const signal=AbortSignal.timeout(20000);
  const read=resourceReader(signal,{resolve:async()=>['93.184.216.34'],request:async(url,init)=>{
    assert.equal(init.credentials,'omit');assert.equal(init.redirect,'manual');
    if(url===reference)return new Response(options.html??fixtureHtml,{headers:{'Content-Type':'text/html'}});
    if(url===reference+'jardin.png')return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),{headers:{'Content-Type':'image/png'}});
    assert.equal(url,reference+'theme.css');
    return new Response('body{background:#369} h1{font-size:42px}',{headers:{'Content-Type':'text/css'}});
  }});
  return renderReference(()=>chromium.launch(),read,await read(reference,'document'),options,signal);
}

test('Référence antérieure : retrait, archivage, remplacement et lien passif',()=>{
  const briefs={read:()=>({prompt:'Inspire-toi de hotel.example.org'}),memory:{parts:()=>[{archived:false}]}};
  assert.deepEqual(projectPages(briefs,{},2,'Continue'),[reference]);
  assert.deepEqual(projectPages(briefs,{},2,'Oublie cette référence'),[]);
  assert.deepEqual(projectPages(briefs,{},2,'Oublie cette référence : '+reference),[]);
  assert.deepEqual(projectPages(briefs,{},2,'Ne pas ouvrir '+reference),[]);
  assert.deepEqual(projectPages(briefs,{},2,'Utilise villa.example.com'),['https://villa.example.com/']);
  briefs.memory.parts=()=>[{archived:true}];
  assert.deepEqual(projectPages(briefs,{},2,'Continue'),[]);
});

test('Références : domaines variables, médias du brief ou observés, adresses publiques uniquement',async()=>{
  assert.deepEqual(destinations('Crée un site comme hotel.example.org et https://riad.example.net/fr/.' ).pages,[reference,'https://riad.example.net/fr/']);
  assert.deepEqual(destinations('Voir App.tsx, base.css, client@hotel.example.org').pages,[]);
  assert.deepEqual(destinations(`Ajoute un lien vers ${reference}`).pages,[]);
  assert.deepEqual(destinations(`Ne pas ouvrir ${reference}`).pages,[]);
  assert.equal(authorize(prompt,reference),reference);
  assert.equal(authorize(prompt,reference+'jardin.png',true,[reference+'jardin.png']),reference+'jardin.png');
  assert.throws(()=>authorize(prompt,reference+'autre'));
  assert.equal(authorize(`Ma photo : ${reference}jardin.png`,reference+'jardin.png',true),reference+'jardin.png');
  assert.throws(()=>authorize(prompt,reference+'autre.png',true));
  for(const url of ['http://hotel.example.org','https://127.0.0.1/',reference+'?query=1','https://private.workers.dev/'])assert.throws(()=>authorize(url,url));
  const signal=new AbortController().signal;
  let requests=0;
  const request=async()=>{requests++;return Response.redirect('https://elsewhere.example.org/');};
  for(const ip of ['10.0.0.1','::1','169.254.169.254','::ffff:127.0.0.1'])await assert.rejects(resourceReader(signal,{request,resolve:async()=>[ip]})(reference,'document'),/Public host/);
  assert.equal(requests,0);
  await assert.rejects(resourceReader(signal,{request,resolve:async()=>['93.184.216.34']})(reference,'document'),/Redirect/);
  assert.equal(requests,1);
});

test('Médias : polices génériques contrôlées et clips de plus de 4 Mo admis pour compression',async()=>{
  const signal=AbortSignal.timeout(5000);
  const read=(body,type='application/octet-stream')=>resourceReader(signal,{resolve:async()=>['93.184.216.34'],request:async()=>new Response(body,{headers:{'Content-Type':type,'Content-Length':String(body.length)}})});
  const font=Buffer.alloc(64);font.write('wOF2');font.writeUInt32BE(font.length,8);
  for(const kind of ['font','binary'])assert.equal((await read(font)(reference+'titre.woff2',kind)).type,'font/woff2');
  await assert.rejects(read(font)(reference+'titre.woff','binary'),/Signature/);
  await assert.rejects(read(Buffer.alloc(64))(reference+'titre.woff2','binary'),/Signature/);
  const video=Buffer.alloc(8095982);
  assert.equal((await read(video,'video/mp4')(reference+'intro.mp4','binary')).body.length,video.length);
  await assert.rejects(read(video,'font/woff2')(reference+'titre.woff2','binary'),/maximum 4000000/);
});

test('Chromium : lecture du CSS, interaction, page partielle et capture mobile sur une page fictive',async()=>{
  const view=await externalView({width:390,actions:[{action:'click',selector:'button'}]});
  assert.match(view.report.text,/Ouvert/);assert.equal(view.report.partial,true);
  assert.equal(view.report.styles.find(item=>item.tag==='H1').size,'42px');
  assert.equal(view.capture.width,390);assert.match(view.capture.jpeg,/^\/9j\//);
});

test('Inventaire : ouverture, CSS, défilement, vidéo, polices, URL redimensionnées et exclusion des liens signés',async()=>{
  const html=`<html><body style="height:2400px"><h1>Jardin</h1><div id="intro" style="position:fixed;inset:0;z-index:100">Ouverture</div>
    <div style="height:180px;background-image:url(/hero.avif?w=900&quality=80)"></div>
    <video poster="/poster.jpg"><source src="/intro.mp4"></video><link rel="preload" as="font" href="/text.woff2">
    <img src="/private.jpg?token=private"><script>setTimeout(()=>document.querySelector('#intro').remove(),950);
    addEventListener('scroll',()=>{if(scrollY>500)document.body.insertAdjacentHTML('beforeend','<img data-src="/lazy.png">')})</script></body></html>`;
  const {inventory,report}=await externalView({width:1440,html});
  assert.ok(report.settled);assert.doesNotMatch(report.text,/Ouverture/);
  const urls=inventory.map(m=>m.src);
  for(const file of ['hero.avif?w=900&quality=80','poster.jpg','intro.mp4','text.woff2','lazy.png'])assert.ok(urls.includes(reference+file),file);
  assert.doesNotMatch(JSON.stringify(inventory),/private/);
  assert.throws(()=>authorize('',reference+'a.png?token=secret',true,[reference+'a.png?token=secret']));
});

test('Recherche : seules les fiches non sensibles CC0 ou domaine public avec source valide sont proposées',async()=>{
  const item={url:reference+'garden.png',foreign_landing_url:reference+'credits',license:'cc0',license_url:'https://creativecommons.org/publicdomain/zero/1.0/',mature:false};
  const request=async(url,opts)=>{
    assert.equal(new URL(url).origin,'https://api.openverse.org');assert.equal(opts.redirect,'error');
    return Response.json({results:[item,{...item,url:reference+'a.jpg',license:'by-nc'},{...item,url:reference+'b.jpg',mature:true},{...item,url:'https://127.0.0.1/test.png'}]});
  };
  const signal=AbortSignal.timeout(1000);
  assert.deepEqual((await searchImages('hotel garden',signal,request)).map(m=>m.src),[item.url]);
  await assert.rejects(searchImages('https://hotel.example.org/',signal,request));
  assert.ok(mediaIssue({images:{visible:1,placeholders:2}},true));
  assert.ok(mediaIssue({images:{visible:0}},true));
  assert.equal(mediaIssue({images:{backgrounds:1}},true),'');
});

test('Média binaire : stockage privé, type falsifié refusé et lecture vidéo partielle',async()=>{
  const files=new Map(),bucket={put:async(k,v)=>files.set(k,v)};
  const body=Buffer.alloc(64);body.write('ftypisom',4);
  const meta=await saveBinary(bucket,{scope:'test',id:'one'},[],'intro.mp4',{body,type:'video/mp4'});
  await assert.rejects(saveBinary(bucket,{},[],'font.woff2',{body,type:'font/woff2'}));
  assert.equal(files.size,1);
  const state={selected:'demo',ticket:{key:'demo',expires:Date.now()+10000}};
  const store={get:async key=>key.endsWith('.json')?{json:async()=>({entries:[{path:'intro.mp4',size:64,offset:0,digest:meta.hash}],start:0})}:{arrayBuffer:async()=>body}};
  const reply=await servePreview(new Request('https://preview.example.org/__hws_preview/test/demo/intro.mp4',{headers:{Range:'bytes=4-7'}}),store,state,'test','https://preview.example.org');
  assert.equal(reply.status,206);assert.equal(await reply.text(),'ftyp');
});

test('Aperçu : un index pour 20 lectures concurrentes, contrôles à chaque accès et rotation de version',async()=>{
  let reads=0;
  const load=previewIndex(),origin='https://preview.example.test';
  const state={scope:'a',id:'b',selected:'v1',ticket:{key:'first',expires:Date.now()+30000}};
  const bucket={async get(){reads++;return {json:async()=>({entries:[{path:'index.html',size:5}],start:0})};}};
  const view=async(key='first')=>(await servePreview(new Request(`${origin}/__hws_preview/test/${key}/index.html`,{method:'HEAD'}),bucket,state,'test',origin,load)).status;
  assert.deepEqual(await Promise.all(Array.from({length:20},()=>view())),Array(20).fill(200));
  assert.equal(reads,1);
  state.ticket.expires=0;assert.equal(await view(),404);
  state.ticket={key:'second',expires:Date.now()+30000};state.selected='v2';
  assert.equal(await view(),404);assert.equal(reads,1);
  assert.equal(await view('second'),200);assert.equal(reads,2);
});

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
      const data=input.task==='reference'?await externalView(input.args):input.task==='compare'?await kit.compare(input.reference,input.preview,signal):
        input.task==='compile'?await kit.build(input.files,input.output,signal):input.task==='image'?await kit.image(input,input.format,signal):await kit.inspect(input.assets,{width:input.width,route:input.route,actions:input.actions},signal);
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
  assert.equal(first.calls,4);assert.equal(first.revision,2);
  assert.equal(first.review.decision,'verified');
  assert.equal(first.steps.filter(s=>s.title?.includes('Reprise automatique')).length,1);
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
  assert.equal((await turn('plan',1,'plan')).status,202);
  const planned=await settle();assert.equal(planned.state,'idle');assert.equal(planned.revision,4);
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

  await t.test('Un échec de compilation conserve le brouillon et le dernier aperçu après redémarrage',async()=>{
    const broken='<h1>Brouillon</h1><script type="module" src="./absent.js"></script>';
    assert.equal((await send('/sources','POST',{...edit,revision:5,text:broken})).status,202);
    const failed=await settle();
    assert.equal(failed.state,'failed');assert.equal(failed.build.phase,'failed');
    assert.equal(failed.build.revision,6);assert.equal(failed.selected,restored.selected);

    await worker.stop();worker=await start();
    const reopened=await settle();
    assert.equal(reopened.selected,restored.selected);assert.equal(reopened.revision,6);
    assert.equal((await (await send('/file?path=index.html')).json()).text,broken);
    const previewPath=new URL(reopened.preview).pathname;
    assert.match(await (await send(previewPath)).text(),/Initial/);

    assert.equal((await send('/sources','POST',{...edit,revision:reopened.revision})).status,202);
    const fixed=await settle();
    assert.equal(fixed.build.phase,'ready');assert.equal(fixed.build.revision,7);
    assert.notEqual(fixed.selected,restored.selected);
    const fixedPath=new URL(fixed.preview).pathname;
    assert.match(await (await send(fixedPath)).text(),/Modifié/);
    assert.equal((await send(previewPath)).status,404);
    const asset=await send(fixedPath+'images/test.webp');
    assert.equal(Buffer.from(await asset.arrayBuffer()).toString('ascii',8,12),'WEBP');
    for(const width of [390,1440])assert.equal((await send(`/proofs/${fixed.selected}/${width}`)).status,200);
  });
  await t.test('Sept outils : lecture, rendu, import, comparaison et revue entre alarmes',async()=>{
    assert.equal((await turn(prompt,6,'build')).status,202);
    const reviewed=await settle();
    assert.equal(reviewed.state,'idle',JSON.stringify(reviewed.steps.slice(-10)));
    assert.deepEqual(reviewed.review,{revision:8,decision:'verified',checks:1});
    for(const tool of ['webfetch','browse_web','inspect_design','capture_reference','import_image','compare_render','review_project']){
      assert.ok(reviewed.steps.some(s=>s.tool===tool&&s.state==='completed'),tool);
    }
    const photo=await send(new URL(reviewed.preview).pathname+'jardin.webp');
    assert.equal(Buffer.from(await photo.arrayBuffer()).toString('ascii',8,12),'WEBP');
  });
  await t.test('Visite dès la première consigne, sans demander au modèle de déclencher la lecture',async()=>{
    const fresh='b'.repeat(64);
    const data={...input,model:'fixture/routing',prompt:'Crée une page comme riad.example.net/fr/'};
    assert.equal((await send('','PUT',data,fresh)).status,202);
    const created=await settle(fresh);
    assert.equal(created.calls,1);assert.equal(created.steps[1].tool,'browse_web');
    assert.match(created.steps[1].title,/riad.example.net/);assert.equal(created.steps.at(-1).text,'Référence consultée.');
    assert.equal((await send('/prompts','POST',{model:'fixture/routing',requestId:randomUUID(),prompt:'Revois la référence sur mobile',expectedTurn:1},fresh)).status,202);
    const next=await settle(fresh);
    assert.equal(next.steps.at(-2).tool,'capture_reference');
    assert.equal(next.steps.at(-1).text,'Référence consultée.');
  });
  await t.test('Projet existant : référence sans commande, lien passif et repli HTML automatique',async()=>{
    async function ask(prompt,expectedTurn){
      assert.equal((await send('/prompts','POST',{model:'fixture/routing',agent:'plan',requestId:randomUUID(),prompt,expectedTurn})).status,202);
      return settle();
    }
    const routed=await ask('I want a homepage exactly the same as hotel.example.org .',7);
    assert.equal(routed.calls,1);assert.equal(routed.steps.at(-2).tool,'browse_web');assert.equal(routed.steps.at(-1).text,'Référence consultée.');
    const passive=await ask(`Link only: ${reference}`,8);
    assert.equal(passive.steps.at(-2).speaker,'user');assert.equal(passive.steps.at(-1).text,'Lien uniquement.');
    const fallback=await ask('Analyse https://villa.example.com/',9);
    assert.equal(fallback.steps.at(-1).text,'HTML uniquement.');assert.match(fallback.steps.at(-2).title,/HTML seul/);
    assert.equal(fallback.revision,8);
  });
  await t.test('Une page sans photo est corrigée avec un fond local de remplacement et ses crédits',async()=>{
    assert.equal((await turn(`Remplacement fictif ${reference} avec photos ${reference}manquant.jpg`,10,'build')).status,202);
    const final=await settle();
    assert.equal(final.state,'idle',JSON.stringify(final.steps.slice(-9)));
    assert.equal(final.build.phase,'ready');assert.equal(final.steps.at(-1).text,'Photo de remplacement.');
    const file=await (await send('/file?path=public/paysage.webp')).json();
    assert.equal(file.image.credit.license,'cc0');assert.equal(file.image.width,640);
  });
});
