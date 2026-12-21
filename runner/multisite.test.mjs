import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {chromium} from 'playwright';
import {unstable_dev} from 'wrangler';
import {localAgent} from './local-agent.mjs';
import {artifacts} from './artifacts.mjs';
import {workspacePath} from '../src/site/automation.ts';
import {conversations,localReplica} from './conversations.mjs';
import {fairSlots,workspaceContext} from './work-scheduler.mjs';

async function openRuntime(options) {
  const token=randomUUID();
  const engine=localAgent({token,previewOrigin:'http://localhost:8830',database:':memory:',safePath:workspacePath,...options});
  engine.server.listen(0,'127.0.0.1');await once(engine.server,'listening');
  const origin=`http://127.0.0.1:${engine.server.address().port}`;
  const request=({id,scope},path='',method='GET',data)=>fetch(`${origin}/v1/workspaces/${id}${path}`,{
    method,headers:{authorization:`Bearer ${token}`,'x-hws-agent-scope':scope},body:JSON.stringify(data),
  });
  return {request,stop:engine.stop};
}
const modelName='fixture/multi';
const site=n=>({id:randomUUID(),scope:n.toString(16).padStart(64,'0')});
const createInput=prompt=>({requestId:randomUUID(),name:'Recette',model:modelName,prompt});

test('moteur unique : double ouverture refusée, arrêt attendu et reçu conservé sans rejeu',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'hws-lock-'));
  const database=join(directory,'runtime.sqlite');
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  const client=site(1),input=createInput('Essai interruption');let calls=0,engine;
  const options={database,inference:async(action,data,signal)=>{
    if(action==='models')return [{id:modelName}];
    calls++;started.resolve();await finish.promise;signal.throwIfAborted();
  }};
  try {
    engine=await openRuntime(options);
    assert.equal((await engine.request(client,'','PUT',input)).status,200);
    await started.promise;
    await assert.rejects(openRuntime(options),{code:'HWS_STORE_BUSY'});
    const stopping=engine.stop();assert.equal(engine.stop(),stopping);
    await assert.rejects(openRuntime(options),{code:'HWS_STORE_BUSY'});
    finish.resolve();await stopping;
    engine=await openRuntime(options);
    const snapshot=await (await engine.request(client)).json();
    assert.equal(snapshot.state,'failed');assert.match(snapshot.error,/interrompue/);
    assert.equal((await engine.request(client,'','PUT',input)).status,200);
    assert.equal(calls,1);
    assert.equal((await (await engine.request(client,'/conversation')).json()).messages.length,1);
  } finally {finish.resolve();await engine?.stop();await rm(directory,{recursive:true,force:true});}
});

test('reprise après arrêt brutal : aucune compilation ni étape fantôme dans la vue',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'hws-recovery-'));
  const database=join(directory,'runtime.sqlite');
  const client=site(1);let engine;
  const options={database,inference:async()=>{throw Error('Aucune inférence attendue');}};
  try {
    engine=await openRuntime(options);await engine.stop();
    const db=new DatabaseSync(database);
    const state={...client,state:'running',version:4,model:modelName,files:[['note.txt','préservé']],messages:[],
      build:{phase:'checking',revision:4,detail:'Vérification'},steps:[{type:'tool',tool:'build_project',id:randomUUID(),state:'running'}]};
    try {
      for(const table of ['sessions','session_views'])db.prepare(`INSERT INTO ${table} VALUES(?,?,?)`).run(client.id,client.scope,JSON.stringify(state));
    } finally {db.close();}
    engine=await openRuntime(options);
    const snapshot=await (await engine.request(client)).json();
    assert.equal(snapshot.state,'failed');assert.equal(snapshot.build.phase,'failed');
    assert.equal(snapshot.steps[0].state,'error');assert.equal(snapshot.canRetry,false);
    assert.equal((await (await engine.request(client,'/file?path=note.txt')).json()).text,'préservé');
  } finally {await engine?.stop();await rm(directory,{recursive:true,force:true});}
});

