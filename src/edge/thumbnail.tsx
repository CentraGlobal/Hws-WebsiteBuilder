import { renderToStaticMarkup } from 'react-dom/server';
import type { Site } from '../site/document';
import { SiteView } from '../site/view';

// Static, inert crop of the saved homepage. There is no draft data or link target in the frame.
export function renderThumbnail(site: Site, imageUrl: (id: string) => string) {
  return '<!doctype html>' + renderToStaticMarkup(<html lang="fr"><head>
    <meta charSet="utf-8"/><meta httpEquiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'"/>
    <meta name="robots" content="noindex, nofollow"/><link rel="stylesheet" href="/_hws/site.css"/>
  </head><body className="public-site project-thumbnail"><SiteView site={site} page={site.pages[0]} lang="fr" base="" imageUrl={imageUrl} thumbnail/></body></html>);
}
