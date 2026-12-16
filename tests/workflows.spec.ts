import { expect, test, type Page } from '@playwright/test';
import { confirmPublish, createTestProject, jsonWrite, origin, pixel, showInspector, showStructure } from './helpers';
async function open(page: Page) {
  const project = await createTestProject(page.request);
  await page.goto(project.editor);
  await expect(page.getByRole('heading', { name: 'Aperçu du site' })).toBeVisible();
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  return project;
}
const save = (page: Page) => page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
const title = (page: Page) => page.getByRole('textbox', { name: 'Titre', exact: true });
const publication = (page: Page) => page.getByRole('link', { name: 'Voir le site' });

test('modifier le titre, importer une image, enregistrer, puis publier des versions distinctes', async ({ page, browser }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  await open(page);
  await page.getByRole('button', { name: 'Sélectionner « Projet de test »' }).click();
  await title(page).fill('Un jardin en ville');
  await page.getByLabel('Importer une image').setInputFiles({ name: 'botanique.png', mimeType: 'image/png', buffer: pixel });
  await expect(page.getByText('Image importée')).toBeVisible();
  await page.getByRole('textbox', { name: 'Texte alternatif' }).fill('Feuille de présentation');
  await expect(page.getByRole('heading', { name: 'Un jardin en ville' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publier le site' })).toBeDisabled();
  await save(page);
  await expect(page.getByText('Modifications à enregistrer')).toHaveCount(0);
  await page.reload();
  await showInspector(page);
  await expect(title(page)).toHaveValue('Un jardin en ville');
  await confirmPublish(page);
  await expect(publication(page)).toBeVisible();
  const path = (await publication(page).getAttribute('href'))!;
  const visitor = await browser.newContext({ baseURL: origin, javaScriptEnabled: false });
  try {
    const live = await visitor.newPage();
    const response = await live.goto(path);
    expect(response?.status()).toBe(200);
    expect(live.url()).toContain('/fr/');
    expect(await response?.text()).toContain('<h1>Un jardin en ville</h1>');
    await expect(live.getByRole('heading', { name: 'Un jardin en ville' })).toBeVisible();
    const image = live.getByRole('img', { name: 'Feuille de présentation' });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1);
    const cookie = (await page.context().cookies()).find(item => item.name === 'hws_local');
    expect(cookie?.value).toBeTruthy();
    expect(path).not.toContain(cookie!.value);
    const firstImage = (await image.getAttribute('src'))!;
    await title(page).fill('Un jardin demain');
    await save(page);
    await live.reload();
    await expect(live.getByRole('heading', { name: 'Un jardin en ville' })).toBeVisible();
    await confirmPublish(page, true);
    await expect(page.getByText('Version 2 en ligne (local)')).toBeVisible();
    await live.reload();
    await expect(live.getByRole('heading', { name: 'Un jardin demain' })).toBeVisible();
    expect((await live.request.get(firstImage)).ok()).toBeTruthy();
  } finally { await visitor.close(); }
  expect(errors).toEqual([]);
});

test('partir d’un modèle, ajouter une page FR/EN, éditer et réordonner des sections', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('textbox', { name: 'Nom du site' })).toHaveValue('Projet de test');
  await showStructure(page);
  await page.getByRole('button', { name: 'Ajouter une page' }).click();
  await page.getByLabel('Nom en français').fill('Contact');
  await page.getByLabel('Nom en anglais').fill('Contact');
  await page.getByRole('button', { name: 'Créer la page' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('uniques');
  await page.getByLabel('Nom en français').fill('À propos');
  await page.getByLabel('Nom en anglais').fill('About us');
  await page.getByRole('button', { name: 'Créer la page' }).click();
  await expect(page.getByRole('heading', { name: 'À propos' })).toBeVisible();
  await page.getByRole('button', { name: 'Ajouter une section' }).click();
  await page.getByRole('button', { name: 'Ajouter du texte' }).click();
  await title(page).fill('Un peu d’histoire');
  await page.getByRole('button', { name: 'Ajouter une section' }).click();
  await page.getByRole('button', { name: 'Ajouter une image et du texte' }).click();
  await title(page).fill('Les images');
  await page.getByRole('button', { name: 'Monter' }).click();
  await expect(page.locator('.site-copy h2')).toHaveText(['Les images', 'Un peu d’histoire']);
  await page.getByRole('group', { name: 'Langue de l’aperçu' }).getByRole('button', { name: 'EN' }).click();
  await expect(page.getByRole('heading', { name: 'About us' })).toBeVisible();
  await save(page);
  await confirmPublish(page);
  await expect(publication(page)).toBeVisible();
  const path = (await publication(page).getAttribute('href'))!;
  await page.goto(`${path}fr/a-propos/`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await page.getByRole('navigation').getByRole('link', { name: 'EN' }).click();
  await expect(page).toHaveURL(`${path}en/about-us/`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', `${origin}${path}en/about-us/`);
  await expect(page.locator('link[hreflang=fr]')).toHaveAttribute('href', `${origin}${path}fr/a-propos/`);
  const sitemap = await page.request.get(`${path}sitemap.xml`);
  expect(await sitemap.text()).toContain(`${path}en/about-us/`);
  expect(await (await page.request.get(`${path}robots.txt`)).text()).toContain('Disallow: /');
  expect((await page.request.get(`${path}en/missing/`)).status()).toBe(404);
  await expect(page.getByRole('link', { name: 'HWS' })).toHaveAttribute('rel', 'noopener noreferrer');
});

test('deux onglets : une révision obsolète ne remplace pas un brouillon plus récent', async ({ page, context }) => {
  const project = await open(page);
  const other = await context.newPage();
  await other.goto(project.editor);
  await showInspector(other);
  await showInspector(page);
  await expect(title(other)).toHaveValue('Projet de test');
  await title(page).fill('Modification conservée');
  await save(page);
  await expect(page.getByText('Modifications à enregistrer')).toHaveCount(0);
  await title(other).fill('Version concurrente');
  await save(other);
  await expect(other.getByRole('alert')).toContainText('autre session');
  await expect(title(other)).toHaveValue('Version concurrente');
  await other.getByRole('button', { name: 'Recharger et abandonner mes modifications locales' }).click();
  await expect(title(other)).toHaveValue('Modification conservée');
});

test('les sessions et médias de deux espaces sont isolés ; les formats invalides sont refusés', async ({ request, playwright }) => {
  expect((await request.get('/api/draft')).status()).toBe(401);
  const a = await createTestProject(request, 'Premier site');
  const first = await (await request.get(`${a.api}/workspace`)).json();
  const upload = await request.post(`${a.api}/media`, { headers: { origin, 'Content-Type': 'image/png' }, data: pixel });
  expect(upload.status()).toBe(201);
  const { image } = await upload.json();
  expect((await request.get(`${a.api}/media/${image}`)).status()).toBe(200);
  const second = await playwright.request.newContext({ baseURL: origin });
  try {
    const b = await createTestProject(second, 'Deuxième site');
    const own = await (await second.get(`${b.api}/workspace`)).json();
    expect(own.sitePath).not.toBe(first.sitePath);
    expect((await second.get(`${a.api}/workspace`)).status()).toBe(404);
    expect((await second.get(`${b.api}/media/${image}`)).status()).toBe(404);
    expect((await second.put(`${b.api}/draft`, { data: { revision: 0, document: own.document } })).status()).toBe(403);
    expect((await second.post(`${b.api}/media`, { headers: { origin, 'Content-Type': 'image/png' }, data: Buffer.from('pas une image') })).status()).toBe(415);
    own.document.pages[0].sections[0].image = image;
    const save = await second.put(`${b.api}/draft`, { headers: jsonWrite, data: { revision: 0, document: own.document } });
    expect(save.ok()).toBeTruthy();
    expect((await second.post(`${b.api}/publish`, { headers: jsonWrite, data: { revision: 1 } })).status()).toBe(202);
    await expect.poll(async () => (await (await second.get(`${b.api}/publication`)).json())?.state).toBe('failed');
    expect((await second.get(own.sitePath)).status()).toBe(404);
  } finally { await second.dispose(); }
});

test('publication asynchrone : déduplication, échec isolé et reprise sur la nouvelle révision', async ({ request }) => {
  const project = await createTestProject(request);
  const workspace = await (await request.get(`${project.api}/workspace`)).json();
  const publish = (revision: number) => request.post(`${project.api}/publish`, { headers: jsonWrite, data: { revision } });
  const currentJob = async () => (await (await request.get(`${project.api}/publication`)).json());
  const first = await publish(0);
  expect(first.status()).toBe(202);
  const queued = await first.json();
  const duplicate = await (await publish(0)).json();
  expect(duplicate.id).toBe(queued.id);
  await expect.poll(async () => (await currentJob()).state).toBe('published');
  const live = await currentJob();
  expect(live.publication.revision).toBe(0);
  workspace.document.pages[0].sections[0].image = '88d16480-f6da-4bd1-9d15-fcb5931f6dda';
  workspace.document.pages[0].sections[0].fr.heading = 'Nouveau titre en attente';
  expect((await request.put(`${project.api}/draft`, { headers: jsonWrite, data: { revision: 0, document: workspace.document } })).status()).toBe(200);
  expect((await publish(1)).status()).toBe(202);
  await expect.poll(async () => (await currentJob()).state).toBe('failed');
  expect((await currentJob()).error).toContain('image');
  expect(await (await request.get(workspace.sitePath)).text()).toContain('<h1>Projet de test</h1>');
  workspace.document.pages[0].sections[0].image = null;
  expect((await request.put(`${project.api}/draft`, { headers: jsonWrite, data: { revision: 1, document: workspace.document } })).status()).toBe(200);
  expect((await publish(2)).status()).toBe(202);
  await expect.poll(async () => (await currentJob()).state).toBe('published');
  expect(await (await request.get(workspace.sitePath)).text()).toContain('<h1>Nouveau titre en attente</h1>');
});

test('un rechargement pendant la publication reprend le statut ; un incident de lecture n’annule pas la tâche', async ({ page }) => {
  const project = await open(page);
  await page.route(`**${project.api}/publication`, route => route.abort(), { times: 1 });
  const request = page.waitForResponse(response => new URL(response.url()).pathname === `${project.api}/publish` && response.status() === 202);
  await confirmPublish(page);
  await request;
  await page.reload();
  await expect(publication(page)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Version 0 en ligne (local)')).toBeVisible();
});

test('consentement : refus durable, choix sélectif, retrait et langue du site publié', async ({ page }) => {
  await open(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Refuser l’optionnel' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Préférences cookies' }).click();
  await page.getByLabel('Mesure d’audience').check();
  await page.getByRole('button', { name: 'Enregistrer mes choix' }).click();
  await page.getByRole('button', { name: 'Préférences cookies' }).click();
  await expect(page.getByLabel('Mesure d’audience')).toBeChecked();
  await expect(page.getByLabel('Publicité')).not.toBeChecked();
  await page.getByLabel('Mesure d’audience').uncheck();
  await page.getByRole('button', { name: 'Enregistrer mes choix' }).click();
  await page.getByRole('button', { name: 'Préférences cookies' }).click();
  await expect(page.getByLabel('Mesure d’audience')).not.toBeChecked();
  await page.getByRole('button', { name: 'Enregistrer mes choix' }).click();
  await confirmPublish(page);
  await expect(publication(page)).toBeVisible();
  const path = (await publication(page).getAttribute('href'))!;
  await page.goto(`${path}en/`);
  await page.getByRole('button', { name: 'Reject optional' }).click();
  await page.getByRole('navigation').getByRole('link', { name: 'FR' }).click();
  await expect(page.getByRole('button', { name: 'Refuser l’optionnel' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Préférences cookies' }).click();
  await expect(page.getByLabel('Mesure d’audience')).not.toBeChecked();
});
