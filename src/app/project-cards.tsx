import { useEffect, useRef, useState } from 'react';
import { Archive, ArrowRight, ArrowUpRight, Eye, Hammer, PanelTop, Pencil, TriangleAlert } from 'lucide-react';
import type { ProjectCard } from '../site/projects';
import { isPending } from '../site/publishing';
import { automationApi,projectsApi,studioBase } from './api';
import './project-cards.css';

const date = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const thumbnailWidth = 960;

function statusOf({ archived, summary, agentSite }: ProjectCard) {
  if (archived) return { tone: 'neutral', label: 'Archivé' };
  if (agentSite) return { tone:'positive', label:'En ligne' };
  if (!summary) return { tone: 'warning', label: 'État indisponible' };
  if (summary.build?.state === 'failed') return { tone: 'warning', label: 'Build à relancer' };
  if (summary.build && summary.build.state !== 'ready') return { tone: 'info', label: 'Construction IA' };
  if (isPending(summary.job)) return { tone: 'info', label: 'Publication en cours' };
  if (!summary.published) return { tone: 'neutral', label: 'Brouillon' };
  if (summary.revision > summary.published.revision) return { tone: 'info', label: 'Publié · modifications' };
  return { tone: 'positive', label: 'En ligne' };
}

function Thumbnail({ id }: { id: string }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const [html, setHtml] = useState<string>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const target = wrapper.current;
    if (!target) return;
    const controller = new AbortController();
    const load = () => void projectsApi.thumbnail(id, controller.signal).then(result => {
      if (!controller.signal.aborted) setHtml(result.html);
    }, () => { if (!controller.signal.aborted) setUnavailable(true); });
    const scale = (width: number) => target.style.setProperty('--thumbnail-scale', String(width / thumbnailWidth));
    scale(target.clientWidth);
    const resize = new ResizeObserver(([entry]) => scale(entry.contentRect.width));
    resize.observe(target);
    const visibility = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      visibility.disconnect();
      load();
    });
    visibility.observe(target);
    return () => { visibility.disconnect(); resize.disconnect(); controller.abort(); };
  }, [id]);
  return <div ref={wrapper} className="project-thumb">
    {html !== undefined ? <iframe title="Vignette de la page d’accueil" srcDoc={html} sandbox="allow-same-origin" referrerPolicy="no-referrer" tabIndex={-1} aria-hidden="true" inert/>
      : <div className="project-placeholder"><PanelTop size={24} aria-hidden="true"/><span>{unavailable ? 'Aperçu indisponible' : 'Chargement de l’aperçu…'}</span></div>}
  </div>;
}

function AgentThumbnail({id,name}:{id:string;name:string}) {
  const wrapper=useRef<HTMLDivElement>(null);
  const [image,setImage]=useState<string>();
  useEffect(()=>{
    const controller=new AbortController();
    let objectUrl:string|undefined;
    const target=wrapper.current;
    if(!target)return;
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(entry=>entry.isIntersecting))return;
      observer.disconnect();
      const api=automationApi(id);
      void api.snapshot(controller.signal).then(async snapshot=>{
        if(controller.signal.aborted||!snapshot.selected||!snapshot.versions?.some(v=>v.rid===snapshot.selected))return;
        const response=await fetch(api.proof(snapshot.selected,1440),{signal:controller.signal,credentials:'same-origin'});
        if(!response.ok||response.headers.get('content-type')?.split(';')[0]!=='image/jpeg')return;
        const blob=await response.blob();
        if(controller.signal.aborted)return;
        objectUrl=URL.createObjectURL(blob);setImage(objectUrl);
      }).catch(()=>{/* no compiled version yet: keep the placeholder */});
    },{rootMargin:'150px'});
    observer.observe(target);
    return ()=>{controller.abort();observer.disconnect();if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[id]);
  return <div className="project-thumb" ref={wrapper}>
    {image?<img className="project-hero-thumbnail" src={image} alt={`Aperçu de la page d’accueil : ${name}`} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={()=>setImage(undefined)}/>
      :<div className="project-placeholder"><PanelTop size={26} aria-hidden="true"/><span>Suivre la création du site</span></div>}
  </div>;
}

