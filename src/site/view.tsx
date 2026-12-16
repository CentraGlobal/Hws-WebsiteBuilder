import type { Locale, Page, Section, Site, SiteAction } from './document';
import type { ImageProfile } from './media';
import { pagePath, sectionFragment } from './document';

export const artPath = (art: NonNullable<Site['art']>) => `/_hws/${art}.svg`;
export const labels = { hero: 'Introduction', story: 'Texte', image: 'Image et texte', cards: 'Cartes', faq: 'FAQ', callout: 'Bannière' } as const;

export function Attribution() {
  return <span>Developed by <a href="https://www.hospitalitywebservices.com/" target="_blank" rel="noopener noreferrer">HWS</a></span>;
}

export function SiteView({ site, page, lang, base, imageUrl, getImageProfile, onSelect, onPage, selected, thumbnail }: {
  site: Site; page: Page; lang: Locale; base: string; imageUrl: (id: string) => string;
  getImageProfile?: (id: string) => ImageProfile | undefined;
  onSelect?: (section: Section) => void; onPage?: (id: string, lang: Locale) => void; selected?: string; thumbnail?: boolean;
}) {
  const alternate = lang === 'fr' ? 'en' : 'fr';
  const navLink = (item: Page, locale: Locale, label: string) => thumbnail ? <span className="site-nav-label">{label}</span> : onPage
    ? <button type="button" onClick={() => onPage(item.id, locale)}>{label}</button>
    : <a aria-current={item.id === page.id && lang === locale ? 'page' : undefined} href={pagePath(base, item, locale)} hrefLang={locale}
      data-site-locale={locale !== lang ? '' : undefined}>{label}</a>;
  const chapters = page.sections.filter(item => item.menu && item.anchor);
  const action = (item: SiteAction | undefined, className = 'site-action') => {
    if (!item) return null;
    const target = item.target;
    const linkedPage = target.type === 'page' ? site.pages.find(p => p.id === target.id) : undefined;
    const anchor = target.type === 'section' ? page.sections.find(s => s.id === target.id)?.anchor : undefined;
    const href = linkedPage ? pagePath(base, linkedPage, lang) : anchor ? `#${sectionFragment(anchor)}` : target.type === 'external' ? target.url : undefined;
    if (!href) return null;
    return onSelect || thumbnail ? <span className={className} aria-hidden="true">{item[lang]}</span>
      : onPage && linkedPage ? <button type="button" className={className} onClick={() => onPage(linkedPage.id, lang)}>{item[lang]}</button>
        : <a className={className} href={href}>{item[lang]}</a>;
  };
  const picture = (src: string, id: string | null, alt: string, className: string, sizes: string, urgent = false) => {
    const profile = id ? getImageProfile?.(id) : undefined;
    const srcSet = profile?.variants.length ? [...profile.variants.map(width => `${src}/${width} ${width}w`), `${src} ${profile.width}w`].join(', ') : undefined;
    return <img className={className} width={profile?.width ?? 720} height={profile?.height ?? 840} src={src} srcSet={srcSet}
      sizes={srcSet ? sizes : undefined} alt={alt} loading={urgent ? 'eager' : 'lazy'} fetchPriority={urgent ? 'high' : 'auto'} decoding="async"/>;
  };
  const localized = lang === 'fr';
  return <article className="site-view" data-theme={site.theme} data-typography={site.typography ?? 'editorial'} data-density={site.density ?? 'normal'} data-chapters={chapters.length ? '' : undefined} lang={lang}>
    <header className="site-header" data-capture-chrome={onPage ? 'header' : undefined} data-layout={site.chrome?.header?.layout} data-surface={site.chrome?.header?.surface}>
      <div className="site-header-identity">{site.chrome?.logo ? <img className="site-logo" src={imageUrl(site.chrome.logo)} alt={site.name} decoding="async"/>
        : <span className="site-brand"><span aria-hidden="true">✳</span> {site.name}</span>}
        {site.chrome?.header?.[lang] && <p className="site-chrome-note">{site.chrome.header[lang]}</p>}</div>
      <nav aria-label={localized ? 'Navigation du site' : 'Site navigation'}>
        {(!chapters.length || site.pages.length > 1) && site.pages.map(item => <span key={item.id}>{navLink(item, lang, item[lang].name)}</span>)}
        <span>{navLink(page, alternate, alternate.toUpperCase())}</span>
        {!thumbnail && !!chapters.length && <details className="site-menu" data-site-menu>
          <summary><span className="site-menu-icon" aria-hidden="true"/><span className="site-visually-hidden">Menu</span></summary>
          <ul className="site-menu-list">{chapters.map(item => <li key={item.id}><a href={`#${sectionFragment(item.anchor!)}`}>{item.menu![lang]}</a></li>)}</ul>
        </details>}
      </nav>
    </header>
    {(thumbnail ? page.sections.slice(0, 1) : page.sections).map((node, i) => {
      const text = node[lang];
      const Heading = i === 0 ? 'h1' : 'h2';
      const image = node.image ? imageUrl(node.image) : site.art && (node.kind === 'hero' || node.kind === 'image') ? artPath(site.art) : undefined;
      const sizes = node.alignment === 'cover' ? '100vw' : node.alignment === 'center' ? '(max-width: 885px) 88vw, 780px' : '(max-width: 430px) 88vw, 43vw';
      return <section key={node.id} id={node.anchor ? sectionFragment(node.anchor) : undefined} tabIndex={node.anchor ? -1 : undefined}
        data-section-id={onPage ? node.id : undefined} className={`site-section site-${node.kind}${image ? ' has-art' : ''}${selected === node.id ? ' is-selected' : ''}`} data-alignment={node.alignment ?? 'left'}>
        <div className="site-copy">
          {text.eyebrow && <p className="site-eyebrow">{text.eyebrow}</p>}
          <Heading>{text.heading}</Heading>
          {text.body && <p className="site-body">{text.body}</p>}
          {node.alignment !== 'cover' && action(node.action)}
        </div>
        {node.alignment === 'cover' && node.action && <div className="site-cover-action">{action(node.action)}</div>}
        {image && picture(image, node.image, node.image ? text.alt : '', 'site-art', sizes, i === 0)}
        {node.kind === 'cards' && node.entries && <div className="site-card-grid">{node.entries.map(entry => <div className={`site-card${entry.image ? ' site-card-photo' : ''}`} key={entry.id}>
          {entry.image && <div className="site-card-frame">{picture(imageUrl(entry.image), entry.image, entry[lang].alt ?? '', 'site-card-art', '(max-width: 520px) 88vw, (max-width: 900px) 42vw, 28vw')}</div>}
          <h3>{entry[lang].title}</h3>{entry[lang].text && <p>{entry[lang].text}</p>}{action(entry.action, 'site-card-link')}
        </div>)}</div>}
        {node.kind === 'faq' && node.entries && <div className="site-questions">{node.entries.map(entry => <details key={entry.id}><summary>{entry[lang].title}</summary>{entry[lang].text && <p>{entry[lang].text}</p>}</details>)}</div>}
        {onSelect && <button type="button" className="select-outline" aria-label={`Sélectionner « ${text.heading} »`}
          aria-pressed={selected === node.id} onClick={() => onSelect(node)}><span>{labels[node.kind]}</span></button>}
      </section>;
    })}
    {!thumbnail && <footer className="site-footer" data-capture-chrome={onPage ? 'footer' : undefined} data-layout={site.chrome?.footer?.layout} data-surface={site.chrome?.footer?.surface}>
      {site.chrome?.footer?.[lang] && <p className="site-chrome-note">{site.chrome.footer[lang]}</p>}
      <Attribution />{!onPage && <button type="button" data-hws-preferences>{lang === 'fr' ? 'Préférences cookies' : 'Cookie preferences'}</button>}
    </footer>}
  </article>;
}
