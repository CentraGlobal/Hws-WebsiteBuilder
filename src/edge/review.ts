/// <reference types="@cloudflare/workers-types" />
import { locales, sectionImages, type Draft } from '../site/document';
import { maxPublicImages, type ReleaseReview, type ReviewIssue } from '../site/review';
import { draftMedia } from './publication';

export async function reviewRelease(draft: Draft, bucket: R2Bucket, id: string): Promise<ReleaseReview> {
  const sites = new Map<string, { page: string; section: string }>();
  const logo = draft.document.chrome?.logo;
  if (logo) sites.set(logo, { page: draft.document.pages[0].id, section: draft.document.pages[0].sections[0].id });
  const issues: ReviewIssue[] = [];
  for (const page of draft.document.pages) {
    for (const item of page.sections) for (const image of sectionImages(item)) if (!sites.has(image)) sites.set(image, { page: page.id, section: item.id });
    const first = page.sections[0];
    for (const lang of locales) {
      if (!first[lang].body.trim()) issues.push({ id: `copy-${page.id}-${lang}`, severity: 'note', text: `${page[lang].name} · ${lang.toUpperCase()} : ajouter un texte d’introduction enrichirait cette page.`, page: page.id, lang, section: first.id });
    }
  }
  if (sites.size > maxPublicImages) issues.unshift({ id: 'image-volume', severity: 'blocker', text: `Retirez ${sites.size - maxPublicImages} image(s) : la limite est de ${maxPublicImages} images distinctes par publication.` });
  else {
    const entries = [...sites];
    for (let start = 0; start < entries.length; start += 4) {
      const checked = await Promise.all(entries.slice(start, start + 4).map(async ([image, target]) => (await bucket.head(draftMedia(id, image))) ? null : { id: `asset-${image}`, severity: 'blocker' as const, text: 'Une image utilisée est introuvable. Réimportez-la ou retirez-la de la section.', ...target }));
      for (const issue of checked) if (issue) issues.unshift(issue);
    }
  }
  return { revision: draft.revision, pageCount: draft.document.pages.length, localeCount: locales.length, imageCount: sites.size, issues };
}
