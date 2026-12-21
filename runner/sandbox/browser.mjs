import {chromium} from 'playwright-core';
import {resolveAsset,mime} from './assets.mjs';

export async function browse({assets,route,width,actions,server}) {
  const files=new Map(assets);
  const browser=await chromium.launch({executablePath:'/usr/bin/chromium',timeout:10000});
  try {
    const errors=[];
    const origin=server?'http://127.0.0.1:3000':'https://project.invalid';
    const page=await browser.newPage({serviceWorkers:'block',hasTouch:width<800,isMobile:width<800,
      reducedMotion:'reduce',viewport:{width,height:width<800?844:900}});
    page.setDefaultTimeout(3500);
    page.on('dialog',dialog=>void dialog.dismiss());
    page.on('pageerror',e=>errors.push(String(e.message).slice(0,250)));
    page.on('popup',p=>void p.close());
    await page.route('**/*',async request=>{
      const url=new URL(request.request().url());
      if(server && url.origin===origin && request.request().method()==='GET') return request.continue();
      const key=url.origin===origin && resolveAsset(files,url.pathname);
      if(!key||request.request().method()!=='GET') {
        if(errors.length<6) errors.push(`Blocked or absent: ${url.pathname.slice(0,150)}`);
        return request.abort();
      }
      return request.fulfill({contentType:mime(key),body:Buffer.from(files.get(key),'base64')});
    });
    const response=await page.goto(origin+route,{waitUntil:'load',timeout:9000});
    if(!response?.ok()) throw Error('Page unavailable');
    for(const {action,selector,value} of actions) {
      const target=page.locator(`css=${selector}`);
      if(action==='click') await (width<800?target.tap():target.click());
      else if(action==='fill') await target.fill(value);
      else if(action==='press') await target.press(value);
      else if(action==='select') await target.selectOption(value);
      else if(action==='hover') await target.hover();
      else if(action==='scroll') await target.scrollIntoViewIfNeeded();
      else if(action==='visible') await target.waitFor({state:'visible'});
      else throw Error('Unknown browser action');
    }
    await page.waitForTimeout(250);
    if(new URL(page.url()).origin!==origin) throw Error('Navigation outside the project');
    const report=await page.evaluate(()=>{
      const images=[...document.images];
      const sources=images.map(img=>img.currentSrc||img.src).filter(Boolean);
      const visible=selector=>[...document.querySelectorAll(selector)].filter(node=>node.getClientRects().length&&getComputedStyle(node).visibility!=='hidden');
      const controls=visible('a,button,input,select,[role=button]');
      const layout={height:document.documentElement.scrollHeight,viewport:innerHeight,
        smallTargets:controls.filter(node=>{const r=node.getBoundingClientRect();return r.width<44||r.height<44;}).length,
        landmarks:visible('header,main,h1,h2,section,footer').slice(0,24).map(node=>{
          const r=node.getBoundingClientRect(),style=getComputedStyle(node);
          return {tag:node.tagName,box:[r.x,r.y,r.width,r.height].map(Math.round),font:style.fontFamily.slice(0,90),size:style.fontSize};
        })};
      return {title:document.title.slice(0,220),lang:document.documentElement.lang,
       layout,
      images:{elements:images.length,uniqueSources:new Set(sources).size,loaded:images.filter(i=>i.naturalWidth>0).length,
        broken:images.filter(i=>i.complete&&!i.naturalWidth).length,pending:images.filter(i=>!i.complete).length},
      description:document.querySelector('meta[name="description"]')?.content.slice(0,360)??'',
      canonical:document.querySelector('link[rel="canonical"]')?.href.slice(0,400)??'',
      h1:document.querySelectorAll('h1').length,overflow:document.documentElement.scrollWidth>innerWidth,
       controls:controls.slice(0,30).map(e=>[e.tagName,(e.id||'').slice(0,65),(e.innerText||e.getAttribute('aria-label')||'').slice(0,80)]),
      text:document.body?.innerText.slice(0,3800)??'',path:location.pathname.slice(0,300)};
    });
    return {report:{...report,width,errors:errors.slice(0,6),actions:actions.length},
      capture:(await page.screenshot({type:'jpeg',quality:60,timeout:4000})).toString('base64')};
  } finally {await browser.close();}
}
