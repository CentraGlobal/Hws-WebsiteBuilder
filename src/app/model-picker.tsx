import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Search, Sparkles } from 'lucide-react';
import type { Catalog } from '../site/assistant';
import type { RuntimeCapabilities } from '../site/automation';
import { Dialog } from './components';
import { modelChoices, StudioSelect } from './studio-controls';
import './model-picker.css';

const pageSize = 24;
export function agentCatalog(runtime:RuntimeCapabilities|null,enabled:boolean):Catalog {
  const models=runtime?.models.map(item=>({...item,modelRef:item.id,description:runtime.runtime,
    available:enabled&&!item.unavailableReason}))??[];
  return {state:models.some(m=>m.available)?'ready':'inactive',models,catalogOnly:runtime?.catalogOnly,catalogStatus:runtime?.catalogStatus};
}
const text = (value: string) => value.normalize('NFD').replace(/\p{Mark}/gu, '').toLocaleLowerCase('fr');
type Option = Catalog['models'][number];
type Props = { catalog?: Catalog; value: string; disabled?: boolean; caption?: string; className?: string; placeholder?: string; build?: boolean; onChange: (id: string) => void };
const usable = (model: Option, build: boolean) => model.available && (!build || model.build !== false);
const reason = (model: Option, build: boolean) => build && model.available && model.build === false ? 'Non compatible avec Build.' : model.unavailableReason ?? 'Indisponible.';

export function ModelPicker({ catalog, value, disabled, caption, className, placeholder = 'Choisir un modèle IA', build = false, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const models = catalog?.models ?? [];
  if (!catalog?.catalogStatus && !catalog?.discovery && models.length <= pageSize) return <StudioSelect caption={caption} label="Modèle IA" className={className} icon={<Sparkles size={15}/>} value={value} onChange={onChange}
    placeholder={placeholder} disabled={disabled || !models.some(model => usable(model, build))} choices={modelChoices(models.map(model => ({ ...model, available: usable(model, build) })))}/>;
  const selected = models.find(model => model.id === value);
  return <>
    <button type="button" className={`studio-select model-picker-trigger${className ? ` ${className}` : ''}`} aria-haspopup="dialog" aria-label="Modèle IA" aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}>
      <Sparkles size={15}/><span className="studio-select-value">{selected?.label ?? placeholder}</span><ChevronDown size={14} aria-hidden="true"/>
    </button>
    {open && catalog && <CatalogDialog catalog={catalog} selected={value} build={build} close={() => setOpen(false)} choose={id => { onChange(id); setOpen(false); }}/>}
  </>;
}

