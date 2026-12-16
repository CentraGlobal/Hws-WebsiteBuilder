import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { chooseOption, confirmPublish, createTestProject, openChatPanel, openProjectOptions } from './helpers';

const appearance = (page: Page) => page.getByRole('combobox', { name: 'Apparence du Studio', exact: true });
const label = { light: 'Clair', dark: 'Sombre', system: 'Système' };
const chooseAppearance = (page: Page, theme: keyof typeof label, touch = false) => chooseOption(page, appearance(page), label[theme], touch);

type Sample = [foreground: string, background: string, threshold: number, property?: 'outlineColor' | 'borderTopColor'];
async function contrast(page: Page, samples: Sample[]) {
  return page.evaluate(pairs => {
    function luminance(value: string) {
      if (!/^rgb\(/.test(value)) throw new Error(`Couleur non opaque : ${value}`);
      const channels = value.match(/\d+(?:\.\d+)?/g)?.slice(0, 3).map(Number);
      if (!channels || channels.length !== 3) throw new Error(`Couleur absente : ${value}`);
      const linear = channels.map(value => { const s = value / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; });
      return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
    }
    function style(selector: string) {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Sélecteur absent : ${selector}`);
      return getComputedStyle(element);
    }
    return pairs.map(([front, back, threshold, property = 'color']) => {
      const computed = style(front);
      const a = property === 'outlineColor' ? computed.outlineColor : property === 'borderTopColor' ? computed.borderTopColor : computed.color;
      const b = style(back).backgroundColor;
      const l = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return { pair: `${front} / ${back}`, colors: [a, b], ratio: (l[0] + .05) / (l[1] + .05), threshold };
    });
  }, samples);
}

async function axe(page: Page) {
  const audit = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  expect(audit.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.failureSummary) }))).toEqual([]);
}

for (const theme of ['light', 'dark'] as const) {
  test(`contrastes du tableau de bord, du chat et de l’inspecteur en mode ${theme}`, async ({ page }, info) => {
    const project = await createTestProject(page.request, 'Maison Cirrus');
    await page.goto('/');
    await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
    await chooseAppearance(page, theme);
    await expect(page.getByRole('heading', { name: 'Maison Cirrus' })).toBeVisible();
    const dashboard = await contrast(page, [
      ['.list-head h2', '.dashboard-shell', 4.5], ['.project-card-meta p', '.project-card', 4.5],
      ['.dashboard-heading .primary', '.dashboard-heading .primary', 4.5], ['.status-chip', '.status-chip', 4.5],
      ['.project-edit', '.project-edit', 4.5], ['.search-field', '.dashboard-shell', 3, 'borderTopColor'],
    ]);
    await axe(page);
    await info.attach(`tableau-de-bord-${theme}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    await page.goto(project.editor);
    await expect(appearance(page)).toHaveText(label[theme]);
    await expect(page.getByLabel('Votre demande')).toBeVisible();
    const editor = await contrast(page, [
      ['.lab-status > span', '.lab-utility', 4.5], ['.lab-canvas-hint', '.lab-stage-content', 4.5],
      ['.lab-publish', '.lab-publish', 4.5], ['.chat-banner', '.chat-banner', 4.5],
      ['.chat-composer textarea', '.chat-composer textarea', 4.5], ['.chat-composer textarea', '.chat-composer', 3, 'borderTopColor'],
      ['.lab-views button[aria-pressed=true]', '.lab-views button[aria-pressed=true]', 4.5],
    ]);
    await appearance(page).focus();
    // A keyboard event activates the browser’s focus-visible modality.
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
    await expect(appearance(page)).toBeFocused();
    expect(await appearance(page).evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid');
    const focus = await contrast(page, [['.appearance-control', '.lab-header', 3, 'outlineColor']]);
    await axe(page);
    await page.getByRole('button', { name: 'Sélectionner « Maison Cirrus »' }).click();
    await expect(page.getByRole('textbox', { name: 'Titre', exact: true })).toBeVisible();
    await axe(page);
    const editorScreenshot = info.outputPath(`éditeur-${theme}.png`);
    await page.screenshot({ path: editorScreenshot, fullPage: true });
    await info.attach(`éditeur-${theme}`, { path: editorScreenshot, contentType: 'image/png' });
    await openProjectOptions(page);
    await page.getByRole('menuitem', { name: 'Styles du site', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await axe(page);
    await page.getByRole('combobox', { name: 'Palette', exact: true }).press('Space');
    await expect(page.getByRole('dialog').getByRole('listbox', { name: 'Palette' })).toBeVisible();
    await axe(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('combobox', { name: 'Palette', exact: true })).toBeFocused();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Options du projet' })).toBeFocused();
    const all = [...dashboard, ...editor, ...focus];
    for (const measurement of all) expect(measurement.ratio, `${measurement.pair} [${measurement.colors.join(' ↔ ')}]`).toBeGreaterThanOrEqual(measurement.threshold);
    console.log(`${theme} : contrastes minimums texte ${Math.min(...all.filter(item => item.threshold === 4.5).map(item => item.ratio)).toFixed(2)}:1 ; contrôles ${Math.min(...all.filter(item => item.threshold === 3).map(item => item.ratio)).toFixed(2)}:1`);
    await info.attach(`mesures-${theme}`, { body: JSON.stringify(all, null, 2), contentType: 'application/json' });
  });
}

test('Système suit le navigateur ; le choix explicite est conservé entre projets, rechargements et onglets', async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const project = await createTestProject(page.request);
  await page.goto('/');
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await expect(appearance(page)).toHaveText('Système');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await chooseAppearance(page, 'light');
  await page.goto(project.editor);
  await expect(appearance(page)).toHaveText('Clair');
  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: 'light' });
  await other.goto('/');
  await expect(appearance(other)).toHaveText('Clair');
  await chooseAppearance(page, 'dark');
  await expect(appearance(other)).toHaveText('Sombre');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
  await chooseAppearance(page, 'system');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  await expect(appearance(other)).toHaveText('Système');
});

test('le thème du Studio ne change ni l’aperçu ni la page publiée', async ({ page }) => {
  const project = await createTestProject(page.request);
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await chooseAppearance(page, 'light');
  const preview = page.locator('.preview .site-view');
  const original = await preview.evaluate(el => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
  await chooseAppearance(page, 'dark');
  expect(await preview.evaluate(el => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }))).toEqual(original);
  await confirmPublish(page);
  const url = (await page.getByRole('link', { name: 'Voir le site' }).getAttribute('href'))!;
  await page.goto(url);
  const publicSite = page.locator('.site-view');
  expect(await publicSite.evaluate(el => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }))).toEqual(original);
  await expect(page.locator('html')).not.toHaveAttribute('data-hws-studio', '');
  await expect(appearance(page)).toHaveCount(0);
});

