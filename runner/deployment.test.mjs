import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID,generateKeyPairSync} from 'node:crypto';
import {Deployments} from '../src/edge/deployment.ts';
import {hostingStatus,deliverSite} from '../src/edge/hosting.ts';
import demo,{demoOrigin,demoKey} from '../src/edge/demo-site.ts';
import {githubApp,pushSiteSnapshot,repositoryEligibility} from './site-repositories.mjs';

function memory(){
  const rows=new Map();
  return {kv:{get:key=>structuredClone(rows.get(key)),put:(key,value)=>rows.set(key,structuredClone(value))},
    transactionSync:work=>work(),setAlarm:async()=>{}};
}
test('Démonstration : origine fixe, lecture seule, aucune donnée de session et aucune réponse sans version active',async()=>{
  let calls=0;
  const env={RELEASE:{async fetch(req){
    calls++;assert.equal(req.url,demoOrigin+'/');assert.equal(req.headers.has('Cookie'),false);
    return calls===1?new Response('privé'):new Response('public',{headers:{'X-HWS-Release':randomUUID()}});
  }}};
  for(const [url,method] of [['https://other.example.org/','GET'],[demoOrigin+'/api/projects','GET'],[demoOrigin+'/__hws_preview/','GET'],[demoOrigin+'/','POST']]){
    assert.equal((await demo.fetch(new Request(url,{method}),env)).status,404);
  }
  assert.equal(calls,0);
  const request=new Request(demoOrigin+'/?test=1',{headers:{Cookie:'fictif=1'}});
  assert.equal((await demo.fetch(request,env)).status,404);
  const page=await demo.fetch(request,env);assert.equal(await page.text(),'public');assert.match(page.headers.get('X-Robots-Tag'),/noindex/);
  const project=randomUUID();
  const bucket={get:async()=>({json:async()=>({scope:'demo',project:randomUUID(),generation:1,current:randomUUID(),history:[]})})};
  assert.equal((await deliverSite(bucket,request,demoKey(project),async()=>assert.fail('Projet non autorisé'),false,project)).status,404);
});
test('Seul le projet de démonstration explicitement désigné peut être admis après sa création',()=>{
  const id=randomUUID(),site={id},other={id:randomUUID()};
  const env={HWS_REPO_SYNC:'1',HWS_GITHUB_APP_KEY:'fixture'};
  assert.equal(repositoryEligibility(env,site),undefined);
  env.HWS_DEMO_PROJECT=id;
  assert.equal(repositoryEligibility(env,site),'eligible');
  assert.equal(repositoryEligibility({...env,HWS_GITHUB_APP_ID:'123'},site),'blocked');
  assert.equal(repositoryEligibility({...env,HWS_GITHUB_INSTALLATION_ID:'456'},site),'blocked');
  assert.equal(repositoryEligibility(env,other),undefined);
  assert.equal(repositoryEligibility({...env,HWS_GITHUB_APP_KEY:undefined},site),'blocked');
  assert.equal(repositoryEligibility({...env,HWS_REPO_SYNC:'0'},site),undefined);
  assert.equal(repositoryEligibility(env,{...other,repositoryEligible:true}),'blocked');
  assert.equal(repositoryEligibility(env,{...other,repositoryEligible:true,repositoryOrganizationId:241298485}),'blocked');
  assert.equal(repositoryEligibility(env,{...other,repositoryEligible:true,repositoryOrganizationId:225894232}),'eligible');
});
test('Application dédiée : refus des accès globaux, du dépôt technique et des permissions incorrectes avant émission du jeton',async t=>{
  const installation={id:198521769,app_id:6432351,target_type:'Organization',account:{login:'HWS-Development',id:225894232},
    repository_selection:'selected',permissions:{administration:'write',contents:'write',organization_administration:'read'}};
  const requests=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(url==='https://api.github.com/app/installations/198521769')return Response.json(installation);
    assert.equal(url,'https://api.github.com/app/installations/198521769/access_tokens');
    requests.push(JSON.parse(options.body));return Response.json({token:'test'});
  });
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const authorize=githubApp({privateKey});
  await assert.rejects(authorize(1515125225));
  installation.repository_selection='all';await assert.rejects(authorize());
  installation.repository_selection='selected';installation.permissions.contents='read';await assert.rejects(authorize(45));
  assert.equal(requests.length,0);
  installation.permissions.contents='write';await authorize(45);
  assert.deepEqual(requests,[{repository_ids:[45],permissions:{contents:'write'}}]);
});
function repository(){
  const state={head:'a'.repeat(40),created:0,pushed:0,blobs:0,policy:'write'};
  const authorize=async id=>async(path,method='GET',body)=>{
    if(path==='/orgs/HWS-Development')return {login:'HWS-Development',id:225894232,default_repository_permission:state.policy};
    if(path==='/orgs/HWS-Development/repos'){
      state.created++;assert.equal(id,undefined);assert.equal(body.private,true);assert.match(body.name,/^hws-site-[a-f0-9]{24}$/);
      if(state.collision)throw Error('collision');
      return state.repo={owner:{id:225894232},id:93,private:true,visibility:'private',full_name:'HWS-Development/'+body.name,default_branch:'main'};
    }
    const base='/repos/'+state.repo.full_name;
    assert.equal(id,93);assert.ok(path.startsWith(base));
    if(path===base)return state.repo;
    if(path.endsWith('/git/ref/heads/main'))return {object:{sha:state.head}};
    if(path.endsWith('/git/commits/'+state.head))return {parents:[],sha:state.head,tree:{sha:'b'.repeat(40)}};
    if(path.endsWith('/git/trees/'+'b'.repeat(40)))return {tree:[{path:'README.md',type:'blob'}]};
    if(path.endsWith('/git/blobs')){state.blobs++;return {sha:'c'.repeat(40)};}
    if(path.endsWith('/git/trees')){state.tree=body.tree;return {sha:'d'.repeat(40)};}
    if(path.endsWith('/git/commits')){assert.deepEqual(body.parents,[state.head]);return {sha:'e'.repeat(40)};}
    if(method==='PATCH'&&path.endsWith('/git/refs/heads/main')){
      assert.equal(body.force,false);state.head=body.sha;state.pushed++;
      if(state.lost)throw Error('connection lost');
      return {};
    }
    assert.fail('Unexpected request');
  };
  const args={scope:'space',project:randomUUID(),rid:randomUUID(),revision:1,files:[['index.html','hello']],allowed:()=>true,guard:async()=>true,authorize,store:memory().kv};
  return {state,args,run:()=>pushSiteSnapshot(args)};
}

