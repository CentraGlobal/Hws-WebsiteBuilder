// Private, loopback-only HWS_AUTH adapter for development and contract tests.
// The production Worker keeps its existing service binding. No public auth port.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {betterAuth} from 'better-auth';
import {getMigrations} from 'better-auth/db/migration';
import {emailOTP,twoFactor} from 'better-auth/plugins';
import {commands} from '../src/site/accounts.ts';

export async function startAccounts({origin,database=':memory:',send,secret=randomBytes(48).toString('hex')}){
  if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)||typeof send!=='function')throw Error('Configuration du service privé incomplète');
  const db=new DatabaseSync(database);
  const options={appName:'HWS Studio',baseURL:origin,database:db,secret,telemetry:{enabled:false},logger:{disabled:true},
    emailAndPassword:{enabled:true,requireEmailVerification:true,minPasswordLength:12,maxPasswordLength:128,revokeSessionsOnPasswordReset:true},
    emailVerification:{sendOnSignUp:true,autoSignInAfterVerification:false},user:{deleteUser:{enabled:true}},
    session:{expiresIn:604800,disableSessionRefresh:true,cookieCache:{enabled:false}},
    rateLimit:{enabled:true,window:60,max:80,storage:'database'},
    advanced:{cookiePrefix:'hws_account',defaultCookieAttributes:{httpOnly:true,sameSite:'strict',path:'/'},ipAddress:{ipAddressHeaders:['x-real-ip']}},
    plugins:[emailOTP({overrideDefaultEmailVerification:true,storeOTP:'hashed',allowedAttempts:4,expiresIn:600,
      sendVerificationOTP:({email,otp,type})=>send({email,otp,type})}),
      twoFactor({skipVerificationOnEnable:true,otpOptions:{storeOTP:'hashed',allowedAttempts:4,sendOTP:({user,otp})=>send({email:user.email,otp,type:'second-factor'})}})]};
  const migration=await getMigrations(options);await migration.runMigrations();
  const auth=betterAuth(options);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS grants(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      email TEXT NOT NULL, member TEXT REFERENCES user(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('viewer','editor')),project TEXT, expires INTEGER NOT NULL,
      UNIQUE(owner,email));
    CREATE INDEX IF NOT EXISTS invited ON grants(email);
    CREATE TABLE IF NOT EXISTS selections(
      session TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
      context TEXT NOT NULL, active TEXT);
    CREATE TABLE IF NOT EXISTS access_events(event TEXT NOT NULL, actor TEXT NOT NULL, target TEXT, at INTEGER NOT NULL);`);
  const audit=(event,actor,target=null)=>db.prepare('INSERT INTO access_events VALUES(?,?,?,?)').run(event,actor,target,Date.now());
  function identity(session,user){
    db.prepare('INSERT OR IGNORE INTO selections VALUES(?,?,NULL)').run(session.id,randomUUID());
    const {active,context}=db.prepare('SELECT active,context FROM selections WHERE session=?').get(session.id);
    const grant=active&&db.prepare('SELECT * FROM grants WHERE id=? AND member=?').get(active,user.id);
    if(active&&!grant)return null;
    return {workspaceId:grant?.owner??user.id,role:grant?.role??'owner',projectId:grant?.project??undefined,contextId:context,active};
  }
  const routes={register:'sign-up/email',login:'sign-in/email',logout:'sign-out',verify:'email-otp/verify-email',
    resend:'email-otp/send-verification-otp',forgot:'email-otp/request-password-reset',reset:'email-otp/reset-password',
    profile:'update-user',others:'revoke-other-sessions',remove:'delete-user',enable:'two-factor/enable',disable:'two-factor/disable',
    challenge:'two-factor/verify-otp'};
  const key=randomBytes(32).toString('hex');
  const server=createServer(async(req,res)=>{
    const reply=(status,body={})=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));
    try {
      if(req.headers.authorization!==`Bearer ${key}`)return reply(403);
      const cookie=req.headers.cookie??'';
      const session=await auth.api.getSession({headers:new Headers({cookie}),query:{disableRefresh:true}});
      const user=session?.user.emailVerified?session.user:null;
      const access=user&&identity(session.session,user);
      if(req.url==='/session'&&req.method==='GET'){
        if(!access)return reply(401);
        const {active,...principal}=access;return reply(200,principal);
      }
      if(req.headers.origin!==origin||!req.url.startsWith('/account/'))return reply(403);
      const op=req.url.slice('/account/'.length);
      if(op==='profile-info'&&req.method==='GET'){
        if(!user)return reply(200,{profile:null});
        // A removed membership cannot silently redirect a pending mutation to
        // the personal workspace. A new context is issued on profile refresh.
        if(!access)db.prepare('UPDATE selections SET active=NULL,context=? WHERE session=?').run(randomUUID(),session.session.id);
        const current=access??identity(session.session,user);
        const map=({id,email,role,project,member})=>({id,email,role,projectId:project,accepted:!!member});
        const members=db.prepare('SELECT * FROM grants WHERE owner=? AND (member IS NOT NULL OR expires>?)').all(user.id,Date.now()).map(map);
        const shared=db.prepare(`SELECT g.id,u.email,g.role,g.project,g.member FROM grants g JOIN user u ON g.owner=u.id
          WHERE g.email=? AND (g.member=? OR (g.member IS NULL AND g.expires>?))`).all(user.email,user.id,Date.now()).map(map);
        return reply(200,{profile:{...current,email:user.email,name:user.name,twoFactor:!!user.twoFactorEnabled,members,shared}});
      }
      if(req.method!=='POST'||!Object.hasOwn(commands,op))return reply(404);
      let raw='';req.setEncoding('utf8');for await(const chunk of req){raw+=chunk;if(raw.length>4096)return reply(413);}
      const input=commands[op].parse(JSON.parse(raw));
      const publicOp=['login','register','resend','verify','challenge','forgot','reset','logout'].includes(op);
      if(!publicOp&&(!access||req.headers['x-hws-context']!==access.contextId))return reply(403);
      if(Object.hasOwn(routes,op)){
        const invoke=(path,data,cookies=cookie)=>auth.handler(new Request(`${origin}/api/auth/${path}`,{method:'POST',
          headers:{origin,cookie:cookies,'content-type':'application/json','x-real-ip':'127.0.0.1'},body:JSON.stringify(data)}));
        const data=op==='resend'?{...input,type:'email-verification'}:op==='challenge'?{code:input.otp}:input;
        const result=await invoke(routes[op],data);
        const body=await result.json().catch(()=>null);
        if(!result.ok)return reply(result.status===429?429:400);
        const cookies=result.headers.getSetCookie();
        let step=({register:'verify',resend:'verify',verify:'login',reset:'login',forgot:'reset'})[op]??'done';
        if(op==='login'&&body?.twoFactorRedirect){
          const challenge=await invoke('two-factor/send-otp',{},cookies.map(c=>c.split(';')[0]).join('; '));
          if(!challenge.ok)return reply(challenge.status===429?429:503);
          cookies.push(...challenge.headers.getSetCookie());step='challenge';
        }
        if(cookies.length)res.setHeader('Set-Cookie',cookies);
        if(user)audit(op,user.id);
        return reply(200,{step});
      }
      if(op==='invite'){
        if(access.role!=='owner'||input.email===user.email)return reply(403);
        db.prepare('DELETE FROM grants WHERE owner=? AND member IS NULL AND expires<=?').run(user.id,Date.now());
        if(db.prepare('SELECT count(*) n FROM grants WHERE owner=?').get(user.id).n>=100)return reply(429);
        const id=randomUUID();
        const added=db.prepare('INSERT OR IGNORE INTO grants VALUES(?,?,?,NULL,?,?,?)').run(id,user.id,input.email,input.role,input.projectId??null,Date.now()+604800000);
        if(!added.changes)return reply(409);
        try {await send({email:input.email,type:'invitation'});}
        catch(error){db.prepare('DELETE FROM grants WHERE id=? AND member IS NULL').run(id);throw error;}
        audit(op,user.id,id);
      }else if(op==='role'||op==='revoke'){
        if(access.role!=='owner')return reply(403);
        const result=op==='role'?db.prepare('UPDATE grants SET role=? WHERE id=? AND owner=?').run(input.role,input.id,user.id)
          :db.prepare('DELETE FROM grants WHERE id=? AND owner=?').run(input.id,user.id);
        if(!result.changes)return reply(403);
        db.prepare('UPDATE selections SET context=? WHERE active=?').run(randomUUID(),input.id);
        audit(op,user.id,input.id);
      }else if(op==='accept'||op==='switch'){
        if(op==='accept'&&!db.prepare('UPDATE grants SET member=? WHERE id=? AND email=? AND member IS NULL AND expires>?').run(user.id,input.id,user.email,Date.now()).changes)return reply(403);
        if(input.id&&!db.prepare('SELECT 1 FROM grants WHERE id=? AND member=?').get(input.id,user.id))return reply(403);
        db.prepare('UPDATE selections SET active=?,context=? WHERE session=?').run(input.id,randomUUID(),session.session.id);
        audit(op,user.id,input.id);
      }else return reply(404);
      return reply(200,{step:'done'});
    } catch {return reply(503);}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {bindings:{HWS_ACCOUNTS:'1',HWS_AUTH_LOCAL_ORIGIN:`http://127.0.0.1:${server.address().port}`,HWS_AUTH_LOCAL_KEY:key},
    async close(){await new Promise(resolve=>server.close(resolve));db.close();}};
}