function CatalogDialog({ catalog, selected, build, close, choose }: { catalog:Catalog; selected: string; build: boolean; close: () => void; choose: (id: string) => void }) {
  const {models,discovery,catalogStatus,catalogOnly}=catalog;
  const [selectable,setSelectable]=useState(false);
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState('all');
  const [page, setPage] = useState(1);
  const providers = useMemo(() => [...new Set(models.flatMap(model => model.provider ? [model.provider] : []))].sort((a, b) => a.localeCompare(b)), [models]);
  const term = text(query.trim());
  const allUsable = models.filter(model => usable(model, build)).length;
  const results = useMemo(() => models.filter(model => (!selectable||usable(model,build)) && (provider === 'all' || model.provider === provider)
    && (!term || text([model.label, model.modelRef, model.provider, model.task].join(' ')).includes(term)))
    .sort((a, b) => Number(usable(b, build)) - Number(usable(a, build)) || a.label.localeCompare(b.label, 'fr')), [models, provider, term, build,selectable]);
  const pages = Math.max(1, Math.ceil(results.length / pageSize));
  const current = Math.min(page, pages);
  const start = (current - 1) * pageSize;
  function clear() { setQuery(''); setProvider('all'); setSelectable(false); setPage(1); }
  return <Dialog title="Catalogue des modèles IA" variant="model-catalog-dialog" close={close}>
    <div className="model-catalog-panel">
      <p className="small muted">{catalogStatus ? `${models.length} modèles · ${providers.length} fournisseurs · ${allUsable} sélectionnables. ${catalogOnly?'Consultation uniquement : génération désactivée.':''}` : discovery ? `${models.length} modèles · ${allUsable} compatibles avec ${build ? 'Build' : 'le chat'}. Le catalogue est lu depuis votre compte Cloudflare.` : `${models.length} modèles · ${providers.length} fournisseurs. La prise en charge des outils dépend du modèle.`}</p>
      {catalogStatus&&catalogStatus!=='complete'&&<p className="model-catalog-note" role="status">Catalogue partiel : {catalogStatus==='hosted-only'?'AI Gateway':'Workers AI'} ne répond pas.</p>}
      {discovery && discovery.status !== 'fresh' && <p className="model-catalog-note" role="status">{discovery.status === 'stale' ? 'Cloudflare n’a pas répondu : dernière liste connue.' : 'Catalogue Cloudflare indisponible. Seuls les modèles configurés localement sont affichés.'}</p>}
      <div className="model-catalog-tools">
        <div className="search-field model-catalog-search"><Search size={16}/><input data-dialog-focus aria-label="Rechercher un modèle" type="search" placeholder="Nom, fournisseur ou identifiant…" value={query}
          onChange={event => { setQuery(event.target.value); setPage(1); }} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}/></div>
        <StudioSelect label="Fournisseur" value={provider} choices={[{ value: 'all', label: 'Tous les fournisseurs' }, ...providers.map(value => ({ value, label: value }))]} onChange={value => { setProvider(value); setPage(1); }}/>
      </div>
      {catalogStatus&&<label className="small"><input type="checkbox" checked={selectable} onChange={e=>{setSelectable(e.target.checked);setPage(1);}}/> Sélectionnables uniquement</label>}
      <p className="small muted" aria-live="polite">{results.length === 0 ? 'Aucun modèle trouvé.' : `${start + 1}–${Math.min(start + pageSize, results.length)} sur ${results.length}`}</p>
      {results.length ? <ul className="model-catalog-list" key={`${current}:${term}:${provider}:${selectable}`} aria-label="Modèles du catalogue">{results.slice(start, start + pageSize).map(model => {
        const enabled = usable(model, build);
        const caps = [model.toolSupport==='declared'?'Outils déclarés':model.toolSupport==='unverified'?'Outils à vérifier':'',
          model.vision ? 'Images en entrée' : '', model.pdf ? 'PDF en entrée' : '', model.reasoningEfforts?.length ? 'Variantes' : '',
          model.contextTokens?`Contexte : ${model.contextTokens.toLocaleString('fr-FR')} tokens`:''].filter(Boolean);
        return <li key={model.id} className="model-catalog-row" data-selected={selected === model.id}>
          <button type="button" aria-label={model.label} aria-pressed={selected === model.id} disabled={!enabled} onClick={() => choose(model.id)}>
            <span className="model-catalog-copy"><strong>{model.label}</strong><code>{model.modelRef ?? model.id}</code>
              <small>{[catalogStatus?(model.id.startsWith('@cf/')?'Workers AI':'AI Gateway'):'',model.task, ...(enabled ? caps : [reason(model, build)])].filter(Boolean).join(' · ')}</small></span>
            {selected === model.id ? <Check size={17} aria-hidden="true"/> : <span className="model-catalog-status" data-usable={enabled}>{enabled ? discovery ? 'Compatible' : 'Choisir' : 'Indisponible'}</span>}
          </button>
        </li>;
      })}</ul> : <div className="model-catalog-empty"><p>Ajustez votre recherche ou affichez à nouveau tous les modèles.</p><button type="button" className="button secondary" onClick={clear}>Effacer les filtres</button></div>}
      {pages > 1 && <nav className="model-catalog-pages" aria-label="Pages des modèles">
        <button type="button" className="button secondary" disabled={current === 1} onClick={() => setPage(current - 1)}><ChevronLeft size={16}/> Précédent</button>
        <span className="small muted">Page {current}/{pages}</span>
        <button type="button" className="button secondary" disabled={current === pages} onClick={() => setPage(current + 1)}>Suivant <ChevronRight size={16}/></button>
      </nav>}
      <p className="small muted">{catalogStatus?'Le catalogue public ne garantit pas l’accès du compte. La sélection ne lance aucune génération.':discovery?'Les formats spécialisés restent visibles mais ne peuvent pas être envoyés depuis un chat texte.':'Le modèle choisi sera utilisé pour la prochaine consigne.'}</p>
    </div>
  </Dialog>;
}