export function SiteCard({ project, manage }: { project: ProjectCard; manage?: () => void }) {
  const { id, summary, archived } = project;
  if (project.automation) {
    const { name, createdAt, provisioned } = project.automation;
    const editor = `${studioBase}/editor/${id}`;
    return <li className="project-card">
      <div className="project-cover"><div className="project-frame-bar"><span className="project-window" aria-hidden="true"><i/><i/><i/></span><span className="project-preview-label">AI Builder</span></div>
        {!archived&&provisioned?<AgentThumbnail id={id} name={name}/>:<div className="project-placeholder project-thumb"><PanelTop size={26} aria-hidden="true"/><span>{archived?'Projet archivé':'Suivre la création du site'}</span></div>}
        {!archived && provisioned && <a className="project-preview-link" href={`${editor}?mode=preview`} aria-label={`Ouvrir l’aperçu : ${name}`}><Eye size={15}/> Aperçu</a>}
      </div>
      <div className="project-card-main"><div className="project-card-title"><h3>{name}</h3><span className="status-chip" data-tone={project.agentSite?'positive':provisioned ? 'neutral' : 'warning'}><i/>{archived ? 'Archivé' : project.agentSite?'En ligne':provisioned ? 'Brouillon' : 'Connexion à vérifier'}</span></div>
        <div className="project-card-meta"><p>Créé le <time dateTime={createdAt}>{date.format(new Date(createdAt))}</time></p>{project.agentSite&&<a className="project-live" target="_blank" rel="noopener noreferrer" href={project.agentSite}>Voir en ligne <ArrowUpRight size={15}/></a>}</div>
        <div className="project-card-actions">{!archived && <a className="button project-edit" href={editor} aria-label={`Ouvrir le Studio : ${name}`}><Pencil size={16}/> Ouvrir le Studio <ArrowRight size={15}/></a>}
          {!archived&&provisioned&&<a className="icon-button" href={editor} target="_blank" rel="noopener noreferrer" title="Ouvrir dans un nouvel onglet" aria-label={`Nouvel onglet : ${name}`}><ArrowUpRight size={18}/></a>}
          {manage&&<button type="button" className={archived ? 'button secondary' : 'icon-button project-archive'} aria-label={archived ? `Restaurer : ${name}` : `Archiver ${name}`} onClick={manage}>{archived ? 'Restaurer' : <Archive size={17}/>}</button>}
        </div>
      </div>
    </li>;
  }
  const status = statusOf(project);
  const name = summary?.name ?? 'Projet indisponible';
  const editor = `/editor/${id}`;
  const build = summary?.build;
  const showPreview = !!summary && !archived && (!build || build.state === 'ready');
  const CoverIcon = build?.state === 'failed' ? TriangleAlert : build && build.state !== 'ready' ? Hammer : PanelTop;
  return <li className="project-card">
    <div className="project-cover">
      <div className="project-frame-bar">
        <span className="project-window" aria-hidden="true"><i/><i/><i/></span>
        <span className="project-preview-label">{showPreview ? 'Brouillon enregistré' : 'Aperçu du site'}</span>
      </div>
      {showPreview ? <Thumbnail key={summary.revision} id={id}/> : <div className="project-placeholder project-thumb">
        <CoverIcon size={26} aria-hidden="true"/>
        <span>{archived ? 'Restaurez le projet pour voir son aperçu' : build?.state === 'failed' ? 'Aucun aperçu généré' : build ? 'Aperçu après la construction' : 'Aperçu indisponible'}</span>
      </div>}
      {showPreview && <a className="project-preview-link" href={`${editor}?mode=preview`} target="_blank" rel="noopener noreferrer" aria-label={`Aperçu privé : ${name}`}><Eye size={15}/> Aperçu</a>}
    </div>
    <div className="project-card-main">
      <div className="project-card-title"><h3>{name}</h3><span className="status-chip" data-tone={status.tone}><i/>{status.label}</span></div>
      <div className="project-card-meta">
        {summary ? <p>Modifié le <time dateTime={summary.updatedAt}>{date.format(new Date(summary.updatedAt))}</time></p> : <p>Actualisez la liste pour réessayer.</p>}
        {summary?.published && <a className="project-live" href={summary.sitePath} target="_blank" rel="noopener noreferrer" aria-label={`Voir le site en ligne : ${name}`}><span>Voir en ligne</span><ArrowUpRight size={15}/></a>}
        {project.agentSite&&<a className="project-live" target="_blank" rel="noopener noreferrer" href={project.agentSite}>Version AI Builder <ArrowUpRight size={15}/></a>}
      </div>
      <div className="project-card-actions">
        {!archived && summary && <a className="button project-edit" href={editor} aria-label={`Modifier le site : ${name}`}><Pencil size={16}/> Modifier le site <ArrowRight size={15}/></a>}
        {!archived&&summary&&<a className="icon-button" href={editor} target="_blank" rel="noopener noreferrer" title="Ouvrir dans un nouvel onglet" aria-label={`Nouvel onglet : ${name}`}><ArrowUpRight size={18}/></a>}
        {manage&&(archived ? <button type="button" className="button secondary" aria-label={`Restaurer : ${name}`} onClick={manage}>Restaurer</button>
          : <button type="button" className="icon-button project-archive" title="Archiver" aria-label={`Archiver ${name}`} onClick={manage}><Archive size={17}/></button>)}
      </div>
    </div>
  </li>;
}
