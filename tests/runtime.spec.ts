import { expect, test } from '@playwright/test';
import { authenticate, liveRuntime, matchRuntime, type AuthEnv } from '../src/edge/runtime';

const studio = 'https://studio.example.test';
const delivery = 'https://sites.example.test';
const binding = (handle: (req: Request) => Promise<Response>) => ({ fetch: handle } as NonNullable<AuthEnv['HWS_AUTH']>);
const configured: AuthEnv = { HWS_RUNTIME: 'authenticated', HWS_STUDIO_ORIGIN: studio, HWS_PUBLIC_ORIGIN: delivery, HWS_AUTH: binding(async () => Response.json({ workspaceId: 'org_001', role: 'editor' })) };

test('déploiement fermé sans configuration, et séparation exacte des origines en mode authentifié', () => {
  expect(matchRuntime(new URL(studio), { DEMO_MODE: '1' })).toBe('closed');
  expect(matchRuntime(new URL('http://127.0.0.1:8787/'), { DEMO_MODE: '1' })).toBe('local');
  expect(liveRuntime({ ...configured, HWS_AUTH: undefined })).toBeNull();
  expect(liveRuntime({ ...configured, HWS_PUBLIC_ORIGIN: studio })).toBeNull();
  expect(liveRuntime({ ...configured, DEMO_MODE: '1' })).toBeNull();
  expect(matchRuntime(new URL(studio), configured)).toBe('studio');
  expect(matchRuntime(new URL(delivery), configured)).toBe('delivery');
  expect(matchRuntime(new URL('https://studio.example.test.other.test'), configured)).toBe('closed');
});

test('l’identité provient exclusivement du service, et le lecteur ne peut pas modifier le projet', async () => {
  const auth = binding(async request => {
    expect(request.url).toBe('https://hws-auth.internal/session');
    expect(request.headers.get('Cookie')).toBe('hws_session=fiction');
    expect(request.headers.get('X-HWS-Workspace')).toBeNull();
    return Response.json({ workspaceId: 'org_read', role: 'viewer' });
  });
  const req = (method = 'GET') => new Request(`${studio}/api/projects`, { method, headers: { Cookie: 'hws_session=fiction', 'X-HWS-Workspace': 'untrusted' } });
  await expect(authenticate(req(), auth)).resolves.toEqual({ workspaceId: 'org_read', role: 'viewer' });
  await expect(authenticate(req('POST'), auth)).rejects.toMatchObject({ status: 403 });
  await expect(authenticate(new Request(`${studio}/api/projects`), auth)).rejects.toMatchObject({ status: 401 });
  await expect(authenticate(req(), binding(async () => Response.json({ workspaceId: 'other/org', role: 'viewer' })))).rejects.toMatchObject({ status: 503 });
  await expect(authenticate(req(), binding(async () => { throw new Error('unavailable'); }))).rejects.toMatchObject({ status: 503 });
});
