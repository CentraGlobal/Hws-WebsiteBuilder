/// <reference types="@cloudflare/workers-types" />
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { z } from 'zod';
import { locales, siteSchema, startSite, type Draft } from '../site/document';
import { createGeneratedProject, createProject, type ProjectInput, type ProjectCard, type ProjectSummary } from '../site/projects';
import { isPending, type PublishJob } from '../site/publishing';
import { maxProjectMedia, type MediaAsset } from '../site/media';
import { ChatRoutes, isChatRoute, type ChatEnv } from './chat';
import { HttpError, json, readJson, tokenPattern } from './http';
import { readImageUpload } from './image-formats';
import { recordRequest } from './observability';
import { currentPublication, draftMedia, draftMediaPrefix, draftVariant, inspectHtml, publish, renderPublished, unpublish } from './publication';
import { getVersions, restoreVersion, saveVersion } from './versions';
import { authenticate, liveRuntime, matchRuntime, type AuthEnv } from './runtime';
import {accountRoute,authorizedRequest,identityService,stagingSession} from './accounts';
import { addTopup, commerceMode, debit, developmentProjectLimit, getSubscription, revokeTopup, settle, status, updateSubscription, wallet, type SubscriptionState } from './commerce';
import { signedEvent, stripeAction, stripeConfig, StripeClient, type StripeEnv } from './stripe';
import { chargeIds, type Charge, type CommerceSummary } from '../site/commerce';
import {chargeRequest,finishRequest,hold,complete,parsePolicy} from './metering';
import {eventSchema,intervene,overview,recordEvent,suspended,workspace as workspaceKey,type OpsEnv} from './operations';
import {acceptsHost,manageDomain,mappedHost} from './domains';
import type {Domain} from '../site/domains';
import { FileRoutes, isFilesRoute } from './files';
import { reviewRelease } from './review';
import { BuildRunner, buildCatalog, buildKey, buildPending, buildingModel, queuedBuild } from './build';
import { VisionEditor } from './vision';
import { renderThumbnail } from './thumbnail';
import type { ImageProfile } from '../site/media';
import { automationProject, automationPrompt, publicationDecision, type AutomationAvailability, type AutomationCard, type ProjectKind } from '../site/automation';
import { changeHosting, deliverSite, hostingStatus } from './hosting';
import { Deployments } from './deployment';
import {demoKey,demoOrigin,demoRequest} from './demo-site';
import { requestFingerprint } from '../site/agent';
import { AgentRuntime, placementFor, type AutomationEnv } from './automation';
import {storeMessages} from './conversations';

type JobMessage = { object: string; job: string };
const jobMessage = z.strictObject({ object: z.string().regex(/^[a-f0-9]{64}$/), job: z.uuid() });
type StoredJob = { status: PublishJob; snapshot: Draft; origin: string; deliveries: number };
type Env = ChatEnv & AuthEnv & StripeEnv & AutomationEnv & OpsEnv & { ASSETS: Fetcher; WORKSPACES: DurableObjectNamespace<Workspace>; PROJECT_DIRECTORIES: DurableObjectNamespace<ProjectDirectory>; DRAFT_FILES: R2Bucket; PUBLIC_FILES: R2Bucket; PUBLISH_QUEUE: Queue<JobMessage>; HWS_COMMERCE?: string; HWS_LOCAL_MULTISITE?: string; HWS_TEST_PROJECTS?: string; HWS_TEST_LEGACY_AI?: string };
const sessionToken = new RegExp(`(?:^|;\\s*)hws_local=(${tokenPattern})(?:;|$)`);
const mediaRoute = new RegExp(`^/api/media/(${tokenPattern})(?:/(480))?$`);
const revision = z.number().int().nonnegative();
const projectApi = new RegExp(`^/api/projects/(${tokenPattern})(/.*)?$`);
const deliveryHost = new RegExp(`^(${tokenPattern})\\.(.+)$`);
function channelOrigin(env:Env,id:string,host:string,zone:string,port=''){
  if(zone==='localhost')return `http://${host}.localhost:${port}`;
  if(host===demoKey(id)){
    if(env.HWS_DEMO_PROJECT!==id)throw new HttpError(403,'Adresse de démonstration désactivée.');
    return demoOrigin;
  }
  return `https://${host}.${zone}`;
}
function deliveryZone(env:Env) {
  if(env.HWS_STUDIO_ONLY==='1')return;
  if(env.DEMO_MODE==='1' && env.HWS_RUNTIME!=='authenticated') return 'localhost';
  const live=liveRuntime(env),zone=env.HWS_AGENT_DELIVERY_ZONE;
  if(!live?.published||!zone||!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(zone)) return;
  if([live.studio,live.published].some(origin=>new URL(origin).hostname===zone||new URL(origin).hostname.endsWith('.'+zone))) return;
  return zone;
}
const editorRoute = new RegExp(`^/editor/(${tokenPattern})/?$`);
const publicPath = (id: string, env: Env) => `${liveRuntime(env)?.published ?? ''}/s/${id}/`;
const testProjects = (env: Env) => env.DEMO_MODE === '1' && env.HWS_RUNTIME !== 'authenticated' && env.HWS_TEST_PROJECTS === '1';
const legacyAiFixture = (env: Env) => testProjects(env) && env.HWS_TEST_LEGACY_AI === '1';
const historicAgentMutation = (method: string, path: string) => !['GET', 'HEAD'].includes(method) &&
  (path === '/api/build/retry' || path === '/api/vision' || path === '/api/files/agent' || isChatRoute(path));
const errorResponse = (error: unknown) => {
  if (error instanceof HttpError) return json({ error: error.message }, error.status);
  if (error instanceof z.ZodError) return json({ error: error.issues[0]?.message || 'Données invalides.' }, 422);
  console.error('builder_request_failed', error instanceof Error ? error.name : 'Unknown');
  return json({ error: 'Une erreur est survenue. Réessayez.' }, 500);
};

export class Workspace extends DurableObject<Env> {
  private owner() {
    const owner = this.ctx.storage.kv.get<string>('commerce:directory');
    if (!owner) throw new HttpError(503, 'Espace de facturation indisponible.');
    return this.env.PROJECT_DIRECTORIES.get(this.env.PROJECT_DIRECTORIES.idFromString(owner));
  }
  private meter = {
    reserve: async (id: string, model: string, cost: number) => {
      if (!commerceMode(this.env)) return false;
      const result = await this.owner().reserve(id, model, cost);
      if (result) throw new HttpError(result.status, result.message);
      return true;
    },
    settle: async (id: string, success: boolean) => { if (commerceMode(this.env)) await this.owner().finalize(id, success); },
  };
  private files = new FileRoutes(this.ctx.storage, this.env, this.meter);
  private chat = new ChatRoutes(this.ctx.storage, this.env, this.meter, (revision, edits, title) => this.files.recordProposal(revision, edits, title));
  private build = new BuildRunner(this.ctx.storage, this.env, this.meter);
  private vision = new VisionEditor(this.env, this.meter, () => this.getDraft(), (version, document) => this.files.stageVisual(version, document));
  private publishing = false;
  private takingOffline = false;
  private uploading = false;

