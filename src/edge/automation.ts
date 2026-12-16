/// <reference types="@cloudflare/workers-types" />
import type { z } from 'zod';
import {retryCompilation} from '../site/automation';
import { automationFile, automationPrompt, automationReceipt, automationSnapshot, automationTree, permissionDecision, permissionIdPattern, runtimeCapabilities, workspacePath, type AutomationPrompt } from '../site/automation';
import { HttpError, json, readBytes, readJson, tokenPattern } from './http';

export type AutomationEnv = {
  HWS_AGENT?: Pick<Fetcher, 'fetch'>;
  HWS_AGENT_LOCAL_ORIGIN?: string;
  HWS_AGENT_LOCAL_TOKEN?: string;
  HWS_AGENT_PREVIEW_ORIGINS?: string;
  HWS_AGENT_DELIVERY_ZONE?: string;
  DEMO_MODE?: string;
  HWS_RUNTIME?: string;
  HWS_PUBLIC_ORIGIN?: string;
};

const timeout = 30_000; // cold discovery may need several pages of provider metadata
const unavailable = () => new HttpError(503, 'Le service d’agents n’est pas connecté ou ne répond pas. Aucun moteur de substitution n’a été lancé.');
function localAgentOrigin(raw?: string) {
  try {
    const url = new URL(raw ?? '');
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.href === `${url.origin}/` ? url.origin : null;
  } catch { return null; }
}

/** Display only operator-approved preview origins, separate from the Studio and delivery host. */
export function approvedPreview(env: AutomationEnv, studioOrigin: string, value?: string) {
  if (!value) return undefined;
  try {
    const preview = new URL(value);
    const studio = new URL(studioOrigin);
    const local = env.DEMO_MODE === '1' && env.HWS_RUNTIME !== 'authenticated';
    if (local && studio.hostname==='127.0.0.1' && /^[a-f0-9]{48}\.localhost$/.test(preview.hostname) && !preview.username && !preview.password &&
      env.HWS_AGENT_PREVIEW_ORIGINS?.split(',').includes(`http://localhost:${preview.port}`) && preview.protocol==='http:') return preview.href;
    if (!env.HWS_AGENT_PREVIEW_ORIGINS?.split(',').map(item => item.trim()).includes(preview.origin) || preview.username || preview.password || preview.hostname === studio.hostname || preview.origin === env.HWS_PUBLIC_ORIGIN) return undefined;
    if (preview.protocol !== 'https:' && !(local && preview.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(preview.hostname))) return undefined;
    return preview.href;
  } catch { return undefined; }
}

