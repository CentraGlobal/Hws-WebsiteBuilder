// Separate from the multi-domain deployment. No route or binding to public
// delivery, payments, demo sessions or a developer machine.
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';
import ts from 'typescript';

// Derive supported output formats from the installed binding, not a hand-maintained list of model names.
function chatSchemas(declarations){
  const file=ts.createSourceFile('workers.d.ts',declarations,ts.ScriptTarget.Latest);
  const chat=new Set(file.statements.filter(ts.isClassDeclaration).filter(node=>node.members.some(member=>
    member.name?.getText(file)==='postProcessedOutputs'&&member.type?.getText(file)==='ChatCompletionsOutput')).map(node=>node.name.text));
  const ai=file.statements.find(node=>ts.isInterfaceDeclaration(node)&&node.name.text==='AiModels');
  const names=ai?.members.filter(member=>chat.has(member.type?.getText(file))).map(member=>member.name.text);
  if(!names?.length)throw Error('Schémas Workers AI indisponibles.');
  return names;
}
const chatModels=chatSchemas(await readFile(new URL('../node_modules/@cloudflare/workers-types/index.d.ts',import.meta.url),'utf8'));
const externalModels=z.array(z.string().max(220).regex(/^(?!dynamic\/|workers-ai\/)[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.:+-]*(?:\/[a-z0-9][a-z0-9_.:+-]*)?$/i)).max(100);

const lock=JSON.parse(await readFile(new URL('../runner/sandbox/package-lock.json',import.meta.url),'utf8'));
const packages=Object.fromEntries(Object.keys(lock.packages[''].dependencies).map(name=>[name,lock.packages[`node_modules/${name}`].version]));
const name='hws-site-builder-staging';
const account='0cc2146a799721aa121edfcc4aa6cd1e';
const testDatabase='00000000-0000-4000-8000-000000000001';
const flag=z.enum(['0','1']).default('0');