  async setup(input: ProjectInput, directory?: string) {
    const kv = this.ctx.storage.kv;
    if ('model' in input && !kv.get('draft')) {
      if (!legacyAiFixture(this.env)) throw new HttpError(410, 'L’ancien moteur IA est retiré. Utilisez le terminal de l’agent.');
      const first = queuedBuild(input, (await buildCatalog(this.env)).models.find(item => item.id === input.model)?.label ?? input.model);
      await this.ctx.storage.transaction(async tx => {
        if (await tx.get('draft')) return;
        if (directory) await tx.put('commerce:directory', directory);
        await tx.put<Draft>('draft', { document: startSite({ name: input.name, layout: 'blank' }), revision: 0 });
        await tx.put('public-site-id', crypto.randomUUID());
        await tx.put('updated-at', new Date().toISOString());
        await tx.put(buildKey, first);
        await tx.setAlarm(Date.now() + 25);
      });
      return;
    }
    this.ctx.storage.transactionSync(() => {
      if (directory && !kv.get('commerce:directory')) kv.put('commerce:directory', directory);
      if (kv.get('draft')) return;
      if ('model' in input) return;
      kv.put<Draft>('draft', { document: startSite(input), revision: 0 });
      kv.put('public-site-id', crypto.randomUUID());
      kv.put('updated-at', new Date().toISOString());
    });
  }

  async summary(): Promise<ProjectSummary | null> {
    const kv = this.ctx.storage.kv;
    const draft = kv.get<Draft>('draft');
    const id = kv.get<string>('public-site-id');
    if (!draft || !id) return null;
    return { name: draft.document.name, sitePath: publicPath(id, this.env), revision: draft.revision,
      updatedAt: kv.get<string>('updated-at') ?? new Date(0).toISOString(), job: kv.get<StoredJob>('publication-job')?.status ?? null, build: this.build.record?.status ?? null,
      published: await currentPublication(this.env.PUBLIC_FILES, id) };
  }

  async thumbnail(project: string): Promise<Response> {
    try {
      if (legacyAiFixture(this.env) && this.build.blocked) throw new HttpError(409, 'Le site doit être généré avant d’afficher son aperçu.');
      const { document } = this.getDraft();
      const image = document.pages[0].sections[0].image;
      let small = false;
      if (image) {
        const id = this.ctx.storage.kv.get<string>('public-site-id');
        const item = id && await this.env.DRAFT_FILES.head(draftMedia(id, image));
        if (!item) throw new HttpError(404, 'Image d’aperçu introuvable.');
        const profile: ImageProfile | undefined = item.customMetadata?.profile && JSON.parse(item.customMetadata.profile);
        small = profile?.variants.includes(480) === true;
      }
      return json({ html: renderThumbnail(document, id => `/api/projects/${project}/media/${id}${small && image === id ? '/480' : ''}`) });
    } catch (error) { return errorResponse(error); }
  }

  async alarm() {
    const generated = this.build.record;
    if (legacyAiFixture(this.env) && generated && buildPending(generated.status.state)) { await this.build.alarm(); return; }
    const store = this.ctx.storage.kv;
    const job = store.get<StoredJob>('publication-job');
    if (!job || !isPending(job.status)) return;
    if (job.deliveries >= 3 && !this.publishing) {
      await this.exhaustPublication(job.status.id);
      return;
    }
    // Persist the watchdog before dispatch. The consumer is idempotent if delivery is repeated.
    await this.ctx.storage.setAlarm(Date.now() + 90_000);
    const latest = store.get<StoredJob>('publication-job');
    if (!latest || latest.status.id !== job.status.id || !isPending(latest.status) || this.publishing) return;
    store.put('publication-job', { ...latest, deliveries: latest.deliveries + 1 });
    try { await this.env.PUBLISH_QUEUE.send({ object: this.ctx.id.toString(), job: latest.status.id }); }
    catch {
      const current = store.get<StoredJob>('publication-job');
      if (current?.status.id === latest.status.id && isPending(current.status)) await this.ctx.storage.setAlarm(Date.now() + 5_000);
    }
  }

  private failPublication(id: string, message: string) {
    const store = this.ctx.storage.kv;
    const job = store.get<StoredJob>('publication-job');
    if (!job || job.status.id !== id || !isPending(job.status)) return;
    store.put('publication-job', { ...job, status: { ...job.status, state: 'failed', error: message } });
    console.warn({ event: 'hws_publication_failed', attempts: job.deliveries });
  }

  async exhaustPublication(id: string) {
    const store = this.ctx.storage.kv;
    const job = store.get<StoredJob>('publication-job');
    if (!job || job.status.id !== id || !isPending(job.status)) return;
    if (this.publishing) throw new Error('Publication already running');
    const site = store.get<string>('public-site-id');
    const head = site && await currentPublication(this.env.PUBLIC_FILES, site);
    // The head might have been committed just before the compiling instance stopped.
    const current = store.get<StoredJob>('publication-job');
    if (!current || current.status.id !== id || !isPending(current.status)) return;
    if (this.publishing) throw new Error('Publication already running');
    if (head && head.release === id) store.put('publication-job', { ...current, status: { ...current.status, state: 'published', publication: head } });
    else this.failPublication(id, 'La compilation a échoué plusieurs fois. Réessayez.');
  }

