import type { z } from 'zod';
import { sectionKinds } from '../site/document';
import { rootSource } from '../site/files';

/** Format a safe diagnostic for the exact generated location; do not echo provider content or IDs. */
export function siteValidationMessage(issue: z.core.$ZodIssue | undefined, fileForPage: (index: number) => string = () => rootSource) {
  const path = issue?.path ?? [];
  const page = path[0] === 'pages' && typeof path[1] === 'number' ? path[1] : undefined;
  const section = typeof page === 'number' && (path[2] === 'sections' || path[2] === 'blocks') && typeof path[3] === 'number' ? path[3] : undefined;
  const file = page === undefined ? rootSource : fileForPage(page);
  const location = [file, ...(page === undefined ? [] : [`page ${page + 1}`]), ...(section === undefined ? [] : [`section ${section + 1}`])].join(' · ');
  if (section !== undefined && path[4] === 'kind') return `${location} : type de section non pris en charge. Types admis : ${sectionKinds.join(', ')}. Le brouillon est intact.`;
  if (issue?.code === 'custom') return `${location} : ${issue.message} Le brouillon est intact.`;
  return `${location} : format du site invalide. Vérifiez les champs obligatoires des deux langues et les types de sections. Le brouillon est intact.`;
}
