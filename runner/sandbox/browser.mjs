import {chromium} from 'playwright-core';
import {resolveAsset,mime} from './assets.mjs';
import {auditSite} from './audit.mjs';

export async function browse({assets,route,width,actions,server,audit}) {
  const files=new Map(assets);
  const browser=await chromium.launch({executablePath:'/usr/bin/chromium',timeout:10000});
  try {
    const errors=[];
    const tracking={analytics:false,marketing:false,blocked:new Set()};
    const origin=server?'http://127.0.0.1:3000':'https://project.invalid';
    const page=await browser.newPage({serviceWorkers:'block',hasTouch:width<800,isMobile:width<800,
      reducedMotion:'reduce',viewport:{width,height:width<800?844:900}});
    page.setDefaultTimeout(3500);
    page.on('dialog',dialog=>void dialog.dismiss());
    page.on('pageerror',e=>errors.push(String(e.message).slice(0,250)));
    page.on('popup',p=>void p.close());
    await page.route('**/*',async request=>{
      const url=new URL(request.request().url());
      if(audit){
        const category=/(^|\.)(facebook\.net|facebook\.com|doubleclick\.net|googleadservices\.com|ads\.linkedin\.com|analytics\.tiktok\.com)$/.test(url.hostname)?'marketing':
          /(^|\.)(google-analytics\.com|googletagmanager\.com|clarity\.ms|hotjar\.com|plausible\.io)$/.test(url.hostname)?'analytics':null;
        if(category){
          if(!tracking[category])tracking.blocked.add(category);
          // Measure requests without contacting third parties, including after opt-in.
          return request.fulfill({status:204,body:''});
        }
      }
      if(server && url.origin===origin && request.request().method()==='GET') return request.continue();
      const key=url.origin===origin && resolveAsset(files,url.pathname);
      if(!key||request.request().method()!=='GET') {
        if(errors.length<6) errors.push(`Blocked or absent: ${url.pathname.slice(0,150)}`);
        return request.abort();
      }
      const contentType=mime(key),body=Buffer.from(files.get(key),'base64');
      const range=request.request().headers().range?.match(/^bytes=(\d+)-(\d*)$/);
      if(range&&contentType.startsWith('video/')){
        const start=Number(range[1]),end=Math.min(body.length-1,Number(range[2]||body.length-1));
        if(start>end)return request.fulfill({status:416});
        return request.fulfill({status:206,contentType,headers:{'Content-Range':`bytes ${start}-${end}/${body.length}`,'Accept-Ranges':'bytes'},body:body.subarray(start,end+1)});
      }
      return request.fulfill({contentType,body});
    });
    const response=await page.goto(origin+route,{waitUntil:'load',timeout:9000});
    if(!response?.ok()) throw Error('Page unavailable');
    let changed=false;
    for(const {action,selector,value} of actions) {
      const target=page.locator(`css=${selector}`);
      const before=['click','fill','press','select'].includes(action)?await state(page):null;
      if(action==='click') await (width<800?target.tap():target.click());
      else if(action==='fill') await target.fill(value);
      else if(action==='press') await target.press(value);
      else if(action==='select') await target.selectOption(value);
      else if(action==='hover') await target.hover();
      else if(action==='scroll') await target.scrollIntoViewIfNeeded();
      else if(action==='visible') await target.waitFor({state:'visible'});
      else if(action==='hidden') await target.waitFor({state:'hidden'});
      else if(action==='text') {
        await target.waitFor({state:'visible'});
        if(!value.trim()||!(await target.innerText()).includes(value))throw Error('Text assertion failed');
      }
      else if(action==='checked') {
        if(!['true','false'].includes(value)||await target.isChecked()!==(value==='true'))throw Error('Control assertion failed');
      }
      else throw Error('Unknown browser action');
      if(before){
        await page.waitForTimeout(100);
        if(before!==await state(page))changed=true;
      }
    }
    await page.waitForTimeout(250);
    if(new URL(page.url()).origin!==origin) throw Error('Navigation outside the project');
    const report=await page.evaluate(async()=>{
      const images=[...document.images];
      const presented=el=>el.getClientRects().length&&el.checkVisibility({opacityProperty:true,visibilityProperty:true});
      const large=el=>{const r=el.getBoundingClientRect();return r.width>=100&&r.height>=70&&presented(el);};
      const backgrounds=new Map();
      for(const el of [...document.querySelectorAll('body,body *')].slice(0,1800)){
        if(!presented(el))continue;
        for(const pseudo of [null,'::before','::after']){
          for(const match of getComputedStyle(el,pseudo).backgroundImage.matchAll(/url\("([^"]+)"\)/g)){
            if(backgrounds.size>=48||backgrounds.has(match[1]))continue;
            const img=new Image();img.src=match[1];backgrounds.set(match[1],{img,el});
          }
        }
      }
      const bg=[...backgrounds.values()];
      for(const img of images.slice(0,120))if(img.loading==='lazy')img.loading='eager';
      const videos=[...document.querySelectorAll('video')].filter(v=>presented(v)&&(v.src||v.querySelector('source')));
      for(const v of videos)if(v.preload==='none')v.preload='metadata';
      await Promise.race([new Promise(resolve=>setTimeout(resolve,1800)),Promise.allSettled([document.fonts.ready,
        ...[...images.slice(0,120),...bg.map(x=>x.img)].map(i=>i.decode()),...videos.map(v=>v.readyState||v.error?null:new Promise(resolve=>{
          v.addEventListener('loadedmetadata',resolve,{once:true});v.addEventListener('error',resolve,{once:true});
        }))])]);
      const placeholders=[...document.querySelectorAll('[data-placeholder], [class*="placeholder" i], [role=img], figure, figcaption, .hero, picture, [aria-label]')].filter(el=>{
        if(!presented(el)||el.matches('input,textarea,select'))return false;
        const label=[el.className,el.getAttribute('aria-label'),el.getAttribute('data-placeholder'),el.innerText?.slice(0,180)].join(' ');
        return /placeholder|(?:photo|image|vidéo|video|media|visuel) (?:à fournir|à venir|à remplacer|manquant|non disponible|pending|unavailable|missing|here|not supplied)/i.test(label)&&!el.querySelector('img,video')&&!getComputedStyle(el).backgroundImage.includes('url(');
      }).length;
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
         visible:images.filter(i=>large(i)&&i.naturalWidth>=64&&i.naturalHeight>=40).length,
         backgrounds:bg.filter(({img,el})=>large(el)&&img.naturalWidth>=64&&img.naturalHeight>=40).length,
         missingBackgrounds:bg.filter(({img})=>!img.naturalWidth).length,placeholders,
         videos:videos.filter(v=>large(v)&&v.videoWidth>0).length,failedVideos:videos.filter(v=>v.error||!v.videoWidth).length,
         failedFonts:[...document.fonts].filter(font=>font.status==='error').length,
        broken:images.filter(i=>i.complete&&!i.naturalWidth).length,pending:images.filter(i=>!i.complete).length},
      description:document.querySelector('meta[name="description"]')?.content.slice(0,360)??'',
      canonical:document.querySelector('link[rel="canonical"]')?.href.slice(0,400)??'',
      h1:document.querySelectorAll('h1').length,overflow:document.documentElement.scrollWidth>innerWidth,
       controls:controls.filter(el=>!el.closest('[data-hws-consent]')).slice(0,30).map(e=>[e.tagName,(e.id||'').slice(0,65),(e.innerText||e.getAttribute('aria-label')||'').slice(0,80)]),
      text:document.body?.innerText.slice(0,3800)??'',path:location.pathname.slice(0,300)};
    });
    const capture=(await page.screenshot({type:'jpeg',quality:60,timeout:4000})).toString('base64');
    if(audit&&!server)report.views=await auditSite(page,files,origin,width,audit,tracking);
    return {report:{...report,width,changed,errors:errors.slice(0,6),actions:actions.length},capture};
  } finally {await browser.close();}
}

// Only compare locally; form values and navigation parameters never leave Chromium here.
function state(page){
  return page.evaluate(()=>JSON.stringify([location.href,document.body.innerText.slice(0,24000),
    [...document.querySelectorAll('input,select,textarea,dialog,details,button,img,[aria-expanded],[aria-selected],[role=dialog]')].slice(0,160).map(el=>
      [el.id,el.value,el.checked,el.open,el.getAttribute('aria-expanded'),el.getAttribute('aria-selected'),el.getAttribute('aria-pressed'),el.currentSrc,el.checkVisibility({visibilityProperty:true})])]));
}
