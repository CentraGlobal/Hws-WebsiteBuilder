import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowUpRight, BoxSelect, Check, CircleHelp, Code2, Eye, FileText, Globe2, History, Image as ImageIcon, Layers3, Monitor, MousePointer2, Palette, PanelLeft, PanelRight, Settings2, Smartphone, Sparkles, X } from 'lucide-react';
import { SiteView, labels } from '../site/view';
import { librarySection, makeSlug, removeActions, section, siteLimits, siteSchema, type Locale, type Section, type Site, type SiteAction } from '../site/document';
import { isTextTurn, replacementFor, type ChatTurn } from '../site/assistant';
import { isPending, type PublishJob } from '../site/publishing';
import { commerceApi, projectApi, ApiError, type WorkspaceState } from './api';
import type { CommerceSummary } from '../site/commerce';
import { ContentEditor, Dialog, IconLabel, Sidebar, type Panel, type Selection } from './components';
import { ChatPanel } from './chat';
import { MediaLibrary } from './media';
import { Brand } from './studio-identity';
import { Attribution } from '../site/view';
import { CodeView, HistoryView } from './workbench-views';
import { AppearanceControl } from './appearance';
import { StudioMenu, StudioSelect } from './studio-controls';
import { FileStudio } from './file-studio';
import type { AgentSeed } from './agent-composer';
import { pageSource, type FileProposal } from '../site/files';
import type { Draft } from '../site/document';
import { CommandPalette } from './command-palette';
import { ReleaseCheck } from './release-review';
import { SectionEntries, SectionGallery } from './sections';
import { useDraftJournal } from './draft-journal';
import type { ReviewIssue } from '../site/review';
import { BuildProgress } from './build-progress';
import { WebSourceList } from './web-source-fields';
import { CaptureLayer } from './preview-capture';
import AgentStudio from './agent-studio';
import { HistoricalConversations } from './historical-conversations';
import './atelier.css';

function ProjectOptions({ showOffline, busy, open }: { showOffline: boolean; busy: boolean; open: (modal: Modal) => void }) {
  return <StudioMenu label="Options du projet" className="project-options-toggle" icon={<Settings2 size={18}/>} actions={[
    { label: 'Styles du site', icon: <Palette size={16}/>, disabled: busy, run: () => open('design') },
    { label: 'Historique des versions', icon: <History size={16}/>, run: () => open('history') },
    { label: 'Brief privé', icon: <FileText size={16}/>, run: () => open('brief') },
    { label: 'Aide', icon: <CircleHelp size={16}/>, run: () => open('help') },
    ...(showOffline ? [{ label: 'Mettre hors ligne', icon: <Globe2 size={16}/>, danger: true, disabled: busy, run: () => open('offline') }] : []),
  ]}/>;
}

type Modal = 'page' | 'section' | 'help' | 'publish' | 'offline' | 'page-settings' | 'remove-page' | 'remove-section' | 'design' | 'action' | 'media' | 'history' | 'brief' | null;
type View = 'preview' | 'code';

