import type { Draft, Locale, Site } from '../site/document';
import type {Profile,Command} from '../site/accounts';
import type { ConversationPage, HostingStatus, PublicationDecision, RetryCompilation } from '../site/automation';
import type { Version } from '../site/versions';
import type { Catalog, SendInput, SendResult, Thread, ThreadSummary } from '../site/assistant';
import type { Publication, PublishJob } from '../site/publishing';
import type { BuildStatus, GeneratedProject, ProjectCard } from '../site/projects';
import type { MediaAsset } from '../site/media';
import type { Charge, CommerceSummary } from '../site/commerce';
import type { FileEdit, FileEntry, FileExport, FileProposal } from '../site/files';
import type { ReleaseReview } from '../site/review';
import { responsiveImage } from './encode-image';
import type { AutomationAvailability, AutomationFile, AutomationProjectInput, AutomationPrompt, AutomationSnapshot, AutomationTree, PermissionDecision, ProjectKind, RuntimeCapabilities } from '../site/automation';

export type WorkspaceState = Draft & { sitePath: string; publication: Publication | null; publicationJob: PublishJob | null; build?: BuildStatus | null };
export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

let contextId:string|undefined;
export const bindContext=(id?:string)=>{contextId=id;};
export const draftScope=()=>contextId?`${contextId}:`:'';
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const headers=new Headers(init?.headers);
  if(contextId&&init?.method)headers.set('X-HWS-Context',contextId);
  const result = await fetch(`/api/${path}`, {...init,headers});
  if (!result.ok) {
    if(contextId&&result.status===401)window.dispatchEvent(new Event('hws-session-expired'));
    const data = await result.json().catch(() => ({})) as { error?: string };
    throw new ApiError(result.status, data.error || 'Le service est temporairement indisponible.');
  }
  return result.json() as Promise<T>;
}
const payload = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const accountApi={
  current:(signal?:AbortSignal)=>call<{enabled:boolean;profile?:Profile|null;termsVersion?:string}>('account',{signal,cache:'no-store'}),
  submit:(command:Command,body:object={})=>call<{step:'verify'|'reset'|'login'|'challenge'|'done'}>('account/'+command,payload('POST',body)),
};
export const projectsApi = {
  list: (signal?: AbortSignal) => call<{ projects: ProjectCard[] }>('projects', { signal }),
  create: (input: GeneratedProject | AutomationProjectInput) => call<{ id: string }>('projects', payload('POST', input)),
  automation: (signal?: AbortSignal) => call<AutomationAvailability>('automation', { signal }),
  models: (signal?: AbortSignal) => call<Catalog>('models', { signal }),
  thumbnail: (id: string, signal: AbortSignal) => call<{ html: string }>(`projects/${id}/thumbnail`, { signal }),
  archive: (id: string, archived: boolean) => call<{ archived: boolean }>(`projects/${id}/archive`, payload('PATCH', { archived })),
};
export const commerceApi = {
  summary: (signal?: AbortSignal) => call<CommerceSummary>('commerce', { signal }),
  checkout: (charge: Charge) => call<{ url: string }>('commerce/checkout', payload('POST', { charge })),
  portal: () => call<{ url: string }>('commerce/portal', { method: 'POST' }),
};

