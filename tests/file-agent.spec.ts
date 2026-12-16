import { expect, test } from '@playwright/test';
import { createTestProject } from './helpers';

const headers = { origin: 'http://127.0.0.1:8789', 'content-type': 'application/json' };
test('agent fichiers de recette : créer uniquement, protéger le périmètre et attendre l’application', async ({ request }) => {
  const project = await createTestProject(request);
  const targets = ['src/pages/Blog.jsx'];
  const plan = (prompt: string, selected = targets) => request.post(`${project.api}/files/agent`, { headers, data: { revision: 0, prompt, targets: selected, model: 'demo-direct', createOnly: true } });
  expect((await plan('Ne remplace pas site.json', ['site.json'])).status()).toBe(422);
  expect((await plan('Réponse hors périmètre')).status()).toBe(422);
  const left = await (await request.get('/api/commerce')).json();
  expect(left.credits).toBe(250);
  const response = await plan('Crée le fichier demandé uniquement');
  expect(response.status()).toBe(201);
  const candidate = await response.json();
  expect(candidate.changes).toMatchObject([{ path: targets[0], before: null, after: '// Fichier de recette\n' }]);
  expect((await request.get(`${project.api}/files?path=${encodeURIComponent(targets[0])}`)).status()).toBe(404);
  expect((await request.post(`${project.api}/files/proposals/${candidate.id}/apply`, { headers })).status()).toBe(200);
  expect((await request.get(`${project.api}/files?path=${encodeURIComponent(targets[0])}`)).status()).toBe(200);
});