for (const [width, height] of [[320, 740], [390, 844], [430, 932], [844, 390]]) {
  test(`navigation allégée, menus et choix d’apparence à ${width}×${height}`, async ({ browser }, info) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, baseURL: 'http://127.0.0.1:8788', reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      const project = await createTestProject(page.request, 'Atelier au nom volontairement long');
      await page.goto(project.editor);
      await page.getByRole('button', { name: 'Refuser l’optionnel' }).tap();
      for (const theme of ['light', 'dark'] as const) {
        await chooseAppearance(page, theme, true);
        expect(await page.getByRole('button', { name: 'Aperçu', exact: true }).count()).toBe(1);
        await page.getByRole('button', { name: 'Options du projet' }).tap();
        await expect(page.getByRole('menuitem', { name: 'Historique des versions' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menuitem', { name: 'Historique des versions' })).toHaveCount(0);
        if (width === 320 || width === 844) {
          await page.getByRole('button', { name: 'Options du projet' }).tap();
          await page.getByRole('menuitem', { name: 'Styles du site' }).tap();
          const dialog = page.getByRole('dialog', { name: 'Styles du site' });
          const palette = dialog.getByRole('combobox', { name: 'Palette', exact: true });
          await chooseOption(page, palette, 'Argile', true);
          await expect(palette).toHaveText('Argile');
          await dialog.getByRole('button', { name: 'Fermer' }).tap();
        }
        await openChatPanel(page);
        await expect(page.getByLabel('Votre demande')).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        if (width === 390) await info.attach(`mobile-${theme}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
        await page.getByRole('button', { name: 'Aperçu', exact: true }).tap();
      }
    } finally { await context.close(); }
  });
}
