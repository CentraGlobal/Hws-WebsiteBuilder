import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {usePublication} from './agent-deploy';
import {Undo2,Code2,ChevronRight,Paperclip,RotateCcw,Info} from 'lucide-react';
import { ArrowLeft, ArrowUp, ArrowUpRight, Braces, Eye, FileText, Folder, History, RefreshCw, Sparkles, Square, Terminal } from 'lucide-react';
import type { AutomationFile, AutomationTree, RuntimeCapabilities } from '../site/automation';
import { ApiError, automationApi, projectApi, projectsApi, draftScope } from './api';
import { HistoricalConversations } from './historical-conversations';
import {AgentReleases} from './agent-releases';
import {AgentPicker} from './agent-picker';
import type {AgentId} from '../site/automation';
import {Dialog} from './components';
import { AppearanceControl } from './appearance';
import { agentCatalog, ModelPicker } from './model-picker';
import { Brand } from './studio-identity';
import './agent-studio.css';

type Api = ReturnType<typeof automationApi>;
const AgentCode=lazy(()=>import('./agent-code'));
type Snapshot = Awaited<ReturnType<Api['snapshot']>>;
const tabs = [['activity', 'Activité', Terminal], ['code', 'Fichiers', Braces], ['hosting','Versions',History]] as const;
const runLabel = { idle: 'Disponible', queued: 'Demande reçue', running: 'Travail en cours', paused: 'En pause', failed: 'Travail interrompu' } as const;
function progressText(site:Snapshot){
  if(site.state!=='running'&&site.state!=='queued')return runLabel[site.state];
  if(site.permissions.length)return 'Votre accord est nécessaire';
  if(site.waitingSince)return 'En file d’attente · démarrage automatique dès qu’une place se libère.';
  if(site.retryAt)return `Service occupé · reprise automatique à ${new Date(site.retryAt).toLocaleTimeString('fr-FR')}`;
  if(site.agent==='plan')return 'Analyse de votre demande…';
  if(site.build?.phase==='checking')return 'Vérification sur téléphone et ordinateur…';
  if(site.build?.phase==='building')return 'Préparation de votre aperçu…';
  const last=site.steps.at(-1);
  if(last?.type==='tool'){
    if(last.tool==='prepare_work')return 'Préparation de votre demande…';
    if(last.tool==='apply_changes')return 'Mise à jour de votre site…';
    if(last.state==='error')return 'Une difficulté a été détectée…';
    if(['browse_web','webfetch','inspect_design','capture_reference'].includes(last.tool))return 'Consultation de vos références…';
    if(['import_media','search_images','import_image','list_media'].includes(last.tool))return 'Préparation des photos et des médias…';
    if(['review_project','browser_session','compare_render','build_project'].includes(last.tool))return 'Vérification de votre site…';
    if(last.tool==='write_file')return 'Mise à jour de votre site…';
  }
  return runLabel[site.state];
}
const toolLabel = { pending: 'En attente', running: 'En cours', completed: 'Terminé', error: 'Échec' } as const;
const reviewLabel={verified:'Revue effectuée par le modèle',fix:'Corrections identifiées',missing_input:'Informations à compléter',incomplete:'Revue incomplète · résultat non validé'};
const pauseText={
  count_unavailable:'Le service de vérification est indisponible. Réessayez dans quelques instants.',
  credits:'Crédits insuffisants pour la prochaine étape. Consultez Offre et crédits, puis réessayez.',
  limit:'Plafond de crédits atteint. Vérifiez votre consommation avant de reprendre.',
  billing:'Ce modèle ne peut pas être facturé pour le moment. Contactez HWS.',
  reconcile:'La consommation doit être vérifiée par HWS avant la reprise. Votre brouillon est conservé.',
  capacity:'Les espaces de travail sont occupés. Votre brouillon est conservé. Réessayez dans quelques instants.',
  review:'Les vérifications ne sont pas terminées. Votre brouillon est conservé. Vous pouvez reprendre la même demande.',
  missing_input:'Une information manque pour continuer. Répondez à l’assistant dans la discussion.',
  quota:'Une limite du service de création a été atteinte. Réessayez plus tard ou contactez l’assistance.',
  access:'Le projet ou l’abonnement n’est plus actif.',
  stalled:'La modification n’a pas abouti. Indiquez ce que vous souhaitez changer en priorité.',
  provider:'Le modèle reçoit trop de demandes. Réessayez dans un instant.',
  timeout:'Le délai de la tentative précédente a expiré. Vous pouvez reprendre le travail enregistré.',
  first_response_timeout:'HWS n’a reçu aucun début de réponse du modèle en trois minutes.',
  stream_idle:'Le modèle a cessé de transmettre des données pendant deux minutes. La réponse partielle a été écartée.',
  upstream_timeout:'Le modèle n’a pas répondu à temps. Vos fichiers sont conservés.',
  runner_timeout:'Le service local de génération ne répond plus.',
  stream_interrupted:'La transmission du modèle a été interrompue. Aucune opération partielle n’a été exécutée.',
  runner_interrupted:'La liaison avec le service local a été interrompue.',
  catalog_timeout:'Le catalogue des modèles n’a pas répondu à temps.',
};
const errorText = (value: unknown) => value instanceof Error ? value.message : 'Impossible de joindre l’espace de travail.';