test('échec de sélection : annuler la nouvelle version, ses captures et la purge des six précédentes',async()=>{
  const db=new DatabaseSync(':memory:');
  const kit={build:async()=>({assets:[['index.html','T0s=']],bytes:2}),inspect:async(_,opts)=>({
    report:{width:opts.width,path:'/',title:'Test',text:'OK',h1:1,lang:'fr',errors:[],overflow:false},capture:'/9j/2Q=='})};
  const releases=artifacts(db,kit,'http://localhost:8830');
  const s={...site(1),version:0,files:[]};
  const build=callback=>releases.build(s,{directory:'dist'},new AbortController().signal,callback);
  try {
    for(let n=1;n<=6;n++){s.version=n;await build(()=>{});}
    const previous=releases.list(s),selected=s.artifact;
    s.version++;
    await assert.rejects(build(phase=>{if(phase==='ready')throw Error('Échec de sauvegarde');}),/Échec de sauvegarde/);
    assert.equal(s.artifact,selected);assert.deepEqual(releases.list(s),previous);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM proofs').get().n,12);
    for(const row of previous)assert.ok(releases.proof(s,row.rid,390).length);
  } finally {await releases.shutdown();db.close();}
});

test('redémarrage sur disque : historique, reçus et isolation conservés, aucune nouvelle inférence',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'hws-multisite-'));
  let calls=0,engine;
  const options={database:join(directory,'runtime.sqlite'),inference:async action=>{
    if(action==='models')return [{id:modelName}];calls++;return {content:'Enregistré.'};
  }};
  const project=site(1),input=createInput('Projet de recette');
  try {
    engine=await openRuntime(options);
    assert.equal((await engine.request(project,'','PUT',input)).status,200);
    const page=await (await engine.request(project,'/conversation')).json();
    assert.equal(page.messages.length,2);
    await engine.stop();engine=undefined;
    engine=await openRuntime(options);
    assert.equal((await engine.request(project,'','PUT',input)).status,200);
    assert.equal(calls,1);
    assert.deepEqual(await (await engine.request(project,'/conversation')).json(),page);
    assert.equal((await engine.request({...project,scope:site(2).scope},'/conversation')).status,404);
  } finally {await engine?.stop();await rm(directory,{recursive:true,force:true});}
});

test('un client saturé ne monopolise pas le moteur ; refuser avant tout débit ou création partielle',async()=>{
  const gate=Promise.withResolvers();let calls=0;
  const engine=await openRuntime({maxPerScope:2,maxActive:3,inference:async action=>{
    if(action==='models')return [{id:modelName}];calls++;await gate.promise;return {content:'OK'};
  }});
  try {
    const projects=[site(1),site(1),site(1),site(2),site(3)];
    for(const [index,expected] of [200,200,429,200,429].entries()) {
      assert.equal((await engine.request(projects[index],'','PUT',createInput('Test'))).status,expected);
    }
    assert.equal(calls,3);assert.equal((await engine.request(projects[2])).status,404);
    gate.resolve();await wait(10);
    assert.equal((await engine.request(projects[2],'','PUT',createInput('Test'))).status,200);
  } finally {gate.resolve();await engine.stop();}
});

