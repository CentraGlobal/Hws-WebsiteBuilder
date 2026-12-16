import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, CircleAlert, FileCode2, LockKeyhole, MessageSquare, PanelRightOpen, Plus, Sparkles } from 'lucide-react';
import { historyLimit, isTextTurn, replacementFor, threadLimit, type Catalog, type ChatTurn, type SendInput, type Thread, type ThreadSummary } from '../site/assistant';
import type { Locale, Page, Section } from '../site/document';
import { modeLabel } from '../site/agent';
import { ApiError, type projectApi } from './api';
import { Dialog, fieldLabels, IconLabel, type Selection } from './components';
import { AgentComposer, emptyContext, type AgentSeed, type ComposerContext } from './agent-composer';
import { WebSourceList } from './web-source-fields';
import './chat.css';

type Props = {
  api: ReturnType<typeof projectApi>; projectId: string; visible: boolean; page: Page; node: Section; lang: Locale; revision: number;
  projectName: string;
  dirty: boolean; locked: boolean; selection?: Selection; releasePassage: () => void;
  onApply: (turn: ChatTurn) => void; goToTarget: (turn: ChatTurn) => boolean; onStale: () => void;
  seed?: AgentSeed; consumeSeed: (seed: AgentSeed) => void; startCapture: () => void; onReview: (id: string) => void;
};

const localGet = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const localPut = (key: string, value: string | null) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* optional storage */ } };

