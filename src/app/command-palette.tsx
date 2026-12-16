import { useEffect, useState } from 'react';
import { ArrowRight, Command, Search } from 'lucide-react';
import { Dialog } from './components';
import './command-palette.css';

export type StudioCommand = { id: string; label: string; detail: string; run: () => void; keywords?: string };
const normalize = (input: string) => input.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();

export function CommandPalette({ actions, suspended = false }: { actions: StudioCommand[]; suspended?: boolean }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  function show() { setSearch(''); setActive(0); setOpen(true); }
  useEffect(() => {
    function toggle(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey)) return;
      if (suspended || (!open && document.querySelector('dialog[open]'))) return;
      event.preventDefault();
      if (open) setOpen(false);
      else show();
    }
    window.addEventListener('keydown', toggle);
    return () => window.removeEventListener('keydown', toggle);
  }, [open, suspended]);
  const words = normalize(search).trim().split(/\s+/);
  const matches = actions.filter(item => words.every(word => normalize(`${item.label} ${item.detail} ${item.keywords ?? ''}`).includes(word)));
  const activeIndex = Math.min(active, matches.length - 1);
  function run(item?: StudioCommand) { if (item) { setOpen(false); item.run(); } }
  return <>
    <button type="button" className="icon-button studio-command" aria-label="Ouvrir les commandes" title="Commandes (Ctrl ou ⌘ + K)" aria-keyshortcuts="Control+K Meta+K" onClick={show}><Command size={18}/></button>
    {open && <Dialog title="Aller droit au but" variant="command-dialog" close={() => setOpen(false)}>
      <form onSubmit={event => { event.preventDefault(); run(matches[activeIndex]); }} className="command-form">
        <label className="command-search"><Search size={18}/><input aria-label="Rechercher une commande" placeholder="Ouvrir, créer, publier…" data-dialog-focus value={search} onChange={event => { setSearch(event.target.value); setActive(0); }} onKeyDown={event => {
          if (!matches.length || !['ArrowDown','ArrowUp'].includes(event.key)) return;
          event.preventDefault(); setActive(index => (index + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
          const next = (activeIndex + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
          document.querySelectorAll('.command-list button')[next]?.scrollIntoView({ block: 'nearest' });
        }}/></label>
        <ul className="command-list" aria-label="Commandes disponibles">
          {matches.map((item, index) => <li key={item.id}><button type="button" data-active={index === activeIndex} onClick={() => run(item)}><span><strong>{item.label}</strong><small>{item.detail}</small></span><ArrowRight size={16}/></button></li>)}
          {!matches.length && <li role="status" className="muted">Aucune commande ne correspond.</li>}
        </ul>
        <span className="sr-only" aria-live="polite">{matches[activeIndex]?.label ?? ''}</span>
        <p className="command-hint"><kbd>↑ ↓</kbd> Choisir <kbd>Entrée</kbd> Ouvrir <kbd>Échap</kbd> Fermer</p>
      </form>
    </Dialog>}
  </>;
}
