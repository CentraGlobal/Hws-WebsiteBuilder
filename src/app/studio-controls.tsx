import { createContext, useContext, useId, useRef, type ReactNode } from 'react';
import * as Select from '@radix-ui/react-select';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown } from 'lucide-react';
import type { Catalog } from '../site/assistant';
import './studio-controls.css';

// A portal on <body> is outside a native modal's top layer and cannot receive focus.
export const StudioPopupContainer = createContext<HTMLElement | null>(null);

type Choice = { value: string; label: string; detail?: string; disabled?: boolean };
export const modelChoices = (models: Catalog['models']): Choice[] => models.map(model => ({
  value: model.id, label: model.label, detail: model.available ? model.description : 'Indisponible', disabled: !model.available,
}));
type SelectProps = {
  label: string; caption?: string; choices: readonly Choice[]; placeholder?: string;
  value?: string; defaultValue?: string; onChange?: (value: string) => void; name?: string;
  disabled?: boolean; icon?: ReactNode; iconOnly?: boolean; className?: string; title?: string;
};

export function StudioSelect({ label, caption, choices, placeholder, value, defaultValue, onChange, name, disabled, icon, iconOnly, className, title }: SelectProps) {
  const container = useContext(StudioPopupContainer);
  const id = useId();
  const control = <Select.Root value={value} defaultValue={defaultValue} onValueChange={onChange} name={name} disabled={disabled}>
    <Select.Trigger id={id} aria-label={label} title={title} className={`studio-select${iconOnly ? ' studio-select-icon' : ''}${className ? ` ${className}` : ''}`}>
      {icon}
      <span className={iconOnly ? 'sr-only' : 'studio-select-value'}><Select.Value placeholder={placeholder}/></span>
      {!iconOnly && <Select.Icon asChild><ChevronDown size={14} className="studio-select-arrow" aria-hidden="true"/></Select.Icon>}
    </Select.Trigger>
    <Select.Portal container={container ?? undefined}>
      <Select.Content className="studio-popup studio-choice-popup" aria-label={label} position="popper" sideOffset={5} collisionPadding={10}>
        <Select.Viewport className="studio-choice-list">
          {choices.map(choice => <Select.Item key={choice.value} value={choice.value} textValue={choice.label} disabled={choice.disabled} className="studio-popup-item">
            <span className="studio-popup-copy"><Select.ItemText>{choice.label}</Select.ItemText>{choice.detail && <small>{choice.detail}</small>}</span>
            <Select.ItemIndicator asChild><Check size={16} className="studio-popup-check" aria-hidden="true"/></Select.ItemIndicator>
          </Select.Item>)}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>;
  return caption ? <div className="form-label"><label htmlFor={id}>{caption}</label>{control}</div> : control;
}

type Action = { label: string; icon: ReactNode; run: () => void; disabled?: boolean; danger?: boolean };

export function StudioMenu({ label, icon, actions, className }: { label: string; icon: ReactNode; actions: readonly Action[]; className?: string }) {
  const container = useContext(StudioPopupContainer);
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = useRef<(() => void) | null>(null);
  return <Menu.Root modal={false}>
    <Menu.Trigger ref={trigger} className={`icon-button${className ? ` ${className}` : ''}`} aria-label={label} title={label}>{icon}</Menu.Trigger>
    <Menu.Portal container={container ?? undefined}>
      <Menu.Content className="studio-popup studio-action-popup" align="end" sideOffset={5} collisionPadding={10} loop
        onCloseAutoFocus={event => {
          const action = selected.current;
          selected.current = null;
          if (!action) return;
          event.preventDefault();
          trigger.current?.focus({ preventScroll: true });
          action();
        }}>
        {actions.map(action => <Menu.Item key={action.label} className="studio-popup-item" disabled={action.disabled} data-danger={action.danger || undefined}
          onSelect={() => { selected.current = action.run; }}>{action.icon}<span>{action.label}</span></Menu.Item>)}
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>;
}