const time = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const compactDate = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function ChatPanel(props: Props) {
  const { api, projectId, visible } = props;
  const prefix = `hws-chat-v1:${projectId}:`;
  const [catalog, setCatalog] = useState<Catalog>();
  const [threads, setThreads] = useState<ThreadSummary[]>();
  const [focused, setFocused] = useState(() => localGet(`${prefix}active`) ?? '');
  const [thread, setThread] = useState<Thread>();
  const [contexts, setContexts] = useState<Record<string, ComposerContext>>({});
  const [retryLoad, setRetryLoad] = useState(0);
  const [retryThread, setRetryThread] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [threadError, setThreadError] = useState('');
  const [dialog, setDialog] = useState<'threads' | 'create' | 'rename' | 'remove' | null>(null);
  const [operation, setOperation] = useState(false);
  const operationLock = useRef(false);
  const [operationError, setOperationError] = useState('');
  const [sending, setSending] = useState<{ prompt: string; model: string; mode?: SendInput['mode'] }>();
  const sendLock = useRef(false);
  const dataGeneration = useRef(0);
  const [announcement, setAnnouncement] = useState('');
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const generation = dataGeneration.current;
    void Promise.all([api.models(controller.signal), api.threads(controller.signal)]).then(([nextCatalog, data]) => {
      if (controller.signal.aborted) return;
      setCatalog(nextCatalog);
      if (generation === dataGeneration.current) setThreads(data.threads);
      setLoadError('');
    }, error => { if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : 'Impossible d’ouvrir le chat.'); });
    return () => controller.abort();
  }, [api, retryLoad, visible]);

  const active = threads?.find(item => item.id === focused) ?? threads?.[0];
  const activeId = active?.id;
  const current = thread?.id === activeId ? thread : undefined;
  useEffect(() => {
    if (!activeId || !visible) return;
    const controller = new AbortController();
    const generation = dataGeneration.current;
    localPut(`${prefix}active`, activeId);
    setThreadError('');
    void api.thread(activeId, controller.signal).then(next => {
      if (!controller.signal.aborted && generation === dataGeneration.current) setThread(next);
    }, error => {
      if (!controller.signal.aborted) setThreadError(error instanceof Error ? error.message : 'Impossible de charger la conversation.');
    });
    return () => controller.abort();
  }, [activeId, api, prefix, retryThread, visible]);

  function scrollLog() {
    const log = bottom.current?.parentElement;
    if (log) log.scrollTop = log.scrollHeight;
  }
  useEffect(() => { if (visible) scrollLog(); }, [visible, current?.id, current?.turns.length, sending]);

  function showDialog(kind: typeof dialog) { setOperationError(''); setDialog(kind); }
  async function changeThread(action: () => Promise<void>) {
    if (operationLock.current || sendLock.current) return;
    operationLock.current = true; setOperation(true); setOperationError('');
    try { dataGeneration.current++; await action(); setDialog(null); }
    catch (e) { setOperationError(e instanceof Error ? e.message : 'Impossible d’enregistrer la conversation.'); }
    finally { operationLock.current = false; setOperation(false); }
  }
  function saveTitle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get('title') ?? '').trim();
    if (!title) { setOperationError('Saisissez un nom pour cette conversation.'); return; }
    if (dialog === 'create') void changeThread(async () => {
      const next = await api.addThread(title);
      setThreads(items => [next, ...(items ?? [])]); setFocused(next.id); setThread(next); setAnnouncement(`Conversation « ${title} » créée.`);
    });
    if (dialog === 'rename' && activeId) void changeThread(async () => {
      const next = await api.renameThread(activeId, title);
      setThreads(items => items?.map(item => item.id === next.id ? next : item));
      setThread(prev => prev?.id === next.id ? { ...prev, ...next } : prev); setAnnouncement(`Conversation renommée « ${title} ».`);
    });
  }
  async function submit(input: SendInput, model: string) {
    if (!activeId || sendLock.current || operationLock.current) return false;
    sendLock.current = true;
    setSending({ prompt: input.prompt, model, mode: input.mode });
    try {
      const { turn, count, updatedAt } = await api.suggest(activeId, input);
      dataGeneration.current++;
      setThread(prev => prev?.id !== activeId ? prev : { ...prev, count, updatedAt, turns: [...prev.turns.filter(item => item.id !== turn.id).slice(-(historyLimit - 1)), turn].sort((a,b) => a.createdAt.localeCompare(b.createdAt)) });
      setThreads(items => items?.map(item => item.id === activeId ? { ...item, updatedAt, count } : item));
      setAnnouncement(turn.mode === 'plan' ? 'Le plan est prêt. Aucune modification du site.' : 'Une proposition est prête. Vérifiez-la avant de l’appliquer.');
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && /^(Le brouillon a changé\.|Une autre version a été enregistrée\.)/.test(error.message)) props.onStale();
      throw error;
    } finally { setSending(undefined); sendLock.current = false; }
  }

  const resolved = !!catalog && !!threads;
  return <div className="chat-panel">
    <header className="chat-heading">
      <h3 className="sr-only">Assistant IA</h3>
      <button className="chat-thread" type="button" aria-haspopup="dialog" disabled={!resolved || !!sending || !active} onClick={() => showDialog('threads')}><MessageSquare size={15}/><span>{active?.title ?? 'Conversations du site'}</span><ChevronDown size={14}/><IconLabel> — Gérer les conversations</IconLabel></button>
      <button type="button" className="icon-button" title="Nouvelle conversation" disabled={!resolved || !!sending || (threads?.length ?? 0) >= threadLimit} onClick={() => showDialog('create')}><Plus size={19}/><IconLabel>Nouvelle conversation</IconLabel></button>
    </header>
    <p role="status" className="sr-only">{announcement}</p>
    {loadError && <div className="chat-banner" data-tone="error"><CircleAlert size={16}/><div><p role="alert">{loadError}</p><button className="button quiet" type="button" onClick={() => setRetryLoad(value => value + 1)}>Recharger le chat</button></div></div>}
    {!loadError && !resolved && <p className="chat-empty" role="status">Chargement des conversations…</p>}
    {resolved && <>
      {catalog.state === 'inactive' && <div className="chat-banner" data-tone="inactive"><LockKeyhole size={14}/><div><strong>API IA non activées</strong><p>Rédigez votre demande ici, sans envoi.</p></div></div>}
      {catalog.state === 'test' && <p className="chat-banner" data-tone="inactive">Environnement de test automatisé, sans appels fournisseur.</p>}
      {!active && <div className="chat-empty"><MessageSquare size={21} aria-hidden="true"/><p>Créez une conversation pour commencer.</p><button type="button" className="button secondary" onClick={() => showDialog('create')}>Créer une conversation</button></div>}
      {threadError && <div role="alert" className="chat-empty"><p>{threadError}</p><button type="button" className="button secondary" onClick={() => setRetryThread(value => value + 1)}>Réessayer</button></div>}
      {active && !current && !threadError && <p role="status" className="chat-empty">Chargement de la conversation…</p>}
      {current && <>
        <section className="chat-log" aria-label="Historique de conversation" tabIndex={0} data-empty={!current.turns.length && !sending}>
          {!current.turns.length && !sending && <div className="chat-empty"><span className="chat-symbol"><Sparkles size={18} aria-hidden="true"/></span><strong>Aucun message</strong><p>Décrivez votre objectif. Ajoutez un fichier ou une capture si nécessaire.</p></div>}
          {current.turns.map(turn => <ChatMessage key={turn.id} turn={turn} props={props} sending={!!sending} announce={setAnnouncement}/>)}
          {sending && <div className="chat-turn"><p className="chat-user">{sending.prompt}</p><p className="chat-reply" role="status">{sending.model} {sending.mode === 'plan' ? 'prépare un plan…' : 'prépare une proposition…'}</p></div>}
          <div ref={bottom}/>
        </section>
        <AgentComposer key={current.id} storageKey={`${prefix}${current.id}`} {...props} catalog={catalog} busy={!!sending} send={submit}
          context={contexts[current.id] ?? emptyContext} changeContext={update => setContexts(old => ({ ...old, [current.id]: update(old[current.id] ?? emptyContext) }))}/>
      </>}
    </>}
    {dialog && <Dialog key={dialog} close={() => { if (!operationLock.current) showDialog(null); }} title={{ threads: 'Conversations du site', create: 'Nouvelle conversation', rename: 'Renommer la conversation', remove: 'Supprimer la conversation ?' }[dialog]}>
      {dialog === 'threads' && <>
        <ul className="chat-thread-list">{threads?.map(item => <li key={item.id}><button type="button" aria-current={activeId === item.id} onClick={() => { setFocused(item.id); showDialog(null); }}><MessageSquare size={17}/><span><strong>{item.title}</strong><small>{item.count ? `${item.count} demandes · ` : ''}{compactDate.format(new Date(item.updatedAt))}</small></span></button></li>)}</ul>
        <div className="chat-dialog-actions"><button type="button" className="button secondary" disabled={(threads?.length ?? 0) >= threadLimit} onClick={() => showDialog('create')}><Plus size={16}/> Nouvelle conversation</button>
          {active && <><button type="button" className="button secondary" onClick={() => showDialog('rename')}>Renommer</button><button type="button" className="button secondary" onClick={() => showDialog('remove')}>Supprimer</button></>}</div>
      </>}
      {(dialog === 'create' || dialog === 'rename') && <form className="dialog-form" onSubmit={saveTitle}>
        <label className="form-label">Nom de la conversation<input name="title" autoFocus required maxLength={70} defaultValue={dialog === 'rename' ? active?.title : ''} disabled={operation}/></label>
        {operationError && <p className="inline-error" role="alert">{operationError}</p>}
        <button type="submit" className="button primary" disabled={operation}>{dialog === 'rename' ? 'Enregistrer le nom' : 'Créer la conversation'}</button>
      </form>}
      {dialog === 'remove' && active && <><p>« {active.title} » et ses messages seront définitivement supprimés. Les changements déjà appliqués au site seront conservés.</p>
        {operationError && <p className="inline-error" role="alert">{operationError}</p>}
        <button className="button danger" type="button" disabled={operation} onClick={() => void changeThread(async () => {
          await api.deleteThread(active.id); localPut(`${prefix}${active.id}`, null);
          setContexts(old => Object.fromEntries(Object.entries(old).filter(([id]) => id !== active.id)));
          setThreads(items => items?.filter(item => item.id !== active.id)); setFocused(''); setThread(undefined); setAnnouncement('Conversation supprimée.');
        })}>Confirmer la suppression</button></>}
    </Dialog>}
  </div>;
}

