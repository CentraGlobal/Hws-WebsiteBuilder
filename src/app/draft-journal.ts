import { useCallback, useState } from 'react';
import type { Site } from '../site/document';

type Edit = Site | ((previous: Site | undefined) => Site | undefined);
type Journal = { current?: Site; past: Site[]; future: Site[]; group?: string; at?: number };
const limit = 32;

// Local editing journal. The server revision and restoration history are separate.
export function useDraftJournal() {
  const [journal, setJournal] = useState<Journal>({ past: [], future: [] });
  const edit = useCallback((update: Edit, group?: string) => {
    const at = Date.now();
    setJournal(state => {
      const next = typeof update === 'function' ? update(state.current) : update;
      if (!next || next === state.current) return state;
      const grouped = !!group && state.group === group && at - (state.at ?? 0) < 650;
      return { current: next, past: state.current && !grouped ? [...state.past.slice(-(limit - 1)), state.current] : state.past, future: [], group, at };
    });
  }, []);
  const replace = useCallback((current: Site) => setJournal({ current, past: [], future: [] }), []);
  const acknowledge = useCallback((local: Site, saved: Site) => setJournal(state => ({
    ...state, current: state.current === local ? saved : state.current, past: state.past.map(item => item === local ? saved : item),
    future: state.future.map(item => item === local ? saved : item), group: undefined, at: undefined,
  })), []);
  const undo = useCallback(() => setJournal(state => {
    if (!state.current || !state.past.length) return state;
    return { current: state.past.at(-1), past: state.past.slice(0, -1), future: [state.current, ...state.future].slice(0, limit) };
  }), []);
  const redo = useCallback(() => setJournal(state => {
    if (!state.current || !state.future.length) return state;
    return { current: state.future[0], past: [...state.past.slice(-(limit - 1)), state.current], future: state.future.slice(1) };
  }), []);
  return { site: journal.current, edit, replace, acknowledge, undo, redo, canUndo: !!journal.past.length, canRedo: !!journal.future.length };
}
