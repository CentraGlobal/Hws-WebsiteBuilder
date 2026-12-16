import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import ipaddr from 'ipaddr.js';
import { chromium } from 'playwright';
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

/** Fetch exactly one approved URL. No browser egress, cookies, redirects, query or secondary loads. */
export async function inspectPublicPage(target, signal) {
  const url=publicPage(target);
  if (!url) throw new Error('Invalid URL');
  const addresses=await lookup(url.hostname,{all:true,family:4});
  if (!addresses.length || !addresses.every(({address})=>publicAddress(address))) throw new Error('Not a public destination');
  signal.throwIfAborted();
  const response=await new Promise((resolve,reject)=>{
    const req=get(url,{agent:false,family:4,autoSelectFamily:false,
      lookup:(_host,_options,done)=>done(null,addresses[0].address,4),
      headers:{Accept:'text/html','Accept-Encoding':'identity','User-Agent':'HWS-Local-Agent/1.0'},
      signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])},resolve);
    req.once('error',reject);
  });
  if(response.statusCode!==200 || !/^text\/html\b/i.test(response.headers['content-type']??'')) {
    response.destroy();throw new Error('HTML unavailable');
  }
  let size=0;const chunks=[];
  for await (const chunk of response) {
    size+=chunk.length;
    if(size>1200000) throw new Error('Document too large');
    chunks.push(chunk);
  }
  const browser=await chromium.launch({timeout:10000});
  try {
    const page=await browser.newPage({javaScriptEnabled:false,serviceWorkers:'block',offline:true});
    await page.route('**/*',request=>request.abort());
    await page.setContent(Buffer.concat(chunks).toString('utf8'),{waitUntil:'domcontentloaded',timeout:5000});
    const info=await page.evaluate(()=>({title:document.title.slice(0,180),lang:document.documentElement.lang,
      description:document.querySelector('meta[name="description"]')?.content.slice(0,350),
      headings:[...document.querySelectorAll('h1,h2,h3')].slice(0,40).map(el=>el.innerText.slice(0,160)),
      text:(document.body?.innerText??'').trim().slice(0,12000)}));
    return JSON.stringify({url:url.href,staticHTML:true,...info});
  } finally {await browser.close();}
}
