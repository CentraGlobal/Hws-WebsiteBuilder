import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPair,SignJWT} from 'jose';
import {session} from './auth.mjs';
import {render} from './protected-preview.mjs';

const {publicKey,privateKey}=await generateKeyPair('RS256');
const studio='a'.repeat(64),preview='b'.repeat(64);
const origin='https://preview.example.test';
const endpoint='https://hws-auth.internal/session';
const sign=(claims={})=>new SignJWT({type:'app',sub:'customer-a',email:'a@example.test',
  iss:'https://centraglobal.cloudflareaccess.com',aud:[studio],exp:Math.floor(Date.now()/1000)+60,...claims})
  .setIssuedAt().setProtectedHeader({alg:'RS256'}).sign(privateKey);
const request=(url,assertion)=>new Request(url,{headers:{cookie:'unused',
  'Cf-Access-Authenticated-User-Email':'forged@example.test',...(assertion?{'Cf-Access-Jwt-Assertion':assertion}:{})}});

test('Access : refuse une identité non signée, une application différente et les sessions non humaines',async()=>{
  const env={HWS_ACCESS_AUD:studio};
  for(const token of [null,'invalid',await sign({iss:'https://other.example.test'}),await sign({aud:[preview]}),
    await sign({exp:1}),await sign({email:undefined}),await sign({type:'service'})]){
    const res=await session(request(endpoint,token),env,publicKey);
    assert.equal(res.status,403);assert.equal(await res.text(),'');
  }
  const valid=request(endpoint,await sign());
  assert.equal((await session(valid,{},publicKey)).status,403);
  assert.equal((await session(valid,env,(await generateKeyPair('RS256')).publicKey)).status,403);
});

test('Access : espaces distincts et renouvellement de session sans changement de propriétaire',async()=>{
  async function identity(claims){
    const res=await session(request(endpoint,await sign(claims)),{HWS_ACCESS_AUD:studio},publicKey);
    assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');return res.json();
  }
  const a=await identity({jti:'one'}),renewed=await identity({jti:'two'}),b=await identity({sub:'customer-b'});
  assert.match(a.workspaceId,/^access_[\w-]{43}$/);assert.match(a.contextId,/^[\w-]{43}$/);
  assert.equal(a.email,'a@example.test');assert.equal(a.workspaceId,renewed.workspaceId);
  assert.notEqual(a.contextId,renewed.contextId);assert.notEqual(a.workspaceId,b.workspaceId);
});

test('Access : le rendu exige sa propre audience et ne relaie aucun identifiant',async()=>{
  let calls=0;
  const env={HWS_ACCESS_AUD:preview,PREVIEW_ORIGIN:origin,RENDER:{fetch(req){
    calls++;assert.deepEqual([...req.headers],[]);return new Response('ok');
  }}};
  const path=`${origin}/__hws_preview/${'1'.repeat(64)}/${'2'.repeat(48)}/`;
  for(const token of [null,await sign()])assert.equal((await render(request(path,token),env,publicKey)).status,403);
  const authorized=await sign({aud:[preview]});
  const ready=origin+'/access-ready';
  for(const token of [null,await sign()])assert.equal((await render(request(ready,token),env,publicKey)).status,403);
  const confirmation=await render(request(ready,authorized),env,publicKey);
  assert.equal(confirmation.status,200);
  assert.match(confirmation.headers.get('cache-control'),/no-store/);
  assert.match(await confirmation.text(),/Revenez dans le Studio/);
  assert.equal((await render(request(origin+'/v1/capabilities',authorized),env,publicKey)).status,404);
  assert.equal((await render(request(path,authorized),env,publicKey)).status,200);
  assert.equal(calls,1);
});
