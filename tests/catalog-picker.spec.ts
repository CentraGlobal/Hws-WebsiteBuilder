import { expect, test } from '@playwright/test';
import { createTestProject, openChatPanel } from './helpers';

const models = Array.from({ length: 35 }, (_, i) => ({
  id: `cf-fixture-${String(i + 1).padStart(2, '0')}`, label: `Modèle ${String(i + 1).padStart(2, '0')}`, modelRef: `test/model-${i + 1}`, provider: 'test', task: 'Text Generation', description: '', available: true,
})).concat([{ id: 'image-only', label: 'Z Image spécialisée', modelRef: 'media/picture', provider: 'media', task: 'Text-to-Image', description: '', available: false }]);

for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 740 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 844, height: 390 }]) {
  test(`Catalogue complet, recherche et focus à ${viewport.width}×${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const project = await createTestProject(page.request);
    let sends = 0;
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/messages')) sends++; });
    await page.route('**/assistant/models', route => route.fulfill({ json: { state: 'ready', discovery: { status: 'fresh', count: models.length }, models } }));
    await page.goto(project.editor);
    await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
    await openChatPanel(page);
    const trigger = page.getByRole('button', { name: 'Modèle IA', exact: true });
    await trigger.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Catalogue des modèles IA' });
    const query = dialog.getByRole('searchbox', { name: 'Rechercher un modèle' });
    await expect(query).toBeFocused();
    await expect(dialog.getByText('1–24 sur 36')).toBeVisible();
    await dialog.getByRole('button', { name: 'Suivant' }).click();
    await expect(dialog.getByText('25–36 sur 36')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Z Image spécialisée' })).toBeDisabled();
    await query.fill('media/picture');
    await expect(dialog.getByText('1–1 sur 1')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Utilisables uniquement' })).toHaveCount(0);
    await query.fill('absent-du-catalogue');
    await expect(dialog.getByText('Aucun modèle trouvé.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Effacer les filtres' }).click();
    await query.fill('test/model-35');
    const option = dialog.getByRole('button', { name: 'Modèle 35' });
    await option.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveText('Modèle 35');
    await trigger.click();
    await expect(dialog).toBeVisible();
    const size = await dialog.boundingBox();
    expect(size && size.width <= viewport.width && size.height <= viewport.height).toBeTruthy();
    if (viewport.width === 390 || viewport.width === 1440) await page.screenshot({ path: info.outputPath('catalogue-modele.png'), fullPage: true });
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    expect(sends).toBe(0);
  });
}
