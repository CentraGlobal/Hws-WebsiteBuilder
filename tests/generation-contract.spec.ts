import { expect, test } from '@playwright/test';
import { compileWebsite, parseModelJSON } from '../src/site/generation';
import { jsonWrite } from './helpers';

const initialPlan = {
  theme: 'sand', typography: 'editorial', density: 'normal', pages: [{
    key: 'home', fr: { name: 'Accueil', slug: '' }, en: { name: 'Home', slug: '' }, blocks: [{ kind: 'hero', fr: { eyebrow: '', heading: 'Accueil', body: '' }, en: { eyebrow: '', heading: 'Home', body: '' } }],
  }],
};

test('valider la sortie IA, sans accepter de code brut, de page non localisée ou de lien cassé', () => {
  expect(compileWebsite(parseModelJSON(`\u0060\u0060\u0060json\n${JSON.stringify(initialPlan)}\n\u0060\u0060\u0060`), 'Projet test').name).toBe('Projet test');
  expect(() => compileWebsite({ ...initialPlan, script: 'console.log(1)' }, 'Projet test')).toThrow();
  const noLocale = structuredClone(initialPlan);
  noLocale.pages[0].blocks[0].en.heading = '';
  expect(() => compileWebsite(noLocale, 'Projet test')).toThrow();
  const badLink = { ...initialPlan, pages: [{ ...initialPlan.pages[0], blocks: [{ ...initialPlan.pages[0].blocks[0], action: { target: 'absent', fr: 'Contact', en: 'Contact' } }] }] };
  expect(() => compileWebsite(badLink, 'Projet test')).toThrow(/inconnue/);
});

test('un catalogue inactif ne crée pas de brouillon de substitution', async ({ request }) => {
  await request.get('/api/projects');
  expect((await (await request.get('/api/models')).json()).state).toBe('inactive');
  const creation = await request.post('/api/projects', { headers: jsonWrite, data: { requestId: crypto.randomUUID(), model: 'inactif', name: 'Aucun faux site', prompt: 'Créer un site complet avec des pages personnalisées en français et anglais.' } });
  expect(creation.status()).toBe(503);
  expect((await (await request.get('/api/projects')).json()).projects).toEqual([]);
});