test('Dépôts Cloudflare : une ancienne destination ou un propriétaire différent bloquent la synchronisation',async()=>{
  const {args,state,run}=repository();
  const name='hws-site-'+createHash('sha256').update(`${args.scope}:${args.project}`).digest('hex').slice(0,24);
  let calls=0;
  const authorize=args.authorize;args.authorize=async id=>{calls++;return authorize(id);};
  for(const record of [{name},{name,organization:'CentraGlobal',organizationId:241298485,id:93}]){
    args.store.put('publication-repository',record);await assert.rejects(run);
  }
  assert.equal(calls,0);
  args.store=memory().kv;await run();
  assert.equal(state.repo.full_name,`HWS-Development/${name}`);
  state.repo.owner.id=241298485;await assert.rejects(run);assert.equal(state.pushed,1);
});

test('Droits hérités : exiger Write et une politique vérifiable avant toute création',async()=>{
  const {state,run}=repository();
  for(const policy of [null,undefined,'none','read','admin']){
    state.policy=policy;await assert.rejects(run);
    assert.equal(state.created,0);assert.equal(state.pushed,0);
  }
  state.policy='write';await run();assert.equal(state.created,1);assert.equal(state.pushed,1);
  assert.equal(state.repo.private,true);
});

test('Dépôt par site : lots bornés et reprise après une réponse de push perdue sans double écriture',async()=>{
  const {state,args,run}=repository();
  for(let i=0;i<7;i++)args.files.push([`assets/${i}.webp`,{base64:'YQ=='}]);
  assert.deepEqual(await run(),{done:false});assert.equal(state.blobs,6);
  state.lost=true;await assert.rejects(run,/connection lost/);
  assert.deepEqual(await run(),{done:true});
  assert.equal(state.created,1);assert.equal(state.pushed,1);assert.equal(state.blobs,7);
  assert.deepEqual(state.tree.map(row=>row.path),args.files.map(([path])=>path));
  state.head='f'.repeat(40);await assert.rejects(run);assert.equal(state.pushed,1);
});

test('Dépôt par site : aucun rattachement après collision ; droits, contenu et identité contrôlés',async()=>{
  const {state,args,run}=repository();
  args.files.push(['.github/workflows/site.yml','blocked']);await assert.rejects(run);args.files.pop();
  args.guard=async()=>false;await assert.rejects(run);assert.equal(state.created,0);
  args.guard=async()=>true;state.collision=true;await assert.rejects(run,/collision/);
  state.collision=false;await assert.rejects(run);assert.equal(state.created,1);assert.equal(state.pushed,0);
  const other=repository();await other.run();other.state.repo.id=94;await assert.rejects(other.run);
});

