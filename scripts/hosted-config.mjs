// Build-time configuration for Workers Builds. Never copy local .dev.vars or the development bindings.
import { mkdir, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import {temporaryConfigs} from './temporary-studio.mjs';
import {parsePolicy} from '../src/edge/metering.ts';

const slug=z.string().regex(/^hws-site-builder-[a-z0-9-]{0,45}[a-z0-9]$/).refine(name=>!/(?:local|placeholder|fixture)/.test(name));
const host=z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/).refine(name=>!/(?:^|\.)(?:localhost|invalid|internal|test|example|local)$/.test(name));
const schema=z.object({
  HWS_TERMS_URL:z.url({protocol:/^https$/}),HWS_PRIVACY_URL:z.url({protocol:/^https$/}),HWS_SUPPORT_EMAIL:z.email(),HWS_TERMS_VERSION:z.string().regex(/^[\w.-]{1,64}$/),
  HWS_ACCOUNT_DB_ID:z.uuid(),HWS_OPS_HOST:host,HWS_OPS_AUD:z.string().regex(/^[a-f0-9]{64}$/),
  HWS_OPERATORS:z.string().transform(s=>s.split(',').map(e=>e.trim().toLowerCase())).pipe(z.array(z.email()).min(1).max(20)),
  HWS_METER_POLICY:z.string().max(4500).refine(v=>!!parsePolicy(v)),HWS_PROFILE_VERSION:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  HWS_MAIL_FROM:z.email(),HWS_ALERT_EMAIL:z.email(),HWS_CUSTOM_ZONE:z.string().regex(/^[a-f0-9]{32}$/).optional(),
  STRIPE_PRICES:z.string().transform((s,ctx)=>{try{return JSON.parse(s);}catch{ctx.addIssue({code:'custom',message:'prix'});return z.NEVER;}})
    .pipe(z.strictObject({essential:z.string(),studio:z.string(),agency:z.string(),credits:z.string()}).refine(p=>new Set(Object.values(p)).size===4&&Object.values(p).every(id=>/^price_\w+$/.test(id)))),
  HWS_CF_ACCOUNT:z.literal('0cc2146a799721aa121edfcc4aa6cd1e'),
  HWS_CONVERSATIONS_DB_ID:z.uuid().optional(),
  HWS_ACCOUNTS:z.enum(['0','1']).optional(),
  HWS_REPO_SYNC:z.enum(['0','1']).default('0'),
  HWS_DEMO_PROJECT:z.uuid().optional(),
  HWS_AGENT_POOL_SERVICES:z.string().transform(s=>s.split(',').map(name=>name.trim())).pipe(z.array(slug).min(1).max(16)).optional(),
  HWS_STUDIO_HOST:host,HWS_PUBLIC_HOST:host,HWS_AGENT_DELIVERY_ZONE:host,HWS_PREVIEW_HOST:host,
  HWS_AUTH_SERVICE:slug,HWS_AGENT_SERVICE:slug,HWS_DRAFT_BUCKET:slug,HWS_RELEASE_BUCKET:slug,HWS_QUEUE:slug,HWS_DLQ:slug,
});
if(process.argv.includes('--check-relay')||process.env.HWS_AGENT_RELAY)throw Error('Configuration retirée. Utiliser npm run check:remote.');
const dry=process.argv.includes('--check');
const result=schema.safeParse(dry?{
  HWS_TERMS_URL:'https://legal.example.net/terms',HWS_PRIVACY_URL:'https://legal.example.net/privacy',HWS_SUPPORT_EMAIL:'support@example.net',HWS_TERMS_VERSION:'dry-run',
  HWS_ACCOUNTS:'1',HWS_REPO_SYNC:'1',HWS_ACCOUNT_DB_ID:'00000000-0000-4000-8000-000000000002',
  HWS_OPS_HOST:'ops.example.net',HWS_OPS_AUD:'a'.repeat(64),HWS_OPERATORS:'admin@example.net',HWS_MAIL_FROM:'service@example.net',HWS_ALERT_EMAIL:'alert@example.net',
  HWS_METER_POLICY:JSON.stringify({daily:200,mission:50,microUSDPerCredit:1000,rates:{'openai/example':{input:100,output:200,maxInput:128000,maxOutput:8192}}}),
  STRIPE_PRICES:JSON.stringify({essential:'price_one',studio:'price_two',agency:'price_three',credits:'price_four'}),
  HWS_CF_ACCOUNT:'0cc2146a799721aa121edfcc4aa6cd1e',HWS_CONVERSATIONS_DB_ID:'00000000-0000-4000-8000-000000000001',
  HWS_STUDIO_HOST:'studio.example.net',HWS_PUBLIC_HOST:'public.example.net',HWS_PREVIEW_HOST:'preview.example.net',
  HWS_AGENT_DELIVERY_ZONE:'sites.example.net',
  HWS_AUTH_SERVICE:'hws-site-builder-auth',HWS_AGENT_SERVICE:'hws-site-builder-agent',HWS_DRAFT_BUCKET:'hws-site-builder-drafts',
  HWS_RELEASE_BUCKET:'hws-site-builder-releases',HWS_QUEUE:'hws-site-builder-queue',HWS_DLQ:'hws-site-builder-queue-dlq',
}:process.env);
if (!result.success) {
  console.error('Configuration hébergée manquante ou invalide :',result.error.issues.map(issue=>issue.path.join('.')).join(', '));
  process.exit(1);
}
const e=result.data;
if(e.HWS_ACCOUNTS!=='1'||e.HWS_REPO_SYNC!=='1'||!e.HWS_CONVERSATIONS_DB_ID||e.HWS_CONVERSATIONS_DB_ID===e.HWS_ACCOUNT_DB_ID||
   e.HWS_AGENT_SERVICE!=='hws-site-builder-agent'||e.HWS_AUTH_SERVICE!=='hws-site-builder-auth'||e.HWS_AGENT_POOL_SERVICES||
   [e.HWS_DRAFT_BUCKET,e.HWS_RELEASE_BUCKET,e.HWS_QUEUE,e.HWS_DLQ].some(v=>/staging|testing|archives|private/.test(v))||
   !dry&&[e.HWS_ACCOUNT_DB_ID,e.HWS_CONVERSATIONS_DB_ID].some(v=>v.startsWith('00000000-')||v==='612beebb-8403-48bf-af2d-9407738228cf'))throw Error('Ressources commerciales non isolées.');
