import { z } from 'zod';

export const rootSource = 'site.json';
export const pageSource = (id: string) => `pages/${id}.json`;
export const maxSource = 96_000;
export const filePath = z.string().max(160).refine(path => path.split('/').length <= 8 && path.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,47}$/.test(part) && !['__proto__', 'constructor', 'prototype', 'node_modules'].includes(part.toLowerCase())), 'Chemin de fichier invalide.');
export const fileEdit = z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('write'), path: filePath, text: z.string().max(maxSource) }), z.strictObject({ kind: z.literal('delete'), path: filePath })]);
export const fileEdits = z.array(fileEdit).min(1).max(6);
export type FileEdit = z.infer<typeof fileEdit>;
export type FileEntry = { path: string; label: string; managed: boolean; size: number };
export type FileChange = { path: string; before: string | null; after: string | null; affectsSite: boolean };
export type FileProposal = { id: string; title: string; revision: number; createdAt: string; changes: FileChange[]; status: 'review' | 'applied' | 'discarded'; appliedRevision?: number };
export type FileExport = { revision: number; files: { path: string; text: string }[]; pages: { path: string; text: string }[]; images: { id: string; path: string; size: number }[]; illustration: string | null };
export const agentRequest = z.strictObject({ revision: z.number().int().nonnegative(), prompt: z.string().trim().min(3).max(1800), model: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/), targets: z.array(filePath).min(1).max(6), createOnly: z.boolean() });