  async compilePublication(id: string) {
    const store = this.ctx.storage.kv;
    const job = store.get<StoredJob>('publication-job');
    if (!job || job.status.id !== id || !isPending(job.status)) return;
    if (this.publishing) throw new Error('Publication already running');
    const site = store.get<string>('public-site-id');
    if (!site) throw new Error('Publication site is missing');
    this.publishing = true;
    const started = performance.now();
    store.put('publication-job', { ...job, status: { ...job.status, state: 'running' } });
    try {
      const invoiceAccount = commerceMode(this.env) ? store.get<string>('commerce:directory') : undefined;
      const publication = await publish(this.env.PUBLIC_FILES, this.env.DRAFT_FILES, site, job.snapshot, job.origin, id, invoiceAccount);
      store.put('publication-job', { ...job, status: { ...job.status, state: 'published', publication } });
      console.info({ event: 'hws_publication_ready', duration_ms: Math.round(performance.now() - started), queue_to_live_ms: Date.now() - Date.parse(job.status.queuedAt) });
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 422) throw error;
      this.failPublication(id, error.message);
    } finally { this.publishing = false; }
  }
  private getDraft(): Draft {
    const draft = this.ctx.storage.kv.get<Draft>('draft');
    if (!draft) throw new HttpError(404, 'Projet introuvable.');
    return draft;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const store = this.ctx.storage.kv;
    try {
      const draft = this.getDraft();
      if (!legacyAiFixture(this.env) && historicAgentMutation(request.method, url.pathname)) {
        throw new HttpError(410, 'L’ancien moteur IA est retiré. Les conversations restent consultables dans le Studio.');
      }
      if (url.pathname === '/api/build' && request.method === 'GET') return json({ build: this.build.record?.status ?? null });
      if (url.pathname === '/api/build/retry' && request.method === 'POST') return json({ build: await this.build.retry() }, 202);
      if (legacyAiFixture(this.env) && this.build.blocked && url.pathname !== '/api/workspace' && url.pathname !== '/api/assistant/models') throw new HttpError(409, 'Le site doit être généré avant de modifier, d’exporter ou de publier ce projet.');
      if (url.pathname === '/api/vision' && request.method === 'POST') return await this.vision.propose(request);
      if (isChatRoute(url.pathname)) return await this.chat.route(request, url.pathname);
      const id = this.ctx.storage.transactionSync(() => {
        const existing = store.get<string>('public-site-id');
        if (existing) return existing;
        const siteId = crypto.randomUUID();
        store.put('public-site-id', siteId);
        return siteId;
      });
      if (isFilesRoute(url.pathname)) return await this.files.route(request, url, { bucket: this.env.DRAFT_FILES, siteId: id });
      if (url.pathname === '/api/workspace' && request.method === 'GET') {
        const build = this.build.record?.status ?? null;
        return json({ document: draft.document, revision: draft.revision, sitePath: publicPath(id, this.env), publicationJob: store.get<StoredJob>('publication-job')?.status ?? null, publication: await currentPublication(this.env.PUBLIC_FILES, id), build });
      }
      if (url.pathname === '/api/review' && request.method === 'GET') return json(await reviewRelease(draft, this.env.DRAFT_FILES, id));
      if (url.pathname === '/api/versions' && request.method === 'GET') return json({ versions: getVersions(store, draft), revision: draft.revision });
      if (url.pathname === '/api/versions' && request.method === 'POST') {
        const input = z.strictObject({ revision, from: revision }).parse(await readJson(request));
        return this.ctx.storage.transactionSync(() => {
          const latest = this.getDraft();
          if (latest.revision !== input.revision) throw new HttpError(409, 'Le brouillon a changé dans une autre session. Rechargez avant de restaurer.');
          return json(restoreVersion(store, latest, input.from));
        });
      }
      if (url.pathname === '/api/source' && request.method === 'GET') {
        const input = z.object({ page: z.uuid(), lang: z.enum(locales) }).parse(Object.fromEntries(url.searchParams));
        const page = draft.document.pages.find(item => item.id === input.page);
        if (!page) throw new HttpError(404, 'Cette page n’existe pas dans la dernière version enregistrée.');
        // Use a placeholder, not a credential-bearing link to a private media object.
        return json({ revision: draft.revision, html: inspectHtml(draft.document, page, input.lang, image => `./media/${image}`) });
      }
      if (url.pathname === '/api/draft' && request.method === 'PUT') {
        const input = z.strictObject({ revision, document: siteSchema }).parse(await readJson(request));
        return this.ctx.storage.transactionSync(() => {
          const latest = store.get<Draft>('draft')!;
          if (latest.revision !== input.revision) throw new HttpError(409, 'Le brouillon a changé dans une autre session. Rechargez avant d’enregistrer.');
          return json(saveVersion(store, latest, input.document));
        });
      }
      if (url.pathname === '/api/media' && request.method === 'POST') {
        if (this.uploading) throw new HttpError(429, 'Une image est déjà en cours d’importation pour ce projet.');
        const encodedName = request.headers.get('X-HWS-Media-Name');
        let name = '';
        try { name = decodeURIComponent(encodedName?.slice(0, 1600) ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100); } catch { /* optional name */ }
        this.uploading = true;
        try {
          const { bytes, type, profile, variants } = await readImageUpload(request);
          const entries = await this.env.DRAFT_FILES.list({ prefix: draftMediaPrefix(id), limit: maxProjectMedia });
          if (entries.truncated || entries.objects.length >= maxProjectMedia) throw new HttpError(422, `Ce projet a atteint la limite de ${maxProjectMedia} images.`);
          const image = crypto.randomUUID();
          for (const variant of variants ?? []) await this.env.DRAFT_FILES.put(draftVariant(id, image, variant.width), variant.bytes, { httpMetadata: { contentType: type } });
          await this.env.DRAFT_FILES.put(draftMedia(id, image), bytes, { httpMetadata: { contentType: type }, customMetadata: { name: name || 'Image importée', ...(profile ? { profile: JSON.stringify(profile) } : {}) } });
          return json({ image }, 201);
        } finally { this.uploading = false; }
      }
      if (url.pathname === '/api/media' && request.method === 'GET') {
        const prefix = draftMediaPrefix(id);
        const listing = await this.env.DRAFT_FILES.list({ prefix, limit: maxProjectMedia, include: ['customMetadata'] });
        const assets: MediaAsset[] = listing.objects.map(asset => ({ id: asset.key.slice(prefix.length), name: asset.customMetadata?.name ?? 'Image importée', bytes: asset.size, uploadedAt: asset.uploaded.toISOString() }));
        return json({ assets: assets.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)) });
      }
      const media = url.pathname.match(mediaRoute);
      if (media && request.method === 'GET') {
        const [, image, width] = media;
        const item = await this.env.DRAFT_FILES.get(width ? draftVariant(id, image, Number(width)) : draftMedia(id, image));
        if (!item) throw new HttpError(404, 'Image introuvable.');
        return new Response(item.body, { headers: { 'Content-Type': item.httpMetadata?.contentType ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
      }
      if (url.pathname === '/api/publish' && request.method === 'POST') {
        const input = z.strictObject({ revision }).parse(await readJson(request));
        const status = await this.ctx.storage.transaction(async tx => {
          const snapshot = (await tx.get<Draft>('draft'))!;
          const active = await tx.get<StoredJob>('publication-job');
          if (this.takingOffline) throw new HttpError(423, 'La mise hors ligne est en cours.');
          if (!snapshot || input.revision !== snapshot.revision) throw new HttpError(409, 'La version a changé. Rechargez le brouillon avant de publier.');
          if (isPending(active?.status)) {
            if (active!.status.revision !== input.revision) throw new HttpError(409, 'Une publication est déjà en cours dans cet espace.');
            return active!.status;
          }
          if (active?.status.state === 'published' && active.status.revision === input.revision) return active.status;
          const queued: PublishJob = { id: crypto.randomUUID(), revision: input.revision, state: 'queued', queuedAt: new Date().toISOString() };
          await tx.put<StoredJob>('publication-job', { status: queued, snapshot: { document: snapshot.document, revision: snapshot.revision }, origin: liveRuntime(this.env)?.published ?? url.origin, deliveries: 0 });
          await tx.setAlarm(Date.now() + 25);
          return queued;
        });
        return json(status, status.state === 'published' ? 200 : 202);
      }
      if (url.pathname === '/api/publication' && request.method === 'GET') return json(store.get<StoredJob>('publication-job')?.status ?? null);
      if (url.pathname === '/api/publication' && request.method === 'DELETE') {
        if (this.takingOffline || isPending(store.get<StoredJob>('publication-job')?.status)) throw new HttpError(423, 'Attendez la fin de la publication.');
        this.takingOffline = true;
        try {
          await unpublish(this.env.PUBLIC_FILES, id);
          store.delete('publication-job');
          return json({ offline: true });
        } finally { this.takingOffline = false; }
      }
      throw new HttpError(404, 'Route inconnue.');
    } catch (error) { return errorResponse(error); }
  }
}

type AutomationDirectory = AutomationCard & { requestId: string; fingerprint: string; placement?:string };
type DirectoryEntry = { id: string; archived: boolean } & ({ initial: ProjectInput; automation?: never } | { automation: AutomationDirectory; initial?: never });
type Intent = { charge: Charge; nonce: string; until: number; url?: string };
const availableProjectRoutes = new Set(['/workspace', '/draft', '/publish', '/publication', '/media', '/source', '/versions', '/review', '/build', '/build/retry', '/vision']);