const pool=(e.HWS_AGENT_POOL_SERVICES??[]).map(service=>({service,entrypoint:'StudioAgent',binding:`HWS_POOL_${service.replaceAll('-','_').toUpperCase()}`}));
if(new Set(pool.map(p=>p.binding)).size!==pool.length||pool.some(p=>p.service===e.HWS_AUTH_SERVICE||p.service===e.HWS_AGENT_SERVICE))throw Error('Services agents en double ou non isolés.');
const domains=[e.HWS_STUDIO_HOST,e.HWS_PUBLIC_HOST,e.HWS_PREVIEW_HOST,e.HWS_AGENT_DELIVERY_ZONE,e.HWS_OPS_HOST];
if(!dry&&(domains.some(h=>h==='centra.global'||h==='hospitalitywebservices.com')||['centraglobal.cloudflareaccess.com','centra.global','hospitalitywebservices.com'].includes(e.HWS_AGENT_DELIVERY_ZONE)))throw Error('Utiliser des hôtes HWS dédiés.');
for(const raw of [e.HWS_TERMS_URL,e.HWS_PRIVACY_URL]){
  const link=new URL(raw);
  if(link.username||link.password||link.search||link.hash||link.port||link.host===e.HWS_STUDIO_HOST||!dry&&link.host.endsWith('.example.net'))throw Error('URL publique des documents à vérifier.');
}
if(e.HWS_PRIVACY_URL===e.HWS_TERMS_URL)throw Error('Documents légaux distincts requis.');
if(e.HWS_OPS_HOST.endsWith('.'+e.HWS_AGENT_DELIVERY_ZONE)||!dry&&domains.some(h=>/(^|\.)(example\.net|workers\.dev)$/.test(h)))throw Error('Hôtes non isolés.');
if(new Set(domains).size!==domains.length || domains.slice(0,3).some(d=>d.endsWith('.'+e.HWS_AGENT_DELIVERY_ZONE)) ||
   e.HWS_AUTH_SERVICE===e.HWS_AGENT_SERVICE || e.HWS_DRAFT_BUCKET===e.HWS_RELEASE_BUCKET || e.HWS_QUEUE===e.HWS_DLQ) throw Error('Les domaines et ressources doivent être distincts.');