test('charge HTTP locale : 1000 espaces, 100 lecteurs simultanés, aucun mélange de messages', {timeout:60000},async t=>{
  const engine=await openRuntime({inference:async(action,input)=>action==='models'?[{id:modelName}]:{content:`Réponse ${input.messages.at(-1).content}`}});
  const clients=Array.from({length:1000},(_,i)=>site(i+1));
  const times=[];
  try {
    for(let offset=0;offset<clients.length;offset+=20)await Promise.all(clients.slice(offset,offset+20).map(async c=>{
      const response=await engine.request(c,'','PUT',createInput(c.id));assert.equal(response.status,200);await response.json();
    }));
    const start=performance.now();
    for(let offset=0;offset<clients.length;offset+=100)await Promise.all(clients.slice(offset,offset+100).map(async c=>{
      const sent=performance.now();const r=await engine.request(c,'/conversation');assert.equal(r.status,200);
      const page=await r.json();times.push(performance.now()-sent);
      assert.deepEqual(page.messages.map(m=>m.text),[c.id,`Réponse ${c.id}`]);
    }));
    times.sort((a,b)=>a-b);
    t.diagnostic(`HTTP local, SQLite mémoire : ${times.length} lectures, p95 ${times[949].toFixed(1)} ms, ${Math.round(times.length*1000/(performance.now()-start))} lectures/s`);
  } finally {await engine.stop();}
});

test('ordonnancement : équité, saturation, arrêt en attente et libération après erreur',async()=>{
  const run=fairSlots(1,3),order=[];
  const hold=Promise.withResolvers(),abort=new AbortController();
  const schedule=(scope,id,signal=new AbortController().signal)=>workspaceContext.run(scope,()=>run(signal,async()=>{
    assert.equal(workspaceContext.getStore(),scope);order.push(id);
    if(id===1)await hold.promise;
    if(id===3)throw Error('test');
  }));
  const first=schedule('A',1),second=schedule('A',2),third=assert.rejects(schedule('B',3),/test/);
  const stopped=assert.rejects(schedule('B',4,abort.signal),{name:'AbortError'});
  await assert.rejects(schedule('C',5),{status:429});abort.abort();hold.resolve();
  await Promise.all([first,second,third,stopped]);assert.deepEqual(order,[1,3,2]);
});

test('journal : 1000 espaces distincts, pagination, reprise de la réplication après redémarrage',async()=>{
  const db=new DatabaseSync(':memory:');
  const s={scope:'a',id:randomUUID()};
  const write=(target,n)=>({speaker:n%2?'user':'agent',text:`${target.scope} : ${n}`,id:randomUUID()});
  let history=conversations(db,async()=>{throw Error('offline');});
  for(let n=1;n<=85;n++)history.record(s,write(s,n));
  await history.flush();history.close();
  const sent=[];
  history=conversations(db,async rows=>sent.push(...rows));
  db.exec('UPDATE conversation_messages SET retry_at=0');
  for(let i=0;i<12;i++)await history.flush();
  assert.equal(sent.length,85);
  let before,all=[];
  do {
    const page=history.read(s,before);all=[...page.messages,...all];before=page.before;
  } while(before);
  assert.deepEqual(all.map(m=>m.seq),Array.from({length:85},(_,i)=>i+1));
  for(let i=0;i<1000;i++) {
    const other={scope:String(i),id:s.id};
    history.record(other,write(other,i));
    assert.deepEqual(history.read(other).messages.map(m=>m.text),[`${i} : ${i}`]);
  }
  history.close();db.close();
});