export class ProjectDirectory extends DurableObject<Env> {
  private domainChanges=new Set<string>();
  acceptsDomain(project:string,host:string,proof:string,channel:string){
    const kv=this.ctx.storage.kv,site=kv.get<Domain>(`domain:${project}`);
    return site?.status==='active'&&site.host===host&&site.proof===proof&&kv.get(`channel:${project}`)===channel&&this.canDeliver()&&this.canShare(project);
  }
  private get deployments(){return new Deployments(this.ctx.storage);}
  private target(id:string){
    const store=this.ctx.storage.kv;
    const item=store.get<DirectoryEntry[]>('projects')?.find(p=>p.id===id);
    const host=store.get<string>(`channel:${id}`),zone=deliveryZone(this.env);
    if(!item?.automation||!host||!zone||zone==='localhost'||!this.env.PUBLIC_FILES)return;
    const scope=this.ctx.id.toString();
    if(host===demoKey(id)&&this.env.HWS_DEMO_PROJECT!==id)return;
    return {bucket:this.env.PUBLIC_FILES,channel:{project:id,scope,host,origin:channelOrigin(this.env,id,host,zone)},
      agent:new AgentRuntime(this.env,scope,item.automation.placement),
      authorized:()=>this.env.HWS_REPO_SYNC==='1'&&this.canDeliver()&&this.canShare(id)};
  }
  async alarm(){
    let project:string|undefined;
    await this.deployments.alarm(id=>{project=id;return this.target(id);});
    if(project&&this.env.HWS_SUPPORT){
      const job=this.ctx.storage.kv.get<{id:string;phase:string}>(`deploy:${project}`);
      if(job&&['failed','online'].includes(job.phase))await this.report({project,id:job.id,kind:job.phase==='online'?'online':'publication_failed'});
    }
  }
  supportSummary(){return overview(this.ctx.storage.kv,Date.now());}
  canCloseAccount(){
    const kv=this.ctx.storage.kv,sub=getSubscription(kv);
    return (!sub||sub.status==='ended')&&(kv.get<Intent>('commerce:intent:subscription')?.until??0)<Date.now()&&!(kv.get<DirectoryEntry[]>('projects')?.length);
  }
  supportAction(value:unknown){this.ctx.storage.transactionSync(()=>intervene(this.ctx.storage.kv,value,Date.now()));}
  async report(value:unknown){
    const event=eventSchema.parse(value),kv=this.ctx.storage.kv;
    if(!this.canShare(event.project))return false;
    if(!this.ctx.storage.transactionSync(()=>recordEvent(kv,event)))return true;
    const owner=kv.get<string>('ops:owner');
    if(owner&&this.env.HWS_SUPPORT){
      const type=event.kind==='ready'||event.kind==='online'?event.kind:'incident';
      const notify=this.env.HWS_SUPPORT;
      this.ctx.waitUntil(Promise.all((type==='incident'?[true,false]:[false]).map(async staff=>{
        if(!await notify.send(owner,type,staff).catch(()=>false))this.ctx.storage.transactionSync(()=>recordEvent(kv,{id:crypto.randomUUID(),project:event.project,kind:'email_failed'}));
      })));
    }
    return true;
  }
  canSync(project:string,rid:string,operation:string){
    return !!this.target(project)?.authorized()&&this.deployments.permits(project,rid,operation);
  }
  private stub(id: string) { return this.env.WORKSPACES.getByName(`${this.ctx.id.toString()}:${id}`); }
  private access(workspace?:string) {
    const access = status(this.ctx.storage.kv, commerceMode(this.env), Date.now());
    // The local builder can hold several private drafts without granting publication.
    if (this.env.DEMO_MODE === '1' && this.env.HWS_RUNTIME !== 'authenticated' &&
        this.env.HWS_LOCAL_MULTISITE === '1' && access.status === 'trial') {
      return { ...access, limit: developmentProjectLimit };
    }
    return access;
  }
  canDeliver(id?:string) {return !suspended(this.ctx.storage.kv)&&(!id||this.canShare(id))&&status(this.ctx.storage.kv, commerceMode(this.env), Date.now(), false).canPublish; }
  canShare(id:string){
    return !!this.ctx.storage.kv.get<DirectoryEntry[]>('projects')?.some(p=>p.id===id&&!p.archived);
  }
  private commercePending = false;
  private provisioning = new Set<string>();
  private get agentRuntime() { return new AgentRuntime(this.env, this.ctx.id.toString()); }
  canRunAgent(project:string) {
    const kv=this.ctx.storage.kv;
    return !suspended(kv)&&status(kv,commerceMode(this.env),Date.now(),false).canEdit &&
      !!kv.get<DirectoryEntry[]>('projects')?.some(p=>p.id===project&&!p.archived);
  }
  private billingNotification(kind:'billing'|'incident'){
    const service=this.env.HWS_SUPPORT,owner=this.ctx.storage.kv.get<string>('ops:owner');
    if(service&&owner)this.ctx.waitUntil(service.send(owner,kind,false).catch(()=>false));
  }
  private get legacyFixture() {
    return legacyAiFixture(this.env);
  }
  reserveStep(value:unknown){
    const request=chargeRequest.parse(value),policy=parsePolicy(this.env.HWS_METER_POLICY);
    if(!policy||this.env.HWS_STUDIO_ONLY==='1')return 'blocked';
    try{return this.ctx.storage.transactionSync(()=>{
      if(!this.canRunAgent(request.project))return 'blocked';
      return hold(this.ctx.storage.kv,policy,request,Date.now());
    });}catch(error){if(error instanceof HttpError&&error.status===402)return 'credits';throw error;}
  }
  finishStep(value:unknown){
    const request=finishRequest.parse(value);
    return this.ctx.storage.transactionSync(()=>{
      const kv=this.ctx.storage.kv,now=Date.now();
      const ok=complete(kv,request,now);
      return {ok,credits:wallet(kv,now).credits};
    });
  }
  reserve(id: string, model: string, cost: number) {
    try {
      this.ctx.storage.transactionSync(() => {
        if (!this.access().canEdit) throw new HttpError(402, 'L’offre ou l’essai n’est plus actif.');
        debit(this.ctx.storage.kv, id, cost, model, Date.now());
      });
      return null;
    } catch (error) {
      if (error instanceof HttpError) return { status: error.status, message: error.message };
      throw error;
    }
  }
  finalize(id: string, success: boolean) { this.ctx.storage.transactionSync(() => settle(this.ctx.storage.kv, id, success, Date.now())); }
  renew(sub: SubscriptionState) {
    const changed=this.ctx.storage.transactionSync(() => {
      const kv=this.ctx.storage.kv,previous=getSubscription(kv);
      if(!updateSubscription(kv,sub,Date.now()))return false;
      kv.delete('commerce:intent:subscription');
      return previous?.status!==sub.status||previous?.plan!==sub.plan||previous?.until!==sub.until;
    });
    if(changed)this.billingNotification(sub.status==='active'?'billing':'incident');
  }
  creditPack(id: string, customer: string, at: number) {
    const added=this.ctx.storage.transactionSync(() => {
      if(!addTopup(this.ctx.storage.kv,id,customer,at,Date.now()))return false;
      this.ctx.storage.kv.delete('commerce:intent:credits');return true;
    });
    if(added)this.billingNotification('billing');
  }
  removePack(id: string) { this.ctx.storage.transactionSync(() => revokeTopup(this.ctx.storage.kv, id)); }

  fetch(request: Request): Promise<Response> { return this.route(request).catch(errorResponse); }

