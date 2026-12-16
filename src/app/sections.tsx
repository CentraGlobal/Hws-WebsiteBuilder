import { FileText, Grid2X2, Image as ImageIcon, ListCollapse, Megaphone, Plus, Trash2 } from 'lucide-react';
import { sectionEntryFor, type Locale, type Section } from '../site/document';
import { IconLabel } from './components';
import './sections.css';

const choices = [
  { kind: 'story', label: 'Ajouter du texte', preview: 'Narration', detail: 'Un titre et un texte pour raconter.', icon: FileText },
  { kind: 'image', label: 'Ajouter une image et du texte', preview: 'Visuel', detail: 'Une composition en deux colonnes.', icon: ImageIcon },
  { kind: 'cards', label: 'Ajouter des cartes', preview: 'Cartes', detail: 'Présenter des points clés ou des services.', icon: Grid2X2 },
  { kind: 'faq', label: 'Ajouter une FAQ', preview: 'Questions', detail: 'Des réponses dépliables, accessibles au clavier.', icon: ListCollapse },
  { kind: 'callout', label: 'Ajouter une bannière', preview: 'Action', detail: 'Un message centré et un bouton configurable.', icon: Megaphone },
] as const;

export function SectionGallery({ add }: { add: (kind: Exclude<Section['kind'], 'hero'>) => void }) {
  return <div className="section-list">
    {choices.map(({ kind, label, detail, icon: Icon, preview }) => <button key={kind} type="button" className="section-choice" aria-label={label} onClick={() => add(kind)}>
      <span className="section-mock" data-kind={kind} aria-hidden="true"><i/><i/><i/></span><span><strong><Icon size={14}/>{preview}</strong><small>{detail}</small></span>
    </button>)}
  </div>;
}

export function SectionEntries({ node, lang, busy, change }: { node: Section; lang: Locale; busy: boolean; change: (node: Section) => void }) {
  if (!node.entries || (node.kind !== 'cards' && node.kind !== 'faq')) return null;
  const entries = node.entries;
  const kind = node.kind;
  const qa = kind === 'faq';
  return <fieldset className="section-entries" disabled={busy}>
    <legend>{qa ? 'Questions / réponses' : 'Contenu des cartes'} · {lang.toUpperCase()}</legend>
    {entries.map((item, index) => <details key={item.id} className="entry-details" open={index === 0}>
      <summary>{item[lang].title || `${qa ? 'Question' : 'Carte'} ${index + 1}`}</summary>
      <label className="form-label">{qa ? `Question ${index + 1}` : `Titre de la carte ${index + 1}`}<input value={item[lang].title} maxLength={80} onChange={event => change({ ...node, entries: entries.map((entry, i) => i === index ? { ...entry, [lang]: { ...item[lang], title: event.target.value } } : entry) })}/></label>
      <label className="form-label">{qa ? `Réponse ${index + 1}` : `Texte de la carte ${index + 1}`}<textarea rows={2} value={item[lang].text} maxLength={550} onChange={event => change({ ...node, entries: entries.map((entry, i) => i === index ? { ...entry, [lang]: { ...item[lang], text: event.target.value } } : entry) })}/></label>
      {entries.length > 1 && <button className="icon-button" type="button" onClick={() => change({ ...node, entries: entries.filter(entry => entry.id !== item.id) })}><Trash2 size={16}/><IconLabel>Retirer l’élément {index + 1}</IconLabel></button>}
    </details>)}
    <button className="button secondary" disabled={entries.length >= 6} type="button" onClick={() => change({ ...node, entries: [...entries, sectionEntryFor(kind, entries.length + 1)] })}><Plus size={16}/>{qa ? 'Ajouter une question' : 'Ajouter une carte'}</button>
  </fieldset>;
}
