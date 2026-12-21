import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {unstable_dev} from 'wrangler';
import {chromium} from 'playwright';
import {startAccounts} from './accounts.mjs';
import {localAgent} from './local-agent.mjs';
import {workspacePath} from '../src/site/automation.ts';

const origin='http://127.0.0.1:8820';
async function setup(t){
  const inbox=new Map();
  const accounts=await startAccounts({origin,send:async({email,otp,type})=>{inbox.set(email+type,otp??true);}});
  t.after(()=>accounts.close());
  const token=randomUUID();
  const agent=localAgent({token,database:':memory:',previewOrigin:'http://localhost:8821',safePath:workspacePath,
    inference:async(action,input)=>{
      if(action==='models')return [{id:'fixture/accounts',label:'Recette',provider:'Test'}];
      if(input.messages.at(-1).role==='tool')return {content:'Terminé.'};
      return {tool_calls:[{type:'function',id:randomUUID(),function:{name:'write_file',arguments:JSON.stringify({path:'titre.txt',content:'Initial'})}}]};
    }});
  agent.server.listen(0,'127.0.0.1');await once(agent.server,'listening');t.after(()=>agent.stop());
  const worker=await unstable_dev('src/edge/index.ts',{config:'wrangler.jsonc',envFiles:['/dev/null'],local:true,ip:'127.0.0.1',port:8820,inspectorPort:0,logLevel:'none',persist:false,
    vars:{DEMO_MODE:'1',HWS_COMMERCE:'trial',HWS_LOCAL_MULTISITE:'1',AI_MODE:'off',...accounts.bindings,
      HWS_AGENT_LOCAL_ORIGIN:`http://127.0.0.1:${agent.server.address().port}`,HWS_AGENT_LOCAL_TOKEN:token},
    experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}});
  t.after(()=>worker.stop());
  const browser=await chromium.launch();t.after(()=>browser.close());
  async function client(){
    const context=await browser.newContext({baseURL:origin});let current;
    const request=(path,data,method=data?'POST':'GET',headers={})=>context.request.fetch('/api/'+path,{method,headers:{origin,...(current?{'X-HWS-Context':current}:{}),...headers},data});
    async function account(action='',data,status=200){
      const r=await request(action?'account/'+action:'account',data);
      assert.equal(r.status(),status,`${action||'profile-info'}: ${r.status()}`);
      const body=await r.json();if(!action)current=body.profile?.contextId;
      return body;
    }
    return {context,request,account};
  }
  return {inbox,client};
}
const credentials=()=>({email:randomUUID()+'@example.test',password:randomUUID()});
async function register(client,user,inbox){
  const {account}=client;
  await account('register',{...user,name:'Atelier'});
  assert.ok(inbox.has(user.email+'email-verification'));
  await account('verify',{email:user.email,otp:inbox.get(user.email+'email-verification')});
  await account('login',user);assert.equal((await account()).profile.role,'owner');
}

