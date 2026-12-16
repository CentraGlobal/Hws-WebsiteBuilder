export type Publication = { release: string; revision: number; publishedAt: string; recent?: string[] };

type JobProgress = { state: 'queued' | 'running' };
type JobSuccess = { state: 'published'; publication: Publication };
type JobFailure = { state: 'failed'; error: string };
export type PublishJob = { id: string; revision: number; queuedAt: string } & (JobProgress | JobSuccess | JobFailure);
export const isPending = (job: PublishJob | null | undefined) => job?.state === 'queued' || job?.state === 'running';
