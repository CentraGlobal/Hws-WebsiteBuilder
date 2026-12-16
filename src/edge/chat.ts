/// <reference types="@cloudflare/workers-types" />
import { historyLimit, isTextTurn, sendInput, targetText, threadLimit, threadName, type Catalog, type ChatInput, type ChatTurn, type SendResult, type Thread, type ThreadSummary, type Turn } from '../site/assistant';
import { limits, type Draft } from '../site/document';
import { maxAgentBody, requestFingerprint, supportsStudioAction, visualLabel } from '../site/agent';
import type { FileEdit, FileProposal } from '../site/files';
import { HttpError, json, readJson, tokenPattern } from './http';
import { demoProvider, type CopyProvider } from './ai';
import { gatewayService, studioCatalog, type GatewayEnv } from './gateway';
import { checkAgentInput } from './agent-input';
import { prepareAgentRun } from './agent-run';
import { visualContext } from './vision';
import { readWebContext, sourceList, webEnabled, type WebEnv } from './web-reference';

const base = '/api/assistant';
const item = new RegExp(`^${base}/threads/(${tokenPattern})(/messages)?$`);
const indexKey = 'assistant:index:v1';
const threadKey = (id: string) => `assistant:turns:${id}`;
const fixtureCatalog: Catalog = { state: 'test', models: [
  { id: 'demo-direct', label: 'Direct · Test', description: 'Fixture réservée aux tests automatisés.', available: true, build: true, vision: true, pdf: true, reasoningEfforts: ['low', 'high'] },
  { id: 'demo-editorial', label: 'Éditorial · Test', description: 'Fixture texte, sans variante ni vision.', available: true, build: false },
] };

export type ChatEnv = GatewayEnv & WebEnv & { HWS_TEST_FIXTURES?: string; DEMO_MODE?: string; HWS_RUNTIME?: string };
type Meter = { reserve: (id: string, model: string, cost: number) => Promise<boolean>; settle: (id: string, success: boolean) => Promise<void> };
type StoredTurn = ChatTurn & { fingerprint?: string };
type StoredThread = ThreadSummary & { turns: StoredTurn[] };
const publicTurn = ({ fingerprint: _, ...turn }: StoredTurn): ChatTurn => turn;

export function isChatRoute(path: string) {
  return path === `${base}/models` || path === `${base}/threads` || item.test(path);
}

export class ChatRoutes {
  private inFlight?: { thread: string };

  constructor(private readonly storage: DurableObjectStorage, private readonly env: ChatEnv, private readonly meter?: Meter,
    private readonly stage?: (revision: number, edits: FileEdit[], title: string) => FileProposal) {}
  private get store() { return this.storage.kv; }
  private fixtures() { return this.env.DEMO_MODE === '1' && this.env.HWS_RUNTIME !== 'authenticated' && this.env.HWS_TEST_FIXTURES === '1' && this.env.AI_MODE === 'test-fixture'; }
  private async catalog() { return { ...(this.fixtures() ? fixtureCatalog : await studioCatalog(this.env)), webReferences: webEnabled(this.env, this.fixtures()) }; }
  private provider(): CopyProvider { return this.fixtures() ? demoProvider : gatewayService(this.env).provider; }

  private list() {
    return this.storage.transactionSync(() => {
      const current = this.store.get<ThreadSummary[]>(indexKey);
      if (current) return current;
      const id = crypto.randomUUID();
      const updatedAt = new Date().toISOString();
      const legacy = (this.store.get<Turn[]>('chat') ?? []).slice(-historyLimit).map(turn => ({ ...turn, createdAt: updatedAt }));
      const initial = [{ id, title: 'Conversation principale', updatedAt, count: legacy.length }];
      this.store.put(indexKey, initial);
      if (legacy.length) this.store.put(threadKey(id), legacy);
      this.store.delete('chat');
      return initial;
    });
  }

  private thread(id: string): StoredThread {
    const found = this.list().find(thread => thread.id === id);
    if (!found) throw new HttpError(404, 'Conversation introuvable.');
    return { ...found, turns: this.store.get<StoredTurn[]>(threadKey(id)) ?? [] };
  }