function PreviewFrame({src,mobile,reload}:{src:string;mobile:boolean;reload:()=>void}) {
  const frame=useRef<HTMLIFrameElement>(null);
  const reconnecting=useRef(false);
  const [delayed,setDelayed]=useState(false);
  const url=new URL(src,location.href);
  const protectedFrame=url.protocol==='https:' && url.hostname.startsWith('hws-site-builder-preview.') && url.hostname.endsWith('.workers.dev');
  useEffect(()=>{
    if(!protectedFrame)return;
    const timer=window.setTimeout(()=>setDelayed(true),8000);
    const loaded=(event:MessageEvent)=>{
      // A sandboxed document has an opaque origin. This signal only dismisses the hint.
      if(!frame.current||event.source!==frame.current.contentWindow||event.origin!=='null'||event.data!=='hws:preview:loaded')return;
      window.clearTimeout(timer);
      setDelayed(false);
    };
    window.addEventListener('message',loaded);
    return ()=>{window.clearTimeout(timer);window.removeEventListener('message',loaded);};
  },[protectedFrame]);
  useEffect(()=>{
    const resume=()=>{
      if(!reconnecting.current||document.hidden)return;
      reconnecting.current=false;
      reload();
    };
    window.addEventListener('focus',resume);
    document.addEventListener('visibilitychange',resume);
    return ()=>{window.removeEventListener('focus',resume);document.removeEventListener('visibilitychange',resume);};
  },[reload]);
  return <>
    {delayed&&<div role="status" className="preview-recovery">
      <p>Le chargement de l’aperçu n’est pas confirmé. Vérifiez votre accès Cloudflare dans un nouvel onglet, puis revenez ici.</p>
      <a className="button secondary" target="_blank" rel="noopener noreferrer" href={`${url.origin}/access-ready`} onClick={()=>{reconnecting.current=true;}}>Vérifier mon accès</a>
      <button type="button" className="button secondary" onClick={reload}>Réessayer</button>
    </div>}
    <iframe ref={frame} className={mobile?'builder-handset':undefined} title="Aperçu isolé du projet" src={src} sandbox="allow-scripts" referrerPolicy="no-referrer"/>
  </>;
}

