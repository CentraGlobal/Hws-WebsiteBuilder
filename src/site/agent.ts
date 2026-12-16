import { z } from 'zod';
import { locales, siteLimits } from './document';
import { filePath } from './files';

export const agentModes = ['content', 'plan', 'build'] as const;
export type AgentMode = typeof agentModes[number];
export const modeLabel: Record<AgentMode, string> = { content: 'Texte', plan: 'Plan', build: 'Build' };
/** These are HWS operations, not modes advertised or passed through to the provider. */
export const supportsStudioAction = (model: { build?: boolean }, action: AgentMode) => action !== 'build' || model.build !== false;
export const reasoningEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];
export const maxAttachments = 4;
export const maxAgentBody = 2_650_000;
export const maxAttachmentText = 24_000;
export const maxAttachmentImage = 690_000;
export const maxAttachmentPdf = 1_450_000;
export const attachmentAccept = 'image/jpeg,image/png,image/webp,application/pdf,.txt,.md,.markdown,.csv,.tsv,.json,.jsonc,.yaml,.yml,.xml,.html,.htm,.css,.js,.jsx,.ts,.tsx,.sql,.toml,.log';

const name = z.string().trim().min(1).max(100).refine(value => !/[\u0000-\u001f\u007f/\\]/.test(value), 'Nom de pièce jointe invalide.');
const image = z.string().max(maxAttachmentImage).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/);
export const chromeRegions = ['header', 'footer'] as const;
export type ChromeRegion = typeof chromeRegions[number];
export const chromeLabels: Record<ChromeRegion, string> = { header: 'En-tête', footer: 'Pied de page' };
export const captureScope = z.strictObject({
  revision: z.number().int().nonnegative(), page: z.uuid(), lang: z.enum(locales),
  sections: z.array(z.uuid()).max(siteLimits.sections).refine(ids => new Set(ids).size === ids.length),
  chrome: z.array(z.enum(chromeRegions)).max(2).refine(ids => new Set(ids).size === ids.length).optional(),
}).refine(scope => scope.sections.length + (scope.chrome?.length ?? 0) > 0, 'Aucune zone de page n’a été sélectionnée.');
export const attachmentSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), name, text: z.string().min(1).max(maxAttachmentText).refine(text => !text.includes('\0'), 'Le fichier n’est pas du texte UTF‑8.') }),
  z.strictObject({ kind: z.literal('image'), name, data: image }),
  z.strictObject({ kind: z.literal('capture'), name, data: image, scope: captureScope }),
  z.strictObject({ kind: z.literal('pdf'), name, data: z.string().max(maxAttachmentPdf).regex(/^data:application\/pdf;base64,[A-Za-z0-9+/]+={0,2}$/) }),
]);
export type AgentAttachment = z.infer<typeof attachmentSchema>;
export type VisualScope = z.infer<typeof captureScope>;
export function visualLabel(scope: VisualScope) {
  const count = scope.sections.length;
  return [...(scope.chrome ?? []).map(region => chromeLabels[region]), ...(count ? [`${count} ${count === 1 ? 'section' : 'sections'}`] : [])].join(' · ');
}
export const agentTargets = z.array(filePath).min(1).max(6).refine(paths => new Set(paths.map(path => path.toLowerCase())).size === paths.length, 'Chaque chemin doit être distinct.');
export const isVisual = (attachment: AgentAttachment) => attachment.kind === 'image' || attachment.kind === 'capture';

export async function requestFingerprint(input: unknown) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input)));
  return [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, '0')).join('');
}
