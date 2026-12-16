import { useEffect, useMemo, useState } from 'react';
import { Braces, Clipboard, Clock3, Download, FileCode2, RotateCcw } from 'lucide-react';
import type { Locale, Page, Site } from '../site/document';
import type { Version } from '../site/versions';
import type { projectApi } from './api';
import { Dialog } from './components';

type Api = ReturnType<typeof projectApi>;
const timestamp = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });

function download(source: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([source], { type }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function CodeView({ api, site, page, lang, revision, dirty, files, forceFiles }: { api: Api; site: Site; page: Page; lang: Locale; revision: number; dirty: boolean; files: React.ReactNode; forceFiles: boolean }) {
  const [format, setFormat] = useState<'files' | 'html' | 'json'>('files');
  const [result, setResult] = useState<{ key: string; text: string }>();
  const [error, setError] = useState('');
  const [announce, setAnnounce] = useState('');
  const [refresh, setRefresh] = useState(0);
  const key = `${revision}:${page.id}:${lang}`;
  useEffect(() => { if (forceFiles) setFormat('files'); }, [forceFiles]);
  useEffect(() => {
    if (format !== 'html') return;
    const controller = new AbortController(); setError(''); setAnnounce('');
    void api.source(page.id, lang, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ key, text: data.html });
    }, cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Le code n’est pas disponible.'); });
    return () => controller.abort();
  }, [api, page.id, lang, key, format, refresh]);
  const json = useMemo(() => format === 'json' ? JSON.stringify(site, null, 2) : '', [site, format]);
  const source = format === 'json' ? json : result?.key === key && !error ? result.text : '';
  return <div className="view-content code-view"><div className="view-heading" hidden={format === 'files'}><span className="workbench-kicker">INSPECTER ET EXPORTER</span><h1>Code du projet</h1><p>Consultez le HTML généré ou sauvegardez le document structuré.</p></div>
    <div className="code-toolbar"><div className="lab-segments" role="group" aria-label="Format du code"><button type="button" aria-pressed={format === 'files'} onClick={() => setFormat('files')}>Fichiers</button><button type="button" aria-pressed={format === 'html'} onClick={() => setFormat('html')}><FileCode2 size={16}/> HTML</button><button type="button" aria-pressed={format === 'json'} onClick={() => setFormat('json')}><Braces size={16}/> JSON</button></div>
      {format !== 'files' && <>
      <div className="code-actions"><button className="button secondary" type="button" disabled={!source} onClick={() => void (async () => {
        try { if (!navigator.clipboard) throw new Error(); await navigator.clipboard.writeText(source); setAnnounce('Code copié.'); }
        catch { setAnnounce('La copie est indisponible. Téléchargez le fichier.'); }
      })()}><Clipboard size={16}/> Copier</button>
      <button className="button secondary" type="button" disabled={!source} onClick={() => download(source, format === 'html' ? `${page[lang].slug || 'index'}-${lang}.html` : 'hws-site.json', format === 'html' ? 'text/html;charset=utf-8' : 'application/json')}><Download size={16}/> Télécharger</button></div></>}</div>
    <div hidden={format !== 'files'}>{files}</div>
    {format !== 'files' && <>
    <p className="small muted">{format === 'json' ? 'Document complet du brouillon, y compris les modifications locales.' : `${page[lang].name} · ${lang.toUpperCase()} · Révision ${revision} enregistrée. Les ressources restent séparées de cet extrait HTML.`}</p>
    {format === 'html' && dirty && <p className="code-notice">Enregistrez vos modifications pour les voir dans le HTML.</p>}
    {announce && <p role="status" className="small muted">{announce}</p>}
    {format === 'html' && error && <div className="code-notice"><p role="alert">{error}</p><button type="button" className="button secondary" onClick={() => setRefresh(value => value + 1)}>Réessayer</button></div>}
    {source ? <pre tabIndex={0} aria-label={format === 'html' ? 'Source HTML' : 'Document JSON'}><code>{source}</code></pre> : !error && <p role="status">Génération de l’extrait…</p>}
    </>}
  </div>;
}

export function HistoryView({ api, revision, published, dirty, busy, close, restore }: { api: Api; revision: number; published?: number; dirty: boolean; busy: boolean; close: () => void; restore: (from: number) => Promise<boolean> }) {
  const [versions, setVersions] = useState<Version[]>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [choice, choose] = useState<number>();
  useEffect(() => {
    const controller = new AbortController(); setError('');
    void api.versions(controller.signal).then(data => {
      if (!controller.signal.aborted) setVersions(data.versions);
    }, cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Historique indisponible.'); });
    return () => controller.abort();
  }, [api, reload, revision]);
  return <Dialog title="Historique des versions" close={close}>
    <p className="muted">La restauration crée un nouveau brouillon. Le site publié ne change pas tant que vous ne republiez pas.</p>
    {dirty && <p className="code-notice">Enregistrez vos modifications en cours avant de restaurer.</p>}
    {error && <div><p role="alert" className="inline-error">{error}</p><button className="button secondary" type="button" onClick={() => setReload(value => value + 1)}>Actualiser</button></div>}
    {!versions && !error && <p role="status">Chargement…</p>}
    {versions && <ul className="version-list">{versions.map(version => <li key={version.revision}>
      <Clock3 size={17}/><div><strong>Révision {version.revision}</strong><small>{version.savedAt ? timestamp.format(new Date(version.savedAt)) : 'Date indisponible'}{version.restoredFrom !== undefined ? ` · depuis la révision ${version.restoredFrom}` : ''}</small></div>
      {version.revision === revision && <span className="status-chip" data-tone="info">Brouillon actuel</span>}
      {published === version.revision && <span className="status-chip" data-tone="positive">Publiée</span>}
      {version.revision !== revision && <button type="button" className="button secondary" disabled={dirty || busy} onClick={() => choose(version.revision)}><RotateCcw size={15}/> Restaurer<span className="sr-only"> la révision {version.revision}</span></button>}
    </li>)}</ul>}
    {choice !== undefined && <div className="history-confirm"><p>Restaurer la révision {choice} dans le brouillon ?</p><button type="button" className="button secondary" onClick={() => choose(undefined)} disabled={busy}>Annuler</button><button type="button" className="button primary" disabled={dirty || busy} onClick={() => void restore(choice).then(ok => { if (!ok) setError('Restauration impossible. Vérifiez la dernière révision du projet.'); })}>Confirmer la restauration</button></div>}
  </Dialog>;
}