export default function AgentStudio({ projectId, name, historical = false, previewFirst = false, compact = false, visible = true, locked = false,canDeploy=true }: {
  projectId: string; name?: string; historical?: boolean; previewFirst?: boolean; compact?: boolean; visible?: boolean; locked?: boolean;canDeploy?:boolean;
}) {
  const api = useMemo(() => automationApi(projectId), [projectId]);
  const legacy = useMemo(() => projectApi(projectId),[projectId]);
  const [archives,setArchives] = useState(false);
  const [historyOpen,setHistoryOpen]=useState(false);
  const [starting,setStarting] = useState(false);
  const [submitted,setSubmitted] = useState(false);
  const [mobile,setMobile]=useState(false);
  const [dismissed,setDismissed]=useState<number>();
  const [savedHere,setSavedHere]=useState(false);
  const [previewKey,refreshPreview]=useState(0);
  const [retry,setRetry]=useState<{script:string;revision:number}>();
  const [tab, setTab] = useState<typeof tabs[number][0] | 'preview'>(previewFirst ? 'preview' : 'activity');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [capabilities, setCapabilities] = useState<RuntimeCapabilities>();
  const [catalogError, setCatalogError] = useState('');
  const [syncError, setSyncError] = useState<{ message: string; status?: number }>();
  const [actionError, setActionError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dirty,setDirty]=useState(false);
  const [restore,setRestore]=useState<number>();
  const [showTools,setShowTools]=useState(false);
  const [model, setModel] = useState('');
  const [agentChoice,chooseAgent]=useState<AgentId>();
  const draftKey = `hws-runtime-draft:${draftScope()}${projectId}`;
  const [prompt, setPrompt] = useState(() => {
    try {
      const previous=sessionStorage.getItem(draftKey)??localStorage.getItem(draftKey)??'';
      return previous.slice(0,24000);
    } catch { return ''; }
  });
  const actionLock = useRef(false);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const uploadInput=useRef<HTMLInputElement>(null);
  const [uploadStatus,setUploadStatus]=useState('');
  const requestKey = useRef<{ id: string; key: string; turn?:number }>(undefined);
  const retryKey=useRef<{requestId:string;expectedTurn:number;revision:number}>(undefined);
  const [retriedTurn,setRetriedTurn]=useState<number>();
  const log=useRef<HTMLOListElement>(null);
  const followLog=useRef(true);
  useEffect(()=>{
    const list=log.current;
    if(list&&followLog.current)list.scrollTop=list.scrollHeight;
  },[snapshot?.steps.at(-1)?.id,showTools,tab,snapshot?.state,!!capabilities]);
  const active = snapshot?.state === 'queued' || snapshot?.state === 'running';

  useEffect(() => {
    if (!visible || starting) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>,failures=0,loaded=!!snapshot;
    let progress='',interval=1200;
    async function poll() {
      let delay = 8000+Math.floor(Math.random()*1500);
      try {
        if (document.visibilityState === 'hidden' && loaded) { delay = 0; return; }
        const next = await api.snapshot(controller.signal);
        if (controller.signal.aborted) return;
        failures=0;loaded=true;setSnapshot(next); setSyncError(undefined);
        if (next.state === 'running' || next.state === 'queued') {
          const status=JSON.stringify([next.state,next.calls,next.revision,next.steps.at(-1)?.id,next.build]);
          interval=status===progress?Math.min(4800,interval*2):1200;
          progress=status;delay=interval+Math.floor(Math.random()*300);
          if(next.retryAt)delay=Math.max(1200,Math.min(10000,next.retryAt-Date.now()+300));
        } else progress='';
        if(next.activityId&&!controller.signal.aborted&&document.visibilityState==='visible'){
          // Wake on a project event, then fetch a fresh authorized snapshot.
          try{const notice=await api.changes(next.activityId,controller.signal);delay=notice.changed?100:500;}
          catch{delay=1800;}
        }
      } catch (error) { if (!controller.signal.aborted) {
        if ((historical || compact) && !loaded && error instanceof ApiError && error.status===404) {
          const status=await projectsApi.automation(controller.signal).catch(()=>null);
          if (controller.signal.aborted) return;
          if (status?.mode==='automation' && status.capabilities?.canStart && status.capabilities.canCreate) {
            setCapabilities(status.capabilities);setSyncError(undefined);setStarting(true);return;
          }
        }
        setSyncError({ message: errorText(error), status: error instanceof ApiError ? error.status : undefined });
        if(error instanceof ApiError&&[401,403,404,423].includes(error.status)) {
          setSnapshot(undefined);setHistoryOpen(false);delay=0;
        } else delay=Math.min(30000,1000*2**Math.min(5,failures++))+Math.floor(Math.random()*750);
      } }
      finally { if (!controller.signal.aborted && delay) timer = setTimeout(poll, delay); }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, refresh, visible, starting, historical, compact]);
  useEffect(()=>{
    if(savedHere&&snapshot?.repairable&&!active&&!dirty){setDismissed(undefined);setTab('preview');setSavedHere(false);}
    if(savedHere&&active)setDismissed(undefined);
  },[savedHere,snapshot?.repairable,active,dirty]);

  useEffect(()=>{
    const refreshTab=()=>{if(document.visibilityState==='visible'&&!busy){setStarting(false);setRefresh(n=>n+1);}};
    const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel(`hws-site:${projectId}`):undefined;
    channel?.addEventListener('message',refreshTab);
    document.addEventListener('visibilitychange',refreshTab);
    return ()=>{channel?.close();document.removeEventListener('visibilitychange',refreshTab);};
  },[projectId,busy]);

  const connected = !!snapshot && !syncError;
  const publication=usePublication(api,snapshot,connected&&!compact&&canDeploy,locked||!connected||busy||active||dirty);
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
  const catalog=useMemo(()=>capabilities?agentCatalog(capabilities,true):undefined,[capabilities]);
  const modelReady=!capabilities?.catalogOnly&&!!catalog?.models.some(m=>m.id===chosen&&m.available);
  const retired=!!snapshot&&!!catalog&&chosen===snapshot.model&&!catalog.models.some(m=>m.id===chosen);
  const pending=snapshot?.followUp;
  const canSend = agentReady && modelReady && (connected || starting) && !active && !pending && !busy && !locked && !dirty && !catalogError && !!prompt.trim();
  const canDefer=capabilities?.collaboration&&active&&snapshot?.canDefer&&snapshot.runId&&snapshot.turn!==undefined&&!pending&&snapshot.agent!=='plan'&&!locked&&!dirty&&!syncError;
  const deferredKey=useRef<{key:string;id:string}|undefined>(undefined);
  function defer(){
    if(!canDefer||!snapshot?.runId||snapshot.turn===undefined||!prompt.trim())return;
    const runId=snapshot.runId,expectedTurn=snapshot.turn,key=JSON.stringify([runId,prompt]);
    if(deferredKey.current?.key!==key)deferredKey.current={key,id:crypto.randomUUID()};
    const requestId=deferredKey.current.id;
    void execute(async()=>{await api.defer({requestId,runId,expectedTurn,prompt});editPrompt('');deferredKey.current=undefined;followLog.current=true;});
  }
  function editPrompt(value: string) {
    setPrompt(value);
    try {sessionStorage.setItem(draftKey,value);} catch { /* keep in memory */ }
  }
  const previewRevision=snapshot?.server?.revision??snapshot?.versions?.find(version=>version.rid===snapshot.selected)?.revision;
  function preparePrompt(value?:string) {
    if (!value || prompt || busy || locked || active) return;
    editPrompt(value);
    promptInput.current?.focus();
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
    if (requestKey.current?.key !== key) requestKey.current = {id:crypto.randomUUID(),key,turn:starting?undefined:snapshot?.turn};
    const {id:requestId,turn:expectedTurn}=requestKey.current;
    void execute(async () => {
      try {await (starting ? api.start : api.send)({ requestId, ...input,expectedTurn });}
      catch(error) {
        if(error instanceof ApiError&&error.status===409) {
          requestKey.current=undefined;setStarting(false);
          if(capabilities?.collaboration&&expectedTurn!==undefined){
            const live=await api.snapshot();
            if(live.turn===expectedTurn+1&&live.runId&&live.canDefer&&!live.followUp&&live.model===chosen&&live.agent===agent&&agent!=='plan'){
              await api.defer({requestId,runId:live.runId,expectedTurn:live.turn,prompt});editPrompt('');followLog.current=true;return;
            }
          }
          throw new Error('Cette conversation a évolué dans un autre onglet. Votre texte est conservé. Relisez les derniers messages avant de renvoyer.');
        }
        throw error;
      }
      setStarting(false);setSubmitted(true);
      editPrompt(''); requestKey.current = undefined;
      if(typeof BroadcastChannel!=='undefined') {
        const channel=new BroadcastChannel(`hws-site:${projectId}`);channel.postMessage('refresh');channel.close();
      }
    });
  }

  const refreshConnection = () => { setStarting(false);setRefresh(value => value + 1); };
  const reloadPreview=()=>{refreshConnection();refreshPreview(n=>n+1);};
  const frozen=locked||busy||active||!!pending||!connected||agent==='plan'||snapshot?.agent==='plan';
  function sourcesUpdated() {
    refreshConnection();
    if(typeof BroadcastChannel!=='undefined') {
      const channel=new BroadcastChannel(`hws-site:${projectId}`);channel.postMessage('refresh');channel.close();
    }
  }
  function retryLast() {
    if(!snapshot?.canRetry||snapshot.turn===undefined||snapshot.revision===undefined||retriedTurn===snapshot.turn||busy||locked||!connected)return;
    const {turn:expectedTurn,revision}=snapshot;
    if(retryKey.current?.expectedTurn!==expectedTurn||retryKey.current.revision!==revision)
      retryKey.current={requestId:crypto.randomUUID(),expectedTurn,revision};
    const input=retryKey.current;
    void execute(async()=>{
      await api.retry(input);
      setRetriedTurn(expectedTurn);followLog.current=true;sourcesUpdated();
    });
  }
  const composer = <form className="agent-workbench-compose" aria-label="Demander une modification" onSubmit={send}>
    {retired&&!locked&&<p role="status">Le modèle précédent n’est plus disponible. Votre brouillon est conservé. Choisissez un autre modèle pour continuer.</p>}
    {!agentReady && capabilities && <p role="alert">Agent indisponible. Choisissez un autre profil.</p>}
    {agent==='plan'&&<p className="small muted">Conseils uniquement. Pour modifier le site, choisissez Build ou HWS Web Architect.</p>}
    {locked&&<p className="small muted">Vous pouvez consulter le site. Seuls les éditeurs peuvent le modifier.</p>}
    {dirty&&<p className="small muted">Enregistrez vos modifications dans Fichiers avant d’envoyer une nouvelle demande.</p>}
    {uploadStatus&&<p className="small" role="status">{uploadStatus}</p>}
    <textarea aria-label="Votre consigne" ref={promptInput} rows={2} maxLength={24000} value={prompt} disabled={busy || locked} onChange={event => editPrompt(event.target.value)} placeholder={agent==='plan'?'Que souhaitez-vous analyser ?':'Que souhaitez-vous modifier ?'} onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key==='Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}/>
    {canDefer&&prompt.trim()&&<><button className="button secondary" type="button" disabled={busy} onClick={defer}>Mettre en attente</button><p className="small muted">Après la mission, l’IA compare les consignes et applique la suite si elle est compatible. Cette analyse peut consommer des crédits.</p></>}
    <div className="agent-toolbar" data-agent={agent}>
    {snapshot&&agent!=='plan'&&snapshot.agent!=='plan'&&capabilities?.tools.some(t=>['upload_image','import_image'].includes(t.id)&&t.state!=='unavailable')&&<>
      <input hidden type="file" multiple accept="image/jpeg,image/png,image/webp" aria-label="Images du projet" ref={uploadInput} onChange={event=>{
        const selection=Array.from(event.target.files??[]);event.target.value='';
        if(!selection.length)return;
        void execute(async()=>{
          const paths:string[]=[];
          try {
            for(const file of selection) {
              const stem=file.name.replace(/\.[^.]*$/,'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,100)||'photo';
              const path=`public/images/${stem}.webp`;
              setUploadStatus(`Import ${paths.length+1} / ${selection.length}…`);
              if(file.size>4000000)throw new Error('Choisissez un fichier de 4 Mo maximum.');
              await api.uploadImage(path,file);paths.push(path);
            }
          } finally {setUploadStatus(paths.length?`${paths.length} photo${paths.length>1?'s ajoutées':' ajoutée'}. Indiquez où les utiliser.`:'');}
        });
      }}/>
      <button className="icon-button attach-images" type="button" aria-label="Importer des images" title="Joindre des images · JPEG, PNG ou WebP · 4 Mo par fichier" disabled={busy||locked||active||!!syncError} onClick={()=>uploadInput.current?.click()}><Paperclip size={19}/></button>
    </>}
    <AgentPicker available={capabilities?.agents} value={agent} change={chooseAgent} disabled={busy||locked||active||!!syncError}/>
    {connected || starting ? <ModelPicker catalog={catalog} value={chosen} onChange={setModel} disabled={busy || locked || active || !!catalogError} placeholder="Modèle IA"/>
      : <span className="small muted">Hors connexion</span>}
      <button type="submit" aria-label="Envoyer" title="Envoyer (⌘ ou Ctrl + Entrée)" className="send-prompt" disabled={!canSend}><ArrowUp size={20}/></button></div>
    {catalogError && <p className="small muted">Catalogue du projet : {catalogError}</p>}
    {capabilities?.catalogOnly&&<p className="small muted">Cloudflare : génération désactivée en préproduction.</p>}
  </form>;
  const navigation = <nav aria-label={compact ? 'Vues du terminal' : 'Mon site'} className="agent-workbench-nav">{tabs.map(([key,label,Icon]) => <button key={key} type="button" aria-pressed={tab===key||(tab==='preview'&&key==='activity')} onClick={() => {setTab(key);if(key==='activity')promptInput.current?.focus();}}><Icon size={17}/>{label}</button>)}</nav>;
  const content = <div className="builder-layout" data-tab={tab}>
    <section className="builder-conversation" aria-label={compact ? 'Session IA' : 'Terminal de l’agent'}>
      <div className="builder-caption">
        {!compact&&<><Sparkles size={17}/> AI Builder</>}
        <button type="button" className="icon-button open-preview" aria-label="Voir l’aperçu" title="Voir l’aperçu" onClick={()=>setTab('preview')}><Eye size={18}/></button>
        {!compact&&<button type="button" className="icon-button toggle-journal" title="Journal technique" aria-label="Journal" aria-pressed={showTools} onClick={()=>setShowTools(value=>!value)}><Terminal size={18}/></button>}
      </div>
      {syncError && <div className="agent-connection-state" role="status">
        <strong>{syncError.status === 404 ? 'Discussion introuvable' : 'Connexion au Studio interrompue'}</strong>
        <p>{syncError.status === 404 && (compact || historical) ? 'Le service répond, mais aucune session n’est reliée à ce projet. Le brouillon n’est pas importé automatiquement.' : syncError.message}</p>
      </div>}
      {!snapshot && !starting && !syncError && <p role="status" className="small muted">{submitted ? 'Demande envoyée…' : 'Ouverture de votre site…'}</p>}
      {actionError && <p className="inline-error" role="alert">{actionError}</p>}
      {starting && <div className="builder-welcome"><h2>Quel site souhaitez-vous créer ?</h2>
        <p>Décrivez votre activité et ajoutez, si vous le souhaitez, un lien vers un site qui vous inspire.</p>
        <p className="muted small">Votre demande crée un nouveau brouillon indépendant. L’ancien reste accessible.</p></div>}
      {!snapshot && composer}
      {snapshot && <>
        {(active||showTools)&&<div className="agent-workbench-status"><span className="status-chip" data-tone={syncError || snapshot.state === 'failed' ? 'warning' : active ? 'info' : 'neutral'} role="status"><i/>{syncError ? 'Connexion interrompue' : progressText(snapshot)}</span>
          {showTools&&<span className="muted">{capabilities?.runtime ?? 'Service d’agents'} {capabilities?.version ?? ''}</span>}{active && !syncError && <button type="button" className="button secondary" disabled={busy || locked} onClick={() => void execute(() => api.abort(snapshot.runId))}><Square size={15}/> Arrêter</button>}</div>}
        {showTools&&snapshot.calls!==undefined&&<p className="small muted">{active?'Génération':'Dernière génération'} · {snapshot.calls} réponse{snapshot.calls>1?'s':''} du modèle</p>}
        {snapshot.progress&&active&&<p className="small muted">{snapshot.progress.verified} / {snapshot.progress.total} points vérifiés · Vous pouvez fermer cette fenêtre.</p>}
        {active&&!syncError&&snapshot.inference&&snapshot.inference.seconds>=5&&<p className="small muted">{snapshot.inference.receiving?'Réception de la réponse':'En attente du modèle'} · {snapshot.inference.seconds} s</p>}
        {snapshot.error && (!snapshot.canRetry||showTools)&&<p className="inline-error" role="alert">{snapshot.error==='Réponse non conforme à la confidentialité du projet.'
          ? 'Cette tentative a été interrompue par l’ancien contrôle. La cause exacte n’a pas été enregistrée. Aucun renvoi automatique.' : snapshot.error}</p>}
        {snapshot.state==='failed' && !snapshot.canRetry && snapshot.retryPrompt && !prompt && <button type="button" className="button secondary agent-restore" disabled={!!syncError || busy || locked} onClick={()=>preparePrompt(snapshot.retryPrompt)}>Reprendre la consigne sans l’envoyer</button>}
        {snapshot.build&&(showTools||!active&&snapshot.build.phase==='failed')&&<div className="build-tracker" role="status" data-phase={snapshot.build.phase}><span>{showTools?snapshot.build.detail:'La dernière modification ne peut pas encore être affichée.'}</span></div>}
        {showTools&&snapshot.review&&snapshot.review.revision===snapshot.revision&&<p className="small" role="status">{reviewLabel[snapshot.review.decision]}{snapshot.review.checks>0?` · ${snapshot.review.checks} point(s)` : ''}</p>}
        {agent!=='plan' && snapshot.agent!=='plan' && (snapshot.imagesAdded || (snapshot.build?.phase==='failed' && snapshot.revision===snapshot.build.revision && snapshot.steps.some(step=>step.type==='tool' && step.tool==='build_project' && step.state==='error'))) && capabilities?.tools.some(t=>t.id==='build_project'&&t.state!=='unavailable') &&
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
        {showTools&&snapshot.inspection&&<p className="muted small">Chromium · {snapshot.inspection.width} px · {snapshot.inspection.actions} action(s) · {snapshot.inspection.errors} erreur(s){snapshot.inspection.overflow?' · débordement horizontal':''}</p>}
        {snapshot.permissions.map(permission => <section className="agent-permission" key={permission.id} aria-label="Autorisation demandée par l’agent"><div><strong>Autoriser {permission.tool} ?</strong><p>{permission.scope.join(' · ')}</p></div>
          <button type="button" className="button secondary" disabled={locked || busy || !!syncError} onClick={() => void execute(() => api.reply(permission.id, 'reject'))}>Refuser</button>
          <button type="button" className="button primary" disabled={locked || busy || !!syncError} onClick={() => void execute(() => api.reply(permission.id, 'once'))}>Autoriser une fois</button></section>)}
        <section className="agent-workbench-pane" aria-label="Activité de l’agent">
          {!!snapshot.steps.length&&<ol ref={log} onScroll={event=>{const el=event.currentTarget;followLog.current=el.scrollHeight-el.clientHeight-el.scrollTop<48;}} className="agent-workbench-log" aria-label="Historique de la session" tabIndex={0}>
            {((snapshot.conversationSize??0)>8||(snapshot.conversationSize??0)>snapshot.steps.filter(step=>step.type==='message').length)&&<li><button type="button" className="button quiet" onClick={()=>setHistoryOpen(true)}>Messages précédents</button></li>}
            {snapshot.steps.filter(step=>compact||showTools||step.type==='message'||step.state==='running'||step===snapshot.steps.at(-1)).map(step => step.type === 'message' ? <li key={step.id} className="agent-message" data-speaker={step.speaker}><strong>{step.speaker === 'user' ? capabilities?.collaboration?'Équipe':'Vous' : 'Agent'}</strong><p>{step.text}</p>
              {step.speaker==='agent'&&step.creditsRemaining!==undefined&&<small className="muted" role="status">Crédits restants : {step.creditsRemaining.toLocaleString('fr-FR')}</small>}</li>
              : <li key={step.id} className="agent-tool-event"><Terminal size={16}/><strong>{step.tool}</strong><span>{toolLabel[step.state]}</span>{step.title && <p>{step.title}</p>}</li>)}
          </ol>}
          {pending&&<section className="hws-follow" aria-label="Consigne suivante"><strong role="status">{pending.stage==='waiting'?'Demande en attente':pending.stage==='comparing'?'Comparaison des consignes…':'Confirmation nécessaire'}</strong><p>{pending.prompt}</p>
            {pending.reason&&<p>{pending.reason}</p>}
            {!locked&&pending.stage!=='comparing'&&<div>{pending.stage==='confirm'&&<button className="button primary" type="button" disabled={busy||!!syncError||dirty} onClick={()=>void execute(()=>api.follow({id:pending.id,revision:snapshot.revision!,action:'approve'}))}>Appliquer malgré le risque</button>}
            <button className="button secondary" type="button" disabled={busy||!!syncError} onClick={()=>void execute(()=>api.follow({id:pending.id,revision:snapshot.revision!,action:'discard'}))}>Retirer la demande</button></div>}</section>}
          {!pending&&!retired&&(snapshot.state==='paused'||snapshot.canRetry)&&chosen===snapshot.model&&<section className="agent-pause" aria-label="Suite de la session">
            <Info size={16} aria-hidden="true"/><p role="status">{snapshot.pauseReason?pauseText[snapshot.pauseReason]:snapshot.canRetry?'Le modèle n’a pas pu terminer la demande.':'La génération a été suspendue.'}</p>
            {canDeploy&&['limit','credits'].includes(snapshot.pauseReason??'')&&<a className="button secondary" href="/?vue=offre" target="_blank" rel="noopener noreferrer">Offre et crédits</a>}
            {['billing','reconcile'].includes(snapshot.pauseReason??'')&&<a className="button secondary" href="/assistance" target="_blank" rel="noopener noreferrer">Contacter HWS</a>}
            {snapshot.canRetry&&<button type="button" title="Relancer la dernière demande avec le modèle et le profil d’origine" disabled={!modelReady||!!syncError||busy||locked||retriedTurn===snapshot.turn||dirty} onClick={retryLast}><RotateCcw size={15}/>Réessayer</button>}
          </section>}
          {composer}
        </section>
      </>}
      {syncError?.status===503&&<button type="button" className="button quiet" onClick={()=>setHistoryOpen(true)}>Lire la copie de secours</button>}
      {historical && <div className="builder-archives"><a href={`/editor/${projectId}?mode=legacy`}>Ancien brouillon</a><button type="button" className="button quiet" onClick={()=>setArchives(true)}><History size={15}/> Anciennes conversations</button></div>}
    </section>
    <div className="builder-output">
        {snapshot&&<div className="revision-bar">
          {active&&snapshot.build?.phase==='building'?<span>Préparation de l’aperçu…</span>:active&&snapshot.build?.phase==='checking'?<span>Vérification de l’aperçu…</span>:previewRevision!==undefined&&previewRevision!==snapshot.revision?<span>L’aperçu affiche la version précédente.</span>:null}
          {tab==='hosting'&&snapshot.repository&&<span>{({blocked:'Dépôt indisponible',synced:'Dépôt synchronisé',pending:'Synchronisation…',retrying:'Synchronisation en attente'})[snapshot.repository]}</span>}
          {snapshot.previousRevision!==undefined&&<button type="button" className="button quiet" disabled={frozen||dirty} onClick={()=>setRestore(snapshot.revision)}><Undo2 size={15}/>Restaurer l’étape précédente</button>}
        </div>}
        {restore!==undefined&&<Dialog title="Restaurer l’étape précédente ?" close={()=>setRestore(undefined)}>
          <p>Les fichiers et images retrouveront leur état précédent. La conversation et le site en ligne seront conservés.</p>
          <button className="button primary" type="button" disabled={frozen||dirty||snapshot?.revision!==restore} onClick={()=>void execute(async()=>{
            await api.sources({action:'restore',revision:restore});setRestore(undefined);setTab('preview');sourcesUpdated();
          })}>Restaurer le brouillon</button>
          {actionError&&<p role="alert">{actionError}</p>}
        </Dialog>}
        {tab==='hosting'&&<AgentReleases api={api} snapshot={snapshot} locked={locked||!!syncError||active||dirty||busy||publication.busy} publication={canDeploy&&!compact?publication:undefined}/>}
        {tab === 'code' && (snapshot ? <FileExplorer api={api} online={!syncError} refresh={snapshot.revision??0} locked={frozen} onSaved={()=>{setSavedHere(true);sourcesUpdated();}} onDirty={setDirty}/> : <p className="agent-workbench-empty muted">Les fichiers apparaîtront ici dès la première écriture de l’agent.</p>)}
        {(tab === 'preview' || tab==='activity' && !compact) && <section className="agent-workbench-pane builder-preview" aria-labelledby="agent-preview-title"><h2 id="agent-preview-title">Aperçu du projet</h2>
          {snapshot?.repairable&&!active&&!locked&&!syncError&&dismissed!==snapshot.revision&&<aside className="hws-repair" role="alert">
            <strong>La compilation a échoué</strong><p>Votre modification est enregistrée. L’IA peut analyser et corriger le brouillon. Des crédits peuvent être utilisés.</p>
            <button type="button" className="button primary" disabled={frozen||dirty||!modelReady} onClick={()=>void execute(async()=>{
              await api.repair({requestId:crypto.randomUUID(),revision:snapshot.revision!,expectedTurn:snapshot.turn!,model:chosen});setTab('activity');followLog.current=true;
            })}>Corriger l’erreur</button>
            <button type="button" className="button quiet" onClick={()=>{setDismissed(snapshot.revision);setTab('code');}}>Modifier moi-même</button>
          </aside>}
          {snapshot?.preview && !syncError ? <><div className="builder-preview-toolbar"><div><button type="button" className="button quiet" aria-pressed={!mobile} onClick={()=>setMobile(false)}>Bureau</button><button type="button" className="button quiet" aria-pressed={mobile} onClick={()=>setMobile(true)}>Mobile</button><button type="button" className="icon-button" aria-label="Recharger l’aperçu" onClick={reloadPreview}><RefreshCw size={16}/></button></div><a className="button secondary" href={snapshot.preview} target="_blank" rel="noopener noreferrer">Ouvrir dans le navigateur <ArrowUpRight size={16}/></a></div>
            <PreviewFrame key={`${previewKey}:${snapshot.preview}`} src={snapshot.preview} mobile={mobile} reload={reloadPreview}/></>
            : <div className="agent-workbench-empty muted"><Eye size={24}/><strong>{syncError?'Aperçu indisponible':active&&snapshot?progressText(snapshot):'Votre aperçu apparaîtra ici'}</strong><p>{active?'Il s’affichera automatiquement, sans actualiser la page.':'Retrouvez les demandes et les réponses dans Activité.'}</p><button type="button" className="button secondary" onClick={()=>setTab('activity')}>Voir la discussion</button>{historical && <a className="button secondary" href={`/editor/${projectId}?mode=preview`} target="_blank" rel="noopener noreferrer">Voir le brouillon enregistré <ArrowUpRight size={16}/></a>}</div>}</section>}
    </div>
    {archives && <HistoricalConversations api={legacy} close={()=>setArchives(false)}/>}
    {historyOpen&&<Conversation api={api} size={snapshot?.conversationSize} close={()=>setHistoryOpen(false)}/>}
  </div>;
  if (compact) return <section className="agent-terminal" aria-label="Terminal de l’agent">
    <header className="agent-terminal-head"><Terminal size={18}/><h2>Terminal de l’agent</h2><button type="button" className="icon-button" aria-label="Vérifier la connexion du service d’agents" onClick={refreshConnection}><RefreshCw size={16}/></button></header>
    <p className="small muted agent-terminal-note">Les liens restent dans la consigne. L’agent choisit ses outils ; ce terminal ne réécrit pas le brouillon enregistré dans le Studio.</p>
    {snapshot && navigation}
    {content}
  </section>;
  return <div className="dashboard-shell agent-workbench">
    <header className="agent-workbench-head"><a className="icon-button" href="/" aria-label="Retour aux projets"><ArrowLeft size={19}/></a><Brand/>
      <div className="agent-workbench-title"><small>Sites web / AI Builder</small><h1>{snapshot?.name ?? name ?? 'Mon site'}</h1></div>
      {navigation}<AppearanceControl/>
      <button type="button" className="icon-button" aria-label="Vérifier la connexion du service d’agents" title="Actualiser l’état du projet et vérifier la connexion au moteur" onClick={refreshConnection}><RefreshCw size={17}/></button>
      {canDeploy?publication.controls:<span className="small muted">{locked?'Lecture seule':'Édition'}</span>}
    </header>
    <main className="agent-workbench-main" id="workspace-content">{content}</main>
  </div>;
}

function Conversation({api,close,size}:{api:Api;close:()=>void;size?:number}) {
  const [page,setPage]=useState<Awaited<ReturnType<Api['conversation']>>>();
  const [cursors,setCursors]=useState<number[]>([]);
  const [error,setError]=useState('');
  const refreshSize=cursors.length?undefined:size;
  useEffect(()=>{
    const controller=new AbortController();setPage(undefined);setError('');
    void api.conversation(cursors.at(-1),controller.signal).then(next=>{
      if(!controller.signal.aborted)setPage(next);
    },reason=>{if(!controller.signal.aborted)setError(errorText(reason));});
    return ()=>controller.abort();
  },[api,cursors,refreshSize]);
  return <Dialog title="Conversation du site" close={close}>
    {error?<p role="alert">{error}</p>:!page?<p role="status">Chargement…</p>:<>
      {page.source==='replica'&&<p role="status">Copie de secours en lecture seule. Les derniers messages peuvent manquer.</p>}
      {page.messages.some(m=>m.at===null)&&<p className="small muted">Projet antérieur à l’historique permanent : seuls les anciens messages encore disponibles sont affichés.</p>}
      <ol className="agent-workbench-log" aria-label="Messages du site" key={cursors.at(-1)??0} tabIndex={0}>
        {page.messages.map(m=><li key={m.id} className="agent-message" data-speaker={m.speaker}><strong>{m.speaker==='user'?'Vous':'Agent'} · {m.seq}</strong><p>{m.text}</p></li>)}
      </ol>
    </>}
    <div className="conversation-pages"><button type="button" className="button secondary" disabled={!page?.before} onClick={()=>{if(page?.before)setCursors([...cursors,page.before]);}}>Plus anciens</button>
      <button type="button" className="button secondary" disabled={!error&&(!page||!cursors.length)} onClick={()=>setCursors(error?[...cursors]:cursors.slice(0,-1))}>{error?'Réessayer':'Plus récents'}</button></div>
  </Dialog>;
}

function FileExplorer({ api, online, refresh,locked,onSaved,onDirty }: { api: Api; online: boolean; refresh: number;locked:boolean;onSaved:()=>void;onDirty:(value:boolean)=>void }) {
  const [path, setPath] = useState('');
  const [selection, setSelection] = useState('');
  const [tree, setTree] = useState<AutomationTree>();
  const [source, setSource] = useState<AutomationFile>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController(); setTree(undefined); setError('');
    void api.tree(path, controller.signal).then(tree=>{if(!controller.signal.aborted)setTree(tree);}, reason => { if (!controller.signal.aborted) setError(errorText(reason)); });
    return () => controller.abort();
  }, [api,path,online,refresh]);
  useEffect(() => {
    if (!selection) {setSource(undefined);return;}
    if (!online || source?.path===selection) return;
    setSource(undefined);
    const controller = new AbortController();
    setError('');
    void api.file(selection, controller.signal).then(file=>{if(!controller.signal.aborted)setSource(file);}, reason => { if (!controller.signal.aborted) setError(errorText(reason)); });
    return () => controller.abort();
  }, [api,selection,online]);
  const open = (dir: string) => { setPath(dir); setSelection(''); };
  return <section className="agent-workbench-pane" aria-label="Fichiers du workspace">
    <h2>Fichiers du projet</h2>
    {error && <p role="alert" className="inline-error">{error}</p>}
    <div className="agent-files-grid"><div className="agent-directory">
      <button type="button" className="button quiet" aria-label="Dossier parent" disabled={!path || !online} onClick={() => open(path.split('/').slice(0,-1).join('/'))}><ArrowUp size={15}/>{path || 'Racine'}</button>
      {tree ? <ul>{tree.entries.map(entry => <li key={entry.path}><button type="button" className="button quiet" aria-pressed={entry.type==='file' ? selection===entry.path : undefined} onClick={() => entry.type==='directory' ? open(entry.path) : setSelection(entry.path)} disabled={!online}>
        {entry.type==='directory' ? <Folder size={16}/> : <FileText size={16}/>}<span>{entry.path.split('/').at(-1)}</span>{entry.type==='directory'&&<ChevronRight size={13}/>}</button></li>)}</ul> : !error && <p className="muted" role="status">{online ? 'Chargement des fichiers…' : 'Workspace déconnecté'}</p>}
      {tree?.truncated && <p className="small muted">Liste partielle : le dossier dépasse la limite d’affichage.</p>}{tree && !tree.entries.length && <p className="muted">Dossier vide.</p>}
    </div><div className="agent-file-view">{source?.path === selection ? <><strong><Code2 size={16}/>{selection}</strong>{source.truncated && <p className="muted">Extrait du fichier (taille limitée).</p>}
      {source.media?<p>{source.media.type} · {Math.ceil(source.media.bytes/1000)} ko · Lecture seule</p>:source.image?<>
        <p>{source.image.width} × {source.image.height} px · {Math.ceil(source.image.bytes/1000)} ko</p>
        {source.image.credit&&<p>Openverse · {source.image.credit.license.toUpperCase()} · {source.image.credit.author} · {source.image.credit.source}</p>}
        <img alt={selection} src={api.image(selection)} width={source.image.width} height={source.image.height}/></>:source.revision===undefined?<pre tabIndex={0}>{source.text}</pre>:<Suspense fallback={<p>Ouverture…</p>}><AgentCode key={selection} api={api} file={source} locked={locked} revision={refresh} onSaved={onSaved} onDirty={onDirty}/></Suspense>}</> : <div className="agent-workbench-empty muted"><Code2 size={28}/><p>{selection && !error ? 'Ouverture…' : 'Choisissez un fichier.'}</p></div>}</div></div>
  </section>;
}
