import { defineConfig } from '@playwright/test';

const origin = 'http://127.0.0.1:8788';
const fixtures = 'http://127.0.0.1:8789';
const fixtureSpecs = ['**/agent-composer.spec.ts', '**/chat-active.spec.ts', '**/commerce-trial.spec.ts', '**/file-agent.spec.ts', '**/generation.spec.ts', '**/terminal-project.spec.ts', '**/web-references.spec.ts'];
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  workers: 3,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: origin, trace: 'on', video: 'on', screenshot: 'only-on-failure', viewport: { width: 1440, height: 900 } },
  projects: [
    { name: 'application', testIgnore: [...fixtureSpecs, '**/automation-workspace.spec.ts'] },
    { name: 'chat-fixtures', testMatch: fixtureSpecs, use: { baseURL: fixtures } },
  ],
  webServer: [
    { command: 'npm run build && wrangler dev --env-file=/dev/null --local --ip 127.0.0.1 --port 8788 --var AI_MODE:off --var AI_GATEWAY_DISCOVERY:off --var AI_GATEWAY_TOKEN: --var DEMO_MODE:1 --var HWS_TEST_PROJECTS:1 --var HWS_TEST_LEGACY_AI:1 --persist-to .wrangler/tests', env: { WRANGLER_SEND_METRICS: 'false' }, url: origin, timeout: 60_000 },
    { command: 'wrangler dev --env-file=/dev/null --local --ip 127.0.0.1 --port 8789 --var AI_GATEWAY_DISCOVERY:off --var AI_GATEWAY_TOKEN: --var DEMO_MODE:1 --var HWS_COMMERCE:trial --var AI_MODE:test-fixture --var HWS_TEST_FIXTURES:1 --var HWS_TEST_PROJECTS:1 --var HWS_TEST_LEGACY_AI:1 --persist-to .wrangler/tests-fixtures', env: { WRANGLER_SEND_METRICS: 'false' }, url: fixtures, timeout: 60_000 },
  ],
});
