import { BoxSelect, Camera, X } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { chromeLabels, chromeRegions, maxAttachmentImage, type VisualScope } from '../site/agent';
import type { Locale, Page } from '../site/document';
import { StudioSelect } from './studio-controls';
import './generation.css';

type Rect = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
export type Shot = VisualScope & { image: string };
const between = (first: Point, last: Point): Rect => ({ x: Math.min(first.x, last.x), y: Math.min(first.y, last.y), width: Math.abs(last.x - first.x), height: Math.abs(last.y - first.y) });
const regionElements = (site: HTMLElement) => [...site.querySelectorAll<HTMLElement>('[data-section-id],[data-capture-chrome]')];
const regionId = (element: HTMLElement) => element.dataset.sectionId ?? element.dataset.captureChrome;
const bounds = (root: HTMLElement, element: HTMLElement): Rect => {
  const page = root.getBoundingClientRect(); const area = element.getBoundingClientRect();
  return { x: area.left - page.left, y: area.top - page.top, width: area.width, height: area.height };
};

async function screenshot(root: HTMLElement, region: Rect) {
  const page = root.getBoundingClientRect();
  const x = Math.max(0, region.x); const y = Math.max(0, region.y);
  const right = Math.min(region.x + region.width, page.width); const bottom = Math.min(region.y + region.height, page.height);
  if (right - x < 12 || bottom - y < 12) throw new Error('Sélectionnez une zone d’au moins 12 × 12 pixels.');
  const hits = regionElements(root).filter(element => {
    const area = bounds(root, element);
    // Keep metadata exact at fractional CSS-pixel boundaries (e.g. footer touching the last section).
    return Math.min(area.x + area.width, right) - Math.max(area.x, x) >= .25 && Math.min(area.y + area.height, bottom) - Math.max(area.y, y) >= .25;
  });
  const sections = hits.flatMap(element => element.dataset.sectionId ? [element.dataset.sectionId] : []);
  const chrome = hits.flatMap(element => chromeRegions.find(id => id === element.dataset.captureChrome) ?? []);
  if (!sections.length && !chrome.length) throw new Error('Sélectionnez un élément à l’intérieur de la page.');
  const { toCanvas } = await import('html-to-image');
  // Clip the raster surface to the requested rectangle, preserving the clone's full layout.
  // This avoids allocating a full-page bitmap to capture a small region far down a long page.
  const width = Math.floor(right - x); const height = Math.floor(bottom - y);
  const factor = Math.min(1, 1200 / Math.max(width, height));
  const canvas = await toCanvas(root, { width, height, pixelRatio: 1, canvasWidth: Math.max(1, Math.round(width * factor)), canvasHeight: Math.max(1, Math.round(height * factor)),
    backgroundColor: getComputedStyle(root).backgroundColor,
    style: { width: `${page.width}px`, height: `${page.height}px`, transform: `translate(${-x}px, ${-y}px)`, transformOrigin: '0 0' },
    filter: element => !(element instanceof HTMLElement && element.classList.contains('select-outline')) });
  for (const quality of [.85, .72, .58]) {
    const image = canvas.toDataURL('image/jpeg', quality);
    if (image.length <= maxAttachmentImage && image.startsWith('data:image/jpeg;base64,')) return { image, sections, ...(chrome.length ? { chrome } : {}) };
  }
  throw new Error('La capture est trop lourde. Réduisez la sélection.');
}

