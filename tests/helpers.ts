import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import type { Layout } from '../src/site/projects';

export const origin = 'http://127.0.0.1:8788';
export const jsonWrite = { origin, 'content-type': 'application/json' };
function pngChunk(name: string, data: Buffer) {
  const type = Buffer.from(name);
  const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
  let crc = 0xffffffff;
  for (const value of Buffer.concat([type, data])) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (-(crc & 1) & 0xedb88320);
  }
  const encoded = Buffer.alloc(4); encoded.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, type, data, encoded]);
}
export const pixel = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
  pngChunk('IDAT', deflateSync(Buffer.from([0, 45, 80, 130, 255]))),
  pngChunk('IEND', Buffer.alloc(0)),
]);
export async function createTestProject(request: APIRequestContext, name = 'Projet de test', layout: Layout = 'business') {
  const list = await request.get('/api/projects');
  expect(list.status()).toBe(200);
  const result = await request.post('/api/projects', { headers: { ...jsonWrite, origin: new URL(list.url()).origin }, data: { name, layout } });
  expect(result.status()).toBe(201);
  const { id } = await result.json();
  return { id, editor: `/editor/${id}`, api: `/api/projects/${id}` };
}
export async function confirmPublish(page: Page, update = false) {
  await page.getByRole('button', { name: 'Publier le site', exact: true }).click();
  await page.getByRole('button', { name: update ? 'Publier cette mise à jour' : 'Confirmer la publication' }).click();
}
export const showStructure = (page: Page) => page.getByRole('group', { name: 'Panneau latéral' }).getByRole('button', { name: 'Structure' }).click();
export const showInspector = (page: Page) => page.getByRole('button', { name: 'Inspecteur de contenu' }).click();
export const openProjectOptions = (page: Page) => page.getByRole('button', { name: 'Options du projet', exact: true }).click();
export const openChatPanel = (page: Page) => page.getByRole('button', { name: /^(Ouvrir le chat IA|Chat)$/ }).click();
export async function chooseOption(page: Page, control: Locator, name: string, touch = false) {
  if (touch) await control.tap(); else await control.click();
  const option = page.getByRole('option', { name, exact: true });
  if (touch) await option.tap(); else await option.click();
}
