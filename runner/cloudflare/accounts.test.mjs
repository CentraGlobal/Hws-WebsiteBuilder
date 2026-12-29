import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {unstable_dev} from 'wrangler';

test('Worker privé : D1, inscription confirmée, cookies sécurisés, invitation et révocation', {timeout:90000},async t=>{
  const key=randomUUID(),origin='https://studio.example.test';
  const worker=await unstable_dev('runner/cloudflare/account-fixture.mjs',{config:'runner/cloudflare/accounts-test.jsonc',local:true,ip:'127.0.0.1',port:0,inspectorPort:0,logLevel:'none',envFiles:['/dev/null'],persist:false,
    vars:{TEST_KEY:key,HWS_STUDIO_ORIGIN:origin,HWS_AUTH_SECRET:randomBytes(48).toString('hex'),TEST_SQL:await readFile('runner/cloudflare/accounts.sql','utf8')},
    experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}});
  t.after(()=>worker.stop());
  const call=(op,body,user={})=>fetch(`http://127.0.0.1:${worker.port}/${['setup','session'].includes(op)?op:'account/'+op}`,{method:body?'POST':'GET',headers:{origin,'content-type':'application/json',authorization:`Bearer ${key}`,cookie:user.cookie??'','X-HWS-Context':user.contextId??''},body:body?JSON.stringify(body):undefined});
  assert.equal((await call('setup')).status,200);
  assert.equal((await call('session')).status,401);
  async function account(email){
    const password=randomBytes(24).toString('hex');
    const registration=await call('register',{email,password,name:'Essai'});assert.equal(registration.status,200);
    const otp=registration.headers.get('x-fixture-code');assert.ok(otp);
    assert.equal((await call('verify',{email,otp})).status,200);
    const login=await call('login',{email,password});assert.equal(login.status,200);
    const cookies=login.headers.getSetCookie();assert.ok(cookies.length&&cookies.every(c=>/HttpOnly/i.test(c)&&/Secure/i.test(c)));
    const cookie=cookies.map(c=>c.split(';')[0]).join('; ');
    const session=await call('session',null,{cookie});assert.equal(session.status,200);
    return {cookie,...await session.json()};
  }
  const owner=await account('owner@example.org'),user=await account('visitor@example.org');
  assert.equal(owner.role,'owner');assert.notEqual(owner.workspaceId,user.workspaceId);
  assert.equal((await call('invite',{email:'visitor@example.org',role:'viewer'},owner)).status,200);
  const {profile}=await (await call('profile-info',null,user)).json();const id=profile.shared[0].id;
  assert.equal((await call('accept',{id},user)).status,200);
  const joined=await (await call('session',null,user)).json();assert.equal(joined.role,'viewer');assert.equal(joined.workspaceId,owner.workspaceId);
  assert.equal((await call('role',{id,role:'editor'},owner)).status,200);
  const changed=await (await call('session',null,user)).json();assert.equal(changed.role,'editor');assert.notEqual(changed.contextId,joined.contextId);
  assert.equal((await call('switch',{id:null},{...user,contextId:joined.contextId})).status,403);
  assert.equal((await call('revoke',{id},owner)).status,200);
  assert.equal((await call('session',null,user)).status,401);
  const reset=await call('forgot',{email:'visitor@example.org'});
  assert.equal(reset.status,200);const otp=reset.headers.get('x-fixture-code');assert.ok(otp);
  const password=randomBytes(24).toString('hex');
  assert.equal((await call('reset',{email:'visitor@example.org',otp,password})).status,200);
  assert.equal((await call('login',{email:'visitor@example.org',password})).status,200);
  assert.equal((await call('reset',{email:'visitor@example.org',otp,password})).status,400);
});
