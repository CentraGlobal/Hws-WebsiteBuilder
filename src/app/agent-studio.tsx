import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowUp, ArrowUpRight, Braces, Eye, FileText, Folder, History, RefreshCw, Sparkles, Square, Terminal, Wrench } from 'lucide-react';
import type { AutomationFile, AutomationTree, RuntimeCapabilities } from '../site/automation';
import type { Catalog } from '../site/assistant';
import { ApiError, automationApi, projectApi, projectsApi } from './api';
import { HistoricalConversations } from './historical-conversations';
import {AgentReleases} from './agent-releases';
import {AgentPicker} from './agent-picker';
import type {AgentId} from '../site/automation';
import {Dialog} from './components';
import { AppearanceControl } from './appearance';
import { ModelPicker } from './model-picker';
import { Brand, StudioFooter } from './studio-identity';
import './agent-studio.css';

type Api = ReturnType<typeof automationApi>;
type Snapshot = Awaited<ReturnType<Api['snapshot']>>;
const tabs = [['activity', 'Activité', Terminal], ['code', 'Fichiers', Braces], ['preview', 'Aperçu', Eye], ['tools', 'Outils', Wrench],['hosting','Versions',History]] as const;
const runLabel = { idle: 'Session disponible', queued: 'Consigne transmise', running: 'Agent en cours', failed: 'Exécution interrompue' } as const;
const toolLabel = { pending: 'En attente', running: 'En cours', completed: 'Terminé', error: 'Échec' } as const;
const connectionLabel = { declared: 'Déclaré par le runtime', connected: 'Connecté', unavailable: 'Non connecté' } as const;
const errorText = (value: unknown) => value instanceof Error ? value.message : 'Impossible de joindre l’espace de travail.';

