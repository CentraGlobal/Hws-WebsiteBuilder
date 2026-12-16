import type { projectApi } from './api';
import { staticSiteAssets } from '../site/static-assets';

export async function downloadProject(api: ReturnType<typeof projectApi>) {
  const exported = await api.exportFiles();
  const { zip, strToU8 } = await import('fflate');
  const source: Record<string, Uint8Array> = Object.fromEntries([
    ...exported.files.map(item => [`sources/${item.path}`, strToU8(item.text)] as const),
    ...exported.pages.map(item => [`site/${item.path}`, strToU8(item.text)] as const),
  ]);
  source['site/index.html'] = strToU8('<!doctype html><html lang="fr"><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=/fr/"><title>Accueil</title><a href="/fr/">Ouvrir le site</a></html>');
  source['site/robots.txt'] = strToU8('User-agent: *\nDisallow: /\n');
  source['LIRE-MOI.txt'] = strToU8('sources/ contient les fichiers versionnés HWS. Le rendu provient de site.json ; les fichiers auxiliaires ne sont pas exécutés par HWS.\nsite/ est une sortie HTML autonome à servir à la racine d’un serveur statique — depuis ce dossier : python3 -m http.server 8000 ; ouvrir http://localhost:8000/.\n');
  const assets = [...staticSiteAssets, ...(exported.illustration ? [`${exported.illustration}.svg`] : [])];
  const queue = [...assets.map(file => ({ url: `/_hws/${file}`, path: `site/_hws/${file}`, size: 100_000 })), ...exported.images.map(item => ({ ...item, path: `site/${item.path}`, url: api.imageUrl(item.id) }))];
  for (let i = 0; i < queue.length; i += 4) await Promise.all(queue.slice(i, i + 4).map(async item => {
    const response = await fetch(item.url);
    if (!response.ok) throw new Error('Une ressource du projet n’a pas pu être téléchargée. Aucun ZIP incomplet n’a été créé.');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > item.size) throw new Error('Une ressource a changé pendant l’export. Réessayez.');
    source[item.path] = bytes;
  }));
  const data = await new Promise<Uint8Array>((resolve, reject) => zip(source, { level: 3 }, (error, buffer) => error ? reject(error) : resolve(buffer)));
  const url = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: 'application/zip' }));
  const a = document.createElement('a'); a.href = url; a.download = `hws-projet-r${exported.revision}.zip`;
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
