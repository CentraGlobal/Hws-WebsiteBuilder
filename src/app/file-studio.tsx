import { useEffect, useRef, useState } from 'react';
import { Braces, ChevronDown, CircleAlert, Download, FileCode2, FilePlus2, Files, Folder, History, Layers3, RotateCcw, Sparkles, Trash2, Upload } from 'lucide-react';
import type { Draft, Locale, Site } from '../site/document';
import { SiteView } from '../site/view';
import { filePath, maxSource, rootSource, type FileEdit, type FileEntry, type FileProposal } from '../site/files';
import type { projectApi } from './api';
import { Dialog } from './components';
import './file-studio.css';

type Api = ReturnType<typeof projectApi>;
type Entry = FileEntry & { text: string; revision: number };
type Summary = Omit<FileProposal, 'changes'> & { count: number };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'L’opération a échoué.';

export function FileStudio({ api, revision, dirty, pending, clearPending, onSaved, onMention, preview, history, lang, pageId }: {
  api: Api; revision: number; dirty: boolean; pending?: FileProposal; clearPending: () => void; lang: Locale; pageId: string;
  onSaved: (saved: Draft) => void; onMention?: (path: string) => void; preview: () => void; history: () => void;
}) {
  const [index, setIndex] = useState<FileEntry[]>();
  const [proposals, setProposals] = useState<Summary[]>([]);
  const [selected, setSelected] = useState(rootSource);
  const [drafts, setDrafts] = useState<Record<string, { text: string; revision: number }>>({});
  const [file, setFile] = useState<Entry>();
  const [review, setReview] = useState<FileProposal>();
  const [candidate, setCandidate] = useState<{ id: string; document: Site }>();
  const [candidatePage, setCandidatePage] = useState(pageId);
  const candidateDoc = candidate?.id === review?.id ? candidate?.document : undefined;
  const [showLog, setShowLog] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [newPath, setNewPath] = useState('');
  const [newText, setNewText] = useState('');
  const [makeFile, setMakeFile] = useState(false);
  const [removeFile, setRemoveFile] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const current = file?.path === selected ? file : undefined;
  const value = drafts[selected]?.text ?? current?.text ?? '';
  const changed = !!current && value !== current.text;
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([api.files(controller.signal), api.proposals(controller.signal)]).then(([files, log]) => {
      if (controller.signal.aborted) return;
      setIndex(files.entries); setProposals(log.proposals);
      setSelected(path => files.entries.some(item => item.path === path) ? path : rootSource);
    }, error => { if (!controller.signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [api, revision, reload]);
  useEffect(() => {
    const controller = new AbortController();
    void api.file(selected, controller.signal).then(result => { if (!controller.signal.aborted) setFile(result); }, error => { if (!controller.signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [api, selected, revision, reload]);
  useEffect(() => {
    if (pending) { setReview(pending); setReload(value => value + 1); clearPending(); }
  }, [pending, clearPending]);

  async function action(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try { await work(); } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  const stage = (edits: FileEdit[], from = revision) => action(async () => {
    if (dirty) throw new Error('Enregistrez d’abord vos modifications visuelles.');
    setReview(await api.planFiles(from, edits)); setMakeFile(false); setRemoveFile(false); setReload(value => value + 1);
  });
  function edit(text: string) { if (current) setDrafts(previous => ({ ...previous, [selected]: { text, revision: previous[selected]?.revision ?? current.revision } })); }
  function importFile(value?: File) {
    if (!value) return;
    if (value.size > maxSource) { setError('Fichier texte trop volumineux.'); return; }
    void value.text().then(text => { setNewPath(value.name); setNewText(text); setMakeFile(true); });
  }
  const entries = index?.filter(item => `${item.path} ${item.label}`.toLowerCase().includes(query.toLowerCase())) ?? [];

  return <section className="file-studio" aria-label="Atelier de fichiers">
    <header className="file-studio-head"><div><span className="workbench-kicker">ESPACE DE TRAVAIL · R{revision}</span><h1>Fichiers du projet</h1></div><div className="file-actions"><button type="button" className="button secondary" onClick={history}><History size={16}/> Versions</button><button className="button secondary" type="button" onClick={() => void action(async () => {
      const { downloadProject } = await import('./project-export'); await downloadProject(api);
    })} disabled={busy}><Download size={16}/> Télécharger le projet</button></div></header>
    {error && <p className="inline-error" role="alert">{error}</p>}{message && <p role="status" className="small muted">{message}</p>}
    {dirty && <p className="file-note"><CircleAlert size={16}/> Enregistrez les modifications visuelles avant de préparer ou d’appliquer un lot de fichiers.</p>}
    <div className="file-grid">
      <aside className="file-tree" aria-label="Explorateur de fichiers">
        <div className="file-actions"><button className="icon-button" type="button" aria-label="Nouveau fichier" disabled={dirty} onClick={() => { setNewPath(''); setNewText(''); setMakeFile(true); }}><FilePlus2 size={18}/></button><button className="icon-button" type="button" aria-label="Importer un fichier texte" disabled={dirty} onClick={() => input.current?.click()}><Upload size={18}/></button><input ref={input} hidden type="file" onChange={event => { importFile(event.target.files?.[0]); event.target.value = ''; }}/></div>
        <label className="form-label">Rechercher un fichier<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Nom ou chemin"/></label>
        {!index && <p role="status">Chargement…</p>}
        <SourceTree entries={entries} selected={selected} choose={path => { setSelected(path); setError(''); }} drafts={drafts}/>
        {!!query && !entries.length && <p className="small muted">Aucun résultat</p>}
        <button className="button secondary file-log-toggle" type="button" aria-expanded={showLog} onClick={() => setShowLog(value => !value)}><Layers3 size={16}/> Changements <ChevronDown size={14}/></button>
        {showLog && <ul className="file-log">{!proposals.length && <li className="small muted">Aucun lot enregistré.</li>}{proposals.map(item => <li key={item.id}><button type="button" className="button quiet" onClick={() => void action(async () => setReview(await api.proposal(item.id)))}>{item.status === 'applied' ? 'Appliqué' : item.status === 'discarded' ? 'Écarté' : 'À examiner'} · {item.count} fichier(s) · R{item.revision}</button></li>)}</ul>}
      </aside>
      <div className="file-editor">
        {current ? <>
          <div className="file-editor-meta"><div><strong>{current.label}</strong><code>{current.path}</code></div><span className="file-badge">{current.managed ? 'Rendu du site' : 'Source auxiliaire'}</span></div>
          <textarea ref={editor} aria-label="Contenu du fichier" spellCheck={false} value={value} onChange={event => edit(event.target.value)} maxLength={maxSource} rows={16}/>
          <p className="small muted">{current.managed ? 'Ce fichier alimente l’aperçu après validation du lot.' : 'Fichier versionné. Son code n’est pas exécuté dans le Studio.'}</p>
          <div className="file-actions"><button type="button" className="button primary" disabled={!changed || dirty || busy} onClick={() => void stage([{ kind: 'write', path: current.path, text: value }], drafts[selected]?.revision)}><Files size={16}/> Vérifier les changements</button>
            {onMention && <button className="button secondary" type="button" onClick={() => onMention(current.path)}><Sparkles size={16}/> Mentionner dans le chat</button>}
            {changed && <button className="icon-button" type="button" aria-label="Annuler la saisie" onClick={() => setDrafts(items => { const next = { ...items }; delete next[selected]; return next; })}><RotateCcw size={16}/></button>}
            {!current.managed && <button className="icon-button" aria-label="Supprimer le fichier" type="button" disabled={dirty || busy} onClick={() => setRemoveFile(true)}><Trash2 size={17}/></button>}
          </div>
        </> : <p role="status" className="muted">Chargement du fichier…</p>}
      </div>
    </div>
    {makeFile && <Dialog title="Nouveau fichier" close={() => setMakeFile(false)}><form className="dialog-form" onSubmit={event => { event.preventDefault(); const parsed = filePath.safeParse(newPath.trim()); if (!parsed.success || index?.some(item => item.path.toLowerCase() === newPath.trim().toLowerCase())) { setError('Chemin invalide ou fichier déjà présent.'); return; } void stage([{ kind: 'write', path: parsed.data, text: newText }]); }}>
      <label className="form-label">Chemin du fichier<input required value={newPath} onChange={event => setNewPath(event.target.value)} placeholder="src/pages/Blog.jsx" autoFocus maxLength={160}/></label>
      <label className="form-label">Contenu initial<textarea rows={5} value={newText} onChange={event => setNewText(event.target.value)} maxLength={maxSource}/></label>
      {error && <p className="inline-error" role="alert">{error}</p>}<button className="button primary" type="submit" disabled={busy || dirty}>Préparer la création</button></form></Dialog>}
    {removeFile && current && <Dialog title="Supprimer le fichier ?" close={() => setRemoveFile(false)}><p className="muted">Préparer la suppression de {current.path}. Elle ne sera appliquée qu’après revue.</p><button className="button danger" type="button" onClick={() => void stage([{ kind: 'delete', path: current.path }])}>Préparer la suppression</button></Dialog>}
    {review && <Dialog title="Revue des changements" close={() => setReview(undefined)}>
      <p className="muted">{review.title} · {review.changes.length} fichier(s) · base R{review.revision}</p>
      <div className="file-diff" aria-label="Comparaison avant et après">{review.changes.map(change => <details key={change.path} open={review.changes.length === 1}><summary><code>{change.path}</code><span>{change.before === null ? 'Création' : change.after === null ? 'Suppression' : 'Modification'}</span></summary><Diff before={change.before} after={change.after}/></details>)}</div>
      {review.status === 'review' && review.changes.some(change => change.affectsSite) && <button type="button" className="button secondary" disabled={busy || revision !== review.revision} onClick={() => {
        if (candidateDoc) { setCandidate(undefined); return; }
        void action(async () => { setCandidatePage(pageId); setCandidate({ id: review.id, ...(await api.previewFiles(review.id)) }); });
      }}>{candidateDoc ? 'Masquer l’aperçu de la proposition' : 'Voir l’aperçu avant application'}</button>}
      {candidateDoc && <div className="file-candidate"><SiteView site={candidateDoc} page={candidateDoc.pages.find(page => page.id === candidatePage) ?? candidateDoc.pages[0]} lang={lang} base="" imageUrl={api.imageUrl} onPage={setCandidatePage}/></div>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {review.status === 'review' ? <div className="file-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={() => void action(async () => { await api.discardFiles(review.id); setReview(undefined); setReload(value => value + 1); })}>Écarter le lot</button>
        <button type="button" className="button primary" disabled={busy || dirty || review.revision !== revision} onClick={() => void action(async () => {
          const saved = await api.applyFiles(review.id); onSaved(saved);
          const paths = new Set(review.changes.map(change => change.path));
          setDrafts(items => Object.fromEntries(Object.entries(items).filter(([path]) => !paths.has(path))));
          setReview(undefined); setMessage(`Révision ${saved.revision} enregistrée. Le site public est inchangé.`);
        })}>Appliquer au brouillon</button>
        {review.revision !== revision && <p role="status" className="small muted">La base a changé. Préparez un nouveau lot.</p>}
      </div> : <div className="file-actions">{review.status === 'applied' && <button type="button" className="button secondary" onClick={() => { setReview(undefined); history(); }}>Restaurer via les versions</button>}</div>}
    </Dialog>}
    {message && <button className="button secondary" type="button" onClick={preview}>Vérifier dans l’aperçu</button>}
  </section>;
}

function Diff({ before, after }: { before: string | null; after: string | null }) {
  const a = before?.split('\n') ?? []; const b = after?.split('\n') ?? [];
  let head = 0; let tail = 0;
  while (head < Math.min(a.length, b.length) && a[head] === b[head]) head++;
  while (tail < Math.min(a.length, b.length) - head && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++;
  const lines = (items: string[], side: 'remove' | 'add') => <pre>{items.slice(Math.max(0, head - 3), items.length - Math.max(0, tail - 3)).map((line, index) => {
    const at = Math.max(0, head - 3) + index;
    return <span key={at} className={at >= head && at < items.length - tail ? `diff-${side}` : ''}>{line}{'\n'}</span>;
  })}{!items.length && '—'}</pre>;
  return <div className="file-diff-grid"><div><b>Avant</b>{lines(a, 'remove')}</div><div><b>Après</b>{lines(b, 'add')}</div></div>;
}

function SourceTree({ entries, selected, choose, drafts }: { entries: FileEntry[]; selected: string; choose: (path: string) => void; drafts: Record<string, unknown> }) {
  type FolderNode = { folders: Map<string, FolderNode>; files: FileEntry[] };
  const empty = (): FolderNode => ({ folders: new Map(), files: [] });
  const root = empty();
  for (const item of entries) {
    let node = root;
    for (const folder of item.path.split('/').slice(0, -1)) {
      if (!node.folders.has(folder)) node.folders.set(folder, empty());
      node = node.folders.get(folder)!;
    }
    node.files.push(item);
  }
  const button = (item: FileEntry) => <button type="button" key={item.path} className="file-node" aria-pressed={item.path === selected} title={item.path} onClick={() => choose(item.path)}>{item.managed ? <Braces size={15}/> : <FileCode2 size={15}/>}<span>{item.label}</span>{drafts[item.path] !== undefined && <i title="Saisie non appliquée"/>}</button>;
  const nodes = (node: FolderNode): React.ReactNode => <>{node.files.map(button)}{[...node.folders.entries()].map(([folder, nested]) => <details key={folder} open><summary><Folder size={15}/>{folder}</summary><div className="file-branch">{nodes(nested)}</div></details>)}</>;
  return <div className="file-nodes">{nodes(root)}</div>;
}
