import { expect, test } from '@playwright/test';
import { createTestProject, jsonWrite } from './helpers';

type Paints = { lcp: number; cls: number };

test('diagnostic mobile bridé du site publié local, trois navigations neuves', async ({ browser, request }, info) => {
  const project = await createTestProject(request);
  const workspace = await (await request.get(`${project.api}/workspace`)).json();
  const publish = await request.post(`${project.api}/publish`, { headers: jsonWrite, data: { revision: 0 } });
  expect(publish.ok()).toBeTruthy();
  await expect.poll(async () => (await (await request.get(`${project.api}/publication`)).json())?.state).toBe('published');
  const samples: Paints[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    try {
      await context.addInitScript(() => {
        const paints = { lcp: 0, cls: 0 };
        Object.assign(window, { hwsPaints: paints });
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) paints.lcp = entry.startTime;
        }).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver(list => {
          for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput: boolean; value: number })[]) {
            if (!entry.hadRecentInput) paints.cls += entry.value;
          }
        }).observe({ type: 'layout-shift', buffered: true });
      });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 95_000 });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await page.goto(`http://127.0.0.1:8788${workspace.sitePath}fr/`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => (window as unknown as { hwsPaints: Paints }).hwsPaints.lcp > 0);
      await expect(page.getByRole('heading', { name: 'Projet de test' })).toBeVisible();
      expect(await page.evaluate(() => document.fonts.check('16px "Instrument Serif"'))).toBeTruthy();
      samples.push(await page.evaluate(() => (window as unknown as { hwsPaints: Paints }).hwsPaints));
    } finally { await context.close(); }
  }
  const med = (key: keyof Paints) => samples.map(item => item[key]).sort((a, b) => a - b)[1];
  const summary = { profiles: 3, latencyMs: 150, downKBps: 200, cpuSlowdown: 4, medianLcpMs: med('lcp'), medianObservedLayoutShiftSum: med('cls'), samples };
  console.log('Diagnostic de rendu local', JSON.stringify(summary));
  await info.attach('performance-mobile-publiée', { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });
});
