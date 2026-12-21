import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import ipaddr from 'ipaddr.js';
import { chromium } from 'playwright';
import {z} from 'zod';
import { publicPage } from '../src/site/web-reference.ts';

export function publicAddress(ip) {
  const addr=ipaddr.process(ip);
  return addr.kind()==='ipv4' && addr.range()==='unicast';
}

export class PageError extends Error {}
const resourceTypes=/^(?:text\/(?:html|javascript|css|plain)|application\/(?:javascript|json|x-javascript|font-woff)|font\/(?:woff2?|ttf|otf)|image\/(?:jpeg|webp|png|gif|avif|svg\+xml))$/i;
const staticTypes=new Map([
  ['stylesheet',/^text\/css$/],['script',/^(?:text\/javascript|application\/(?:x-)?javascript)$/],
  ['font',/^(?:font\/(?:woff2?|ttf|otf)|application\/font-woff)$/],['image',/^image\/(?:jpeg|webp|png|gif|avif|svg\+xml)$/],
]);
async function publicGet(url,signal,main) {
  signal.throwIfAborted();
  const addresses=await lookup(url.hostname,{all:true,family:4});
  if (!addresses.length || !addresses.every(({address})=>publicAddress(address))) throw new PageError('Adresse réseau non publique.');
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const req=get(url,{agent:false,family:4,autoSelectFamily:false,
      lookup:(_host,_options,done)=>done(null,addresses[0].address,4),
      headers:{Accept:main?'text/html':'*/*','Accept-Encoding':'identity','User-Agent':'HWS-Website-Agent/1.0'},
      signal},resolve);
    req.once('error',reject);
  });
}

// Manual redirects: each hop uses a new DNS check, pinned connection, no
// cookies or forwarded headers, and shares the original time budget.
export async function publicResource(target,signal,main=true,image=false,request=publicGet) {
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(12000)]);
  let url=publicPage(target);
  if(!url)throw new PageError('Adresse HTTPS invalide, privée ou paramétrée.');
  const seen=new Set();
  let response;
  while(true) {
    deadline.throwIfAborted();
    if(seen.has(url.href))throw new PageError('Boucle de redirection sur la source.');
    if(seen.size>=6)throw new PageError('La source dépasse cinq redirections.');
    seen.add(url.href);
    response=await request(url,deadline,main);
    if(![301,302,303,307,308].includes(response.statusCode))break;
    const location=response.headers.location;
    response.destroy();
    let next;
    try {if(location)next=publicPage(new URL(location,url).href);}catch{/* invalid location */}
    if(!next||(!main&&!image&&next.origin!==url.origin))throw new PageError('Redirection non autorisée. Utilisez l’adresse HTTPS publique finale.');
    url=next;
  }
  const type=(response.headers['content-type']??'').split(';')[0].trim().toLowerCase();
  if(response.statusCode!==200) {
    response.destroy();throw new PageError(`Page non exploitable (HTTP ${response.statusCode}). Vérifiez l’URL finale et les droits d’accès.`);
  }
  if(image?!['image/jpeg','image/png','image/webp'].includes(type):main?type!=='text/html':!resourceTypes.test(type)) {
    response.destroy();throw new PageError(image?'La source ne renvoie pas une image JPEG, PNG ou WebP.':'La source ne renvoie pas le format attendu.');
  }
  let size=0;const chunks=[];
  for await (const chunk of response) {
    size+=chunk.length;
    if(size>(main?1_200_000:4_000_000)) throw new PageError('Ressource trop volumineuse.');
    chunks.push(chunk);
  }
  return {url:url.href,type,data:Buffer.concat(chunks).toString('base64'),cors:response.headers['access-control-allow-origin']};
}
export const publicImage=(target,signal)=>publicResource(target,signal,false,true);

