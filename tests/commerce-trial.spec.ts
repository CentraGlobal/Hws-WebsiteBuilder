import { expect, test } from '@playwright/test';
import { createTestProject, showInspector } from './helpers';

const headers = { origin: 'http://127.0.0.1:8789', 'content-type': 'application/json' };

test('le parcours commercial sur téléphone : un site d’essai modifiable, pas de publication, pas de paiement fictif', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await page.getByRole('button', { name: 'Offre et crédits', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Essai gratuit' })).toBeVisible();
  await expect(page.getByText('250', { exact: true })).toBeVisible();
  await expect(page.getByText('La facturation en ligne n’est pas ouverte pour cet espace.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth)).toBe(true);
  await info.attach('offre-mobile', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  await page.getByRole('button', { name: 'Sites web', exact: true }).click();
  const created = await createTestProject(page.request, 'Atelier libre', 'blank');
  await page.goto(created.editor);
  await expect(page.getByRole('link', { name: 'Essai · aperçu privé', exact: true })).toBeVisible();
  const title = page.getByRole('heading', { name: 'Atelier libre' });
  await expect(title).toBeVisible();
  await page.getByRole('button', { name: 'Sélectionner « Atelier libre »' }).click();
  await page.getByRole('textbox', { name: 'Titre', exact: true }).fill('Atelier Révisé');
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByText('Modifications à enregistrer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Publier le site', exact: true }).click();
  await expect(page.getByRole('dialog').getByText(/abonnement d’hébergement actif/)).toBeVisible();
  const id = page.url().split('/').at(-1);
  expect((await page.request.post(`/api/projects/${id}/publish`, { headers, data: { revision: 1 } })).status()).toBe(402);
  expect((await page.request.post('/api/projects', { headers, data: { name: 'Deuxième site', layout: 'blank' } })).status()).toBe(402);
  const payment = await page.request.post('/api/commerce/checkout', { headers: { ...headers, 'X-HWS-Trusted-Workspace': 'client-controlled', 'X-HWS-Trusted-Role': 'owner' }, data: { charge: 'essential' } });
  expect(payment.status()).toBe(503);
});

test('le chat de recette débite une seule fois et affiche le solde partagé', async ({ page }) => {
  const project = await createTestProject(page.request);
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await showInspector(page);
  await page.getByRole('button', { name: 'Assistant IA', exact: true }).click();
  await page.getByLabel('Votre demande').fill('Écris « Bonjour »');
  await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Historique de conversation' }).getByText('Bonjour', { exact: true }).filter({ visible: true })).toBeVisible();
  const after = await (await page.request.get('/api/commerce')).json();
  expect(after.credits).toBe(249);
  expect(after.usage[0]).toMatchObject({ units: 1, state: 'spent' });
  const t = (await (await page.request.get(`${project.api}/assistant/threads`)).json()).threads[0].id;
  const turn = (await (await page.request.get(`${project.api}/assistant/threads/${t}`)).json()).turns[0];
  const { id, revision, page: pageId, section, lang, field, model, tone, prompt, range } = turn;
  const replay = await page.request.post(`${project.api}/assistant/threads/${t}/messages`, { headers, data: { requestId: id, revision, page: pageId, section, lang, field, model, tone, prompt, range } });
  expect(replay.status()).toBe(200);
  expect((await (await page.request.get('/api/commerce')).json()).credits).toBe(249);
});
