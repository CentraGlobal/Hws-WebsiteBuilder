import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, FileText, Image as ImageIcon, Layers, Plus, Settings2, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { targetText, type TextRange } from '../site/assistant';
import { fields, imageTypes, limits, maxImageBytes, siteLimits, type Field, type Locale, type Page, type Section, type Site } from '../site/document';
import { labels } from '../site/view';
import { StudioPopupContainer, StudioSelect } from './studio-controls';

export const fieldLabels: Record<Field, string> = { eyebrow: 'Surtitre', heading: 'Titre', body: 'Texte', alt: 'Texte alternatif' };
export type Panel = 'sections' | 'canvas' | 'tools' | 'chat';
export type Selection = { page: string; node: string; lang: Locale; field: Field; range?: TextRange; full: string };

export function IconLabel({ children }: { children: ReactNode }) { return <span className="sr-only">{children}</span>; }

export function Sidebar({ site, page, lang, selected, busy, onPage, onSelect, onMove, modal }: {
  site: Site; page: Page; lang: Locale; selected: string; busy: boolean;
  onPage: (id: string, locale: Locale) => void; onSelect: (node: Section) => void; onMove: (delta: number, from?: string) => void;
  modal: (kind: 'page' | 'section' | 'page-settings' | 'remove-section') => void;
}) {
  const index = page.sections.findIndex(node => node.id === selected);
  const [dragged, setDragged] = useState<string>();
  const [dropTarget, setDropTarget] = useState<string>();
  return <aside className="sidebar" aria-label="Structure du site">
    <div className="side-heading"><span className="section-kicker">STRUCTURE DU SITE</span><p>Votre espace</p></div>
    <div className="side-group">
      <div className="group-title"><h2>Pages</h2><button className="icon-button" type="button" title="Ajouter une page" onClick={() => modal('page')} disabled={busy || site.pages.length >= 8}><Plus size={16}/><IconLabel>Ajouter une page</IconLabel></button></div>
      <div className="page-select"><StudioSelect label="Page active" value={page.id} icon={<FileText size={16}/>} onChange={id => onPage(id, lang)} choices={site.pages.map(item => ({ value: item.id, label: item[lang].name }))}/><button type="button" className="icon-button" title="Paramètres de la page" disabled={busy} onClick={() => modal('page-settings')}><Settings2 size={17}/><IconLabel>Paramètres de la page</IconLabel></button></div>
    </div>
    <div className="side-group">
      <div className="group-title"><h2>Sections</h2><button className="icon-button" type="button" title="Ajouter une section" onClick={() => modal('section')} disabled={busy || page.sections.length >= siteLimits.sections}><Plus size={16}/><IconLabel>Ajouter une section</IconLabel></button></div>
      <div className="nodes">
        {page.sections.map((node, i) => <button key={node.id} type="button" aria-pressed={node.id === selected} onClick={() => onSelect(node)}
          draggable={!busy && i > 0} data-drop={i > 0 && node.id === dropTarget}
          onDragStart={event => { if (busy || i === 0) return; event.dataTransfer.setData('text/plain', node.id); event.dataTransfer.effectAllowed = 'move'; setDragged(node.id); }}
          onDragEnd={() => { setDragged(undefined); setDropTarget(undefined); }}
          onDragOver={event => { if (i > 0 && dragged && dragged !== node.id) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(node.id); } }}
          onDragLeave={() => setDropTarget(old => old === node.id ? undefined : old)}
          onDrop={event => { if (i === 0 || !dragged) return; event.preventDefault(); const from = page.sections.findIndex(item => item.id === dragged); if (from > 0) onMove(i - from, dragged); setDragged(undefined); setDropTarget(undefined); }}>
          {node.kind === 'image' ? <ImageIcon size={16}/> : node.kind === 'hero' ? <Layers size={16}/> : <FileText size={16}/>}
          <span><strong>{labels[node.kind]}</strong><small>{node[lang].heading}</small></span><span className="node-index">{String(i + 1).padStart(2, '0')}</span>
        </button>)}
      </div>
      {index > 0 && <div className="node-move">
        <button className="button quiet" type="button" onClick={() => onMove(-1)} disabled={busy || index < 2}><ArrowUp size={15}/> Monter</button>
        <button className="button quiet" type="button" onClick={() => onMove(1)} disabled={busy || index === page.sections.length - 1}><ArrowDown size={15}/> Descendre</button>
        <button className="icon-button" type="button" disabled={busy} title="Supprimer la section" onClick={() => modal('remove-section')}><Trash2 size={15}/><IconLabel>Supprimer la section</IconLabel></button>
      </div>}
    </div>
    <div className="side-note"><Layers size={15}/><div><b>Un site, deux langues</b><p>Passez de FR à EN dans l’aperçu pour adapter chaque page.</p></div></div>
  </aside>;
}

