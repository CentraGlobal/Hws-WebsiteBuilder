/// <reference types="@cloudflare/workers-types" />
import { z } from 'zod';
import { documentImages, locales, pagePath, siteSchema, type Draft, type Site } from '../site/document';
import { agentRequest, fileEdits, filePath, maxSource, pageSource, rootSource, type FileChange, type FileEdit, type FileEntry, type FileExport, type FileProposal } from '../site/files';
import { HttpError, json, readJson, tokenPattern } from './http';
import { saveVersion } from './versions';
import { gatewayService, studioCatalog, type GatewayEnv } from './gateway';
import { draftMedia, inspectHtml } from './publication';
import { siteValidationMessage } from './site-validation';

const base = '/api/files';
const proposalRoute = new RegExp(`^${base}/proposals/(${tokenPattern})(/apply|/preview)?$`);
const version = z.number().int().nonnegative();
const proposed = z.strictObject({ edits: fileEdits });
const indexKey = 'files:proposals';
const key = (id: string) => `files:proposal:${id}`;
export const jsonText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const proposalEdits = (entry: FileProposal): FileEdit[] => entry.changes.map(change => change.after === null ? { kind: 'delete', path: change.path } : { kind: 'write', path: change.path, text: change.after });

export function isFilesRoute(path: string) { return [base, `${base}/proposals`, `${base}/agent`, `${base}/export`].includes(path) || proposalRoute.test(path); }

export function sourceTree(draft: Draft) {
  const tree = new Map<string, FileEntry & { text: string }>();
  function add(path: string, label: string, managed: boolean, text: string) { tree.set(path, { path, label, managed, text, size: new TextEncoder().encode(text).length }); }
  add(rootSource, rootSource, true, jsonText(draft.document));
  for (const page of draft.document.pages) add(pageSource(page.id), `${page.fr.name}.json`, true, jsonText(page));
  for (const [path, text] of Object.entries(draft.files ?? {}).sort(([a], [b]) => a.localeCompare(b))) if (!tree.has(path)) add(path, path.split('/').at(-1)!, false, text);
  return tree;
}

export function mergeFiles(draft: Draft, edits: FileEdit[]) {
  const tree = sourceTree(draft);
  const files = new Map(Object.entries(draft.files ?? {}));
  let candidate: unknown = draft.document;
  const changes: FileChange[] = [];
  const seen = new Set<string>();
  const pageEdits = new Map<string, unknown>();
  function parse(text: string, path: string) { try { return JSON.parse(text) as unknown; } catch { throw new HttpError(422, `JSON invalide : ${path}. Rien n’a été modifié.`); } }
  for (const edit of edits) {
    if (seen.has(edit.path)) throw new HttpError(422, 'Un fichier ne peut pas être modifié deux fois dans une proposition.');
    const folded = edit.path.toLowerCase();
    if ([...tree.keys(), ...seen].some(path => path !== edit.path && path.toLowerCase() === folded)) throw new HttpError(422, 'Un autre fichier existe avec ce nom.');
    seen.add(edit.path);
    const previous = tree.get(edit.path);
    const managed = edit.path === rootSource || edit.path.startsWith('pages/');
    if (managed && !previous?.managed) throw new HttpError(422, 'Le dossier pages est réservé au site. Ajoutez une page via Structure ou site.json.');
    if (edit.kind === 'delete') {
      if (!previous) throw new HttpError(404, 'Fichier introuvable.');
      if (managed) throw new HttpError(422, 'Retirez la page via Structure ou site.json.');
      files.delete(edit.path);
      changes.push({ path: edit.path, before: previous.text, after: null, affectsSite: false });
      continue;
    }
    if (edit.text.includes('\0')) throw new HttpError(422, 'Seuls les fichiers texte sont autorisés.');
    if (previous?.text === edit.text) continue;
    if (edit.path === rootSource) candidate = parse(edit.text, edit.path);
    else if (managed) {
      const id = edit.path.slice(6, -5);
      const value = parse(edit.text, edit.path);
      if (typeof value !== 'object' || value === null || !('id' in value) || value.id !== id) throw new HttpError(422, 'L’identifiant de la page ne peut pas être changé dans ce fichier.');
      pageEdits.set(id, value);
    } else files.set(edit.path, edit.text);
    changes.push({ path: edit.path, before: previous?.text ?? null, after: edit.text, affectsSite: managed });
  }
  if (pageEdits.size && seen.has(rootSource)) throw new HttpError(422, 'Modifiez site.json ou les fichiers de page, pas les deux dans le même lot.');
  if (pageEdits.size) candidate = { ...draft.document, pages: draft.document.pages.map(page => pageEdits.get(page.id) ?? page) };
  const validated = siteSchema.safeParse(candidate);
  if (!validated.success) {
    const invalidSection = validated.error.issues.find(issue => issue.path[0] === 'pages' && issue.path[2] === 'sections' && issue.path[4] === 'kind');
    throw new HttpError(422, siteValidationMessage(invalidSection ?? validated.error.issues[0], index => {
      const page = draft.document.pages[index];
      return page && pageEdits.has(page.id) ? pageSource(page.id) : rootSource;
    }));
  }
  if (files.size > 35 || [...files.values()].reduce((n, text) => n + new TextEncoder().encode(text).length, 0) > 320_000) throw new HttpError(422, 'Le volume des fichiers du projet dépasse la limite.');
  const paths = [...files.keys(), ...tree.keys()].map(path => path.toLowerCase());
  for (const path of files.keys()) if (paths.some(other => other !== path.toLowerCase() && other.startsWith(`${path.toLowerCase()}/`))) throw new HttpError(422, 'Un fichier ne peut pas aussi être utilisé comme dossier.');
  if (!changes.length) throw new HttpError(422, 'Aucun changement à appliquer.');
  return { document: validated.data, files: Object.fromEntries(files), changes };
}

