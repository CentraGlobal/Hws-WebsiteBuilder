import assert from 'node:assert/strict';
import test from 'node:test';
import {temporaryConfigs} from './temporary-studio.mjs';

const settings={HWS_CONVERSATIONS_DB_ID:'11111111-1111-4111-8111-111111111111'};

test('Initialisation privée sans dépendance circulaire ni ressource de données',()=>{
  const configs=temporaryConfigs({HWS_STAGING_ACCESS_READY:'1',HWS_STAGING_ENABLE_AI:'1'},{bootstrapOnly:true});
  assert.deepEqual(Object.keys(configs),['bootstrap']);
  const {bootstrap}=configs;
  assert.equal(bootstrap.main,'../runner/cloudflare/bootstrap.mjs');
  assert.equal(bootstrap.workers_dev,false);
  assert.equal(bootstrap.preview_urls,false);
  for(const key of ['routes','services','assets','vars','containers','d1_databases','r2_buckets','durable_objects'])assert.ok(!(key in bootstrap));
  const {studio,agent,preview,auth}=temporaryConfigs(settings);
  assert.equal(bootstrap.name,studio.name);
  assert.deepEqual(agent.services,[{binding:'STUDIO_ACCESS',service:bootstrap.name,entrypoint:'AgentAccess'}]);
  assert.deepEqual(studio.services,[{binding:'HWS_AUTH',service:'hws-site-builder-auth-staging'},
    {binding:'HWS_AGENT',service:agent.name,entrypoint:'StudioAgent'}]);
  assert.deepEqual(preview.services,[{binding:'RENDER',service:agent.name}]);
  assert.deepEqual(agent.migrations,[{tag:'v1',new_sqlite_classes:['CloudProject','BuildContainer']},{tag:'v2',new_sqlite_classes:['GenerationQueue']}]);
  assert.deepEqual(agent.durable_objects.bindings.filter(b=>b.name==='GENERATION_QUEUE'),[{name:'GENERATION_QUEUE',class_name:'GenerationQueue'}]);
  for(const other of [studio,auth,preview])assert.ok(!other.durable_objects?.bindings.some(b=>b.name==='GENERATION_QUEUE'));
  const enabled=temporaryConfigs({...settings,HWS_STAGING_BACKUPS:'1'});
  assert.deepEqual(enabled.agent.services.at(-1),{binding:'BACKUP_WRITER',service:'hws-site-builder-vault-staging',entrypoint:'BackupWriter'});
  for(const worker of [enabled.studio,enabled.preview,enabled.auth])assert.ok(!worker.services?.some(b=>b.binding==='BACKUP_WRITER'));
  assert.throws(()=>temporaryConfigs({...settings,HWS_STAGING_BACKUPS:'yes'}));
});

test('La préproduction reste fermée par défaut, catalogue seul sur le moteur privé',()=>{
  const configs=temporaryConfigs(settings);
  for(const config of Object.values(configs)){
    assert.ok(config.name.startsWith('hws-site-builder-'));
    assert.equal(config.workers_dev,false);
    assert.equal(config.preview_urls,false);
    assert.ok(!config.routes&&!config.queues&&!config.vars.DEMO_MODE);
  }
  assert.equal(configs.studio.vars.HWS_STUDIO_ONLY,'1');
  assert.equal(configs.studio.vars.HWS_RUNTIME,'authenticated');
  assert.deepEqual(configs.agent.ai,{binding:'AI'});
  assert.deepEqual(configs.agent.browser,{binding:'REFERENCE_BROWSER'});
  for(const worker of [configs.studio,configs.preview,configs.auth])assert.ok(!worker.ai&&!worker.browser);
  assert.equal(configs.agent.vars.AI_MODE,'workers-ai-catalog');
  assert.throws(()=>temporaryConfigs({...settings,HWS_EXTERNAL_MODELS:'["google/model"]'}));
  assert.deepEqual(temporaryConfigs({...settings,HWS_EXTERNAL_MODELS:'["openai/test","anthropic/test"]'}).agent.vars.HWS_EXTERNAL_MODELS,['openai/test','anthropic/test']);
  assert.deepEqual(configs.agent.vars.HWS_EXTERNAL_MODELS,[]);
  assert.throws(()=>temporaryConfigs({...settings,HWS_EXTERNAL_MODELS:'["dynamic/route"]'}));
  assert.ok(!configs.agent.vars.AI_GATEWAY_TOKEN&&!configs.agent.vars.AI_GATEWAY_ACCOUNT);
  assert.equal(configs.agent.containers[0].scheduling_policy,'durable_object');
  assert.equal(configs.agent.containers[0].images.kit.build_context,'../runner/sandbox');
  assert.throws(()=>temporaryConfigs({}));
  assert.throws(()=>temporaryConfigs({...settings,HWS_WORKERS_SUBDOMAIN:'other'}));
  assert.throws(()=>temporaryConfigs({...settings,HWS_STAGING_ACCESS_READY:'true'}));
  assert.throws(()=>temporaryConfigs({...settings,HWS_STAGING_ENABLE_AI:'yes'}));
});

test('Exposition et IA indépendantes ; la simulation ignore les options distantes',()=>{
  const access={...settings,HWS_STAGING_ACCESS_READY:'1',HWS_STAGING_STUDIO_AUD:'a'.repeat(64),HWS_STAGING_PREVIEW_AUD:'b'.repeat(64)};
  assert.throws(()=>temporaryConfigs({...access,HWS_STAGING_STUDIO_AUD:undefined}));
  assert.throws(()=>temporaryConfigs({...access,HWS_STAGING_PREVIEW_AUD:access.HWS_STAGING_STUDIO_AUD}));
  const {studio,agent,preview,auth}=temporaryConfigs(access);
  assert.equal(auth.name,studio.services[0].service);
  assert.equal(auth.vars.HWS_ACCESS_AUD,access.HWS_STAGING_STUDIO_AUD);
  assert.equal(preview.vars.HWS_ACCESS_AUD,access.HWS_STAGING_PREVIEW_AUD);
  assert.ok(!auth.workers_dev&&!auth.preview_urls&&!auth.services&&!auth.routes);
  assert.ok(studio.workers_dev&&preview.workers_dev&&!agent.workers_dev);
  assert.equal(agent.vars.AI_MODE,'workers-ai-catalog');
  const ai=temporaryConfigs({...settings,HWS_STAGING_ENABLE_AI:'1'});
  assert.equal(ai.agent.vars.AI_MODE,'workers-ai');
  assert.ok(!ai.agent.workers_dev&&!ai.preview.workers_dev&&!ai.studio.workers_dev);
  const dry=temporaryConfigs({...access,HWS_STAGING_ENABLE_AI:'1'},{dry:true});
  for(const config of Object.values(dry))assert.ok(!config.workers_dev&&!config.account_id);
  assert.equal(dry.agent.vars.AI_MODE,'workers-ai-catalog');
  assert.notEqual(dry.studio.d1_databases[0].database_id,settings.HWS_CONVERSATIONS_DB_ID);
  assert.throws(()=>temporaryConfigs({HWS_CONVERSATIONS_DB_ID:dry.studio.d1_databases[0].database_id}));
});
