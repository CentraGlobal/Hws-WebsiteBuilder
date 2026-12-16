import { useEffect, useState } from 'react';
import { ArrowUpRight, CheckCircle2, CircleAlert, Globe2 } from 'lucide-react';
import type { ReleaseReview, ReviewIssue } from '../site/review';
import type { projectApi } from './api';
import './release-review.css';

export function ReleaseCheck({ api, revision, address, published, busy, error, publish, jump }: {
  api: ReturnType<typeof projectApi>; revision: number; address: string; published: boolean; busy: boolean; error: string;
  publish: () => void; jump: (item: ReviewIssue) => void;
}) {
  const [audit, setAudit] = useState<ReleaseReview>();
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setAudit(undefined); setLoadError('');
    void api.review(controller.signal).then(result => {
      if (!controller.signal.aborted) setAudit(result);
    }, cause => { if (!controller.signal.aborted) setLoadError(cause instanceof Error ? cause.message : 'Les vérifications ne sont pas disponibles.'); });
    return () => controller.abort();
  }, [api, revision, attempt]);
  const stale = !!audit && audit.revision !== revision;
  const blockers = audit?.issues.filter(item => item.severity === 'blocker') ?? [];
  const notes = audit?.issues.filter(item => item.severity === 'note') ?? [];
  const ready = !!audit && !stale && !blockers.length;
  return <div className="release-check">
    <div className="release-destination"><Globe2 size={18}/><div><strong>Destination · brouillon R{revision}</strong><code>{address}</code></div></div>
    {!audit && !loadError && <p role="status" className="small muted">Vérification des pages et des ressources…</p>}
    {loadError && <div><p role="alert" className="inline-error">{loadError}</p><button type="button" className="button secondary" onClick={() => setAttempt(value => value + 1)}>Vérifier à nouveau</button></div>}
    {stale && <p role="alert" className="inline-error">Une autre révision a été enregistrée. Rouvrez le projet avant de publier.</p>}
    {audit && !stale && <>
      <p className={`release-summary ${blockers.length ? 'release-blocked' : ''}`} role="status">{blockers.length ? <CircleAlert size={17}/> : <CheckCircle2 size={17}/>}<span>{blockers.length ? `${blockers.length} point(s) à corriger avant la mise en ligne` : 'Contrôles de structure et de médias réussis'}<small>{audit.pageCount} pages · {audit.localeCount} langues · {audit.imageCount} images</small></span></p>
      {blockers.length > 0 && <ul className="release-list">{blockers.map(item => <li key={item.id}><span>{item.text}</span>{item.page && <button type="button" className="button quiet" onClick={() => jump(item)}>Ouvrir la section <ArrowUpRight size={13}/></button>}</li>)}</ul>}
      {notes.length > 0 && <details className="release-notes"><summary>{notes.length} conseil(s) éditoriaux, non bloquants</summary><ul className="release-list">{notes.map(item => <li key={item.id}><span>{item.text}</span><button type="button" className="button quiet" onClick={() => jump(item)}>Ouvrir la section <ArrowUpRight size={13}/></button></li>)}</ul></details>}
    </>}
    {error && <p role="alert" className="inline-error">{error}</p>}
    <p className="small muted">Seule la révision enregistrée sera mise en ligne. Les modifications suivantes resteront en brouillon.</p>
    <button type="button" className="button primary" disabled={!ready || busy} onClick={publish}>{busy ? 'Mise en file…' : published ? 'Publier cette mise à jour' : 'Confirmer la publication'}</button>
  </div>;
}
