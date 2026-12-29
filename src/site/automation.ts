import { z } from 'zod';

const text = (max: number) => z.string().min(1).max(max);
export const automationModelId = z.string().min(3).max(220).regex(/^[a-zA-Z0-9_.@:-]+\/[a-zA-Z0-9_./@:+-]+$/);
const prompt = z.string().max(24_000).refine(value => !!value.trim(), 'Écrivez une consigne pour l’agent.');
export const agentIds=['build','plan','hws-web-architect'] as const;
export type AgentId=typeof agentIds[number];
export const automationPrompt = z.strictObject({ requestId: z.uuid(), model: automationModelId, prompt, agent:z.enum(agentIds).optional(),expectedTurn:z.int().nonnegative().optional() });
export const deferPrompt=z.strictObject({requestId:z.uuid(),runId:z.uuid(),expectedTurn:z.int().nonnegative(),prompt});
export const followDecision=z.strictObject({id:z.uuid(),revision:z.int().nonnegative(),action:z.enum(['approve','discard'])});
export const repairRequest=z.strictObject({requestId:z.uuid(),revision:z.int().nonnegative(),expectedTurn:z.int().nonnegative(),model:automationModelId});
export const automationProject = automationPrompt.extend({ kind: z.literal('automation'), name: z.string().trim().min(1).max(48) });
export type AutomationProjectInput = z.infer<typeof automationProject>;
export type AutomationPrompt = z.infer<typeof automationPrompt>;

export const runtimeCapabilities = z.object({
  runtime: text(70), version: text(50).optional(), canCreate: z.boolean(),
  agents:z.array(z.enum(agentIds)).max(3).optional(),
  canStart: z.boolean().optional(), catalogOnly:z.boolean().optional(), generationMode:z.literal('provider').optional(),
  installed:z.record(z.string().max(90),text(64)).optional(),
  catalogStatus:z.enum(['complete','hosted-only','gateway-only']).optional(),
  models: z.array(z.object({ id: automationModelId, label: text(140), provider: text(60),vision:z.boolean().optional(),localTest:z.literal(true).optional(),
    task:text(80).optional(),unavailableReason:text(200).optional(),contextTokens:z.int().positive().optional(),outputTokens:z.int().positive().optional(),
    toolSupport:z.enum(['declared','unverified']).optional(),
  })).max(2100),
  metered:z.boolean().optional(),
  collaboration:z.boolean().optional(),
  tools: z.array(z.object({ id: text(130), state: z.enum(['declared', 'connected', 'unavailable']) })).max(100),
});
export type RuntimeCapabilities = z.infer<typeof runtimeCapabilities>;
export type AutomationAvailability = { mode: 'automation'; capabilities: RuntimeCapabilities | null } | { mode: 'legacy-fixture' };
export type AutomationCard = { name: string; createdAt: string; provisioned: boolean };
export type ProjectKind = 'legacy' | 'automation';

const sensitiveSegment = /^(?:\.git|\.ssh|\.wrangler|\.env(?:\..*)?|\.dev\.vars(?:\..*)?|\.npmrc|\.netrc|node_modules|id_(?:rsa|ed25519).*|.*\.(?:pem|p12|key))$/i;
/** The service also enforces its own workspace boundary. */
export function workspacePath(path: string, root = false) {
  if (!path) return root;
  return path.length <= 380 && !/[\\%\u0000-\u001f\u007f]/u.test(path) && path.split('/').every(part => !!part && part !== '.' && part !== '..' && !sensitiveSegment.test(part));
}
const projectPath = text(380).refine(path => workspacePath(path));
export const automationTree = z.object({ entries: z.array(z.object({ path: projectPath, type: z.enum(['file','directory']) })).max(300), truncated: z.boolean() });
export const sourceChange=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('save'),revision:z.int().nonnegative(),path:projectPath,text:z.string().max(90000).refine(value=>!value.includes('\0'))}),
  z.strictObject({action:z.literal('restore'),revision:z.int().nonnegative()}),
]);
export type SourceChange=z.infer<typeof sourceChange>;
export const automationFile = z.object({ revision:z.int().nonnegative().optional(),path: projectPath, text: z.string().max(90_000), truncated: z.boolean(),
  media:z.object({type:z.enum(['video/mp4','video/webm','font/woff','font/woff2','font/ttf']),bytes:z.int().positive().max(4000000)}).optional(),
  image:z.object({type:z.enum(['image/png','image/jpeg','image/webp']),bytes:z.int().positive().max(4000000),width:z.int().positive(),height:z.int().positive(),credit:z.object({source:z.string().max(400),author:z.string().max(120),license:z.enum(['cc0','pdm'])}).optional()}).optional() });