function publication(t,assets=false){
  const repositoryMock=repository();
  const {project,rid}=repositoryMock.args;
  const channel={scope:'space',project,host:'sample',origin:'https://sample.example.test'};
  const storage=memory(),objects=new Map();
  const bucket={
    get:async key=>objects.get(key),head:async key=>objects.get(key),
    put:async(key,data,options)=>{
      const existing=objects.get(key);
      if(options.onlyIf.etagMatches?existing?.etag!==options.onlyIf.etagMatches:existing)return null;
      const record={etag:randomUUID(),json:()=>JSON.parse(data),text:()=>data,customMetadata:options.customMetadata};
      objects.set(key,record);return record;
    },
  };
  const html=Buffer.from('<h1>Atelier</h1>');
  const files=[['index.html',html],...(assets?[['style.css',Buffer.from('body{}')],['app.js',Buffer.from('void 0')]]:[])];
  let bytes=0;
  const entries=files.map(([path,body])=>{
    const offset=bytes;bytes+=body.length;
    return {path,size:body.length,offset,digest:createHash('sha256').update(body).digest('hex')};
  });
  const index=Buffer.from(JSON.stringify({rid,entries}));
  const length=Buffer.alloc(4);length.writeUInt32BE(index.length);
  const data=Buffer.concat([length,index,...files.map(([,body])=>body)]);
  const snap={state:'idle',selected:rid,verifiedRelease:rid,revision:1,repository:'pending',build:{phase:'ready',revision:1},review:{decision:'verified',revision:1,checks:1},
    versions:[{rid,revision:1,bytes,files:files.length,duration:20,createdAt:new Date().toISOString(),checks:[390,1440].map(width=>({width,h1:1,title:'Atelier',lang:'fr',overflow:false}))}]};
  const jobs=()=>new Deployments(storage);
  const target={bucket,channel,authorized:()=>true,agent:{snapshot:async()=>snap,artifact:async()=>data,syncRelease:async(p,r,id)=>{
    assert.ok(jobs().permits(p,r,id));const result=await repositoryMock.run();if(result.done)snap.repository='synced';return result;
  }}};
  const status=async()=>jobs().status(project,await hostingStatus(bucket,channel,true));
  const input={action:'publish',rid,generation:0};
  const fake={invalid:false,visits:[]};
  t.mock.method(globalThis,'fetch',async request=>{
    const url=new URL(request.url);assert.equal(url.origin,channel.origin);assert.equal(request.redirect,'error');
    fake.visits.push(url.pathname);
    const view=await status();assert.equal(view.deployment.phase,'verifying');assert.notEqual(view.current,rid);
    if(url.pathname==='/style.css')return new Response('body{}',{headers:{'X-HWS-Release':rid,'Content-Type':'text/css'}});
    if(url.pathname==='/app.js')return new Response(fake.brokenScript?'different':'void 0',{headers:{'X-HWS-Release':rid,'Content-Type':'text/javascript'}});
    assert.equal(url.pathname,'/');
    return new Response(fake.invalid?'not the deployed site':html,{headers:{'X-HWS-Release':rid,'Content-Type':'text/html; charset=utf-8'}});
  });
  return {state:repositoryMock.state,jobs,snap,data,status,input,target,fake,tick:async()=>{
    const queue=storage.kv.get('deploy:scheduled');queue[project]=0;storage.kv.put('deploy:scheduled',queue);
    await jobs().alarm(()=>target);
  }};
}

test('Publication persistante : un seul push, vérification publique avant réussite, reprise à chaque étape',async t=>{
  const {jobs,target,input,tick,status,state}=publication(t);
  const first=await jobs().start(target,input);
  assert.equal((await jobs().start(target,input)).deployment.id,first.deployment.id);
  await assert.rejects(jobs().start(target,{...input,rid:randomUUID()}),{status:409});
  for(const phase of ['checking','saving','deploying']){
    assert.equal((await status()).deployment.phase,phase);assert.equal((await status()).url,undefined);await tick();
  }
  assert.equal(state.pushed,1);assert.equal((await status()).deployment.phase,'online');
  assert.equal((await status()).current,input.rid);assert.equal((await status()).url,target.channel.origin+'/');
});

