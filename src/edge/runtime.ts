/// <reference types="@cloudflare/workers-types" />
import {principal} from '../site/accounts';
import { HttpError, readBytes } from './http';

export type AuthEnv = { DEMO_MODE?: string; HWS_RUNTIME?: string; HWS_STUDIO_ORIGIN?: string; HWS_PUBLIC_ORIGIN?: string; HWS_AUTH?: Pick<Fetcher, 'fetch'>; HWS_ACCOUNTS?:string; HWS_AUTH_LOCAL_ORIGIN?:string; HWS_AUTH_LOCAL_KEY?:string; HWS_STUDIO_ONLY?:string;HWS_TERMS_VERSION?:string;HWS_TERMS_URL?:string;HWS_PRIVACY_URL?:string;HWS_SUPPORT_EMAIL?:string };

function secureOrigin(raw?: string) {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash || !u.hostname.includes('.') || /^(?:\d+\.){3}\d+$/.test(u.hostname)) return null;
    return u.origin;
  } catch { return null; }
}

export function liveRuntime(env: AuthEnv) {
  if (env.HWS_RUNTIME !== 'authenticated' || !env.HWS_AUTH || env.DEMO_MODE === '1') return null;
  const studio = secureOrigin(env.HWS_STUDIO_ORIGIN);
  if(env.HWS_STUDIO_ONLY==='1'){
    if(!studio||env.HWS_PUBLIC_ORIGIN||env.HWS_ACCOUNTS!=='1'||
      !/^https:\/\/hws-site-builder-staging\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/.test(studio))return null;
    return {studio,published:null,auth:env.HWS_AUTH};
  }
  const published = secureOrigin(env.HWS_PUBLIC_ORIGIN);
  if (!studio || !published || new URL(studio).hostname === new URL(published).hostname) return null;
  return { studio, published, auth: env.HWS_AUTH };
}

export function matchRuntime(url: URL, env: AuthEnv) {
  if (env.HWS_RUNTIME !== 'authenticated' && env.DEMO_MODE === '1' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return 'local' as const;
  const live = liveRuntime(env);
  if (live?.studio === url.origin) return 'studio' as const;
  if (live?.published === url.origin) return 'delivery' as const;
  return 'closed' as const;
}

export async function authenticate(request: Request, auth: Pick<Fetcher, 'fetch'>) {
  const cookie = request.headers.get('Cookie') ?? '';
  if (!cookie || cookie.length > 8192) throw new HttpError(401, 'Connexion HWS requise.');
  const unavailable = () => new HttpError(503, 'La connexion HWS est momentanément indisponible.');
  let result: Response;
  try { result = await auth.fetch(new Request('https://hws-auth.internal/session', { redirect: 'error', signal: AbortSignal.timeout(3500), headers: { Cookie: cookie, Accept: 'application/json' } })); }
  catch { throw unavailable(); }
  if (!result.ok) {
    await result.body?.cancel().catch(() => undefined);
    if (result.status === 401 || result.status === 403) throw new HttpError(result.status, 'Connexion HWS requise ou accès refusé.');
    throw unavailable();
  }
  let identity;
  try { identity = principal.parse(JSON.parse(new TextDecoder().decode(await readBytes(result, 4096)))); }
  catch { throw unavailable(); }
  if (identity.role === 'viewer' && !['GET', 'HEAD'].includes(request.method)) throw new HttpError(403, 'Votre rôle HWS permet uniquement la consultation.');
  return identity;
}