export function browserPreview(value:string|undefined, userAgent:string, compiled:boolean) {
  if(!value || !compiled || !/AppleWebKit/i.test(userAgent) || /Chrom(?:e|ium)\//i.test(userAgent))return value;
  const url=new URL(value);
  const host=url.hostname.match(/^([a-f0-9]{48})\.localhost$/);
  if(!host || url.protocol!=='http:' || url.pathname!=='/' || url.search || url.hash) return value;
  return `http://localhost:${url.port}/__hws_preview/${host[1]}/`;
}

export class AgentRuntime {
  constructor(private readonly env: AutomationEnv, private readonly scope: string) {}

  private async request(path: string, method = 'GET', body?: unknown): Promise<Response> {
    const { env } = this;
    const local = env.DEMO_MODE === '1' && env.HWS_RUNTIME !== 'authenticated' ? localAgentOrigin(env.HWS_AGENT_LOCAL_ORIGIN) : null;
    const localToken = env.HWS_AGENT_LOCAL_TOKEN?.trim();
    if (!env.HWS_AGENT && (!local || !localToken || localToken.length < 24)) throw unavailable();
    // Construct an allowlisted RPC request, never pass browser headers/cookies through.
    const request = new Request(`${env.HWS_AGENT ? 'https://hws-agent.internal' : local}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { Accept:'application/json', 'X-HWS-Agent-Scope': this.scope,
        ...(!env.HWS_AGENT ? { Authorization: `Bearer ${localToken}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let result: Response;
    try { result = await (env.HWS_AGENT ? env.HWS_AGENT.fetch(request) : fetch(request)); }
    catch { throw unavailable(); }
    if (!result.ok) {
      await result.body?.cancel().catch(() => undefined);
      if (result.status === 404) throw new HttpError(404, 'Ressource introuvable dans ce workspace.');
      if (result.status === 409) throw new HttpError(409, 'Une demande est déjà en cours, ou sa réception n’a pas pu être vérifiée. Consultez l’activité avant de renvoyer.');
      if (result.status === 422) throw new HttpError(422, 'Cette demande ou ce modèle n’est pas accepté par le runtime.');
      if (result.status === 429) throw new HttpError(429, 'Le runtime est momentanément à sa limite de capacité.');
      throw unavailable();
    }
    return result;
  }
  private async call<T>(path: string, schema: z.ZodType<T>, method = 'GET', body?: unknown): Promise<T> {
    const result=await this.request(path,method,body);
    try {
      const value = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(await readBytes(result, 1_200_000)));
      return schema.parse(value);
    } catch { throw new HttpError(502, 'Le runtime a renvoyé une réponse inexploitable.'); }
  }

  capabilities() { return this.call('/v1/capabilities', runtimeCapabilities); }
  snapshot(id:string) { return this.call(`/v1/workspaces/${id}`,automationSnapshot); }
  async artifact(id:string,rid:string) {
    const result=await this.request(`/v1/workspaces/${id}/artifacts/${rid}`);
    if(result.headers.get('content-type')!=='application/octet-stream') throw new HttpError(502,'Format de version invalide.');
    return readBytes(result,12_400_000);
  }
  create(id: string, name: string, input: AutomationPrompt) { return this.call(`/v1/workspaces/${id}`, automationReceipt, 'PUT', { name, ...input }); }

  async workspace(request: Request, id: string, name: string, path: string) {
    const endpoint = `/v1/workspaces/${id}`;
    const url = new URL(request.url);
    if (request.method === 'GET' && path === '/automation') {
      const snapshot = await this.call(endpoint, automationSnapshot);
      const preview=approvedPreview(this.env,url.origin,snapshot.preview);
      const local=this.env.DEMO_MODE==='1'&&this.env.HWS_RUNTIME!=='authenticated';
      return json({ ...snapshot, name, preview:browserPreview(preview,request.headers.get('User-Agent')??'',local&&!!snapshot.selected) });
    }
    if (request.method === 'GET' && path === '/automation/capabilities') return json(await this.call(`${endpoint}/capabilities`, runtimeCapabilities));
    const proof=path.match(new RegExp(`^/automation/proofs/(${tokenPattern})/(390|1440)$`));
    if (request.method==='GET' && proof) {
      const result=await this.request(`${endpoint}/proofs/${proof[1]}/${proof[2]}`);
      const data=await readBytes(result,1_400_000);
      if(data[0]!==255||data[1]!==216||data[2]!==255||data.at(-2)!==255||data.at(-1)!==217) throw new HttpError(502,'Capture non valide.');
      return new Response(data,{headers:{'Content-Type':'image/jpeg','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}});
    }
    if (request.method === 'GET' && (path === '/automation/tree' || path === '/automation/file')) {
      const tree = path.endsWith('/tree');
      const source = url.searchParams.get('path') ?? '';
      if (!workspacePath(source, tree)) throw new HttpError(422, 'Chemin invalide pour cet espace de travail.');
      const route = `${endpoint}/${tree ? 'tree' : 'file'}?${new URLSearchParams({ path: source })}`;
      if (tree) {
        const listing = await this.call(route, automationTree);
        const prefix = source ? `${source}/` : '';
        return json({ ...listing, entries: listing.entries.filter(row => row.path.startsWith(prefix) && !!row.path.slice(prefix.length) && !row.path.slice(prefix.length).includes('/')) });
      }
      const file = await this.call(route, automationFile);
      if (file.path !== source) throw new HttpError(502, 'Le fichier renvoyé n’est pas celui demandé.');
      return json(file);
    }
    if (request.method === 'POST' && path === '/automation/prompts') {
      const input = automationPrompt.parse(await readJson(request, 96_000));
      return json(await this.call(`${endpoint}/prompts`, automationReceipt, 'POST', input), 202);
    }
    if (request.method === 'POST' && path === '/automation/abort') return json(await this.call(`${endpoint}/abort`, automationReceipt, 'POST', {}));
    if (request.method==='POST' && path==='/automation/rebuild') return json(await this.call(`${endpoint}/rebuild`,automationReceipt,'POST',retryCompilation.parse(await readJson(request,2048))),202);
    if (request.method === 'POST' && path === '/automation/server/stop') return json(await this.call(`${endpoint}/server/stop`, automationReceipt, 'POST', {}));
    const key = path.startsWith('/automation/permissions/') ? path.slice('/automation/permissions/'.length) : '';
    if (request.method === 'POST' && permissionIdPattern.test(key)) {
      const input = permissionDecision.parse(await readJson(request, 1024));
      return json(await this.call(`${endpoint}/permissions/${key}`, automationReceipt, 'POST', input));
    }
    throw new HttpError(404, 'Route indisponible dans un projet d’agents.');
  }
}
