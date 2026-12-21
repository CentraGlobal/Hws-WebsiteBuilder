import { reasoningEfforts, type ReasoningEffort } from '../site/agent';
import { readBytes } from './http';

export type CloudflareTransport = 'chat' | 'responses' | 'messages' | 'workers-run';
export type CloudflareModel = {
  id: string; upstream: string; label: string; description: string; provider: string; task: string;
  transport?: CloudflareTransport; tokenParameter?: 'max_tokens' | 'max_completion_tokens'; maxOutput?: number; contextTokens?:number;
  vision: boolean; pdf: boolean; reasoningEfforts?: ReasoningEffort[]; nativeReasoning?: 'effort' | 'object'; unavailableReason?: string;
};
export type CatalogSnapshot = { rows: CloudflareModel[]; fetchedAt: string };
type Credentials = { account: string; token: string };
type Options = { fetcher?: typeof fetch; now?: () => number };
type Row = Record<string, unknown>;
type Envelope = { result?: unknown; success?: unknown; result_info?: unknown };
const perPage = 100;
const maxPages = 50;
const ttl = 15 * 60_000;
const staleTtl = 24 * 60 * 60_000;
const refPattern = /^(?:@cf\/)?[a-z0-9_.-]+(?:\/[a-z0-9_.:@-]+){1,6}$/i;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const clean = (value: unknown, limit: number) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit) : '';
const supports = (value: unknown) => value === true || value === 'true';
const verifiedEfforts = new Map<string, ReasoningEffort[]>([
  ['openai/gpt-6-luna', ['none', 'low', 'medium', 'high', 'xhigh', 'max']], // https://developers.openai.com/api/docs/models/gpt-6-luna
  ['openai/gpt-6.3-astra', ['low', 'medium', 'high', 'xhigh', 'max']],
]);

class CatalogHttpError extends Error { constructor(readonly status: number) { super('Lecture du catalogue Cloudflare refusée.'); } }