test('comptes : confirmation, rôles par site, révocation et réinitialisation',async t=>{
  const {inbox,client}=await setup(t);
  const a=await client(),b=await client(),c=await client(),owner=credentials(),guest=credentials();
  assert.equal((await a.request('projects')).status(),401);
  assert.equal((await a.request('account/login',owner,'POST',{origin:'https://outside.example'})).status(),403);
  await register(a,owner,inbox);await register(b,guest,inbox);
  const create=async name=>{const r=await a.request('projects',{name,kind:'automation',model:'fixture/accounts',requestId:randomUUID(),prompt:'Inscrire le titre'});assert.equal(r.status(),201);return (await r.json()).id;};
  const first=await create('Premier'),second=await create('Second');
  assert.equal((await b.request(`projects/${first}/kind`)).status(),404);
  await b.account('invite',{email:owner.email,role:'editor',projectId:first},404);
  await a.account('invite',{email:guest.email,role:'viewer',projectId:first});
  const {id}=(await b.account()).profile.shared[0];
  await a.account('accept',{id},403);
  await b.account('accept',{id});assert.equal((await b.account()).profile.role,'viewer');
  const project=`projects/${first}/automation`;
  const edit={action:'save',path:'titre.txt',revision:1,text:'Modifié'};
  assert.equal((await (await b.request(project+'/file?path=titre.txt')).json()).text,'Initial');
  assert.equal((await b.request(project+'/sources',edit)).status(),403);
  assert.deepEqual((await (await b.request('projects')).json()).projects.map(p=>p.id),[first]);
  assert.equal((await b.request(`projects/${second}/kind`)).status(),404);
  assert.equal((await b.request(`projects/${first}/archive`,{archived:true},'PATCH',{'X-HWS-Trusted-Role':'owner'})).status(),403);
  await a.account('role',{id,role:'editor'});
  assert.equal((await b.request(`projects/${first}/automation/prompts`,{})).status(),409);
  assert.equal((await b.account()).profile.role,'editor');
  assert.equal((await b.request(project+'/sources',edit)).status(),202);
  assert.equal((await (await a.request(project+'/file?path=titre.txt')).json()).text,'Modifié');
  assert.equal((await b.request('commerce')).status(),403);
  await b.account('invite',{email:owner.email,role:'viewer'},403);
  assert.equal((await b.request('projects',{name:'Non',layout:'blank'})).status(),403);
  assert.equal((await b.request(`projects/${first}/automation/hosting`,{})).status(),403);
  await a.account('revoke',{id});assert.equal((await b.request('projects')).status(),401);
  assert.equal((await b.account()).profile.role,'owner');
  assert.equal((await b.request(project+'/file?path=titre.txt')).status(),404);
  await c.account('login',owner);await c.account();
  assert.equal((await (await c.request('projects')).json()).projects.length,2);
  await a.account('others',{});assert.equal((await c.request('projects')).status(),401);
  await c.account('forgot',{email:owner.email});
  const password=randomUUID();
  await c.account('reset',{email:owner.email,password,otp:inbox.get(owner.email+'forget-password')});
  assert.equal((await a.request('projects')).status(),401);
  // All three simulated browsers share one loopback IP and its login quota.
  await wait(11000);
  await c.account('login',{email:owner.email,password});await c.account();
  await c.account('enable',{password});await c.account('logout',{});
  assert.equal((await c.account('login',{email:owner.email,password})).step,'challenge');
  assert.equal((await c.request('projects')).status(),401);
  await c.account('challenge',{otp:inbox.get(owner.email+'second-factor')});
  assert.equal((await c.account()).profile.twoFactor,true);
  await c.account('disable',{password});await c.account();
  await c.account('profile',{name:'Profil modifié'});assert.equal((await c.account()).profile.name,'Profil modifié');
  await c.account('remove',{password});assert.equal((await c.request('projects')).status(),401);
});

test('interface comptes : inscription, confirmation, session multi-onglets et déconnexion sur mobile',async t=>{
  const {inbox,client}=await setup(t);
  const user=credentials(),visitor=await client();
  const page=await visitor.context.newPage();page.setDefaultTimeout(7000);
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');
  const button=name=>page.getByRole('button',{name,exact:true});
  const field=name=>page.getByLabel(name,{exact:true});
  await button('Refuser l’optionnel').click();
  await button('Créer un compte').click();
  await field('Nom complet').fill('Atelier privé');
  await field('Adresse e-mail').fill(user.email);
  await page.locator('input[name=password]').fill(user.password);
  await button('Créer mon compte').click();
  await field('Code de vérification').waitFor();
  await field('Code de vérification').fill(inbox.get(user.email+'email-verification'));
  await button('Confirmer').click();
  await field('Mot de passe actuel').fill(user.password);
  await button('Se connecter').click();
  await page.getByRole('link',{name:'Mon compte'}).click();
  await field('Nom complet').waitFor();
  assert.equal(await field('Nom complet').inputValue(),'Atelier privé');
  for(const [width,height] of [[320,740],[390,844],[430,932],[844,390],[768,1024],[1440,900]]){
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('main button,main input,main select')].every(e=>e.getBoundingClientRect().height>=44)),`Taille ${width}`);
  }
  const other=await visitor.context.newPage();other.setDefaultTimeout(7000);await other.goto('/');
  await other.getByRole('link',{name:'Mon compte'}).waitFor();
  await button('Déconnexion').click();await button('Se connecter').waitFor();
  await other.getByRole('button',{name:'Se connecter'}).waitFor();
  assert.equal((await visitor.request('projects')).status(),401);
});