export default function Studio({ projectId, legacyComposer = false }: { projectId: string; legacyComposer?: boolean }) {
  const api = useMemo(() => projectApi(projectId), [projectId]);
  const [remote, setRemote] = useState<WorkspaceState>();
  const [fileProposal, setFileProposal] = useState<FileProposal>();
  const [agentSeed, setAgentSeed] = useState<AgentSeed>();
  const clearProposal = useCallback(() => setFileProposal(undefined), []);
  const [visitedCode, setVisitedCode] = useState(false);
  const [commerce, setCommerce] = useState<CommerceSummary>();
  const { site, edit: setSite, replace: replaceSite, acknowledge: acknowledgeSave, undo, redo, canUndo, canRedo } = useDraftJournal();
  const [pageId, setPageId] = useState('');
  const [nodeId, setNodeId] = useState('');
  const [lang, setLang] = useState<Locale>('fr');
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [panel, setPanel] = useState<Panel>(legacyComposer ? 'canvas' : 'chat');
  const [view, setView] = useState<View>('preview');
  const [rail, setRail] = useState<'chat' | 'sections' | 'closed'>('chat');
  const [inspector, setInspector] = useState(false);
  const [selecting, setSelecting] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [buildNotice, setBuildNotice] = useState('');
  const [showConversations, setShowConversations] = useState(false);
  const [railWidth, setRailWidth] = useState(340);
  const shell = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection>();
  const [targetType, setTargetType] = useState<SiteAction['target']['type']>('page');
  const [modal, setModal] = useState<Modal>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const pending = useRef(false);

  const perform = useCallback(async (operation: () => Promise<void>) => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true); setMessage(''); setError('');
    try { await operation(); return true; }
    catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Une erreur est survenue.');
      if (cause instanceof ApiError && cause.status === 409) setConflict(true);
      return false;
    } finally { setBusy(false); pending.current = false; }
  }, []);

  const load = useCallback(() => perform(async () => {
    const next = await api.workspace();
    setRemote(next); replaceSite(next.document); setConflict(false);
    void commerceApi.summary().then(setCommerce, () => undefined);
  }), [perform, api, replaceSite]);
  useEffect(() => { void load(); }, [load]);
  const building = legacyComposer && remote?.build && remote.build.state !== 'ready' && remote.build.state !== 'failed';
  useEffect(() => {
    if (!building) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        const { build } = await api.build(controller.signal);
        if (controller.signal.aborted) return;
        if (build?.state === 'ready') {
          const next = await api.workspace();
          if (!controller.signal.aborted) { setRemote(next); replaceSite(next.document); setBuildNotice(''); }
          return;
        }
        setRemote(previous => previous && { ...previous, build }); setBuildNotice('');
        if (build?.state === 'failed') return;
        timer = setTimeout(tick, 450);
      } catch {
        if (!controller.signal.aborted) { setBuildNotice('Connexion interrompue. Nouvelle vérification en cours.'); timer = setTimeout(tick, 2000); }
      }
    }
    timer = setTimeout(tick, 250);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, building, replaceSite]);
  const jobId = remote?.publicationJob?.id;
  const jobPending = isPending(remote?.publicationJob);
  const [publicationNotice, setPublicationNotice] = useState('');
  const updateJob = useCallback((job: PublishJob) => {
    setRemote(previous => previous && { ...previous, publicationJob: job, ...(job.state === 'published' ? { publication: job.publication } : {}) });
  }, []);
  useEffect(() => {
    if (!jobId || !jobPending) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      try {
        const job = await api.publication(controller.signal);
        if (controller.signal.aborted) return;
        if (job) { updateJob(job); setPublicationNotice(''); }
        if (!job || !isPending(job)) return;
        timer = setTimeout(check, 900);
      } catch {
        if (controller.signal.aborted) return;
        setPublicationNotice('Statut momentanément indisponible. Nouvelle vérification en cours.');
        timer = setTimeout(check, 3000);
      }
    }
    timer = setTimeout(check, 500);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, jobPending, updateJob, api]);
  const dirty = !!site && remote?.document !== site;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (!remote || !site) return <main className="loading"><Brand/>
    <p role={error ? 'alert' : 'status'}>{error || 'Ouverture de votre espace…'}</p>
    {error && <><button type="button" className="button primary" onClick={() => void load()}>Réessayer</button><a className="button secondary" href="/">Retour aux sites web</a></>}
  </main>;
  if (legacyComposer && remote.build && remote.build.state !== 'ready') return <BuildProgress name={site.name} build={remote.build} notice={error || buildNotice} busy={busy} retry={() => void perform(async () => {
    const { build } = await api.retryBuild();
    setRemote(previous => previous && { ...previous, build });
  })}/>;

  const page = site.pages.find(item => item.id === pageId) ?? site.pages[0];
  const node = page.sections.find(item => item.id === nodeId) ?? page.sections[0];
  const selectedText = selection && selection.page === page.id && selection.node === node.id && selection.lang === lang && selection.full === node[lang][selection.field] ? selection : undefined;
  const published = remote.publication;
  const selectNode = (next: Section) => { setNodeId(next.id); setInspector(true); setPanel('tools'); };
  const selectPage = (id: string, locale: Locale) => { setPageId(id); setLang(locale); setNodeId(''); };
  const updateNode = (id: string, replace: (current: Section) => Section, group?: string) => setSite(previous => {
    const index = previous?.pages.findIndex(item => item.sections.some(current => current.id === id)) ?? -1;
    if (!previous || index < 0) return previous;
    const pages = [...previous.pages];
    pages[index] = { ...pages[index], sections: pages[index].sections.map(current => current.id === id ? replace(current) : current) };
    return { ...previous, pages };
  }, group);
  const editNode = (replacement: Section) => updateNode(replacement.id, () => replacement, `node:${replacement.id}`);
  const save = () => perform(async () => {
    const validated = siteSchema.safeParse(site);
    if (!validated.success) throw new Error('Vérifiez que le nom du site et les titres des blocs ne sont pas vides dans les deux langues.');
    const next = await api.save({ document: validated.data, revision: remote.revision });
    setRemote(prev => prev && { ...prev, ...next });
    acknowledgeSave(site, next.document); setConflict(false); setMessage('Brouillon enregistré.');
  });
  const publish = () => perform(async () => {
    updateJob(await api.publish(remote.revision));
    setModal(null);
  });
  const offline = () => perform(async () => {
    await api.offline();
    setRemote(previous => previous && { ...previous, publication: null, publicationJob: null });
    setMessage('Le site n’est plus accessible via son URL publique. Le brouillon est intact.'); setModal(null);
  });
  const openChat = () => { setRail('chat'); setInspector(false); setPanel('chat'); };
  const showPanel = (key: Panel) => {
    if (key === 'chat') { openChat(); return; }
    if (key === 'sections') setRail('sections');
    if (key === 'tools') setInspector(true);
    if (key === 'canvas') { setInspector(false); setView('preview'); }
    setPanel(key);
  };
  const changeView = (next: View) => { if (next === 'code') { setVisitedCode(true); setCapturing(false); } setView(next); setInspector(false); setPanel('canvas'); };
  const focusCanvas = () => { changeView('preview'); setRail('closed'); };
  const jumpReview = (item: ReviewIssue) => {
    if (!item.page) return;
    setPageId(item.page); if (item.lang) setLang(item.lang);
    setView('preview'); setModal(null); setInspector(true); setPanel('tools'); setNodeId(item.section ?? '');
  };
  const handleFileSave = (saved: Draft) => {
    setRemote(previous => previous && { ...previous, document: saved.document, revision: saved.revision });
    replaceSite(saved.document); setConflict(false);
  };
  const mentionFile = (path: string) => { setAgentSeed({ kind: 'file', path }); openChat(); };
  const prepareFromBrief = () => {
    if (!site.brief) return;
    setAgentSeed({ kind: 'brief', text: `À partir du brief ci-dessous, propose dans site.json une structure FR/EN adaptée au projet. Garde les routes existantes quand elles sont pertinentes et n’invente ni coordonnées ni avis.\n\nBrief :\n${site.brief}` });
    setModal(null); openChat();
  };
  const startCapture = () => { if (!dirty && !busy && !conflict) { changeView('preview'); setCapturing(true); } };
  const resizeRail = (width: number) => setRailWidth(Math.min(490, Math.max(290, width)));
  const restore = (from: number) => perform(async () => {
    const next = await api.restore(remote.revision, from);
    setRemote(previous => previous && { ...previous, ...next }); replaceSite(next.document); setSelection(undefined); setPageId(''); setNodeId(''); setModal(null);
    setMessage('Version restaurée dans le brouillon. Le site publié reste inchangé.');
  });
  const apply = (turn: ChatTurn) => {
    if (!isTextTurn(turn) || turn.page !== page.id || turn.section !== node.id || turn.lang !== lang) return;
    const replacement = replacementFor(node[lang], turn);
    if (replacement === null) return;
    editNode({ ...node, [lang]: { ...node[lang], [turn.field]: replacement } });
    setSelection(undefined);
    setInspector(true); setPanel('tools'); setMessage('Proposition appliquée au brouillon. Enregistrez pour la conserver.');
  };
  const goToTarget = (turn: ChatTurn) => {
    if (!isTextTurn(turn) || !site.pages.some(item => item.id === turn.page && item.sections.some(section => section.id === turn.section))) return false;
    setPageId(turn.page); setLang(turn.lang); setNodeId(turn.section); setSelection(undefined); setView('preview'); return true;
  };
  const previewSite = <SiteView site={site} page={page} lang={lang} base="" selected={selecting && inspector && !capturing ? node.id : undefined} imageUrl={api.imageUrl}
    onSelect={selecting && !capturing ? selectNode : undefined} onPage={selectPage}/>;
  const move = (delta: number, from = node.id) => {
    const index = page.sections.findIndex(item => item.id === from);
    const destination = index + delta;
    if (index < 1 || destination < 1 || destination >= page.sections.length) return;
    const sections = [...page.sections];
    const [moved] = sections.splice(index, 1);
    sections.splice(destination, 0, moved);
    setSite({ ...site, pages: site.pages.map(item => item.id === page.id ? { ...page, sections } : item) });
  };

  function addPage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!site || site.pages.length >= 8) return;
    const form = new FormData(event.currentTarget);
    const fr = String(form.get('fr') ?? '').trim(); const en = String(form.get('en') ?? '').trim();
    const frSlug = makeSlug(fr); const enSlug = makeSlug(en);
    if (!frSlug || !enSlug || site.pages.some(item => item.fr.slug === frSlug || item.en.slug === enSlug)) {
      event.currentTarget.querySelector<HTMLElement>('[role=alert]')!.textContent = 'Choisissez deux noms qui donnent des adresses uniques et non vides.';
      return;
    }
    const next = { id: crypto.randomUUID(), fr: { name: fr, slug: frSlug }, en: { name: en, slug: enSlug }, sections: [section('hero', ['', fr, ''], ['', en, ''])] };
    setSite({ ...site, pages: [...site.pages, next] }); selectPage(next.id, lang); setPanel('canvas'); setModal(null);
  }
  function addSection(kind: Exclude<Section['kind'], 'hero'>) {
    if (!page || !site || page.sections.length >= siteLimits.sections) return;
    const next = librarySection(kind);
    setSite({ ...site, pages: site.pages.map(item => item.id === page.id ? { ...item, sections: [...item.sections, next] } : item) });
    selectNode(next); setModal(null);
  }
  function duplicateSection() {
    if (!site || node.kind === 'hero' || page.sections.length >= siteLimits.sections) return;
    const copy = { ...node, id: crypto.randomUUID(), anchor: undefined, menu: undefined, entries: node.entries?.map(item => ({ ...item, id: crypto.randomUUID() })) };
    const sections = [...page.sections];
    sections.splice(sections.findIndex(item => item.id === node.id) + 1, 0, copy);
    setSite({ ...site, pages: site.pages.map(item => item.id === page.id ? { ...item, sections } : item) });
    selectNode(copy);
  }

  function savePageSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!site) return;
    const form = new FormData(event.currentTarget);
    const update = (locale: Locale) => ({ name: String(form.get(`${locale}-name`)).trim(), slug: page.id === site.pages[0].id ? '' : String(form.get(`${locale}-slug`)).trim().toLowerCase() });
    const fr = update('fr'), en = update('en');
    const pages = site.pages.map(other => other.id === page.id ? { ...other, fr, en } : other);
    if (!siteSchema.safeParse({ ...site, pages }).success) {
      event.currentTarget.querySelector<HTMLElement>('[role=alert]')!.textContent = 'Vérifiez les noms et les adresses : lettres minuscules, chiffres ou tirets, sans doublon.';
      return;
    }
    setSite({ ...site, pages }); setModal(null);
  }
  function setAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const action: SiteAction = { fr: String(form.get('action-fr') ?? '').trim(), en: String(form.get('action-en') ?? '').trim(),
      target: targetType !== 'external' ? { type: targetType, id: String(form.get('action-page') ?? '') } : { type: 'external', url: String(form.get('action-url') ?? '').trim() } };
    const next = { ...node, action };
    if (!site || !siteSchema.safeParse({ ...site, pages: site.pages.map(item => ({ ...item, sections: item.sections.map(section => section.id === next.id ? next : section) })) }).success) {
      event.currentTarget.querySelector<HTMLElement>('[role=alert]')!.textContent = 'Entrez un libellé dans chaque langue et choisissez une destination valide.';
      return;
    }
    editNode(next); setModal(null);
  }

  const publicCommands = [
    { id: 'preview', label: 'Ouvrir l’aperçu', detail: 'Voir le site en cours', run: () => changeView('preview') },
    { id: 'canvas', label: 'Se concentrer sur le canevas', detail: 'Fermer les panneaux et voir la page entière', run: focusCanvas },
    { id: 'chat', label: legacyComposer ? 'Ouvrir le chat IA' : 'Ouvrir le terminal de l’agent', detail: legacyComposer ? 'Conversations, modes et pièces jointes' : 'Consigne et activité du service d’agents', run: openChat },
    ...(!legacyComposer ? [{ id: 'archived-chat', label: 'Anciennes conversations', detail: 'Lecture seule', run: () => setShowConversations(true) }] : []),
    { id: 'files', label: 'Ouvrir les fichiers', detail: 'Code et changements du projet', run: () => changeView('code') },
    { id: 'history', label: 'Consulter les versions', detail: 'Historique et restauration', run: () => setModal('history') },
    { id: 'brief', label: 'Lire le brief privé', detail: 'Objectif, public et message à transmettre', run: () => setModal('brief') },
    ...(canUndo && !busy ? [{ id: 'undo', label: 'Annuler la dernière modification', detail: 'Historique local du brouillon, sans toucher au site publié', run: undo }] : []),
    ...(canRedo && !busy ? [{ id: 'redo', label: 'Rétablir la dernière modification', detail: 'Rétablir dans le brouillon', run: redo }] : []),
    ...(!busy && !conflict && dirty && commerce?.canEdit !== false ? [{ id: 'save', label: 'Enregistrer le brouillon', detail: 'Conserver la révision dans le Studio', run: () => void save() }] : []),
    ...(!busy && !dirty && !conflict && !jobPending ? [{ id: 'publish', label: 'Vérifier et publier', detail: 'Vérifier la révision enregistrée avant mise en ligne', run: () => setModal('publish') }] : []),
    ...site.pages.map(item => ({ id: item.id, label: `Ouvrir ${item[lang].name}`, detail: 'Page du site', run: () => { selectPage(item.id, lang); changeView('preview'); } })),
  ];
  return <div className="editor-shell lab atelier" ref={shell} style={{ '--rail-width': `${railWidth}px` } as CSSProperties}>
    <a className="skip" href="#canvas" onClick={event => { event.preventDefault(); changeView('preview'); requestAnimationFrame(() => document.getElementById('canvas')?.focus()); }}>Aller à l’éditeur</a>
    <header className="lab-header">
      <div className="identity"><a className="icon-button back-to-sites" href="/" title="Tous les sites"><ArrowLeft size={18}/><IconLabel>Tous les sites</IconLabel></a><Brand/>
        <span className="lab-divider"/><label className="lab-project"><IconLabel>Nom du site</IconLabel><input aria-label="Nom du site" value={site.name} title={site.name} maxLength={48} disabled={busy || commerce?.canEdit === false} onChange={event => setSite({ ...site, name: event.target.value })}/></label></div>
      <nav className="lab-segments lab-views" aria-label="Espace de travail">
        {([['preview', Eye, 'Aperçu'], ['code', Code2, 'Code']] as const).map(([key, Icon, label]) => <button key={key} type="button" aria-pressed={view === key} onClick={() => changeView(key)}><Icon size={15}/>{label}</button>)}
      </nav>
      <div className="top-actions">
        <CommandPalette actions={publicCommands} suspended={!!modal || showConversations}/>
        <AppearanceControl/>
        <ProjectOptions showOffline={!!published} busy={busy || jobPending} open={setModal}/>
        {published && <a className="button secondary view-live" href={remote.sitePath} target="_blank" rel="noopener noreferrer" aria-label="Voir le site"><ArrowUpRight size={16}/><span>Voir le site</span></a>}
        <button className="button primary lab-publish" type="button" aria-label="Publier le site" disabled={busy || dirty || conflict || jobPending} onClick={() => setModal('publish')}><Globe2 size={16}/> Publier</button>
      </div>
    </header>
    <div className="lab-utility">
      <div className="lab-status" aria-live="polite">
        {!legacyComposer && <span className="status-chip" data-tone="neutral"><i/> Brouillon hérité</span>}
        <span>{dirty ? <><span className="dot pending"/> Modifications à enregistrer</> : <><Check size={14}/> Brouillon enregistré</>}</span>
        {published && <span className="publish-state"><Globe2 size={14}/> Version {published.revision} en ligne (local)</span>}
        {jobPending && <span><span className="dot pending"/> Publication {remote.publicationJob?.state === 'running' ? 'en cours' : 'en attente'}…</span>}
        {publicationNotice && jobPending && <span>{publicationNotice}</span>}
        {message && <span className="feedback">{message}</span>}
        {legacyComposer && !!remote.build?.webSources?.length && <WebSourceList sources={remote.build.webSources}/>}
        {commerce && !commerce.canPublish && <a className="commerce-link" href="/?vue=offre">{commerce.status === 'trial' ? 'Essai · aperçu privé' : 'Offre et crédits'}</a>}
      </div>
      <div className="lab-project-actions">
        <button className="button secondary save" type="button" disabled={!dirty || busy || conflict || commerce?.canEdit === false} onClick={() => void save()}><ArrowDownToLine size={15}/> Enregistrer</button>
      </div>
    </div>
    {remote.publicationJob?.state === 'failed' && <div className="errorbar" role="alert"><span>Publication : {remote.publicationJob.error}</span><button type="button" className="button secondary" disabled={busy || dirty || conflict} onClick={() => void publish()}>Réessayer la publication</button></div>}
    {error && <div className="errorbar" role="alert"><span>{error}</span>{conflict && <button className="button secondary" type="button" onClick={() => void load()}>Recharger et abandonner mes modifications locales</button>}</div>}
    <div className="lab-mobile-tabs" role="group" aria-label="Vues de l’éditeur">
      {([['chat', Sparkles, legacyComposer ? 'Chat' : 'Agent'], ['sections', Layers3, 'Structure'], ['tools', PanelRight, 'Édition']] as const).map(([key, Icon, label]) => <button key={key} type="button" aria-pressed={panel === key} onClick={() => showPanel(key)}><Icon size={16}/>{label}</button>)}
    </div>
    <div className="lab-grid" data-panel={panel} data-rail={rail} data-inspector={inspector && view === 'preview'}>
      <div className="lab-rail">
        <div className="lab-rail-head"><div className="lab-segments" role="group" aria-label="Panneau latéral">
          <button type="button" aria-label={legacyComposer ? 'Ouvrir le chat IA' : 'Ouvrir le terminal de l’agent'} aria-pressed={rail === 'chat'} onClick={openChat}><Sparkles size={15}/> {legacyComposer ? 'Chat' : 'Agent'}</button>
          <button type="button" aria-pressed={rail === 'sections'} onClick={() => { setRail('sections'); setPanel('sections'); }}><Layers3 size={15}/> Structure</button>
        </div><button className="icon-button lab-collapse" type="button" aria-label="Replier le panneau" onClick={() => setRail('closed')}><PanelLeft size={17}/></button></div>
        <div hidden={rail !== 'sections'} className="lab-rail-content"><Sidebar site={site} page={page} lang={lang} selected={node.id} busy={busy || commerce?.canEdit === false} onPage={selectPage} onSelect={selectNode} onMove={move} modal={setModal}/></div>
        <div hidden={rail !== 'chat'} className="lab-rail-content lab-chat">
          {legacyComposer ? <ChatPanel api={api} projectId={projectId} projectName={site.name} visible={rail === 'chat'} page={page} node={node} lang={lang} revision={remote.revision} dirty={dirty} locked={busy || conflict || commerce?.canEdit === false} selection={selectedText}
            seed={agentSeed} consumeSeed={seed => setAgentSeed(current => current === seed ? undefined : current)} startCapture={startCapture}
            onReview={id => void perform(async () => { setFileProposal(await api.proposal(id)); changeView('code'); })}
            releasePassage={() => setSelection(current => current && { ...current, range: undefined })} onApply={apply} goToTarget={goToTarget} onStale={() => { setConflict(true); setError('Le brouillon a changé dans un autre onglet. Rechargez avant de continuer.'); }}/>
            : <><AgentStudio projectId={projectId} compact visible={rail === 'chat'} locked={commerce?.canEdit === false}/>
              <div className="agent-history-entry"><button type="button" className="button secondary" onClick={() => setShowConversations(true)}><History size={16}/> Anciennes conversations</button></div></>}
        </div>
      </div>
      {rail !== 'closed' && <div className="lab-splitter" role="separator" aria-label="Largeur du panneau" aria-orientation="vertical" aria-valuenow={railWidth} aria-valuemin={290} aria-valuemax={490} tabIndex={0}
        onPointerDown={event => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) resizeRail(event.clientX - (shell.current?.getBoundingClientRect().left ?? 0) - 10); }}
        onDoubleClick={() => resizeRail(340)} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); resizeRail(event.key === 'Home' ? 290 : event.key === 'End' ? 490 : railWidth + (event.key === 'ArrowLeft' ? -20 : 20)); } }}/>}
      <main className="lab-stage" id="canvas" tabIndex={-1}>
        <div className="lab-stage-bar">
          {rail === 'closed' && <button className="icon-button lab-expand" type="button" onClick={openChat} aria-label="Afficher le panneau"><PanelLeft size={18}/></button>}
          {view === 'preview' && <button type="button" role="switch" aria-checked={selecting && !capturing} className="lab-select-mode" onClick={() => { setSelecting(capturing || !selecting); setCapturing(false); setInspector(false); }}><span className="switch-track"/><MousePointer2 size={15}/><span>Sélectionner et modifier</span></button>}
          <StudioSelect className="lab-address" icon={<span className="address-dot"/>} label="Page de l’aperçu" value={page.id} onChange={id => selectPage(id, lang)} choices={site.pages.map(item => ({ value: item.id, label: `${item[lang].name} · /${lang}/${item[lang].slug}` }))}/>
           <div className="lab-preview-controls">
            {view === 'preview' && rail !== 'closed' && <button type="button" className="icon-button focus-canvas-button" aria-label="Canevas sans panneaux" title="Canevas sans panneaux" onClick={focusCanvas}><PanelLeft size={17}/></button>}
            {legacyComposer && view === 'preview' && <button type="button" className="icon-button capture-mode" aria-label="Capturer une zone pour l’IA" aria-pressed={capturing} title={dirty ? 'Enregistrez d’abord le brouillon' : 'Capturer une zone pour l’IA'} disabled={dirty || busy} onClick={() => { setCapturing(value => !value); setInspector(false); }}><BoxSelect size={17}/></button>}
            {view === 'preview' && <a className="icon-button" title="Ouvrir l’aperçu privé enregistré" aria-label="Ouvrir l’aperçu privé enregistré" href={`/editor/${projectId}?${new URLSearchParams({ mode: 'preview', page: page.id, lang })}`} target="_blank" rel="noopener noreferrer"><ArrowUpRight size={17}/></a>}
            {view === 'preview' && <div className="lab-segments" role="group" aria-label="Appareil de l’aperçu"><button type="button" title="Aperçu ordinateur" aria-pressed={device === 'desktop'} onClick={() => setDevice('desktop')}><Monitor size={17}/><IconLabel>Aperçu ordinateur</IconLabel></button><button type="button" title="Aperçu mobile" aria-pressed={device === 'mobile'} onClick={() => setDevice('mobile')}><Smartphone size={17}/><IconLabel>Aperçu mobile</IconLabel></button></div>}
            <div className="lab-segments languages" role="group" aria-label="Langue de l’aperçu"><button type="button" aria-pressed={lang === 'fr'} onClick={() => setLang('fr')}>FR</button><button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>EN</button></div>
            {view === 'preview' && <button type="button" className="icon-button lab-inspector-toggle" aria-label="Inspecteur de contenu" aria-pressed={inspector} onClick={() => { setInspector(value => !value); setPanel(inspector ? 'canvas' : 'tools'); }}><PanelRight size={18}/></button>}
          </div>
        </div>
        <div className="lab-stage-content" data-view={view}>
          {view === 'preview' && <><div className="lab-canvas-label"><h1>Aperçu du site</h1><span><i/> Brouillon privé</span></div>
            {capturing && !dirty ? <CaptureLayer key={`${page.id}:${lang}:${remote.revision}`} page={page} lang={lang} revision={remote.revision} selected={node.id} device={device} cancel={() => setCapturing(false)} onShot={({ image: data, ...scope }) => {
              setAgentSeed({ kind: 'capture', attachment: { kind: 'capture', name: 'Capture de l’aperçu.jpg', data, scope } }); setCapturing(false); openChat();
            }}>{previewSite}</CaptureLayer> : <div className="preview" data-device={device}>{previewSite}</div>}
            {!capturing && <p className="lab-canvas-hint">{selecting ? 'Cliquez sur une section pour la modifier.' : 'Mode aperçu · activez la sélection pour modifier un bloc.'}</p>}</>}
          {visitedCode && <div hidden={view !== 'code'}><CodeView api={api} site={site} page={page} lang={lang} revision={remote.revision} dirty={dirty} forceFiles={!!fileProposal} files={<FileStudio api={api} revision={remote.revision} dirty={dirty} pending={fileProposal} clearPending={clearProposal} onSaved={handleFileSave} onMention={legacyComposer ? mentionFile : undefined} preview={() => changeView('preview')} history={() => setModal('history')} lang={lang} pageId={page.id}/>}/></div>}
        </div>
      </main>
      <aside className="tools lab-inspector" aria-label="Outils d’édition" hidden={!inspector || view !== 'preview'}>
        <div className="lab-inspector-head"><div className="tool-head"><span className="section-kicker">BLOC SÉLECTIONNÉ · {lang.toUpperCase()}</span><h2>{labels[node.kind]}</h2><p title={node[lang].heading}>{node[lang].heading}</p></div><button type="button" className="icon-button" aria-label="Fermer l’inspecteur" onClick={() => { setInspector(false); setPanel('canvas'); }}><X size={18}/></button></div>
        <div className="tool-tabs" role="group" aria-label="Modes d’édition"><span><FileText size={16}/> Contenu</span>{legacyComposer && <button type="button" onClick={() => {
          setSelection({ page: page.id, node: node.id, lang, field: 'heading', full: node[lang].heading }); setAgentSeed({ kind: 'text' }); openChat();
        }}><Sparkles size={16}/> Assistant IA</button>}</div>
        <SectionEntries node={node} lang={lang} busy={busy || commerce?.canEdit === false} change={editNode}/>
        <ContentEditor key={`${node.id}:${lang}`} node={node} lang={lang} busy={busy || commerce?.canEdit === false} onChange={editNode} uploadFile={api.upload} imageUrl={api.imageUrl} onLibrary={() => setModal('media')} onImage={(id, image) => updateNode(id, current => ({ ...current, image }))} onSelection={legacyComposer ? (field, range, full) => { setSelection({ page: page.id, node: node.id, lang, field, range, full }); setAgentSeed({ kind: 'text' }); openChat(); } : undefined}/>
        <div className="block-layout">
          <StudioSelect caption="Disposition" label="Disposition" value={node.alignment ?? 'left'} disabled={busy || commerce?.canEdit === false} onChange={value => editNode({ ...node, alignment: value as Section['alignment'] })} choices={[{ value: 'left', label: 'Texte à gauche' }, { value: 'center', label: 'Centrée' }, { value: 'image-left', label: 'Image à gauche' }, { value: 'cover', label: 'Photo pleine largeur' }]}/>
          <button className="button secondary" type="button" disabled={busy} onClick={() => { setTargetType(node.action?.target.type ?? 'page'); setModal('action'); }}>{node.action ? 'Modifier le bouton' : 'Ajouter un bouton'}</button>
          {legacyComposer && <button className="button quiet" type="button" onClick={() => mentionFile(pageSource(page.id))}><Code2 size={16}/> Cibler le fichier de cette page</button>}
          {node.kind !== 'hero' && <button type="button" className="button quiet" disabled={busy || commerce?.canEdit === false || page.sections.length >= siteLimits.sections} onClick={duplicateSection}>Dupliquer la section</button>}
        </div>
      </aside>
    </div>
    <footer className="lab-footer"><Attribution/><button type="button" data-hws-preferences>Préférences cookies</button></footer>
    {showConversations && <HistoricalConversations api={api} close={() => setShowConversations(false)}/>}
    {modal === 'history' && <HistoryView api={api} revision={remote.revision} published={published?.revision} dirty={dirty} busy={busy} close={() => { if (!busy) setModal(null); }} restore={restore}/>}
    {modal && modal !== 'history' && <Dialog key={modal} title={{ page: 'Ajouter une page', section: 'Ajouter une section', help: 'Prendre en main l’éditeur', publish: 'Publier le site', offline: 'Mettre le site hors ligne ?', 'page-settings': 'Paramètres de la page', 'remove-page': 'Supprimer la page ?', 'remove-section': 'Supprimer la section ?', design: 'Styles du site', action: 'Bouton de la section', media: 'Médiathèque du projet', brief: 'Brief privé' }[modal]} close={() => { if (!busy) setModal(null); }}>
      {modal === 'brief' && <form className="dialog-form" onSubmit={event => {
        event.preventDefault(); const brief = String(new FormData(event.currentTarget).get('brief') ?? '').trim();
        setSite({ ...site, brief: brief || undefined }); setModal(null);
      }}><p className="small muted">Cette note n’apparaît pas sur le site.{legacyComposer ? ' La préparer dans l’agent n’envoie rien : vous pouvez relire la consigne avant l’envoi.' : ' Elle n’est pas transmise automatiquement au terminal de l’agent.'}</p><label className="form-label">Brief du projet<textarea maxLength={650} name="brief" defaultValue={site.brief} rows={5} autoFocus/></label><div className="file-actions"><button type="submit" className="button primary" disabled={commerce?.canEdit === false}>Appliquer au brouillon</button>{legacyComposer && site.brief && <button type="button" className="button secondary" onClick={prepareFromBrief}><Sparkles size={16}/> Préparer dans l’agent</button>}</div></form>}
      {modal === 'media' && <MediaLibrary api={api} active={node.image} onSelect={image => { updateNode(node.id, current => ({ ...current, image })); setModal(null); }}/>}
      {modal === 'design' && <form className="dialog-form" onSubmit={event => {
        event.preventDefault(); const form = new FormData(event.currentTarget);
        setSite({ ...site, theme: form.get('theme') as Site['theme'], typography: form.get('typography') as Site['typography'], density: form.get('density') as Site['density'] }); setModal(null);
      }}><p className="muted small">Ces choix s’appliquent à toutes les pages dans les deux langues.</p>
        <StudioSelect caption="Palette" label="Palette" name="theme" defaultValue={site.theme} choices={[{ value: 'ink', label: 'Encre' }, { value: 'forest', label: 'Forêt' }, { value: 'clay', label: 'Argile' }, { value: 'night', label: 'Minuit' }, { value: 'sand', label: 'Sable' }, { value: 'terracotta', label: 'Terracotta' }]}/>
        <StudioSelect caption="Titres" label="Titres" name="typography" defaultValue={site.typography ?? 'editorial'} choices={[{ value: 'editorial', label: 'Instrument Serif' }, { value: 'modern', label: 'Instrument Sans' }, { value: 'magazine', label: 'Montserrat / Cormorant Garamond' }]}/>
        <StudioSelect caption="Espacement" label="Espacement" name="density" defaultValue={site.density ?? 'normal'} choices={[{ value: 'normal', label: 'Standard' }, { value: 'compact', label: 'Compact' }, { value: 'spacious', label: 'Aéré' }]}/>
        <button type="submit" className="button primary">Appliquer les styles</button></form>}
      {modal === 'action' && <form className="dialog-form" onSubmit={setAction}>
        <label className="form-label">Libellé (FR)<input name="action-fr" maxLength={52} required defaultValue={node.action?.fr}/></label>
        <label className="form-label">Libellé (EN)<input name="action-en" maxLength={52} required defaultValue={node.action?.en}/></label>
        <StudioSelect caption="Destination" label="Destination" value={targetType} onChange={value => setTargetType(value as typeof targetType)} choices={[{ value: 'page', label: 'Page de ce site' }, ...(page.sections.some(s => s.anchor) ? [{ value: 'section', label: 'Volet de cette page' }] : []), { value: 'external', label: 'Lien externe HTTPS' }]}/>
        {targetType === 'page' ? <StudioSelect caption="Page de destination" label="Page de destination" name="action-page" defaultValue={node.action?.target.type === 'page' ? node.action.target.id : site.pages[0].id} choices={site.pages.map(item => ({ value: item.id, label: item[lang].name }))}/>
          : targetType === 'section' ? <StudioSelect caption="Volet de destination" label="Volet de destination" name="action-page" defaultValue={node.action?.target.type === 'section' ? node.action.target.id : page.sections.find(s => s.anchor)?.id} choices={page.sections.filter(s => s.anchor).map(s => ({ value: s.id, label: s[lang].heading }))}/>
          : <label className="form-label">Adresse HTTPS<input type="url" name="action-url" required maxLength={512} defaultValue={node.action?.target.type === 'external' ? node.action.target.url : undefined}/></label>}
        <p role="alert" className="inline-error"/><button className="button primary" type="submit">Enregistrer le bouton</button>
        {node.action && <button className="button secondary" type="button" onClick={() => { editNode({ ...node, action: undefined }); setModal(null); }}>Retirer le bouton</button>}
      </form>}
      {modal === 'publish' && (commerce?.canPublish === false ? <><p className="muted">La publication nécessite un abonnement d’hébergement actif. Votre brouillon et son aperçu privé restent accessibles.</p><a className="button primary" href="/?vue=offre">Voir l’offre et les crédits</a></> : <ReleaseCheck api={api} revision={remote.revision} address={new URL(remote.sitePath, location.origin).href} published={!!published} busy={busy || dirty || conflict || jobPending} error={error} publish={() => { void publish(); }} jump={jumpReview}/>)}
      {modal === 'offline' && <><p className="muted">L’adresse du site ne servira plus sa version publiée. Vos pages et médias restent modifiables et vous pourrez republier.</p>{error && <p className="inline-error" role="alert">{error}</p>}<button className="button danger" type="button" disabled={busy} onClick={() => void offline()}>Confirmer la mise hors ligne</button></>}
      {modal === 'page' && <form className="dialog-form" onSubmit={addPage}><label className="form-label">Nom en français<input name="fr" maxLength={48} required autoFocus/></label><label className="form-label">Nom en anglais<input name="en" maxLength={48} required/></label><p role="alert" className="inline-error"/><button className="button primary" type="submit">Créer la page</button></form>}
      {modal === 'page-settings' && <form className="dialog-form" onSubmit={savePageSettings}>
        {(['fr', 'en'] as const).map(locale => <fieldset className="page-configuration" key={locale}><legend>{locale === 'fr' ? 'Français' : 'English'}</legend><label className="form-label">Nom ({locale.toUpperCase()})<input name={`${locale}-name`} defaultValue={page[locale].name} required maxLength={48}/></label>
          <label className="form-label">Adresse ({locale.toUpperCase()})<input name={`${locale}-slug`} defaultValue={page[locale].slug} disabled={page.id === site.pages[0].id} maxLength={48}/></label></fieldset>)}
        <p role="alert" className="inline-error"/><button className="button primary" type="submit">Appliquer les paramètres</button>
        {page.id !== site.pages[0].id && <button className="button secondary" type="button" onClick={() => setModal('remove-page')}>Supprimer cette page</button>}
      </form>}
      {modal === 'remove-page' && <><p className="muted">La page « {page[lang].name} » et ses liens entrants seront retirés du brouillon dans les deux langues. Le site publié ne change pas encore.</p><button className="button danger" type="button" onClick={() => { setSite({ ...site, pages: site.pages.filter(item => item.id !== page.id).map(item => ({ ...item, sections: item.sections.map(block => removeActions(block, target => target.type === 'page' && target.id === page.id)) })) }); selectPage(site.pages[0].id, lang); setModal(null); }}>Confirmer la suppression de la page</button></>}
      {modal === 'remove-section' && <><p className="muted">Cette section et ses liens entrants seront retirés dans les deux langues de la page. Le site publié ne change pas encore.</p><button className="button danger" type="button" onClick={() => { setSite({ ...site, pages: site.pages.map(item => item.id === page.id ? { ...item, sections: item.sections.filter(block => block.id !== node.id).map(block => removeActions(block, target => target.type === 'section' && target.id === node.id)) } : item) }); setNodeId(''); setModal(null); }}>Confirmer la suppression de la section</button></>}
      {modal === 'section' && <SectionGallery add={addSection}/>}
      {modal === 'help' && <ol className="help-list"><li>Choisissez un modèle, une page et une langue.</li><li>Sélectionnez directement le bloc à modifier dans l’aperçu. Éditez le contenu ou ouvrez l’assistant.</li><li>Enregistrez le brouillon, puis publiez une version distincte sur cette instance locale.</li></ol>}
    </Dialog>}
  </div>;
}
