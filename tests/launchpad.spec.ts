import { expect, test } from '@playwright/test';
import { confirmPublish, createTestProject, jsonWrite, showStructure } from './helpers';

test('entrée IA sans gabarits, brief privé et navigation EN d’un projet existant', async ({ page }, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await expect(page.getByRole('heading', { name: /Votre site,.*en vos mots/ })).toBeVisible();
  await info.attach('Studio · entrée', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  await page.keyboard.press('Control+k');
  const search = page.getByRole('textbox', { name: 'Rechercher une commande' });
  await expect(search).toBeFocused();
  await search.fill('Créer un site'); await search.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('combobox', { name: 'Modèle IA' })).toBeVisible();
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  const note = 'Note interne : prévoir des photos originales.';
  const legacy = await createTestProject(page.request, 'Maison Rivage', 'hospitality');
  const current = await (await page.request.get(`${legacy.api}/workspace`)).json();
  current.document.brief = note;
  expect((await page.request.put(`${legacy.api}/draft`, { headers: jsonWrite, data: { revision: 0, document: current.document } })).status()).toBe(200);
  await page.goto(legacy.editor);
  await expect(page.getByRole('heading', { name: 'Maison Rivage', exact: true })).toBeVisible();
  await expect(page.locator('.preview .site-view')).toHaveAttribute('data-theme', 'sand');
  await page.getByRole('button', { name: 'Ouvrir les commandes' }).click();
  await page.getByRole('textbox', { name: 'Rechercher une commande' }).fill('brief');
  await page.getByRole('button', { name: 'Lire le brief privé' }).click();
  await expect(page.getByRole('dialog').getByLabel('Brief du projet')).toHaveValue(note);
  await page.getByRole('dialog').getByRole('button', { name: 'Préparer dans l’agent', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Votre demande' })).toHaveValue(new RegExp(note));
  await expect(page.getByRole('combobox', { name: 'Action du Studio' })).toHaveText('Build');
  await expect(page.getByRole('button', { name: 'Envoyer', exact: true })).toBeDisabled();
  await confirmPublish(page);
  const path = (await page.getByRole('link', { name: 'Voir le site' }).getAttribute('href'))!;
  await page.goto(path);
  await expect(page.getByRole('heading', { name: 'Maison Rivage', exact: true })).toBeVisible();
  const html = await (await page.request.get(path)).text();
  expect(html).not.toContain(note);
  await page.getByRole('link', { name: 'EN', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/$/);
  await expect(page.getByRole('navigation').getByRole('link', { name: 'The place', exact: true })).toHaveAttribute('href', /\/en\/the-place\/$/);
});

test('la bibliothèque de sections produit une FAQ consultable, éditable, duplicable et réelle en HTML', async ({ page }) => {
  const project = await createTestProject(page.request, 'Studio Ardoise');
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await showStructure(page);
  await page.getByRole('button', { name: 'Ajouter une section' }).click();
  await page.getByRole('button', { name: 'Ajouter une FAQ' }).click();
  await page.getByRole('textbox', { name: 'Question 1', exact: true }).fill('Comment nous joindre ?');
  await page.getByRole('textbox', { name: 'Réponse 1', exact: true }).fill('Utilisez la page de contact pour retrouver les informations.');
  await page.getByRole('button', { name: 'Dupliquer la section' }).click();
  await expect(page.locator('.preview .site-questions')).toHaveCount(2);
  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Rechercher une commande' }).fill('Annuler la dernière');
  await page.getByRole('textbox', { name: 'Rechercher une commande' }).press('Enter');
  await expect(page.locator('.preview .site-questions')).toHaveCount(1);
  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Rechercher une commande' }).fill('Rétablir');
  await page.getByRole('textbox', { name: 'Rechercher une commande' }).press('Enter');
  await expect(page.locator('.preview .site-questions')).toHaveCount(2);
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await confirmPublish(page);
  const path = (await page.getByRole('link', { name: 'Voir le site' }).getAttribute('href'))!;
  await page.goto(path);
  const summary = page.locator('summary').getByText('Comment nous joindre ?', { exact: true }).first();
  await summary.focus(); await page.keyboard.press('Enter');
  await expect(page.getByText('Utilisez la page de contact pour retrouver les informations.', { exact: true }).first()).toBeVisible();
});

test('prépublication : une ressource absente déclenche un diagnostic et revient à la bonne section', async ({ page }) => {
  const project = await createTestProject(page.request);
  const workspace = await (await page.request.get(`${project.api}/workspace`)).json();
  workspace.document.pages[0].sections[0].image = crypto.randomUUID();
  expect((await page.request.put(`${project.api}/draft`, { headers: jsonWrite, data: { revision: 0, document: workspace.document } })).status()).toBe(200);
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await page.getByRole('button', { name: 'Publier le site', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('Une image utilisée est introuvable.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmer la publication' })).toBeDisabled();
  await page.getByRole('button', { name: 'Ouvrir la section', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Titre', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Retirer l’image' }).click();
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await confirmPublish(page);
  await expect(page.getByRole('link', { name: 'Voir le site', exact: true })).toBeVisible();
});

for (const [width, height] of [[320,740], [390,844], [430,932], [844,390]]) {
  test(`entrée et formulaire IA à ${width}×${height}`, async ({ browser }, info) => {
    const context = await browser.newContext({ viewport: { width, height }, baseURL: 'http://127.0.0.1:8788', hasTouch: true, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.getByRole('button', { name: 'Refuser l’optionnel' }).tap();
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(await overflow()).toBe(0);
      await page.getByRole('button', { name: 'Créer un site', exact: true }).tap();
      await expect(page.getByRole('combobox', { name: 'Modèle IA' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Démarrer la génération' })).toBeDisabled();
      expect(await overflow()).toBe(0);
      if (width === 390) await info.attach('Studio · création mobile', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    } finally { await context.close(); }
  });
}
