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
import {auditIssues,previewIndex,saveBinary,servePreview} from './cloudflare/versions.mjs';
import {projectPages} from './cloudflare/reference.mjs';
import {searchCode,applyChanges} from './cloudflare/edits.mjs';
import {samplePage} from './cloudflare/consent-fixture.mjs';
import {retryDelay,parseMission,validateReview,auditChanges} from './cloudflare/mission.mjs';
import {providerLimit} from './provider-limit.ts';
import {projectReview} from './project-review.mjs';
import {DatabaseSync} from 'node:sqlite';
import {projectStore} from './cloudflare/storage.mjs';

test('Réplication SQLite : accusé perdu, attente persistante et conservation des messages suivants',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const storage={sql:{exec(query,...args){
    if(!args.length&&!query.startsWith('SELECT'))return db.exec(query);
    const statement=db.prepare(query);
    return query.startsWith('SELECT')?{toArray:()=>statement.all(...args)}:statement.run(...args.map(a=>a instanceof ArrayBuffer?new Uint8Array(a):a));
  }},transactionSync(fn){db.exec('BEGIN');try{fn();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
  let store=projectStore(storage);
  const state={scope:'a'.repeat(64),id:randomUUID(),conversationSize:0,steps:[]};
  store.put('state',state);
  for(let n=0;n<9;n++)store.message(state,'user',`Message ${n}`);
  const batches=[];
  const service={async appendMessages(rows){
    batches.push(rows);
    if(batches.length===1)throw Error('Contenu privé');
    return {stored:true};
  }};
  const due=await store.replicate(service,1000);
  assert.ok(due>=28000&&due<=31000);assert.deepEqual(store.get('replica-retry'),{at:due,failures:1});
  store=projectStore(storage);
  assert.equal(await store.replicate(service,due-1),due);assert.equal(batches.length,1);
  assert.equal(await store.replicate(service,due),due+1000);
  assert.deepEqual(batches[1],batches[0]);assert.equal(store.get('replica-retry'),null);
  await store.replicate(service,due+1000);await store.replicate(service,due+2000);
  assert.equal(batches.length,3);assert.deepEqual(batches[2].map(row=>row.seq),[9]);
});

test('Reprise limitée aux refus explicites, jamais sur quota, résultat incertain ou après deux tentatives',()=>{
  const refusal={status:429,...providerLimit(429,{},'75')};
  assert.equal(retryDelay(refusal),75000);
  assert.equal(retryDelay(refusal,2),undefined);
  for(const err of [{status:429},{status:429,...providerLimit(429,{message:'Daily request limit exceeded'},'1')},
    {status:402},{status:503},{...refusal,retryAfter:900},{status:502,reason:'stream_interrupted'}])assert.equal(retryDelay(err),undefined);
});

test('Revue : refus des oublis, mesures manquantes, preuves d’une autre version et alertes ignorées',()=>{
  const plan={intent:'change',requirements:['Adresse','Galerie'],routes:['/'],languages:['fr','ar'],compareReference:true};
  const parse=value=>parseMission({tool_calls:[{function:{name:'prepare_work',arguments:JSON.stringify(value)}}]},()=>true,true);
  assert.equal(parse({...plan,routes:['//exemple.net']}),undefined);
  assert.equal(parse({...plan,requirements:['Titre','Titre']}),undefined);
  const state={selected:'new',version:4,versions:[{rid:'new',revision:4}],build:{phase:'ready',revision:4}};
  const views=[{path:'/',lang:'fr',width:390,buttons:1,forms:0,images:1,controls:2,warnings:[]}];
  const job={mission:parse(plan),checklist:plan.requirements.map(requirement=>({requirement})),views,
    alerts:auditChanges([{...views[0],forms:1}],views)};
  const args={checks:[{requirement:'Adresse',status:'verified'}]};
  assert.throws(()=>validateReview(job,state,args),/requirement/);
  args.checks.push({requirement:'Galerie',status:'verified'});
  assert.throws(()=>validateReview(job,state,args),/regression/);
  args.checks.push({requirement:'Layout and regression',status:'verified'});
  assert.throws(()=>validateReview(job,state,args),/browser_session/);
  job.journeys=['/:390'];job.comparisons={390:'new',1440:'old'};
  assert.throws(()=>validateReview(job,state,args),/Compare/);
  job.comparisons[1440]='new';validateReview(job,state,args);
});

test('Audit : les deux contrôles doivent concerner le même export et couvrir les langues aux bonnes largeurs',()=>{
  const s={version:4,selected:'current',versions:[{rid:'current',revision:4}],build:{phase:'ready',revision:4}};
  const mission={intent:'audit',requirements:['Accueil'],languages:['fr','en']};
  const job={mission,audited:{390:'current',1440:'old'}};
  const args={checks:[{requirement:'Accueil',status:'verified'}]};
  assert.throws(()=>validateReview(job,s,args),/browser_session/);
  job.audited[1440]='current';validateReview(job,s,args);
  const report={path:'/',width:390,text:'Accueil',errors:[],views:[320,375,390,430,768].map(width=>({width,path:'/',lang:'fr',issues:[]}))};
  report.views.push({width:320,path:'/en/',lang:'en',issues:[]});
  assert.match(auditIssues(report,mission).join(' '),/No rendered en/);
  report.views.at(-1).width=390;assert.deepEqual(auditIssues(report,mission),[]);
  report.views[0].path='/en/';assert.match(auditIssues(report,mission).join(' '),/Missing viewport/);
});

test('Livraison : une liste raccourcie ne peut effacer une exigence de la mission',()=>{
  const state={selected:'new',version:4,versions:[{rid:'new',revision:4}],build:{phase:'ready',revision:4}};
  const job={mission:{intent:'change',requirements:['Français conservé','Anglais ajouté','Tarifs supprimés']},checklist:[{requirement:'Anglais ajouté'}]};
  const args={checks:[{requirement:'Anglais ajouté',status:'verified'}]};
  assert.throws(()=>validateReview(job,state,args),/every prior requirement/);
  args.checks=job.mission.requirements.map(requirement=>({requirement,status:'verified'}));
  validateReview(job,state,args);
});

test('Livraison : formulaires et sélecteurs exigent un parcours aux deux largeurs, sur la révision actuelle',()=>{
  const state={selected:'new',version:4,versions:[{rid:'new',revision:4}],build:{phase:'ready',revision:4}};
  const args={revision:4,checks:[{requirement:'Formulaire',status:'verified',evidence:'Contrôle du champ'}]};
  for(const counts of [{controls:1,forms:0},{controls:0,forms:1}]){
    const job={mission:{intent:'change',requirements:['Formulaire']},views:[390,1440].map(width=>({path:'/',width,buttons:0,...counts})),journeys:[]};
    const review=projectReview();
    for(const v of job.views)review.observe(4,{...v,views:[v],errors:[],overflow:false});
    assert.ok(review.record(4,args).error);
    assert.throws(()=>validateReview(job,state,args),/390px/);
    job.journeys=['/:390'];
    assert.throws(()=>validateReview(job,state,args),/1440px/);
    job.journeys.push('/:1440');validateReview(job,state,args);
    review.observe(4,{width:390,path:'/',actions:2,errors:[],overflow:false},true,true);
    assert.equal(review.record(4,args).decision,'verified');
    assert.ok(review.record(5,{...args,revision:5}).error);
  }
});

test('Modifications groupées : références, texte exact, renommage, suppression, remplacement et annulation en cas d’erreur',()=>{
  const files=new Map([['page.html','<a>Accueil</a>\n<img src="a.webp">'],['a.webp',{hash:'old'}],['new.webp',{hash:'new'}],['menu.js','a a'],['unused.js','']]);
  const apply=(changes,revision=1)=>applyChanges(files,{changes,revision},1,()=>true);
  const edit={op:'edit',path:'page.html',find:'a.webp',replace:'b.webp'};
  assert.equal(searchCode(files,{query:'a.webp',offset:0}).matches[0].line,2);
  const next=apply([edit,{op:'delete',path:'a.webp'},{op:'move',path:'new.webp',to:'b.webp'},{op:'delete',path:'unused.js'}]);
  assert.ok(next.get('page.html').includes('b.webp'));assert.equal(next.get('b.webp').hash,'new');assert.ok(!next.has('unused.js'));
  assert.throws(()=>apply([edit],0));
  for(const change of [{...edit,find:'a',path:'menu.js'},{op:'move',path:'menu.js',to:'../escape.js'},
    {op:'move',path:'menu.js',to:'.env'},{op:'delete',path:'missing'},{op:'move',path:'a.webp',to:'new.webp'},
    {op:'move',path:'a.webp',to:'x.js'},{op:'move',path:'a.webp',to:'menu.js/x.webp'}])assert.throws(()=>apply([edit,change]));
  assert.ok(files.get('page.html').includes('a.webp'));assert.equal(files.get('a.webp').hash,'old');
});

const reference='https://hotel.example.org/';
test('Studio authentifié : les routes de recette retirées sont fermées et le répertoire normal conserve ses limites',async t=>{
  const key=randomUUID();
  const worker=await unstable_dev('runner/cloudflare/identity-fixture.mjs',{config:'runner/cloudflare/identity-fixture.jsonc',local:true,ip:'127.0.0.1',port:0,inspectorPort:0,logLevel:'none',envFiles:['/dev/null'],persist:false,
    vars:{TEST_KEY:key},experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}});
  t.after(()=>worker.stop());
  const call=(path,body,context='',identity='sample')=>fetch(`http://127.0.0.1:${worker.port}${path}`,{
    method:body?'POST':'GET',headers:{'x-test':key,'Cf-Access-Jwt-Assertion':identity,Origin:'https://hws-site-builder-staging.validation.workers.dev','X-HWS-Context':context,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const normal='/api/';
  const denied=await call(normal+'projects',undefined,'','invalid');
  assert.equal(denied.status,403,(await denied.text()).slice(0,300));
  const context=async prefix=>(await (await call(prefix+'account')).json()).profile.contextId;
  const a=await context(normal);
  for(const path of ['/recette','/recette/','/recette/api/account','/recette/api/projects','/recette/api/lab'])assert.equal((await call(path)).status,404);
  assert.equal((await call(normal+'lab',{scenario:'atelier'},a)).status,404);
  const data=()=>({kind:'automation',name:'Recette',model:'fixture/model',prompt:'Test',requestId:randomUUID()});
  assert.equal((await call(normal+'projects',data(),'qa_'+a)).status,409);
  const first=await call(normal+'projects',data(),a);assert.equal(first.status,201);
  assert.equal((await call(normal+'projects',data(),a)).status,402);
  assert.equal((await call('/recette/api/projects/'+(await first.json()).id+'/kind')).status,404);
  const summary=await (await call(normal+'commerce')).json();assert.equal(summary.limit,1);assert.equal(summary.canPublish,false);
  const list=async p=>(await (await call(p+'projects')).json()).projects;
  assert.equal((await list(normal)).length,1);
});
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

test('File partagée : deux espaces simultanés, attente par espace, annulation et reprise sans doublon',{timeout:45000},async t=>{
  const key=randomUUID();
  await mkdir('.wrangler',{recursive:true});
  const path=await mkdtemp('.wrangler/queue-check-');
  let worker;
  t.after(async()=>{await worker?.stop();await rm(path,{recursive:true,force:true});});
  const start=()=>unstable_dev('runner/cloudflare/fixture.mjs',{config:'runner/cloudflare/fixture.jsonc',local:true,ip:'127.0.0.1',port:0,inspectorPort:0,logLevel:'none',envFiles:['/dev/null'],persist:true,persistTo:path,
    vars:{TEST_KEY:key,PREVIEW_ORIGIN:'https://preview.example.test'},
    experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}});
  worker=await start();
  function project(letter,prompt){
    const url=`/v1/workspaces/${randomUUID()}`;
    const input={name:'Essai',agent:'plan',model:'fixture/cloudflare',requestId:randomUUID(),prompt};
    const send=(method,path='',data)=>fetch(`http://127.0.0.1:${worker.port}`+url+path,{method,headers:{Authorization:`Bearer ${key}`,'X-HWS-Agent-Scope':letter.repeat(64),'content-type':'application/json'},body:JSON.stringify(data)});
    const start=async()=>assert.equal((await send('PUT','',input)).status,202);
    const stop=async runId=>assert.equal((await send('POST','/abort',{runId})).status,202);
    const until=async check=>{
      let s;
      for(let i=0;i<150;i++){
        s=await (await send('GET')).json();
        assert.equal(s.queueStep,undefined);assert.equal(s.token,undefined);
        if(check(s))return s;
        await wait(100);
      }
      assert.fail(`État inattendu : ${s.state}, ${s.pauseReason}`);
    };
    const retry=data=>send('POST','/retry',data);
    return {start,stop,until,retry};
  }
  const offline=project('7','File indisponible');
  const a=project('a','File bloquée'),b=project('b','File bloquée');
  const next=project('a','File courte'),other=project('e','File courte');
  const running=s=>s.state==='running',queued=s=>s.state==='queued'&&s.waitingSince;
  await offline.start();
  const unavailable=await offline.until(queued);assert.equal(unavailable.calls,1);
  await Promise.all([a.start(),b.start()]);
  const [one,two]=await Promise.all([a.until(running),b.until(running)]);
  await Promise.all([next.start(),other.start()]);
  const [pending,third]=await Promise.all([next.until(queued),other.until(queued)]);
  assert.equal(pending.calls,0);assert.equal(third.calls,0);
  await next.start();await next.stop(pending.runId);
  await b.stop(two.runId);
  const done=await other.until(s=>s.state==='idle');
  assert.equal(done.calls,1);assert.equal(done.waitingSince,undefined);assert.equal(done.conversationSize,2);
  const cancelled=await next.until(s=>s.state==='failed');
  assert.equal(cancelled.calls,0);assert.equal(cancelled.conversationSize,1);assert.equal(cancelled.retryAt,undefined);
  await a.stop(one.runId);
  const paused=await offline.until(s=>s.state==='paused');
  assert.equal(paused.pauseReason,'capacity');assert.equal(paused.calls,1);
  assert.equal(paused.canRetry,true);assert.equal(paused.waitingSince,undefined);
  assert.equal(paused.parkedRun,undefined);
  await worker.stop();worker=await start();
  assert.equal((await offline.until(s=>s.state==='paused')).calls,1);
  const retry={expectedTurn:paused.turn,revision:paused.revision,requestId:randomUUID()};
  assert.equal((await offline.retry({...retry,revision:paused.revision+1})).status,409);
  assert.equal((await offline.retry(retry)).status,202);
  assert.equal((await offline.retry(retry)).status,202);
  const resumed=await offline.until(s=>s.state==='idle');
  assert.equal(resumed.calls,2);assert.equal(resumed.turn,2);assert.equal(resumed.conversationSize,2);
  assert.equal(resumed.steps.filter(s=>s.tool==='list_files').length,1);
  assert.equal(resumed.steps.at(-1).text,'Lecture conservée.');
});

test('Cloudflare local : Durable Object, alarme, D1, R2, compilation, restauration, isolation et redémarrage',{timeout:240000},async t=>{
  const kit=await isolatedKit(),key=randomUUID(),scope='a'.repeat(64);
  const server=createServer(async(req,res)=>{
    if(req.headers.authorization!==`Bearer ${key}`)return res.writeHead(403).end();
    try{
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const input=JSON.parse(Buffer.concat(chunks));
      const signal=AbortSignal.timeout(70000);
      const data=input.task==='reference'?await externalView(input.args):input.task==='compare'?await kit.compare(input.reference,input.preview,signal):
        input.task==='compile'?await kit.build(input.files,input.output,signal):input.task==='image'?await kit.image(input,input.format,signal):input.task==='video'?await kit.video(input,signal):await kit.inspect(input.assets,{width:input.width,route:input.route,actions:input.actions},signal,input.audit);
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
  assert.equal(first.calls,5);assert.equal(first.revision,2);
  assert.equal(first.steps[1].tool,'prepare_work');
  assert.equal(first.review.decision,'verified');
  assert.equal(first.steps.filter(s=>s.title?.includes('Reprise automatique')).length,1);
  const url=new URL(first.preview);assert.equal(url.origin,'https://preview.example.test');
  assert.match(await (await send(url.pathname)).text(),/Initial/);
  assert.equal((await send(`/proofs/${first.selected}/390`)).status,200);
  assert.equal((await send(`/artifacts/${first.selected}`)).status,200);
  for(let i=0;i<50&&(await (await send('/replica')).json()).n<2;i++)await wait(100);
  assert.equal((await (await send('/replica')).json()).n,2);
  await t.test('D1 : refuser les lots mixtes, désordonnés ou non autorisés et annuler toute collision',async()=>{
    const append=rows=>fetch(`http://127.0.0.1:${worker.port}/replica-contract`,{method:'POST',headers:{Authorization:`Bearer ${key}`},body:JSON.stringify(rows)});
    const one={scope,project:'05a420c9-4dc7-4240-bc2d-90c9bff1ffbd',id:randomUUID(),speaker:'user',text:'A',seq:1,at:1};
    const two={...one,id:randomUUID(),seq:2,text:'B'};
    for(const rows of [[one,{...two,project:randomUUID()}],[one,{...two,scope:'b'.repeat(64)}],[two,one],[{...one,project:randomUUID()}]]){
      assert.equal((await append(rows)).status,403);
    }
    assert.equal((await append([two])).status,200);
    assert.equal((await append([two])).status,200);
    assert.equal((await append([one,{...two,text:'modifié'}])).status,403);
    assert.equal((await (await send('/replica')).json()).n,3);
  });
  const edit={action:'save',revision:2,path:'index.html',text:samplePage('<html lang="fr"><title>Test</title><h1>Modifié</h1></html>')};
  assert.equal((await send('/sources','POST',edit)).status,202);
  assert.equal((await send('/sources','POST',edit)).status,409);
  const edited=await settle();assert.equal(edited.build.phase,'ready');
  assert.equal(edited.verifiedRelease,undefined);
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
  assert.equal(inspected.state,'idle',JSON.stringify(inspected.steps.slice(-6)));
  assert.equal(inspected.verifiedRelease,restored.selected);assert.equal(inspected.review.decision,'verified');
  assert.equal(inspected.revision,restored.revision);assert.deepEqual(inspected.versions,restored.versions);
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
    assert.equal(failed.repairable,true);
    assert.equal((await send('/repair','POST',{revision:5,expectedTurn:failed.turn,model:input.model,requestId:randomUUID()})).status,409);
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
    const data={...input,model:'fixture/routing',agent:'plan',prompt:'Analyse riad.example.net/fr/'};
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
  await t.test('Une correction ne disparaît pas après reconstruction et sa vérification reste obligatoire',async()=>{
    const space='e'.repeat(64);
    assert.equal((await send('','PUT',input,space)).status,202);
    const initial=await settle(space);
    assert.equal(initial.state,'idle');
    assert.equal((await send('/prompts','POST',{model:input.model,prompt:'Correction avec oubli',expectedTurn:1,requestId:randomUUID()},space)).status,202);
    const corrected=await settle(space);
    assert.equal(corrected.state,'idle',JSON.stringify(corrected.steps.slice(-5)));
    assert.deepEqual(corrected.review,{decision:'verified',checks:2,revision:3});
    assert.equal(corrected.turn,2);assert.notEqual(corrected.selected,initial.selected);
    assert.equal(corrected.steps.at(-1).text,'Adresse vérifiée.');
    assert.match(await (await send(new URL(corrected.preview).pathname)).text(),/Place des Lys/);
  });
  await t.test('Une création sans rendu reste en pause ; une réponse manquante ne déclenche pas de boucle',async()=>{
    const space='f'.repeat(64);
    assert.equal((await send('','PUT',{...input,prompt:'Travail sans preuve'},space)).status,202);
    const blocked=await settle(space);
    assert.equal(blocked.pauseReason,'review');assert.equal(blocked.state,'paused');assert.equal(blocked.calls,3);
    assert.equal(blocked.conversationSize,1);assert.equal(blocked.canRetry,true);
    assert.equal((await send('/retry','POST',{requestId:randomUUID(),revision:0,expectedTurn:1},space)).status,202);
    const again=await settle(space);assert.equal(again.pauseReason,'review');assert.equal(again.conversationSize,1);
    assert.equal((await send('/prompts','POST',{model:input.model,prompt:'Coordonnées manquantes',expectedTurn:2,requestId:randomUUID()},space)).status,202);
    const question=await settle(space);
    assert.equal(question.pauseReason,'missing_input');assert.equal(question.state,'paused');assert.equal(question.calls,3);
    assert.equal(question.steps.at(-1).text,'Quel est votre numéro de téléphone ?');assert.ok(!question.canRetry);
  });
  await t.test('Une version compilée mais non revue ne remplace pas l’aperçu valide ; annulation possible',async()=>{
    const space='1'.repeat(64);
    assert.equal((await send('','PUT',input,space)).status,202);
    const original=await settle(space);
    assert.equal((await send('/prompts','POST',{model:input.model,prompt:'Modification sans revue',expectedTurn:1,requestId:randomUUID()},space)).status,202);
    const staged=await settle(space);
    assert.equal(staged.state,'paused');assert.equal(staged.pauseReason,'review');
    assert.equal(staged.revision,3);assert.equal(staged.build.revision,3);
    assert.equal(staged.selected,original.selected);assert.equal(staged.preview,original.preview);
    assert.equal(staged.versions.length,1);assert.equal(staged.previousRevision,2);
    assert.match((await (await send('/file?path=index.html','GET',undefined,space)).json()).text,/Candidat/);
    assert.equal((await send('/sources','POST',{action:'restore',revision:3},space)).status,202);
    const reverted=await settle(space);assert.equal(reverted.state,'idle');assert.equal(reverted.revision,4);
    assert.match((await (await send('/file?path=index.html','GET',undefined,space)).json()).text,/Initial/);
  });
  await t.test('Site bilingue : valider les menus sur les deux pages aux deux largeurs avant de livrer',async()=>{
    const space='3'.repeat(64);
    assert.equal((await send('','PUT',{...input,prompt:'Site bilingue avec menu'},space)).status,202);
    const initial=await (await send('','GET',undefined,space)).json();
    const follow={requestId:randomUUID(),expectedTurn:1,runId:initial.runId,prompt:'Supprime le menu',context:'editor',owner:false};
    const changed=send('/changes?since='+initial.activityId,'GET',undefined,space);
    assert.equal((await send('/defer','POST',follow,space)).status,202);
    assert.equal((await send('/defer','POST',follow,space)).status,202);
    assert.equal((await (await changed).json()).changed,true);
    assert.equal((await send('/defer','POST',{...follow,requestId:randomUUID()},space)).status,409);
    const result=await settle(space);
    assert.equal(result.state,'paused',JSON.stringify(result.steps.slice(-8)));
    assert.equal(result.followUp.stage,'confirm');assert.equal(result.followUp.context,undefined);
    assert.match(result.followUp.reason,/menu/);assert.equal(result.turn,1);
    assert.equal(result.steps.filter(s=>s.tool==='browser_session'&&s.state==='completed').length,4);
    assert.equal(result.steps.filter(s=>s.tool==='review_project'&&s.state==='error').length,1);
    assert.deepEqual(result.progress,{total:2,verified:2});
    assert.equal(result.conversationSize,2);
    assert.match(await (await send(new URL(result.preview).pathname+'en/')).text(),/House/);
    const approve={id:follow.requestId,revision:result.revision,action:'approve',context:'editor',owner:false};
    assert.equal((await send('/follow','POST',{...approve,context:'other'},space)).status,409);
    assert.equal((await send('/follow','POST',{...approve,revision:1},space)).status,409);
    assert.equal((await send('/follow','POST',approve,space)).status,202);
    const done=await settle(space);assert.equal(done.turn,2);assert.equal(done.conversationSize,4);assert.equal(done.followUp,undefined);
    assert.equal((await send('/follow','POST',approve,space)).status,409);
  });
  await t.test('Seule la préparation interrompue peut repartir, une fois, sur la même mission',async()=>{
    for(const [i,incident] of ['préparation','répétition','envoi','révision','mission','espace'].entries()){
      const space=String(5+i).padStart(64,'0');
      const request={...input,agent:'plan',prompt:`Incident : ${incident}`};
      assert.equal((await send('','PUT',request,space)).status,202);
      const result=await settle(space),safe=i===0;
      assert.equal(result.state,safe?'idle':'failed',incident);
      assert.equal(result.calls,safe?1:0,incident);assert.equal(result.runId,undefined);
      assert.equal(result.conversationSize,safe?2:1);
      assert.equal((await send('','PUT',request,space)).status,202);
      assert.equal((await settle(space)).turn,1);
    }
  });
  await t.test('Révocation entre deux écritures : conserver la première, refuser la seconde',async()=>{
    const space='0'.repeat(64);
    assert.equal((await send('','PUT',{...input,prompt:'Droits retirés en cours de lot'},space)).status,202);
    const result=await settle(space);
    assert.equal(result.pauseReason,'access');assert.equal(result.revision,1);
    assert.equal((await send('/file?path=index.html','GET',undefined,space)).status,404);
    assert.equal(result.selected,undefined);
  });
  await t.test('Capacité refusée avant compilation : sauvegarde unique et reprise persistante sans IA',async()=>{
    const space='4'.repeat(64);
    assert.equal((await send('','PUT',input,space)).status,202);
    const original=await settle(space);assert.equal(original.state,'idle');
    assert.equal((await send('/sources','POST',edit,space)).status,202);
    const snapshot=async()=> (await send('','GET',undefined,space)).json();
    for(let i=0;i<60&&!(await snapshot()).retryAt;i++)await wait(100);
    const queued=await snapshot();assert.ok(queued.retryAt>Date.now());assert.equal(queued.revision,3);
    assert.equal(queued.selected,original.selected);assert.equal(queued.state,'queued');
    assert.equal((await send('/sources','POST',edit,space)).status,409);
    await worker.stop();worker=await start();
    const done=await settle(space);assert.equal(done.state,'idle');assert.equal(done.revision,3);
    assert.equal(done.calls,original.calls);assert.equal(done.turn,original.turn);assert.equal(done.retryAt,undefined);
    assert.notEqual(done.selected,original.selected);assert.equal(done.versions.length,2);
  });
  await t.test('Compilation IA différée : ni nouvelle rédaction ni répétition des écritures du lot',async()=>{
    const space='5'.repeat(64);
    const snapshot=async()=> (await send('','GET',undefined,space)).json();
    assert.equal((await send('','PUT',input,space)).status,202);
    for(let i=0;i<60&&!(await snapshot()).retryAt;i++)await wait(100);
    const pending=await snapshot();assert.ok(pending.retryAt>Date.now());
    assert.equal(pending.calls,2);assert.equal(pending.revision,2);
    await worker.stop();worker=await start();
    const done=await settle(space);
    assert.equal(done.state,'idle');assert.equal(done.calls,first.calls);
    assert.equal(done.revision,2);assert.equal(done.review.decision,'verified');
    assert.equal(done.steps.filter(step=>step.tool==='write_file').length,2);
    assert.equal(done.steps.filter(step=>step.tool==='build_project').length,1);
    assert.equal(done.conversationSize,2);
  });
  await t.test('Limitation après lecture : redémarrage, reprise du même tour et arrêt manuel',async()=>{
    const space='2'.repeat(64);
    const startInput={...input,agent:'plan',prompt:'Attente temporaire'};
    const snapshot=async()=> (await send('','GET',undefined,space)).json();
    assert.equal((await send('','PUT',startInput,space)).status,202);
    for(let i=0;i<60&&!(await snapshot()).retryAt;i++)await wait(100);
    const pending=await snapshot();assert.equal(pending.state,'queued');assert.ok(pending.retryAt>Date.now());
    assert.equal(pending.calls,1);assert.equal(pending.conversationSize,1);
    assert.equal((await send('','PUT',startInput,space)).status,202);
    await worker.stop();worker=await start();
    assert.equal((await snapshot()).runId,pending.runId);
    const resumed=await settle(space);
    assert.equal(resumed.state,'idle');assert.equal(resumed.calls,2);assert.equal(resumed.turn,1);
    assert.equal(resumed.retryAt,undefined);assert.equal(resumed.conversationSize,2);
    assert.equal(resumed.steps.filter(step=>step.tool==='list_files').length,1);
    assert.equal(resumed.steps.at(-1).text,'Analyse reprise.');
    const ask=(prompt,expectedTurn)=>send('/prompts','POST',{prompt,expectedTurn,requestId:randomUUID(),model:input.model},space);
    assert.equal((await ask('Interruption du flux',1)).status,202);
    const stopped=await settle(space);assert.equal(stopped.state,'failed');assert.equal(stopped.retryAt,undefined);
    assert.equal((await ask('Attente temporaire',2)).status,202);
    for(let i=0;i<60&&!(await snapshot()).retryAt;i++)await wait(100);
    const queued=await snapshot();assert.ok(queued.retryAt);
    assert.equal((await send('/abort','POST',{runId:queued.runId},space)).status,202);
    const aborted=await snapshot();assert.equal(aborted.retryAt,undefined);assert.equal(aborted.state,'failed');
  });
});