  private async billingRoute(request: Request, workspace?: string, role?: string) {
    const url = new URL(request.url);
    const kv = this.ctx.storage.kv;
    const now = Date.now();
    const access = this.ctx.storage.transactionSync(() => this.access(workspace));
    const runtime = liveRuntime(this.env);
    const config = runtime && this.env.HWS_STUDIO_ONLY!=='1' && stripeConfig(this.env);
    const canManage = role === 'owner' && !!workspace;
    const customer = getSubscription(kv)?.customer;
    if (url.pathname === '/api/commerce' && request.method === 'GET') {
      const { credits } = wallet(kv, now);
      const enabled = !!config && canManage && !suspended(kv) ? chargeIds.filter(id => id === 'credits' ? access.status === 'active' && !!customer : access.status !== 'active' && access.status !== 'past_due') : [];
      return json({ ...access,...(suspended(kv)?{suspended:true,canPublish:false,canEdit:false}:{}),credits: commerceMode(this.env) ? credits : null, enabled, canManage, hasPortal: !!config && canManage && !!customer,
        projects: kv.get<DirectoryEntry[]>('projects')?.length ?? 0 } satisfies CommerceSummary);
    }
    if (!canManage && workspace) throw new HttpError(403, 'Seul le propriétaire peut gérer la facturation.');
    if (!config || !runtime || !workspace) throw new HttpError(503, 'Aucun paiement n’est activé dans cet environnement.');
    const stripe = new StripeClient(config);
    if (url.pathname === '/api/commerce/portal' && request.method === 'POST' && customer) return json({ url: await stripe.portal(runtime.studio, customer) });
    if (url.pathname === '/api/commerce/checkout' && request.method === 'POST') {
      const { charge } = z.strictObject({ charge: z.enum(chargeIds) }).parse(await readJson(request));
      // Recheck after body parsing; subscription changes can occur while reading a request.
      const latest = this.access();
      if (suspended(kv)||getSubscription(kv)?.customer!==customer||(charge === 'credits' ? latest.status !== 'active' || !customer : latest.status === 'active' || latest.status === 'past_due')) throw new HttpError(409, 'Cette opération n’est pas disponible pour votre abonnement.');
      if (this.commercePending) throw new HttpError(409, 'Un paiement est en préparation. Réessayez dans un instant.');
      const key = `commerce:intent:${charge === 'credits' ? 'credits' : 'subscription'}`;
      const pending = kv.get<Intent>(key);
      if (pending && pending.until > now && pending.charge !== charge) throw new HttpError(409, 'Un autre paiement est déjà ouvert. Réessayez à son expiration.');
      const intent = pending && pending.until > now ? pending : { charge, nonce: crypto.randomUUID(), until: now + 45 * 60_000 };
      if (intent.url) return json({ url: intent.url });
      // Never reuse an expires_at that Stripe would no longer accept on retry.
      if (intent.until - now < 31 * 60_000) throw new HttpError(409, 'Un paiement est en attente de confirmation. Réessayez après son expiration.');
      kv.put(key, intent);
      this.commercePending = true;
      try {
        const url = await stripe.checkout(runtime.studio, workspace, charge, customer, intent.nonce, intent.until);
        if (kv.get<Intent>(key)?.nonce === intent.nonce) kv.put(key, { ...intent, url });
        return json({ url });
      } finally { this.commercePending = false; }
    }
    throw new HttpError(404, 'Action de facturation introuvable.');
  }

  private async createAutomation(value: unknown,workspace?:string) {
    const { name, kind: _, ...input } = automationProject.parse(value);
    const fingerprint = await requestFingerprint({ name, ...input });
    const kv = this.ctx.storage.kv;
    const find = () => (kv.get<DirectoryEntry[]>('projects') ?? []).find(row => row.automation?.requestId === input.requestId);
    if (!find()) {
      const available = await this.agentRuntime.capabilities();
      if (available.catalogOnly || !available.canCreate) throw new HttpError(429, 'Aucun workspace d’agents n’est disponible.');
      if (!available.models.some(model => model.id === input.model && !model.unavailableReason)) throw new HttpError(422, 'Ce modèle n’est pas disponible pour cet agent.');
    }
    const item = this.ctx.storage.transactionSync(() => {
      const previous = find();
      if (previous?.automation) {
        if (previous.automation.fingerprint !== fingerprint) throw new HttpError(409, 'Cet identifiant de création est déjà utilisé.');
        if (previous.archived) throw new HttpError(423, 'Cet espace de travail est archivé.');
        return { id: previous.id, automation: previous.automation };
      }
      const access = this.access(workspace);
      const items = kv.get<DirectoryEntry[]>('projects') ?? [];
      if (!access.canEdit || items.length >= access.limit) throw new HttpError(402, 'La limite de projets est atteinte ou votre accès a expiré.');
      const id = crypto.randomUUID();
      const automation = { name, requestId: input.requestId, fingerprint, placement:placementFor(this.env,id),provisioned: false, createdAt: new Date().toISOString() };
      kv.put('projects', [...items, { id, archived: false, automation } satisfies DirectoryEntry]);
      return { id, automation };
    });
    if (item.automation.provisioned) return json({ id: item.id }, 201);
    if (this.provisioning.has(item.id)) throw new HttpError(409, 'Cet espace de travail est déjà en préparation.');
    this.provisioning.add(item.id);
    try {
      const runtime=new AgentRuntime(this.env,this.ctx.id.toString(),item.automation.placement);
      await runtime.create(item.id, name, input);
      this.ctx.storage.transactionSync(() => {
        const items = kv.get<DirectoryEntry[]>('projects') ?? [];
        kv.put('projects', items.map(row => row.id === item.id && row.automation ? { ...row, automation: { ...row.automation, provisioned: true } } : row));
      });
      return json({ id: item.id }, 201);
    } catch (error) {
      // The service contract guarantees those replies never accept a creation. An ambiguous transport failure is not retried automatically.
      if (error instanceof HttpError && [402, 422, 429].includes(error.status)) this.ctx.storage.transactionSync(() => {
        const items = kv.get<DirectoryEntry[]>('projects') ?? [];
        kv.put('projects', items.filter(row => row.id !== item.id || row.automation?.provisioned));
      });
      throw error;
    } finally { this.provisioning.delete(item.id); }
  }

