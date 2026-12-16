import { expect, test, type Page } from '@playwright/test';
import { chooseOption, createTestProject, openChatPanel, pixel } from './helpers';

const base = 'http://127.0.0.1:8789';
const headers = { origin: base, 'content-type': 'application/json' };
const composer = (page: Page) => page.getByRole('form', { name: 'Composer une demande IA' });
const mode = (page: Page) => composer(page).getByRole('combobox', { name: 'Action du Studio' });
const model = (page: Page) => composer(page).getByRole('combobox', { name: 'Modèle IA', exact: true });
const variant = (page: Page) => composer(page).getByRole('combobox', { name: 'Variante du modèle' });
const send = (page: Page) => composer(page).getByRole('button', { name: 'Envoyer', exact: true });
async function open(page: Page) {
  const project = await createTestProject(page.request);
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await openChatPanel(page);
  return project;
}

test('les actions suivent le modèle sélectionné, sans variante inventée ni changement de modèle', async ({ page }) => {
  await open(page);
  await expect(mode(page)).toHaveText('Build');
  await chooseOption(page, model(page), 'Éditorial · Test');
  await expect(model(page)).toHaveText('Éditorial · Test');
  await expect(mode(page)).toHaveText('Plan');
  await expect(variant(page)).toHaveCount(0);
  await mode(page).click();
  await expect(page.getByRole('listbox', { name: 'Action du Studio' }).getByRole('option', { name: 'Build' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await composer(page).getByRole('textbox', { name: 'Votre demande' }).fill('Analyse le projet sans modification.');
  const post = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/messages'));
  await send(page).click();
  const payload = (await post).postDataJSON();
  expect(payload).toMatchObject({ mode: 'plan', model: 'demo-editorial' });
  expect(payload).not.toHaveProperty('variant');
  await expect(page.getByText(/Plan de recette/)).toBeVisible();
});

test('Plan analyse les pièces jointes, sans créer de proposition ni changer le brouillon', async ({ page }, info) => {
  const project = await open(page);
  const original = await (await page.request.get(`${project.api}/workspace`)).json();
  await chooseOption(page, mode(page), 'Plan');
  await chooseOption(page, variant(page), 'High');
  await composer(page).getByLabel('Fichiers à joindre').setInputFiles([
    { name: 'brief.md', mimeType: 'text/markdown', buffer: Buffer.from('Contenu privé de recette à ne pas stocker dans l’historique.\n') },
    { name: 'inspiration.png', mimeType: 'image/png', buffer: pixel },
    { name: 'document.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% Transport de recette\n%%EOF\n') },
  ]);
  await expect(composer(page).getByRole('button', { name: 'Consulter inspiration.png' })).toBeVisible();
  await composer(page).getByRole('button', { name: 'Consulter inspiration.png' }).click();
  await expect(page.getByRole('img', { name: 'Image de référence jointe' })).toHaveJSProperty('naturalWidth', 1);
  await page.getByRole('dialog').getByRole('button', { name: 'Fermer' }).click();
  await composer(page).getByRole('textbox', { name: 'Votre demande' }).fill('Prépare un plan pour la page d’accueil.');
  await chooseOption(page, model(page), 'Éditorial · Test');
  await expect(variant(page)).toHaveCount(0);
  await expect(composer(page).getByText(/Ce modèle ne lit pas les images/)).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await chooseOption(page, model(page), 'Direct · Test');
  await expect(variant(page)).toHaveText('Par défaut');
  await chooseOption(page, variant(page), 'High');
  await page.screenshot({ path: info.outputPath('agent-plan-pieces-jointes.png') });

  const posted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/messages'));
  await send(page).click();
  const payload = (await posted).postDataJSON();
  expect(payload).not.toHaveProperty('page');
  expect(payload).not.toHaveProperty('section');
  expect(payload).toMatchObject({ mode: 'plan', model: 'demo-direct', variant: 'high', attachments: [
    { kind: 'text', name: 'brief.md', text: expect.stringMatching(/Contenu privé/) },
    { kind: 'image', name: 'inspiration.png', data: expect.stringMatching(/^data:image\/jpeg;base64,/) },
    { kind: 'pdf', name: 'document.pdf', data: expect.stringMatching(/^data:application\/pdf;base64,/) },
  ] });
  await expect(page.getByText(/Plan de recette \(aucun appel externe\)/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Examiner les changements' })).toHaveCount(0);
  expect((await (await page.request.get(`${project.api}/files/proposals`)).json()).proposals).toEqual([]);
  expect(await (await page.request.get(`${project.api}/workspace`)).json()).toEqual(original);
  const thread = (await (await page.request.get(`${project.api}/assistant/threads`)).json()).threads[0];
  const history = await (await page.request.get(`${project.api}/assistant/threads/${thread.id}`)).text();
  expect(history).toContain('brief.md');
  expect(history).not.toMatch(/Contenu privé|data:image|fingerprint/);
});

test('coller et déposer des fichiers les prépare sans envoi ; un fichier non reconnu est refusé', async ({ page }) => {
  await open(page);
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/messages')) posts++; });
  const prompt = composer(page).getByRole('textbox', { name: 'Votre demande' });
  await prompt.fill('Prépare la demande sans envoi.');
  const drop = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['Un aperçu du contenu.'], 'contenu.md', { type: 'text/markdown' }));
    return transfer;
  });
  await composer(page).dispatchEvent('drop', { dataTransfer: drop });
  await expect(composer(page).getByRole('button', { name: 'Retirer contenu.md' })).toBeVisible();
  await expect(composer(page).getByRole('button', { name: 'Joindre des fichiers' })).toBeEnabled();
  await prompt.evaluate((element, data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data), char => char.charCodeAt(0))], 'collage.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
  }, pixel.toString('base64'));
  await expect(composer(page).getByRole('button', { name: 'Retirer collage.png' })).toBeVisible();
  await composer(page).getByLabel('Fichiers à joindre').setInputFiles({ name: 'archive.zip', mimeType: 'application/zip', buffer: Buffer.from('PK') });
  await expect(composer(page).getByRole('alert')).toContainText('Format non pris en charge');
  await expect(prompt).toHaveValue('Prépare la demande sans envoi.');
  expect(posts).toBe(0);
  expect(await page.evaluate(() => Object.values(localStorage).some(value => value.includes('data:image') || value.includes('Un aperçu du contenu.')))).toBe(false);
});