export function agentFileContext(draft: Draft, targets: readonly string[], createOnly: boolean) {
  const tree = sourceTree(draft);
  if (createOnly && targets.some(path => tree.has(path))) throw new HttpError(422, 'En création seule, tous les chemins visés doivent être nouveaux.');
  if (targets.some(path => path.startsWith('pages/') && !tree.has(path))) throw new HttpError(422, 'Pour créer une page, ciblez site.json.');
  const { brief: _privateBrief, ...documentContext } = draft.document;
  const context = targets.map(path => ({ path, text: path === rootSource ? jsonText(documentContext) : tree.get(path)?.text ?? null }));
  if (new TextEncoder().encode(JSON.stringify(context)).length > 40_000) throw new HttpError(422, 'La sélection de fichiers est trop volumineuse pour le modèle. Réduisez le périmètre.');
  return context;
}

export function parseAgentFileEdits(draft: Draft, targets: readonly string[], createOnly: boolean, value: unknown): FileEdit[] {
  const plan = proposed.safeParse(value);
  if (!plan.success) throw new HttpError(422, 'Le modèle n’a pas proposé un lot de fichiers valide.');
  if (plan.data.edits.some(edit => !targets.includes(edit.path) || createOnly && edit.kind !== 'write')) throw new HttpError(422, 'Le modèle a dépassé le périmètre demandé. Rien n’a été modifié.');
  return plan.data.edits.map(edit => {
    if (edit.path !== rootSource || edit.kind !== 'write') return edit;
    let document: unknown;
    try { document = JSON.parse(edit.text); } catch { throw new HttpError(422, 'Le document proposé n’est pas un JSON valide.'); }
    if (!document || typeof document !== 'object' || Array.isArray(document)) throw new HttpError(422, 'Le document proposé n’est pas un objet.');
    return { ...edit, text: jsonText({ ...document, brief: draft.document.brief }) };
  });
}

export function projectAgentContext(draft: Draft) {
  const tree = sourceTree(draft);
  const { brief: _privateBrief, ...document } = draft.document;
  const inventory = {
    name: document.name, theme: document.theme, languages: locales,
    pages: document.pages.map(page => ({ id: page.id, path: pageSource(page.id), fr: page.fr, en: page.en,
      sections: page.sections.map(node => ({ id: node.id, kind: node.kind, fr: node.fr.heading, en: node.en.heading })) })),
    files: [...tree.values()].map(({ path, size, managed }) => ({ path, size, managed })),
  };
  const files: { path: string; text: string }[] = [];
  let remaining = 40_000;
  const include = (path: string, text: string) => {
    const size = new TextEncoder().encode(JSON.stringify({ path, text })).length;
    if (size > remaining) return false;
    files.push({ path, text }); remaining -= size; return true;
  };
  // site.json is the canonical full project. For larger sites, pass entire page files, never a truncated JSON document.
  if (!include(rootSource, JSON.stringify(document))) for (const page of document.pages) include(pageSource(page.id), JSON.stringify(page));
  for (const item of tree.values()) if (!item.managed) include(item.path, item.text);
  return { inventory, files };
}

