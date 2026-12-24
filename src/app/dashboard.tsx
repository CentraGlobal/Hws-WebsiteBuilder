import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Archive, ArrowRight, CircleHelp, Globe2, LayoutGrid, ListFilter, Plus, Search, Wallet, X } from 'lucide-react';
import type { ProjectCard } from '../site/projects';
import type { Catalog } from '../site/assistant';
import { commerceApi, projectsApi,studioBase } from './api';
import type { CommerceSummary } from '../site/commerce';
import { Dialog, IconLabel } from './components';
import { AppearanceControl } from './appearance';
import { OfferView } from './commerce';
import { Launchpad } from './launchpad';
import { CommandPalette } from './command-palette';
import { StudioSelect } from './studio-controls';
import { agentCatalog, ModelPicker } from './model-picker';
import { SiteCard } from './project-cards';
import { Brand, StudioFooter } from './studio-identity';
import { emptyWeb, webForSend, WebSourceFields, type WebDraft } from './web-source-fields';
import type { AgentId,AutomationAvailability } from '../site/automation';
import {AgentPicker} from './agent-picker';
import type {Profile} from '../site/accounts';
import {CircleUserRound} from 'lucide-react';

const sortChoices = [{ value: 'recent', label: 'Récents' }, { value: 'name', label: 'Nom A–Z' }];
type View = 'projects' | 'published' | 'archived' | 'offer';
const initialView = (): View => new Map<string, View>([['offre','offer'], ['publications','published'], ['archives','archived']]).get(new URLSearchParams(location.search).get('vue') ?? '') ?? 'projects';