function reader({ account, token }: Credentials, fetcher: typeof fetch) {
  // Fixed HTTPS origin; never pass credentials to a model-supplied URL or redirect.
  if (!/^[a-f0-9]{32}$/i.test(account) || !token.trim()) throw new Error('Configuration Cloudflare incomplète.');
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}/ai/`;
  return async (path: string, search = new URLSearchParams()): Promise<Envelope> => {
    const url = new URL(base + path); url.search = search.toString();
    const response = await fetcher(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(9_000), headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/json' } });
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new CatalogHttpError(response.status); }
    const data: Envelope = JSON.parse(new TextDecoder().decode(await readBytes(response, 4 * 1024 * 1024)));
    if (data.success !== true) throw new Error('Réponse de catalogue incorrecte.');
    return data;
  };
}

async function listAll(get: ReturnType<typeof reader>, path: 'catalog/models' | 'models/search', idKey: 'model_id' | 'name') {
  const ordered = new Map<string, Row>();
  const filtered = path === 'models/search';
  let pages = 1;
  let expected: number | undefined;
  for (let page = 1; page <= pages; page++) {
    const params = new URLSearchParams({ page: String(page), per_page: String(perPage), ...(filtered ? { source: '1' } : {}) });
    const data = await get(path, params);
    if (!Array.isArray(data.result)) throw new Error('Page de catalogue illisible.');
    const info = row(data.result_info);
    const total = info.total_count;
    const size = info.per_page;
    if (info.page !== page || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1) throw new Error('Pagination Cloudflare invalide.');
    // The hosted filter may return short or empty pages while total_count covers the wider index.
    // Read every reported page; never let a short page silently truncate the list.
    pages = Math.max(pages, Math.ceil(total / size));
    if (pages > maxPages) throw new Error('Le catalogue dépasse la limite de lecture sûre.');
    if (!filtered) expected = Math.max(expected ?? 0, total);
    for (const value of data.result) {
      const entry = row(value);
      const id = entry[idKey];
      if (typeof id !== 'string' || id.length > 160 || !refPattern.test(id)) throw new Error('Identifiant Cloudflare invalide.');
      if (ordered.has(id)) throw new Error('La pagination Cloudflare a répété un modèle.');
      ordered.set(id, entry);
    }
  }
  if (expected !== undefined && ordered.size !== expected) throw new Error('Le catalogue unifié est incomplet.');
  return ordered;
}

const cryptoId = async (upstream: string) => `cf-${[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(upstream))).slice(0, 16)].map(value => value.toString(16).padStart(2, '0')).join('')}`;
const hostedTask = (item: Row) => clean(row(item.task).name, 80) || 'Workers AI';
const isSafetyClassifier = (item: Row) => strings(item.tags).some(tag => ['moderation', 'content-filtering', 'guardrails'].includes(tag));
const efforts = (value: unknown) => reasoningEfforts.filter(effort => strings(value).includes(effort));
const properties = (schema: unknown, depth = 0): Set<string> => {
  const node = row(schema);
  const keys = new Set(Object.keys(row(node.properties)));
  if (depth < 6) for (const key of ['oneOf', 'anyOf', 'allOf']) {
    const variants = node[key];
    if (Array.isArray(variants)) for (const variant of variants) for (const prop of properties(variant, depth + 1)) keys.add(prop);
  }
  return keys;
};

async function unifiedModel(upstream: string, value: Row): Promise<CloudflareModel> {
  const task = clean(value.task, 80) || 'Modèle Cloudflare';
  const formats = strings(value.request_formats);
  const isText = value.modality === 'text-generation' || task.toLowerCase() === 'text generation';
  const transport = !isText || isSafetyClassifier(value) ? undefined : formats.includes('chat-completions') ? 'chat' : formats.includes('responses') ? 'responses' : formats.includes('anthropic-messages') ? 'messages' : undefined;
  const metadata = row(value.metadata);
  const contextTokens=[value.context_window,value.context_length,metadata.context_window,metadata.context_length]
    .find((n):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0);
  const input = Object.entries(metadata).find(([key]) => /^input[ _-]+modalities$/i.test(key))?.[1];
  const inputKinds = (typeof input === 'string' ? input : strings(input).join(' ')).toLowerCase();
  const explicitEfforts = efforts(row(metadata.reasoning_effort).supported_efforts);
  const reasoning = explicitEfforts.length ? explicitEfforts : verifiedEfforts.get(upstream);
  const maxOutput = typeof value.max_output_tokens === 'number' && Number.isSafeInteger(value.max_output_tokens) && value.max_output_tokens > 0 ? value.max_output_tokens : undefined;
  const provider = clean(value.author, 60) || clean(value.provider_id, 60) || upstream.split('/')[0];
  return { id: await cryptoId(upstream), upstream, label: clean(value.name, 112) || upstream, description: clean(value.description, 225), provider, task,
    transport, maxOutput, contextTokens, vision: !!transport && /\bimages?\b/.test(inputKinds), pdf: !!transport && /\bpdf\b/.test(inputKinds),
    ...(reasoning?.length && (transport === 'chat' || transport === 'responses') ? { reasoningEfforts: reasoning } : {}),
    ...(!transport ? { unavailableReason: isText ? 'Format texte non documenté pour le chat.' : 'Usage spécialisé, hors chat du Studio.' } : {}) };
}

async function hostedModel(upstream: string, value: Row, get: ReturnType<typeof reader>): Promise<CloudflareModel> {
  const task = hostedTask(value);
  const info = Array.isArray(value.properties) ? new Map(value.properties.map(property => [row(property).property_id, row(property).value])) : new Map();
  let input: Row = {};
  let checked = true;
  if (task === 'Text Generation' && !isSafetyClassifier(value)) {
    try { input = row(row((await get('models/schema', new URLSearchParams({ model: upstream }))).result).input); }
    catch { checked = false; }
  }
  const params = properties(input);
  const transport = params.has('messages') && (params.has('max_tokens') || params.has('max_completion_tokens')) ? 'workers-run' : undefined;
  const nativeReasoning = params.has('reasoning_effort') ? 'effort' : params.has('reasoning') ? 'object' : undefined;
  const reasoning = efforts(row(info.get('reasoning_effort')).supported_efforts);
  return { id: await cryptoId(upstream), upstream, label: upstream.split('/').at(-1)!, description: clean(value.description, 225), provider: upstream.split('/')[1], task, transport,
    tokenParameter: params.has('max_tokens') ? 'max_tokens' : 'max_completion_tokens',
    vision: !!transport && supports(info.get('vision')) && JSON.stringify(input).includes('image_url'), pdf: false,
    ...(transport && nativeReasoning && reasoning.length ? { reasoningEfforts: reasoning, nativeReasoning } : {}),
    ...(!transport ? { unavailableReason: checked ? 'Schéma spécialisé, hors chat du Studio.' : 'Compatibilité du schéma pas encore vérifiée.' } : {}) };
}

export async function readCloudflareCatalog(credentials: Credentials, options: Options = {}): Promise<CatalogSnapshot> {
  const get = reader(credentials, options.fetcher ?? fetch);
  const [proxied, hosted] = await Promise.all([listAll(get, 'catalog/models', 'model_id'), listAll(get, 'models/search', 'name')]);
  const models = await Promise.all([...proxied].map(([id, value]) => unifiedModel(id, value)));
  const uniqueHosted = [...hosted].filter(([name]) => !proxied.has(name));
  // Bound fan-out without truncating rows, including vision-only and specialised models.
  for (let i = 0; i < uniqueHosted.length; i += 6) models.push(...await Promise.all(uniqueHosted.slice(i, i + 6).map(([id, value]) => hostedModel(id, value, get))));
  return { rows: models.sort((a, b) => a.provider.localeCompare(b.provider) || a.label.localeCompare(b.label) || a.upstream.localeCompare(b.upstream)), fetchedAt: new Date((options.now ?? Date.now)()).toISOString() };
}

export async function cloudflareChatCap(credentials: Credentials, model: string): Promise<'max_tokens' | 'max_completion_tokens'> {
  if (!refPattern.test(model)) throw new Error('Modèle Cloudflare invalide.');
  const result = await reader(credentials, fetch)(`catalog/models/${encodeURIComponent(model)}`);
  const fields = properties(row(row(result.result).schema).input);
  // The individual schema is authoritative. The documented generic Chat API has max_tokens;
  // known OpenAI models with the newer cap keep it when both fields are documented.
  if (fields.has('max_completion_tokens')) return 'max_completion_tokens';
  return 'max_tokens';
}

type Discovery = { status: 'fresh' | 'stale'; snapshot: CatalogSnapshot } | { status: 'unavailable'; snapshot?: undefined };
type Cache = { account: string; token: string; snapshot?: CatalogSnapshot; nextTry: number; pending?: Promise<Discovery> };
let cache: Cache | undefined;
export function discoverCloudflare(credentials: Credentials): Promise<Discovery> {
  if (cache?.account !== credentials.account || cache.token !== credentials.token) cache = { ...credentials, nextTry: 0 };
  const active = cache;
  const now = Date.now();
  const age = active.snapshot ? now - Date.parse(active.snapshot.fetchedAt) : Infinity;
  if (active.snapshot && age < ttl) return Promise.resolve({ status: 'fresh', snapshot: active.snapshot });
  if (active.pending) return active.pending;
  const fallback = (): Discovery => active.snapshot && age < staleTtl ? { status: 'stale', snapshot: active.snapshot } : { status: 'unavailable' };
  if (now < active.nextTry) return Promise.resolve(fallback());
  active.pending = readCloudflareCatalog(credentials).then(snapshot => {
    active.snapshot = snapshot;
    return { status: 'fresh', snapshot } as Discovery;
  }, error => {
    // A denied credential must not reuse the cached rights of an earlier successful read.
    if (error instanceof CatalogHttpError && (error.status === 401 || error.status === 403)) active.snapshot = undefined;
    active.nextTry = Date.now() + 60_000;
    return fallback();
  }).finally(() => { active.pending = undefined; });
  return active.pending;
}
