import {chromium} from 'playwright-core';

// Replay only the public resources supplied by the broker. The container has no network.
export async function research({url,width,resources,actions}) {
  const browser=await chromium.launch({executablePath:'/usr/bin/chromium',timeout:9000});
  const supplied=new Map(resources), missing=new Set();
  const origin=new URL(url).origin;
  try {
    const page=await browser.newPage({viewport:{width,height:width<800?844:900},hasTouch:width<800,isMobile:width<800,
      serviceWorkers:'block',locale:'fr-FR',acceptDownloads:false});
    page.setDefaultTimeout(2200);
    page.on('dialog',d=>void d.dismiss());
    page.on('popup',p=>void p.close());
    await page.route('**/*',async route=>{
      const req=route.request(), u=new URL(req.url());
      if(req.method()!=='GET'||u.origin!==origin||u.username||u.password||u.search||u.href.length>400||
         !['document','script','stylesheet','font','xhr','fetch'].includes(req.resourceType())) return route.abort();
      const resource=supplied.get(u.href);
      if(!resource){if(!supplied.has(u.href)&&missing.size<24)missing.add(u.href);return route.abort();}
      const contentType=resource.type.startsWith('font/')?resource.type:`${resource.type}; charset=utf-8`;
      return route.fulfill({contentType,body:Buffer.from(resource.data,'base64')});
    });
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:7500});
    await page.waitForTimeout(600);
    let completed=0;
    for(const {action,selector} of actions){
      const el=page.locator(`css=${selector}`).first();
      try {
        if(action==='click') await (width<800?el.tap():el.click());
        else if(action==='hover')await el.hover();
        else if(action==='scroll')await el.scrollIntoViewIfNeeded();
        else if(action==='visible')await el.waitFor({state:'visible'});
        else throw Error('Unsupported action');
        completed++;await page.waitForTimeout(350);
      } catch {break;}
    }
    if(!page.url().startsWith(origin+'/'))throw Error('External navigation blocked');
    const report=await page.evaluate(()=>{
      const shown=e=>e.getClientRects().length&&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).opacity!=='0';
      const nodes=(sel,max)=>[...document.querySelectorAll(sel)].filter(shown).slice(0,max);
      const label=e=>(e.innerText||e.getAttribute('aria-label')||e.getAttribute('alt')||'').trim().replace(/\s+/g,' ').slice(0,140);
      const clean=raw=>{try{const u=new URL(raw,location.href);return u.protocol==='https:'&&!u.username&&!u.password?(u.origin+u.pathname).slice(0,400):'';}catch{return '';}};
      const style=e=>{const c=getComputedStyle(e),r=e.getBoundingClientRect();return {tag:e.tagName,text:label(e),font:c.fontFamily.slice(0,90),size:c.fontSize,weight:c.fontWeight,line:c.lineHeight,spacing:c.letterSpacing,color:c.color,background:c.backgroundColor,box:[Math.round(r.width),Math.round(r.height)],transition:c.transitionDuration};};
      const links=new Map();
      for(const sel of ['nav a,header a,footer a','main a','a'])for(const a of nodes(sel,120)) {
        const url=clean(a.href);if(url&&links.size<60)links.set(url,label(a));
      }
      return {url:clean(location.href),title:document.title.slice(0,180),lang:document.documentElement.lang.slice(0,15),width:innerWidth,
        text:(document.body?.innerText??'').trim().slice(0,8500),headings:nodes('h1,h2,h3',35).map(label),
        links:[...links].map(([url,label])=>({url,label})),controls:nodes('button,summary',20).map(e=>({label:label(e),id:e.id.slice(0,70)})),
        images:nodes('img',18).map(e=>({src:clean(e.currentSrc||e.src),alt:label(e)})),
        styles:['header','h1','h2','p','button','nav a','footer'].flatMap(s=>nodes(s,2).map(style))};
    });
    return {report,missing:[...missing],completed};
  }finally {await browser.close();}
}
