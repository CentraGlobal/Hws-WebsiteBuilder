import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,generateKeyPairSync,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {build} from 'esbuild';
import {Miniflare,Response,convertV4MiniflareOptions} from 'miniflare';
import {isolatedKit} from './isolated.mjs';
import {brief} from './mvp-journey.mjs';

async function worker(name,entry){
  const source=await build({entryPoints:[entry],bundle:true,platform:'browser',conditions:['workerd','worker'],external:['node:*','cloudflare:*'],format:'esm',write:false,logLevel:'silent'});
  return {name,modules:true,script:source.outputFiles[0].text,compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error']};
}
const origin='https://studio.example.test',key=randomUUID(),model='fixture/cloudflare';
const prices={essential:'price_one',studio:'price_two',agency:'price_three',credits:'price_four'};
const secret='whsec_'+randomBytes(25).toString('hex');
const json=value=>Response.json(value);
test('Pilote commercial : compte D1 → essai → Stripe signé → facturation des étapes → Git privé → livraison et impayé',{timeout:150000},async t=>{
  const kit=await isolatedKit();
  let mf,workspace,repo,head='a'.repeat(40),pushes=0,paid=true;
  const outbound=async req=>{
    const url=new URL(req.url),p=url.pathname;
    if(url.hostname==='kit.example.test'&&req.headers.get('Authorization')===`Bearer ${key}`){
      const input=await req.json(),signal=AbortSignal.timeout(60000);
      if(input.task==='compile')return json(await kit.build(input.files,input.output,signal));
      if(input.task==='browser')return json(await kit.inspect(input.assets,{width:input.width,route:input.route,actions:input.actions},signal,input.audit));
    }
    if(url.hostname==='api.stripe.com'){
      if(p==='/v1/checkout/sessions'){
        const form=new URLSearchParams(await req.text());workspace=form.get('client_reference_id');assert.equal(form.get('line_items[0][price]'),form.get('mode')==='subscription'?prices.essential:prices.credits);
        return json({url:'https://checkout.stripe.com/c/pay/fixture'});
      }
      if(p==='/v1/billing_portal/sessions')return json({url:'https://billing.stripe.com/p/session/fixture'});
      if(p==='/v1/checkout/sessions/cs_test_topup')return json({id:'cs_test_topup',mode:'payment',status:'complete',payment_status:'paid',customer:'cus_one',client_reference_id:workspace,
        metadata:{hws_workspace:workspace,hws_charge:'credits'},payment_intent:{id:'pi_one',status:'succeeded',latest_charge:{created:Math.floor(Date.now()/1000),amount_refunded:0,disputed:false}},line_items:{data:[{quantity:1,price:{id:prices.credits}}]}});
      if(p==='/v1/payment_intents/pi_one')return json({id:'pi_one',metadata:{hws_workspace:workspace,hws_charge:'credits'}});
      if(p==='/v1/subscriptions/sub_one')return json({id:'sub_one',customer:'cus_one',status:paid?'active':'past_due',metadata:{hws_workspace:workspace},items:{data:[{price:{id:prices.essential},current_period_end:Math.floor(Date.now()/1000)+36000}]}});
    }
    if(url.hostname==='api.github.com'){
      const org={id:225894232,login:'HWS-Development',default_repository_permission:'write'};
      if(p==='/app/installations/198521769')return json({id:198521769,app_id:6432351,target_type:'Organization',account:org,repository_selection:'selected',permissions:{administration:'write',contents:'write',organization_administration:'read'}});
      if(p.endsWith('/access_tokens'))return json({token:'fixture'});
      if(p==='/orgs/HWS-Development')return json(org);
      if(p==='/orgs/HWS-Development/repos'){
        const data=await req.json();assert.equal(data.private,true);assert.ok(!repo);
        repo={id:101,private:true,visibility:'private',owner:org,full_name:'HWS-Development/'+data.name,default_branch:'main'};return json(repo);
      }
      const base='/repos/'+repo.full_name;assert.ok(p.startsWith(base));
      if(p===base)return json(repo);
      if(p.endsWith('/git/ref/heads/main'))return json({object:{sha:head}});
      if(p.endsWith('/git/commits/'+head))return json({parents:[],sha:head,tree:{sha:'b'.repeat(40)}});
      if(p.endsWith('/git/trees/'+'b'.repeat(40)))return json({tree:[{path:'README.md',type:'blob'}]});
      if(p.endsWith('/git/trees')){
        const {tree}=await req.json();assert.deepEqual(tree.map(f=>f.path).sort(),['index.html','package.json','public/en/index.html']);return json({sha:'c'.repeat(40)});
      }
      if(p.endsWith('/git/commits'))return json({sha:'d'.repeat(40)});
      if(p.endsWith('/git/refs/heads/main')){const data=await req.json();assert.equal(data.force,false);pushes++;head=data.sha;return json({});}
    }
    if(url.hostname.endsWith('.sites.example.test'))return mf.dispatchFetch(req.url);
    return new Response(null,{status:403});
  };
  const [studio,auth,engine]=await Promise.all([worker('studio','src/edge/index.ts'),worker('auth','runner/cloudflare/identity-commercial-fixture.mjs'),worker('agent','runner/cloudflare/commercial-fixture.mjs')]);
  const object=className=>({className,useSQLite:true});
  mf=new Miniflare(convertV4MiniflareOptions({workers:[
    {...studio,outboundService:outbound,bindings:{HWS_RUNTIME:'authenticated',HWS_STUDIO_ORIGIN:origin,HWS_PUBLIC_ORIGIN:'https://public.example.test',HWS_AGENT_DELIVERY_ZONE:'sites.example.test',HWS_AGENT_PREVIEW_ORIGINS:'https://preview.example.test',HWS_ACCOUNTS:'1',HWS_REPO_SYNC:'1',
      HWS_METER_POLICY:JSON.stringify({daily:100,mission:50,microUSDPerCredit:1000,rates:{[model]:{input:1000,output:2000,maxInput:8000,maxOutput:1000}}}),
      STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_WEBHOOK_SECRET:secret,STRIPE_PRICES:JSON.stringify(prices)},
      serviceBindings:{HWS_AUTH:'auth',HWS_SUPPORT:{name:'auth',entrypoint:'Support'},HWS_AGENT:{name:'agent',entrypoint:'PilotAgent'}},
      durableObjects:{PROJECT_DIRECTORIES:object('ProjectDirectory'),WORKSPACES:object('Workspace')},r2Buckets:['PUBLIC_FILES'],d1Databases:['HWS_CONVERSATIONS']},
    {...auth,outboundService:outbound,bindings:{HWS_STUDIO_ORIGIN:origin,HWS_TERMS_VERSION:'pilot-v1',HWS_AUTH_SECRET:randomBytes(48).toString('hex')},d1Databases:['ACCOUNTS']},
    {...engine,outboundService:outbound,bindings:{TEST_MVP:'1',TEST_KEY:key,TEST_KIT:'https://kit.example.test/',TEST_VITE:kit.installed.vite,PREVIEW_ORIGIN:'https://preview.example.test',HWS_REPO_SYNC:'1',HWS_METERED:'1',
      HWS_GITHUB_APP_KEY:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString()},
      serviceBindings:{STUDIO_ACCESS:{name:'studio',entrypoint:'AgentAccess'}},durableObjects:{SITES:object('PilotProject'),GENERATION_QUEUE:object('GenerationQueue')},r2Buckets:['PRIVATE_FILES']},
  ]}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('ACCOUNTS','auth');
  await db.exec(await readFile('runner/cloudflare/accounts.sql','utf8')+'\nCREATE TABLE test_mail(address TEXT,type TEXT,code TEXT);');
  let cookie='',context='';
  const call=(path,body)=>mf.dispatchFetch(origin+'/api/'+path,{method:body?'POST':'GET',headers:{origin,cookie,'X-HWS-Context':context,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const email='pilot@example.org',password=randomBytes(20).toString('hex');
  assert.equal((await call('projects')).status,401);
  assert.equal((await call('account/register',{name:'Pilote',email,password})).status,400);
  assert.equal((await call('account/register',{name:'Pilote',email,password,termsVersion:'pilot-v1'})).status,200);
  assert.equal((await db.prepare('SELECT version FROM accepted_terms').first()).version,'pilot-v1');
  const otp=await db.prepare("SELECT code FROM test_mail WHERE type='otp'").first('code');assert.ok(otp);
  assert.equal((await call('account/verify',{email,otp})).status,200);
  const login=await call('account/login',{email,password});assert.equal(login.status,200);
  cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  context=(await (await call('account')).json()).profile.contextId;
  const summary=async()=> (await call('commerce')).json();
  assert.equal((await summary()).status,'trial');assert.equal((await summary()).canPublish,false);
  const checkout=await call('commerce/checkout',{charge:'essential'});assert.equal(checkout.status,200,checkout.ok?'':(await checkout.json()).error);
  assert.equal((await summary()).status,'trial');
  async function webhook(valid=true,type='customer.subscription.updated',object={id:'sub_one',metadata:{hws_workspace:workspace}}){
    const stamp=Math.floor(Date.now()/1000),body=JSON.stringify({id:'evt_one',livemode:false,type,created:stamp,data:{object}});
    const signature=createHmac('sha256',valid?secret:'wrong').update(`${stamp}.${body}`).digest('hex');
    return mf.dispatchFetch(origin+'/api/commerce/webhook',{method:'POST',body,headers:{'Stripe-Signature':`t=${stamp},v1=${signature}`}});
  }
  assert.equal((await webhook(false)).status,400);assert.equal((await webhook()).status,200);assert.equal((await webhook()).status,200);
  assert.equal((await summary()).status,'active');assert.equal((await summary()).credits,250);
  assert.equal((await call('commerce/portal',{})).status,200);
  assert.equal((await call('commerce/checkout',{charge:'credits'})).status,200);
  const topup=()=>webhook(true,'checkout.session.completed',{id:'cs_test_topup',metadata:{hws_workspace:workspace,hws_charge:'credits'},payment_status:'paid'});
  await topup();await topup();assert.equal((await summary()).credits,750);
  await webhook(true,'charge.refunded',{payment_intent:'pi_one'});await topup();assert.equal((await summary()).credits,250);
  const input={name:'Atelier Sillage',kind:'automation',agent:'build',model,prompt:brief,requestId:randomUUID()};
  const guest='editor@example.org';
  assert.equal((await call('account/invite',{email:guest,role:'editor'})).status,200);
  const secondSession={cookie:'',context:''};
  const editor=(p,data)=>mf.dispatchFetch(origin+'/api/'+p,{method:data?'POST':'GET',headers:{origin,cookie:secondSession.cookie,'X-HWS-Context':secondSession.context,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});
  assert.equal((await editor('account/register',{name:'Sami',email:guest,password,termsVersion:'pilot-v1'})).status,200);
  const code=await db.prepare("SELECT code FROM test_mail WHERE type='otp' AND address=?").bind(guest).first('code');
  assert.equal((await editor('account/verify',{email:guest,otp:code})).status,200);
  const connected=await editor('account/login',{email:guest,password});
  secondSession.cookie=connected.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  const profile=(await (await editor('account')).json()).profile;secondSession.context=profile.contextId;
  assert.equal((await editor('account/accept',{id:profile.shared[0].id})).status,200);
  secondSession.context=(await (await editor('account')).json()).profile.contextId;
  assert.equal((await editor('projects',input)).status,403);
  const created=await call('projects',input);assert.equal(created.status,201);
  const {id}=await created.json(),path=`projects/${id}/automation`;
  assert.equal((await call('projects',{...input,name:'Autre site',requestId:randomUUID()})).status,402);
  const first=await (await call(path)).json();
  const queued={requestId:randomUUID(),expectedTurn:1,runId:first.runId,prompt:'File courte'};
  assert.equal((await editor(path+'/defer',queued)).status,202);
  assert.equal((await editor(path+'/defer',queued)).status,202);
  const activity=(await (await editor(path)).json()).activityId;
  assert.equal((await (await editor(path+'/changes?since='+activity)).json()).changed,true);
  assert.equal((await call(path+'/sync-release',{rid:randomUUID(),operation:randomUUID()})).status,404);
  assert.equal((await call('operations')).status,404);
  assert.equal((await (await call('projects',input)).json()).id,id);
  const poll=async(endpoint,ready)=>{
    for(let i=0;i<300;i++){
      const response=await call(endpoint);assert.equal(response.status,200);const data=await response.json();
      if(ready(data))return data;await wait(300);
    }throw Error('Timed out');
  };
  const snap=await poll(path,s=>!['running','queued'].includes(s.state));
  assert.equal(snap.state,'idle',`${snap.pauseReason}:${snap.error}:${snap.followUp?.reason}`);assert.ok(snap.selected&&snap.verifiedRelease===snap.selected);
  assert.equal(snap.turn,2);assert.equal(snap.followUp,undefined);assert.equal(snap.conversationSize,4);
  const bill=await summary();assert.ok(snap.calls>1);assert.equal(bill.credits,232);
  for(const field of ['usage','budget','packs'])assert.equal(bill[field],undefined);
  assert.deepEqual(snap.steps.filter(s=>s.speaker==='agent').map(s=>s.creditsRemaining),[238,232]);
  assert.equal((await call(path+'/hosting',{action:'publish',generation:0,rid:snap.selected})).status,202);
  const delivery=await poll(path+'/hosting',s=>['failed','online'].includes(s.deployment?.phase));
  assert.equal(delivery.deployment.phase,'online',delivery.deployment.incident);assert.equal(pushes,1);
  const live=await mf.dispatchFetch(delivery.url);assert.equal(live.headers.get('X-HWS-Release'),snap.selected);assert.match(await live.text(),/Atelier Sillage/);
  assert.equal((await (await call(path)).json()).repository,'synced');
  for(let i=0;i<30&&!await db.prepare("SELECT 1 FROM test_mail WHERE type='online'").first();i++)await wait(100);
  for(const type of ['ready','online'])assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM test_mail WHERE type=?').bind(type).first()).n,1);
  paid=false;assert.equal((await webhook()).status,200);assert.equal((await summary()).canPublish,false);
  assert.equal((await mf.dispatchFetch(delivery.url)).status,404);
  assert.equal((await call(path+'/prompts',{...input,expectedTurn:1})).status,402);
  paid=true;assert.equal((await webhook()).status,200);
  assert.equal((await summary()).credits,bill.credits);assert.equal((await summary()).canPublish,true);
  assert.equal((await mf.dispatchFetch(delivery.url)).headers.get('X-HWS-Release'),snap.selected);
  assert.equal(pushes,1);
});
