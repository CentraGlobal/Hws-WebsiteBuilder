import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import ipaddr from 'ipaddr.js';
import { chromium } from 'playwright';
import {z} from 'zod';
import { publicPage } from '../src/site/web-reference.ts';

export function requestedURL(prompt, target) {
  const url=publicPage(target);
  if (!url) return null;
  const links=prompt.match(/https:\/\/[^\s<>"'`]+/gi)??[];
  return links.some(link=>publicPage(link)?.href===url.href || publicPage(link.replace(/[.,;!)\]}]+$/,'') )?.href===url.href) ? url : null;
}

export function publicAddress(ip) {
  const addr=ipaddr.process(ip);
  return addr.kind()==='ipv4' && addr.range()==='unicast';
}

export class PageError extends Error {}
const resourceTypes=/^(?:text\/(?:html|javascript|css|plain)|application\/(?:javascript|json|x-javascript|font-woff)|font\/(?:woff2?|ttf|otf))$/i;
async function publicResource(target,signal,main=true) {
  const url=publicPage(target);
  if (!url) throw new PageError('Adresse HTTPS invalide, privée ou paramétrée.');
  const addresses=await lookup(url.hostname,{all:true,family:4});
  if (!addresses.length || !addresses.every(({address})=>publicAddress(address))) throw new PageError('Adresse réseau non publique.');
  signal.throwIfAborted();
  const response=await new Promise((resolve,reject)=>{
    const req=get(url,{agent:false,family:4,autoSelectFamily:false,
      lookup:(_host,_options,done)=>done(null,addresses[0].address,4),
      headers:{Accept:main?'text/html':'*/*','Accept-Encoding':'identity','User-Agent':'HWS-Website-Agent/1.0'},
      signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])},resolve);
    req.once('error',reject);
  });
  const type=(response.headers['content-type']??'').split(';')[0].trim().toLowerCase();
  if(response.statusCode!==200 || (main?type!=='text/html':!resourceTypes.test(type))) {
    response.destroy();throw new PageError(`Page non exploitable (HTTP ${response.statusCode}). Vérifiez l’URL finale et les droits d’accès.`);
  }
  let size=0;const chunks=[];
  for await (const chunk of response) {
    size+=chunk.length;
    if(size>(main?1_200_000:4_000_000)) throw new PageError('Ressource trop volumineuse.');
    chunks.push(chunk);
  }
  return {type,data:Buffer.concat(chunks).toString('base64')};
}

export function usefulPage(info) {
  return typeof info?.text==='string'&&info.text.trim().length>=50&&!/^(404\b|access denied|just a moment|page not found|forbidden)/i.test(info.title??'');
}
export function webDiagnostic(error) {
  if(error instanceof PageError)return error.message;
  if(error?.name==='TimeoutError'||error?.code==='ETIMEDOUT')return 'Délai dépassé pendant la consultation.';
  if(['EAI_AGAIN','ENOTFOUND'].includes(error?.code))return 'Nom de domaine introuvable (DNS).';
  if(error?.status===403)return 'Consultation refusée ou autorisation expirée.';
  if(error?.status===429)return 'Le lecteur a atteint sa limite de requêtes.';
  if(error?.status===422)return 'Vérifiez l’URL publique ou sélectionnez une page découverte sur la référence.';
  return 'Impossible de lire la page. Vérifiez l’accès réseau ou fournissez une autre source.';
}
export const navigation=z.strictObject({width:z.number().int().min(320).max(1920),actions:z.array(z.strictObject({action:z.enum(['click','hover','scroll','visible']),selector:z.string().min(1).max(180)})).max(6)});

// Network only through the broker; Chromium replays a bounded snapshot without a network interface.
export async function browsePublicPage(target,options,signal,kit,reader=publicResource) {
  const url=publicPage(target);
  if(!url||!kit?.research)throw new PageError('Navigateur isolé indisponible.');
  const spec=navigation.parse(options);
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(48000)]);
  const main=await reader(url.href,deadline,true);
  const cache=new Map([[url.href,main]]);
  let bytes=main.data.length, report,completed,partial=false;
  for(let n=0;n<5;n++) {
    const result=await kit.research({url:url.href,...spec,resources:[...cache]},deadline);
    report=result.report;completed=result.completed;
    const missing=[...new Set(result.missing)].filter(raw=>typeof raw==='string'&&publicPage(raw)?.origin===url.origin&&!cache.has(raw));
    if(!missing.length)break;
    if(n===4||cache.size>=32||bytes>=11000000){partial=true;break;}
    const batch=missing.slice(0,32-cache.size);
    for(let i=0;i<batch.length;i+=4) {
      deadline.throwIfAborted();
      await Promise.all(batch.slice(i,i+4).map(async raw=>{
        let resource=await reader(raw,deadline,false).catch(()=>null);
        if(resource&&bytes+resource.data.length<=11000000)bytes+=resource.data.length;
        else {resource=null;partial=true;}
        cache.set(raw,resource);
      }));
    }
  }
  if(!usefulPage(report))throw new PageError('Page vide ou inaccessible même après rendu JavaScript. Aucune référence validée.');
  if(completed!==spec.actions.length)throw new PageError('Une action du navigateur est introuvable. Relisez les contrôles de la page.');
  return JSON.stringify({...report,rendered:true,partial,actions:completed,scope:'Same-origin public resources only. Image URLs, not downloaded photos.'});
}

export async function inspectPublicPage(target, signal) {
  const url=publicPage(target);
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
    return JSON.stringify({url:url.href,staticHTML:true,...info});
  } finally {await browser.close();}
}
