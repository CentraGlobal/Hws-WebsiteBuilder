import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { StudioSelect } from './studio-controls';

const key = 'hws-studio-appearance';
type Appearance = 'system' | 'light' | 'dark';
const choices = [{ value: 'system', label: 'Système' }, { value: 'light', label: 'Clair' }, { value: 'dark', label: 'Sombre' }];

function appearance(value?: string | null): Appearance {
  return value === 'light' || value === 'dark' ? value : 'system';
}

function apply(value: Appearance) {
  if (value === 'system') delete document.documentElement.dataset.appearance;
  else document.documentElement.dataset.appearance = value;
}

export function AppearanceControl() {
  const [value, setValue] = useState(() => appearance(document.documentElement.dataset.appearance));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== key && event.key !== null) return;
      const next = appearance(event.newValue);
      apply(next); setValue(next);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const Icon = value === 'light' ? Sun : value === 'dark' ? Moon : Monitor;
  const label = value === 'light' ? 'Clair' : value === 'dark' ? 'Sombre' : 'Système';
  return <StudioSelect label="Apparence du Studio" title={`Apparence : ${label}`} className="appearance-control" iconOnly icon={<Icon aria-hidden="true" size={18}/>} value={value} choices={choices}
    onChange={choice => {
      const next = appearance(choice);
      apply(next); setValue(next);
      try { if (next === 'system') localStorage.removeItem(key); else localStorage.setItem(key, next); } catch { /* Page-local preference. */ }
    }}/>;
}
