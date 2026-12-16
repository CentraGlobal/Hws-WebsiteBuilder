import { z } from 'zod';
import type { NewProject } from './projects';

export const locales = ['fr', 'en'] as const;
export type Locale = typeof locales[number];
export const fields = ['eyebrow', 'heading', 'body', 'alt'] as const;
export type Field = typeof fields[number];
export const limits = { eyebrow: 60, heading: 100, body: 1200, alt: 160 } as const;
export const mediaId = z.uuid();
export const imageTypes = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const maxImageBytes = 5 * 1024 * 1024;
export const palettes = ['forest', 'clay', 'ink', 'night', 'sand', 'terracotta'] as const;
export const typographyProfiles = ['editorial', 'modern', 'magazine'] as const;
export const sectionKinds = ['hero', 'story', 'image', 'cards', 'faq', 'callout'] as const;
export const sectionAlignments = ['left', 'center', 'image-left', 'cover'] as const;
export const siteLimits = { pages: 8, sections: 16, entries: 6 } as const;
const palette = z.enum(palettes);
const art = z.enum(['fern', 'dunes']);
const copy = z.strictObject({
  eyebrow: z.string().max(limits.eyebrow), heading: z.string().trim().min(1).max(limits.heading),
  body: z.string().max(limits.body), alt: z.string().max(limits.alt),
});
const linkTarget = z.union([
  z.strictObject({ type: z.literal('page'), id: z.uuid() }),
  z.strictObject({ type: z.literal('section'), id: z.uuid() }),
  z.strictObject({ type: z.literal('external'), url: z.string().trim().max(512).refine(value => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password;
    } catch { return false; }
  }, 'Utilisez une adresse HTTPS valide.') }),
]);
const buttonSchema = z.strictObject({ fr: z.string().trim().min(1).max(52), en: z.string().trim().min(1).max(52), target: linkTarget });
const entryCopy = z.strictObject({ title: z.string().trim().min(1).max(80), text: z.string().max(550), alt: z.string().max(limits.alt).optional() });
const sectionEntry = z.strictObject({ id: z.uuid(), fr: entryCopy, en: entryCopy, image: mediaId.optional(), action: buttonSchema.optional() });
const sectionSchema = z.strictObject({
  id: z.uuid(), kind: z.enum(sectionKinds),
  fr: copy, en: copy, image: mediaId.nullable(),
  alignment: z.enum(sectionAlignments).optional(),
  anchor: z.string().max(48).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  menu: z.strictObject({ fr: z.string().trim().min(1).max(48), en: z.string().trim().min(1).max(48) }).optional(),
  action: buttonSchema.optional(),
  entries: z.array(sectionEntry).min(1).max(siteLimits.entries).optional(),
});
const slug = z.string().max(48).regex(/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/);
const localizedPage = z.strictObject({ name: z.string().trim().min(1).max(48), slug });
const pageSchema = z.strictObject({
  id: z.uuid(), fr: localizedPage, en: localizedPage, sections: z.array(sectionSchema).min(1).max(siteLimits.sections),
});
export const chromeLayouts = ['split', 'center'] as const;
export const chromeSurfaces = ['page', 'accent'] as const;
const chromeRegionSchema = z.strictObject({
  fr: z.string().max(160), en: z.string().max(160),
  layout: z.enum(chromeLayouts).optional(), surface: z.enum(chromeSurfaces).optional(),
});
export const siteSchema = z.strictObject({
  version: z.literal(1), name: z.string().trim().min(1).max(48), theme: palette, art: art.nullable(),
  brief: z.string().trim().max(650).optional(),
  typography: z.enum(typographyProfiles).optional(), density: z.enum(['compact', 'normal', 'spacious']).optional(),
  chrome: z.strictObject({ header: chromeRegionSchema.optional(), footer: chromeRegionSchema.optional(), logo: mediaId.optional() }).optional(),
  pages: z.array(pageSchema).min(1).max(siteLimits.pages),
}).superRefine(({ pages }, ctx) => {
  const ids = new Set<string>();
  const slugs = { fr: new Set<string>(), en: new Set<string>() };
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  for (const [i, page] of pages.entries()) {
    for (const lang of locales) {
      const path = page[lang].slug;
      if ((i === 0) !== (path === '') || slugs[lang].has(path)) issue('Les adresses de page doivent être uniques.');
      slugs[lang].add(path);
    }
    if (ids.has(page.id)) issue('Identifiant de page dupliqué.');
    ids.add(page.id);
    if (page.sections[0]?.kind !== 'hero' || page.sections.slice(1).some(s => s.kind === 'hero')) issue('Chaque page commence par un seul bloc d’introduction.');
    const anchors = new Set<string>();
    const checkTarget = (target: z.infer<typeof linkTarget> | undefined) => {
      if (target?.type === 'page' && !pages.some(item => item.id === target.id)) issue('Le bouton doit pointer vers une page existante.');
      if (target?.type === 'section' && !page.sections.some(item => item.id === target.id && item.anchor)) issue('Le bouton doit pointer vers une ancre de cette page.');
    };
    for (const section of page.sections) {
      if (ids.has(section.id)) issue('Identifiant de bloc dupliqué.');
      ids.add(section.id);
      const listed = section.kind === 'cards' || section.kind === 'faq';
      if (listed !== !!section.entries) issue('Les cartes et questions doivent appartenir au bon type de section.');
      if (section.menu && !section.anchor) issue('Un volet de navigation doit avoir une ancre.');
      if (section.anchor) {
        if (anchors.has(section.anchor)) issue('Les ancres d’une page doivent être uniques.');
        anchors.add(section.anchor);
      }
      for (const item of section.entries ?? []) {
        if (ids.has(item.id)) issue('Identifiant de contenu dupliqué.');
        ids.add(item.id);
        if (section.kind !== 'cards' && (item.image || item.action)) issue('Seules les cartes acceptent une image ou un lien.');
        checkTarget(item.action?.target);
      }
      checkTarget(section.action?.target);
    }
  }
});
export type Site = z.infer<typeof siteSchema>;
export type Page = z.infer<typeof pageSchema>;
export type Section = z.infer<typeof sectionSchema>;
export type SectionEntry = z.infer<typeof sectionEntry>;
export type PageCopy = z.infer<typeof copy>;
export type Draft = { document: Site; revision: number; files?: Record<string, string> };
export type SiteAction = NonNullable<Section['action']>;

