// Local-only launcher. Ephemeral inter-service credentials are never written to disk or CLI args.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { unstable_dev } from 'wrangler';
import { localAgent } from './local-agent.mjs';
import {freeModel,startFreeTest} from './free-test.mjs';
import {githubApp} from './site-repositories.mjs';
import { localAccess } from './agent-session.mjs';
import {localReplica} from './conversations.mjs';
import { requestStep } from './chat-transport.ts';
import { workspacePath } from '../src/site/automation.ts';
import { inspectPublicPage, browsePublicPage } from './public-page.mjs';
import { isolatedKit } from './isolated.mjs';
import { loadKnowledge } from './profiles.mjs';

const test = process.argv.includes('--check');
const accountsMode=!test&&process.argv.includes('--accounts');
const studioPort=test?8806:accountsMode?8822:8790;
const authorizeRepository=!test&&!accountsMode&&process.env.HWS_REPO_SYNC==='1'?githubApp({
  appId:process.env.HWS_GITHUB_APP_ID,installationId:process.env.HWS_GITHUB_INSTALLATION_ID,privateKey:process.env.HWS_GITHUB_APP_KEY,
}):undefined;
delete process.env.HWS_GITHUB_APP_KEY;
const agentKey = randomBytes(36).toString('hex');
const inferenceKey = randomBytes(36).toString('hex');
const common = { local:true, ip:'127.0.0.1', inspect:false, inspectorPort:0, logLevel:'none',
  experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false} };
const previewPort=test?8807:accountsMode?8823:8805;
const previewOrigin=`http://localhost:${previewPort}`;
let worker,agent,studio,local,accounts,exiting=false;
async function stop() {
  if(exiting) return;
  exiting=true;
  try {await agent?.stop();}
  finally {await Promise.allSettled([worker?.stop(),studio?.stop(),local?.close(),accounts?.close()]);}
}
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>void stop().finally(()=>process.exit(0)));