export type AutomationTree = z.infer<typeof automationTree>;
export type AutomationFile = z.infer<typeof automationFile>;

export const permissionIdPattern = /^[a-zA-Z0-9_-]{1,100}$/;
export const permissionDecision = z.strictObject({ decision: z.enum(['once', 'reject']) });
export const abortDecision=z.strictObject({runId:z.uuid().optional()});
export const retryInference=z.strictObject({requestId:z.uuid(),expectedTurn:z.int().nonnegative(),revision:z.int().nonnegative()});
export const conversationMessage=z.strictObject({seq:z.int().positive(),id:z.uuid(),speaker:z.enum(['user','agent']),text:text(24_000),at:z.int().nonnegative().nullable()});
export const conversationPage=z.object({messages:z.array(conversationMessage).max(8),before:z.int().positive().nullable(),source:z.enum(['runtime','replica'])});
export type ConversationPage=z.infer<typeof conversationPage>;
export const conversationCursor=z.string().regex(/^[1-9]\d{0,15}$/).transform(Number).pipe(z.int().positive());
export type PermissionDecision = z.infer<typeof permissionDecision>['decision'];
const step = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), id: text(140), speaker: z.enum(['user','agent']), text: text(20_000),creditsRemaining:z.int().nonnegative().optional() }),
  z.object({ type: z.literal('tool'), id: text(140), tool: text(130), state: z.enum(['pending','running','completed','error']), title: text(240).optional() }),
]);
export const artifactVersion=z.object({rid:z.uuid(),revision:z.number().int().nonnegative(),bytes:z.number().int().positive().max(12_000_000),files:z.number().int().positive().max(600),
  duration:z.number().nonnegative(),createdAt:z.iso.datetime(),checks:z.array(z.object({width:z.number(),title:z.string().max(220),lang:z.string().max(100),h1:z.number(),overflow:z.boolean()})).length(2)});