export function CaptureLayer({ page, lang, revision, selected, device, children, cancel, onShot }: {
  page: Page; lang: Locale; revision: number; selected: string; device: 'mobile' | 'desktop'; children: ReactNode;
  cancel: () => void; onShot: (shot: Shot) => void;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  const origin = useRef<{ point: Point; id: number }>(undefined);
  const capturing = useRef(false);
  const [region, setRegion] = useState<Rect>();
  const [busy, setBusy] = useState(false);
  const [touchDraw, setTouchDraw] = useState(false);
  const [wholeRegion, setWholeRegion] = useState(selected);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role="listbox"]')) cancel(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [cancel]);
  const site = () => overlay.current?.parentElement?.querySelector<HTMLElement>('.site-view');
  function point(event: PointerEvent): Point {
    const area = site()?.getBoundingClientRect() ?? overlay.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(area.width, event.clientX - area.left)), y: Math.max(0, Math.min(area.height, event.clientY - area.top)) };
  }
  async function capture(rect: Rect) {
    if (capturing.current) return;
    const root = site();
    if (!root) return;
    capturing.current = true; setBusy(true); setError('');
    try { const result = await screenshot(root, rect); if (alive.current) onShot({ ...result, page: page.id, lang, revision }); }
    catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : 'La capture n’a pas pu être créée.'); }
    finally { capturing.current = false; if (alive.current) { setBusy(false); setRegion(undefined); } }
  }
  function wholeBlock(id: string) {
    const root = site();
    const element = root && (id === 'whole-page' ? root : regionElements(root).find(item => regionId(item) === id));
    if (root && element) { const region = bounds(root, element); setRegion(region); void capture(region); }
  }
  return <><div className="capture-tools" aria-label="Outils de capture">
    <div className="capture-title"><BoxSelect size={17}/><strong>Joindre une zone</strong><button type="button" className="icon-button" aria-label="Annuler la capture" onClick={cancel}><X size={16}/></button></div>
    <p className="small muted">Tracez un rectangle ou touchez un élément de la page.</p>
    <div className="capture-controls"><StudioSelect label="Élément à capturer" value={wholeRegion} onChange={setWholeRegion} disabled={busy} choices={[
      ...chromeRegions.map(id => ({ value: id, label: chromeLabels[id] })),
      ...page.sections.map(item => ({ value: item.id, label: item[lang].heading })), { value: 'whole-page', label: 'Page entière' },
    ]}/><button type="button" className="button secondary" disabled={busy} onClick={() => wholeBlock(wholeRegion)}><Camera size={15}/> Capturer</button>
    <button type="button" className="button quiet capture-touch-draw" aria-pressed={touchDraw} disabled={busy} onClick={() => setTouchDraw(value => !value)}>{touchDraw ? 'Revenir au défilement' : 'Tracer au toucher'}</button></div>
    {busy && <p className="small muted" role="status">Capture du rendu…</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </div><div className="preview" data-device={device}>{children}<div ref={overlay} className="capture-layer" data-touch-draw={touchDraw} aria-label="Zone de capture" onPointerDown={event => {
    if (capturing.current || origin.current || event.button !== 0 || (event.target as HTMLElement).closest('button,.capture-hint')) return;
    if (event.pointerType !== 'touch' || touchDraw) event.preventDefault();
    const p = point(event);
    origin.current = { point: p, id: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  }} onPointerMove={event => {
    if (origin.current?.id === event.pointerId && (event.pointerType !== 'touch' || touchDraw)) setRegion(between(origin.current.point, point(event)));
  }} onPointerCancel={() => { origin.current = undefined; setRegion(undefined); }} onPointerUp={event => {
    if (origin.current?.id !== event.pointerId) return;
    const end = point(event); const rect = between(origin.current.point, end); origin.current = undefined;
    if (rect.width < 8 && rect.height < 8) {
      const root = site();
      const hit = root && regionElements(root).find(element => { const area = bounds(root, element); return area.x <= end.x && end.x < area.x + area.width && area.y <= end.y && end.y < area.y + area.height; });
      if (hit && regionId(hit)) wholeBlock(regionId(hit)!);
    } else if (event.pointerType !== 'touch' || touchDraw) { setRegion(rect); void capture(rect); }
  }}>
    {region && <div aria-hidden="true" className="capture-rect" style={{ left: region.x, top: region.y, width: region.width, height: region.height }}/>}
  </div></div></>;
}
