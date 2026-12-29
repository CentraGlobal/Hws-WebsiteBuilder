import {betterAuth} from 'better-auth';
import {emailOTP,twoFactor} from 'better-auth/plugins';
import {EmailMessage} from 'cloudflare:email';
import {WorkerEntrypoint} from 'cloudflare:workers';
import {z} from 'zod';
import {commands} from '../../src/site/accounts.ts';

const routes={register:'sign-up/email',login:'sign-in/email',logout:'sign-out',verify:'email-otp/verify-email',resend:'email-otp/send-verification-otp',
  forgot:'email-otp/request-password-reset',reset:'email-otp/reset-password',profile:'update-user',others:'revoke-other-sessions',remove:'delete-user',
  enable:'two-factor/enable',disable:'two-factor/disable',challenge:'two-factor/verify-otp'};
const reply=(status,body={})=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
// Separate named service, never reachable through the public account proxy.
export class SupportAccounts extends WorkerEntrypoint {
  async resolveEditor(context,project){
    const row=await this.env.ACCOUNTS.prepare(`SELECT s.userId,s.expiresAt,x.active,g.owner,g.role,g.project
      FROM selections x JOIN session s ON x.session=s.id JOIN user u ON s.userId=u.id
      LEFT JOIN grants g ON x.active=g.id AND g.member=s.userId WHERE x.context=? AND u.emailVerified=1`).bind(context).first();
    if(!row||!(new Date(row.expiresAt).getTime()>Date.now()))return null;
    if(!row.active)return row.userId;
    return row.role==='editor'&&(!row.project||row.project===project)?row.owner:null;
  }
  async list(cursor){
    if(!/^[a-zA-Z0-9_-]{0,128}$/.test(cursor))throw Error();
    return (await this.env.ACCOUNTS.prepare('SELECT id,email FROM user WHERE emailVerified=1 AND id>? ORDER BY id LIMIT 25').bind(cursor).all()).results;
  }
  async send(id,type,operator){
    if(!['incident','ready','online','billing'].includes(type))return false;
    const owner=await this.env.ACCOUNTS.prepare('SELECT email FROM user WHERE id=? AND emailVerified=1').bind(id).first();
    if(!owner)return false;
    await notify(this.env,operator?this.env.HWS_ALERT_EMAIL:owner.email,type);return true;
  }
}
const subjects={invitation:'Invitation HWS Studio',otp:'Code HWS Studio',ready:'HWS Studio : site disponible',incident:'HWS Studio : intervention requise',online:'HWS Studio : mise en ligne',billing:'HWS Studio : facturation'};
export async function notify(env,email,type,code){
  const from=z.email().parse(env.HWS_MAIL_FROM),to=z.email().parse(email);
  const subject=subjects[type];if(!subject)throw Error();
  const text=code?`Votre code personnel : ${z.string().regex(/^\d{6}$/).parse(code)}. Ne le communiquez jamais.`:
    `Consultez votre espace personnel : ${env.HWS_STUDIO_ORIGIN}/`;
  const raw=`From: HWS Studio <${from}>\r\nTo: ${to}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${text}`;
  await env.MAIL.send(new EmailMessage(from,to,raw));
}