  private saveMeta(id: string, update: (current: ThreadSummary) => ThreadSummary) {
    const entries = this.store.get<ThreadSummary[]>(indexKey) ?? [];
    const current = entries.find(entry => entry.id === id);
    if (!current) throw new HttpError(404, 'Conversation introuvable.');
    const updated = update(current);
    this.store.put(indexKey, entries.map(entry => entry.id === id ? updated : entry));
    return updated;
  }

  async route(request: Request, path: string): Promise<Response> {
    const { method } = request;
    if (path === `${base}/models` && method === 'GET') return json(await this.catalog());
    if (path === `${base}/threads`) {
      if (method === 'GET') return json({ threads: this.list() });
      if (method === 'POST') {
        const input = threadName.parse(await readJson(request));
        this.list();
        return this.storage.transactionSync(() => {
          const entries = this.store.get<ThreadSummary[]>(indexKey) ?? [];
          if (entries.length >= threadLimit) throw new HttpError(422, 'Supprimez une conversation avant d’en créer une nouvelle.');
          const thread: ThreadSummary = { ...input, id: crypto.randomUUID(), updatedAt: new Date().toISOString(), count: 0 };
          this.store.put(indexKey, [thread, ...entries]);
          return json({ ...thread, turns: [] }, 201);
        });
      }
    }
    const match = path.match(item);
    if (!match) throw new HttpError(404, 'Route de conversation inconnue.');
    const [, id, messages] = match;
    if (messages && method === 'POST') return this.send(id, request);
    if (!messages && method === 'GET') { const thread = this.thread(id); return json({ ...thread, turns: thread.turns.map(publicTurn) } satisfies Thread); }
    if (!messages && method === 'PATCH') {
      const { title } = threadName.parse(await readJson(request));
      this.list();
      return this.storage.transactionSync(() => json(this.saveMeta(id, previous => ({ ...previous, title, updatedAt: new Date().toISOString() }))));
    }
    if (!messages && method === 'DELETE') {
      const entries = this.list();
      if (!entries.some(entry => entry.id === id)) throw new HttpError(404, 'Conversation introuvable.');
      if (this.inFlight?.thread === id) throw new HttpError(423, 'Attendez la réponse avant de supprimer cette conversation.');
      return this.storage.transactionSync(() => {
        this.store.put(indexKey, entries.filter(entry => entry.id !== id));
        this.store.delete(threadKey(id));
        return json({ deleted: true });
      });
    }
    throw new HttpError(405, 'Méthode non prise en charge.');
  }

