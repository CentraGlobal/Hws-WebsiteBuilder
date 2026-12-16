import { useEffect, useState, type FormEvent } from 'react';
import { FileCode2, Plus } from 'lucide-react';
import { filePath, type FileEntry } from '../site/files';
import type { projectApi } from './api';
import { Dialog } from './components';

export function AgentScope({ api, paths, createOnly, allowCreate, close, apply }: {
  api: ReturnType<typeof projectApi>; paths: string[]; createOnly: boolean; allowCreate: boolean;
  close: () => void; apply: (paths: string[], createOnly: boolean) => void;
}) {
  const [entries, setEntries] = useState<FileEntry[]>();
  const [readError, setReadError] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(paths);
  const [path, setPath] = useState('');
  const [only, setOnly] = useState(createOnly);
  useEffect(() => {
    const controller = new AbortController();
    void api.files(controller.signal).then(data => { if (!controller.signal.aborted) setEntries(data.entries); }, cause => {
      if (!controller.signal.aborted) setReadError(cause instanceof Error ? cause.message : 'Impossible de charger les fichiers.');
    });
    return () => controller.abort();
  }, [api]);
  const add = (value: string) => {
    const next = filePath.safeParse(value.trim());
    if (!next.success) { setError('Indiquez un chemin relatif de projet, par exemple notes/contenu.md.'); return; }
    if (selected.some(item => item.toLowerCase() === next.data.toLowerCase())) { setError('Ce fichier est déjà dans le périmètre.'); return; }
    if (selected.length >= 6) { setError('Ciblez au plus six fichiers.'); return; }
    setSelected([...selected, next.data]); setPath(''); setError('');
  };
  function save(event: FormEvent) {
    event.preventDefault();
    if (only && (!selected.length || selected.some(value => entries?.some(entry => entry.path.toLowerCase() === value.toLowerCase())))) { setError('En création seule, ciblez au moins un nouveau chemin et aucun fichier existant.'); return; }
    apply(selected, allowCreate && only);
  }
  return <Dialog title="Périmètre de l’agent" close={close}>
    <form className="dialog-form" onSubmit={save}>
      <p className="small muted">Par défaut, Plan et Build travaillent sur tout le projet. Cochez des fichiers pour limiter la demande.</p>
      {readError ? <p className="inline-error" role="alert">{readError}</p> : !entries ? <p className="small" role="status">Chargement des fichiers…</p> : <fieldset className="agent-scope-list">
        <legend>Fichiers du projet</legend>
        {[...entries, ...selected.filter(value => !entries.some(item => item.path === value)).map(value => ({ path: value, label: value, managed: false, size: 0 }))].map(file => <label key={file.path} title={file.path}>
          <input type="checkbox" checked={selected.includes(file.path)} onChange={event => {
            if (event.target.checked) add(file.path); else { setError(''); setSelected(selected.filter(value => value !== file.path)); }
          }}/><FileCode2 size={16}/><span>{file.label}</span>
        </label>)}
      </fieldset>}
      {allowCreate && <><label className="form-label">Nouveau chemin<input type="text" value={path} maxLength={160} placeholder="notes/contenu.md" onChange={event => setPath(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(path); } }}/></label>
        <button type="button" className="button secondary" disabled={!path.trim()} onClick={() => add(path)}><Plus size={16}/> Ajouter au périmètre</button>
        <label className="file-check"><input type="checkbox" checked={only} onChange={event => setOnly(event.target.checked)}/> Créer uniquement, ne rien remplacer</label></>}
      {error && <p role="alert" className="inline-error">{error}</p>}
      <button className="button primary" type="submit">Valider le périmètre</button>
    </form>
  </Dialog>;
}
