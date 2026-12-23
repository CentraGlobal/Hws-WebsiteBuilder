import { expect, test } from '@playwright/test';
import { authenticate, liveRuntime, matchRuntime, type AuthEnv } from '../src/edge/runtime';
import { authorizedRequest, stagingSession } from '../src/edge/accounts';

const studio = 'https://studio.example.test';
const delivery = 'https://sites.example.test';
const binding = (handle: (req: Request) => Promise<Response>) => ({ fetch: handle } as NonNullable<AuthEnv['HWS_AUTH']>);
const configured: AuthEnv = { HWS_RUNTIME: 'authenticated', HWS_STUDIO_ORIGIN: studio, HWS_PUBLIC_ORIGIN: delivery, HWS_AUTH: binding(async () => Response.json({ workspaceId: 'org_001', role: 'editor' })) };

test('Access : seul le service privé reçoit la preuve et le contexte reste obligatoire pour écrire',async()=>{
  const contextId='c'.repeat(43),workspaceId='access_'+'a'.repeat(43);
  const env={HWS_AUTH:binding(async req=>{
    expect(req.url).toBe('https://hws-auth.internal/session');
    expect([...req.headers.keys()]).toEqual(['cf-access-jwt-assertion']);
    return Response.json({workspaceId,contextId,email:'a@example.test'});
  })};
  const headers={'Cf-Access-Jwt-Assertion':'fiction','Cf-Access-Authenticated-User-Email':'b@example.test',
    Cookie:'fiction',Authorization:'fiction','X-HWS-Trusted-Workspace':'forged'};
  const req=new Request(studio+'/api/projects',{method:'POST',headers});
  const {identity,profile}=await stagingSession(req,env);
  expect(profile.email).toBe('a@example.test');
  expect(()=>authorizedRequest(req,identity,true)).toThrow(/session/);
  req.headers.set('X-HWS-Context',contextId);
  const trusted=authorizedRequest(req,identity,true);
  expect(trusted.headers.get('X-HWS-Trusted-Workspace')).toBe(workspaceId);
  for(const key of ['Cookie','Authorization','Cf-Access-Jwt-Assertion','Cf-Access-Authenticated-User-Email'])expect(trusted.headers.has(key)).toBe(false);
  await expect(stagingSession(new Request(studio),env)).rejects.toMatchObject({status:403});
  await expect(stagingSession(new Request(studio,{headers}),{HWS_AUTH:binding(async()=>new Response(null,{status:403}))})).rejects.toMatchObject({status:403});
});

test('Studio provisoire : origine exacte, identité obligatoire et aucune origine de diffusion',()=>{
  const origin='https://hws-site-builder-staging.validation.workers.dev';
  const env={...configured,HWS_STUDIO_ONLY:'1',HWS_ACCOUNTS:'1',HWS_STUDIO_ORIGIN:origin,HWS_PUBLIC_ORIGIN:undefined};
  expect(matchRuntime(new URL(origin),env)).toBe('studio');
  expect(matchRuntime(new URL(delivery),env)).toBe('closed');
  expect(matchRuntime(new URL(origin.replace('validation','another')),env)).toBe('closed');
  for(const override of [{HWS_AUTH:undefined},{HWS_ACCOUNTS:'0'},{HWS_PUBLIC_ORIGIN:delivery},{DEMO_MODE:'1'},{HWS_STUDIO_ORIGIN:studio}])
    expect(liveRuntime({...env,...override})).toBeNull();
});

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