  private async send(id: string, request: Request) {
    const { requestId, ...input } = sendInput.parse(await readJson(request, maxAgentBody));
    const fingerprint = await requestFingerprint(input);
    const catalog = await this.catalog();
    const thread = this.thread(id);
    if (catalog.state === 'inactive') throw new HttpError(503, 'Envoi bloqué : HWS n’a pas activé les API des modèles IA.');
    const replay = thread.turns.find(turn => turn.id === requestId);
    if (replay) {
      const { revision, page, section, lang, field, model, tone, prompt, range } = replay;
      if (replay.fingerprint ? fingerprint !== replay.fingerprint : JSON.stringify({ revision, page, section, lang, field, model, tone, prompt, range }) !== JSON.stringify(input)) throw new HttpError(409, 'Identifiant de message déjà utilisé.');
      await this.meter?.settle(`${id}:${requestId}`, true).catch(() => console.error('hws_meter_settlement_pending'));
      return json({ turn: publicTurn(replay), count: thread.count, updatedAt: thread.updatedAt } satisfies SendResult);
    }
    const enabled = catalog.models.find(model => model.id === input.model && model.available);
    if (!enabled) throw new HttpError(422, 'Ce modèle n’est pas autorisé ou n’est pas activé.');
    if (!supportsStudioAction(enabled, input.mode ?? 'content')) throw new HttpError(422, 'Ce modèle n’est pas compatible avec Build.');
    if (this.inFlight) throw new HttpError(429, 'Une réponse est déjà en cours sur ce projet.');
    const latest = this.store.get<Draft>('draft');
    if (!latest || latest.revision !== input.revision) throw new HttpError(409, 'Le brouillon a changé. Rechargez l’éditeur avant de renvoyer la demande.');
    const { attachments = [], web, mode, targets, createOnly: _createOnly, page: pageId, section: sectionId, lang, field, range, ...baseInput } = input;
    checkAgentInput(enabled, input.variant, attachments);
    const content = !mode || mode === 'content';
    const capture = attachments.find(item => item.kind === 'capture');
    const text: ChatInput | undefined = content && pageId && sectionId && lang && field ? { ...baseInput, page: pageId, section: sectionId, lang, field, range } : undefined;
    const page = text ? latest.document.pages.find(page => page.id === text.page) : undefined;
    const node = text ? page?.sections.find(section => section.id === text.section) : undefined;
    if (content && (!text || !node)) throw new HttpError(404, 'Le bloc ciblé n’existe plus.');
    if (text && capture) {
      visualContext(latest, capture.scope);
      if (capture.scope.page !== text.page || capture.scope.lang !== text.lang || !capture.scope.sections.includes(text.section)) throw new HttpError(422, 'La cible du texte doit être dans la zone capturée.');
    }
    const history = thread.turns.map(publicTurn);
    const agent = content ? undefined : prepareAgentRun(this.env, this.fixtures(), latest, input, history);
    const fieldBefore = text && node ? node[text.lang][text.field] : '';
    const before = text ? targetText(fieldBefore, text.range) : '';
    if (before === null) throw new HttpError(422, 'La sélection ne correspond plus au texte enregistré.');
    const budget = text ? limits[text.field] - fieldBefore.length + before.length : 0;
    this.inFlight = { thread: id };
    const operation = `${id}:${requestId}`;
    let reserved = false;
    let committed = false;
    try {
      reserved = await this.meter?.reserve(operation, enabled.label, enabled.credits ?? 1) ?? false;
      const pages = agent ? await readWebContext(this.env, web, this.fixtures()) : [];
      const result = agent ? await agent(pages) : { suggestion: await this.provider().suggest(before, text!, history.filter(isTextTurn), budget, attachments) };
      if (!result.suggestion.trim() || content && result.suggestion.length > budget) throw new HttpError(502, 'Le modèle a renvoyé une proposition vide ou trop longue.');
      const { entry, summary } = this.storage.transactionSync(() => {
        const proposal = 'proposal' in result && result.proposal;
        const proposalId = proposal ? this.stage?.(input.revision, proposal.edits, proposal.title).id : undefined;
        if (proposal && !proposalId) throw new HttpError(503, 'La revue des changements est indisponible.');
        const entry: StoredTurn = { ...(text ?? baseInput), mode, fingerprint, id: requestId, modelLabel: enabled.label, before,
          fieldBefore: text?.range ? fieldBefore : undefined, proposalId, attachmentNames: attachments.length ? attachments.map(item => item.name) : undefined,
          suggestion: result.suggestion, createdAt: new Date().toISOString(), ...(pages.length ? { webSources: sourceList(pages) } : {}),
          ...(text ? { targetLabel: node?.[text.lang].heading, pageLabel: page?.[text.lang].name }
            : capture ? { scope: 'capture', page: capture.scope.page, lang: capture.scope.lang, scopeLabel: visualLabel(capture.scope) }
              : targets ? { scope: 'files', scopeLabel: `${targets.length} fichier(s)` } : { scope: 'project', scopeLabel: 'Tout le projet' }) };
        const turns = [...thread.turns.slice(-(historyLimit - 1)), entry];
        const summary = this.saveMeta(id, previous => ({ ...previous, count: turns.length, updatedAt: entry.createdAt }));
        this.store.put(threadKey(id), turns);
        return { entry, summary };
      });
      committed = true;
      return json({ turn: publicTurn(entry), count: summary.count, updatedAt: summary.updatedAt } satisfies SendResult, 201);
    } finally {
      if (reserved) await this.meter?.settle(operation, committed).catch(() => console.error('hws_meter_settlement_pending'));
      this.inFlight = undefined;
    }
  }
}
