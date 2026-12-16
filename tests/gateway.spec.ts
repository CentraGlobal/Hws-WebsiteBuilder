import { expect, test } from '@playwright/test';
import { agentAnswer, gatewayService, publicCatalog, type GatewayEnv } from '../src/edge/gateway';
import type { ChatInput, Turn } from '../src/site/assistant';
import type { AgentAttachment } from '../src/site/agent';
import { pixel } from './helpers';

const env: GatewayEnv = {
  AI_MODE: 'gateway-local', AI_GATEWAY_ACCOUNT: '1'.repeat(32), AI_GATEWAY_ID: 'test-gateway', AI_GATEWAY_TOKEN: 'test-placeholder',
  AI_GATEWAY_MODELS: JSON.stringify([{ id: 'text', label: 'Modèle de test', description: 'Fixture', upstream: 'provider/text', tokenParameter: 'max_tokens', tokenCap: 240, enabled: true }]),
};
const input: ChatInput = { revision: 1, page: 'p1', section: 's1', lang: 'fr', model: 'text', field: 'heading', tone: 'Naturel', prompt: 'Raccourcis.' };

test('l’adaptateur IA expose un catalogue public et n’envoie que le contexte ciblé', async () => {
  const old: Turn = { ...input, id: '1', modelLabel: 'Autre fournisseur', before: 'Avant', suggestion: 'Une réponse précédente' };
  const separate = { ...old, id: '2', section: 's2', suggestion: 'Non destiné à ce modèle' };
  const ai = gatewayService(env, async (url, init) => {
    expect(url).toBe(`https://gateway.ai.cloudflare.com/v1/${env.AI_GATEWAY_ACCOUNT}/test-gateway/compat/chat/completions`);
    const headers = new Headers(init.headers);
    expect(headers.get('cf-aig-authorization')).toBe('Bearer test-placeholder');
    expect(headers.get('cf-aig-collect-log')).toBe('false');
    expect(headers.get('cf-aig-skip-cache')).toBe('true');
    expect(init.redirect).toBe('error');
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'provider/text', max_tokens: 240, stream: false });
    expect(String(init.body)).toContain(old.suggestion);
    expect(String(init.body)).not.toContain(separate.suggestion);
    return Response.json({ choices: [{ message: { content: ' Un meilleur titre ' } }] });
  });
  expect(ai.models).toEqual([{ id: 'text', label: 'Modèle de test', description: 'Fixture' }]);
  await expect(ai.provider.suggest('Brouillon', input, [old, separate], 60)).resolves.toBe('Un meilleur titre');
  await expect(ai.provider.suggest('Brouillon', { ...input, model: 'disabled' }, [], 60)).rejects.toMatchObject({ status: 422 });
});

test('les erreurs de transport et sorties invalides du modèle ne deviennent pas des suggestions', async () => {
  expect(() => gatewayService({ ...env, AI_GATEWAY_TOKEN: undefined })).toThrow('pas activées');
  const fake = (response: () => Response) => gatewayService(env, async () => response()).provider.suggest('Brouillon', input, [], 6);
  await expect(fake(() => new Response('Texte privé du fournisseur', { status: 429 }))).rejects.toMatchObject({ status: 429 });
  await expect(fake(() => Response.json({ choices: [{ message: { content: 'Bien trop long' } }] }))).rejects.toMatchObject({ status: 502 });
  await expect(fake(() => new Response('bad response'))).rejects.toMatchObject({ status: 502 });
  const timeout = gatewayService(env, async () => { throw new DOMException('timeout', 'TimeoutError'); });
  await expect(timeout.provider.suggest('Texte', input, [], 6)).rejects.toMatchObject({ status: 504 });
});

test('catalogue visible mais inactif sans mode explicite, jeton et autorisation par modèle', () => {
  expect(publicCatalog({ ...env, AI_MODE: undefined })).toEqual({ state: 'inactive', models: [{ id: 'text', label: 'Modèle de test', description: 'Fixture', available: false }] });
  expect(publicCatalog({ ...env, AI_GATEWAY_TOKEN: '' }).state).toBe('inactive');
  const inactive = JSON.stringify(JSON.parse(env.AI_GATEWAY_MODELS!).map((entry: object) => ({ ...entry, enabled: false })));
  expect(publicCatalog({ ...env, AI_GATEWAY_MODELS: inactive }).state).toBe('inactive');
  expect(() => gatewayService({ ...env, AI_GATEWAY_MODELS: inactive })).toThrow('pas activées');
  expect(publicCatalog(env)).toEqual({ state: 'ready', models: [{ id: 'text', label: 'Modèle de test', description: 'Fixture', available: true }] });
});

test('le Gateway reçoit les efforts attestés, les images natives et le PDF sans fuite du catalogue serveur', async () => {
  const entry = JSON.parse(env.AI_GATEWAY_MODELS!)[0];
  const setup = { ...env, AI_GATEWAY_MODELS: JSON.stringify([
    { ...entry, id: 'vision', upstream: 'openai/gpt-6.3-astra', vision: true, pdf: true, tokenParameter: 'max_completion_tokens', reasoningEfforts: ['minimal', 'medium', 'max'] },
    { ...entry, id: 'sol', upstream: 'openai/gpt-6.2-sol', reasoningEfforts: ['none', 'medium'] },
    entry,
  ]) };
  const catalog = publicCatalog(setup);
  expect(catalog.models.map(model => model.reasoningEfforts)).toEqual([['medium', 'max'], ['medium'], undefined]);
  expect(JSON.stringify(catalog)).not.toMatch(/upstream|test-placeholder|tokenCap/);
  const image = `data:image/png;base64,${pixel.toString('base64')}`;
  const pdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n% Fixture\n%%EOF').toString('base64')}`;
  const attachments: AgentAttachment[] = [{ kind: 'text', name: 'brief.md', text: 'Intention éditoriale' }, { kind: 'image', name: 'ref.png', data: image }, { kind: 'pdf', name: 'document.pdf', data: pdf }];
  let calls = 0;
  const complete = (id: string, variant: 'medium' | 'max' | undefined, items = attachments) => agentAnswer(setup, id, 'Analyse, ne modifie rien.', { instruction: 'Prépare un plan.' }, {
    variant, attachments: items, build: false,
  }, async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('openai/gpt-6.3-astra');
    if (variant) expect(body.reasoning_effort).toBe(variant); else expect(body).not.toHaveProperty('reasoning_effort');
    expect(body.messages[1].content).toEqual([
      { type: 'text', text: expect.stringContaining('Intention éditoriale') }, { type: 'image_url', image_url: { url: image } }, { type: 'file', file: { filename: 'document.pdf', file_data: pdf } },
    ]);
    expect(new Headers(init.headers).get('cf-aig-collect-log')).toBe('false');
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Plan' } }] });
  });
  await expect(complete('vision', 'max')).resolves.toBe('Plan');
  await expect(complete('vision', undefined)).resolves.toBe('Plan');
  await expect(complete('sol', 'max', [])).rejects.toMatchObject({ status: 422 });
  await expect(complete('text', undefined)).rejects.toMatchObject({ status: 422 });
  await expect(complete('vision', 'medium', [{ kind: 'pdf', name: 'malforme.pdf', data: 'data:application/pdf;base64,VGVzdA==' }])).rejects.toMatchObject({ status: 422 });
  expect(calls).toBe(2);
});