try {
  if(process.argv.includes('--free-test'))local=await startFreeTest();
  worker=await unstable_dev('runner/inference.ts',{...common,config:'wrangler.inference.jsonc',port:0,vars:{LOCAL_INFERENCE_KEY:inferenceKey}});
  async function inference(action,data,signal,onProgress) {
    if(action==='step'&&data.model===freeModel.id) {
      if(!local?.available())throw Object.assign(Error('Modèle local arrêté'),{reason:'model_unavailable',status:422});
      return local.generate(data,signal,onProgress);
    }
    if(action==='models'&&local?.available()) {
      const remote=await gateway(action).catch(()=>[]);
      return [freeModel,...remote.filter(m=>m.id!==freeModel.id)];
    }
    return gateway(action,data,signal,onProgress);
  }
  async function gateway(action,data,signal,onProgress) {
    const send=abort=>fetch(`http://127.0.0.1:${worker.port}/${action}`,{
      method:data?'POST':'GET',redirect:'error',headers:{Authorization:`Bearer ${inferenceKey}`,'Content-Type':'application/json'},
      body:data?JSON.stringify(data):undefined,signal:abort,
    });
    if(action==='step')return requestStep(send,signal,onProgress);
    const response=await send(signal?AbortSignal.any([signal,AbortSignal.timeout(100000)]):AbortSignal.timeout(28000));
    if(!response.ok) {
      const reason=await response.json().catch(()=>null);
      throw Object.assign(new Error('Transport unavailable'),{status:response.status,reason:reason?.reason,retryAfter:reason?.retryAfter});
    }
    return response.json();
  }
  const features=await inference('features');
  const persistence=test?'.wrangler/trial-check':accountsMode?'.wrangler/accounts-trial':'.wrangler/trial';
  await mkdir(persistence,{recursive:true,mode:0o700});
  if(accountsMode){
    const {startAccounts}=await import('./accounts.mjs');
    const {default:mailer}=await import('nodemailer');
    const transport=mailer.createTransport({host:'127.0.0.1',port:1025,ignoreTLS:true,connectionTimeout:3000,socketTimeout:5000});
    await transport.verify();
    const origin=`http://127.0.0.1:${studioPort}`;
    accounts=await startAccounts({origin,database:`${persistence}/identity.sqlite`,send:async({email,type,otp})=>{
      if(!email.endsWith('.test'))throw Error('Local test addresses only');
      const invitation=type==='invitation';
      await transport.sendMail({from:'HWS Studio <studio@hws.test>',to:email,
        subject:invitation?'Invitation HWS Studio':'Code de sécurité HWS Studio',
        text:invitation?`Ouvrez ${origin}/?vue=compte avec votre adresse vérifiée pour accepter cette invitation.`:`Code à usage unique : ${otp}. Ne le partagez pas.`});
    }});
  }
  const kit=await isolatedKit().catch(()=>undefined);
  console.log(kit?'Conteneurs de compilation et de navigation disponibles.':'Docker ou image indisponible : compilation et navigateur interactif désactivés.');
  const guides=await loadKnowledge();
  agent=localAgent({token:agentKey,allowed:localAccess(studioPort,agentKey),database:test?':memory:':`${persistence}/agent.sqlite`,previewOrigin,inference,safePath:workspacePath,kit,guides,
    authorizeRepository,replicate:localReplica(studioPort,agentKey),
    browseWeb:kit?.research?(url,options,signal,onCapture)=>browsePublicPage(url,options,signal,kit,undefined,onCapture):undefined,
    webFetch:async(page,signal,model)=>{
      if(features.web&&model!==freeModel.id) {
        try {return JSON.stringify(await inference('read',{page},signal));}
        catch(error) {
          // The optional paid adapter only serves its operator-configured hosts.
          // Never extend its access or retry ambiguous failures through it.
          if(error.status!==422)throw error;
        }
      }
      return inspectPublicPage(page,signal);
    }});
  agent.server.listen(0,'127.0.0.1');await once(agent.server,'listening');
  agent.previewServer.listen(previewPort,'127.0.0.1');await once(agent.previewServer,'listening');
  studio=await unstable_dev('src/edge/index.ts',{...common,config:'wrangler.jsonc',port:studioPort,persist:true,persistTo:persistence,
    vars:{...accounts?.bindings,DEMO_MODE:'1',HWS_COMMERCE:'trial',HWS_LOCAL_MULTISITE:'1',HWS_AGENT_LOCAL_ORIGIN:`http://127.0.0.1:${agent.server.address().port}`,HWS_AGENT_LOCAL_TOKEN:agentKey,HWS_AGENT_PREVIEW_ORIGINS:previewOrigin}});
  console.log(`HWS Studio et AI Builder : http://127.0.0.1:${studio.port}/`);
  if(test) {
    const origin=`http://127.0.0.1:${studio.port}`;
    const list=await fetch(`${origin}/api/projects`);
    const session=list.headers.get('set-cookie')?.split(';')[0];
    if(!session) throw new Error('No test session');
    const response=await fetch(`${origin}/api/automation`,{headers:{cookie:session}});
    const {capabilities}=await response.json();
    console.log({http:response.status,modelCount:capabilities?.models.length,agents:capabilities?.agents,tools:capabilities?.tools.map(t=>t.id)});
    if(!capabilities?.models.length) process.exitCode=1;
    await stop();
  }
} catch(error) {
  if(error.code==='HWS_STORE_BUSY')console.error('Un moteur HWS utilise déjà cette base. Utilisez l’instance en cours.');
  else if(accountsMode&&!accounts)console.error('Comptes indisponibles. Vérifiez le serveur de courriels de test local sur 127.0.0.1:1025.');
  else console.error('Démarrage local impossible.',error.code ?? error.name,error.status ?? '');
  await stop();process.exitCode=1;
}
