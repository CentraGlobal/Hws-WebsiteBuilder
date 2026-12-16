import { z } from 'zod';
import { locales, palettes, sectionKinds, siteLimits, siteSchema, typographyProfiles, type Site } from './document';
import { modelId } from './projects';

const copy = z.strictObject({ eyebrow: z.string().max(60), heading: z.string().trim().min(1).max(100), body: z.string().max(1200) });
const entry = z.strictObject({ title: z.string().trim().min(1).max(80), text: z.string().max(550) });
const route = z.strictObject({ name: z.string().trim().min(1).max(48), slug: z.string().max(48).regex(/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/) });
const key = z.string().max(40).regex(/^[a-z0-9-]+$/);
const block = z.strictObject({
  kind: z.enum(sectionKinds), fr: copy, en: copy,
  align: z.enum(['left','center','image-left','cover']).optional(),
  anchor: key.optional(), menu: z.strictObject({ fr: z.string().trim().min(1).max(48), en: z.string().trim().min(1).max(48) }).optional(),
  action: z.strictObject({ target: key.optional(), section: key.optional(), fr: z.string().trim().min(1).max(52), en: z.string().trim().min(1).max(52) })
    .refine(item => !!item.target !== !!item.section, 'Le bouton cible une page ou un volet, pas les deux.').optional(),
  entries: z.array(z.strictObject({ fr: entry, en: entry })).min(1).max(siteLimits.entries).optional(),
});
export const modelWebsite = z.strictObject({
  theme: z.enum(palettes), typography: z.enum(typographyProfiles), density: z.enum(['compact','normal','spacious']),
  pages: z.array(z.strictObject({ key, fr: route, en: route, blocks: z.array(block).min(1).max(siteLimits.sections) })).min(1).max(siteLimits.pages),
});

export function parseModelJSON(raw: string): unknown {
  const text = raw.trim();
  const fenced = text.match(/^```(?:json)?\s+([\s\S]+?)\s*```$/i);
  return JSON.parse(fenced ? fenced[1] : text);
}

/** Compile a declarative model output. Keys never become storage paths or executable code. */
export function compileWebsite(value: unknown, name: string): Site {
  const plan = modelWebsite.parse(value);
  const keys = new Map<string, string>();
  for (const page of plan.pages) {
    if (keys.has(page.key)) throw new Error('Clés de pages dupliquées.');
    keys.set(page.key, crypto.randomUUID());
  }
  const pages = plan.pages.map(page => {
    const ids = page.blocks.map(() => crypto.randomUUID());
    const anchors = new Map(page.blocks.flatMap((item, index) => item.anchor ? [[item.anchor, ids[index]] as const] : []));
    return {
    id: keys.get(page.key)!, fr: page.fr, en: page.en,
    sections: page.blocks.map((item, index) => {
      const target = item.action?.target ? keys.get(item.action.target) : item.action?.section ? anchors.get(item.action.section) : undefined;
      if (item.action && !target) throw new Error(item.action.section ? 'Lien interne généré vers un volet inconnu.' : 'Lien interne généré vers une page inconnue.');
      return {
        id: ids[index], kind: item.kind, fr: { ...item.fr, alt: '' }, en: { ...item.en, alt: '' }, image: null,
        alignment: item.align, anchor: item.anchor, menu: item.menu,
        ...(item.entries ? { entries: item.entries.map(entry => ({ id: crypto.randomUUID(), ...entry })) } : {}),
        ...(item.action && target ? { action: { target: { type: item.action.section ? 'section' as const : 'page' as const, id: target }, fr: item.action.fr, en: item.action.en } } : {}),
      };
    }),
    };
  });
  return siteSchema.parse({ version: 1, name, theme: plan.theme, typography: plan.typography, density: plan.density, art: null, pages });
}

export const visionRequest = z.strictObject({
  revision: z.number().int().nonnegative(), page: z.uuid(), lang: z.enum(locales),
  sections: z.array(z.uuid()).min(1).max(6).refine(ids => new Set(ids).size === ids.length),
  model: modelId, prompt: z.string().trim().min(3).max(1800),
  image: z.string().max(690_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/),
});
