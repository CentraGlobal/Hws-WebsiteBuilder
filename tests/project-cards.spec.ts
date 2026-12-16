import { expect, test } from '@playwright/test';
import { confirmPublish, createTestProject, jsonWrite, origin, pixel } from './helpers';

test('la vignette rend l’accueil enregistré, sans brief ni publication du brouillon', async ({ page, browser }) => {
  const project = await createTestProject(page.request, 'Maison des Dunes');
  const workspace = await (await page.request.get(`${project.api}/workspace`)).json();
  const { document } = workspace;
  document.brief = 'Détail de brief à garder privé';
  const upload = await page.request.post(`${project.api}/media`, { headers: { origin, 'content-type': 'image/png' }, data: pixel });
  expect(upload.status()).toBe(201);
  const { image } = await upload.json();
  const hero = document.pages[0].sections[0];
  hero.image = image;
  hero.fr.alt = 'Photographie de la maison';
  hero.action = { fr: 'En savoir plus', en: 'Learn more', target: { type: 'external', url: 'https://example.net/cta-de-recette' } };
  document.pages[1].sections[0].fr.body = 'Texte absent du cadrage de l’accueil';
  expect((await page.request.put(`${project.api}/draft`, { headers: jsonWrite, data: { revision: workspace.revision, document } })).status()).toBe(200);
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await confirmPublish(page);
  const publicLink = page.getByRole('link', { name: 'Voir le site', exact: true });
  await expect(publicLink).toBeVisible();
  const live = (await publicLink.getAttribute('href'))!;

  hero.fr.heading = 'Maison des Dunes — nouvelle saison';
  expect((await page.request.put(`${project.api}/draft`, { headers: jsonWrite, data: { revision: workspace.revision + 1, document } })).status()).toBe(200);
  await page.goto('/');
  const card = page.locator('.project-card').filter({ has: page.getByRole('heading', { name: 'Maison des Dunes', exact: true }) });
  await expect(card.getByText('Publié · modifications')).toBeVisible();
  const frame = card.frameLocator('iframe');
  await expect(frame.locator('h1')).toHaveText(hero.fr.heading);
  await expect(frame.locator('img')).toHaveJSProperty('naturalWidth', 1);
  await expect(frame.locator('a, button, script')).toHaveCount(0);
  await expect(card.locator('iframe')).toHaveAttribute('sandbox', 'allow-same-origin');
  const privateView = await Promise.all([page.waitForEvent('popup'), card.getByRole('link', { name: 'Aperçu privé : Maison des Dunes' }).click()]).then(([preview]) => preview);
  await expect(privateView.getByRole('heading', { name: hero.fr.heading })).toBeVisible();
  await privateView.close();
  await expect(card.getByRole('link', { name: 'Voir le site en ligne : Maison des Dunes' })).toHaveAttribute('href', live);
  expect(await (await page.request.get(`${live}fr/`)).text()).not.toContain(hero.fr.heading);

  const thumb = await page.request.get(`${project.api}/thumbnail`);
  expect(thumb.headers()['cache-control']).toBe('no-store');
  const { html } = await thumb.json();
  for (const internal of [document.brief, document.pages[1].sections[0].fr.body, hero.action.target.url]) expect(html).not.toContain(internal);
  const stranger = await browser.newContext({ baseURL: origin });
  try {
    expect((await stranger.request.get(`${project.api}/thumbnail`)).status()).toBe(401);
    await stranger.request.get('/api/projects');
    expect((await stranger.request.get(`${project.api}/thumbnail`)).status()).toBe(404);
    expect((await stranger.request.get(`${project.api}/media/${image}`)).status()).toBe(404);
  } finally { await stranger.close(); }
  await card.getByRole('button', { name: 'Archiver Maison des Dunes' }).click();
  await page.getByRole('button', { name: 'Archiver le projet', exact: true }).click();
  await expect(page.getByText('Projet archivé.')).toBeVisible();
  expect((await page.request.get(`${project.api}/thumbnail`)).status()).toBe(423);
  expect((await page.request.get(`${live}fr/`)).status()).toBe(200);
});

test('les vignettes sont chargées au défilement ; un échec laisse l’éditeur accessible', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const far = await createTestProject(page.request, 'Dernier site à l’écran', 'blank');
  for (let i = 0; i < 5; i++) await createTestProject(page.request, `Projet récent ${i + 1}`, 'blank');
  let farRequests = 0;
  await page.route(`**${far.api}/thumbnail`, route => { farRequests++; return route.fulfill({ status: 503, json: { error: 'Indisponible pour le test.' } }); });
  await page.goto('/');
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await expect(page.locator('.project-card iframe').first()).toBeVisible();
  expect(farRequests).toBe(0);
  const card = page.locator('.project-card').filter({ hasText: 'Dernier site à l’écran' });
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByText('Aperçu indisponible')).toBeVisible();
  expect(farRequests).toBe(1);
  await card.getByRole('link', { name: 'Modifier le site : Dernier site à l’écran' }).click();
  await expect(page).toHaveURL(`${origin}${far.editor}`);
});
