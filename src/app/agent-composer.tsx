import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Camera, ChevronRight, Clock3, Crosshair, FileCode2, FileText, Image as ImageIcon, Layers3, Paperclip, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { agentModes, attachmentAccept, isVisual, maxAgentBody, maxAttachments, reasoningEfforts, requestFingerprint, supportsStudioAction, visualLabel, type AgentAttachment, type AgentMode, type ReasoningEffort } from '../site/agent';
import { targetText, tones, type Catalog, type ChatInput, type SendInput } from '../site/assistant';
import { fields, type Field, type Locale, type Page, type Section } from '../site/document';
import { rootSource } from '../site/files';
import type { projectApi } from './api';
import { Dialog, fieldLabels, IconLabel, type Selection } from './components';
import { StudioSelect } from './studio-controls';
import { ModelPicker } from './model-picker';
import { AgentScope } from './agent-scope';
import { emptyWeb, webForSend, WebSourceFields, type WebDraft } from './web-source-fields';

type ChatSettings = { prompt: string; model: string; variant?: ReasoningEffort; mode: AgentMode; tone: ChatInput['tone']; field: Field; retry?: { fingerprint: string; id: string } };
type Item = { id: string; attachment: AgentAttachment };
export type ComposerContext = { attachments: Item[]; targets: string[]; createOnly: boolean; web: WebDraft };
export const emptyContext: ComposerContext = { attachments: [], targets: [], createOnly: false, web: emptyWeb };
export type AgentSeed = { kind: 'file'; path: string } | { kind: 'brief'; text: string } | { kind: 'text' } | { kind: 'capture'; attachment: Extract<AgentAttachment, { kind: 'capture' }> };
const defaults: ChatSettings = { prompt: '', mode: 'build', model: '', tone: 'Naturel', field: 'heading' };
const titles = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max' };
const modeChoices: { value: AgentMode; label: string; detail: string }[] = [
  { value: 'content', label: 'Texte', detail: 'Proposer une réécriture du texte ciblé.' },
  { value: 'plan', label: 'Plan', detail: 'Analyser le contexte et proposer une marche à suivre. Aucune modification.' },
  { value: 'build', label: 'Build', detail: 'Préparer des changements à examiner avant application.' },
];

function loadSettings(key: string): ChatSettings {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '{}');
    return { prompt: typeof data.prompt === 'string' ? data.prompt.slice(0, 1600) : '', model: typeof data.model === 'string' ? data.model.slice(0, 40) : '',
      mode: agentModes.includes(data.mode) ? data.mode : defaults.mode, variant: reasoningEfforts.includes(data.variant) ? data.variant : undefined,
      tone: tones.includes(data.tone) ? data.tone : defaults.tone, field: fields.includes(data.field) ? data.field : defaults.field,
      retry: typeof data.retry?.fingerprint === 'string' && data.retry.fingerprint.length < 3400 && typeof data.retry.id === 'string' && /^[a-f0-9-]{36}$/.test(data.retry.id) ? data.retry : undefined };
  } catch { return defaults; }
}

