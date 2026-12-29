import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {status,wallet,updateSubscription,addTopup,revokeTopup} from '../src/edge/commerce.ts';
import {hold,complete,parsePolicy,budget,reconcile} from '../src/edge/metering.ts';
import {measuredStep} from './cloudflare/metering.mjs';
import {receiveCompletion} from './chat-transport.ts';
import {intervene,overview,recordEvent,suspended} from '../src/edge/operations.ts';
import {manageDomain,mappedHost} from '../src/edge/domains.ts';
import {operate} from './cloudflare/operations.mjs';
import {generateKeyPair,SignJWT} from 'jose';

const now=1800000000000,model='fixture/test';
test('Réservation fournisseur : refus sans mesure et régularisation sur consommation effective',async()=>{
  const {kv,request}=fixture();
  assert.equal(hold(kv,policy,{...request,estimate:undefined},now),'blocked');
  assert.equal(hold(kv,policy,{...request,estimate:{input:200,output:512}},now),'approved');
  assert.equal(wallet(kv,now).credits,248);
  assert.ok(complete(kv,{...request,outcome:{input:100,output:100}},now));assert.equal(wallet(kv,now).credits,249);
});
const policy=parsePolicy(JSON.stringify({daily:50,mission:30,microUSDPerCredit:1000,rates:{[model]:{input:1000,output:2000,maxInput:8000,maxOutput:1000}}}));
function fixture(){
  const data=new Map(),kv={get:k=>structuredClone(data.get(k)),put:(k,v)=>data.set(k,structuredClone(v)),delete:k=>data.delete(k)};
  const request={project:randomUUID(),run:randomUUID(),step:randomUUID(),model,estimate:{input:8000,output:1000}};
  const s={scope:'a'.repeat(64),id:request.project,model,runId:request.run,queueStep:request.step};
  status(kv,true,now);
  const rpc={reserveStep:async r=>hold(kv,policy,r,now),finishStep:async r=>({ok:complete(kv,r,now),credits:wallet(kv,now).credits})};
  return {kv,request,s,rpc};
}
test('Essai → abonnement → recharge → réservation → décompte mesuré → remboursement et impayé',()=>{
  const {kv,request}=fixture();const sub={id:'sub_a',customer:'cus_a',plan:'essential',status:'active',until:now+100000,version:1};
  assert.equal(status(kv,true,now).canPublish,false);updateSubscription(kv,sub,now);
  assert.ok(status(kv,true,now).canPublish);assert.ok(addTopup(kv,'pi_x',sub.customer,now,now));
  assert.equal(hold(kv,policy,request,now),'approved');assert.equal(wallet(kv,now).credits,740);
  assert.equal(hold(kv,policy,request,now),'blocked');
  const receipt={...request,outcome:{input:1000,output:500}};
  assert.equal(complete(kv,{...receipt,project:randomUUID()},now),false);
  complete(kv,receipt,now);complete(kv,receipt,now);assert.equal(wallet(kv,now).credits,748);
  assert.equal(budget(kv,policy,now).used,2);revokeTopup(kv,'pi_x');assert.equal(wallet(kv,now).credits,250);
  updateSubscription(kv,{...sub,version:2,status:'past_due'},now);assert.equal(status(kv,true,now).canPublish,false);
  assert.equal(updateSubscription(kv,sub,now),false);
});
test('Plafonds indépendants, refus hors catalogue et aucun renvoi après perte de reçu',async()=>{
  const {s,kv,rpc,request}=fixture();let calls=0,receipts=0;
  const service={...rpc,finishStep:async r=>{const answer=await rpc.finishStep(r);if(!receipts++)throw Error();return answer;}};
  await measuredStep(service,s,new AbortController().signal,async()=>{calls++;return {usage:{input:1000,output:500}};},request.estimate);
  assert.equal(s.creditsRemaining,248);
  assert.equal(calls,1);assert.equal(receipts,2);assert.equal(wallet(kv,now).credits,248);
  const next=()=>({...request,step:randomUUID()});
  assert.equal(hold(kv,policy,{...next(),model:'unknown/model'},now),'blocked');
  for(let i=0;i<2;i++)assert.equal(hold(kv,policy,next(),now),'approved');
  assert.equal(hold(kv,policy,next(),now),'limit');
  for(let i=0;i<2;i++)assert.equal(hold(kv,policy,{...next(),run:randomUUID()},now),'approved');
  assert.equal(hold(kv,policy,{...next(),run:randomUUID()},now),'limit');
});
test('Refus explicite remboursé, consommation incertaine bloquée jusqu’à vérification',async()=>{
  const {s,kv,rpc,request}=fixture(),signal=new AbortController().signal;
  await assert.rejects(measuredStep(rpc,s,signal,async()=>{throw Object.assign(Error(),{status:429});},request.estimate));
  assert.equal(wallet(kv,now).credits,250);
  s.queueStep=randomUUID();await assert.rejects(measuredStep(rpc,s,signal,async()=>({content:'sans compteur'}),request.estimate),{reason:'reconcile'});
  assert.equal(hold(kv,policy,{...request,step:randomUUID()},now),'reconcile');
  assert.equal(reconcile(kv,s.queueStep,'refused',now),false);assert.equal(reconcile(kv,s.queueStep,'refused',now+900000),true);
  assert.equal(wallet(kv,now).credits,250);
});
test('Compteurs de consommation : extraire uniquement les jetons de la réponse fournisseur',async()=>{
  const response=await receiveCompletion(async()=>Response.json({choices:[{message:{content:'OK'},finish_reason:'stop'}],usage:{prompt_tokens:120,completion_tokens:42,internal:'private'}}),new AbortController().signal,()=>{});
  assert.deepEqual(response.payload.usage,{input:120,output:42});
});

