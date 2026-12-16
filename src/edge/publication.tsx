import { renderToStaticMarkup } from 'react-dom/server';
import type { Draft, Locale, Page, Site } from '../site/document';
import { documentImages, locales, pagePath } from '../site/document';
import { SiteView } from '../site/view';
import type { Publication } from '../site/publishing';
import type { ImageProfile } from '../site/media';
import { HttpError, sitePattern, tokenPattern } from './http';
import { maxPublicImages } from '../site/review';

export function inspectHtml(site: Site, page: Page, lang: Locale, imageUrl: (id: string) => string, base = '.', getImageProfile?: (id: string) => ImageProfile | undefined) {
  return '<!doctype html>\n' + renderToStaticMarkup(<html lang={lang}><head><meta charSet="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
    <meta name="robots" content="noindex, nofollow"/><title>{`${page[lang].name} — ${site.name}`}</title><link rel="stylesheet" href="/_hws/site.css"/>
    <script defer src="/_hws/consent.js"/>{page.sections.some(item => item.anchor) && <script defer src="/_hws/navigation.js"/>}</head><body className="public-site"><main><SiteView site={site} page={page} lang={lang} base={base} imageUrl={imageUrl} getImageProfile={getImageProfile}/></main><div data-hws-consent/></body></html>);
}

const prefix = (id: string) => `sites/${id}`;
const headKey = (id: string) => `${prefix(id)}/head.json`;
type StoredPublication = Publication & { offline?: true; invoiceAccount?: string };
export const draftMediaPrefix = (id: string) => `${prefix(id)}/draft-media/`;
export const draftMedia = (id: string, image: string) => `${draftMediaPrefix(id)}${image}`;
export const draftVariant = (id: string, image: string, width: number) => `${prefix(id)}/draft-variants/${image}/${width}`;
const releaseKey = (id: string, release: string) => `${prefix(id)}/releases/${release}`;
const htmlKey = (lang: string, slug: string) => `/${lang}/${slug ? `${slug}/` : ''}`;
const canonical = (origin: string, base: string, page: Page, lang: Locale) => origin + pagePath(base, page, lang);
const immutable = { 'Cache-Control': 'private, max-age=3600, immutable' };
const publicHeaders = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function renderPage(site: Site, page: Page, lang: Locale, origin: string, base: string, release: string, profiles: Map<string, ImageProfile>) {
  const hero = page.sections[0][lang];
  const title = `${page[lang].name} — ${site.name}`;
  const description = hero.body.trim().replace(/\s+/g, ' ').slice(0, 160) || hero.heading;
  return '<!doctype html>' + renderToStaticMarkup(<html lang={lang}>
    <head>
      <meta charSet="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{title}</title><meta name="description" content={description} />
      <meta name="robots" content="noindex, nofollow" />
      <meta property="og:title" content={title} /><meta property="og:description" content={description} />
      <meta property="og:url" content={canonical(origin, base, page, lang)} />
      <link rel="canonical" href={canonical(origin, base, page, lang)} />
      {locales.map(locale => <link key={locale} rel="alternate" hrefLang={locale} href={canonical(origin, base, page, locale)} />)}
      <link rel="alternate" hrefLang="x-default" href={canonical(origin, base, page, 'fr')} />
      <link rel="stylesheet" href="/_hws/site.css" /><script defer src="/_hws/consent.js" />{page.sections.some(item => item.anchor) && <script defer src="/_hws/navigation.js"/>}
    </head>
    <body className="public-site"><main><SiteView site={site} page={page} lang={lang} base={base} imageUrl={id => `${base}/_media/${release}/${id}`} getImageProfile={id => profiles.get(id)} /></main>
      <div data-hws-consent data-consent-key={base} />
    </body>
  </html>);
}