function ChatMessage({ turn, props, sending, announce }: { turn: ChatTurn; props: Props; sending: boolean; announce: (message: string) => void }) {
  const content = isTextTurn(turn);
  const same = turn.page === props.page.id && turn.section === props.node.id && turn.lang === props.lang;
  const applicable = content && same && replacementFor(props.node[turn.lang], turn) !== null;
  return <article className="chat-turn">
    <div className="chat-user"><span>Vous <time dateTime={turn.createdAt}>{time.format(new Date(turn.createdAt))}</time></span><p>{turn.prompt}</p>
      {turn.attachmentNames?.length ? <p className="agent-attachment-history">Pièces jointes : {turn.attachmentNames.join(', ')}</p> : null}</div>
    <div className="chat-reply"><span className="chat-author"><Sparkles size={14}/><strong>{turn.modelLabel ?? turn.model} · {content ? `${turn.lang.toUpperCase()} · ${fieldLabels[turn.field]}` : `${modeLabel[turn.mode ?? 'plan']} · ${turn.scopeLabel ?? 'Tout le projet'}`}</strong>{turn.variant && <span className="agent-effort">{turn.variant}</span>}</span>
      <p className="proposed-text">{turn.suggestion}</p>
      {!!turn.webSources?.length && <WebSourceList sources={turn.webSources}/>}
      {turn.proposalId && <button className="button secondary agent-review" type="button" onClick={() => props.onReview(turn.proposalId!)}><FileCode2 size={16}/> Examiner les changements</button>}
      {content && <><details className="chat-compare"><summary>Comparer avec l’original</summary><p><strong>Avant</strong><span>{turn.before || 'Champ vide'}</span></p><p><strong>Après</strong><span>{turn.suggestion}</span></p></details>
      {same ? <><button className="button quiet" type="button" disabled={!applicable || sending || props.locked} onClick={() => props.onApply(turn)}>{turn.range ? 'Remplacer ce passage' : 'Appliquer à ce bloc'}</button>
        {!applicable && <p className="small muted">Champ modifié depuis la demande ou proposition identique.</p>}</>
        : <button className="button quiet" type="button" disabled={sending} onClick={() => { if (!props.goToTarget(turn)) announce('Le bloc d’origine a été supprimé. La proposition ne peut pas être appliquée.'); }}><PanelRightOpen size={15}/> Sélectionner le bloc d’origine</button>}</>}
    </div>
  </article>;
}
