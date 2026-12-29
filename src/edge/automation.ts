/// <reference types="@cloudflare/workers-types" />
import { z } from 'zod';
import {abortDecision,conversationCursor,conversationPage,retryCompilation,retryInference,sourceChange,deferPrompt,followDecision,repairRequest} from '../site/automation';
import {replicatedPage} from './conversations';
import { automationFile, automationPrompt, automationReceipt, automationSnapshot, automationTree, permissionDecision, permissionIdPattern, runtimeCapabilities, workspacePath, type AutomationPrompt } from '../site/automation';
import { HttpError, imageType, json, readBytes, readJson, tokenPattern } from './http';

export type AutomationEnv = {
  HWS_REPO_SYNC?:string;
  HWS_DEMO_PROJECT?:string;
  HWS_AGENT_POOL?:string;
  [binding:`HWS_POOL_${string}`]:Pick<Fetcher,'fetch'>|undefined;
  HWS_CONVERSATIONS?:D1Database;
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
// Select only at provisioning time. The directory saves the result alongside
// the project; a pool resize must never fork a conversation onto another runner.
export function placementFor(env:AutomationEnv,siteId:string) {
  if(!env.HWS_AGENT_POOL)return undefined;
  const names=env.HWS_AGENT_POOL.split(',');
  if(!env.HWS_AGENT||names.length>16||names.some(name=>!/^HWS_POOL_[A-Z0-9_]{1,64}$/.test(name)))throw unavailable();
  const index=Number.parseInt(siteId.slice(0,8),16)%names.length;
  return names[index];
}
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
  constructor(private readonly env: AutomationEnv, private readonly scope: string,private readonly placement?:string) {}

  private async request(path: string, method = 'GET', body?: unknown): Promise<Response> {
    const { env } = this;
    if(this.placement&&!/^HWS_POOL_[A-Z0-9_]{1,64}$/.test(this.placement))throw unavailable();
    const service=this.placement?env[this.placement as `HWS_POOL_${string}`]:env.HWS_AGENT;
    if(this.placement&&!service)throw unavailable();
    const local = env.DEMO_MODE === '1' && env.HWS_RUNTIME !== 'authenticated' ? localAgentOrigin(env.HWS_AGENT_LOCAL_ORIGIN) : null;
    const localToken = env.HWS_AGENT_LOCAL_TOKEN?.trim();
    if (!service && (!local || !localToken || localToken.length < 24)) throw unavailable();
    // Construct an allowlisted RPC request, never pass browser headers/cookies through.
    const request = new Request(`${service ? 'https://hws-agent.internal' : local}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { Accept:'application/json', 'X-HWS-Agent-Scope': this.scope,
        ...(!service ? { Authorization: `Bearer ${localToken}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let result: Response;
    try { result = await (service ? service.fetch(request) : fetch(request)); }
    catch { throw unavailable(); }
    if (!result.ok) {
      await result.body?.cancel().catch(() => undefined);
      if (result.status === 404) throw new HttpError(404, 'Ressource introuvable dans ce workspace.');
      if (result.status === 401||result.status===403)throw new HttpError(403,'Accès au projet refusé.');
      if(path.endsWith('/retry')&&result.status===409)throw new HttpError(409,'Le projet a changé ou la demande a déjà été relancée.');
      if(path.endsWith('/sources')) {
        if(result.status===409)throw new HttpError(409,'Le projet a changé ou une tâche est en cours. Copiez vos modifications avant de rouvrir le fichier.');
        if(result.status===413)throw new HttpError(413,'Le projet dépasse la limite de 2 Mo de sources.');
        if(result.status===422)throw new HttpError(422,'Ce fichier ne peut pas être enregistré. Vérifiez le contenu et la taille.');
      }
      if (path.endsWith('/image')&&result.status===409)throw new HttpError(409,'Un fichier porte déjà ce nom ou une tâche est en cours. Aucun fichier remplacé.');
      if (result.status===413)throw new HttpError(413,'Limite atteinte : 4 Mo par image et 12 Mo d’images par projet.');
      if (result.status===415)throw new HttpError(415,'Image illisible ou trop grande. Choisissez un JPEG, PNG ou WebP non animé.');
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

  async capabilities(){return this.publicCatalog('/v1/capabilities');}
  private async publicCatalog(path:string){
    const catalog=await this.call(path,runtimeCapabilities);
    return {...catalog,models:catalog.models.map(({contextTokens:_,outputTokens:__,...m})=>m)};
  }
  snapshot(id:string) { return this.call(`/v1/workspaces/${id}`,automationSnapshot); }
  syncRelease(id:string,rid:string,operation:string) {
    return this.call(`/v1/workspaces/${id}/sync-release`,z.strictObject({done:z.boolean()}),'POST',{rid,operation});
  }
  async artifact(id:string,rid:string) {
    const result=await this.request(`/v1/workspaces/${id}/artifacts/${rid}`);
    if(result.headers.get('content-type')!=='application/octet-stream') throw new HttpError(502,'Format de version invalide.');
    return readBytes(result,12_400_000);
  }
  async create(id: string, name: string, input: AutomationPrompt, historical=false) {
    return this.call(`/v1/workspaces/${id}`, automationReceipt, 'PUT', { name, ...input,...(historical?{historical:true}:{}) });
  }

  async workspace(request: Request, id: string, name: string, path: string) {
    const endpoint = `/v1/workspaces/${id}`;
    if(request.method==='GET'&&path==='/automation/changes'){
      const since=z.uuid().parse(new URL(request.url).searchParams.get('since'));
      return json(await this.call(`${endpoint}/changes?since=${since}`,z.strictObject({changed:z.boolean()})));
    }
    const url = new URL(request.url);
    if (request.method === 'GET' && path === '/automation') {
      const snapshot = await this.call(endpoint, automationSnapshot);
      const preview=approvedPreview(this.env,url.origin,snapshot.preview);
      const local=this.env.DEMO_MODE==='1'&&this.env.HWS_RUNTIME!=='authenticated';
      return json({ ...snapshot, name, preview:browserPreview(preview,request.headers.get('User-Agent')??'',local&&!!snapshot.selected) });
    }
    if (request.method === 'GET' && path === '/automation/capabilities') return json(await this.publicCatalog(`${endpoint}/capabilities`));
    if(request.method==='GET'&&path==='/automation/conversation') {
      const before=url.searchParams.has('before')?conversationCursor.parse(url.searchParams.get('before')):Number.MAX_SAFE_INTEGER;
      try {
        return json(await this.call(`${endpoint}/conversation?before=${before}`,conversationPage));
      } catch(error) {
        // Only the directory-authorized scope and site are used; never fall
        // back on authorization/validation errors or a missing site.
        if(!(error instanceof HttpError)||error.status!==503||!this.env.HWS_CONVERSATIONS)throw error;
        const copy=await replicatedPage(this.env.HWS_CONVERSATIONS,this.scope,id,before).catch(()=>null);
        if(!copy?.messages.length)throw error;
        return json(copy);
      }
    }
    if(path==='/automation/image') {
      const target=url.searchParams.get('path')??'';
      if(!workspacePath(target)||target.length>220||!/\.(?:jpe?g|png|webp)$/i.test(target))throw new HttpError(422,'Chemin d’image invalide.');
      if(request.method==='POST') {
        const bytes=await readBytes(request,4000000);
        const type=imageType(bytes);
        if(!type||request.headers.get('Content-Type')!==type)throw new HttpError(415,'Choisissez une image JPEG, PNG ou WebP valide.');
        let raw='';
        for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
        return json(await this.call(`${endpoint}/image`,automationReceipt,'POST',{path:target,type,data:btoa(raw)}));
      }
      if(request.method==='GET') {
        const image=await this.request(`${endpoint}/image?${new URLSearchParams({path:target})}`);
        const bytes=await readBytes(image,4000000);
        const type=imageType(bytes);
        if(!type)throw new HttpError(502,'Image non valide.');
        return new Response(bytes,{headers:{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}});
      }
    }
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
    if(request.method==='POST'&&path==='/automation/sources') {
      const change=sourceChange.parse(await readJson(request,550000));
      return json(await this.call(`${endpoint}/sources`,automationReceipt,'POST',change),202);
    }
    if(request.method==='POST'&&path==='/automation/retry') {
      const input=retryInference.parse(await readJson(request,512));
      return json(await this.call(`${endpoint}/retry`,automationReceipt,'POST',input),202);
    }
    if(request.method==='POST'&&path==='/automation/repair')return json(await this.call(`${endpoint}/repair`,automationReceipt,'POST',repairRequest.parse(await readJson(request,2048))),202);
    if(request.method==='POST'&&(path==='/automation/defer'||path==='/automation/follow')){
      const owner=request.headers.get('X-HWS-Trusted-Role')==='owner';
      const context=request.headers.get('X-HWS-Trusted-Context');
      if(!context||!['owner','editor'].includes(request.headers.get('X-HWS-Trusted-Role')??''))throw new HttpError(403,'Collaboration non autorisée.');
      const op=path.split('/').at(-1);
      const data=(op==='defer'?deferPrompt:followDecision).parse(await readJson(request,96000));
      return json(await this.call(`${endpoint}/${op}`,automationReceipt,'POST',{...data,context,owner}),202);
    }
    if (request.method === 'POST' && path === '/automation/prompts') {
      const input = automationPrompt.parse(await readJson(request, 96_000));
      return json(await this.call(`${endpoint}/prompts`, automationReceipt, 'POST', input), 202);
    }
    if (request.method === 'POST' && path === '/automation/abort') return json(await this.call(`${endpoint}/abort`, automationReceipt, 'POST',abortDecision.parse(await readJson(request,512))));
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