export function ContentEditor({ node, lang, busy, onChange, onImage, onSelection, uploadFile, imageUrl, onLibrary }: {
  node: Section; lang: Locale; busy: boolean; onChange: (node: Section) => void;
  onImage: (node: string, image: string) => void;
  uploadFile: (file: File) => Promise<{ image: string }>; imageUrl: (id: string) => string;
  onLibrary: () => void;
  onSelection?: (field: Field, range: TextRange, full: string) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<{ field: Field; range: TextRange; full: string }>();
  const change = (field: Field, value: string) => { setSelection(undefined); onChange({ ...node, [lang]: { ...node[lang], [field]: value } }); };
  const fieldProps = (field: Field) => ({
    value: node[lang][field], maxLength: limits[field],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(field, event.target.value),
    onSelect: (event: React.SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const input = event.currentTarget;
      const range = { start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 };
      setSelection(targetText(input.value, range) === null ? undefined : { field, range, full: input.value });
    },
  });
  const upload = async (file?: File) => {
    if (!file) return;
    setError('');
    if (!imageTypes.some(type => type === file.type) || file.size > maxImageBytes) {
      setError('JPEG, PNG ou WebP uniquement, 5 Mo maximum.');
    } else {
      setUploading(true);
      try { onImage(node.id, (await uploadFile(file)).image); }
      catch (e) { setError(e instanceof Error ? e.message : 'Échec du téléversement.'); }
      finally { setUploading(false); }
    }
    if (input.current) input.current.value = '';
  };
  return <fieldset className="inspector-fields" disabled={busy || uploading}>
    <legend className="sr-only">Champs de contenu</legend>
    {fields.filter(field => field !== 'alt' || node.image).map(field => <label className="form-label" key={field}>
      {fieldLabels[field]}
      {field === 'body' ? <textarea rows={3} {...fieldProps(field)}/> : <input {...fieldProps(field)}/>}
    </label>)}
    {onSelection && selection && selection.full === node[lang][selection.field] && <button type="button" className="button secondary" onClick={() => onSelection(selection.field, selection.range, selection.full)}><Sparkles size={15}/> Réécrire le passage sélectionné</button>}
    <div className="upload-control">
      <span className="form-title">Image du bloc</span>
      {node.image && <div className="uploaded"><img src={imageUrl(node.image)} alt="" width="44" height="44"/><span>Image importée</span><button type="button" className="icon-button" onClick={() => onChange({ ...node, image: null })}><X size={15}/><IconLabel>Retirer l’image</IconLabel></button></div>}
      <label className="upload-label"><Upload size={16}/>{uploading ? 'Téléversement…' : node.image ? 'Remplacer l’image' : 'Importer une image'}<input ref={input} type="file" aria-label="Importer une image" accept={imageTypes.join(',')} onChange={event => void upload(event.target.files?.[0])}/></label>
      <button className="button secondary" type="button" onClick={onLibrary}><ImageIcon size={16}/> Ouvrir la médiathèque</button>
      <p className="muted small">JPEG, PNG ou WebP · 5 Mo maximum.</p>
      {error && <p className="inline-error" role="alert">{error}</p>}
    </div>
  </fieldset>;
}

export function Dialog({ title, children, close, variant }: { title: string; children: ReactNode; close: () => void; variant?: string }) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-dialog-focus]')?.focus();
    return () => dialog.close();
  }, [dialog]);
  return <dialog ref={setDialog} className={`dialog${variant ? ` ${variant}` : ''}`} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close(); }}>
    <div className="dialog-head"><h2 id={titleId}>{title}</h2><button type="button" className="icon-button" onClick={close}><X size={19}/><IconLabel>Fermer</IconLabel></button></div>
    <StudioPopupContainer.Provider value={dialog}>{children}</StudioPopupContainer.Provider>
  </dialog>;
}
