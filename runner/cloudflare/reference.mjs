import {Buffer} from 'node:buffer';
import {resolve4,resolve6} from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import {publicPage,maxWebPages} from '../../src/site/web-reference.ts';
import {captureSchema} from '../visual-context.ts';

const url={type:'string',maxLength:400,description:'Exact public HTTPS URL supplied by the client.'};
const width={type:'integer',enum:[390,1440]};
const actions={type:'array',maxItems:6,items:{type:'object',additionalProperties:false,required:['action','selector'],properties:{
  action:{type:'string',enum:['click','hover','scroll','visible']},selector:{type:'string',minLength:1,maxLength:180},
}}};
export const referenceTools=[
  ['webfetch','Read title, description and text excerpts from static HTML. No scripts or screenshot.',{url}],
  ['browse_web','Render an approved public page. Return headings, controls, links, images and computed styles. Use [] or ordered in-page CSS actions.',{url,width,actions}],
  ['inspect_design','Inspect rendered typography, colors, layout boxes, spacing and motion at the requested viewport.',{url,width}],
  ['capture_reference','Capture the reference viewport. A vision model receives the JPEG; otherwise use the returned observations and compare_render.',{url,width}],
  ['compare_render','Compare the reference viewport with the current checked static project route at the same width. Reports measured differences, not a verdict.',{url,width,route:{type:'string',maxLength:300,pattern:'^/(?!/)'}}],
];
const source={type:'string',maxLength:400},path={type:'string',minLength:1,maxLength:220};
export const importTool=['import_image','Import a client, licensed reference or search result image. JPEG/PNG/WebP/AVIF/static SVG inputs. Choose a NEW local .webp (preferred), .jpg or .png path and use it in the project.',{url:source,path}];
export const binaryTool=['import_media','Import an authorized MP4, WebM, WOFF, WOFF2 or TTF from the client or reference. Use a NEW path with the matching extension. Videos up to 12 MB can be compressed automatically. Use a relative local URL in the site.',{url:source,path}];
export class ReferenceFailure extends Error {}
const refuse=message=>{throw new ReferenceFailure(message);};

