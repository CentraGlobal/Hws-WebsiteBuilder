import {z} from 'zod';
import {accountReply,commands,type Command,type Principal} from '../site/accounts';
import {HttpError,json,readBytes,readJson} from './http';
import type {AuthEnv} from './runtime';
import {authenticate} from './runtime';

const offline=()=>new HttpError(503,'Le service de comptes est indisponible.');
const accessSession=z.strictObject({workspaceId:z.string().regex(/^access_[\w-]{43}$/),
  contextId:z.string().regex(/^[\w-]{43}$/),email:z.email().max(254)});

export async function stagingSession(req:Request,env:AuthEnv){
  const assertion=req.headers.get('Cf-Access-Jwt-Assertion');
  if(!assertion||assertion.length>8192||!env.HWS_AUTH)throw new HttpError(403,'Accès privé requis.');
  const result=await env.HWS_AUTH.fetch(new Request('https://hws-auth.internal/session',{
    headers:{'Cf-Access-Jwt-Assertion':assertion},redirect:'error',signal:AbortSignal.timeout(4000),
  })).catch(()=>{throw offline();});
  if(!result.ok)throw new HttpError(403,'Accès privé refusé.');
  const {workspaceId,contextId,email}=accessSession.parse(await readJson(result,2048));
  const identity={workspaceId,contextId,role:'owner' as const};
  const profile={contextId,email,name:email.split('@')[0].slice(0,70),role:identity.role,
    provider:'access' as const,twoFactor:false,active:null,shared:[],members:[]};
  return {identity,profile};
}
export function identityService(env:AuthEnv,local:boolean):NonNullable<AuthEnv['HWS_AUTH']>{
  if(!local&&env.HWS_AUTH)return env.HWS_AUTH;
  const origin=env.HWS_AUTH_LOCAL_ORIGIN,key=env.HWS_AUTH_LOCAL_KEY;
  if(!local||env.DEMO_MODE!=='1'||env.HWS_RUNTIME==='authenticated'||!origin||!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)||!key||key.length<32)throw offline();
  return {fetch:async (input:RequestInfo|URL,init?:RequestInit)=>{
    const req=new Request(input,init);
    const headers=new Headers(req.headers);headers.set('Authorization',`Bearer ${key}`);
    return fetch(origin+new URL(req.url).pathname,{headers,method:req.method,body:req.body,signal:req.signal,redirect:'error'});
  }} as NonNullable<AuthEnv['HWS_AUTH']>;
}

export async function accountRoute(req:Request,env:AuthEnv,local:boolean,canShare:(workspace:string,id:string)=>Promise<boolean>){
  const url=new URL(req.url);
  const status=req.method==='GET'&&url.pathname==='/api/account';
  if(env.HWS_ACCOUNTS!=='1'){
    if(status)return json({enabled:false});
    throw new HttpError(404,'Comptes non configurés.');
  }
  const op=status?'profile-info':url.pathname.slice('/api/account/'.length);
  if(!status&&(req.method!=='POST'||!Object.hasOwn(commands,op)))throw new HttpError(404,'Opération inconnue.');
  if(!status&&req.headers.get('Origin')!==url.origin)throw new HttpError(403,'Origine refusée.');
  const data=status?undefined:commands[op as Command].safeParse(await readJson(req,4096));
  if(data&&!data.success)throw new HttpError(422,'Vérifiez les champs, le code et la longueur du mot de passe.');
  const headers=new Headers({'Content-Type':'application/json',Cookie:req.headers.get('Cookie')??'',Origin:url.origin});
  if(!local&&req.headers.has('CF-Connecting-IP'))headers.set('X-HWS-IP',req.headers.get('CF-Connecting-IP')!);
  const context=req.headers.get('X-HWS-Context');if(context)headers.set('X-HWS-Context',context);
  try {
    const service=identityService(env,local);
    if(['invite','role','revoke'].includes(op)){
      const user=await authenticate(req,service);
      if(user.role!=='owner'||!context||context!==user.contextId||user.projectId)throw new HttpError(403,'Seul le propriétaire peut gérer les accès.');
      if(op==='invite'){
        const {projectId}=commands.invite.parse(data?.data);
        if(projectId&&!await canShare(user.workspaceId,projectId))throw new HttpError(404,'Site indisponible pour le partage.');
      }
    }
    const result=await service.fetch(new Request(`https://hws-auth.internal/account/${op}`,{
      method:req.method,headers,redirect:'error',signal:AbortSignal.timeout(12000),body:data?JSON.stringify(data.data):undefined,
    }));
    if(!result.ok){
      await result.body?.cancel();
      if(result.status===429)throw new HttpError(429,'Trop de demandes. Patientez avant de réessayer.');
      if(result.status===409)throw new HttpError(409,'Accès déjà accordé ou espace modifié. Actualisez la page.');
      if(result.status>=500)throw offline();
      throw new HttpError(result.status===403?403:400,op==='login'?'Adresse ou mot de passe incorrect, ou adresse non vérifiée.':'Opération refusée. Vérifiez vos accès et les informations saisies.');
    }
    const response=accountReply.parse(JSON.parse(new TextDecoder().decode(await readBytes(result,128000))));
    if(status?response.profile===undefined:!response.step)throw offline();
    const out=json({enabled:true,...response,...(status&&env.HWS_TERMS_VERSION?{termsVersion:env.HWS_TERMS_VERSION}:{})});
    for(const cookie of result.headers.getSetCookie()){
      if(!/;\s*HttpOnly\b/i.test(cookie)||/;\s*Domain=/i.test(cookie)||(!local&&(!/;\s*Secure\b/i.test(cookie)||!/;\s*SameSite=(Strict|Lax)\b/i.test(cookie))))throw offline();
      out.headers.append('Set-Cookie',cookie);
    }
    return out;
  }catch(error){if(error instanceof HttpError)throw error;throw offline();}
}

export function authorizedRequest(request:Request,user:Principal,accounts:boolean){
  const path=new URL(request.url).pathname;
  const edit=!['GET','HEAD'].includes(request.method);
  if(accounts&&(!user.contextId||edit&&request.headers.get('X-HWS-Context')!==user.contextId))throw new HttpError(409,'La session a changé. Actualisez la page.');
  if(user.role!=='owner'&&(path.startsWith('/api/commerce')||edit&&(/\/(archive|publish|publication|automation\/hosting)$/.test(path))))throw new HttpError(403,'Action réservée au propriétaire.');
  if(user.projectId){
    if(path==='/api/projects'&&edit)throw new HttpError(403,'Accès limité à un seul site.');
    if(path.startsWith('/api/projects/')&&path.split('/')[3]!==user.projectId)throw new HttpError(404,'Projet introuvable.');
  }
  const trusted=new Request(request);
  if(user.role!=='owner'&&edit&&path==='/api/projects')throw new HttpError(403,'Seul le propriétaire crée le site.');
  trusted.headers.set('X-HWS-Trusted-Context',user.contextId??'');
  trusted.headers.delete('Cookie');trusted.headers.delete('Authorization');
  for(const name of [...trusted.headers.keys()])if(name.toLowerCase().startsWith('cf-access-'))trusted.headers.delete(name);
  trusted.headers.set('X-HWS-Trusted-Workspace',user.workspaceId);
  trusted.headers.set('X-HWS-Trusted-Role',user.role);
  trusted.headers.set('X-HWS-Trusted-Project',user.projectId??'');
  return trusted;
}
