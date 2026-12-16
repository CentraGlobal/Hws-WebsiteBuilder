import { expect, test } from '@playwright/test';
import { compileWebsite } from '../src/site/generation';
import { section, siteSchema, type Site } from '../src/site/document';
import { createTestProject, jsonWrite, pixel } from './helpers';

test('la génération traduit une ancre locale en cible, sans créer de fausse page', () => {
  const localized = (heading: string) => ({ eyebrow: '', heading, body: '' });
  const hero = { kind: 'hero', fr: localized('Maison'), en: localized('House'), anchor: 'accueil', action: { section: 'adresse', fr: 'Adresse', en: 'Address' } };
  const story = { kind: 'story', fr: localized('Adresse'), en: localized('Address'), anchor: 'adresse', menu: { fr: 'Adresse', en: 'Address' } };
  const input = { theme: 'terracotta', typography: 'magazine', density: 'normal', pages: [{ key: 'home', fr: { name: 'Accueil', slug: '' }, en: { name: 'Home', slug: '' }, blocks: [hero, story] }] };
  const site = compileWebsite(input, 'Maison de recette');
  expect(site.pages).toHaveLength(1);
  expect(site.pages[0].sections[0].action?.target).toEqual({ type: 'section', id: site.pages[0].sections[1].id });
  expect(() => compileWebsite({ ...input, pages: [{ ...input.pages[0], blocks: [hero] }] }, 'Maison de recette')).toThrow(/volet inconnu/);
  site.pages[0].sections[0].anchor = 'adresse';
  expect(siteSchema.safeParse(site).success).toBe(false);
});

test('volets, logo et cartes illustrées traversent l’aperçu, le code et la revue des médias', async ({ page }) => {
  const project = await createTestProject(page.request, 'Maison de recette', 'blank');
  const { document, revision } = await (await page.request.get(`${project.api}/workspace`)).json() as { document: Site; revision: number };
  const upload = await page.request.post(`${project.api}/media`, { headers: { origin: jsonWrite.origin, 'content-type': 'image/png' }, data: pixel });
  expect(upload.status()).toBe(201);
  const { image } = await upload.json();
  const home = document.pages[0];
  const intro = home.sections[0];
  const catalogue = { ...section('cards', ['', 'Collection', ''], ['', 'Collection', '']), anchor: 'collection', menu: { fr: 'Collection', en: 'Collection' }, entries: [
    { id: crypto.randomUUID(), image, fr: { title: 'Maison A', text: '' }, en: { title: 'House A', text: '' } },
  ] };
  intro.anchor = 'accueil'; intro.alignment = 'cover';
  intro.action = { fr: 'Voir la collection', en: 'Browse the collection', target: { type: 'section', id: catalogue.id } };
  home.sections.push(catalogue);
  document.chrome = { logo: image }; document.typography = 'magazine'; document.theme = 'terracotta';
  expect((await page.request.put(`${project.api}/draft`, { headers: jsonWrite, data: { revision, document } })).status()).toBe(200);
  const markup = await (await page.request.get(`${project.api}/source?page=${home.id}&lang=fr`)).json();
  expect(markup.html).toContain('href="#volet-collection"');
  expect(markup.html).toContain('data-typography="magazine"');
  expect(markup.html).toContain('navigation.js');
  const exported = await (await page.request.get(`${project.api}/files/export`)).json();
  expect(exported.images.map((item: {id:string}) => item.id)).toEqual([image]);
  const review = await (await page.request.get(`${project.api}/review`)).json();
  expect(review.imageCount).toBe(1);
  expect(review.issues.filter((item: {severity:string}) => item.severity === 'blocker')).toEqual([]);
  await page.goto(`${project.editor}?mode=preview&lang=en`);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await expect(page.getByRole('img', { name: 'Maison de recette' })).toBeVisible();
  await page.getByRole('link', { name: 'Browse the collection' }).click();
  await expect(page).toHaveURL(/#volet-collection$/);
  await expect(page.getByRole('heading', { name: 'House A' })).toBeVisible();
  expect((await (await page.request.get(`${project.api}/workspace`)).json()).publication).toBeNull();
});
