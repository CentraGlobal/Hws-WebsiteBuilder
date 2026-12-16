import type { Locale } from './document';

export type ReviewIssue = { id: string; severity: 'blocker' | 'note'; text: string; page?: string; lang?: Locale; section?: string };
export type ReleaseReview = { revision: number; pageCount: number; localeCount: number; imageCount: number; issues: ReviewIssue[] };
export const maxPublicImages = 12;