const config={
  name:'hws-site-builder',account_id:e.HWS_CF_ACCOUNT,main:'../src/edge/index.ts',compatibility_date:'2026-05-01',
  compatibility_flags:['nodejs_compat','fetch_redirect_error'],workers_dev:false,preview_urls:false,
  assets:{directory:'../dist',binding:'ASSETS',run_worker_first:true},
  routes:[{pattern:e.HWS_STUDIO_HOST,custom_domain:true},{pattern:e.HWS_PUBLIC_HOST,custom_domain:true},{pattern:`*.${e.HWS_AGENT_DELIVERY_ZONE}/*`,zone_name:e.HWS_AGENT_DELIVERY_ZONE}],
  vars:{HWS_RUNTIME:'authenticated',HWS_REPO_SYNC:e.HWS_REPO_SYNC,...(pool.length?{HWS_AGENT_POOL:pool.map(p=>p.binding).join(',')}:{}),HWS_STUDIO_ORIGIN:`https://${e.HWS_STUDIO_HOST}`,HWS_PUBLIC_ORIGIN:`https://${e.HWS_PUBLIC_HOST}`,
    ...(e.HWS_DEMO_PROJECT?{HWS_DEMO_PROJECT:e.HWS_DEMO_PROJECT}:{}),
    ...(e.HWS_ACCOUNTS==='1'?{HWS_ACCOUNTS:'1'}:{}),HWS_AGENT_DELIVERY_ZONE:e.HWS_AGENT_DELIVERY_ZONE,HWS_AGENT_PREVIEW_ORIGINS:`https://${e.HWS_PREVIEW_HOST}`,AI_MODE:'off'},
  services:[{binding:'HWS_AUTH',service:e.HWS_AUTH_SERVICE},{binding:'HWS_AGENT',service:e.HWS_AGENT_SERVICE,entrypoint:'StudioAgent'},...pool],
  ...(e.HWS_CONVERSATIONS_DB_ID?{d1_databases:[{binding:'HWS_CONVERSATIONS',database_name:'hws-site-builder-conversations',database_id:e.HWS_CONVERSATIONS_DB_ID}]}:{}),
  durable_objects:{bindings:[{name:'WORKSPACES',class_name:'Workspace'},{name:'PROJECT_DIRECTORIES',class_name:'ProjectDirectory'}]},
  migrations:[{tag:'v1',new_sqlite_classes:['Workspace']},{tag:'v2',new_sqlite_classes:['ProjectDirectory']}],
  r2_buckets:[{binding:'DRAFT_FILES',bucket_name:e.HWS_DRAFT_BUCKET},{binding:'PUBLIC_FILES',bucket_name:e.HWS_RELEASE_BUCKET}],
  queues:{producers:[{binding:'PUBLISH_QUEUE',queue:e.HWS_QUEUE}],consumers:[{queue:e.HWS_QUEUE,max_batch_size:5,max_batch_timeout:1,max_concurrency:4,max_retries:3,retry_delay:5,dead_letter_queue:e.HWS_DLQ}]},
};
config.vars.HWS_METER_POLICY=e.HWS_METER_POLICY;
Object.assign(config.vars,{HWS_TERMS_VERSION:e.HWS_TERMS_VERSION,HWS_TERMS_URL:e.HWS_TERMS_URL,HWS_PRIVACY_URL:e.HWS_PRIVACY_URL,HWS_SUPPORT_EMAIL:e.HWS_SUPPORT_EMAIL});
config.vars.STRIPE_PRICES=JSON.stringify(e.STRIPE_PRICES);
config.services.push({binding:'HWS_SUPPORT',service:e.HWS_AUTH_SERVICE,entrypoint:'SupportAccounts'});
if(e.HWS_CUSTOM_ZONE){
  Object.assign(config.vars,{HWS_CUSTOM_ZONE:e.HWS_CUSTOM_ZONE,HWS_CNAME_TARGET:`connect.${e.HWS_AGENT_DELIVERY_ZONE}`,HWS_RESERVED_HOSTS:domains});
  config.routes.push({pattern:'*/*',zone_name:e.HWS_AGENT_DELIVERY_ZONE});
}
const base={account_id:e.HWS_CF_ACCOUNT,compatibility_flags:['nodejs_compat','fetch_redirect_error'],compatibility_date:'2026-12-01',workers_dev:false,preview_urls:false,observability:{enabled:false}};
config.observability=base.observability;
const auth={...base,name:e.HWS_AUTH_SERVICE,main:'../runner/cloudflare/accounts.mjs',vars:{HWS_STUDIO_ORIGIN:config.vars.HWS_STUDIO_ORIGIN,HWS_MAIL_FROM:e.HWS_MAIL_FROM,HWS_ALERT_EMAIL:e.HWS_ALERT_EMAIL},
  send_email:[{name:'MAIL'}],d1_databases:[{binding:'ACCOUNTS',database_name:'hws-site-builder-accounts',database_id:e.HWS_ACCOUNT_DB_ID}]};
