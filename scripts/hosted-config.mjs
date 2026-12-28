// Build-time configuration for Workers Builds. Never copy local .dev.vars or the development bindings.
import { mkdir, writeFile } from 'node:fs/promises';
import { z } from 'zod';

const slug=z.string().regex(/^hws-site-builder-[a-z0-9-]{0,45}[a-z0-9]$/).refine(name=>!/(?:local|placeholder|fixture)/.test(name));
const host=z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/).refine(name=>!/(?:^|\.)(?:localhost|invalid|internal|test|example|local)$/.test(name));
const schema=z.object({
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
const pool=(e.HWS_AGENT_POOL_SERVICES??[]).map(service=>({service,entrypoint:'StudioAgent',binding:`HWS_POOL_${service.replaceAll('-','_').toUpperCase()}`}));
if(new Set(pool.map(p=>p.binding)).size!==pool.length||pool.some(p=>p.service===e.HWS_AUTH_SERVICE||p.service===e.HWS_AGENT_SERVICE))throw Error('Services agents en double ou non isolés.');
const domains=[e.HWS_STUDIO_HOST,e.HWS_PUBLIC_HOST,e.HWS_PREVIEW_HOST,e.HWS_AGENT_DELIVERY_ZONE];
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
const output=dry?'.wrangler':'.cloudflare';
await mkdir(output,{recursive:true});
if(dry){delete config.account_id;config.routes=[];config.name='hws-site-builder-check';}
await writeFile(`${output}/worker.json`,JSON.stringify(config,null,2)+'\n',{mode:0o600});
