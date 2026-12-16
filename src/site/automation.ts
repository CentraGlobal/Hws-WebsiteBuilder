import { z } from 'zod';

const text = (max: number) => z.string().min(1).max(max);
export const automationModelId = z.string().min(3).max(220).regex(/^[a-zA-Z0-9_.@:-]+\/[a-zA-Z0-9_./@:+-]+$/);
const prompt = z.string().max(24_000).refine(value => !!value.trim(), 'Écrivez une consigne pour l’agent.');
export const agentIds=['build','plan','hws-web-architect'] as const;
export type AgentId=typeof agentIds[number];
export const automationPrompt = z.strictObject({ requestId: z.uuid(), model: automationModelId, prompt, agent:z.enum(agentIds).optional() });
export const automationProject = automationPrompt.extend({ kind: z.literal('automation'), name: z.string().trim().min(1).max(48) });
export type AutomationProjectInput = z.infer<typeof automationProject>;
export type AutomationPrompt = z.infer<typeof automationPrompt>;

export const runtimeCapabilities = z.object({
  runtime: text(70), version: text(50).optional(), canCreate: z.boolean(),
  agents:z.array(z.enum(agentIds)).max(3).optional(),
  canStart: z.boolean().optional(), maxSteps: z.number().int().positive().optional(),
  installed:z.record(z.string().max(90),text(64)).optional(),
  models: z.array(z.object({ id: automationModelId, label: text(140), provider: text(60) })).max(500),
  tools: z.array(z.object({ id: text(130), state: z.enum(['declared', 'connected', 'unavailable']) })).max(100),
});
export type RuntimeCapabilities = z.infer<typeof runtimeCapabilities>;
export type AutomationAvailability = { mode: 'automation'; capabilities: RuntimeCapabilities | null } | { mode: 'legacy-fixture' };
export type AutomationCard = { name: string; createdAt: string; provisioned: boolean };
export type ProjectKind = 'legacy' | 'automation';

const sensitiveSegment = /^(?:\.git|\.ssh|\.wrangler|\.env(?:\..*)?|\.dev\.vars(?:\..*)?|\.npmrc|\.netrc|node_modules|id_(?:rsa|ed25519).*|.*\.(?:pem|p12|key))$/i;
/** Read-only workspace browser. The service still has to enforce its own real filesystem boundary. */
export function workspacePath(path: string, root = false) {
  if (!path) return root;
  return path.length <= 380 && !/[\\%\u0000-\u001f\u007f]/u.test(path) && path.split('/').every(part => !!part && part !== '.' && part !== '..' && !sensitiveSegment.test(part));
}
const projectPath = text(380).refine(path => workspacePath(path));
export const automationTree = z.object({ entries: z.array(z.object({ path: projectPath, type: z.enum(['file','directory']) })).max(300), truncated: z.boolean() });
export const automationFile = z.object({ path: projectPath, text: z.string().max(90_000), truncated: z.boolean() });
export type AutomationTree = z.infer<typeof automationTree>;
export type AutomationFile = z.infer<typeof automationFile>;

export const permissionIdPattern = /^[a-zA-Z0-9_-]{1,100}$/;
export const permissionDecision = z.strictObject({ decision: z.enum(['once', 'reject']) });
export type PermissionDecision = z.infer<typeof permissionDecision>['decision'];
const step = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), id: text(140), speaker: z.enum(['user','agent']), text: text(20_000) }),
  z.object({ type: z.literal('tool'), id: text(140), tool: text(130), state: z.enum(['pending','running','completed','error']), title: text(240).optional() }),
]);
export const artifactVersion=z.object({rid:z.uuid(),revision:z.number().int().nonnegative(),bytes:z.number().int().positive().max(12_000_000),files:z.number().int().positive().max(600),
  duration:z.number().nonnegative(),createdAt:z.iso.datetime(),checks:z.array(z.object({width:z.number(),title:z.string().max(220),lang:z.string().max(100),h1:z.number(),overflow:z.boolean()})).length(2)});
export type ArtifactVersion=z.infer<typeof artifactVersion>;
export const publicationDecision=z.strictObject({action:z.enum(['publish','rollback','offline']),rid:z.uuid(),generation:z.number().int().nonnegative()});
export type PublicationDecision=z.infer<typeof publicationDecision>;
export type HostingStatus={canPublish:boolean;generation:number;url?:string;current?:string;history:ArtifactVersion[]};
export const automationSnapshot = z.object({
  agent:z.enum(agentIds).optional(),
  revision:z.number().int().nonnegative().optional(), selected:z.uuid().optional(),versions:z.array(artifactVersion).max(6).optional(),
  build:z.object({phase:z.enum(['building','checking','ready','failed']),detail:text(240),revision:z.number()}).optional(),
  inspection:z.object({rid:z.uuid().optional(),width:z.number(),path:text(320),errors:z.number(),actions:z.number(),overflow:z.boolean()}).optional(),
  server:z.object({expires:z.number(),revision:z.number()}).optional(),
  state: z.enum(['idle','queued','running','failed']), model: automationModelId,
  steps: z.array(step).max(100),
  permissions: z.array(z.object({ id: z.string().regex(permissionIdPattern), tool: text(130), scope: z.array(text(400)).max(8) })).max(20),
  preview: z.string().max(500).optional(), error: text(300).optional(),
});
export type AutomationSnapshot = z.infer<typeof automationSnapshot>;
export const automationReceipt = z.object({ accepted: z.literal(true) });
export const retryCompilation=z.strictObject({revision:z.number().int().nonnegative(),directory:z.string().max(120).regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/),script:z.string().min(1).max(220)});
export type RetryCompilation=z.infer<typeof retryCompilation>;
