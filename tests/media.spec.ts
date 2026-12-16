import { expect, test } from '@playwright/test';
import { confirmPublish, createTestProject, pixel, showInspector } from './helpers';

test('une image importée dans la médiathèque peut être retrouvée et réutilisée jusqu’à la publication', async ({ page }) => {
  const project = await createTestProject(page.request, 'Studio Mer');
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await showInspector(page);
  await page.getByRole('button', { name: 'Ouvrir la médiathèque' }).click();
  await expect(page.getByText('Aucune image dans ce projet.')).toBeVisible();
  await page.getByLabel('Importer dans la médiathèque').setInputFiles({ name: 'Façade.png', mimeType: 'image/png', buffer: pixel });
  await page.getByRole('button', { name: /Façade.png/ }).click();
  await page.getByRole('textbox', { name: 'Texte alternatif' }).fill('Façade du studio');
  await expect(page.getByRole('img', { name: 'Façade du studio' })).toBeVisible();
  await page.getByRole('button', { name: 'Sélectionner « Nos services »' }).click();
  await page.getByRole('button', { name: 'Ouvrir la médiathèque' }).click();
  await page.getByLabel('Rechercher une image').fill('facade');
  await page.getByRole('button', { name: /Façade.png/ }).click();
  await page.getByRole('textbox', { name: 'Texte alternatif' }).fill('Entrée des services');
  const result = await (await page.request.get(`${project.api}/media`)).json();
  expect(result.assets).toHaveLength(1);
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await confirmPublish(page);
  const href = (await page.getByRole('link', { name: 'Voir le site', exact: true }).getAttribute('href'))!;
  await page.goto(`${href}fr/`);
  const heroImage = page.getByRole('img', { name: 'Façade du studio' });
  const secondImage = page.getByRole('img', { name: 'Entrée des services' });
  await expect(heroImage).toBeVisible();
  await expect(secondImage).toHaveAttribute('src', (await heroImage.getAttribute('src'))!);
  expect((await page.request.get((await heroImage.getAttribute('src'))!)).headers()['content-type']).toBe('image/webp');
});

test('une photo importée publie les variantes WebP réelles avec srcset et sélection mobile', async ({ page, browser }) => {
  const project = await createTestProject(page.request, 'Studio Responsive');
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await showInspector(page);
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 1400; canvas.height = 800;
    const ctx = canvas.getContext('2d')!;
    const fill = ctx.createLinearGradient(0, 0, 1400, 800);
    fill.addColorStop(0, '#1548ad'); fill.addColorStop(1, '#b8742c');
    ctx.fillStyle = fill; ctx.fillRect(0, 0, 1400, 800);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByLabel('Importer une image').setInputFiles({ name: 'Paysage.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
  await page.getByRole('textbox', { name: 'Texte alternatif' }).fill('Paysage test');
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await confirmPublish(page);
  const href = (await page.getByRole('link', { name: 'Voir le site', exact: true }).getAttribute('href'))!;
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true });
  try {
    const viewer = await mobile.newPage();
    await viewer.goto(new URL(`${href}fr/`, page.url()).href);
    const image = viewer.getByRole('img', { name: 'Paysage test' });
    await expect(image).toHaveAttribute('width', '1400');
    await expect(image).toHaveAttribute('height', '800');
    const sources = (await image.getAttribute('srcset'))!.split(', ').map(entry => entry.split(' '));
    expect(sources.map(entry => entry[1])).toEqual(['480w', '960w', '1400w']);
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).currentSrc)).toMatch(/\/480$/);
    for (const [src] of sources) {
      const result = await page.request.get(src);
      expect(result.status()).toBe(200);
      expect(result.headers()['content-type']).toBe('image/webp');
      expect((await result.body()).subarray(8, 12).toString()).toBe('WEBP');
    }
  } finally { await mobile.close(); }
  await page.getByRole('link', { name: 'Tous les sites' }).click();
  const thumb = page.frameLocator('.project-card iframe').locator('img');
  await expect(thumb).toHaveAttribute('src', /\/media\/[\da-f-]+\/480$/);
  await expect(thumb).toHaveJSProperty('naturalWidth', 480);
});
