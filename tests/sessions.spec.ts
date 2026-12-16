import { expect, test } from '@playwright/test';
import type { WorkspaceState } from '../src/app/api';

// Test de concurrence API local et borné ; ni benchmark de l’edge ni test fournisseur.
test('1 000 espaces distincts, 40 sessions simultanées, brouillons isolés', async () => {
  test.setTimeout(90_000);
  const origin = 'http://127.0.0.1:8788';
  const total = 1000;
  const simultaneous = 40;
  const siteIds = new Set<string>();
  const times: number[] = [];
  const start = performance.now();
  let sequence = 0;
  await Promise.all(Array.from({ length: simultaneous }, async () => {
    while (sequence < total) {
      const n = sequence++;
      const t = performance.now();
      const created = await fetch(`${origin}/api/projects`);
      expect(created.status).toBe(200);
      const cookie = created.headers.getSetCookie()[0]?.split(';')[0];
      expect(cookie).toMatch(/^hws_local=/);
      await created.arrayBuffer();
      const added = await fetch(`${origin}/api/projects`, { method: 'POST', headers: { cookie, origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Site de test', layout: 'blank' }) });
      expect(added.status).toBe(201);
      const { id } = (await added.json()) as { id: string };
      const path = `${origin}/api/projects/${id}`;
      const opened = await fetch(`${path}/workspace`, { headers: { cookie } });
      expect(opened.status).toBe(200);
      const fresh = (await opened.json()) as WorkspaceState;
      expect(fresh.revision).toBe(0);
      siteIds.add(fresh.sitePath);
      const name = `Projet ${n}`;
      const saved = await fetch(`${path}/draft`, { method: 'PUT', headers: { origin, cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: fresh.revision, document: { ...fresh.document, name } }) });
      expect(saved.status).toBe(200);
      await saved.arrayBuffer();
      const retrieved = await fetch(`${path}/workspace`, { headers: { cookie } });
      expect(retrieved.status).toBe(200);
      const checked = (await retrieved.json()) as WorkspaceState;
      expect(checked.document.name).toBe(name);
      expect(checked.revision).toBe(1);
      expect(checked.sitePath).toBe(fresh.sitePath);
      times.push(performance.now() - t);
    }
  }));
  expect(siteIds.size).toBe(total);
  times.sort((a, b) => a - b);
  const percentile = (p: number) => Math.round(times[Math.ceil(p * times.length) - 1]);
  console.log(`Sessions locales : ${total} sur ${simultaneous} en parallèle ; requêtes ${total * 5}, durée ${Math.round(performance.now() - start)} ms ; p50/p95/p99 par parcours ${percentile(.5)}/${percentile(.95)}/${percentile(.99)} ms`);
});
