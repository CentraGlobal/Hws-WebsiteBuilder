import { useEffect, useState } from 'react';
import type { Thread, ThreadSummary } from '../site/assistant';
import type { projectApi } from './api';
import { Dialog } from './components';
import { StudioSelect } from './studio-controls';

const errorText = (cause: unknown) => cause instanceof Error ? cause.message : 'Historique indisponible.';

export function HistoricalConversations({ api, close }: { api: ReturnType<typeof projectApi>; close: () => void }) {
  const [threads, setThreads] = useState<ThreadSummary[]>();
  const [active, setActive] = useState('');
  const [thread, setThread] = useState<Thread>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void api.threads(controller.signal).then(({ threads }) => {
      if (!controller.signal.aborted) { setThreads(threads); setActive(threads[0]?.id ?? ''); }
    }, cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [api]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setError('');
    void api.thread(active, controller.signal).then(result => {
      if (!controller.signal.aborted) setThread(result);
    }, cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [api, active]);
  const current = thread?.id === active ? thread : undefined;
  return <Dialog title="Anciennes conversations" close={close}>
    <p className="muted small">Historique de l’ancien moteur, en lecture seule. Rien n’est envoyé au nouvel agent.</p>
    {error && <p role="alert" className="inline-error">{error}</p>}
    {threads && active && <StudioSelect caption="Conversation" label="Conversation" value={active} onChange={setActive} choices={threads.map(item => ({ value: item.id, label: item.title }))}/>}
    {!error && (!threads || !!active && !current) && <p role="status">Chargement de l’historique…</p>}
    {!error && (current?.turns.length === 0 || threads?.length === 0) && <p className="muted">Aucun message archivé.</p>}
    {!!current?.turns.length && <ol className="agent-workbench-log agent-historical-log" aria-label="Messages archivés" tabIndex={0}>
      {current.turns.map(turn => <li className="agent-message" key={turn.id}><strong>Vous</strong><p>{turn.prompt}</p><p><strong>{turn.modelLabel ?? turn.model}</strong></p><p>{turn.suggestion}</p></li>)}
    </ol>}
  </Dialog>;
}
