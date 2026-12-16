import { expect, test, type Page } from '@playwright/test';
import { chooseOption, createTestProject } from './helpers';
import { parseProjectAgentEdits, projectAgentContext } from '../src/edge/files';
import { startSite } from '../src/site/document';

const base = 'http://127.0.0.1:8789';
const headers = { origin: base, 'content-type': 'application/json' };
const composer = (page: Page) => page.getByRole('form', { name: 'Composer une demande IA' });
const captureLink = (page: Page) => composer(page).getByRole('button', { name: 'Consulter Capture de l’aperçu.jpg' });

test('le contexte projet inventorie aussi les fichiers non chargés sans les rendre modifiables', () => {
  const document = startSite({ name: 'Projet fictif', brief: 'Ne pas transmettre ce brief', layout: 'business' });
  const draft = { document, revision: 0, files: { 'notes/dossier.md': 'x'.repeat(49_000), 'notes/lisez-moi.md': 'Aide.' } };
  const context = projectAgentContext(draft);
  expect(context.inventory.pages.map(page => page.fr.name)).toEqual(['Accueil', 'Contact']);
  expect(context.inventory.files.map(file => file.path)).toContain('notes/dossier.md');
  expect(JSON.stringify(context)).not.toContain(document.brief);
  const included = context.files.map(file => file.path);
  expect(included).toContain('notes/lisez-moi.md');
  expect(included).not.toContain('notes/dossier.md');
  expect(() => parseProjectAgentEdits(draft, included, { edits: [{ kind: 'write', path: 'notes/dossier.md', text: 'Remplacement' }] })).toThrow(/périmètre/);
  expect(parseProjectAgentEdits(draft, included, { edits: [{ kind: 'write', path: 'docs/site/structure.md', text: 'Arborescence' }] })).toHaveLength(1);
});

test('un type de section inventé est localisé, sans proposition ni modification du brouillon', async ({ page }) => {
  const project = await open(page);
  const field = composer(page).getByRole('textbox', { name: 'Votre demande' });
  const prompt = '[section-hors-schema] Ajoute une galerie de recette.';
  const original = await (await page.request.get(`${project.api}/workspace`)).json();
  await field.fill(prompt);
  await composer(page).getByRole('button', { name: 'Envoyer', exact: true }).click();
  const diagnostic = composer(page).getByRole('alert');
  await expect(diagnostic).toContainText('site.json · page 1 · section 3 : type de section non pris en charge.');
  await expect(diagnostic).toContainText('hero, story, image, cards, faq, callout');
  await expect(diagnostic).toContainText('Le brouillon est intact.');
  await expect(field).toHaveValue(prompt);
  const after = await (await page.request.get(`${project.api}/workspace`)).json();
  expect(after.revision).toBe(original.revision);
  expect(after.document).toEqual(original.document);
  const changes = await (await page.request.get(`${project.api}/files/proposals`)).json();
  expect(changes.proposals).toEqual([]);
  expect((await (await page.request.get('/api/commerce')).json()).credits).toBe(250);
  await field.fill('Ajoute une nouvelle page de présentation au projet.');
  await composer(page).getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Examiner les changements' })).toBeVisible();
  await expect(diagnostic).toHaveCount(0);
});
async function open(page: Page, chrome = false) {
  const project = await createTestProject(page.request);
  if (chrome) {
    const old = await (await page.request.get(`${project.api}/workspace`)).json();
    old.document.chrome = { footer: { fr: '', en: '', surface: 'accent' } };
    expect((await page.request.put(`${project.api}/draft`, { headers, data: { document: old.document, revision: old.revision } })).status()).toBe(200);
  }
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  return project;
}

test('le terminal construit des pages et leur arborescence indépendamment de la page visible', async ({ page }, info) => {
  const project = await open(page);
  await expect(composer(page).getByText('Tout le projet', { exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Navigation du site' }).getByRole('button', { name: 'Contact', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Contact', exact: true })).toBeVisible();
  await expect(composer(page).getByText('Tout le projet', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('terminal-projet.png') });
  await composer(page).getByRole('textbox', { name: 'Votre demande' }).fill('Ajoute une page FR/EN et un fichier d’arborescence au projet.');
  const posted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/messages'));
  await composer(page).getByRole('button', { name: 'Envoyer', exact: true }).click();
  const payload = (await posted).postDataJSON();
  expect(payload.mode).toBe('build');
  for (const key of ['page', 'section', 'field', 'lang', 'targets']) expect(payload).not.toHaveProperty(key);
  await expect(page.getByText(/Build · Tout le projet/)).toBeVisible();
  await page.getByRole('button', { name: 'Examiner les changements' }).click();
  const review = page.getByRole('dialog', { name: 'Revue des changements' });
  await expect(review.getByText('notes/build/structure.md', { exact: true })).toBeVisible();
  expect((await page.request.get(`${project.api}/files?path=notes%2Fbuild%2Fstructure.md`)).status()).toBe(404);
  const before = await (await page.request.get(`${project.api}/workspace`)).json();
  expect(before.document.pages).toHaveLength(2);
  await review.getByRole('button', { name: 'Appliquer au brouillon' }).click();
  await expect(page.getByText('Révision 1 enregistrée. Le site public est inchangé.')).toBeVisible();
  const after = await (await page.request.get(`${project.api}/workspace`)).json();
  expect(after.document.pages[2].en.slug).toBe('discover-the-project');
  expect((await (await page.request.get(`${project.api}/files?path=notes%2Fbuild%2Fstructure.md`)).json()).text).toContain('Structure du projet');
});

