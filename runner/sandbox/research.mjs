import {chromium} from 'playwright-core';

// Replay only the public resources supplied by the broker. The container has no network.
export async function research({url,width,resources,actions,visual}) {
  const browser=await chromium.launch({executablePath:'/usr/bin/chromium',timeout:9000});
  const supplied=new Map(resources), missing=new Map();
  const origin=new URL(url).origin;
  try {
    const page=await browser.newPage({viewport:{width,height:width<800?844:900},hasTouch:width<800,isMobile:width<800,
      serviceWorkers:'block',locale:'fr-FR',acceptDownloads:false});
    page.setDefaultTimeout(2200);
    page.on('dialog',d=>void d.dismiss());
    page.on('popup',p=>void p.close());
    await page.route('**/*',async route=>{
      const req=route.request(), u=new URL(req.url()),kind=req.resourceType();
      const asset=['script','stylesheet','font','image'].includes(kind);
      if(req.method()!=='GET'||u.protocol!=='https:'||u.port||u.username||u.password||u.search||u.href.length>400||
         !(asset||u.origin===origin&&['document','xhr','fetch'].includes(kind))) return route.abort();
      const resource=supplied.get(u.href);
      if(!resource){if(!supplied.has(u.href)&&missing.size<32)missing.set(u.href,kind);return route.abort();}
      const contentType=/^(?:font|image)\//.test(resource.type)?resource.type:`${resource.type}; charset=utf-8`;
      const headers=resource.cors==='*'||resource.cors===origin?{'Access-Control-Allow-Origin':resource.cors}:{};
      return route.fulfill({contentType,headers,body:Buffer.from(resource.data,'base64')});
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
      const clean=raw=>{try{const u=new URL(raw,location.href);return raw&&u.protocol==='https:'&&!u.port&&!u.search&&!u.username&&!u.password&&u.href.length<=400?u.origin+u.pathname:'';}catch{return '';}};
      const style=e=>{const c=getComputedStyle(e),r=e.getBoundingClientRect();return {tag:e.tagName,text:label(e),font:c.fontFamily.slice(0,90),size:c.fontSize,weight:c.fontWeight,line:c.lineHeight,spacing:c.letterSpacing,color:c.color,background:c.backgroundColor,box:[Math.round(r.width),Math.round(r.height)],transition:c.transitionDuration};};
      const links=new Map();
      for(const sel of ['nav a,header a,footer a','main a','a'])for(const a of nodes(sel,120)) {
        const url=clean(a.href);if(url&&links.size<60)links.set(url,label(a));
      }
      return {url:clean(location.href),title:document.title.slice(0,180),lang:document.documentElement.lang.slice(0,15),width:innerWidth,
        text:(document.body?.innerText??'').trim().slice(0,8500),headings:nodes('h1,h2,h3',35).map(label),
        links:[...links].map(([url,label])=>({url,label})),controls:nodes('button,summary',20).map(e=>({label:label(e),id:e.id.slice(0,70)})),
        images:nodes('img',18).map(e=>({src:clean(e.currentSrc||e.src),alt:label(e),width:e.naturalWidth,height:e.naturalHeight})).filter(image=>image.src),
        styles:['header','h1','h2','p','button','nav a','footer'].flatMap(s=>nodes(s,2).map(style))};
    });
    // The broker decides which pass is final (including partial pages); it only
    // forwards the last useful capture, never the intermediate renders.
    const capture=visual?(await page.screenshot({type:'jpeg',quality:58,timeout:3000}).catch(()=>null))?.toString('base64'):undefined;
    return {report,missing:[...missing],completed,capture};
  }finally {await browser.close();}
}