export const sectionFragment = (anchor: string) => `volet-${anchor}`;
export const sectionImages = (node: Section) => [node.image, ...(node.entries ?? []).map(entry => entry.image)].filter((id): id is string => !!id);
export const documentImages = (site: Site) => new Set([...(site.chrome?.logo ? [site.chrome.logo] : []), ...site.pages.flatMap(page => page.sections.flatMap(sectionImages))]);

export function removeActions(node: Section, matches: (target: SiteAction['target']) => boolean): Section {
  return { ...node, ...(node.action && matches(node.action.target) ? { action: undefined } : {}),
    ...(node.entries ? { entries: node.entries.map(entry => entry.action && matches(entry.action.target) ? { ...entry, action: undefined } : entry) } : {}) };
}

export function section(kind: Section['kind'], fr: [string, string, string], en: [string, string, string]): Section {
  return { id: crypto.randomUUID(), kind, image: null,
    fr: { eyebrow: fr[0], heading: fr[1], body: fr[2], alt: '' },
    en: { eyebrow: en[0], heading: en[1], body: en[2], alt: '' } };
}

export function sectionEntryFor(kind: 'cards' | 'faq', number: number): SectionEntry {
  return { id: crypto.randomUUID(), fr: { title: kind === 'faq' ? `Question ${number}` : `Carte ${number}`, text: '' }, en: { title: kind === 'faq' ? `Question ${number}` : `Card ${number}`, text: '' } };
}

export function librarySection(kind: Exclude<Section['kind'], 'hero'>): Section {
  const titles = { story: ['Nouvelle section', 'New section'], image: ['Nouvelle section', 'New section'], cards: ['Points clés', 'Key points'], faq: ['Questions fréquentes', 'Frequently asked questions'], callout: ['Et ensuite ?', 'What’s next?'] } as const;
  const item = section(kind, ['', titles[kind][0], ''], ['', titles[kind][1], '']);
  if (kind === 'cards' || kind === 'faq') item.entries = [sectionEntryFor(kind, 1), sectionEntryFor(kind, 2)];
  if (kind === 'callout') item.alignment = 'center';
  return item;
}

export function makeSlug(name: string) {
  return name.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-|-$/g, '');
}

export function startSite({ name, layout, brief }: NewProject): Site {
  const home: Page = { id: crypto.randomUUID(), fr: { name: 'Accueil', slug: '' }, en: { name: 'Home', slug: '' },
    sections: [section('hero', ['', name, ''], ['', name, ''])] };
  if (layout === 'business' || layout === 'portfolio') home.sections.push(layout === 'business'
    ? section('story', ['', 'Nos services', ''], ['', 'Our services', ''])
    : section('image', ['', 'Projets sélectionnés', ''], ['', 'Selected work', '']));
  const pages = [home];
  if (layout === 'business') pages.push({ id: crypto.randomUUID(), fr: { name: 'Contact', slug: 'contact' }, en: { name: 'Contact', slug: 'contact' },
    sections: [section('hero', ['', 'Contact', ''], ['', 'Contact', ''])] });
  const document: Site = { version: 1, name, theme: 'ink', art: null, pages, ...(brief ? { brief } : {}) };
  const add = (nameFr: string, nameEn: string, slugFr: string, slugEn: string) => {
    const item: Page = { id: crypto.randomUUID(), fr: { name: nameFr, slug: slugFr }, en: { name: nameEn, slug: slugEn }, sections: [section('hero', ['', nameFr, ''], ['', nameEn, ''])] };
    pages.push(item); return item;
  };
  if (layout === 'editorial' || layout === 'hospitality') {
    const hospitality = layout === 'hospitality';
    document.theme = hospitality ? 'sand' : 'night';
    document.typography = hospitality ? 'editorial' : 'modern';
    document.density = 'spacious';
    const feature = hospitality ? add('Le lieu', 'The place', 'le-lieu', 'the-place') : add('Le journal', 'Journal', 'le-journal', 'journal');
    add('Contact', 'Contact', 'contact', 'contact');
    const hero = home.sections[0];
    hero.fr.eyebrow = hospitality ? 'DÉCOUVRIR' : 'ÉDITION';
    hero.en.eyebrow = hospitality ? 'DISCOVER' : 'EDITION';
    hero.alignment = hospitality ? 'center' : 'left';
    hero.action = { fr: feature.fr.name, en: feature.en.name, target: { type: 'page', id: feature.id } };
    home.sections.push(section('story', ['', hospitality ? 'Un lieu à découvrir' : 'À la une', ''], ['', hospitality ? 'A place to discover' : 'Featured', '']));
  }
  return document;
}
export function pagePath(base: string, page: Page, lang: Locale) {
  return `${base}/${lang}/${page[lang].slug ? `${page[lang].slug}/` : ''}`;
}