  private async route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const store = this.ctx.storage.kv;
    if(suspended(store)&&!url.pathname.endsWith('/automation/abort')&&!['/api/commerce','/api/commerce/portal'].includes(url.pathname))throw new HttpError(403,'Espace suspendu. Contactez HWS.');
    const owner=request.headers.get('X-HWS-Trusted-Workspace');
    if(this.env.HWS_SUPPORT&&owner&&this.env.PROJECT_DIRECTORIES.idFromName(`hws:${owner}`).toString()===this.ctx.id.toString()&&!store.get('ops:owner'))store.put('ops:owner',owner);
    if (url.pathname === '/api/models' && request.method === 'GET') return json(await buildCatalog(this.env));
    if (url.pathname === '/api/automation' && request.method === 'GET') {
      if (this.legacyFixture) return json({ mode: 'legacy-fixture' } satisfies AutomationAvailability);
      return json({ mode: 'automation', capabilities: await this.agentRuntime.capabilities().catch(() => null) } satisfies AutomationAvailability);
    }
    if (commerceApi(url.pathname)) return this.billingRoute(request, request.headers.get('X-HWS-Trusted-Workspace') ?? undefined, request.headers.get('X-HWS-Trusted-Role') ?? undefined);
    if (url.pathname === '/api/projects') {
      if (request.method === 'POST') {
        const value = await readJson(request);
        if (value && typeof value === 'object' && 'kind' in value) return this.createAutomation(value,request.headers.get('X-HWS-Trusted-Workspace')??undefined);
        const legacy = testProjects(this.env) && !!value && typeof value === 'object' && 'layout' in value;
        if (!legacy && !this.legacyFixture) throw new HttpError(422, 'Les nouveaux projets utilisent un espace de travail d’agents. Le moteur historique ne crée plus de sites.');
        const input: ProjectInput = legacy ? createProject.parse(value) : createGeneratedProject.parse(value);
        const catalog = 'model' in input ? await buildCatalog(this.env) : undefined;
        const item = this.ctx.storage.transactionSync(() => {
          const access = this.access();
          const items = store.get<DirectoryEntry[]>('projects') ?? [];
          if ('requestId' in input) {
            const previous = items.find(entry => entry.initial && 'requestId' in entry.initial && entry.initial.requestId === input.requestId);
            if (previous?.initial) {
              if (JSON.stringify(previous.initial) !== JSON.stringify(input)) throw new HttpError(409, 'Cet identifiant de création est déjà utilisé.');
              return previous;
            }
            buildingModel(catalog!, input.model);
          }
          if (!access.canEdit || items.length >= access.limit) throw new HttpError(402, 'La limite de sites de votre offre est atteinte ou votre accès a expiré. Consultez Offre et crédits.');
          const item = { id: crypto.randomUUID(), archived: false, initial: input } satisfies DirectoryEntry;
          store.put('projects', [...items, item]);
          return item;
        });
        if (item.initial && 'model' in input) await this.stub(item.id).setup(item.initial, this.ctx.id.toString());
        return json({ id: item.id }, 201);
      }
      if (request.method === 'GET') {
        if (commerceMode(this.env)) this.ctx.storage.transactionSync(() => this.access());
        const only=request.headers.get('X-HWS-Trusted-Project');
        const items = (store.get<DirectoryEntry[]>('projects') ?? []).filter(item=>!only||item.id===only);
        const projects: ProjectCard[] = [];
        for (let index = 0; index < items.length; index += 4) {
          projects.push(...await Promise.all(items.slice(index, index + 4).map(async ({ id, archived, initial, automation }) => {
            const host=store.get<string>(`channel:${id}`);
            const zone=deliveryZone(this.env);
            const agentSite=host&&zone&&this.access().canPublish ? (await hostingStatus(this.env.PUBLIC_FILES,{
              scope:this.ctx.id.toString(),project:id,host,origin:channelOrigin(this.env,id,host,zone,url.port)
            },false).then(head=>this.deployments.status(id,head)).catch(()=>null))?.url : undefined;
            if (automation) {
              const { name, createdAt, provisioned } = automation;
              return { id, archived, summary: null, agentSite, automation: { name, createdAt, provisioned } };
            }
            const stub = this.stub(id);
            const draft = await stub.summary().catch(() => null);
            if (draft) return { id, archived, summary: draft, agentSite };
            const summary = await stub.setup(initial, this.ctx.id.toString()).then(() => stub.summary()).catch(() => null);
            return { id, archived, summary, agentSite };
          })));
        }
        return json({ projects });
      }
    }
    const match = url.pathname.match(projectApi);
    const id = match?.[1];
    const path = match?.[2];
    if (!id || !path) throw new HttpError(404, 'Projet introuvable.');
    if(this.env.HWS_STUDIO_ONLY==='1'&&['/publish','/publication','/automation/hosting'].includes(path)&&request.method!=='GET')throw new HttpError(403,'La publication est désactivée en préproduction.');
    const item = (store.get<DirectoryEntry[]>('projects') ?? []).find(entry => entry.id === id);
    if (!item) throw new HttpError(404, 'Projet introuvable.');
    if(request.method!=='GET'&&path!=='/automation/hosting'&&this.deployments.active(id))throw new HttpError(409,'Publication en cours. Patientez avant de modifier le projet.');
    if (commerceMode(this.env) && !['GET', 'HEAD'].includes(request.method) && path!=='/automation/abort' && !(path === '/publication' && request.method === 'DELETE')) {
      const access = this.ctx.storage.transactionSync(() => this.access());
      if (path === '/publish' && !access.canPublish) throw new HttpError(402, 'La publication nécessite un abonnement d’hébergement actif. L’aperçu reste disponible.');
      if (!access.canEdit) throw new HttpError(402, 'L’offre ou l’essai n’est plus actif. Votre brouillon est conservé.');
    }
    if (path === '/archive' && request.method === 'PATCH') {
      const { archived } = z.strictObject({ archived: z.boolean() }).parse(await readJson(request));
      this.ctx.storage.transactionSync(() => {
        const items = store.get<DirectoryEntry[]>('projects') ?? [];
        store.put('projects', items.map(entry => entry.id === id ? { ...entry, archived } : entry));
      });
      return json({ archived });
    }
    if (item.archived) throw new HttpError(423, 'Ce projet est archivé. Restaurez-le depuis le tableau de bord.');
    const runtime=new AgentRuntime(this.env,this.ctx.id.toString(),item.automation?.placement);
    if(path==='/automation/domain'){
      const channel=store.get<string>(`channel:${id}`);
      if(!channel||!item.automation||!this.env.HWS_CUSTOM_ZONE||this.env.HWS_STUDIO_ONLY==='1'||request.headers.get('X-HWS-Trusted-Role')!=='owner'||!['GET','POST'].includes(request.method))throw new HttpError(403,'Domaine non disponible.');
      if(this.domainChanges.has(id))throw new HttpError(409,'Vérification en cours.');
      this.domainChanges.add(id);
      try{return json(await manageDomain(this.env,this.env.PUBLIC_FILES,store,{channel,project:id,scope:this.ctx.id.toString()},request.method==='POST'?await readJson(request,1024):undefined,()=>this.canDeliver()&&this.canShare(id)));}
      finally{this.domainChanges.delete(id);}
    }
    if (path==='/automation/hosting') {
      const zone=deliveryZone(this.env);
      const owner=zone==='localhost'&&this.env.HWS_ACCOUNTS!=='1'||request.headers.get('X-HWS-Trusted-Role')==='owner';
      const blockedReason=this.env.HWS_STUDIO_ONLY==='1'?'La publication publique est désactivée sur ce Studio de préproduction.'
        :!owner?'Seul le propriétaire peut publier.'
        :!this.access().canPublish?'La publication nécessite une offre d’hébergement active.'
        :!zone?'Le domaine de diffusion n’est pas encore configuré.'
        :zone!=='localhost'&&(!item.automation||this.env.HWS_REPO_SYNC!=='1')?'La synchronisation du site doit être configurée par HWS.':undefined;
      const canPublish=()=>!blockedReason&&this.canDeliver();
      const hostKey=`channel:${id}`;
      const host=store.get<string>(hostKey);
      if(!zone&&request.method!=='GET')throw new HttpError(503,'Domaine de diffusion non configuré.');
      if(!zone||!host&&request.method==='GET') return json({canPublish:canPublish(),blockedReason,generation:0,history:[]});
      const channelHost=host??(zone!=='localhost'&&this.env.HWS_DEMO_PROJECT===id?demoKey(id):crypto.randomUUID());
      const channel={host:channelHost,scope:this.ctx.id.toString(),project:id,origin:channelOrigin(this.env,id,channelHost,zone,url.port)};
      if(request.method==='GET')return json({...this.deployments.status(id,await hostingStatus(this.env.PUBLIC_FILES,channel,canPublish())),blockedReason,domains:!!this.env.HWS_CUSTOM_ZONE&&canPublish()});
      if(request.method!=='POST'||!canPublish())throw new HttpError(403,'Seul le propriétaire d’une offre active peut publier.');
      const input=publicationDecision.parse(await readJson(request,1024));
      if(!host&&store.get(hostKey))throw new HttpError(409,'Actualisez avant de publier.');
      if(!host)store.put(hostKey,channelHost);
      if(input.action==='publish'&&zone!=='localhost'){
        const target=this.target(id);
        if(!target)throw new HttpError(503,'Service de publication indisponible.');
        return json(await this.deployments.start(target,input),202);
      }
      if(this.deployments.active(id))throw new HttpError(409,'Publication en cours.');
      return json(await changeHosting(this.env.PUBLIC_FILES,channel,runtime,input,()=>canPublish()&&
        (store.get<DirectoryEntry[]>('projects')??[]).some(row=>row.id===id&&!row.archived)));
    }
    if (path === '/kind' && request.method === 'GET') return json({ kind: (item.automation ? 'automation' : 'legacy') satisfies ProjectKind, name:item.automation?.name ?? item.initial?.name, legacyComposer: !item.automation && this.legacyFixture });
    if (item.automation) return runtime.workspace(request, id, item.automation.name, path);
    // Only a deliberate first submission may start an independent agent session. Never copy or overwrite the old draft.
    if (path === '/automation/start' && request.method === 'POST') {
      const input = automationPrompt.parse(await readJson(request,96_000));
      const available = await this.agentRuntime.capabilities();
      if (available.catalogOnly || !available.canStart || !available.canCreate || !available.models.some(model => model.id === input.model && !model.unavailableReason)) throw new HttpError(422,'Ce service ne permet pas de démarrer cet agent.');
      if ((store.get<DirectoryEntry[]>('projects') ?? []).find(entry=>entry.id===id)?.archived !== false || !this.access().canEdit) throw new HttpError(403,'Le projet n’est plus accessible.');
      return json(await this.agentRuntime.create(id,item.initial.name,input,true),202);
    }
    if (path === '/automation' || path.startsWith('/automation/')) return this.agentRuntime.workspace(request, id, item.initial.name, path);
    const thumbnail = path === '/thumbnail' && request.method === 'GET';
    if (!thumbnail && !availableProjectRoutes.has(path) && !mediaRoute.test(`/api${path}`) && !isChatRoute(`/api${path}`) && !isFilesRoute(`/api${path}`)) throw new HttpError(404, 'Route inconnue.');
    const stub = this.stub(id);
    await stub.setup(item.initial, this.ctx.id.toString());
    if ((store.get<DirectoryEntry[]>('projects') ?? []).find(entry => entry.id === id)?.archived) throw new HttpError(423, 'Ce projet est archivé. Restaurez-le depuis le tableau de bord.');
    if (thumbnail) return stub.thumbnail(id);
    const inner = new URL(`/api${path}`, url);
    inner.search = url.search;
    return stub.fetch(new Request(inner, request));
  }
}