export async function publish(files: R2Bucket, drafts: R2Bucket, id: string, draft: Draft, origin: string, release: string, invoiceAccount?: string): Promise<Publication> {
  const head = await files.get(headKey(id));
  const previous = head && await head.json<StoredPublication>();
  const active = previous?.offline ? null : previous;
  if (active && active.revision >= draft.revision && active.invoiceAccount === invoiceAccount) return withoutAccount(active);
  if (active && active.revision > draft.revision) throw new HttpError(409, 'Une révision plus récente est déjà publiée.');
  const dir = releaseKey(id, release);
  const base = `/s/${id}`;
  const doc = draft.document;
  const images = documentImages(doc);
  if (images.size > maxPublicImages) throw new HttpError(422, `La limite est de ${maxPublicImages} images différentes par site publié.`);
  const profiles = new Map<string, ImageProfile>();
  for (const image of images) {
    const head = await drafts.head(draftMedia(id, image));
    if (!head) throw new HttpError(422, 'Une image de ce site est introuvable. Téléversez-la à nouveau.');
    if (head.customMetadata?.profile) profiles.set(image, JSON.parse(head.customMetadata.profile) as ImageProfile);
  }
  for (const image of images) {
    const source = await drafts.get(draftMedia(id, image));
    if (!source) throw new HttpError(422, 'Une image de ce site est introuvable. Téléversez-la à nouveau.');
    await files.put(`${dir}/media/${image}`, source.body, { httpMetadata: source.httpMetadata });
    for (const width of profiles.get(image)?.variants ?? []) {
      const variant = await drafts.get(draftVariant(id, image, width));
      if (!variant) throw new HttpError(422, 'Il manque une variante d’une image. Téléversez-la à nouveau.');
      await files.put(`${dir}/media/${image}/${width}`, variant.body, { httpMetadata: variant.httpMetadata });
    }
  }
  for (const page of doc.pages) {
    for (const lang of locales) {
      await files.put(`${dir}/pages${htmlKey(lang, page[lang].slug)}`, renderPage(doc, page, lang, origin, base, release, profiles));
    }
  }
  const urls = doc.pages.flatMap(page => locales.map(lang => `<url><loc>${canonical(origin, base, page, lang)}</loc>${locales.map(alt => `<xhtml:link rel="alternate" hreflang="${alt}" href="${canonical(origin, base, page, alt)}"/>`).join('')}</url>`));
  await files.put(`${dir}/sitemap.xml`, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls.join('')}</urlset>`);
  const result = { release, revision: draft.revision, publishedAt: new Date().toISOString(), recent: active ? [active.release, ...(active.recent ?? [])].slice(0, 5) : [] };
  const wrote = await files.put(headKey(id), JSON.stringify({ ...result, invoiceAccount }), { onlyIf: head ? { etagMatches: head.etag } : { etagDoesNotMatch: '*' } });
  if (wrote) return result;
  const latest = await currentPublication(files, id);
  if (latest && latest.revision >= draft.revision) return latest;
  throw new HttpError(409, 'Une publication est arrivée entre-temps. Réessayez.');
}

export async function currentPublication(files: R2Bucket, id: string) {
  const active = await (await files.get(headKey(id)))?.json<StoredPublication>();
  return active && !active.offline ? withoutAccount(active) : null;
}
function withoutAccount({ offline: _offline, invoiceAccount: _account, ...publicData }: StoredPublication): Publication { return publicData; }

export async function unpublish(files: R2Bucket, id: string) {
  const head = await files.get(headKey(id));
  if (!head) return;
  const publication = await head.json<StoredPublication>();
  if (publication.offline) return;
  const done = await files.put(headKey(id), JSON.stringify({ ...publication, offline: true }), { onlyIf: { etagMatches: head.etag } });
  if (!done) throw new HttpError(409, 'La version active a changé. Vérifiez l’état avant de réessayer.');
}

const imageRoute = new RegExp(`^/_media/(${tokenPattern})/(${tokenPattern})(?:/(480|960))?$`);
const siteRoute = new RegExp(`^${sitePattern}(/.*)?$`);
const pageRoute = /^\/(fr|en)\/(?:(?:[a-z0-9]+(?:-[a-z0-9]+)*)\/)?$/;

export async function renderPublished(request: Request, files: R2Bucket, authorize?: (account?: string) => Promise<boolean>): Promise<Response> {
  const url = new URL(request.url);
  const routing = url.pathname.match(siteRoute);
  const notFound = () => {
    const english = routing?.[2]?.startsWith('/en/') || routing?.[2] === '/en';
    return new Response(`<!doctype html><html lang="${english ? 'en' : 'fr'}"><meta charset="utf-8"><title>404</title><h1>${english ? 'Page not found' : 'Page introuvable'}</h1></html>`,
      { status: 404, headers: { ...publicHeaders, 'Content-Type': 'text/html; charset=utf-8' } });
  };
  if (!routing) return notFound();
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  const [, id, suffix = ''] = routing;
  const active = await (await files.get(headKey(id)))?.json<StoredPublication>();
  if (!active || active.offline || (authorize && !(await authorize(active.invoiceAccount)))) return notFound();
  const send = (body: BodyInit | null, headers: HeadersInit) => new Response(request.method === 'HEAD' ? null : body, { headers });
  const image = suffix.match(imageRoute);
  if (image) {
    // Object keys are release-scoped; staged releases are not served if they never became active.
    if (image[1] !== active.release && !active.recent?.includes(image[1])) return notFound();
    const item = await files.get(`${releaseKey(id, image[1])}/media/${image[2]}${image[3] ? `/${image[3]}` : ''}`);
    if (!item) return notFound();
    return send(item.body, { ...publicHeaders, ...immutable, 'Content-Type': item.httpMetadata?.contentType ?? 'application/octet-stream' });
  }
  const dir = releaseKey(id, active.release);
  if (!suffix || suffix === '/') return Response.redirect(`${url.origin}/s/${id}/fr/`, 308);
  if (suffix === '/robots.txt') return send('User-agent: *\nDisallow: /\n', { ...publicHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
  if (suffix === '/sitemap.xml') {
    const item = await files.get(`${dir}/sitemap.xml`);
    return item ? send(item.body, { ...publicHeaders, 'Content-Type': 'application/xml; charset=utf-8' }) : notFound();
  }
  const normalized = suffix.endsWith('/') ? suffix : `${suffix}/`;
  if (!pageRoute.test(normalized)) return notFound();
  const item = await files.get(`${dir}/pages${normalized}`);
  if (!item) return notFound();
  if (normalized !== suffix) { await item.body.cancel(); return Response.redirect(`${url.origin}/s/${id}${normalized}`, 308); }
  return send(item.body, { ...publicHeaders, 'Content-Type': 'text/html; charset=utf-8' });
}
