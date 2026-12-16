import { useState } from 'react';
import { Globe2, X } from 'lucide-react';
import { hasPromptUrl, maxWebPages, suggestedPages, webChoice, webChoiceNeeded, type WebChoice, type WebSource } from '../site/web-reference';
import './web-source.css';

export type WebDraft = { mode?: WebChoice['mode']; text: string };
export const emptyWeb: WebDraft = { text: '' };

export function webForSend(prompt: string, draft: WebDraft, available: boolean): { web?: WebChoice; issue?: string } {
  if (!draft.mode) return hasPromptUrl(prompt) ? { issue: webChoiceNeeded } : {};
  if (draft.mode === 'link') return hasPromptUrl(prompt) ? { web: { mode: 'link' } } : {};
  if (!available) return { issue: 'La lecture web n’est pas activée dans cet espace. Joignez une capture dans le Studio ou choisissez « Simple lien » si l’URL ne sert pas de référence.' };
  const urls = draft.text.split('\n').map(line => line.trim()).filter(Boolean);
  if (!urls.length || urls.length > maxWebPages) return { issue: `Ajoutez une à ${maxWebPages} pages publiques, une par ligne.` };
  const parsed = webChoice.safeParse({ mode: 'reference', urls });
  return parsed.success ? { web: parsed.data } : { issue: parsed.error.issues[0]?.message ?? 'Vérifiez les adresses des pages.' };
}

export function WebSourceFields({ prompt, value, available, disabled, change }: {
  prompt: string; value: WebDraft; available: boolean; disabled: boolean; change: (next: WebDraft) => void;
}) {
  const [open, setOpen] = useState(false);
  const required = hasPromptUrl(prompt);
  const view = webForSend(prompt, value, available);
  if (!open && !required && value.mode !== 'reference') return <button type="button" className="button quiet web-source-open" disabled={disabled} onClick={() => setOpen(true)}><Globe2 size={15}/> Ajouter une référence web</button>;
  return <fieldset className="web-source-fields" disabled={disabled}>
    <legend>Références web</legend>
    <div className="web-source-options">
      <button type="button" className="button secondary" aria-pressed={value.mode === 'reference'} onClick={() => change({ mode: 'reference', text: value.text || suggestedPages(prompt).join('\n') })}>Consulter les pages</button>
      {required ? <button type="button" className="button secondary" aria-pressed={value.mode === 'link'} onClick={() => change({ ...value, mode: 'link' })}>Simple lien</button>
        : <button type="button" className="icon-button" aria-label="Retirer les références web" onClick={() => { change(emptyWeb); setOpen(false); }}><X size={16}/></button>}
    </div>
    {value.mode === 'reference' && available && <label className="form-label">Pages HTTPS publiques<textarea rows={Math.min(3, Math.max(1, value.text.split('\n').length))} value={value.text} maxLength={maxWebPages * 401} placeholder="https://exemple.fr/" onChange={event => change({ mode: 'reference', text: event.currentTarget.value })}/></label>}
    <p className="small muted" aria-live="polite">{view.issue ?? (value.mode === 'link' ? 'L’URL reste dans la consigne. Aucune consultation externe.'
      : value.mode === 'reference' ? 'À l’envoi, seules les adresses indiquées partent au lecteur web. Le modèle reçoit des extraits et des indices de design, sans images importées ni exploration automatique du site.'
        : 'Ajoutez jusqu’à trois pages publiques si la demande dépend de leur contenu ou de leur design.')}</p>
  </fieldset>;
}

export function WebSourceList({ sources }: { sources: WebSource[] }) {
  return <details className="web-source-history">
    <summary>{sources.length === 1 ? '1 page consultée' : `${sources.length} pages consultées`}</summary>
    <ul>{sources.map(({ url, title }, index) => <li key={`${url}:${index}`}><a href={url} target="_blank" rel="noopener noreferrer">{title} · {new URL(url).hostname}</a></li>)}</ul>
    <p className="small muted">Extraits et indices disponibles ; la fidélité visuelle n’a pas été vérifiée par ce lecteur.</p>
  </details>;
}