export function parseProjectAgentEdits(draft: Draft, includedPaths: readonly string[], value: unknown): FileEdit[] {
  const parsed = proposed.safeParse(value);
  if (!parsed.success) throw new HttpError(422, 'Le modèle n’a pas proposé un lot de projet valide.');
  const existing = new Set([...sourceTree(draft).keys()].map(path => path.toLowerCase()));
  const created = parsed.data.edits.filter(edit => edit.kind === 'write' && !existing.has(edit.path.toLowerCase()) && !edit.path.toLowerCase().startsWith('pages/')).map(edit => edit.path);
  // Unseen existing content cannot be overwritten. New non-managed files may extend the file tree.
  return parseAgentFileEdits(draft, [...includedPaths, ...created], false, parsed.data);
}

type Meter = { reserve: (id: string, model: string, cost: number) => Promise<boolean>; settle: (id: string, success: boolean) => Promise<void> };
type FileEnv = GatewayEnv & { HWS_TEST_FIXTURES?: string; DEMO_MODE?: string; HWS_RUNTIME?: string };
export class FileRoutes {
  private inFlight = false;
  constructor(private readonly storage: DurableObjectStorage, private readonly env: FileEnv, private readonly meter: Meter) {}
  private get kv() { return this.storage.kv; }
  private draft() { const draft = this.kv.get<Draft>('draft'); if (!draft) throw new HttpError(404, 'Projet introuvable.'); return draft; }
  private check(draft: Draft, revision: number) { if (draft.revision !== revision) throw new HttpError(409, 'Une autre version a été enregistrée. Rechargez le projet avant de réessayer.'); }
  private stage(revision: number, edits: FileEdit[], title: string) {
    return this.storage.transactionSync(() => this.recordProposal(revision, edits, title));
  }
  // Call inside a transaction. The assistant stores the proposal and its message atomically.
  recordProposal(revision: number, edits: FileEdit[], title: string) {
    const draft = this.draft(); this.check(draft, revision);
    const { changes } = mergeFiles(draft, edits);
    const entry: FileProposal = { id: crypto.randomUUID(), title, revision, createdAt: new Date().toISOString(), changes, status: 'review' };
    const ids = [entry.id, ...(this.kv.get<string[]>(indexKey) ?? [])];
    for (const old of ids.slice(8)) this.kv.delete(key(old));
    this.kv.put(indexKey, ids.slice(0, 8)); this.kv.put(key(entry.id), entry);
    return entry;
  }
  stageVisual(revision: number, document: Site) {
    return this.stage(revision, [{ kind: 'write', path: rootSource, text: jsonText(document) }], 'Modification visuelle IA');
  }