export function projectApi(id: string) {
  const scope = `projects/${id}/`;
  const threads = `${scope}assistant/threads`;
  return {
    kind: (signal?: AbortSignal) => call<{ kind: ProjectKind; name: string; legacyComposer?: boolean }>(`${scope}kind`, { signal }),
    workspace: () => call<WorkspaceState>(`${scope}workspace`),
    build: (signal?: AbortSignal) => call<{ build: BuildStatus | null }>(`${scope}build`, { signal }),
    retryBuild: () => call<{ build: BuildStatus }>(`${scope}build/retry`, { method: 'POST' }),
    visionModels: (signal?: AbortSignal) => call<Catalog>('models', { signal }),
    vision: (input: { revision: number; page: string; lang: Locale; sections: string[]; model: string; prompt: string; image: string }) => call<FileProposal>(`${scope}vision`, payload('POST', input)),
    review: (signal?: AbortSignal) => call<ReleaseReview>(`${scope}review`, { signal }),
    versions: (signal?: AbortSignal) => call<{ versions: Version[]; revision: number }>(`${scope}versions`, { signal }),
    restore: (revision: number, from: number) => call<Draft>(`${scope}versions`, payload('POST', { revision, from })),
    source: (page: string, lang: Locale, signal?: AbortSignal) => call<{ revision: number; html: string }>(`${scope}source?${new URLSearchParams({ page, lang })}`, { signal }),
    files: (signal?: AbortSignal) => call<{ revision: number; entries: FileEntry[] }>(`${scope}files`, { signal }),
    file: (path: string, signal?: AbortSignal) => call<FileEntry & { text: string; revision: number }>(`${scope}files?${new URLSearchParams({ path })}`, { signal }),
    proposals: (signal?: AbortSignal) => call<{ proposals: (Omit<FileProposal, 'changes'> & { count: number })[] }>(`${scope}files/proposals`, { signal }),
    proposal: (id: string, signal?: AbortSignal) => call<FileProposal>(`${scope}files/proposals/${id}`, { signal }),
    previewFiles: (id: string) => call<{ document: Site }>(`${scope}files/proposals/${id}/preview`),
    planFiles: (revision: number, edits: FileEdit[]) => call<FileProposal>(`${scope}files/proposals`, payload('POST', { revision, edits })),
    applyFiles: (id: string) => call<Draft>(`${scope}files/proposals/${id}/apply`, { method: 'POST' }),
    discardFiles: (id: string) => call<{ discarded: true }>(`${scope}files/proposals/${id}`, { method: 'DELETE' }),
    agentFiles: (input: { revision: number; targets: string[]; prompt: string; model: string; createOnly: boolean }) => call<FileProposal>(`${scope}files/agent`, payload('POST', input)),
    exportFiles: () => call<FileExport>(`${scope}files/export`),
    save: (draft: Draft) => call<Draft>(`${scope}draft`, payload('PUT', draft)),
    publish: (revision: number) => call<PublishJob>(`${scope}publish`, payload('POST', { revision })),
    publication: (signal: AbortSignal) => call<PublishJob | null>(`${scope}publication`, { signal }),
    offline: () => call<{ offline: boolean }>(`${scope}publication`, { method: 'DELETE' }),
    models: (signal?: AbortSignal) => call<Catalog>(`${scope}assistant/models`, { signal }),
    threads: (signal?: AbortSignal) => call<{ threads: ThreadSummary[] }>(threads, { signal }),
    thread: (id: string, signal?: AbortSignal) => call<Thread>(`${threads}/${id}`, { signal }),
    addThread: (title: string) => call<Thread>(threads, payload('POST', { title })),
    renameThread: (id: string, title: string) => call<ThreadSummary>(`${threads}/${id}`, payload('PATCH', { title })),
    deleteThread: (id: string) => call<{ deleted: true }>(`${threads}/${id}`, { method: 'DELETE' }),
    suggest: (id: string, input: SendInput) => call<SendResult>(`${threads}/${id}/messages`, payload('POST', input)),
    media: (signal?: AbortSignal) => call<{ assets: MediaAsset[] }>(`${scope}media`, { signal }),
    upload: async (file: File) => call<{ image: string }>(`${scope}media`, { method: 'POST', headers: { 'X-HWS-Media-Name': encodeURIComponent(Array.from(file.name).slice(0, 100).join('')) }, body: await responsiveImage(file) }),
    imageUrl: (image: string) => `/api/${scope}media/${image}`,
  };
}

export function automationApi(id: string) {
  const root = `projects/${id}/automation`;
  return {
    snapshot: (signal?: AbortSignal) => call<AutomationSnapshot & { name: string }>(root, { signal }),
    changes:(since:string,signal:AbortSignal)=>call<{changed:boolean}>(`${root}/changes?since=${encodeURIComponent(since)}`,{signal,cache:'no-store'}),
    hosting: (signal?: AbortSignal) => call<HostingStatus>(`${root}/hosting`,{signal}),
    domain:(input?:import('../site/domains').DomainAction)=>call<import('../site/domains').Domain|null>(`${root}/domain`,input?payload('POST',input):{cache:'no-store'}),
    proof:(rid:string,width:390|1440)=>`/api/${root}/proofs/${rid}/${width}`,
    changeHosting: (input:PublicationDecision) => call<HostingStatus>(`${root}/hosting`,payload('POST',input)),
    capabilities: (signal?: AbortSignal) => call<RuntimeCapabilities>(`${root}/capabilities`, { signal }),
    tree: (path: string, signal?: AbortSignal) => call<AutomationTree>(`${root}/tree?${new URLSearchParams({ path })}`, { signal }),
    file: (path: string, signal?: AbortSignal) => call<AutomationFile>(`${root}/file?${new URLSearchParams({ path })}`, { signal }),
    image:(path:string)=>`/api/${root}/image?${new URLSearchParams({path})}`,
    uploadImage:(path:string,file:File)=>call<{accepted:true}>(`${root}/image?${new URLSearchParams({path})}`,{method:'POST',body:file}),
    send: (input: AutomationPrompt) => call<{ accepted: true }>(`${root}/prompts`, payload('POST', input)),
    defer:(input:{requestId:string;runId:string;expectedTurn:number;prompt:string})=>call(`${root}/defer`,payload('POST',input)),
    follow:(input:{id:string;revision:number;action:'approve'|'discard'})=>call(`${root}/follow`,payload('POST',input)),
    repair:(input:{requestId:string;expectedTurn:number;revision:number;model:string})=>call(`${root}/repair`,payload('POST',input)),
    retry:(input:{requestId:string;expectedTurn:number;revision:number})=>call<{accepted:true}>(`${root}/retry`,payload('POST',input)),
    start: (input: AutomationPrompt) => call<{ accepted: true }>(`${root}/start`, payload('POST',input)),
    conversation:(before?:number,signal?:AbortSignal)=>call<ConversationPage>(`${root}/conversation${before?`?before=${before}`:''}`,{signal}),
    abort: (runId?:string) => call<{ accepted: true }>(`${root}/abort`, payload('POST', {runId})),
    sources:(input:import('../site/automation').SourceChange)=>call<{accepted:true}>(`${root}/sources`,payload('POST',input)),
    rebuild:(input:RetryCompilation)=>call<{accepted:true}>(`${root}/rebuild`,payload('POST',input)),
    stopServer: () => call<{ accepted: true }>(`${root}/server/stop`, payload('POST', {})),
    reply: (permission: string, decision: PermissionDecision) => call<{ accepted: true }>(`${root}/permissions/${encodeURIComponent(permission)}`, payload('POST', { decision })),
  };
}