export function AgentComposer({ api, storageKey, catalog, busy, dirty, locked, visible, revision, projectName, page, node, lang, selection, releasePassage,
  context, changeContext, seed, consumeSeed, startCapture, send }: {
  api: ReturnType<typeof projectApi>; storageKey: string; catalog: Catalog; busy: boolean; dirty: boolean; locked: boolean; visible: boolean;
  revision: number; page: Page; node: Section; lang: Locale; selection?: Selection; releasePassage: () => void;
  projectName: string;
  context: ComposerContext; changeContext: (update: (previous: ComposerContext) => ComposerContext) => void;
  seed?: AgentSeed; consumeSeed: (seed: AgentSeed) => void; startCapture: () => void;
  send: (input: SendInput, label: string) => Promise<boolean>;
}) {
  const [settings, setSettings] = useState(() => loadSettings(storageKey));
  const [error, setError] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const preparingRef = useRef(false);
  const commitRef = useRef(false);
  const [scopeDialog, setScopeDialog] = useState(false);
  const [viewAttachment, setViewAttachment] = useState<Item>();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const handledSeed = useRef<AgentSeed>(undefined);
  const capture = context.attachments.find(item => item.attachment.kind === 'capture')?.attachment;
  const attachmentData = context.attachments.map(item => item.attachment);
  const eligible = catalog.models.filter(item => item.available);
  const model = settings.model ? eligible.find(item => item.id === settings.model)
    : eligible.find(item => (!attachmentData.some(isVisual) || item.vision) && (!attachmentData.some(item => item.kind === 'pdf') || item.pdf)) ?? eligible[0];
  // Offer the Studio's actual operations for the chosen model; never replace that model when changing operations.
  const canBuild = !model || supportsStudioAction(model, 'build');
  const requested = settings.mode === 'content' && !selection ? 'build' : settings.mode;
  const mode = requested === 'build' && !canBuild ? 'plan' : requested;
  const variant = settings.variant && model?.reasoningEfforts?.includes(settings.variant) ? settings.variant : undefined;
  const field = selection?.field ?? settings.field;
  const inactive = !model || locked || dirty || busy || committing || preparing;
  const incompatibility = !model ? '' : attachmentData.some(isVisual) && !model.vision ? 'Ce modèle ne lit pas les images. Changez de modèle ou retirez la pièce jointe.'
    : attachmentData.some(item => item.kind === 'pdf') && !model.pdf ? 'Ce modèle ne lit pas les PDF. Changez de modèle ou retirez le PDF.' : '';
  const captureConflict = capture?.kind === 'capture' && (capture.scope.revision !== revision ? 'Le brouillon a changé. Retirez ou refaites la capture.'
    : mode === 'content' && (capture.scope.page !== page.id || capture.scope.lang !== lang || !capture.scope.sections.includes(node.id)) ? 'Pour Texte, sélectionnez un bloc de la zone capturée ou choisissez une autre action.' : '');
  const webReady = !!catalog.webReferences;
  const webContext = mode === 'content' ? {} : webForSend(settings.prompt, context.web, webReady);
  const canSend = !inactive && !incompatibility && !captureConflict && !webContext.issue && settings.prompt.trim().length >= (mode === 'content' ? 2 : 3);

  function write(next: ChatSettings) {
    setSettings(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* storage may be blocked */ }
  }
  useEffect(() => { if (selection?.range && visible && mode === 'content') textarea.current?.focus(); }, [selection, visible, mode]);
  useEffect(() => {
    if (!visible || busy || committing || preparing || !seed || handledSeed.current === seed) return;
    handledSeed.current = seed;
    setError('');
    if (seed.kind === 'capture') {
      if (context.attachments.length >= maxAttachments && !capture) setError('La capture n’a pas été jointe : retirez d’abord une pièce jointe (4 maximum).');
      else {
        const item = { id: crypto.randomUUID(), attachment: seed.attachment };
        changeContext(previous => ({ ...previous, attachments: [...previous.attachments.filter(value => value.attachment.kind !== 'capture'), item] }));
        if (mode === 'content') write({ ...settings, mode: canBuild ? 'build' : 'plan', retry: undefined });
        textarea.current?.focus({ preventScroll: true });
      }
    } else if (seed.kind === 'text') {
      write({ ...settings, mode: 'content', retry: undefined });
      textarea.current?.focus({ preventScroll: true });
    } else {
      const path = seed.kind === 'brief' ? rootSource : seed.path;
      if (context.targets.length >= 6 && !context.targets.includes(path)) setError('Ajoutez ce fichier après avoir retiré une cible (6 maximum).');
      else changeContext(previous => ({ ...previous, createOnly: false, targets: previous.targets.includes(path) ? previous.targets : [...previous.targets, path] }));
      write({ ...settings, mode: canBuild ? 'build' : 'plan', ...(seed.kind === 'brief' ? { prompt: seed.text.slice(0, 1600) } : {}), retry: undefined });
      textarea.current?.focus({ preventScroll: true });
    }
    consumeSeed(seed);
  }, [seed, visible, busy, committing, preparing]);

  async function attach(files: File[]) {
    if (!files.length || busy || commitRef.current || preparingRef.current) return;
    const slots = maxAttachments - context.attachments.length;
    if (files.length > slots) { setError(`Vous pouvez joindre jusqu’à ${maxAttachments} fichiers par demande. Retirez une pièce avant d’en ajouter davantage.`); return; }
    preparingRef.current = true; setPreparing(true); setError('');
    try {
      const { prepareAttachment } = await import('./agent-attachments');
      const items: Item[] = [];
      for (const file of files) items.push({ id: crypto.randomUUID(), attachment: await prepareAttachment(file) });
      changeContext(previous => ({ ...previous, attachments: [...previous.attachments, ...items] }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Impossible de préparer ces pièces jointes.'); }
    finally { preparingRef.current = false; setPreparing(false); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSend || !model || commitRef.current) return;
    commitRef.current = true; setCommitting(true); setError('');
    const payload: Omit<SendInput, 'requestId'> = { revision, model: model.id, tone: settings.tone,
      ...(mode === 'content' && selection ? { page: selection.page, section: selection.node, lang: selection.lang, field, range: selection.range } : {}),
      prompt: settings.prompt.trim(), variant,
      mode: mode === 'content' ? undefined : mode, attachments: attachmentData.length ? attachmentData : undefined,
      web: webContext.web,
      targets: mode !== 'content' && !capture && context.targets.length ? context.targets : undefined,
      createOnly: mode === 'build' && !capture && context.createOnly ? true : undefined };
    try {
      const serialized = JSON.stringify(payload);
      if (new TextEncoder().encode(serialized).length + 80 > maxAgentBody) throw new Error('Le total des pièces jointes est trop volumineux. Retirez un fichier ou réduisez-le.');
      const fingerprint = await requestFingerprint(payload);
      const retry = settings.retry && (settings.retry.fingerprint === fingerprint || settings.retry.fingerprint === serialized) ? settings.retry : { fingerprint, id: crypto.randomUUID() };
      write({ ...settings, retry });
      if (await send({ ...payload, requestId: retry.id }, model.label)) {
        write({ ...settings, prompt: '', retry: undefined });
        changeContext(previous => ({ ...previous, attachments: [], web: mode === 'content' ? previous.web : emptyWeb }));
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Envoi impossible. Votre demande et ses pièces jointes sont conservées.'); }
    finally { commitRef.current = false; setCommitting(false); }
  }

  const running = busy || committing;
  const targetCount = context.targets.length;
  const scopeLabel = targetCount ? `${targetCount} fichier${targetCount > 1 ? 's' : ''}` : 'Tout le projet';
  const note = captureConflict || incompatibility || (dirty && model ? 'Enregistrez le brouillon avant d’envoyer une demande.' : '') || (model && !canBuild ? 'Ce modèle ne prépare pas de lot Build.' : '')
    || (!model && eligible.length ? 'Le modèle sélectionné est indisponible. Choisissez-en un autre.' : '');
  return <>
    <form className="chat-composer agent-composer" aria-label="Composer une demande IA" onSubmit={event => void submit(event)}
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void attach([...event.dataTransfer.files]); } }}>
      <div className="chat-target" aria-label="Périmètre de la demande">
        <Crosshair size={15} aria-hidden="true"/>
        {mode === 'content' ? <><span className="chat-locale">{lang.toUpperCase()}</span><span className="chat-page-name">{page[lang].name}</span><ChevronRight size={12}/>
          <strong title={node[lang].heading}>{node[lang].heading}</strong><span className="chat-field">{fieldLabels[field]}</span></>
          : capture?.kind === 'capture' ? <><span className="chat-locale">{capture.scope.lang.toUpperCase()}</span><strong title={visualLabel(capture.scope)}>{visualLabel(capture.scope)}</strong><span className="chat-field">Capture</span></>
            : <><strong title={projectName}>{scopeLabel}</strong><span className="chat-field">{targetCount ? 'Ciblé' : 'Projet'}</span></>}
      </div>
      {selection?.range && mode === 'content' && <div className="chat-selection"><div><strong>Passage sélectionné · {fieldLabels[field]}</strong><p>{targetText(selection.full, selection.range)}</p></div><button type="button" className="icon-button" title="Revenir au champ entier" aria-label="Revenir au champ entier" onClick={() => { releasePassage(); textarea.current?.focus(); }}><X size={16}/></button></div>}
      {context.attachments.length > 0 && <ul className="agent-attachments" aria-label="Pièces jointes à envoyer">{context.attachments.map(item => {
        const { attachment } = item;
        return <li key={item.id} className="agent-attachment"><button type="button" className="agent-attachment-name" disabled={attachment.kind === 'pdf'} aria-label={`Consulter ${attachment.name}`} title={attachment.name} onClick={() => setViewAttachment(item)}>
          {attachment.kind === 'capture' ? <Camera size={15}/> : attachment.kind === 'image' ? <ImageIcon size={15}/> : <FileText size={15}/>}<span>{attachment.name}</span></button>
          <button type="button" className="icon-button" disabled={running || preparing} aria-label={`Retirer ${attachment.name}`} onClick={() => { setError(''); changeContext(previous => ({ ...previous, attachments: previous.attachments.filter(value => value.id !== item.id) })); }}><X size={14}/></button></li>;
      })}</ul>}
      <div className="chat-command"><ChevronRight size={17} aria-hidden="true"/><textarea ref={textarea} aria-label="Votre demande" placeholder={mode === 'content' ? 'Décrivez la retouche du texte…' : capture ? 'Décrivez la retouche souhaitée…' : mode === 'plan' ? 'Quel est votre objectif pour le projet ?' : 'Que souhaitez-vous construire ou modifier ?'} rows={2} maxLength={1600} disabled={running} value={settings.prompt}
        onChange={event => { setError(''); if (context.web.mode === 'link') changeContext(previous => ({ ...previous, web: emptyWeb })); write({ ...settings, prompt: event.target.value, retry: undefined }); }}
        onPaste={event => {
          const files = [...event.clipboardData.files];
          if (!files.length) for (const item of event.clipboardData.items) { const file = item.kind === 'file' ? item.getAsFile() : null; if (file) files.push(file); }
          if (files.length) { event.preventDefault(); void attach(files); }
        }}
        onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canSend && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}/></div>
      {mode !== 'content' && <WebSourceFields prompt={settings.prompt} value={context.web} available={webReady} disabled={running || preparing}
        change={web => { changeContext(previous => ({ ...previous, web })); setError(''); }}/>}
      <div className="agent-toolbar" role="group" aria-label="Contexte et action">
        <button className="icon-button" type="button" aria-label="Joindre des fichiers" title="Joindre des fichiers ou des images" disabled={preparing || running || context.attachments.length >= maxAttachments} onClick={() => picker.current?.click()}><Paperclip size={17}/></button>
        <input ref={picker} type="file" hidden aria-label="Fichiers à joindre" multiple accept={attachmentAccept} disabled={preparing || running} onChange={event => { void attach([...event.currentTarget.files ?? []]); event.currentTarget.value = ''; }}/>
        <button className="icon-button" type="button" aria-label="Capturer l’aperçu pour l’agent" title={dirty ? 'Enregistrez le brouillon avant la capture' : 'Capturer une zone de l’aperçu'} disabled={running || preparing || dirty || locked || context.attachments.length >= maxAttachments && !capture} onClick={startCapture}><Camera size={17}/></button>
        <StudioSelect label="Action du Studio" title="Action exécutée par HWS Studio" className="agent-mode" icon={<Layers3 size={15}/>} value={mode}
          choices={modeChoices.filter(choice => (!model || supportsStudioAction(model, choice.value)) && (choice.value !== 'content' || !!selection))}
          disabled={running} onChange={value => { setError(''); write({ ...settings, mode: value as AgentMode, retry: undefined }); }}/>
        {mode !== 'content' && !capture && <button type="button" className="icon-button agent-scope" title={scopeLabel} aria-label="Choisir le périmètre de l’agent" disabled={running} onClick={() => setScopeDialog(true)}><FileCode2 size={17}/>{context.targets.length > 0 && <b>{context.targets.length}</b>}</button>}
      </div>
      {mode !== 'content' && !capture && context.targets.length > 0 && <div className="agent-paths">
        {context.createOnly && mode === 'build' && <span>Création seule · {context.targets.length === 1 ? context.targets[0] : `${context.targets.length} fichiers`}</span>}
        <ul aria-label="Fichiers ciblés">{context.targets.map(path => <li key={path}><button type="button" className="button quiet" title={`Retirer ${path}`} aria-label={`Retirer ${path}`} disabled={running}
          onClick={() => changeContext(previous => { const targets = previous.targets.filter(item => item !== path); return { ...previous, targets, createOnly: targets.length > 0 && previous.createOnly }; })}><span>{path}</span><X size={14}/></button></li>)}</ul>
      </div>}
      <div className="chat-send">
        <ModelPicker className="chat-model" catalog={catalog} value={model?.id ?? ''} placeholder={eligible.length ? 'Choisir un modèle' : 'Aucun modèle actif'} disabled={running}
          onChange={value => {
            const next = eligible.find(item => item.id === value);
            if (!next) return;
            setError(''); write({ ...settings, model: value, mode: supportsStudioAction(next, mode) ? mode : 'plan', variant: undefined, retry: undefined });
          }}/>
        {!!model?.reasoningEfforts?.length && <StudioSelect label="Variante du modèle" title="Variantes déclarées par ce modèle" className="agent-variant" icon={<SlidersHorizontal size={13}/>} value={variant ?? 'default'} disabled={running}
          choices={[{ value: 'default', label: 'Par défaut' }, ...model.reasoningEfforts.map(value => ({ value, label: titles[value] }))]}
          onChange={value => { setError(''); write({ ...settings, variant: value === 'default' ? undefined : value as ReasoningEffort, retry: undefined }); }}/>}
        <button className="button primary chat-submit" type="submit" title={running ? 'Envoi en cours' : error ? 'Réessayer l’envoi' : 'Envoyer (Ctrl/⌘ + Entrée)'} aria-keyshortcuts="Control+Enter Meta+Enter" disabled={!canSend}>
          {running ? <Clock3 size={17}/> : error ? <RotateCcw size={17}/> : <ArrowUp size={18}/>}<IconLabel>{running ? 'En cours…' : error ? 'Réessayer l’envoi' : 'Envoyer'}</IconLabel>
        </button>
      </div>
      {preparing && <p className="small muted" role="status">Préparation locale des pièces jointes…</p>}
      {settings.prompt.length >= 1400 && <p className="small muted chat-count">{settings.prompt.length}/1600</p>}
      {note && <p className="small muted" role="status">{note}</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </form>
    {scopeDialog && <AgentScope api={api} paths={context.targets} createOnly={mode === 'build' && context.createOnly} allowCreate={mode === 'build'}
      close={() => setScopeDialog(false)} apply={(targets, createOnly) => { changeContext(previous => ({ ...previous, targets, createOnly })); setScopeDialog(false); setError(''); }}/>}
    {viewAttachment && <Dialog title={viewAttachment.attachment.name} close={() => setViewAttachment(undefined)}>
      {viewAttachment.attachment.kind === 'text' ? <pre className="agent-preview-text">{viewAttachment.attachment.text}</pre> : viewAttachment.attachment.kind !== 'pdf' && <img className="agent-preview-image" src={viewAttachment.attachment.data} alt={viewAttachment.attachment.kind === 'capture' ? 'Capture de la zone choisie' : 'Image de référence jointe'}/>}
      <p className="small muted">Pièce jointe privée, transmise au modèle seulement à l’envoi.</p>
    </Dialog>}
  </>;
}
