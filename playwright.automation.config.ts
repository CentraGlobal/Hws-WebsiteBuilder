import { defineConfig } from '@playwright/test';
const base = 'http://127.0.0.1:8803';
export default defineConfig({
  testDir:'./tests', testMatch:'**/automation-workspace.spec.ts', fullyParallel:true, workers:2, reporter:'list',
  use:{baseURL:base,viewport:{width:1365,height:850},trace:'retain-on-failure',screenshot:'only-on-failure'},
  webServer:[
    {command:'node runner/studio-fixture.mjs',url:'http://127.0.0.1:8802/ready',reuseExistingServer:false},
    {command:'npm run build && wrangler dev --env-file=/dev/null --local --ip 127.0.0.1 --port 8803 --var DEMO_MODE:1 --var AI_MODE:off --var HWS_TEST_PROJECTS:1 --var HWS_AGENT_LOCAL_ORIGIN:http://127.0.0.1:8802 --var HWS_AGENT_LOCAL_TOKEN:fixture-runtime-credential-not-a-secret --var HWS_AGENT_PREVIEW_ORIGINS:http://localhost:8802 --persist-to .wrangler/tests-automation',env:{WRANGLER_SEND_METRICS:'false'},url:base,timeout:60_000,reuseExistingServer:false},
  ],
});