  async route(request: Request, url: URL, media?: { bucket: R2Bucket; siteId: string }) {
    const path = url.pathname; const method = request.method;
    if (path === base && method === 'GET') {
      const draft = this.draft(); const tree = sourceTree(draft);
      const query = url.searchParams.get('path');
      if (query !== null) {
        const item = tree.get(filePath.parse(query)); if (!item) throw new HttpError(404, 'Fichier introuvable.');
        return json({ ...item, revision: draft.revision });
      }
      return json({ revision: draft.revision, entries: [...tree.values()].map(({ text: _, ...entry }) => entry) });
    }
    if (path === `${base}/export` && method === 'GET') {
      if (!media) throw new HttpError(503, 'Ressources du site indisponibles.');
      const draft = this.draft();
      const ids = documentImages(draft.document);
      const images: FileExport['images'] = [];
      let volume = 0;
      for (const id of ids) {
        const object = await media.bucket.head(draftMedia(media.siteId, id));
        const ext = ({ 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' } as Record<string, string>)[object?.httpMetadata?.contentType ?? ''];
        if (!object || !ext) throw new HttpError(422, 'Une image utilisée par le projet est indisponible.');
        volume += object.size;
        if (volume > 24_000_000) throw new HttpError(413, 'Les images dépassent 24 Mo. Réduisez le poids de l’export.');
        images.push({ id, path: `media/${id}.${ext}`, size: object.size });
      }
      const paths = new Map(images.map(item => [item.id, `/${item.path}`]));
      const pages = draft.document.pages.flatMap(page => locales.map(lang => ({ path: `${pagePath('', page, lang).slice(1)}index.html`, text: inspectHtml(draft.document, page, lang, id => paths.get(id) ?? '', '') })));
      return json({ revision: draft.revision, files: [...sourceTree(draft).values()].map(({ path, text }) => ({ path, text })), pages, images, illustration: draft.document.art } satisfies FileExport);
    }
    if (path === `${base}/proposals` && method === 'GET') return json({ proposals: (this.kv.get<string[]>(indexKey) ?? []).flatMap(id => {
      const item = this.kv.get<FileProposal>(key(id));
      if (!item) return [];
      const { changes, ...meta } = item;
      return [{ ...meta, count: changes.length }];
    }) });
    if (path === `${base}/proposals` && method === 'POST') {
      const input = z.strictObject({ revision: version, edits: fileEdits }).parse(await readJson(request));
      return json(this.stage(input.revision, input.edits, 'Modifications manuelles'), 201);
    }
    if (path === `${base}/agent` && method === 'POST') return this.agent(request);
    const match = path.match(proposalRoute);
    if (match && method === 'GET' && match[2] !== '/apply') {
      const entry = this.kv.get<FileProposal>(key(match[1]));
      if (!entry) throw new HttpError(404, 'Proposition introuvable.');
      if (match[2] === '/preview') {
        const draft = this.draft(); this.check(draft, entry.revision);
        if (entry.status !== 'review' || !entry.changes.some(change => change.affectsSite)) throw new HttpError(422, 'Ce lot ne modifie pas le rendu du site.');
        return json({ document: mergeFiles(draft, proposalEdits(entry)).document });
      }
      return json(entry);
    }
    if (match && (method === 'DELETE' && !match[2] || method === 'POST' && match[2] === '/apply')) return this.storage.transactionSync(() => {
      const entry = this.kv.get<FileProposal>(key(match[1]));
      if (!entry) throw new HttpError(404, 'Proposition introuvable.');
      const draft = this.draft();
      if (method === 'DELETE' && entry.status === 'review') { this.kv.put(key(entry.id), { ...entry, status: 'discarded' }); return json({ discarded: true }); }
      if (method === 'POST' && entry.status === 'applied' && draft.revision === entry.appliedRevision) return json(draft);
      if (entry.status !== 'review') throw new HttpError(409, 'Cette proposition est déjà traitée.');
      this.check(draft, entry.revision);
      const result = mergeFiles(draft, proposalEdits(entry));
      const saved = saveVersion(this.kv, draft, result.document, undefined, result.files);
      this.kv.put(key(entry.id), { ...entry, status: 'applied', appliedRevision: saved.revision });
      return json(saved);
    });
    throw new HttpError(405, 'Opération fichiers non prise en charge.');
  }

  private async agent(request: Request) {
    const input = agentRequest.parse(await readJson(request));
    const catalog = await studioCatalog(this.env);
    const fixture = this.env.DEMO_MODE === '1' && this.env.HWS_RUNTIME !== 'authenticated' && this.env.HWS_TEST_FIXTURES === '1' && this.env.AI_MODE === 'test-fixture' && input.model === 'demo-direct';
    const model = fixture ? { label: 'Direct · Test', credits: 1 } : catalog.models.find(item => item.id === input.model && item.available);
    if (!model) throw new HttpError(503, 'Agent fichiers inactif : configurez un modèle IA avant l’envoi.');
    if (this.inFlight) throw new HttpError(429, 'Une demande fichiers est déjà en cours.');
    const draft = this.draft(); this.check(draft, input.revision);
    const context = agentFileContext(draft, input.targets, input.createOnly);
    this.inFlight = true;
    const id = `files:${crypto.randomUUID()}`;
    let reserved = false; let successful = false;
    try {
      reserved = await this.meter.reserve(id, model.label, model.credits ?? 1);
      const reply = fixture ? JSON.stringify({ edits: [{ kind: 'write', path: input.prompt.includes('hors périmètre') ? 'other/inattendu.js' : input.targets[0], text: '// Fichier de recette\n' }] }) : await gatewayService(this.env).planFiles(input.model, input.prompt, input.createOnly, context);
      let value: unknown;
      try { value = JSON.parse(reply); } catch { throw new HttpError(422, 'Le modèle n’a pas proposé un lot de fichiers valide.'); }
      const edits = parseAgentFileEdits(draft, input.targets, input.createOnly, value);
      const entry = this.stage(input.revision, edits, 'Proposition de l’agent'); successful = true;
      return json(entry, 201);
    } finally {
      if (reserved) await this.meter.settle(id, successful).catch(() => console.error('hws_files_settlement_pending'));
      this.inFlight = false;
    }
  }
}
