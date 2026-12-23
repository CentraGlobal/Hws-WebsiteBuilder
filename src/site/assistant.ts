import { z } from 'zod';
import { fields, limits, locales, mediaId, type PageCopy } from './document';
import { agentModes, agentTargets, attachmentSchema, maxAttachments, reasoningEfforts, type AgentMode, type ReasoningEffort } from './agent';
import { hasPromptUrl, webChoice, webChoiceNeeded, type WebSource } from './web-reference';

export type ModelOption = { id: string; label: string; description: string; credits?: number; build?: boolean; vision?: boolean; pdf?: boolean; reasoningEfforts?: ReasoningEffort[];
  modelRef?: string; provider?: string; task?: string; unavailableReason?: string; contextTokens?:number; toolSupport?:'declared'|'unverified' };
export type Catalog = { state: 'inactive' | 'ready' | 'test'; models: (ModelOption & { available: boolean })[];
  webReferences?: boolean;
  catalogStatus?:'complete'|'hosted-only'|'gateway-only'; catalogOnly?:boolean;
  discovery?: { status: 'fresh' | 'stale' | 'unavailable'; fetchedAt?: string; count?: number } };
export const tones = ['Naturel', 'Professionnel', 'Chaleureux'] as const;
const range = z.strictObject({ start: z.number().int().min(0).max(1200), end: z.number().int().min(1).max(1200) })
  .refine(value => value.end > value.start, 'La sélection est vide.');
export const chatInput = z.strictObject({
  revision: z.number().int().nonnegative(),
  page: mediaId, section: mediaId, lang: z.enum(locales), field: z.enum(fields),
  model: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/), tone: z.enum(tones), prompt: z.string().trim().min(2).max(1600),
  range: range.optional(),
  variant: z.enum(reasoningEfforts).optional(),
});
export type ChatInput = z.infer<typeof chatInput>;
export type TextRange = z.infer<typeof range>;
export type Turn = ChatInput & { id: string; modelLabel: string; before: string; fieldBefore?: string; suggestion: string };
export const sendInput = chatInput.partial({ page: true, section: true, lang: true, field: true }).extend({
  requestId: z.uuid(), mode: z.enum(agentModes).optional(), attachments: z.array(attachmentSchema).max(maxAttachments).optional(),
  targets: agentTargets.optional(), createOnly: z.boolean().optional(), web: webChoice.optional(),
}).superRefine((value, ctx) => {
  const captures = value.attachments?.filter(item => item.kind === 'capture') ?? [];
  if ((!value.mode || value.mode === 'content') && (!value.page || !value.section || !value.lang || !value.field)) {
    ctx.addIssue({ code: 'custom', message: 'Le mode Texte demande un bloc et un champ ciblés.' });
  }
  if (value.mode && value.mode !== 'content' && value.range) ctx.addIssue({ code: 'custom', message: 'Une sélection de texte exige le mode Texte.' });
  if (captures.length > 1) ctx.addIssue({ code: 'custom', message: 'Une seule capture de zone par demande.' });
  if (value.mode !== 'build' && value.createOnly) ctx.addIssue({ code: 'custom', message: 'La création seule est réservée au mode Build.' });
  if ((!value.mode || value.mode === 'content' || captures.length > 0) && value.targets) ctx.addIssue({ code: 'custom', message: 'Les fichiers ciblés ne peuvent pas être combinés avec cette demande.' });
  if (captures.length && value.createOnly) ctx.addIssue({ code: 'custom', message: 'La capture ne permet que la retouche des sections sélectionnées.' });
  if (value.mode === 'plan' || value.mode === 'build') {
    if (hasPromptUrl(value.prompt) && !value.web) ctx.addIssue({ code: 'custom', message: webChoiceNeeded });
  } else if (value.web) ctx.addIssue({ code: 'custom', message: 'Les références web sont réservées à Plan et Build.' });
});
export type SendInput = z.infer<typeof sendInput>;
export type ChatTurn = Omit<Turn, 'page' | 'section' | 'lang' | 'field'> & Partial<Pick<Turn, 'page' | 'section' | 'lang' | 'field'>> & {
  createdAt: string; targetLabel?: string; pageLabel?: string; mode?: AgentMode; proposalId?: string; attachmentNames?: string[];
  scope?: 'project' | 'files' | 'capture'; scopeLabel?: string; webSources?: WebSource[];
};
export function isTextTurn(turn: ChatTurn): turn is ChatTurn & Turn {
  return (!turn.mode || turn.mode === 'content') && !!turn.page && !!turn.section && !!turn.lang && !!turn.field;
}
export const threadName = z.strictObject({ title: z.string().trim().min(1).max(70) });
export type ThreadSummary = { id: string; title: string; updatedAt: string; count: number };
export type Thread = ThreadSummary & { turns: ChatTurn[] };
export type SendResult = { turn: ChatTurn; count: number; updatedAt: string };
export const threadLimit = 16;
export const historyLimit = 40;

export function targetText(full: string, selection?: TextRange) {
  if (!selection) return full;
  const { start, end } = selection;
  const bisectsSurrogate = (offset: number) => /[\uD800-\uDBFF]/.test(full[offset - 1] ?? '') && /[\uDC00-\uDFFF]/.test(full[offset] ?? '');
  if (start < 0 || end > full.length || end <= start || bisectsSurrogate(start) || bisectsSurrogate(end)) return null;
  const part = full.slice(start, end);
  return part.trim() ? part : null;
}

export function replacementFor(copy: PageCopy, turn: Turn) {
  const current = copy[turn.field];
  if (current !== (turn.fieldBefore ?? turn.before) || targetText(current, turn.range) !== turn.before) return null;
  const r = turn.range;
  const replacement = r ? current.slice(0, r.start) + turn.suggestion + current.slice(r.end) : turn.suggestion;
  return replacement.length <= limits[turn.field] && replacement !== current ? replacement : null;
}