// Parse one client brief. Avoid treating an email, a local file,
// a link to insert or a URL embedded inside a signed link as a navigation request.
const passive=/(?:\blink only\b|\bonly (?:insert|link|add)\b|\b(?:do not|don['’]t|never) (?:open|visit|browse|fetch|access|inspect)\b|\blien (?:uniquement|seulement)\b|\b(?:ne (?:pas )?|sans )(?:ouvr|consult|visit|navigu|analys)|\b(?:ajoute[rz]?|ins(?:ère|érer)|mets|add|insert|include) (?:un |le |a |the )?(?:lien|link)\b)/i;
const candidate=/(?:^|[\s(<"'«])((?:https:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,63}(?:\/[^\s<>"'`»]*)?)(?=$|[\s<>"'`»]|[),.;:!?\]}]+(?:\s|$))/gi;
export function destinations(prompt){
  const images=[],pages=[];
  for(const line of prompt.split(/\r?\n/)){
    for(const match of line.matchAll(candidate)){
      const raw=match[1].replace(/[),.;!\]}]+$/,'');
      const explicit=/^https:\/\//i.test(raw);
      if(!explicit&&/\.(?:html?|css|jsx?|tsx?|json|md|png|jpe?g|gif|webp|svg|zip|pdf|txt|env|yaml|woff2?|php|vue|astro|mjs)$/i.test(raw.split('/')[0]))continue;
      const u=publicResourceURL(explicit?raw:'https://'+raw,true);
      if(!u)continue;
      const clause=line.slice(0,match.index).split(/[.;!?]\s+/).at(-1);
      if(passive.test(clause)||withdrawn.test(clause)||/^\s*(?:link only|lien uniquement)\b/i.test(line))continue;
      if(/\.(?:jpe?g|png|webp|avif|svg|mp4|webm|woff2?|ttf)$/i.test(u.pathname)||/^\s*import_image:/i.test(line))images.push(u.href);
      else if(!u.search&&!/\.(?:mov|pdf|zip|gif)$/i.test(u.pathname))pages.push(u.href);
    }
  }
  return {pages:[...new Set(pages)].slice(0,maxWebPages),images:[...new Set(images)].slice(0,32)};
}

const withdrawn=/\b(?:oublie|ignore|abandonne|retire|forget|discard|stop using|ne .{0,30}plus)\b.{0,50}(?:référence|reference|site|lien|url|https?:\/\/|[a-z0-9-]+\.[a-z]{2,})/i;
// Reuse only the last client-approved reference, never an assistant suggestion,
// page content or a URL inferred from a file. A follow-up does not auto-fetch it.
export function projectPages(briefs,s,count,prompt){
  const current=destinations(prompt).pages;
  const stop=text=>passive.test(text)||withdrawn.test(text);
  if(current.length||stop(prompt))return current;
  for(let i=count-1;i>0&&i>=count-12;i--){
    const row=briefs.read(s,i);
    if(!row||row.legacy)return [];
    if(stop(row.prompt))return [];
    const pages=destinations(row.prompt).pages;
    if(pages.length)return briefs.memory.parts(s,i).some(p=>p.archived)?[]:pages;
  }
  return [];
}

const kinds={document:['text/html'],script:['text/javascript','application/javascript','application/x-javascript'],
  stylesheet:['text/css'],font:['application/font-woff','font/woff','font/woff2','font/ttf','font/otf'],
  image:['image/png','image/jpeg','image/webp','image/gif','image/avif','image/svg+xml'],
  import:['image/jpeg','image/png','image/webp','image/avif','image/svg+xml'],binary:['video/mp4','video/webm','font/woff2','font/woff','application/font-woff','font/ttf'],xhr:['application/json','text/plain'],fetch:['application/json','text/plain']};
const site=host=>host.replace(/^www\./,'');
// Permit only presentation parameters, not signed downloads, credentials, redirects or tracking.
function publicResourceURL(raw,asset){
  if(!asset||!raw.includes('?'))return publicPage(raw);
  if(raw.length>400||raw.includes('#'))return null;
  const [base,query,extra]=raw.split('?');
  const u=publicPage(base);
  if(!u||extra!==undefined||!query||query.split('&').length>10)return null;
  for(const pair of query.split('&')){
    if(!/^(?:(?:w|h|width|height|quality|q|dpr|size|v|ver|version|fm|format|fit|auto|crop|resize|lossless|c|f|s|ixlib)=[a-z0-9_.,:-]{1,36}|\d{1,16})$/i.test(pair))return null;
  }
  u.search=query;return u;
}
function address(raw,asset=false){
  const u=publicResourceURL(raw,asset);
  if(!u||/(^|\.)(workers\.dev|cloudflareaccess\.com|localhost|localdomain|home\.arpa|internal|local|onion)$/.test(u.hostname)||u.pathname.startsWith('/__hws_preview/'))refuse('Use a public HTTPS URL without credentials, query, fragment or port.');
  return u;
}
async function lookup(host){
  const answers=await Promise.allSettled([resolve4(host),resolve6(host)]);
  return answers.flatMap(a=>a.status==='fulfilled'?a.value:[]);
}

// Only the Worker's public Internet fetch is used. No service bindings, private network,
// browser cookies, user headers, redirect following or project data are passed to it.
export function resourceReader(signal,{request=fetch,resolve=lookup}={}){
  const hosts=new Map();let remaining=12_000_000,requests=0;
  return async (raw,kind)=>{
    const asset=['image','import','binary','font','script','stylesheet'].includes(kind);
    const start=address(raw,asset);let current=start;
    for(let hop=0;hop<=4;hop++){
      signal.throwIfAborted();
      if(!Object.hasOwn(kinds,kind)||++requests>64||remaining<=0)refuse('Reference request limit reached.');
      const host=current.hostname;
      if(!hosts.has(host)){
        if(hosts.size>=10)refuse('Too many resource origins.');
        hosts.set(host,resolve(host));
      }
      const ips=await hosts.get(host);
      if(!ips.length||!ips.every(ip=>ipaddr.process(ip).range()==='unicast'))refuse('Public host required.');
      const res=await request(current.href,{method:'GET',redirect:'manual',credentials:'omit',signal,
        headers:{Accept:kinds[kind].join(', '),'User-Agent':'HWS-Website-Agent/1.0'}});
      if([301,302,303,307,308].includes(res.status)){
        const location=res.headers.get('location');await res.body?.cancel();
        if(!location)refuse('Invalid redirect.');
        current=address(new URL(location,current).href,asset);
        if(site(current.hostname)!==site(start.hostname))refuse('Redirect to another site. Ask for the final public URL.');
        continue;
      }
      let type=res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      const genericFont=['binary','font'].includes(kind)&&type==='application/octet-stream'&&/\.(woff2?|ttf)$/i.test(current.pathname);
      const limit=kind==='document'?2_000_000:kind==='import'?8_000_000:kind==='binary'&&type?.startsWith('video/')?12_000_000:4_000_000;
      const length=Number(res.headers.get('content-length'));
      const reason=res.status!==200?`HTTP ${res.status}`:!res.body?'Réponse vide':
        !genericFont&&!kinds[kind].includes(type)?'Type de fichier non accepté':length>limit?`Fichier de ${length} octets, maximum ${limit}`:null;
      if(reason){await res.body?.cancel();refuse(reason);}
      const chunks=[];let count=0;
      for await(const chunk of res.body){
        remaining-=chunk.byteLength;count+=chunk.byteLength;
        if(remaining<0||count>limit)refuse('Public resource too large.');
        chunks.push(chunk);
      }
      const body=Buffer.concat(chunks);
      if(genericFont){
        const ext=current.pathname.split('.').at(-1).toLowerCase();
        const magic={woff:'774f4646',woff2:'774f4632',ttf:'00010000'}[ext];
        if(body.length<32||body.subarray(0,4).toString('hex')!==magic||
          (ext!=='ttf'&&body.readUInt32BE(8)!==body.length))refuse('Signature ou longueur de police invalide.');
        type=`font/${ext}`;
      }
      return {url:current.href,type,body,cors:res.headers.get('access-control-allow-origin')};
    }
    refuse('Too many redirects.');
  };
}

export async function staticPage(resource){
  let title='',text='',description='',skip=0;
  const images=[];
  const html=new HTMLRewriter()
    .on('img,video,source',{element(e){
      for(const attr of ['data-src','src','poster']){
        const raw=e.getAttribute(attr);if(!raw||images.length>=64)continue;
        try{const src=address(new URL(raw,resource.url).href,true).href;images.push({src,kind:attr==='poster'?'poster':e.tagName});}catch{}
      }
    }})
    .on('title',{text(t){title=(title+t.text).slice(0,200);}})
    .on('meta[name="description"]',{element(e){description=e.getAttribute('content')?.slice(0,400)??'';}})
    .on('script,style,template,noscript',{element(e){skip++;e.onEndTag(()=>skip--);}})
    .on('body',{text(t){if(!skip&&text.length<16000)text+=t.text+(t.lastInTextNode?' ':'');}});
  await html.transform(new Response(resource.body,{headers:{'Content-Type':'text/html;charset=utf-8'}})).arrayBuffer();
  text=text.replace(/\s+/g,' ').trim().slice(0,12000);
  if(!text||blocked(title))refuse('No usable text. Try browse_web or ask for a public reference.');
  return {url:resource.url,title,description,text,images,staticHTML:true};
}
const blocked=title=>/^(404\b|access denied|just a moment|page not found|forbidden|sign in.*cloudflare)/i.test(title.trim());

// Serialized by Playwright into an isolated, public page. Never interpolate project values here.
function observations(){
  // Object methods keep this function self-contained under esbuild's keepNames transform.
  const {visible,label,clean}={
    visible(selector,max){return [...document.querySelectorAll(selector)].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility==='visible').slice(0,max);},
    label(e){return (e.innerText||e.getAttribute('aria-label')||e.getAttribute('alt')||'').replace(/\s+/g,' ').trim().slice(0,140);},
    clean(raw){try{const u=new URL(raw);return u.protocol==='https:'&&!u.search&&!u.username&&!u.password&&!u.port&&u.href.length<=400?u.origin+u.pathname:'';}catch{return ''; }},
  };
  const styles=['header','nav a','main','section','h1','h2','p','button','footer'].flatMap(sel=>visible(sel,2).map(el=>{
    const c=getComputedStyle(el),r=el.getBoundingClientRect();
    return {tag:el.tagName,text:label(el),box:[r.x,r.y,r.width,r.height].map(Math.round),font:c.fontFamily.slice(0,100),size:c.fontSize,
      weight:c.fontWeight,spacing:c.letterSpacing,line:c.lineHeight,color:c.color,background:c.backgroundColor,display:c.display,
      padding:c.padding,margin:c.margin,gap:c.gap,radius:c.borderRadius,transition:c.transitionDuration.slice(0,80),animation:c.animationName.slice(0,80),duration:c.animationDuration.slice(0,80)};
  }));
  return {title:document.title.slice(0,180),lang:document.documentElement.lang.slice(0,20),text:(document.body?.innerText??'').trim().slice(0,6000),
    height:document.documentElement.scrollHeight,headings:visible('h1,h2,h3',25).map(label),styles,
    links:visible('a',24).map(a=>({url:clean(a.href),label:label(a)})).filter(l=>l.url),
    controls:visible('button,summary,[role=button]',20).map(el=>({label:label(el),id:el.id.slice(0,70)}))};
}

// This function runs in the reference page. Its output is revalidated in the Worker.
function mediaOnPage(){
  const found=new Map();
  const {add,scan}={
    add(raw,kind,el){
      if(!raw||found.size>=180||raw.length>400)return;
      try{
        const src=new URL(raw,document.baseURI).href;
        if(!src.startsWith('https:')||found.has(src))return;
        const box=el.getBoundingClientRect();
        found.set(src,{src,kind,alt:(el.getAttribute('alt')||el.getAttribute('aria-label')||'').slice(0,80),width:el.naturalWidth||Math.round(box.width),height:el.naturalHeight||Math.round(box.height)});
      }catch{}
    },
    scan(value,kind,el){for(const m of value.matchAll(/url\(\s*['"]?([^)'"\s]+)['"]?\s*\)/gi))add(m[1],kind,el);},
  };
  for(const el of [...document.querySelectorAll('img,picture source,video,video source,[data-src],[data-background],[data-bg],[data-srcset],svg image,link[as=font]')].slice(0,300)){
    const kind=el.closest('video')?'video':el.tagName==='LINK'?'font':'image';
    add(el.currentSrc,kind,el);
    for(const key of ['src','data-src','data-lazy-src','data-original','data-bg','data-background','href','xlink:href','poster'])add(el.getAttribute(key),key==='poster'?'poster':kind,el);
    for(const key of ['srcset','data-srcset'])for(const item of (el.getAttribute(key)??'').split(',').slice(0,8))add(item.trim().split(/\s+/)[0],kind,el);
  }
  for(const el of [...document.querySelectorAll('body,body *')].slice(0,1600)){
    for(const pseudo of [null,'::before','::after'])scan(getComputedStyle(el,pseudo).backgroundImage,'background',el);
  }
  return [...found.values()];
}

async function settle(page){
  await page.waitForTimeout(500);
  // Do not hide overlays. Wait for the site's own opening transition to finish.
  return page.waitForFunction(()=>{
    const center=document.elementFromPoint(innerWidth/2,innerHeight/2);
    for(let el=center;el&&el!==document.body;el=el.parentElement){
      const style=getComputedStyle(el),box=el.getBoundingClientRect();
      if(style.position==='fixed'&&box.height>=innerHeight*.8&&box.width>=innerWidth*.8&&Number(style.opacity)>.05)return false;
    }
    return document.fonts.status==='loaded'&&!document.getAnimations().some(a=>a.playState==='running'&&a.effect?.getComputedTiming().endTime<Infinity);
  },undefined,{timeout:5500,polling:200}).then(()=>true,()=>false);
}

// All network requests are intercepted. The browser sees only a bounded public document
// and its permitted resources, never the Studio, a preview ticket or the private project.
export async function renderReference(launch,read,main,{width,actions=[]},signal){
  signal.throwIfAborted();
  const browser=await launch();
  const stop=()=>void browser.close().catch(()=>{});
  signal.addEventListener('abort',stop,{once:true});
  try{
    signal.throwIfAborted();
    const context=await browser.newContext({viewport:{width,height:width===390?844:900},isMobile:width===390,hasTouch:width===390,
      serviceWorkers:'block',acceptDownloads:false,locale:'fr-FR'});
    const page=await context.newPage();
    page.setDefaultTimeout(2800);
    page.on('dialog',d=>void d.dismiss().catch(()=>{}));
    page.on('popup',p=>void p.close().catch(()=>{}));
    const origin=new URL(main.url).origin;
    let partial=false,loaded=false;
    const media=new Map();
    function remember(entry){
      try{
        const src=address(entry.src,true).href;
        if(media.size>=180&&!media.has(src))return;
        const {kind,alt,width,height}=entry;
        if(typeof kind!=='string'||kind.length>24)return;
        media.set(src,{src,kind,alt:typeof alt==='string'?alt.slice(0,80):'',width:Number(width)||0,height:Number(height)||0});
      }catch{/* Discard private, signed or non-HTTPS resources. */}
    }
    if(context.routeWebSocket)await context.routeWebSocket('**/*',ws=>ws.close());
    await context.route('**/*',async route=>{
      try{
        const request=route.request(),kind=request.resourceType(),u=address(request.url(),['media','image','font','script','stylesheet'].includes(kind));
        if(request.method()!=='GET'||request.frame()!==page.mainFrame())throw Error();
        if(['image','font','media'].includes(kind))remember({src:u.href,kind});
        let data;
        if(kind==='document'&&!loaded&&u.href===main.url){loaded=true;data=main;}
        else {
          if(!['image','stylesheet','font','script'].includes(kind)&&!(u.origin===origin&&['xhr','fetch'].includes(kind)))throw Error();
          data=await read(u.href,kind);
        }
        const headers={'Content-Type':data.type,'Cache-Control':'no-store'};
        if(kind==='document')headers['Content-Security-Policy']="frame-src 'none'; object-src 'none'; form-action 'none'; worker-src 'none'; connect-src https:";
        if(data.cors==='*'||data.cors===origin)headers['Access-Control-Allow-Origin']=data.cors;
        await route.fulfill({status:200,headers,body:data.body});
      }catch{partial=true;await route.abort().catch(()=>{});}
    });
    await page.goto(main.url,{waitUntil:'domcontentloaded',timeout:14000});
    await page.waitForLoadState('load',{timeout:4000}).catch(()=>{partial=true;});
    const settled=await settle(page);
    if(!settled)partial=true;
    for(const entry of await page.evaluate(mediaOnPage))remember(entry);
    if(!actions.length){
      for(let step=1;step<=10;step++){
        const bottom=await page.evaluate(n=>{
          const end=document.documentElement.scrollHeight-innerHeight;
          scrollTo({top:Math.min(end,Math.round(innerHeight*.85*n)),behavior:'instant'});
          return scrollY>=end-2;
        },step);
        if(bottom&&step===1&&await page.evaluate(()=>scrollY===0))break;
        await page.waitForTimeout(160);
        if(bottom||step%3===0)for(const entry of await page.evaluate(mediaOnPage))remember(entry);
        if(bottom)break;
      }
      await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));await page.waitForTimeout(300);
    }
    for(const {action,selector} of actions){
      signal.throwIfAborted();
      const el=page.locator('css='+selector).first();
      if(action==='visible')await el.waitFor({state:'visible'});
      else if(action==='scroll')await el.scrollIntoViewIfNeeded();
      else if(action==='hover')await el.hover();
      else if(action==='click')await el.click();
      else refuse('Unknown browser action.');
      await page.waitForTimeout(300);
    }
    if(!loaded||new URL(page.url()).origin!==origin)refuse('Reference navigation blocked.');
    const report=await page.evaluate(observations);
    for(const entry of await page.evaluate(mediaOnPage))remember(entry);
    if((!report.text&&!media.size)||blocked(report.title)||JSON.stringify(report).length>60000)refuse('Page blocked, empty or invalid. No design verified.');
    const jpeg=Buffer.from(await page.screenshot({type:'jpeg',quality:60,timeout:4500})).toString('base64');
    const capture=captureSchema.parse({source:'reference',width,revision:null,jpeg});
    const inventory=[...media.values()];
    const summary={...report,url:main.url,width,partial,settled,actions:actions.length,mediaCount:inventory.length,
      images:inventory.filter(m=>!['font','media','video'].includes(m.kind)).slice(0,48),
      resources:inventory.filter(m=>['font','media','video'].includes(m.kind)).slice(0,16)};
    // Leave a complete JSON result for the chat transport. All remaining rows are paged via list_media.
    while(JSON.stringify(summary).length>62000&&(summary.images.length||summary.resources.length)){
      if(summary.images.length)summary.images.pop();else summary.resources.pop();
    }
    return {report:summary,inventory,capture};
  }finally{signal.removeEventListener('abort',stop);await browser.close().catch(()=>{});}
}

export function authorize(prompt,raw,image=false,observed=[]){
  const target=address(raw,image).href;
  const allowed=destinations(prompt);
  if(!(image?allowed.images.includes(target)||observed.includes(target):allowed.pages.includes(target)))refuse(image?'Use an image supplied by the client or observed on a consulted page.':'Retry with an exact approved project URL from the system context, including its original path.');
  return target;
}