test('Build prépare un nouveau fichier puis attend la revue et l’application', async ({ page }) => {
  const project = await open(page);
  await chooseOption(page, mode(page), 'Build');
  await composer(page).getByRole('button', { name: 'Choisir le périmètre de l’agent' }).click();
  const scope = page.getByRole('dialog', { name: 'Périmètre de l’agent' });
  await scope.getByRole('textbox', { name: 'Nouveau chemin' }).fill('notes/plan.md');
  await scope.getByRole('button', { name: 'Ajouter au périmètre' }).click();
  await scope.getByRole('checkbox', { name: 'Créer uniquement, ne rien remplacer' }).check();
  await scope.getByRole('button', { name: 'Valider le périmètre' }).click();
  await expect(composer(page).getByText('Création seule · notes/plan.md')).toBeVisible();
  await composer(page).getByRole('textbox', { name: 'Votre demande' }).fill('Prépare le fichier de notes demandé.');
  await send(page).click();
  const review = page.getByRole('button', { name: 'Examiner les changements' });
  await expect(review).toBeVisible();
  expect((await page.request.get(`${project.api}/files?path=notes%2Fplan.md`)).status()).toBe(404);
  await page.reload();
  await review.click();
  const dialog = page.getByRole('dialog', { name: 'Revue des changements' });
  await expect(dialog.getByText('notes/plan.md', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Appliquer au brouillon' }).click();
  expect((await (await page.request.get(`${project.api}/files?path=notes%2Fplan.md`)).json()).text).toContain('Fichier de recette');
  await expect(page.getByText('Révision 1 enregistrée. Le site public est inchangé.')).toBeVisible();
});

test('les capacités, le périmètre et le rejeu de Build sont contrôlés côté serveur', async ({ request }) => {
  const project = await createTestProject(request);
  const workspace = await (await request.get(`${project.api}/workspace`)).json();
  const page = workspace.document.pages[0];
  const threads = `${project.api}/assistant/threads`;
  const thread = (await (await request.get(threads)).json()).threads[0];
  const endpoint = `${threads}/${thread.id}/messages`;
  const input = { requestId: crypto.randomUUID(), revision: 0, page: page.id, section: page.sections[0].id, model: 'demo-direct', lang: 'fr', tone: 'Naturel', field: 'heading', prompt: 'Prépare une proposition délimitée.', mode: 'build',
    attachments: [{ kind: 'text', name: 'note.txt', text: 'Un fichier de référence distinct.' }] };
  const post = (overrides: object = {}) => request.post(endpoint, { headers, data: { ...input, ...overrides } });
  expect((await post({ variant: 'max' })).status()).toBe(422);
  expect((await post({ model: 'demo-editorial' })).status()).toBe(422);
  expect((await post({ attachments: [{ kind: 'image', name: 'fausse.png', data: 'data:image/png;base64,VGVzdA==' }] })).status()).toBe(422);
  expect((await post({ prompt: '[hors-zone] Prépare des changements' })).status()).toBe(422);
  const outdated = { revision: 2, page: page.id, lang: 'fr', sections: [page.sections[0].id] };
  expect((await post({ attachments: [{ kind: 'capture', name: 'capture.png', data: `data:image/png;base64,${pixel.toString('base64')}`, scope: outdated }] })).status()).toBe(409);
  const initial = await post({ variant: 'low' });
  expect(initial.status()).toBe(201);
  const first = await initial.json();
  const repeat = await post({ variant: 'low' });
  expect(repeat.status()).toBe(200);
  expect(await repeat.json()).toEqual(first);
  expect((await post({ variant: 'low', attachments: [{ ...input.attachments[0], text: 'Texte changé' }] })).status()).toBe(409);
  expect((await (await request.get(`${project.api}/files/proposals`)).json()).proposals).toHaveLength(1);
  expect((await (await request.get(`${project.api}/workspace`)).json()).revision).toBe(0);
  expect((await (await request.get('/api/commerce')).json()).credits).toBe(249);
});

for (const [width, height] of [[320, 740], [390, 844], [430, 932], [844, 390]]) {
  test(`modes, variantes et pièces jointes au toucher à ${width}×${height}`, async ({ browser }, info) => {
    const context = await browser.newContext({ baseURL: base, viewport: { width, height }, hasTouch: true, reducedMotion: 'reduce', colorScheme: 'dark' });
    try {
      const page = await context.newPage();
      await open(page);
      await chooseOption(page, mode(page), 'Plan', true);
      await chooseOption(page, variant(page), 'Low', true);
      await expect(variant(page)).toHaveText('Low');
      await composer(page).getByLabel('Fichiers à joindre').setInputFiles({ name: 'brief.txt', mimeType: 'text/plain', buffer: Buffer.from('Périmètre éditorial.') });
      await expect(composer(page).getByRole('button', { name: 'Retirer brief.txt' })).toBeVisible();
      for (const label of ['Joindre des fichiers', 'Capturer l’aperçu pour l’agent', 'Retirer brief.txt']) {
        const bounds = await composer(page).getByRole('button', { name: label, exact: true }).boundingBox();
        expect(bounds!.width).toBeGreaterThanOrEqual(44); expect(bounds!.height).toBeGreaterThanOrEqual(44);
      }
      if (width === 390) await page.screenshot({ path: info.outputPath('agent-mobile-sombre.png'), fullPage: true });
      await composer(page).getByRole('button', { name: 'Retirer brief.txt' }).tap();
      await expect(composer(page).getByRole('button', { name: 'Retirer brief.txt' })).toHaveCount(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBe(0);
    } finally { await context.close(); }
  });
}