export async function handle(req,env,send){
  const origin=env.HWS_STUDIO_ORIGIN,db=env.ACCOUNTS,url=new URL(req.url);
  if(url.origin!=='https://hws-auth.internal'||!/^https:\/\/[a-z0-9.-]+$/.test(origin)||!db||!(env.HWS_AUTH_SECRET?.length>=40))return reply(403);
  const auth=betterAuth({appName:'HWS Studio',baseURL:origin,database:db,secret:env.HWS_AUTH_SECRET,telemetry:{enabled:false},logger:{disabled:true},
    emailAndPassword:{enabled:true,requireEmailVerification:true,minPasswordLength:12,maxPasswordLength:128,revokeSessionsOnPasswordReset:true},
    emailVerification:{sendOnSignUp:true,autoSignInAfterVerification:false},user:{deleteUser:{enabled:true}},
    session:{expiresIn:604800,disableSessionRefresh:true,cookieCache:{enabled:false}},rateLimit:{enabled:true,window:60,max:80,storage:'database'},
    advanced:{cookiePrefix:'hws_account',useSecureCookies:true,defaultCookieAttributes:{httpOnly:true,secure:true,sameSite:'lax',path:'/'},ipAddress:{ipAddressHeaders:['x-real-ip']}},
    plugins:[emailOTP({overrideDefaultEmailVerification:true,storeOTP:'hashed',allowedAttempts:4,expiresIn:600,sendVerificationOTP:({email,otp})=>send(email,'otp',otp)}),
      twoFactor({skipVerificationOnEnable:true,otpOptions:{storeOTP:'hashed',allowedAttempts:4,sendOTP:({user,otp})=>send(user.email,'otp',otp)}})]});
  const cookie=req.headers.get('Cookie')??'';
  const session=await auth.api.getSession({headers:new Headers({cookie}),query:{disableRefresh:true}});
  const user=session?.user.emailVerified?session.user:null;
  const query=(sql,...args)=>db.prepare(sql).bind(...args);
  let access;
  if(user){
    const sid=session.session.id;
    let row=await query('SELECT active,context FROM selections WHERE session=?',sid).first();
    if(!row){await query('INSERT OR IGNORE INTO selections VALUES(?,?,NULL)',sid,crypto.randomUUID()).run();row=await query('SELECT active,context FROM selections WHERE session=?',sid).first();}
    const grant=row.active&&await query('SELECT * FROM grants WHERE id=? AND member=?',row.active,user.id).first();
    if(!row.active||grant)access={workspaceId:grant?.owner??user.id,role:grant?.role??'owner',contextId:row.context,projectId:grant?.project??undefined,active:row.active};
    else if(url.pathname==='/account/profile-info'){
      const next=crypto.randomUUID();
      if(!(await query('UPDATE selections SET active=NULL,context=? WHERE session=? AND context=?',next,sid,row.context).run()).meta.changes)return reply(409);
      access={workspaceId:user.id,role:'owner',contextId:next,active:null};
    }
  }
  if(url.pathname==='/session'&&req.method==='GET'){
    if(!access)return reply(401);
    const {active,...principal}=access;return reply(200,principal);
  }
  if(req.headers.get('origin')!==origin||!url.pathname.startsWith('/account/'))return reply(403);
  const op=url.pathname.slice(9);
  if(op==='profile-info'&&req.method==='GET'){
    if(!access)return reply(200,{profile:null});
    const [members,shared]=await db.batch([
      query('SELECT id,email,role,project,member FROM grants WHERE owner=? AND (member IS NOT NULL OR expires>?) LIMIT 100',user.id,Date.now()),
      query('SELECT g.id,u.email,g.role,g.project,g.member FROM grants g JOIN user u ON g.owner=u.id WHERE g.email=? AND (g.member=? OR (g.member IS NULL AND g.expires>?)) ORDER BY g.member IS NOT NULL DESC LIMIT 100',user.email,user.id,Date.now())]);
    const map=({id,email,role,project,member})=>({id,email,role,projectId:project,accepted:!!member});
    return reply(200,{profile:{...access,email:user.email,name:user.name,twoFactor:!!user.twoFactorEnabled,members:members.results.map(map),shared:shared.results.map(map)}});
  }
  if(req.method!=='POST'||!Object.hasOwn(commands,op))return reply(404);
  const data=commands[op].parse(await req.json());
  if(op==='register'&&env.HWS_TERMS_VERSION&&data.termsVersion!==env.HWS_TERMS_VERSION)return reply(400);
  if(!['login','register','resend','verify','challenge','forgot','reset','logout'].includes(op)&&(!access||access.contextId!==req.headers.get('X-HWS-Context')))return reply(403);
  if(Object.hasOwn(routes,op)){
    const invoke=(path,body,cookies=cookie)=>auth.handler(new Request(`${origin}/api/auth/${path}`,{method:'POST',headers:{origin,cookie:cookies,
      'content-type':'application/json','x-real-ip':req.headers.get('X-HWS-IP')??'127.0.0.1'},body:JSON.stringify(body)}));
    const result=await invoke(routes[op],op==='register'?{name:data.name,email:data.email,password:data.password}:op==='resend'?{...data,type:'email-verification'}:op==='challenge'?{code:data.otp}:data);
    if(!result.ok)return reply(result.status===429?429:result.status>=500?503:400);
    const body=await result.json().catch(()=>null),cookies=result.headers.getSetCookie();
    if(op==='register'&&env.HWS_TERMS_VERSION&&body?.user?.id){
      await query('INSERT OR IGNORE INTO accepted_terms SELECT id,?,? FROM user WHERE id=? AND email=?',env.HWS_TERMS_VERSION,Date.now(),body.user.id,data.email).run();
    }
    let step=({register:'verify',resend:'verify',verify:'login',forgot:'reset',reset:'login'})[op]??'done';
    if(op==='login'&&body?.twoFactorRedirect){
      const challenge=await invoke('two-factor/send-otp',{},cookies.map(c=>c.split(';')[0]).join('; '));
      if(!challenge.ok)return reply(503);
      cookies.push(...challenge.headers.getSetCookie());step='challenge';
    }
    const out=reply(200,{step});for(const c of cookies)out.headers.append('Set-Cookie',c);return out;
  }
  const audit=id=>query('INSERT INTO access_events VALUES(?,?,?,?)',op,user.id,id,Date.now());
  if(op==='invite'){
    if(access.role!=='owner'||user.email===data.email)return reply(403);
    const id=crypto.randomUUID();
    const [,added]=await db.batch([query('DELETE FROM grants WHERE owner=? AND member IS NULL AND expires<=?',user.id,Date.now()),
      query('INSERT OR IGNORE INTO grants SELECT ?,?,?,NULL,?,?,? WHERE (SELECT count(*) FROM grants WHERE owner=?)<100',id,user.id,data.email,data.role,data.projectId??null,Date.now()+604800000,user.id)]);
    if(!added.meta.changes)return reply(409);
    try{await send(data.email,'invitation');}catch{await query('DELETE FROM grants WHERE id=? AND member IS NULL',id).run();return reply(503);}
    await audit(id).run();
  }else if(op==='role'||op==='revoke'){
    if(access.role!=='owner')return reply(403);
    const [changed]=await db.batch([op==='role'?query('UPDATE grants SET role=? WHERE owner=? AND id=?',data.role,user.id,data.id):query('DELETE FROM grants WHERE owner=? AND id=?',user.id,data.id),
      query('UPDATE selections SET context=lower(hex(randomblob(16))) WHERE active=? AND changes()>0',data.id),audit(data.id)]);
    if(!changed.meta.changes)return reply(403);
  }else if(op==='accept'||op==='switch'){
    if(op==='accept'&&!(await query('UPDATE grants SET member=? WHERE id=? AND email=? AND member IS NULL AND expires>?',user.id,data.id,user.email,Date.now()).run()).meta.changes)return reply(403);
    const [changed]=await db.batch([query('UPDATE selections SET active=?,context=? WHERE session=? AND context=? AND (? IS NULL OR EXISTS(SELECT 1 FROM grants WHERE id=? AND member=?))',data.id,crypto.randomUUID(),session.session.id,access.contextId,data.id,data.id,user.id),audit(data.id)]);
    if(!changed.meta.changes)return reply(403);
  }else return reply(404);
  return reply(200,{step:'done'});
}
export default {async fetch(req,env){try{return await handle(req,env,(...args)=>notify(env,...args));}catch{return reply(503);}}};
