import { expect, test } from '@playwright/test';
import { createTestProject, jsonWrite, openChatPanel } from './helpers';

for (const [width, height] of [[320, 740], [390, 844], [430, 932], [844, 390], [1440, 900]]) {
  test(`chat sans API : composer, recharger et ne rien envoyer à ${width}×${height}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    const project = await createTestProject(page.request, 'Cabinet Horizon');
    let posts = 0;
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/messages')) posts++; });
    await page.goto(project.editor);
    await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
    await openChatPanel(page);
    await expect(page.getByText('API IA non activées')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Modèle IA' })).toBeDisabled();
    await expect(page.getByRole('combobox', { name: /^(Champ|Ton)$/ })).toHaveCount(0);
    const prompt = page.getByLabel('Votre demande');
    await prompt.fill('Rendre le titre plus clair pour mes visiteurs.');
    await expect(page.getByRole('button', { name: 'Envoyer', exact: true })).toBeDisabled();
    await prompt.press('Control+Enter');
    await expect(page.getByRole('region', { name: 'Historique de conversation' }).getByText('Aucun message')).toBeVisible();
    expect(posts).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width === 390 || width === 1440) {
      const screenshot = info.outputPath(`chat-inactif-${width}.png`);
      await page.screenshot({ path: screenshot, fullPage: true });
      await info.attach('chat inactif', { path: screenshot, contentType: 'image/png' });
    }
    await page.reload();
    await openChatPanel(page);
    await expect(prompt).toHaveValue('Rendre le titre plus clair pour mes visiteurs.');
  });
}

test('gérer les conversations et les brouillons de messages sans activer de modèle', async ({ page }) => {
  const project = await createTestProject(page.request);
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await page.getByRole('button', { name: 'Ouvrir le chat IA', exact: true }).click();
  const prompt = page.getByLabel('Votre demande');
  await prompt.fill('Demande principale');
  await page.getByRole('button', { name: 'Nouvelle conversation', exact: true }).click();
  await page.getByLabel('Nom de la conversation').fill('Texte des pages');
  await page.getByRole('button', { name: 'Créer la conversation', exact: true }).click();
  await expect(prompt).toHaveValue('');
  await prompt.fill('Demande secondaire');
  await page.getByRole('button', { name: /Texte des pages.*Gérer les conversations/ }).click();
  await page.getByRole('button', { name: 'Renommer', exact: true }).click();
  await page.getByLabel('Nom de la conversation').fill('Navigation');
  await page.getByRole('button', { name: 'Enregistrer le nom' }).click();
  await expect(page.getByRole('button', { name: /Navigation.*Gérer les conversations/ })).toBeVisible();
  await page.getByRole('button', { name: /Navigation.*Gérer les conversations/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Conversation principale/ }).click();
  await expect(prompt).toHaveValue('Demande principale');
  await page.getByRole('button', { name: /Conversation principale.*Gérer les conversations/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Navigation/ }).click();
  await expect(prompt).toHaveValue('Demande secondaire');
  await page.getByRole('button', { name: /Navigation.*Gérer les conversations/ }).click();
  await page.getByRole('button', { name: 'Supprimer', exact: true }).click();
  await page.getByRole('button', { name: 'Confirmer la suppression', exact: true }).click();
  await expect(prompt).toHaveValue('Demande principale');
  await page.reload();
  await page.getByRole('button', { name: 'Ouvrir le chat IA', exact: true }).click();
  await page.getByRole('button', { name: /Conversation principale.*Gérer les conversations/ }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: /Navigation/ })).toHaveCount(0);
});

test('l’API refuse elle-même tout envoi inactif et isole les conversations par projet', async ({ request }) => {
  const a = await createTestProject(request, 'Projet Alpha');
  const b = await createTestProject(request, 'Projet Beta');
  const state = await (await request.get(`${a.api}/workspace`)).json();
  const cap = await (await request.get(`${a.api}/assistant/models`)).json();
  expect(cap.state).toBe('inactive');
  expect(cap.models.every((item: { available: boolean }) => !item.available)).toBe(true);
  const thread = (await (await request.get(`${a.api}/assistant/threads`)).json()).threads[0];
  const home = state.document.pages[0];
  const result = await request.post(`${a.api}/assistant/threads/${thread.id}/messages`, {
    headers: jsonWrite, data: { requestId: crypto.randomUUID(), revision: 0, page: home.id, section: home.sections[0].id, lang: 'fr', field: 'heading', model: 'demo-direct', tone: 'Naturel', prompt: 'Réécris ce titre.' },
  });
  expect(result.status()).toBe(503);
  expect((await (await request.get(`${a.api}/assistant/threads/${thread.id}`)).json()).turns).toEqual([]);
  expect((await request.get(`${b.api}/assistant/threads/${thread.id}`)).status()).toBe(404);
});