export function temporaryConfigs(env,{dry=false,bootstrapOnly=false}={}){
const base={compatibility_date:'2026-12-01',compatibility_flags:['nodejs_compat','fetch_redirect_error'],
  ...(!dry?{account_id:account}:{}),workers_dev:false,preview_urls:false,observability:{enabled:false}};
// First deployment only: the agent can bind to AgentAccess before the final
// Studio exists. No routes, credentials, bindings or customer data at this step.
const bootstrap={...base,name,main:'../runner/cloudflare/bootstrap.mjs'};
if(bootstrapOnly)return {bootstrap};
const settings=dry?{}:env;
const expose=flag.parse(settings.HWS_STAGING_ACCESS_READY)==='1';
const audience=z.string().regex(/^[a-f0-9]{64}$/).optional();
const studioAud=audience.parse(settings.HWS_STAGING_STUDIO_AUD);
const previewAud=audience.parse(settings.HWS_STAGING_PREVIEW_AUD);
if((studioAud&&studioAud===previewAud)||(expose&&(!studioAud||!previewAud))){
  throw Error('Deux applications Access distinctes sont requises pour ouvrir la préproduction.');
}
const auth={...base,name:'hws-site-builder-auth-staging',main:'../runner/cloudflare/auth.mjs',
  vars:{HWS_ACCESS_AUD:studioAud??''}};
const inference=flag.parse(settings.HWS_STAGING_ENABLE_AI)==='1';
const subdomain=z.literal('imad-0cc').default('imad-0cc').parse(settings.HWS_WORKERS_SUBDOMAIN);
const label=dry?'validation':subdomain;
const d1=dry?testDatabase:z.uuid().refine(id=>id!==testDatabase).parse(settings.HWS_CONVERSATIONS_DB_ID);
const config={
  ...base,name,main:'../src/edge/index.ts',compatibility_date:'2026-05-01',workers_dev:expose,
  assets:{directory:'../dist',binding:'ASSETS',run_worker_first:true},
  vars:{HWS_RUNTIME:'authenticated',HWS_STUDIO_ONLY:'1',HWS_ACCOUNTS:'1',AI_MODE:'off',
    HWS_STUDIO_ORIGIN:`https://${name}.${label}.workers.dev`,
    HWS_AGENT_PREVIEW_ORIGINS:`https://hws-site-builder-preview.${label}.workers.dev`},
  services:[{binding:'HWS_AUTH',service:auth.name},
    {binding:'HWS_AGENT',service:'hws-site-builder-agent-staging',entrypoint:'StudioAgent'}],
  durable_objects:{bindings:[{name:'WORKSPACES',class_name:'Workspace'},{name:'PROJECT_DIRECTORIES',class_name:'ProjectDirectory'}]},
  d1_databases:[{binding:'HWS_CONVERSATIONS',database_name:'hws-site-builder-conversations-staging',database_id:d1}],
  migrations:[{tag:'v1',new_sqlite_classes:['Workspace','ProjectDirectory']}],
};
const agent={...base,name:'hws-site-builder-agent-staging',main:'../runner/cloudflare/agent.mjs',
  ai:{binding:'AI'},
  browser:{binding:'REFERENCE_BROWSER'},
  vars:{PREVIEW_ORIGIN:config.vars.HWS_AGENT_PREVIEW_ORIGINS,KIT_PACKAGES:packages,AI_MODE:inference?'workers-ai':'workers-ai-catalog',
    HWS_CHAT_SCHEMAS:chatModels,HWS_EXTERNAL_MODELS:externalModels.parse(JSON.parse(settings.HWS_EXTERNAL_MODELS??'[]')),
    ...(settings.HWS_PROFILE_VERSION?{HWS_PROFILE_VERSION:z.string().regex(/^[a-f0-9]{64}$/).parse(settings.HWS_PROFILE_VERSION)}:{})},
  services:[{binding:'STUDIO_ACCESS',service:name,entrypoint:'AgentAccess'},
    ...(flag.parse(settings.HWS_STAGING_BACKUPS)==='1'?[{binding:'BACKUP_WRITER',service:'hws-site-builder-vault-staging',entrypoint:'BackupWriter'}]:[])],
  r2_buckets:[{binding:'PRIVATE_FILES',bucket_name:'hws-site-builder-private-staging'}],
  durable_objects:{bindings:[{name:'SITES',class_name:'CloudProject'},{name:'BUILDS',class_name:'BuildContainer'},{name:'GENERATION_QUEUE',class_name:'GenerationQueue'}]},
  migrations:[{tag:'v1',new_sqlite_classes:['CloudProject','BuildContainer']},{tag:'v2',new_sqlite_classes:['GenerationQueue']}],
  containers:[{name:'hws-site-builder-build-staging',class_name:'BuildContainer',scheduling_policy:'durable_object',
    images:{kit:{dockerfile:'../runner/sandbox/Dockerfile',build_context:'../runner/sandbox'}},observability:{enabled:false}}],
};
const preview={...base,name:'hws-site-builder-preview',main:'../runner/cloudflare/protected-preview.mjs',workers_dev:expose,
  vars:{PREVIEW_ORIGIN:agent.vars.PREVIEW_ORIGIN,HWS_ACCESS_AUD:previewAud??''},services:[{binding:'RENDER',service:agent.name}]};
return {...(dry?{bootstrap}:{}),studio:config,auth,agent,preview};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const dry=process.argv.includes('--check');
  const configs=temporaryConfigs(process.env,{dry,bootstrapOnly:process.argv.includes('--bootstrap')});
  const out=dry?'.wrangler':'.cloudflare';
  await mkdir(out,{recursive:true});
  for(const [key,value] of Object.entries(configs)){
    await writeFile(`${out}/temporary-${key}.json`,JSON.stringify(value,null,2)+'\n',{mode:0o600});
  }
}