test('tracé dans le header, capture du footer et revue limitée à la zone capturée', async ({ page }, info) => {
  const project = await open(page, true);
  let sends = 0;
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/messages')) sends++; });
  const start = composer(page).getByRole('button', { name: 'Capturer l’aperçu pour l’agent' });
  await start.click();
  const top = await page.locator('.preview .site-header').boundingBox();
  expect(top).not.toBeNull();
  await page.mouse.move(top!.x + 14, top!.y + 9); await page.mouse.down();
  await page.mouse.move(top!.x + 150, top!.y + 34, { steps: 6 }); await page.mouse.up();
  await expect(captureLink(page)).toBeVisible();
  await expect(composer(page).getByText('En-tête', { exact: true })).toBeVisible();
  expect(sends).toBe(0);
  await start.click();
  await chooseOption(page, page.getByRole('combobox', { name: 'Élément à capturer' }), 'Pied de page');
  await page.getByRole('button', { name: 'Capturer', exact: true }).click();
  await expect(composer(page).getByText('Pied de page', { exact: true })).toBeVisible();
  await captureLink(page).click();
  const attachment = page.getByRole('dialog', { name: 'Capture de l’aperçu.jpg' });
  const preview = attachment.getByRole('img', { name: 'Capture de la zone choisie' });
  await expect(preview).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  expect(await preview.evaluate(async element => {
    const img = element as HTMLImageElement; await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d')!; ctx.drawImage(img, 0, 0);
    const pixel = ctx.getImageData(img.naturalWidth - 5, 5, 1, 1).data;
    return { width: img.naturalWidth, height: img.naturalHeight, accent: Math.abs(pixel[0] - 224) + Math.abs(pixel[1] - 229) + Math.abs(pixel[2] - 238) < 14 };
  })).toMatchObject({ accent: true });
  await page.screenshot({ path: info.outputPath('capture-pied-de-page.png'), fullPage: true });
  await attachment.getByRole('button', { name: 'Fermer' }).click();
  expect(sends).toBe(0);
  await composer(page).getByRole('textbox', { name: 'Votre demande' }).fill('Ajoute un court texte uniquement au pied de page.');
  const post = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/messages'));
  await composer(page).getByRole('button', { name: 'Envoyer', exact: true }).click();
  expect((await post).postDataJSON().attachments[0].scope).toMatchObject({ chrome: ['footer'], sections: [], lang: 'fr' });
  await page.getByRole('button', { name: 'Examiner les changements' }).click();
  const review = page.getByRole('dialog', { name: 'Revue des changements' });
  const before = await (await page.request.get(`${project.api}/workspace`)).json();
  expect(before.document.chrome.footer.fr).toBe('');
  await review.getByRole('button', { name: 'Appliquer au brouillon' }).click();
  await expect(page.getByText('Révision 2 enregistrée. Le site public est inchangé.')).toBeVisible();
  const after = await (await page.request.get(`${project.api}/workspace`)).json();
  expect(after.document.pages).toEqual(before.document.pages);
  expect(after.document.chrome.footer.fr).toBe('Pied de page de recette');
  expect(after.document.chrome.footer.en).toBe('');
  const source = await (await page.request.get(`${project.api}/source?page=${before.document.pages[0].id}&lang=fr`)).json();
  expect(source.html).toContain('Pied de page de recette');
  expect(source.html).toContain('Developed by');
  expect(source.html).toContain('Préférences cookies');
});

for (const viewport of [{ width: 320, height: 740 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 844, height: 390 }]) {
  test(`capture de toute la page et retour au chat sur écran tactile ${viewport.width}×${viewport.height}`, async ({ browser }, info) => {
    const context = await browser.newContext({ viewport, hasTouch: true, baseURL: base, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      await open(page);
      if (viewport.width <= 780) await page.getByRole('group', { name: 'Vues de l’éditeur' }).getByRole('button', { name: 'Chat' }).tap();
      await composer(page).getByRole('button', { name: 'Capturer l’aperçu pour l’agent' }).tap();
      const control = page.getByRole('combobox', { name: 'Élément à capturer' });
      await chooseOption(page, control, 'Page entière', true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      if (viewport.width === 390) await page.screenshot({ path: info.outputPath('capture-mobile.png'), fullPage: true });
      await page.getByRole('button', { name: 'Capturer', exact: true }).tap();
      await expect(captureLink(page)).toBeVisible();
      await expect(composer(page).getByText('En-tête · Pied de page · 2 sections', { exact: true })).toBeVisible();
    } finally { await context.close(); }
  });
}
