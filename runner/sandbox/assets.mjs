// Shared between the unprivileged browser container and the artifact service.
const types = new Map(Object.entries({
  html:'text/html',htm:'text/html',css:'text/css',js:'text/javascript',mjs:'text/javascript',json:'application/json',
  webmanifest:'application/manifest+json',svg:'image/svg+xml',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',
  webp:'image/webp',avif:'image/avif',ico:'image/x-icon',gif:'image/gif',txt:'text/plain',xml:'application/xml',
  woff2:'font/woff2',woff:'font/woff',ttf:'font/ttf',pdf:'application/pdf',mp4:'video/mp4',webm:'video/webm',
}));
export function mime(path) { return types.get(path.split('.').at(-1).toLowerCase()); }
export function assetPath(path) {
  return typeof path==='string' && path.length<=380 && !/[\\%?#\u0000-\u001f\u007f]/.test(path) &&
    path.split('/').every(part=>part && !part.startsWith('.') && part!=='node_modules') && !!mime(path);
}
export function resolveAsset(files,pathname) {
  let name;
  try { name=decodeURIComponent(pathname.slice(1)); } catch {return;}
  const candidates=!name || name.endsWith('/') ? [name+'index.html'] : [name,name+'.html',name+'/index.html'];
  return candidates.find(path=>assetPath(path) && files.has(path));
}