const robots = () => new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
const closed = () => new Response('Service non configuré.', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const commerceApi = (path: string) => ['/api/commerce', '/api/commerce/checkout', '/api/commerce/portal'].includes(path);
const publicAccountCheck = (env: Env) => commerceMode(env) ? async (account?: string,project?:string) => {
  if (!account) return false;
  try { return await env.PROJECT_DIRECTORIES.get(env.PROJECT_DIRECTORIES.idFromString(account)).canDeliver(project); }
  catch { return false; }
} : undefined;

async function stripeWebhook(request: Request, env: Env) {
  const config = stripeConfig(env);
  if (!config || !liveRuntime(env) || request.method !== 'POST') return closed();
  const parsed = stripeAction(await signedEvent(request, config));
  if (!parsed) return json({ received: true });
  const stripe = new StripeClient(config);
  const scope = (workspace: string) => env.PROJECT_DIRECTORIES.getByName(`hws:${workspace}`);
  if (parsed.kind === 'subscription') {
    const { workspace, sub } = await stripe.subscription(parsed.id, parsed.version);
    await scope(workspace).renew(sub);
  } else if (parsed.kind === 'topup') {
    const pack = await stripe.topup(parsed.id);
    if (pack) await scope(pack.workspace).creditPack(pack.id, pack.customer, pack.at);
  } else {
    const payment = await stripe.refundOwner(parsed.id);
    if (payment) await scope(payment.workspace).removePack(payment.id);
  }
  return json({ received: true });
}

async function handleEditor(request: Request, url: URL, env: Env, local: boolean): Promise<Response> {
  if(!local&&env.HWS_STUDIO_ONLY!=='1'&&env.HWS_TERMS_VERSION){
    if(request.method==='GET'&&['/conditions','/confidentialite'].includes(url.pathname)){
      const link=new URL((url.pathname==='/conditions'?env.HWS_TERMS_URL:env.HWS_PRIVACY_URL)??'');
      if(link.protocol!=='https:'||link.username||link.password)return closed();
      return Response.redirect(link.href,302);
    }
    if(request.method==='GET'&&url.pathname==='/assistance')return new Response(`Assistance HWS et demandes relatives à vos données : ${z.email().parse(env.HWS_SUPPORT_EMAIL)}. Ne communiquez aucun mot de passe ni code de vérification.`,{headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}});
    if(request.method==='POST'&&url.pathname==='/api/account/remove'){
      if(request.headers.get('Origin')!==url.origin)throw new HttpError(403,'Origine refusée.');
      const actor=await authenticate(request,identityService(env,false));
      if(actor.role!=='owner'||!await env.PROJECT_DIRECTORIES.getByName(`hws:${actor.workspaceId}`).canCloseAccount())throw new HttpError(409,'Un abonnement ou des sites sont encore liés à votre compte. Contactez l’assistance HWS pour leur clôture.');
    }
  }
  if(url.pathname==='/recette'||url.pathname.startsWith('/recette/'))return closed();
  const staging=!local&&env.HWS_STUDIO_ONLY==='1'?await stagingSession(request,env):null;
  if(staging){
    request=authorizedRequest(request,staging.identity,true);
    if(url.pathname==='/api/account'&&request.method==='GET')return json({enabled:true,profile:staging.profile});
    if(url.pathname==='/api/account'||url.pathname.startsWith('/api/account/'))return closed();
  }
  if (url.pathname.startsWith('/s/')) return local ? renderPublished(request, env.PUBLIC_FILES, publicAccountCheck(env)) : closed();
  if (url.pathname === '/robots.txt') return robots();
  if (editorRoute.test(url.pathname)) return env.ASSETS.fetch(new Request(new URL('/', url), request));
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
  if (url.pathname === '/api/commerce/webhook') return local||env.HWS_STUDIO_ONLY==='1' ? closed() : stripeWebhook(request, env);
  if (!['GET', 'HEAD'].includes(request.method) && request.headers.get('Origin') !== url.origin) throw new HttpError(403, 'Origine de la requête non autorisée.');
  if(url.pathname==='/api/account'||url.pathname.startsWith('/api/account/'))return accountRoute(request,env,local,
    (workspace,id)=>env.PROJECT_DIRECTORIES.getByName(`hws:${workspace}`).canShare(id));
  const billing = commerceApi(url.pathname);
  const directory = billing || url.pathname === '/api/models' || url.pathname === '/api/automation' || url.pathname === '/api/projects' || url.pathname.startsWith('/api/projects/');
  if (!local||env.HWS_ACCOUNTS==='1') {
    if (!directory) throw new HttpError(404, 'Route inconnue.');
    if(!local&&!liveRuntime(env))return closed();
    const session = staging?.identity??await authenticate(request, identityService(env,local));
    const stub = env.PROJECT_DIRECTORIES.getByName(`hws:${session.workspaceId}`);
    return stub.fetch(staging?request:authorizedRequest(request,session,env.HWS_ACCOUNTS==='1'));
  }
  const id = request.headers.get('Cookie')?.match(sessionToken)?.[1];
  const newSession = !id && url.pathname === '/api/projects' && request.method === 'GET';
  if (!id && !newSession) throw new HttpError(401, 'Ouvrez d’abord votre espace de travail.');
  if (!directory) throw new HttpError(404, 'Route inconnue.');
  if (id) {
    const stub = env.PROJECT_DIRECTORIES.getByName(id);
    const sanitized = new Request(request);
    sanitized.headers.delete('X-HWS-Trusted-Project');
    sanitized.headers.delete('X-HWS-Trusted-Workspace');
    sanitized.headers.delete('X-HWS-Trusted-Role');
    sanitized.headers.delete('X-HWS-Trusted-Context');
    return stub.fetch(sanitized);
  }
  // Assign a token distinct from the public site ID; only the cookie can resume this workspace.
  const workspace = crypto.randomUUID();
  const result = await env.PROJECT_DIRECTORIES.getByName(workspace).fetch(request);
  if (!result.ok) return result;
  const response = new Response(result.body, result);
  response.headers.append('Set-Cookie', `hws_local=${workspace}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800`);
  return response;
}