export default function Dashboard({profile}:{profile?:Profile}) {
  const owner=!profile||profile.role==='owner';
  const [projects, setProjects] = useState<ProjectCard[]>();
  const [view, setView] = useState<View>(()=>!owner&&initialView()==='offer'?'projects':initialView());
  const [commerce, setCommerce] = useState<CommerceSummary>();
  const [lab,setLab]=useState('');
  async function checkLab(){
    setLab('En cours…');
    try{
      const {widths}=await projectsApi.lab();
      setLab(`Atelier fictif : modification, suppression, compilation et bouton Horaires vérifiés à ${widths.join(' et ')} px.`);
    }catch(error){setLab(error instanceof Error?error.message:'Contrôle interrompu.');}
  }
  const reloadCommerce = useCallback(async () => { if(!owner)return;try { setCommerce(await commerceApi.summary()); } catch { /* retry in the offer view */ } }, [owner]);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('recent');
  const [dialog, setDialog] = useState<'create' | 'help' | ProjectCard | null>(null);
  const [catalog, setCatalog] = useState<Catalog>();
  const [automation, setAutomation] = useState<AutomationAvailability>();
  const [agent,setAgent]=useState<AgentId>('build');
  const availableAgents=automation?.mode==='automation'?automation.capabilities?.agents:undefined;
  const catalogOnly=automation?.mode==='automation'&&automation.capabilities?.catalogOnly===true;
  const [model, setModel] = useState('');
  const discovery=useRef(0);
  const [simple,setSimple]=useState(false);
  const [prompt, setPrompt] = useState('');
  const [webDraft, setWebDraft] = useState<WebDraft>(emptyWeb);
  const legacy = automation?.mode === 'legacy-fixture';
  const webReady = !!catalog?.webReferences;
  const { web, issue: webIssue } = legacy ? webForSend(prompt, webDraft, webReady) : { web: undefined, issue: undefined };
  const minimum = legacy ? 30 : 1;
  const maximum = legacy ? 10_000 : 24_000;
  const [modelError, setModelError] = useState('');
  const requestKey = useRef<{ id: string; input: string }>(undefined);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [note, setNote] = useState('');
  const pending = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  async function reload(signal?: AbortSignal) {
    setLoadError('');
    try {
      const data = await projectsApi.list(signal);
      if (!signal?.aborted) { setProjects(data.projects); void reloadCommerce(); }
    } catch (e) { if (!signal?.aborted) setLoadError(e instanceof Error ? e.message : 'Chargement impossible.'); }
  }
  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    const focus = (event: PageTransitionEvent) => { if (event.persisted) void reload(controller.signal); };
    window.addEventListener('pageshow', focus);
    return () => { controller.abort(); window.removeEventListener('pageshow', focus); };
  }, []);
  const switchView = (next: View) => {
    const urls = { projects: '/', published: '/?vue=publications', archived: '/?vue=archives', offer: '/?vue=offre' };
    history.replaceState(null, '', studioBase+urls[next]);
    if (next === 'offer') void reloadCommerce();
    setView(next); setSearch(''); setNote('');
  };
  function loadModels() {
    const attempt=++discovery.current;setSimple(false);
    setCatalog(undefined); setAutomation(undefined); setModelError(''); setModel('');setAgent('build');
    void projectsApi.automation().then(async data => {
      if(attempt!==discovery.current)return;
      setAutomation(data);
      if (data.mode === 'legacy-fixture') { const models=await projectsApi.models();if(attempt===discovery.current)setCatalog(models);return; }
      const ready = !!(data.capabilities?.canCreate||data.capabilities?.catalogOnly) && !!data.capabilities.models.length;
      const catalog=agentCatalog(data.capabilities,ready);setCatalog(catalog);
      const caps=data.capabilities;
      if(!caps?.canCreate||caps.catalogOnly)return;
      const choices=catalog.models.filter(m=>m.available&&m.build!==false);
      const preferred=choices.find(m=>caps.models.some(c=>c.id===m.id&&c.localTest))??choices.find(m=>m.id==='openai/gpt-6.2-sol')??(choices.length===1&&!caps.catalogStatus?choices[0]:undefined);
      if(!preferred)return;
      setModel(preferred.id);
      if(!studioBase&&caps.agents?.includes('hws-web-architect'))setAgent('hws-web-architect');
      setSimple(caps.generationMode==='provider');
    }).catch(error => {if(attempt===discovery.current)setModelError(error instanceof Error ? error.message : 'Catalogue indisponible.');});
  }
  const openCreate = () => { setActionError(''); setPrompt(''); setWebDraft(emptyWeb); requestKey.current = undefined; setDialog('create'); loadModels(); };
  const close = () => { if (!pending.current) setDialog(null); };
  async function execute(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setActionError('');
    try { await action(); }
    catch (e) { setActionError(e instanceof Error ? e.message : 'Une erreur est survenue. Réessayez.'); }
    finally { pending.current = false; setBusy(false); }
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(catalogOnly)return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get('name') ?? '').trim() || (legacy?'':`Mon site ${(projects?.length??0)+1}`);
    if (!name) { setActionError('Entrez un nom pour votre site.'); return; }
    const selection = catalog?.models.find(item => item.id === model && item.available && item.build !== false);
    if (!selection || prompt.trim().length < minimum) { setActionError('Choisissez un modèle actif et écrivez une consigne.'); return; }
    if (webIssue) { setActionError(webIssue); return; }
    const input = JSON.stringify({ name, model, prompt, web, legacy,agent });
    if (requestKey.current?.input !== input) requestKey.current = { id: crypto.randomUUID(), input };
    const requestId = requestKey.current.id;
    void execute(async () => {
      const { id } = await projectsApi.create(legacy ? { name, model, prompt: prompt.trim(), requestId, web }
        : { kind: 'automation', name, model, prompt, requestId,...(availableAgents?{agent}:{}) });
      location.assign(`${studioBase}/editor/${id}`);
    });
  }
  const active = projects?.filter(project => !project.archived) ?? [];
  const published = projects?.filter(project => project.agentSite || project.summary?.published) ?? [];
  const archived = projects?.filter(project => project.archived) ?? [];
  const selected = view === 'projects' ? active : view === 'published' ? published : archived;
  const normalize = (name: string) => name.normalize('NFD').replace(/\p{Mark}/gu, '').toLocaleLowerCase('fr');
  const projectName = (project: ProjectCard) => project.automation?.name ?? project.summary?.name ?? '';
  const projectDate = (project: ProjectCard) => project.summary?.updatedAt ?? project.automation?.createdAt ?? '';
  const filtered = selected.filter(project => !search.trim() || normalize(projectName(project)).includes(normalize(search.trim())))
    .sort((a, b) => sort === 'name' ? projectName(a).localeCompare(projectName(b), 'fr') : projectDate(b).localeCompare(projectDate(a)));
  const titles = { projects: 'Sites web', published: 'Publications', archived: 'Archives', offer: 'Offre et crédits' };
  const limited = commerce && commerce.status !== 'development' && (!commerce.canEdit || commerce.projects >= commerce.limit);
  const canCreate = !!projects && !limited && profile?.role!=='viewer'&&!profile?.projectId;
  const hasBuildModel = catalog?.models.some(item => item.available && item.build !== false);
  const commands = [
    ...(canCreate ? [{ id: 'create', label: 'Créer un site', detail: 'Nouveau projet', run: () => openCreate() }] : []),
    { id: 'published', label: 'Voir les publications', detail: 'Projets mis en ligne', run: () => switchView('published') },
    ...active.flatMap(project => projectName(project) ? [{ id: project.id, label: `Ouvrir ${projectName(project)}`, detail: 'Reprendre le projet dans l’atelier', run: () => location.assign(`${studioBase}/editor/${project.id}`) }] : []),
  ];
  return <div className="dashboard-shell">
    <a className="skip" href="#dashboard-content">Aller aux sites</a>
    <aside className="dashboard-rail">
      <Brand/>
      <nav className="dashboard-nav" aria-label="Espace de travail">
        {([['projects', LayoutGrid, 'Sites web'], ['published', Globe2, 'Publications'], ['archived', Archive, 'Archives'], ['offer', Wallet, 'Offre et crédits']] as const).filter(([key])=>owner||key!=='offer').map(([key, Icon, name]) => <button key={key} type="button" aria-current={view === key ? 'page' : undefined} onClick={() => switchView(key)}><Icon size={17}/><span>{name}</span></button>)}
      </nav>
      <button className="rail-help" type="button" onClick={() => setDialog('help')}><CircleHelp size={17}/> Aide et prise en main</button>
    </aside>
    <div className="dashboard-main">
      <header className="dashboard-header">
        <div className="breadcrumb"><span>{studioBase?'Recette privée':'Espace de travail'}</span><span aria-hidden="true">/</span><strong>{titles[view]}</strong></div>
        <div className="dashboard-controls">{profile?<a href="/?vue=compte" className="icon-button" aria-label="Mon compte" title="Mon compte"><CircleUserRound size={20}/></a>:<span className="env-indicator"><i/> {['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) ? 'Espace local' : 'HWS Studio'}</span>}<CommandPalette actions={commands} suspended={!!dialog}/><AppearanceControl/></div>
      </header>
      <main id="dashboard-content" className="dashboard-content" tabIndex={-1}>
        {studioBase&&<p className="dashboard-note" role="status">Recette privée · Sites fictifs uniquement · IA facturable · <a href="/">Quitter la recette</a></p>}
        {studioBase&&owner&&<div className="dashboard-note"><button className="button secondary" type="button" disabled={lab==='En cours…'} onClick={checkLab}>Tester le moteur sans IA</button> <span role="status">{lab||'Atelier fictif temporaire · 1 compilation et 2 contrôles Chromium sur Cloudflare.'}</span></div>}
        {profile&&!owner&&<p role="status">Espace partagé · {profile.role==='viewer'?'Lecture seule':'Édition'}</p>}
        {view === 'projects' && !active.length && !loadError && projects && owner ? <Launchpad create={openCreate} disabled={!canCreate}/> : <div className="dashboard-heading">
          <div><h1>{titles[view]}</h1>
            <p>{view === 'projects' ? 'Retrouvez vos brouillons et vos sites en ligne.' : view === 'offer' ? 'Gérez l’hébergement de vos sites et suivez le solde de votre espace.' : view === 'published' ? 'Consultez les versions en ligne ou reprenez leur brouillon dans le Studio.' : 'Retrouvez les projets archivés. Vous pouvez les restaurer à tout moment.'}</p></div>
          {view !== 'offer' && <button type="button" className="button primary" onClick={() => openCreate()} disabled={!canCreate}><Plus size={18}/> Créer un site</button>}
        </div>}
        {note && <p className="dashboard-note" role="status">{note}</p>}
        {view !== 'offer' && commerce?.status === 'trial' && <p className="commerce-limit small muted">Essai · {commerce.projects}/{commerce.limit} {commerce.limit === 1 ? 'site' : 'sites'} · aperçu privé uniquement <a href="/?vue=offre">Voir l’offre et les crédits</a></p>}
        {view === 'offer' ? <OfferView access={commerce} reload={reloadCommerce}/> : <section id="mes-projets" className="project-list" aria-labelledby="projects-title">
          <div className="list-head"><h2 id="projects-title">{view === 'projects' ? 'Mes projets' : titles[view]} {projects && <small>{search.trim() ? `${filtered.length}/${selected.length}` : selected.length}</small>}</h2>
            <div className="list-tools"><div className="search-field"><Search size={16}/><input aria-label="Rechercher un site" ref={searchInput} value={search} onChange={event => setSearch(event.target.value)} placeholder="Rechercher…"/>
              {search && <button className="icon-button" type="button" onClick={() => { setSearch(''); searchInput.current?.focus(); }}><X size={14}/><IconLabel>Effacer la recherche</IconLabel></button>}</div>
              <StudioSelect label="Trier les sites" icon={<ListFilter size={15}/>} value={sort} choices={sortChoices} onChange={setSort}/></div></div>
          {loadError ? <div className="list-empty"><p role="alert">{loadError}</p><button className="button secondary" type="button" onClick={() => void reload()}>Réessayer</button></div>
          : !projects ? <div className="list-empty" role="status">Chargement des sites…</div>
          : filtered.length ? <ul className="project-cards" role="list">{filtered.map(project => <SiteCard key={project.id} project={project} manage={owner?() => { setActionError(''); setDialog(project); }:undefined}/>)}</ul>
          : <div className="list-empty"><span className="empty-icon"><LayoutGrid size={23}/></span>
            <h3>{search.trim() ? 'Aucun résultat' : view === 'projects' ? 'Aucun site actif' : view === 'published' ? 'Aucun site en ligne' : 'Aucun projet archivé'}</h3>
            <p>{search.trim() ? 'Essayez un autre nom.' : view === 'projects' ? 'Créez votre premier site pour ouvrir l’éditeur visuel.' : view === 'published' ? 'Les sites apparaissent ici après une publication réussie.' : 'Les sites que vous archivez apparaîtront ici.'}</p>
            {!!search.trim() && <button type="button" className="button secondary" onClick={() => setSearch('')}>Effacer le filtre</button>}
          </div>}
        </section>}
      </main>
      <StudioFooter/>
    </div>
    {dialog === 'create' && <Dialog title="Créer un site" close={close} variant="creation-dialog">
      <form className="dialog-form generation-form" onSubmit={create}>
        <label className="form-label">{legacy?'Prompt complet':'Décrivez votre site'}<textarea data-dialog-focus aria-label={legacy?'Prompt complet':'Décrivez votre site · Prompt complet'} value={prompt} rows={7} minLength={minimum} maxLength={maximum} required disabled={busy} onChange={event => { setPrompt(event.target.value); if (webDraft.mode === 'link') setWebDraft(emptyWeb); }} placeholder="Ex. : Crée un site pour mon riad à Fès avec une galerie et une page de contact."/></label>
        {simple&&<button type="button" className="button quiet" onClick={()=>setSimple(false)}>Personnaliser le nom et les options IA · {catalog?.models.find(m=>m.id===model)?.label}</button>}
        <div hidden={simple||!automation}>
        <label className="form-label">Nom du site{!legacy&&' (facultatif)'}<input name="name" required={legacy} maxLength={48} disabled={busy} placeholder="Ex. : Mon entreprise"/></label>
        <AgentPicker caption="Agent" available={availableAgents} value={agent} change={setAgent} disabled={busy}/>
        {agent==='plan'&&<p className="small muted">Plan ouvre le projet en lecture seule. Passez à Build ou HWS Web Architect pour créer les fichiers.</p>}
        <ModelPicker caption="Modèle IA" catalog={catalog} value={model} onChange={setModel} disabled={busy} build
          placeholder={hasBuildModel ? 'Choisir un modèle IA' : modelError ? 'Catalogue indisponible' : catalog ? 'Aucun modèle actif' : 'Chargement des modèles…'}/>
        </div>
        {!catalog && !modelError && <p role="status" className="generation-model-note">Préparation du Studio…</p>}
        {modelError && <div><p role="alert" className="inline-error">{modelError}</p><button className="button secondary" type="button" onClick={loadModels}>Réessayer</button></div>}
        {catalog?.catalogStatus==='hosted-only'&&catalog.state==='ready'&&!catalogOnly&&!model&&<div role="status">Le service habituel est momentanément indisponible. Votre description est conservée. <button type="button" className="button secondary" onClick={loadModels}>Vérifier à nouveau</button></div>}
        {catalog?.state === 'inactive' && <div className="generation-model-note"><p>{legacy ? 'Les API IA ne sont pas activées. Vous pouvez préparer votre prompt ; aucun site de démonstration ne sera créé à sa place.'
          : 'La création est temporairement indisponible. Votre description reste dans ce formulaire.'}</p>{!legacy && <button type="button" className="button quiet" onClick={loadModels}>Vérifier la connexion</button>}</div>}
        {legacy && <WebSourceFields prompt={prompt} value={webDraft} available={webReady} disabled={busy} change={next => { setWebDraft(next); setActionError(''); }}/>}
        <p className="generation-prompt-hint"><span>Vous pourrez ajuster le brouillon avant de le publier.</span><span>{prompt.length.toLocaleString('fr-FR')} / {maximum.toLocaleString('fr-FR')}</span></p>
        {catalogOnly&&<p role="status" className="generation-model-note">Cloudflare · {catalog?.models.length} modèles détectés. La génération est désactivée en préproduction.</p>}
        {!catalogOnly&&automation?.mode==='automation'&&automation.capabilities?.generationMode==='provider'&&<p className="small muted">{automation.capabilities.models.find(m=>m.id===model)?.localTest
          ? 'Essai local gratuit · Texte et code, sans analyse des images.'
          : <>{automation.capabilities.models.find(m=>m.id===model)?.vision?'Des captures de votre site et de vos références peuvent être envoyées à l’IA. ':''}Aucun plafond HWS. L’utilisation de l’IA peut être facturée selon les tarifs du fournisseur.</>}</p>}
        {actionError && <p className="inline-error" role="alert">{actionError}</p>}
        <button className="button primary" type="submit" disabled={catalogOnly || busy || !model || !!webIssue || prompt.trim().length < minimum}>{busy ? 'Ouverture…' : legacy ? 'Démarrer la génération' : simple?'Créer mon site':'Démarrer l’agent'}<ArrowRight size={16}/></button>
      </form>
    </Dialog>}
    {dialog === 'help' && <Dialog title="Utiliser HWS Studio" close={close}><ol className="help-list"><li>Décrivez votre site. Vous pouvez personnaliser les options proposées avant de lancer la création.</li><li>Suivez son activité et naviguez dans les fichiers et l’aperçu du projet lorsqu’il est disponible.</li><li>La mise en ligne est distincte de l’aperçu.</li></ol></Dialog>}
  {dialog && typeof dialog === 'object' && <Dialog title={dialog.archived ? 'Restaurer le projet ?' : 'Archiver le projet ?'} close={close}>
      <p className="muted">{dialog.archived ? 'Le projet redevient modifiable et revient dans vos sites actifs.' : 'Le projet disparaît des sites actifs et son édition est verrouillée. Archiver ne met pas le site public hors ligne.'}</p>
      {actionError && <p role="alert" className="inline-error">{actionError}</p>}
      <button type="button" disabled={busy} className="button primary" onClick={() => void execute(async () => {
        const result = await projectsApi.archive(dialog.id, !dialog.archived);
        setProjects(old => old?.map(project => project.id === dialog.id ? { ...project, archived: result.archived } : project));
        setNote(result.archived ? 'Projet archivé.' : 'Projet restauré dans vos sites actifs.'); setDialog(null);
      })}>{busy ? 'Traitement…' : dialog.archived ? 'Restaurer le projet' : 'Archiver le projet'}</button>
    </Dialog>}
  </div>;
}
