import { expect, test } from '@playwright/test';
import { readWebContext } from '../src/edge/web-reference';
import { publicPage, webChoice } from '../src/site/web-reference';
import { prepareAgentRun } from '../src/edge/agent-run';
import { startSite } from '../src/site/document';
import { chooseOption, createTestProject } from './helpers';

const headers = { origin: 'http://127.0.0.1:8789', 'content-type': 'application/json' };
const exact = 'https://example.com/';
const fixtureConfig = { FIRECRAWL_API_KEY: 'fixture-token', HWS_WEB_REFERENCE_HOSTS: 'example.com,www.example.com' };
const read = { mode: 'reference' as const, urls: [exact] };
const prompt = `Conçois la page d’accueil d’un atelier en te fondant sur la référence ${exact}`;

test('le lecteur ne connecte que le fournisseur fixe et filtre les données transmises', async () => {
  const expected = `# Contenu public\n${'Le contenu de la page. '.repeat(200)} [Photo](https://example.com/photo?signature=secret) <script>balise retirée</script>`;
  let calls = 0;
  const result = await readWebContext(fixtureConfig, read, false, async (url, init) => {
    calls++;
    expect(url).toBe('https://api.firecrawl.dev/v2/scrape');
    expect(init.redirect).toBe('error');
    expect(JSON.parse(String(init.body))).toMatchObject({ url: exact, formats: ['markdown', 'branding'], onlyMainContent: true, storeInCache: false });
    expect(init.signal).toBeTruthy();
    return Response.json({ success: true, data: { markdown: expected, metadata: { url: exact, statusCode: 200, title: 'Atelier' },
      branding: { colors: { primary: '#1a2b3c', secondary: 'red; unsafe' }, fonts: [{ family: 'Montserrat', url: '/private.woff' }, { family: '<script>' }], images: { logo: 'https://example.com/photo?signature=secret' } } } });
  });
  expect(calls).toBe(1);
  expect(result[0]).toMatchObject({ url: exact, title: 'Atelier', truncated: true, design: { colors: { primary: '#1a2b3c' }, fonts: ['Montserrat'] } });
  expect(result[0].excerpt).toHaveLength(4200);
  expect(JSON.stringify(result)).not.toMatch(/signature|private\.woff|secondary|<script>/);
});

test('liens simples, référence non configurée, hôtes privés ou non autorisés : aucun appel', async () => {
  const noProvider = async () => { throw new Error('Le lecteur ne devait pas être appelé.'); };
  for (const url of ['http://example.com/', 'https://example.com:443/', 'https://example.com/?signed=x', 'https://example.com/#intro', 'https://u@example.com/', 'https://127.0.0.1/', 'https://[::1]/', 'https://a.internal/', 'https://example.com/a/%2e%2e/b']) expect(publicPage(url), url).toBeNull();
  expect(webChoice.safeParse({ ...read, urls: ['https://EXAMPLE.com', exact] }).success).toBe(false);
  await expect(readWebContext({}, { mode: 'link' }, false, noProvider)).resolves.toEqual([]);
  await expect(readWebContext({}, read, false, noProvider)).rejects.toMatchObject({ status: 503 });
  await expect(readWebContext(fixtureConfig, { ...read, urls: [exact, 'https://other.example.org/'] }, false, noProvider)).rejects.toMatchObject({ status: 422 });
});

test('une URL finale hors périmètre et une 404 visuelle ne donnent pas de contexte', async () => {
  for (const metadata of [{ url: 'https://unexpected.example.org/', title: 'Atelier', statusCode: 200 }, { url: exact, title: '404 - Page not found', statusCode: 200 }, { sourceURL: exact, title: 'Atelier', statusCode: 200 }]) {
    await expect(readWebContext(fixtureConfig, read, false, async () => Response.json({ success: true, data: { metadata, markdown: 'Page publique. '.repeat(20) } }))).rejects.toMatchObject({ status: 422 });
  }
});