export type ArtifactVersion=z.infer<typeof artifactVersion>;
export const publicationDecision=z.strictObject({action:z.enum(['publish','rollback','offline']),rid:z.uuid(),generation:z.number().int().nonnegative()});
export type PublicationDecision=z.infer<typeof publicationDecision>;
export type DeploymentPhase='checking'|'saving'|'deploying'|'verifying'|'online'|'failed';
export type DeploymentStatus={id:string;rid:string;phase:DeploymentPhase;incident?:'checking'|'saving'|'deploying'|'verifying'|'restoration';retryAt?:number};
export const deploying=(job?:DeploymentStatus)=>!!job&&job.phase!=='online'&&job.phase!=='failed';
export type HostingStatus={canPublish:boolean;generation:number;url?:string;current?:string;history:ArtifactVersion[];deployment?:DeploymentStatus;blockedReason?:string;domains?:boolean};
export const automationSnapshot = z.object({
  turn:z.int().nonnegative().optional(),runId:z.uuid().optional(),conversationSize:z.int().nonnegative().optional(),
  review:z.object({revision:z.int().nonnegative(),decision:z.enum(['verified','missing_input','fix','incomplete']),checks:z.int().nonnegative()}).optional(),
  imagesAdded:z.boolean().optional(),
  previousRevision:z.int().nonnegative().optional(),
  canRetry:z.boolean().optional(),
  verifiedRelease:z.uuid().optional(),
  progress:z.object({total:z.int().min(1).max(40),verified:z.int().min(0).max(40)}).optional(),
  retryAt:z.int().positive().optional(),
  waitingSince:z.int().positive().optional(),
  followUp:z.object({id:z.uuid(),prompt,stage:z.enum(['waiting','comparing','confirm']),reason:z.string().max(400).optional()}).optional(),
  repairable:z.boolean().optional(),
  activityId:z.uuid().optional(),
  canDefer:z.boolean().optional(),
  backup:z.object({status:z.enum(['stored','pending','delayed']),at:z.int().positive().optional(),revision:z.int().nonnegative().optional()}).optional(),
  repository:z.enum(['blocked','synced','pending','retrying']).optional(),
  calls:z.number().int().nonnegative().optional(),
  inference:z.object({seconds:z.int().nonnegative(),receiving:z.boolean()}).optional(),
  // Older drafts can carry a retired provider's reason. Keep their paused state readable.
  pauseReason:z.enum(['count_unavailable','credits','limit','billing','reconcile','access','stalled','quota','provider','capacity','review','missing_input','timeout','first_response_timeout','stream_idle','upstream_timeout','runner_timeout','stream_interrupted','runner_interrupted','catalog_timeout']).optional().catch(undefined),
  agent:z.enum(agentIds).optional(),
  revision:z.number().int().nonnegative().optional(), selected:z.uuid().optional(),versions:z.array(artifactVersion).max(6).optional(),
  build:z.object({phase:z.enum(['building','checking','ready','failed']),detail:text(240),revision:z.number()}).optional(),
  inspection:z.object({rid:z.uuid().optional(),width:z.number(),path:text(320),errors:z.number(),actions:z.number(),overflow:z.boolean()}).optional(),
  server:z.object({expires:z.number(),revision:z.number()}).optional(),
  state: z.enum(['idle','queued','running','paused','failed']), model: automationModelId,
  steps: z.array(step).max(100),
  permissions: z.array(z.object({ id: z.string().regex(permissionIdPattern), tool: text(130), scope: z.array(text(400)).max(8) })).max(20),
  preview: z.string().max(500).optional(), error: text(300).optional(), retryPrompt:prompt.optional(),
});
export type AutomationSnapshot = z.infer<typeof automationSnapshot>;

// A later quota refusal is independent of a completed review. Never infer a
// successful review from a screenshot, a ready build or a matching title.
export function publicationIssue(s:AutomationSnapshot,rid:string,requireReview:boolean){
  if(s.followUp)return 'Traitez la demande en attente avant de publier.';
  const version=s.versions?.find(v=>v.rid===rid);
  if(!version||s.selected!==rid||s.revision!==version.revision)return 'Les fichiers ont changé ou aucun aperçu à jour n’est disponible.';
  const quota=s.state==='paused'&&s.pauseReason==='quota'&&s.calls===0&&s.verifiedRelease===rid;
  if(s.state!=='idle'&&!quota)return s.pauseReason==='quota'
    ? 'La dernière demande IA a atteint sa limite. Une validation complète de cette version est nécessaire.'
    : 'Le travail sur ce brouillon n’est pas terminé.';
  if(s.build?.phase!=='ready'||s.build.revision!==version.revision)return 'La compilation de cette version doit être terminée.';
  if(requireReview&&s.verifiedRelease!==rid)return 'Une revue complète de cet export est nécessaire avant publication.';
  if((requireReview||quota)&&(s.review?.decision!=='verified'||s.review.revision!==version.revision||!s.review.checks||
    (s.progress&&s.progress.verified!==s.progress.total)))return 'La revue de cette version est incomplète.';
  if(![390,1440].every(width=>version.checks?.some(v=>v.width===width&&!v.overflow&&v.h1===1&&v.title.trim()&&v.lang.trim())))return 'La version doit réussir les contrôles sur téléphone et ordinateur.';
}
export const automationReceipt = z.object({ accepted: z.literal(true) });
export const retryCompilation=z.strictObject({revision:z.number().int().nonnegative(),directory:z.string().max(120).regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/),script:z.string().min(1).max(220)});
export type RetryCompilation=z.infer<typeof retryCompilation>;
