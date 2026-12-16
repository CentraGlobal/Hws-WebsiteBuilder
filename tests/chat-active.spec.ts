import { expect, test, type Page } from '@playwright/test';
import { createTestProject, showInspector } from './helpers';

const base = 'http://127.0.0.1:8789';
const headers = { origin: base, 'content-type': 'application/json' };
const title = (page: Page) => page.getByRole('textbox', { name: 'Titre', exact: true });
const prompt = (page: Page) => page.getByLabel('Votre demande');
const openChat = (page: Page) => page.getByRole('button', { name: 'Ouvrir le chat IA', exact: true }).click();
const history = (page: Page) => page.getByRole('region', { name: 'Historique de conversation' });
async function open(page: Page) {
  const target = await createTestProject(page.request);
  await page.goto(target.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  return target;
}

test('changer de modèle dans le même chat, comparer et appliquer au bloc exact', async ({ page }, info) => {
  await open(page);
  await page.getByRole('button', { name: 'Sélectionner « Nos services »' }).click();
  await page.getByRole('button', { name: 'Assistant IA', exact: true }).click();
  await prompt(page).fill('Propose un titre « Agir ensemble »');
  await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(history(page).getByText('Agir ensemble', { exact: true }).filter({ visible: true })).toBeVisible();
  const models = page.getByRole('combobox', { name: 'Modèle IA', exact: true });
  await models.press('Space');
  await expect(page.getByRole('option', { name: 'Direct · Test' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: 'Éditorial · Test' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(models).toHaveText('Éditorial · Test');
  await expect(models).toBeFocused();
  await prompt(page).fill('Continue la dernière proposition');
  await prompt(page).press('Control+Enter');
  await expect(history(page).getByText('Direct · Test · FR · Titre')).toBeVisible();
  await expect(history(page).getByText('Éditorial · Test · FR · Titre')).toBeVisible();
  await expect(history(page).getByText('Un autre regard · Agir ensemble', { exact: true }).filter({ visible: true })).toBeVisible();
  await history(page).getByText('Comparer avec l’original').last().click();
  await expect(history(page).getByText('Nos services', { exact: true }).last()).toBeVisible();
  await info.attach('chat actif (fournisseur de test)', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  await page.getByRole('button', { name: 'Sélectionner « Projet de test »' }).click();
  await expect(history(page).getByRole('button', { name: 'Appliquer à ce bloc' })).toHaveCount(0);
  await history(page).getByRole('button', { name: 'Sélectionner le bloc d’origine' }).last().click();
  await history(page).getByRole('button', { name: 'Appliquer à ce bloc' }).last().click();
  await expect(title(page)).toHaveValue('Un autre regard · Agir ensemble');
  await expect(page.getByRole('heading', { name: 'Projet de test' })).toBeVisible();
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await page.reload();
  await openChat(page);
  await expect(history(page).getByText('Éditorial · Test · FR · Titre')).toBeVisible();
});

test('réécrire uniquement le passage surligné, sans remplacer les mots à côté', async ({ page }) => {
  await open(page);
  await showInspector(page);
  const text = page.getByRole('textbox', { name: 'Texte', exact: true });
  await text.fill('Des conseils à chaque étape.');
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByText('Modifications à enregistrer')).toHaveCount(0);
  await text.focus();
  await text.press('Home');
  for (let i = 0; i < 3; i++) await text.press('Shift+ArrowRight');
  await page.getByRole('button', { name: 'Réécrire le passage sélectionné' }).click();
  await expect(page.getByText('Passage sélectionné · Texte')).toBeVisible();
  await prompt(page).fill('Remplace le passage par « Nos »');
  await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await page.getByRole('button', { name: 'Remplacer ce passage' }).click();
  await expect(text).toHaveValue('Nos conseils à chaque étape.');
  await expect(title(page)).toHaveValue('Projet de test');
});

test('perte de réponse réseau : la relance explicite déduplique le message déjà reçu', async ({ page }) => {
  const project = await open(page);
  await showInspector(page);
  await page.getByRole('button', { name: 'Assistant IA', exact: true }).click();
  await page.route('**/messages', async route => { const response = await route.fetch(); expect(response.status()).toBe(201); await route.abort(); }, { times: 1 });
  await prompt(page).fill('Remplace par « Un titre durable »');
  await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Réessayer l’envoi' })).toBeVisible();
  await expect(prompt(page)).toHaveValue('Remplace par « Un titre durable »');
  const response = page.waitForResponse(result => result.url().endsWith('/messages') && result.status() === 200);
  await page.getByRole('button', { name: 'Réessayer l’envoi' }).click();
  await response;
  await expect(history(page).getByText('Un titre durable', { exact: true }).filter({ visible: true })).toHaveCount(1);
  const lists = await (await page.request.get(`${project.api}/assistant/threads`)).json();
  const stored = await (await page.request.get(`${project.api}/assistant/threads/${lists.threads[0].id}`)).json();
  expect(stored.turns).toHaveLength(1);
});

test('deux conversations conservent des historiques indépendants et un identifiant ne peut changer de message', async ({ request }) => {
  const target = await createTestProject(request);
  const states = await (await request.get(`${target.api}/workspace`)).json();
  const route = `${target.api}/assistant/threads`;
  const a = (await (await request.get(route)).json()).threads[0];
  const b = await (await request.post(route, { headers, data: { title: 'Réécriture accueil' } })).json();
  const home = states.document.pages[0];
  const payload = { requestId: crypto.randomUUID(), revision: 0, page: home.id, section: home.sections[0].id, lang: 'fr', field: 'heading', model: 'demo-direct', tone: 'Naturel', prompt: 'Écris « Identité du projet »' };
  expect((await request.post(`${route}/${a.id}/messages`, { headers, data: payload })).status()).toBe(201);
  expect((await request.post(`${route}/${a.id}/messages`, { headers, data: { ...payload, prompt: 'Autre message' } })).status()).toBe(409);
  expect((await (await request.get(`${route}/${b.id}`)).json()).turns).toEqual([]);
});
