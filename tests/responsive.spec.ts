import { expect, test } from '@playwright/test';
import { createTestProject } from './helpers';

const matrix = [[320, 740], [390, 844], [430, 932], [844, 390], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]];
for (const [width, height] of matrix) {
  test(`aperçu, langue et édition : ${width}×${height}`, async ({ browser }, info) => {
    const context = await browser.newContext({ baseURL: 'http://127.0.0.1:8788', viewport: { width, height }, hasTouch: width <= 844, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      const project = await createTestProject(page.request);
      await page.goto(project.editor);
      await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
      const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      expect(await noOverflow()).toBeTruthy();
      await expect(page.getByRole('heading', { name: 'Aperçu du site' })).toBeVisible();
      await page.getByRole('group', { name: 'Langue de l’aperçu' }).getByRole('button', { name: 'EN' }).click();
      await page.getByRole('button', { name: 'Aperçu mobile' }).click();
      const block = page.getByRole('button', { name: 'Sélectionner « Our services »' });
      if (width <= 844) await block.tap(); else await block.click();
      await expect(page.getByRole('textbox', { name: 'Titre', exact: true })).toHaveValue('Our services');
      expect(await noOverflow()).toBeTruthy();
      if (width === 390 || width === 1440) {
        await info.attach('éditeur', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
      }
      await page.getByRole('button', { name: 'Assistant IA' }).click();
      await expect(page.getByLabel('Modèle IA')).toBeVisible();
      expect(await noOverflow()).toBeTruthy();
    } finally { await context.close(); }
  });
}