test('Administration : refus par défaut, identité Access, contrôle de l’origine, version et idempotence',async()=>{
  const {kv,request}=fixture(),actor='admin@example.org',host='https://ops.example.org',aud='b'.repeat(64);
  const {publicKey,privateKey}=await generateKeyPair('RS256');
  const token=await new SignJWT({email:actor,type:'app'}).setProtectedHeader({alg:'RS256'}).setAudience(aud).setSubject('fixture').setIssuedAt().setExpirationTime('1h').setIssuer('https://centraglobal.cloudflareaccess.com').sign(privateKey);
  const env={HWS_OPS_ORIGIN:host,HWS_OPS_AUD:aud,HWS_OPERATORS:[actor],OPERATIONS:{act:async(_,input)=>intervene(kv,input,now),inspect:async()=>overview(kv,now)}};
  const id=randomUUID();
  const send=(origin,auth,action='credit',version=0,requestId=id)=>new Request(host+'/space/owner',{method:'POST',headers:{origin,'Cf-Access-Jwt-Assertion':auth},body:new URLSearchParams({action,confirm:'on',units:'10',requestId,version:String(version)})});
  assert.equal((await operate(send(host,'forged'),env,publicKey)).status,403);
  assert.equal((await operate(send(host,token),{...env,HWS_OPERATORS:[]},publicKey)).status,403);
  assert.equal((await operate(send('https://outsider.example.org',token),env,publicKey)).status,403);
  for(let i=0;i<2;i++)assert.equal((await operate(send(host,token),env,publicKey)).status,303);
  assert.equal(wallet(kv,now).credits,260);
  await assert.rejects(operate(send(host,token,'suspend',0,randomUUID()),env,publicKey),{status:409});
  await operate(send(host,token,'suspend',1,randomUUID()),env,publicKey);assert.equal(suspended(kv),true);
  await operate(send(host,token,'resume',2,randomUUID()),env,publicKey);assert.equal(suspended(kv),false);
  const event={kind:'failed',project:request.project,id:randomUUID()};assert.ok(recordEvent(kv,event));assert.ok(!recordEvent(kv,event));
  assert.equal(overview(kv,now).audit.length,3);
});

test('Domaine : TXT et CNAME obligatoires, SSL actif, autre propriétaire et retrait',async()=>{
  const {kv}=fixture(),env={HWS_CUSTOM_ZONE:'a'.repeat(32),HWS_CUSTOM_TOKEN:'fixture',HWS_CNAME_TARGET:'connect.sites.example.org',HWS_RESERVED_HOSTS:['sites.example.org']};
  const target={project:randomUUID(),scope:'a'.repeat(64),channel:randomUUID()},host='www.hotel.example.org';
  const objects=new Map(),bucket={get:async k=>objects.has(k)?Response.json(objects.get(k)):null,put:async(k,v)=>{if(objects.has(k))return null;objects.set(k,JSON.parse(v));return {};},delete:async k=>objects.delete(k)};
  let proof,verified=false,active=false,creates=0;
  const external=randomUUID();
  const transport=async(url,init)=>{
    const u=new URL(url);
    if(u.host==='cloudflare-dns.com'){
      assert.ok(!init.headers.Authorization);const txt=u.searchParams.get('type')==='TXT';
      return Response.json({Status:0,Answer:[{type:txt?16:5,name:u.searchParams.get('name'),data:txt?(verified?proof:'bad'):env.HWS_CNAME_TARGET}]});
    }
    assert.equal(u.host,'api.cloudflare.com');if(init.method==='POST')creates++;
    return Response.json({success:true,result:{id:external,hostname:host,status:'active',ssl:{status:active?'active':'pending_validation'}}});
  };
  const run=(input,owner=target)=>manageDomain(env,bucket,kv,owner,input,()=>true,transport);
  await assert.rejects(run({action:'add',host:'app.sites.example.org'}));
  proof=(await run({action:'add',host})).proof;const check={action:'check',proof};
  await assert.rejects(run(check));assert.equal(creates,0);
  verified=true;assert.equal((await run(check)).status,'pending');assert.equal(await mappedHost(bucket,host),null);
  active=true;assert.equal((await run(check)).status,'active');assert.equal(creates,1);
  assert.equal((await mappedHost(bucket,host)).project,target.project);
  await assert.rejects(run(check,{...target,scope:'b'.repeat(64)}));
  await run({action:'remove',proof});assert.equal(await mappedHost(bucket,host),null);
});
