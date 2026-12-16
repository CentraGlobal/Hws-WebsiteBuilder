import { z } from 'zod';
import type { Publication, PublishJob } from './publishing';
import { hasPromptUrl, webChoice, webChoiceNeeded, type WebSource } from './web-reference';
import type { AutomationCard } from './automation';

export const layouts = ['blank', 'business', 'portfolio', 'editorial', 'hospitality'] as const;
export type Layout = typeof layouts[number];
export const createProject = z.strictObject({ name: z.string().trim().min(1).max(48), layout: z.enum(layouts), brief: z.string().trim().max(650).optional() });
export const modelId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Choisissez un modèle IA.');
export const createGeneratedProject = z.strictObject({ name: z.string().trim().min(1).max(48), model: modelId, prompt: z.string().trim().min(30, 'Décrivez votre site en au moins 30 caractères.').max(10_000), requestId: z.uuid(), web: webChoice.optional() })
  .refine(value => !hasPromptUrl(value.prompt) || !!value.web, webChoiceNeeded);
export type NewProject = z.infer<typeof createProject>;
export type GeneratedProject = z.infer<typeof createGeneratedProject>;
export type ProjectInput = NewProject | GeneratedProject;
export type BuildState = 'queued' | 'reading' | 'building' | 'validating' | 'ready' | 'failed';
export type BuildStatus = { state: BuildState; model: string; label: string; attempt: number; changedAt: number; error?: string; webSources?: WebSource[] };
export type ProjectSummary = { name: string; sitePath: string; revision: number; published: Publication | null; job: PublishJob | null; updatedAt: string; build?: BuildStatus | null };
export type ProjectCard = { id: string; archived: boolean; summary: ProjectSummary | null; automation?: AutomationCard; agentSite?: string };
