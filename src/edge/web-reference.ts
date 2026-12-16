import type { WebChoice, WebSource } from '../site/web-reference';
import { publicPage } from '../site/web-reference';
import { HttpError, readJson } from './http';

export type WebEnv = { FIRECRAWL_API_KEY?: string; HWS_WEB_REFERENCE_HOSTS?: string };
type Obj = Record<string, unknown>;
type FetchReference = (url: string, init: RequestInit) => Promise<Response>;
export type WebObservation = WebSource & { excerpt: string; truncated: boolean; design?: { colors: Record<string, string>; fonts: string[] } };
export const sourceList = (pages: readonly WebObservation[]): WebSource[] => pages.map(({ url, title }) => ({ url, title }));
const endpoint = 'https://api.firecrawl.dev/v2/scrape';
const hostSet = (env: WebEnv) => new Set((env.HWS_WEB_REFERENCE_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase()).filter(host => !host.includes('/') && !!publicPage(`https://${host}/`)));
export const webEnabled = (env: WebEnv, fixture: boolean) => fixture || (!!env.FIRECRAWL_API_KEY?.trim() && hostSet(env).size > 0);
const object = (value: unknown): Obj => value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : {};
const plain = (value: unknown) => typeof value === 'string' ? value.normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim() : '';
const safeExcerpt = (value: unknown) => plain(value)
  // Keep visible labels, not third-party markup or remote asset/credential URLs.
  .replace(/!?\[([^\]\n]{0,220})\]\([^\n]{0,1500}?\)/g, '$1')
  .replace(/<[^<>\n]{1,500}>/g, '')
  .replace(/https?:\/\/[^\s<>"')\]}]+/gi, '[lien]')
  .replace(/\n{3,}/g, '\n\n').trim();

function observation(payload: unknown, requested: URL, allowed: Set<string>): WebObservation {
  const result = object(payload);
  const data = object(result.data);
  const meta = object(data.metadata);
  // metadata.url is the final URL; sourceURL alone does not prove the redirect destination.
  const actual = typeof meta.url === 'string' ? publicPage(meta.url) : null;
  if (result.success !== true || typeof meta.statusCode !== 'number' || meta.statusCode < 200 || meta.statusCode > 299 || !actual || !allowed.has(actual.host)) {
    throw new HttpError(422, `La page de référence n’est pas lisible ou quitte les domaines autorisés : ${requested.hostname}.`);
  }
  const title = safeExcerpt(meta.title).replace(/\s+/g, ' ').slice(0, 140);
  const text = safeExcerpt(data.markdown);
  if (text.length < 80 || /^(?:404\b|access denied\b|just a moment\b|page not found\b)/i.test(title)) {
    throw new HttpError(422, `Aucun contenu public exploitable sur la référence : ${requested.hostname}.`);
  }
  const branding = object(data.branding);
  const palette = object(branding.colors);
  const colors = Object.fromEntries(['primary', 'secondary', 'accent', 'background', 'textPrimary', 'textSecondary', 'border'].flatMap(key =>
    typeof palette[key] === 'string' && /^#[0-9a-f]{6}$/i.test(palette[key]) ? [[key, palette[key]]] : []));
  const fonts = Array.isArray(branding.fonts) ? [...new Set(branding.fonts.slice(0, 12).map(value => plain(object(value).family)).filter(name => /^[\p{L}\p{N} ._-]{1,45}$/u.test(name)))].slice(0, 6) : [];
  const limit = 4_200;
  return { url: actual.href, title: title || actual.hostname, excerpt: text.slice(0, limit), truncated: text.length > limit,
    ...(fonts.length || Object.keys(colors).length ? { design: { colors, fonts } } : {}) };
}

/** No Worker fetch to a user destination. Only exact, operator-approved public hosts are sent to the managed reader. */
export async function readWebContext(env: WebEnv, choice: WebChoice | undefined, fixture: boolean, fetcher: FetchReference = fetch): Promise<WebObservation[]> {
  if (choice?.mode !== 'reference') return [];
  if (!webEnabled(env, fixture)) throw new HttpError(503, 'Lecture des références web non configurée. Aucune génération lancée. Joignez une capture ou retirez la référence.');
  const allowed = hostSet(env);
  const pages = choice.urls.map(value => {
    const url = publicPage(value);
    if (!url || (!fixture && !allowed.has(url.host))) throw new HttpError(422, 'Une page de référence n’appartient pas aux domaines autorisés par HWS.');
    return url;
  });
  if (fixture) return pages.map(url => {
    if (url.pathname === '/reference-indisponible') throw new HttpError(422, 'La page de référence n’est pas lisible. Aucune génération lancée.');
    return { url: url.href, title: 'Référence de recette', excerpt: 'Extrait fourni par la fixture locale, sans requête à Firecrawl ou au site public.', truncated: false };
  });
  return Promise.all(pages.map(async page => {
    try {
      const response = await fetcher(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(18_000),
        headers: { Authorization: `Bearer ${env.FIRECRAWL_API_KEY!.trim()}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ url: page.href, formats: ['markdown', 'branding'], onlyMainContent: true, timeout: 15_000, blockAds: true, storeInCache: false }) });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new HttpError(response.status === 429 ? 429 : 502, 'Le lecteur de références web est indisponible. Aucune génération lancée.');
      }
      const payload = await readJson(response, 768 * 1024).catch(() => undefined);
      return observation(payload, page, allowed);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(error instanceof Error && error.name === 'TimeoutError' ? 504 : 502, 'La lecture de la référence web a échoué. Aucune génération lancée.');
    }
  }));
}