const accessRequest=z.strictObject({scope:z.string().regex(/^[a-f0-9]{64}$/),project:z.uuid()});
function agentAccess(env:Env,value:unknown) {
  const input=accessRequest.parse(value);
  return env.PROJECT_DIRECTORIES.get(env.PROJECT_DIRECTORIES.idFromString(input.scope)).canRunAgent(input.project);
}
function replicateConversation(env:Env,rows:unknown){
  if(!env.HWS_CONVERSATIONS)throw new Error('D1 indisponible');
  return storeMessages(env.HWS_CONVERSATIONS,rows,async(scope,project)=>{
    const directory=env.PROJECT_DIRECTORIES.get(env.PROJECT_DIRECTORIES.idFromString(scope));
    return directory.canShare(project);
  });
}
export class DemoDelivery extends WorkerEntrypoint<Env> {
  async fetch(request:Request){
    const clean=demoRequest(request),id=this.env.HWS_DEMO_PROJECT;
    const allowed=publicAccountCheck(this.env);
    if(!clean||!id||!z.uuid().safeParse(id).success||!allowed||!liveRuntime(this.env)?.published||!deliveryZone(this.env))return closed();
    return deliverSite(this.env.PUBLIC_FILES,clean,demoKey(id),allowed,false,id).catch(()=>closed());
  }
}
export class AgentAccess extends WorkerEntrypoint<Env> {
  async mayContinue(value:unknown){
    const {scope,project,context}=accessRequest.extend({context:z.string().regex(/^[\w-]{1,128}$/)}).parse(value);
    if(!this.env.HWS_SUPPORT)return false;
    const workspace=await this.env.HWS_SUPPORT.resolveEditor(context,project);
    return !!workspace&&this.env.PROJECT_DIRECTORIES.idFromName(`hws:${workspace}`).toString()===scope&&await agentAccess(this.env,{scope,project});
  }
  report(value:unknown){
    const {scope,...event}=eventSchema.extend({scope:accessRequest.shape.scope}).parse(value);
    return this.env.PROJECT_DIRECTORIES.get(this.env.PROJECT_DIRECTORIES.idFromString(scope)).report(event);
  }
  reserveStep(value:unknown){
    const {scope,...request}=chargeRequest.extend({scope:accessRequest.shape.scope}).parse(value);
    return this.env.PROJECT_DIRECTORIES.get(this.env.PROJECT_DIRECTORIES.idFromString(scope)).reserveStep(request);
  }
  finishStep(value:unknown){
    const {scope,...request}=finishRequest.extend({scope:accessRequest.shape.scope}).parse(value);
    return this.env.PROJECT_DIRECTORIES.get(this.env.PROJECT_DIRECTORIES.idFromString(scope)).finishStep(request);
  }
  canSync(value:unknown){
    const {scope,project,rid,operation}=accessRequest.extend({rid:z.uuid(),operation:z.uuid()}).parse(value);
    return this.env.PROJECT_DIRECTORIES.get(this.env.PROJECT_DIRECTORIES.idFromString(scope)).canSync(project,rid,operation);
  }
  allowed(input:z.infer<typeof accessRequest>){return agentAccess(this.env,input);}
  async appendMessages(rows:unknown) {
    return replicateConversation(this.env,rows);
  }
}

// Only bound to the Access-protected operator service, never to a model or route.
export class Operations extends WorkerEntrypoint<Env>{
  async list(cursor:string){
    if(!this.env.HWS_SUPPORT||cursor&&!workspaceKey.safeParse(cursor).success)throw new Error('Unavailable');
    const users=await this.env.HWS_SUPPORT.list(cursor);
    return Promise.all(users.map(async user=>{
      const {access,events,suspended,projects,wallet}=await this.env.PROJECT_DIRECTORIES.getByName(`hws:${user.id}`).supportSummary();
      return {...user,status:suspended?'suspended':access.status,sites:projects.length,credits:wallet.credits,incidents:events.filter(e=>!e.resolved&&!['online','ready'].includes(e.kind)).length};
    }));
  }
  async inspect(id:string){return this.env.PROJECT_DIRECTORIES.getByName(`hws:${workspaceKey.parse(id)}`).supportSummary();}
  async act(id:string,input:unknown){await this.env.PROJECT_DIRECTORIES.getByName(`hws:${workspaceKey.parse(id)}`).supportAction(input);}
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if(url.pathname==='/__hws_agent_access'||url.pathname==='/__hws_conversations') {
      if(env.DEMO_MODE!=='1'||env.HWS_RUNTIME==='authenticated'||env.HWS_COMMERCE!=='trial'||url.hostname!=='127.0.0.1'||
        request.method!=='POST'||request.headers.has('Origin')||!env.HWS_AGENT_LOCAL_TOKEN||request.headers.get('Authorization')!==`Bearer ${env.HWS_AGENT_LOCAL_TOKEN}`)return closed();
      try {
        if(url.pathname==='/__hws_conversations') {
          if(!env.HWS_CONVERSATIONS)return closed();
          return json(await replicateConversation(env,await readJson(request,1_200_000)));
        }
        return json({allowed:await agentAccess(env,await readJson(request,2048))});
      }catch{return closed();}
    }
    const match=url.hostname.match(deliveryHost);
    if(match && match[2]===deliveryZone(env)) {
      const local=match[2]==='localhost';
      if(!local&&url.protocol!=='https:')return closed();
      return deliverSite(env.PUBLIC_FILES,request,match[1],publicAccountCheck(env)??(async()=>true),local).catch(()=>closed());
    }
    const mode = matchRuntime(url, env);
    if(mode==='closed'&&liveRuntime(env)?.published&&url.protocol==='https:'&&acceptsHost(env,url.hostname)){
      try{
        const mapping=await mappedHost(env.PUBLIC_FILES,url.hostname);if(!mapping)return closed();
        const directory=env.PROJECT_DIRECTORIES.get(env.PROJECT_DIRECTORIES.idFromString(mapping.scope));
        return await deliverSite(env.PUBLIC_FILES,request,mapping.channel,async scope=>scope===mapping.scope&&directory.acceptsDomain(mapping.project,url.hostname,mapping.proof,mapping.channel),false,mapping.project);
      }catch{return closed();}
    }
    if (mode === 'closed') return closed();
    const start = performance.now();
    const response = mode === 'delivery'
      ? await (async () => {
        if (url.pathname === '/robots.txt') return robots();
        if (url.pathname.startsWith('/_hws/')) return env.ASSETS.fetch(request);
        return url.pathname.startsWith('/s/') ? renderPublished(request, env.PUBLIC_FILES, publicAccountCheck(env)) : closed();
      })().catch(errorResponse)
      : await handleEditor(request, url, env, mode === 'local').catch(errorResponse);
    recordRequest(url.pathname, response.status, start);
    return response;
  },
  async queue(batch, env) {
    if (!(env.DEMO_MODE === '1' && env.HWS_RUNTIME !== 'authenticated') && !liveRuntime(env)) { batch.retryAll({ delaySeconds: 60 }); return; }
    await Promise.all(batch.messages.map(async message => {
      try {
        const parsed = jobMessage.safeParse(message.body);
        if (!parsed.success) {
          console.error({ event: 'hws_publication_bad_message' }); message.ack(); return;
        }
        const { object, job } = parsed.data;
        const stub = env.WORKSPACES.get(env.WORKSPACES.idFromString(object));
        if (batch.queue.endsWith('-dlq')) await stub.exhaustPublication(job);
        else await stub.compilePublication(job);
        message.ack();
      } catch { message.retry(); }
    }));
  },
} satisfies ExportedHandler<Env>;