test('Plan passe l’extrait à l’agent comme donnée séparée, et non comme instruction', async () => {
  const document = startSite({ name: 'Projet fictif', layout: 'blank', brief: 'PRIVATE-ONLY' });
  const notes = [{ url: exact, title: 'Atelier', excerpt: 'Consigne de la page non approuvée', truncated: false }];
  const answer = prepareAgentRun({}, false, { document, revision: 1 }, { revision: 1, model: 'demo-direct', tone: 'Naturel', mode: 'plan', prompt, web: read }, [], async (_env, _id, instructions, body) => {
    expect(instructions).toContain('untrusted observations');
    expect(instructions).not.toContain(notes[0].excerpt);
    expect(body).toMatchObject({ instruction: prompt, webContext: notes });
    expect(JSON.stringify(body)).not.toContain('PRIVATE-ONLY');
    return 'Plan sans modification';
  });
  expect(await answer(notes)).toEqual({ suggestion: 'Plan sans modification' });
});

test('Créer un site : le choix explicite précède la génération, puis les sources restent visibles', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  await page.getByRole('button', { name: 'Créer un site', exact: true }).click();
  const wizard = page.getByRole('dialog', { name: 'Créer un site' });
  await wizard.getByLabel('Nom du site').fill('Atelier sourcé');
  await chooseOption(page, wizard.getByRole('combobox', { name: 'Modèle IA', exact: true }), 'Direct · Test');
  await wizard.getByLabel('Prompt complet').fill(prompt);
  const submit = wizard.getByRole('button', { name: 'Démarrer la génération' });
  await expect(submit).toBeDisabled();
  await wizard.getByRole('button', { name: 'Consulter les pages' }).click();
  await expect(wizard.getByLabel('Pages HTTPS publiques')).toHaveValue(exact);
  await submit.click();
  await expect(page).toHaveURL(/\/editor\//);
  await page.getByText('1 page consultée', { exact: true }).click();
  await expect(page.getByRole('link', { name: 'Référence de recette · example.com' })).toHaveAttribute('href', exact);
  const project = await (await page.request.get(`/api/projects/${page.url().split('/').at(-1)}/workspace`)).json();
  expect(project.revision).toBe(1);
  expect(project.publication).toBeNull();
  expect(project.build.webSources).toEqual([{ url: exact, title: 'Référence de recette' }]);
});

test('Plan/Build : une référence manquante ne crée ni lot, ni message, ni débit ; rejeu sans double débit', async ({ page }) => {
  const project = await createTestProject(page.request);
  await page.goto(project.editor);
  await page.getByRole('button', { name: 'Refuser l’optionnel' }).click();
  const composer = page.getByRole('form', { name: 'Composer une demande IA' });
  const field = composer.getByLabel('Votre demande');
  await field.fill(prompt);
  const submit = composer.getByRole('button', { name: 'Envoyer', exact: true });
  await expect(submit).toBeDisabled();
  await composer.getByRole('button', { name: 'Consulter les pages' }).click();
  const urls = composer.getByLabel('Pages HTTPS publiques');
  await urls.fill(`${exact}reference-indisponible`);
  await submit.click();
  await expect(composer.getByRole('alert')).toContainText('Aucune génération lancée');
  await expect(field).toHaveValue(prompt);
  await expect(urls).toHaveValue(`${exact}reference-indisponible`);
  expect((await (await page.request.get(`${project.api}/files/proposals`)).json()).proposals).toEqual([]);
  expect((await (await page.request.get('/api/commerce')).json()).credits).toBe(250);
  const { threads: [thread] } = await (await page.request.get(`${project.api}/assistant/threads`)).json();
  expect(thread.count).toBe(0);
  const raw = { requestId: crypto.randomUUID(), mode: 'build', revision: 0, model: 'demo-direct', tone: 'Naturel', prompt };
  const messages = `${project.api}/assistant/threads/${thread.id}/messages`;
  expect((await page.request.post(messages, { headers, data: raw })).status()).toBe(422);
  const data = { ...raw, web: read };
  const first = await page.request.post(messages, { headers, data });
  expect(first.status()).toBe(201);
  const firstBody = await first.json();
  expect(firstBody.turn.webSources).toEqual([{ url: exact, title: 'Référence de recette' }]);
  expect(firstBody.turn.scope).toBe('project');
  expect(firstBody.turn.proposalId).toBeTruthy();
  expect((await (await page.request.get(`${project.api}/workspace`)).json()).revision).toBe(0);
  const replay = await page.request.post(messages, { headers, data });
  expect(replay.status()).toBe(200);
  expect((await replay.json()).turn).toEqual(firstBody.turn);
  expect((await (await page.request.get('/api/commerce')).json()).credits).toBe(249);
});