test('Publication : révision non vérifiée, paquet corrompu ou autorisation retirée bloquent la diffusion',async t=>{
  const {jobs,target,input,tick,status,state,snap,data}=publication(t);
  snap.verifiedRelease=randomUUID();await assert.rejects(jobs().start(target,input),{status:422});
  snap.verifiedRelease=input.rid;
  snap.review.decision='incomplete';await assert.rejects(jobs().start(target,input),{status:422});
  snap.review.decision='verified';await jobs().start(target,input);data[data.length-1]^=1;await tick();
  assert.equal((await status()).deployment.phase,'failed');assert.equal(state.created,0);
  data[data.length-1]^=1;await jobs().start(target,input);await tick();target.authorized=()=>false;await tick();
  assert.equal((await status()).deployment.phase,'failed');assert.equal(state.pushed,0);assert.equal((await status()).url,undefined);
});

test('Publication : le mauvais HTML public avec un HTTP 200 provoque le retour à l’état privé',async t=>{
  const {jobs,target,input,tick,status,fake}=publication(t);fake.invalid=true;
  await jobs().start(target,input);await tick();await tick();await tick();
  const final=await status();assert.equal(final.deployment.phase,'failed');assert.equal(final.generation,2);assert.equal(final.url,undefined);
});

test('Incident : réponse Git perdue, reprise sans second push et vérification des styles et scripts',async t=>{
  const {jobs,target,input,tick,status,state,fake}=publication(t,true);
  await jobs().start(target,input);await tick();state.lost=true;await tick();
  const pending=(await status()).deployment;
  assert.equal(pending.phase,'saving');assert.equal(pending.incident,'saving');assert.ok(pending.retryAt>Date.now());
  state.lost=false;await tick();await tick();
  assert.equal((await status()).deployment.phase,'online');assert.equal(state.pushed,1);
  assert.deepEqual(fake.visits,['/','/style.css','/app.js']);
});

test('Incident : JS altéré, échec R2 pendant le retour arrière, redémarrage sans réapprouver la version rejetée',async t=>{
  const {jobs,target,input,tick,status,state,fake,snap}=publication(t,true);
  const previous=randomUUID(),key=`agent-sites/${target.channel.host}/head`;
  const prior={scope:target.channel.scope,project:target.channel.project,generation:1,current:previous,history:[{...snap.versions[0],rid:previous}]};
  await target.bucket.put(key,JSON.stringify(prior),{onlyIf:{etagDoesNotMatch:'*'}});
  const put=target.bucket.put;
  let failed=false;
  target.bucket.put=async(path,data,options)=>{
    if(path===key&&JSON.parse(data).generation===3&&!failed){failed=true;throw Error('R2 unavailable');}
    return put(path,data,options);
  };
  fake.brokenScript=true;
  await jobs().start(target,{...input,generation:1});await tick();await tick();await tick();
  const pending=await status();assert.equal(pending.deployment.incident,'restoration');
  assert.equal(pending.deployment.phase,'verifying');assert.ok(pending.deployment.retryAt);
  assert.deepEqual(fake.visits,['/','/style.css','/app.js']);
  fake.brokenScript=false;await tick();
  const final=await status();assert.equal(final.deployment.phase,'failed');assert.equal(final.current,previous);
  assert.equal(final.generation,3);assert.equal(state.pushed,1);assert.equal(fake.visits.length,3);
  assert.equal((await (await target.bucket.get(key)).json()).current,previous);
});

test('Quota sans réponse : seule la version déjà validée et intacte peut continuer le parcours de publication',async t=>{
  const {jobs,target,input,tick,status,state,snap}=publication(t);
  Object.assign(snap,{state:'paused',pauseReason:'quota',calls:0,verifiedRelease:undefined});
  const reject=()=>assert.rejects(jobs().start(target,input),{status:422});
  await reject();
  snap.verifiedRelease=randomUUID();await reject();
  snap.verifiedRelease=input.rid;snap.calls=1;await reject();
  snap.calls=0;snap.pauseReason='review';await reject();
  snap.pauseReason='quota';snap.review.decision='incomplete';await reject();
  snap.review.decision='verified';snap.revision=2;await reject();
  snap.revision=1;target.authorized=()=>false;
  await assert.rejects(jobs().start(target,input),{status:403});assert.equal(state.created,0);
  target.authorized=()=>true;await jobs().start(target,input);await tick();await tick();await tick();
  assert.equal((await status()).deployment.phase,'online');assert.equal(state.pushed,1);
});