export function usefulPage(info) {
  return typeof info?.text==='string'&&info.text.trim().length>=50&&!/^(404\b|access denied|just a moment|page not found|forbidden)/i.test(info.title??'');
}
export function webDiagnostic(error) {
  if(error instanceof PageError)return error.message;
  if(error?.name==='TimeoutError'||error?.code==='ETIMEDOUT'||error?.cause?.name==='TimeoutError')return 'Délai dépassé pendant la consultation.';
  if(error?.name==='AbortError')return 'Consultation interrompue.';
  if(['ECONNREFUSED','ECONNRESET','ENETUNREACH','EHOSTUNREACH'].includes(error?.code))return 'Connexion à la source refusée ou interrompue.';
  if(/CERT|TLS|SSL/.test(error?.code??''))return 'Le certificat HTTPS de la source n’a pas pu être vérifié.';
  if(['EAI_AGAIN','ENOTFOUND'].includes(error?.code))return 'Nom de domaine introuvable (DNS).';
  if(error?.status===403)return 'Le serveur a refusé la consultation de cette page.';
  if(error?.status===429)return 'Le lecteur a atteint sa limite de requêtes.';
  if(error?.status===422)return 'Adresse HTTPS publique non valide.';
  if(error?.status>=500)return 'Le service de lecture web est momentanément indisponible.';
  return 'Lecture non aboutie. Le contenu de cette page n’est pas vérifié.';
}
export const navigation=z.strictObject({width:z.number().int().min(320).max(1920),actions:z.array(z.strictObject({action:z.enum(['click','hover','scroll','visible']),selector:z.string().min(1).max(180)})).max(6)});

// Network only through the broker; Chromium replays a bounded snapshot without a network interface.
export async function browsePublicPage(target,options,signal,kit,reader=publicResource,onCapture) {
  const start=publicPage(target);
  if(!start||!kit?.research)throw new PageError('Navigateur isolé indisponible.');
  const spec=navigation.parse(options);
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(48000)]);
  const main=await reader(start.href,deadline,true);
  const url=publicPage(main.url??start.href);
  if(!url)throw new PageError('Adresse finale non valide.');
  const cache=new Map([[url.href,main]]);
  let bytes=main.data.length, report,completed,capture,partial=false;
  for(let n=0;n<5;n++) {
    const result=await kit.research({url:url.href,...spec,resources:[...cache],visual:!!onCapture},deadline);
    report=result.report;completed=result.completed;capture=result.capture;
    // The browser has no network. Validate every proposed address again on the
    // host; only static resources can cross origins, never XHR or subdocuments.
    const missing=[];
    for(const [raw,kind] of result.missing) {
      const target=typeof raw==='string'?publicPage(raw):null;
      if(!target||target.href!==raw||cache.has(raw)){partial=true;continue;}
      const external=target.origin!==url.origin;
      if(!staticTypes.has(kind)&&(external||!['document','xhr','fetch'].includes(kind))){partial=true;continue;}
      missing.push({raw,kind,external});
    }
    missing.sort((a,b)=>Number(a.kind==='image')-Number(b.kind==='image'));
    if(!missing.length)break;
    if(n===4||bytes>=11000000){partial=true;break;}
    for(let i=0;i<missing.length;i+=4) {
      deadline.throwIfAborted();
      if(bytes>=11000000){partial=true;break;}
      await Promise.all(missing.slice(i,i+4).map(async ({raw,kind,external})=>{
        let resource=await reader(raw,deadline,false).catch(()=>null);
        if(external&&resource&&!staticTypes.get(kind).test(resource.type))resource=null;
        if(resource&&bytes+resource.data.length<=11000000)bytes+=resource.data.length;
        else {resource=null;partial=true;}
        cache.set(raw,resource);
      }));
    }
  }
  if(!usefulPage(report))throw new PageError('Page vide ou inaccessible même après rendu JavaScript. Aucune référence validée.');
  if(completed!==spec.actions.length)throw new PageError('Une action du navigateur est introuvable. Relisez les contrôles de la page.');
  if(capture)onCapture?.(capture);
  return JSON.stringify({...report,rendered:true,partial,actions:completed,scope:'Public page and static resources, including CDN assets. Viewing images does not save them to the project or grant reuse rights.'});
}

export async function inspectPublicPage(target, signal) {
  const main=await publicResource(target,signal);
  const browser=await chromium.launch({timeout:10000});
  try {
    const page=await browser.newPage({javaScriptEnabled:false,serviceWorkers:'block',offline:true});
    await page.route('**/*',request=>request.abort());
    await page.setContent(Buffer.from(main.data,'base64').toString('utf8'),{waitUntil:'domcontentloaded',timeout:5000});
    const info=await page.evaluate(()=>({title:document.title.slice(0,180),lang:document.documentElement.lang,
      description:document.querySelector('meta[name="description"]')?.content.slice(0,350),
      headings:[...document.querySelectorAll('h1,h2,h3')].slice(0,40).map(el=>el.innerText.slice(0,160)),
      text:(document.body?.innerText??'').trim().slice(0,12000)}));
    if(!usefulPage(info))throw new PageError('Le HTML ne contient pas de texte exploitable. Rendu JavaScript requis.');
    return JSON.stringify({url:main.url,staticHTML:true,...info});
  } finally {await browser.close();}
}