const vault={...base,name:'hws-site-builder-vault',main:'../runner/cloudflare/vault.mjs',r2_buckets:[{binding:'ARCHIVES',bucket_name:'hws-site-builder-archives'}]};
auth.vars.HWS_TERMS_VERSION=e.HWS_TERMS_VERSION;
const kit=temporaryConfigs({},{dry:true}).agent;
const {rates}=parsePolicy(e.HWS_METER_POLICY);
if(Object.keys(rates).some(id=>!/^(openai|anthropic)\/[a-z0-9][a-z0-9_.:+-]{0,199}$/.test(id)))throw Error('Fournisseur non pris en charge.');
const agent={...base,name:e.HWS_AGENT_SERVICE,main:kit.main,ai:kit.ai,browser:kit.browser,durable_objects:kit.durable_objects,migrations:kit.migrations,
  containers:[{...kit.containers[0],name:'hws-site-builder-build-production'}],
  r2_buckets:[{binding:'PRIVATE_FILES',bucket_name:'hws-site-builder-private'}],
  services:[{binding:'STUDIO_ACCESS',service:config.name,entrypoint:'AgentAccess'},{binding:'BACKUP_WRITER',service:vault.name,entrypoint:'BackupWriter'}],
  vars:{AI_MODE:'workers-ai',AI_GATEWAY_ID:'hws-site-builder-production',KIT_PACKAGES:kit.vars.KIT_PACKAGES,HWS_METERED:'1',HWS_REPO_SYNC:'1',
    PREVIEW_ORIGIN:config.vars.HWS_AGENT_PREVIEW_ORIGINS,HWS_EXTERNAL_MODELS:Object.keys(rates),
    HWS_MODEL_LIMITS:Object.fromEntries(Object.entries(rates).map(([id,{maxInput,maxOutput}])=>[id,{maxInput,maxOutput}])),
    ...(e.HWS_PROFILE_VERSION?{HWS_PROFILE_VERSION:e.HWS_PROFILE_VERSION}:{}),...(e.HWS_DEMO_PROJECT?{HWS_DEMO_PROJECT:e.HWS_DEMO_PROJECT}:{})}};
const preview={...base,name:'hws-site-builder-preview-production',main:'../runner/cloudflare/preview.mjs',routes:[{pattern:e.HWS_PREVIEW_HOST,custom_domain:true}],
  services:[{binding:'RENDER',service:agent.name}],vars:{PREVIEW_ORIGIN:agent.vars.PREVIEW_ORIGIN}};
const operations={...base,name:'hws-site-builder-operations',main:'../runner/cloudflare/operations.mjs',routes:[{pattern:e.HWS_OPS_HOST,custom_domain:true}],
  services:[{binding:'OPERATIONS',service:config.name,entrypoint:'Operations'}],vars:{HWS_OPS_ORIGIN:`https://${e.HWS_OPS_HOST}`,HWS_OPS_AUD:e.HWS_OPS_AUD,HWS_OPERATORS:e.HWS_OPERATORS}};
// A first installation can provision the private Studio entrypoints before
// the agent exists. The initial configuration never exposes an HTTP route.
const initial={...config,routes:[],services:config.services.filter(s=>s.binding!=='HWS_AGENT'),vars:{...config.vars,HWS_REPO_SYNC:'0'}};
const output=dry?'.wrangler':'.cloudflare';
await mkdir(output,{recursive:true});
for(const [label,worker] of Object.entries({worker:config,initial,auth,agent,preview,vault,operations})){
  if(dry){delete worker.account_id;worker.routes=[];worker.name+='-check';}
  await writeFile(`${output}/${label}.json`,JSON.stringify(worker,null,2)+'\n',{mode:0o600});
}
