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
export const importTool=['import_image','Import a JPEG, PNG or WebP supplied in the brief or observed among the reference images. Use only assets with reuse rights. Choose a NEW local image path and reference it locally.',{url:{type:'string',maxLength:400},path:{type:'string',minLength:1,maxLength:220}}];
export class ReferenceFailure extends Error {}
const refuse=message=>{throw new ReferenceFailure(message);};

// Keep references scoped to the current brief. Avoid treating an email, a local file,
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
      const u=publicPage(explicit?raw:'https://'+raw);
      if(!u)continue;
      const clause=line.slice(0,match.index).split(/[.;!?]\s+/).at(-1);
      if(passive.test(clause)||/^\s*(?:link only|lien uniquement)\b/i.test(line))continue;
      if(/\.(?:jpe?g|png|webp)$/i.test(u.pathname)||/^\s*import_image:/i.test(line))images.push(u.href);
      else if(!/\.(?:mp4|mov|svg|pdf|zip|gif|avif|woff2?)$/i.test(u.pathname))pages.push(u.href);
    }
  }
  return {pages:[...new Set(pages)].slice(0,maxWebPages),images:[...new Set(images)].slice(0,6)};
}

const kinds={document:['text/html'],script:['text/javascript','application/javascript','application/x-javascript'],
  stylesheet:['text/css'],font:['application/font-woff','font/woff','font/woff2','font/ttf','font/otf'],
  image:['image/png','image/jpeg','image/webp','image/gif','image/avif','image/svg+xml'],
  import:['image/jpeg','image/png','image/webp'],xhr:['application/json','text/plain'],fetch:['application/json','text/plain']};
const site=host=>host.replace(/^www\./,'');
function address(raw){
  const u=publicPage(raw);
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
    const start=address(raw);let current=start;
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
        current=address(new URL(location,current).href);
        if(site(current.hostname)!==site(start.hostname))refuse('Redirect to another site. Ask for the final public URL.');
        continue;
      }
      const type=res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      const limit=kind==='document'?1_200_000:4_000_000;
      if(res.status!==200||!res.body||!kinds[kind].includes(type)||Number(res.headers.get('content-length'))>limit){
        await res.body?.cancel();refuse(`Public resource unavailable or invalid (HTTP ${res.status}).`);
      }
      const chunks=[];let count=0;
      for await(const chunk of res.body){
        remaining-=chunk.byteLength;count+=chunk.byteLength;
        if(remaining<0||count>limit)refuse('Public resource too large.');
        chunks.push(chunk);
      }
      return {url:current.href,type,body:Buffer.concat(chunks),cors:res.headers.get('access-control-allow-origin')};
    }
    refuse('Too many redirects.');
  };
}

export async function staticPage(resource){
  let title='',text='',description='',skip=0;
  const html=new HTMLRewriter()
    .on('title',{text(t){title=(title+t.text).slice(0,200);}})
    .on('meta[name="description"]',{element(e){description=e.getAttribute('content')?.slice(0,400)??'';}})
    .on('script,style,template,noscript',{element(e){skip++;e.onEndTag(()=>skip--);}})
    .on('body',{text(t){if(!skip&&text.length<16000)text+=t.text+(t.lastInTextNode?' ':'');}});
  await html.transform(new Response(resource.body,{headers:{'Content-Type':'text/html;charset=utf-8'}})).arrayBuffer();
  text=text.replace(/\s+/g,' ').trim().slice(0,12000);
  if(!text||blocked(title))refuse('No usable text. Try browse_web or ask for a public reference.');
  return {url:resource.url,title,description,text,staticHTML:true};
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
    controls:visible('button,summary,[role=button]',20).map(el=>({label:label(el),id:el.id.slice(0,70)})),
    images:visible('img',16).map(el=>({src:clean(el.currentSrc||el.src),alt:label(el),width:el.naturalWidth,height:el.naturalHeight})).filter(i=>i.src)};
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
    if(context.routeWebSocket)await context.routeWebSocket('**/*',ws=>ws.close());
    await context.route('**/*',async route=>{
      try{
        const request=route.request(),kind=request.resourceType(),u=address(request.url());
        if(request.method()!=='GET'||request.frame()!==page.mainFrame())throw Error();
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
    await page.waitForTimeout(450);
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
    if(!report.text||blocked(report.title)||JSON.stringify(report).length>60000)refuse('Page blocked, empty or invalid. No design verified.');
    const jpeg=Buffer.from(await page.screenshot({type:'jpeg',quality:60,timeout:4500})).toString('base64');
    const capture=captureSchema.parse({source:'reference',width,revision:null,jpeg});
    return {report:{...report,url:main.url,width,partial,actions:actions.length},capture};
  }finally{signal.removeEventListener('abort',stop);await browser.close().catch(()=>{});}
}

export function authorize(prompt,raw,image=false,observed=[]){
  const target=address(raw).href;
  const allowed=destinations(prompt);
  if(!(image?allowed.images.includes(target)||observed.includes(target):allowed.pages.includes(target)))refuse(image?'Use an image supplied by the client or observed on a consulted page.':'Use an exact HTTPS page from the current client request.');
  return target;
}
