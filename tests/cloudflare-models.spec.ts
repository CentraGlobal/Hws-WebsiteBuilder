import { expect, test } from '@playwright/test';
import { readCloudflareCatalog } from '../src/edge/cloudflare-models';
import { accountCompletion, completionResult } from '../src/edge/gateway';

const account = '1'.repeat(32);
const token = 'test-metadata-only';
const creds = { account, token };
const page = (result: unknown[], number: number, perPage: number, total: number) => Response.json({ success: true, result, result_info: { page: number, per_page: perPage, total_count: total } });
const catalogueRow = (id: string, formats: string[], modality = 'text-generation') => ({ model_id: id, name: id.split('/').at(-1), modality, task: modality === 'text-generation' ? 'Text Generation' : 'Text-to-Image', provider_id: 'provider', request_formats: formats });

test('importe toutes les pages et garde les formats spécialisés et les pages filtrées', async () => {
  const visited: string[] = [];
  const remote = [catalogueRow('openai/gpt-6-luna', ['chat-completions']), catalogueRow('image/draw', [], 'text-to-image'), catalogueRow('anthropic/claude', ['anthropic-messages']), catalogueRow('provider/responder', ['responses']), catalogueRow('other/native', [])];
  const fetcher: typeof fetch = async (raw, init) => {
    const url = new URL(String(raw));
    const section = url.pathname.split('/ai/')[1];
    expect(url.hostname).toBe('api.cloudflare.com');
    expect(init?.method).toBe('GET');
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
    const n = Number(url.searchParams.get('page'));
    visited.push(`${section}:${n}`);
    if (section === 'catalog/models') return page(remote.slice((n - 1) * 2, n * 2), n, 2, 5);
    if (section === 'models/schema') return Response.json({ success: true, result: { input: { properties: { messages: {}, max_tokens: {}, reasoning: {} } } } });
    if (section === 'models/search') {
      expect(url.searchParams.get('source')).toBe('1');
      return page(n === 3 ? [{ name: '@cf/company/chat', task: { name: 'Text Generation' }, properties: [{ property_id: 'reasoning_effort', value: { supported_efforts: ['high', 'low', 'invented'] } }] }] : [], n, 2, 5);
    }
    throw Error('unexpected call');
  };
  const data = await readCloudflareCatalog(creds, { fetcher });
  expect(visited).toEqual(expect.arrayContaining(['catalog/models:3', 'models/search:3', 'models/schema:0']));
  expect(data.rows).toHaveLength(6);
  expect(new Set(data.rows.map(row => row.id)).size).toBe(6);
  expect(data.rows.find(row => row.upstream === 'image/draw')?.transport).toBeUndefined();
  expect(data.rows.find(row => row.upstream === 'other/native')?.unavailableReason).toContain('non documenté');
  expect(data.rows.find(row => row.upstream === 'anthropic/claude')?.transport).toBe('messages');
  expect(data.rows.find(row => row.upstream === 'provider/responder')?.transport).toBe('responses');
  expect(data.rows.find(row => row.upstream === '@cf/company/chat')).toMatchObject({ transport: 'workers-run', nativeReasoning: 'object', reasoningEfforts: ['low', 'high'] });
  expect(data.rows.find(row => row.upstream === 'openai/gpt-6-luna')?.reasoningEfforts).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
});

test('un échec de pagination ne présente pas une liste partielle comme complète', async () => {
  await expect(readCloudflareCatalog(creds, { fetcher: async input => {
    const url = new URL(String(input));
    const n = Number(url.searchParams.get('page'));
    if (/models\/search$/.test(url.pathname)) return page([], 1, 100, 0);
    return page(n === 1 ? [catalogueRow('openai/choice', ['chat-completions'])] : [], n, 1, 2);
  } })).rejects.toThrow('catalogue unifié est incomplet');
});

test('chaque format utilise son endpoint, garde le Gateway et limite les tokens', () => {
  const env = { AI_GATEWAY_ACCOUNT: account, AI_GATEWAY_ID: 'studio-test', AI_GATEWAY_TOKEN: token };
  const messages = [{ role: 'system', content: 'Système' }, { role: 'user', content: 'Instruction' }] as const;
  for (const [transport, path, field] of [['chat', 'v1/chat/completions', 'max_completion_tokens'], ['messages', 'v1/messages', 'max_tokens'], ['responses', 'v1/responses', 'max_output_tokens'], ['workers-run', 'run', 'max_tokens']] as const) {
    const upstream = transport === 'workers-run' ? '@cf/vendor/test' : 'vendor/test';
    const request = accountCompletion(env, {
      id: 'cf-test', upstream, label: 'Test', description: '', tokenParameter: 'max_tokens', tokenCap: 1024, enabled: true,
      remote: { id: 'cf-test', upstream, label: 'Test', description: '', provider: 'vendor', task: 'Text Generation', transport, vision: false, pdf: false, maxOutput: 512, nativeReasoning: 'object' },
    }, [...messages], 1024, transport === 'responses' || transport === 'workers-run' ? 'low' : undefined, 'max_completion_tokens');
    expect(new URL(request.url).pathname).toBe(`/client/v4/accounts/${account}/ai/${path}`);
    expect(request.headers['cf-aig-gateway-id']).toBe('studio-test');
    expect(request.headers['cf-aig-collect-log']).toBe('false');
    expect(request.headers.Authorization).toBe(`Bearer ${token}`);
    expect((transport === 'workers-run' ? request.body.input : request.body)).toHaveProperty(field, 512);
    if (transport === 'workers-run') expect(request.body.input).toHaveProperty('reasoning.effort', 'low');
  }
  expect(completionResult({ status: 'completed', output: [{ type: 'reasoning', content: [{ type: 'output_text', text: 'non' }] }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'oui' }] }] }, 'responses')).toEqual({ text: 'oui', finish: 'stop' });
  expect(completionResult({ content: [{ type: 'thinking', thinking: 'non' }, { type: 'text', text: 'oui' }], stop_reason: 'end_turn' }, 'messages').text).toBe('oui');
  expect(completionResult({ success: true, result: { response: 'oui' } }, 'workers-run').text).toBe('oui');
});
