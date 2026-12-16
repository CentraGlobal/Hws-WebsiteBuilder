import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, RotateCw } from 'lucide-react';
import type { Locale } from '../site/document';
import { SiteView } from '../site/view';
import { projectApi, type WorkspaceState } from './api';

export default function StandalonePreview({ projectId }: { projectId: string }) {
  const api = useMemo(() => projectApi(projectId), [projectId]);
  const [view, setView] = useState<WorkspaceState>();
  const [pageId, setPage] = useState(() => new URLSearchParams(location.search).get('page') ?? '');
  const [lang, setLang] = useState<Locale>(() => new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'fr');
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setError('');
    void api.workspace().then(result => { if (live) setView(result); }, cause => { if (live) setError(cause instanceof Error ? cause.message : 'Aperçu indisponible.'); });
    return () => { live = false; };
  }, [api, refresh]);
  const page = view?.document.pages.find(item => item.id === pageId) ?? view?.document.pages[0];
  return <div className="lab private-preview">
    <header><a className="button secondary" href={`/editor/${projectId}`}><ArrowLeft size={16}/> Retour au Studio</a><strong>Aperçu privé {view ? `· R${view.revision}` : ''}</strong><button className="icon-button" type="button" aria-label="Actualiser l’aperçu privé" onClick={() => setRefresh(value => value + 1)}><RotateCw size={17}/></button></header>
    {error ? <p role="alert" className="errorbar">{error}</p> : view?.build && view.build.state !== 'ready' ? <p role="status" className="loading">L’aperçu sera disponible après la génération. Suivez le build dans le Studio.</p> : view && page ? <main><SiteView site={view.document} page={page} lang={lang} base="" imageUrl={api.imageUrl} onPage={(id, locale) => { setPage(id); setLang(locale); window.scrollTo(0, 0); }}/></main> : <p role="status" className="loading">Chargement de l’aperçu…</p>}
  </div>;
}
