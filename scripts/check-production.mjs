import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
execFileSync(process.execPath,['--experimental-strip-types','scripts/hosted-config.mjs','--check'],{stdio:'inherit'});
for(const name of ['auth','initial','agent','operations','worker','preview','vault']){
  const file=`.wrangler/${name}.json`,data=JSON.parse(readFileSync(file,'utf8'));
  assert.ok(!data.account_id&&!data.workers_dev&&!data.preview_urls&&!data.routes.length);
  assert.doesNotMatch(JSON.stringify(data),/staging|HWS_GITHUB_APP_KEY|STRIPE_SECRET_KEY|HWS_VAULT_KEY|HWS_AUTH_SECRET|DEMO_MODE|HWS_CUSTOM_TOKEN/);
  if(name==='agent')assert.equal(data.vars.HWS_METERED,'1');
  if(name==='worker')assert.equal(data.vars.HWS_ACCOUNTS,'1');
  if(name==='initial')assert.ok(data.vars.HWS_REPO_SYNC==='0'&&!data.services.some(s=>s.binding==='HWS_AGENT'));
  execFileSync('npx',['wrangler','deploy','--dry-run','--config',file],{stdio:'inherit',env:{...process.env,WRANGLER_HIDE_BANNER:'true',WRANGLER_SEND_METRICS:'false'}});
}
