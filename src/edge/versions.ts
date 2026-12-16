/// <reference types="@cloudflare/workers-types" />
import type { Draft, Site } from '../site/document';
import { versionLimit, type Version } from '../site/versions';
import { HttpError } from './http';

const index = 'draft-versions:v1';
const snapshot = (revision: number) => `draft-versions:document:${revision}`;
type Store = DurableObjectStorage['kv'];

export const getVersions = (store: Store, current: Draft) => store.get<Version[]>(index) ?? [{ revision: current.revision, savedAt: store.get<string>('updated-at') ?? null }];

// Call inside the same SQLite transaction as the draft revision check.
export function saveVersion(store: Store, current: Draft, document: Site, restoredFrom?: number, files = current.files): Draft {
  const savedAt = new Date().toISOString();
  const saved: Draft = { revision: current.revision + 1, document, ...(files ? { files } : {}) };
  const entries = getVersions(store, current);
  const next = [{ revision: saved.revision, savedAt, restoredFrom }, ...entries];
  store.put(snapshot(current.revision), { document: current.document, files: current.files });
  for (const old of next.slice(versionLimit)) store.delete(snapshot(old.revision));
  store.put(index, next.slice(0, versionLimit));
  store.put('draft', saved);
  store.put('updated-at', savedAt);
  return saved;
}

export function restoreVersion(store: Store, current: Draft, from: number): Draft {
  if (from === current.revision || !getVersions(store, current).some(entry => entry.revision === from)) throw new HttpError(404, 'Cette version n’est pas disponible.');
  const original = store.get<Site | Pick<Draft, 'document' | 'files'>>(snapshot(from));
  if (!original) throw new HttpError(404, 'Cette version n’est pas disponible.');
  return 'document' in original ? saveVersion(store, current, original.document, from, original.files ?? {}) : saveVersion(store, current, original, from, {});
}