export default function AgentStudio({ projectId, name, historical = false, previewFirst = false, compact = false, visible = true, locked = false }: {
  projectId: string; name?: string; historical?: boolean; previewFirst?: boolean; compact?: boolean; visible?: boolean; locked?: boolean;
}) {
  const api = useMemo(() => automationApi(projectId), [projectId]);
  const legacy = useMemo(() => projectApi(projectId),[projectId]);
  const [archives,setArchives] = useState(false);
  const [starting,setStarting] = useState(false);
  const [submitted,setSubmitted] = useState(false);
  const [mobile,setMobile]=useState(false);
  const [previewKey,refreshPreview]=useState(0);
  const [retry,setRetry]=useState<{script:string;revision:number}>();
  const [tab, setTab] = useState<typeof tabs[number][0]>(previewFirst ? 'preview' : 'activity');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [capabilities, setCapabilities] = useState<RuntimeCapabilities>();
  const [catalogError, setCatalogError] = useState('');
  const [syncError, setSyncError] = useState<{ message: string; status?: number }>();
  const [actionError, setActionError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState('');
  const [agentChoice,chooseAgent]=useState<AgentId>();
  const draftKey = `hws-runtime-draft:${projectId}`;
  const [prompt, setPrompt] = useState(() => {
    try { return localStorage.getItem(draftKey)?.slice(0, 24_000) ?? ''; } catch { return ''; }
  });
  const actionLock = useRef(false);
  const requestKey = useRef<{ id: string; key: string }>(undefined);
  const active = snapshot?.state === 'queued' || snapshot?.state === 'running';

  useEffect(() => {
    if (!visible || starting) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      let delay = 3000;
      try {
        if (document.visibilityState === 'hidden' && snapshot) { delay = 6500; return; }
        const next = await api.snapshot(controller.signal);
        if (controller.signal.aborted) return;
        setSnapshot(next); setSyncError(undefined);
        if (next.state === 'running' || next.state === 'queued') delay = 1050;
      } catch (error) { if (!controller.signal.aborted) {
        if ((historical || compact) && !snapshot && error instanceof ApiError && error.status===404) {
          const status=await projectsApi.automation(controller.signal).catch(()=>null);
          if (controller.signal.aborted) return;
          if (status?.mode==='automation' && status.capabilities?.canStart && status.capabilities.canCreate) {
            setCapabilities(status.capabilities);setSyncError(undefined);setStarting(true);return;
          }
        }
        setSyncError({ message: errorText(error), status: error instanceof ApiError ? error.status : undefined });
        delay = 0;
      } }
      finally { if (!controller.signal.aborted && delay) timer = setTimeout(poll, delay); }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, refresh, visible, starting, historical, compact, !!snapshot]);

  const connected = !!snapshot && !syncError;
  useEffect(() => {
    if (!visible || !connected) return;
    const controller = new AbortController();
    void api.capabilities(controller.signal).then(result => {
      if (!controller.signal.aborted) { setCapabilities(result); setCatalogError(''); }
    }, error => { if (!controller.signal.aborted) setCatalogError(errorText(error)); });
    return () => controller.abort();
  }, [api, connected, refresh, visible]);

  const chosen = model || snapshot?.model || '';
  const agent=agentChoice??snapshot?.agent??'build';
  const agentReady=capabilities?.agents?.includes(agent)??agent==='build';
  const catalog: Catalog | undefined = capabilities ? { state: 'ready', models: capabilities.models.map(item => ({ ...item, modelRef: item.id, available: true, description: capabilities.runtime })) } : undefined;
  const canSend = agentReady && (connected || starting) && !active && !busy && !locked && !catalogError && !!prompt.trim() && !!catalog?.models.some(m => m.id === chosen);
  function editPrompt(value: string) {
    setPrompt(value);
    try { if (value) localStorage.setItem(draftKey, value); else localStorage.removeItem(draftKey); } catch { /* optional local draft */ }
  }
  async function execute(action: () => Promise<unknown>) {
    if (actionLock.current) return;
    actionLock.current = true; setBusy(true); setActionError('');
    try { await action(); setRefresh(value => value + 1); }
    catch (error) { setActionError(errorText(error)); setRefresh(value => value + 1); }
    finally { actionLock.current = false; setBusy(false); }
  }
  function send(event: FormEvent) {
    event.preventDefault();
    if (!canSend) return;
    const input={model:chosen,prompt,...(capabilities?.agents?{agent}:{})};
    const key = JSON.stringify(input);
    if (requestKey.current?.key !== key) requestKey.current = {id:crypto.randomUUID(),key};
    const requestId = requestKey.current.id;
    void execute(async () => {
      await (starting ? api.start : api.send)({ requestId, ...input });
      setStarting(false);setSubmitted(true);
      editPrompt(''); requestKey.current = undefined;
    });
  }

  const refreshConnection = () => { setStarting(false);setRefresh(value => value + 1); };
  const composer = <form className="agent-workbench-compose" aria-label="Envoyer une consigne à l’agent" onSubmit={send}>
    <AgentPicker available={capabilities?.agents} value={agent} change={chooseAgent} disabled={busy||locked||active||!!syncError}/>
    {!agentReady && capabilities && <p role="alert">Agent indisponible. Choisissez un autre profil.</p>}
    {agent==='plan'&&<p className="small muted">Lecture seule · aucune écriture ni compilation.</p>}
    <label className="form-label">Votre consigne<textarea rows={3} maxLength={24000} value={prompt} disabled={busy || locked} onChange={event => editPrompt(event.target.value)} placeholder="Décris la tâche à confier à l’agent, liens compris." onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key==='Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}/></label>
    <div>{connected || starting ? <ModelPicker catalog={catalog} value={chosen} onChange={setModel} disabled={busy || locked || active || !!catalogError} placeholder="Choisir le modèle IA"/>
      : <span className="small muted">Aucun modèle de ce projet n’est connecté.</span>}
      <button type="submit" className="button primary" disabled={!canSend}><ArrowUp size={17}/> Envoyer</button></div>
    {catalogError && <p className="small muted">Catalogue du projet : {catalogError}</p>}
    {capabilities?.maxSteps && <p className="small muted">Jusqu’à {capabilities.maxSteps} appels facturables par envoi. Aucune publication automatique.</p>}
  </form>;
  const navigation = <nav aria-label={compact ? 'Vues du terminal' : 'Vues du workspace'} className="agent-workbench-nav">{tabs.map(([key,label,Icon]) => <button key={key} type="button" aria-pressed={tab===key} onClick={() => setTab(key)}><Icon size={17}/>{label}</button>)}</nav>;
  const content = <div className="builder-layout" data-tab={tab}>
    <section className="builder-conversation" aria-label={compact ? 'Session IA' : 'Terminal de l’agent'}>
      {!compact && <div className="builder-caption"><Sparkles size={17}/> AI Builder</div>}
      {syncError && <div className="agent-connection-state" role="status">
        <strong>{syncError.status === 404 ? 'Aucune session reliée à ce projet' : 'Service d’agents indisponible'}</strong>
        <p>{syncError.status === 404 && (compact || historical) ? 'Le service répond, mais aucune session n’est reliée à ce projet. Le brouillon n’est pas importé automatiquement.' : syncError.message}</p>
      </div>}
      {!snapshot && !starting && !syncError && <p role="status" className="small muted">{submitted ? 'Consigne transmise…' : 'Connexion au service d’agents…'}</p>}
      {actionError && <p className="inline-error" role="alert">{actionError}</p>}
      {starting && <div className="builder-welcome"><h2>Que souhaites-tu créer ?</h2>
        <p>Choisis un modèle et décris ton projet, liens compris. L’agent décide des fichiers et des outils à utiliser.</p>
        <p className="muted small">Le premier envoi démarre une session indépendante pour ce site. Ton ancien brouillon reste intact et n’est pas transmis.</p></div>}
      {!snapshot && composer}
      {snapshot && <>
        <div className="agent-workbench-status"><span className="status-chip" data-tone={syncError || snapshot.state === 'failed' ? 'warning' : active ? 'info' : 'neutral'} role="status"><i/>{syncError ? 'Connexion interrompue' : runLabel[snapshot.state]}</span>
          <span className="muted">{capabilities?.runtime ?? 'Service d’agents'} {capabilities?.version ?? ''}</span>{active && !syncError && <button type="button" className="button secondary" disabled={busy || locked} onClick={() => void execute(() => api.abort())}><Square size={15}/> Arrêter</button>}</div>
        {snapshot.error && <p className="inline-error" role="alert">{snapshot.error}</p>}
        {snapshot.build&&<div className="build-tracker" role="status" data-phase={snapshot.build.phase}><strong>R{snapshot.build.revision}</strong>{snapshot.build.detail}</div>}
        {agent!=='plan' && snapshot.agent!=='plan' && snapshot.build?.phase==='failed' && snapshot.revision===snapshot.build.revision && snapshot.steps.some(step=>step.type==='tool' && step.tool==='build_project' && step.state==='error') && capabilities?.tools.some(t=>t.id==='build_project'&&t.state!=='unavailable') &&
          <button className="button secondary" type="button" disabled={!!syncError||busy||locked||active} onClick={()=>void execute(async()=>{
            const file=await api.file('package.json');const script=JSON.parse(file.text)?.scripts?.build;
            if(typeof script!=='string'||!script.trim()||script.length>220)throw new Error('Script de compilation indisponible.');
            setRetry({script,revision:snapshot.revision!});
          })}>Recompiler sans appel IA</button>}
        {retry&&<Dialog title="Recompiler cette révision ?" close={()=>setRetry(undefined)}><form className="dialog-form" onSubmit={event=>{
          event.preventDefault();const directory=String(new FormData(event.currentTarget).get('directory')??'');
          setRetry(undefined);void execute(()=>api.rebuild({...retry,directory}));
        }}><p>R{retry.revision} · Le service exécutera ce script de package.json dans un conteneur hors réseau. Aucun nouvel appel IA, aucune publication.</p>
          <code style={{overflowWrap:'anywhere'}}>{retry.script}</code><label className="form-label">Dossier de sortie<input required maxLength={120} name="directory" placeholder="dist ou out"/></label>
          <button className="button primary" type="submit" disabled={busy||active||locked||retry.revision!==snapshot.revision}>Autoriser cette compilation</button></form></Dialog>}
        {snapshot.server&&<div className="build-tracker">Serveur privé · R{snapshot.server.revision} · jusqu’à {new Date(snapshot.server.expires).toLocaleTimeString('fr-FR')}<button type="button" className="button secondary" disabled={busy||active||locked||!!syncError} onClick={()=>void execute(api.stopServer)}>Arrêter le serveur</button></div>}
        {snapshot.inspection&&<p className="muted small">Chromium · {snapshot.inspection.width} px · {snapshot.inspection.actions} action(s) · {snapshot.inspection.errors} erreur(s){snapshot.inspection.overflow?' · débordement horizontal':''}</p>}
        {snapshot.permissions.map(permission => <section className="agent-permission" key={permission.id} aria-label="Autorisation demandée par l’agent"><div><strong>Autoriser {permission.tool} ?</strong><p>{permission.scope.join(' · ')}</p></div>
          <button type="button" className="button secondary" disabled={locked || busy || !!syncError} onClick={() => void execute(() => api.reply(permission.id, 'reject'))}>Refuser</button>
          <button type="button" className="button primary" disabled={locked || busy || !!syncError} onClick={() => void execute(() => api.reply(permission.id, 'once'))}>Autoriser une fois</button></section>)}
        <section className="agent-workbench-pane" aria-label="Activité de l’agent">
          <ol className="agent-workbench-log" aria-label="Historique de la session" tabIndex={0}>
            {!snapshot.steps.length && <li className="muted">Aucune activité reçue du runtime.</li>}
            {snapshot.steps.map(step => step.type === 'message' ? <li key={step.id} className="agent-message" data-speaker={step.speaker}><strong>{step.speaker === 'user' ? 'Vous' : 'Agent'}</strong><p>{step.text}</p></li>
              : <li key={step.id} className="agent-tool-event"><Terminal size={16}/><strong>{step.tool}</strong><span>{toolLabel[step.state]}</span>{step.title && <p>{step.title}</p>}</li>)}
          </ol>
          {composer}
        </section>
      </>}
      {historical && <div className="builder-archives"><a href={`/editor/${projectId}?mode=legacy`}>Ancien brouillon</a><button type="button" className="button quiet" onClick={()=>setArchives(true)}><History size={15}/> Anciennes conversations</button></div>}
    </section>
    <div className="builder-output">
        {tab==='hosting'&&<AgentReleases api={api} snapshot={snapshot} locked={locked||!!syncError||active}/>}
        {tab === 'code' && (snapshot ? <FileExplorer api={api} online={!syncError} refresh={refresh}/> : <p className="agent-workbench-empty muted">Les fichiers apparaîtront ici dès la première écriture de l’agent.</p>)}
        {(tab === 'preview' || tab==='activity' && !compact) && <section className="agent-workbench-pane builder-preview" aria-labelledby="agent-preview-title"><h2 id="agent-preview-title">Aperçu du projet</h2>
          {snapshot?.preview && !syncError ? <><div className="builder-preview-toolbar"><div><button type="button" className="button quiet" aria-pressed={!mobile} onClick={()=>setMobile(false)}>Bureau</button><button type="button" className="button quiet" aria-pressed={mobile} onClick={()=>setMobile(true)}>Mobile</button><button type="button" className="icon-button" aria-label="Recharger l’aperçu" onClick={()=>refreshPreview(n=>n+1)}><RefreshCw size={16}/></button></div><a className="button secondary" href={snapshot.preview} target="_blank" rel="noopener noreferrer">Ouvrir dans le navigateur <ArrowUpRight size={16}/></a></div><iframe key={previewKey} className={mobile?'builder-handset':undefined} title="Aperçu isolé du projet" src={snapshot.preview} sandbox="allow-scripts" referrerPolicy="no-referrer"/></>
            : <div className="agent-workbench-empty muted"><Eye size={24}/><p>Aucun aperçu isolé n’est disponible pour l’instant. L’aperçu apparaîtra ici dès que l’agent en fournira un.</p>{historical && <a className="button secondary" href={`/editor/${projectId}?mode=preview`} target="_blank" rel="noopener noreferrer">Voir le brouillon enregistré <ArrowUpRight size={16}/></a>}</div>}</section>}
        {tab === 'tools' && <section className="agent-workbench-pane" aria-labelledby="agent-tools-title"><h2 id="agent-tools-title">Outils de l’agent</h2>
          <p className="muted">Ces outils sont proposés à l’agent. Les actions exécutées figurent dans Activité.</p>
          {capabilities?.installed&&<details><summary>Paquets disponibles hors réseau</summary><ul className="agent-tool-list">{Object.entries(capabilities.installed).map(([name,version])=><li key={name}><code>{name}</code>{version}</li>)}</ul></details>}
          {capabilities?.tools.length ? <ul className="agent-tool-list">{capabilities.tools.map(tool => <li key={tool.id}><code>{tool.id}</code><span className="muted">{connectionLabel[tool.state]}</span></li>)}</ul> : <p className="muted">Aucun outil signalé pour ce workspace.</p>}
        </section>}
    </div>
    {archives && <HistoricalConversations api={legacy} close={()=>setArchives(false)}/>}
  </div>;
  if (compact) return <section className="agent-terminal" aria-label="Terminal de l’agent">
    <header className="agent-terminal-head"><Terminal size={18}/><h2>Terminal de l’agent</h2><button type="button" className="icon-button" aria-label="Vérifier la connexion du service d’agents" onClick={refreshConnection}><RefreshCw size={16}/></button></header>
    <p className="small muted agent-terminal-note">Les liens restent dans la consigne. L’agent choisit ses outils ; ce terminal ne réécrit pas le brouillon enregistré dans le Studio.</p>
    {snapshot && navigation}
    {content}
  </section>;
  return <div className="dashboard-shell agent-workbench">
    <header className="agent-workbench-head"><a className="icon-button" href="/" aria-label="Retour aux projets"><ArrowLeft size={19}/></a><Brand/>
      <div className="agent-workbench-title"><small>Sites web / AI Builder</small><h1>{snapshot?.name ?? name ?? 'Projet'}</h1></div><AppearanceControl/>
      <button type="button" className="icon-button" aria-label="Vérifier la connexion du service d’agents" onClick={refreshConnection}><RefreshCw size={17}/></button>
    </header>
    {navigation}
    <main className="agent-workbench-main" id="workspace-content">{content}</main>
    <StudioFooter/>
  </div>;
}

function FileExplorer({ api, online, refresh }: { api: Api; online: boolean; refresh: number }) {
  const [path, setPath] = useState('');
  const [selection, setSelection] = useState('');
  const [tree, setTree] = useState<AutomationTree>();
  const [source, setSource] = useState<AutomationFile>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController(); setTree(undefined); setError('');
    void api.tree(path, controller.signal).then(setTree, reason => { if (!controller.signal.aborted) setError(errorText(reason)); });
    return () => controller.abort();
  }, [api,path,online,refresh]);
  useEffect(() => {
    setSource(undefined);
    if (!online || !selection) return;
    const controller = new AbortController();
    void api.file(selection, controller.signal).then(setSource, reason => { if (!controller.signal.aborted) setError(errorText(reason)); });
    return () => controller.abort();
  }, [api,selection,online,refresh]);
  const open = (dir: string) => { setPath(dir); setSelection(''); };
  return <section className="agent-workbench-pane" aria-label="Fichiers du workspace">
    <h2>Fichiers du projet</h2><p className="muted">Fichiers réels du runtime, consultables en lecture seule dans ce volet.</p>
    {error && <p role="alert" className="inline-error">{error}</p>}
    <div className="agent-files-grid"><div className="agent-directory">
      <button type="button" className="button secondary" disabled={!path || !online} onClick={() => open(path.split('/').slice(0,-1).join('/'))}>Dossier parent</button><p><code>{path || '/'}</code></p>
      {tree ? <ul>{tree.entries.map(entry => <li key={entry.path}><button type="button" className="button quiet" aria-pressed={entry.type==='file' ? selection===entry.path : undefined} onClick={() => entry.type==='directory' ? open(entry.path) : setSelection(entry.path)} disabled={!online}>
        {entry.type==='directory' ? <Folder size={16}/> : <FileText size={16}/>}<span>{entry.path.split('/').at(-1)}</span></button></li>)}</ul> : !error && <p className="muted" role="status">{online ? 'Chargement des fichiers…' : 'Workspace déconnecté'}</p>}
      {tree?.truncated && <p className="small muted">Liste partielle : le dossier dépasse la limite d’affichage.</p>}{tree && !tree.entries.length && <p className="muted">Dossier vide.</p>}
    </div><div className="agent-file-view">{source?.path === selection ? <><strong>{selection}</strong>{source.truncated && <p className="muted">Extrait du fichier (taille limitée).</p>}<pre tabIndex={0}>{source.text}</pre></> : <p className="muted">{selection && !error ? 'Ouverture…' : 'Choisissez un fichier.'}</p>}</div></div>
  </section>;
}
