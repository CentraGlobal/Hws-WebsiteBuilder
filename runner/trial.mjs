// Local-only launcher. Ephemeral inter-service credentials are never written to disk or CLI args.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { unstable_dev } from 'wrangler';
import { localAgent } from './local-agent.mjs';
import { workspacePath } from '../src/site/automation.ts';
import { inspectPublicPage, browsePublicPage } from './public-page.mjs';
import { isolatedKit } from './isolated.mjs';
import { loadKnowledge } from './profiles.mjs';

const test = process.argv.includes('--check');
const agentKey = randomBytes(36).toString('hex');
const inferenceKey = randomBytes(36).toString('hex');
const common = { local:true, ip:'127.0.0.1', inspect:false, inspectorPort:0, logLevel:'none',
  experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false} };
const previewPort=test?8807:8805;
const previewOrigin=`http://localhost:${previewPort}`;
let worker,agent,studio,exiting=false;
async function stop() {
  if(exiting) return;
  exiting=true;
  await agent?.stop();
  await Promise.allSettled([worker?.stop(),studio?.stop()]);
}
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>void stop().finally(()=>process.exit(0)));

try {
  worker=await unstable_dev('runner/inference.ts',{...common,config:'wrangler.inference.jsonc',port:0,vars:{LOCAL_INFERENCE_KEY:inferenceKey}});
  async function inference(action,data,signal) {
    const response=await fetch(`http://127.0.0.1:${worker.port}/${action}`,{
      method:data?'POST':'GET',redirect:'error',headers:{Authorization:`Bearer ${inferenceKey}`,'Content-Type':'application/json'},
      body:data?JSON.stringify(data):undefined,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(100000)]):AbortSignal.timeout(28000),
    });
    if(!response.ok) throw Object.assign(new Error('Transport unavailable'),{status:response.status});
    return response.json();
  }
  const features=await inference('features');
  const persistence=test?'.wrangler/trial-check':'.wrangler/trial';
  await mkdir(persistence,{recursive:true});
  const kit=await isolatedKit().catch(()=>undefined);
  console.log(kit?'Conteneurs de compilation et de navigation disponibles.':'Docker ou image indisponible : compilation et navigateur interactif désactivés.');
  const guides=await loadKnowledge();
  agent=localAgent({token:agentKey,database:test?':memory:':`${persistence}/agent.sqlite`,previewOrigin,inference,safePath:workspacePath,kit,guides,
    browseWeb:kit?.research?(url,options,signal)=>browsePublicPage(url,options,signal,kit):undefined,
    webFetch:features.web?async(page,signal)=>JSON.stringify(await inference('read',{page},signal)):inspectPublicPage});
  agent.server.listen(0,'127.0.0.1');await once(agent.server,'listening');
  agent.previewServer.listen(previewPort,'127.0.0.1');await once(agent.previewServer,'listening');
  studio=await unstable_dev('src/edge/index.ts',{...common,config:'wrangler.jsonc',port:test?8806:8790,persist:true,persistTo:persistence,
    vars:{DEMO_MODE:'1',HWS_COMMERCE:'trial',HWS_AGENT_LOCAL_ORIGIN:`http://127.0.0.1:${agent.server.address().port}`,HWS_AGENT_LOCAL_TOKEN:agentKey,HWS_AGENT_PREVIEW_ORIGINS:previewOrigin}});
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
  console.error('Démarrage local impossible.',error.code ?? error.name,error.status ?? '');
  await stop();process.exitCode=1;
}