test('parallélisme réel HTTP : deux sites indépendants, même tour sérialisé, isolation entre clients et repli D1', {timeout:90000},async()=>{
  const token=randomUUID(),port=8828,origin=`http://127.0.0.1:${port}`,model='fixture/multi';
  const holds=new Map();let worker,browser,copied=0;
  const replica=localReplica(port,token);
  const engine=localAgent({token,database:':memory:',previewOrigin:'http://localhost:8830',safePath:workspacePath,
    replicate:async rows=>{await replica(rows);copied+=rows.length;},
    inference:async(action,data,signal)=>{
      if(action==='models')return [{id:model,label:'Simulation',provider:'Test'}];
      const prompt=data.messages.findLast(m=>m.role==='user').content;
      if(data.messages.at(-1).role==='tool')return {content:'Fichier enregistré.'};
      if(prompt.startsWith('écrire')) {
        const hold=Promise.withResolvers();holds.set(prompt,hold);
        signal.addEventListener('abort',()=>hold.reject(signal.reason),{once:true});
        await hold.promise;
        return {tool_calls:[{id:randomUUID(),type:'function',function:{name:'write_file',arguments:JSON.stringify({path:'notes.txt',content:prompt})}}]};
      }
      return {content:'Réponse : '+prompt};
    }});
  engine.server.listen(0,'127.0.0.1');await once(engine.server,'listening');
  try {
    worker=await unstable_dev('src/edge/index.ts',{config:'wrangler.jsonc',envFiles:['/dev/null'],local:true,ip:'127.0.0.1',port,inspectorPort:0,logLevel:'none',persist:false,
      vars:{DEMO_MODE:'1',HWS_COMMERCE:'trial',HWS_LOCAL_MULTISITE:'1',AI_MODE:'off',HWS_AGENT_LOCAL_ORIGIN:`http://127.0.0.1:${engine.server.address().port}`,HWS_AGENT_LOCAL_TOKEN:token},
      experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}});
    browser=await chromium.launch();
    const ctx=await browser.newContext({baseURL:origin,viewport:{width:390,height:844},hasTouch:true,reducedMotion:'reduce'});
    ctx.setDefaultTimeout(10000);
    const outsider=await browser.newContext({baseURL:origin});
    const request=ctx.request;
    await request.get('/api/projects');await outsider.request.get('/api/projects');
    const post=(path,data,client=request)=>client.post(path,{headers:{origin},data});
    async function create(name) {
      const result=await post('/api/projects',{kind:'automation',name,model,prompt:`Créer ${name}`,requestId:randomUUID()});
      assert.equal(result.status(),201);const {id}=await result.json();
      return {id,path:`/api/projects/${id}/automation`};
    }
    const a=await create('Atelier A'),b=await create('Atelier B');
    const state=async site=>(await request.get(site.path)).json();
    async function until(condition) {
      for(let i=0;i<200;i++){if(await condition())return;await wait(30);}
      throw Error('Condition non atteinte');
    }
    const send=(site,prompt,expectedTurn,requestId=randomUUID())=>post(site.path+'/prompts',{model,prompt,expectedTurn,requestId});
    const dashboard=await ctx.newPage();await dashboard.goto('/');
    await dashboard.getByRole('button',{name:'Refuser l’optionnel'}).tap();
    const open=async name=>{
      const popup=ctx.waitForEvent('page');await dashboard.getByRole('link',{name:`Nouvel onglet : ${name}`}).tap();
      const page=await popup;await page.getByLabel('Votre consigne').waitFor();return page;
    };
    for(const [width,height] of [[320,740],[390,844],[430,932],[844,390],[1365,850]]) {
      await dashboard.setViewportSize({width,height});
      const link=dashboard.getByRole('link',{name:'Nouvel onglet : Atelier A'});
      assert.equal(await link.evaluate(el=>el.getBoundingClientRect().height>=44&&el.getBoundingClientRect().width>=44&&document.documentElement.scrollWidth<=innerWidth),true);
    }
    const one=await open('Atelier A'),two=await open('Atelier B'),same=await open('Atelier A');
    for(const [page,text] of [[one,'brouillon A'],[two,'brouillon B'],[same,'autre onglet']])await page.getByLabel('Votre consigne').fill(text);
    for(const [page,text] of [[one,'brouillon A'],[two,'brouillon B'],[same,'autre onglet']]) {
      await page.reload();const input=page.getByLabel('Votre consigne');await input.waitFor();assert.equal(await input.inputValue(),text);
    }
    await one.bringToFront();
    const field=one.getByLabel('Votre consigne');
    await field.fill('Envoyé depuis le premier onglet');
    await one.getByRole('button',{name:'Envoyer',exact:true}).tap();
    await until(async()=>(await state(a)).turn===2);
    await same.bringToFront();
    await same.getByText('Réponse : Envoyé depuis le premier onglet',{exact:true}).waitFor();
    assert.equal(await same.getByLabel('Votre consigne').inputValue(),'autre onglet');
    const key=randomUUID();
    const results=await Promise.all([send(a,'écrire A',2,key),send(a,'écrire A',2,key),send(b,'écrire B',1)]);
    assert.deepEqual(results.map(r=>r.status()),[202,202,202]);
    await until(()=>holds.size===2);
    assert.equal((await send(a,'Intrus',3)).status(),409);
    assert.equal((await send(a,'différent',2,key)).status(),409);
    const runA=(await state(a)).runId,runB=(await state(b)).runId;
    assert.ok(runA&&runB&&runA!==runB);
    assert.equal((await post(a.path+'/abort',{runId:runB})).status(),409);
    assert.equal((await post(a.path+'/abort',{runId:runA},outsider.request)).status(),404);
    assert.equal((await post(a.path+'/abort',{runId:runA})).status(),200);
    assert.equal((await state(b)).state,'running');holds.get('écrire B').resolve();
    await until(async()=>(await state(b)).state==='idle');
    assert.equal((await request.get(a.path+'/file?path=notes.txt')).status(),404);
    assert.equal((await (await request.get(b.path+'/file?path=notes.txt')).json()).text,'écrire B');
    assert.equal((await send(b,'ancien onglet',1)).status(),409);
    assert.equal((await request.get(b.path+'/conversation?before=-1')).status(),422);
    assert.equal((await request.get(b.path+'/conversation?before=1%20OR%201')).status(),422);
    assert.equal((await outsider.request.get(b.path+'/conversation')).status(),404);
    assert.equal((await request.post(b.path+'/prompts',{headers:{origin:'https://example.org'},data:{}})).status(),403);
    for(let i=0;i<5;i++)assert.equal((await send(b,`Suite B ${i}`,2+i)).status(),202);
    await two.reload();await two.getByRole('button',{name:'Messages précédents'}).tap();
    const dialog=two.getByRole('dialog',{name:'Conversation du site'});
    await dialog.getByText('Suite B 4',{exact:true}).waitFor();
    await dialog.getByText('Plus anciens').tap();await dialog.getByText('Créer Atelier B',{exact:true}).waitFor();
    assert.ok(!(await dialog.innerText()).includes('Atelier A'));
    const archive=archived=>request.patch(`/api/projects/${a.id}/archive`,{headers:{origin},data:{archived}});
    assert.equal((await archive(true)).status(),200);
    assert.equal((await request.get(a.path+'/conversation')).status(),423);
    assert.equal((await send(a,'Archivé',3)).status(),423);
    assert.equal((await request.get(b.path+'/conversation')).status(),200);
    assert.equal((await archive(false)).status(),200);
    assert.equal((await (await request.get(a.path+'/conversation')).json()).messages.length,5);
    const competitors=await Promise.all([send(a,'Demande parallèle 1',3),send(a,'Demande parallèle 2',3)]);
    assert.deepEqual(competitors.map(r=>r.status()).sort(),[202,409]);
    await until(()=>copied>=21);
    engine.server.close();engine.server.closeAllConnections();
    assert.equal((await outsider.request.get(b.path+'/conversation')).status(),404);
    const replicaPage=await (await request.get(b.path+'/conversation')).json();
    assert.equal(replicaPage.source,'replica');assert.equal(replicaPage.messages.at(-1).text,'Réponse : Suite B 4');
    await two.reload();await two.getByRole('button',{name:'Lire la copie de secours'}).tap();
    await dialog.getByText(/Copie de secours/).waitFor();
    await dialog.getByText('Suite B 4',{exact:true}).waitFor();
    assert.equal(await two.getByRole('button',{name:'Envoyer',exact:true}).isDisabled(),true);
  } finally {await browser?.close();await engine.stop();await worker?.stop();}
});
