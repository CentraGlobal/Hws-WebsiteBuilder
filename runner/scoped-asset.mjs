import {Buffer} from 'node:buffer';
import {mime} from './sandbox/assets.mjs';

// Rebase the served copy, never the original export. In bundles, only rewrite
// local media actually present in this version, not application routes.
export function scopedAsset(bytes,type,prefix,files) {
  if(!prefix) return bytes;
  const media=text=>text.replace(/(["'`])\/(?!\/)([^"'`\\?#\r\n]{1,380}?)(?=[?#]|\1)/g,(match,quote,path)=>{
    let key;
    try {key=decodeURIComponent(path);}catch{return match;}
    return files.has(key)&&/^(image|video|font)\//.test(mime(key))?quote+prefix+path:match;
  });
  if(type==='text/javascript')return Buffer.from(media(bytes.toString('utf8')));
  if(type==='text/html') return Buffer.from(media(bytes.toString('utf8')
    .replace(/(\s(?:src|href|poster)\s*=\s*["'])\/(?!\/)/gi,`$1${prefix}`)));
  if(type==='text/css') return Buffer.from(bytes.toString('utf8').replace(/(url\(\s*["']?)\/(?!\/)/gi,`$1${prefix}`));
  return bytes;
}
