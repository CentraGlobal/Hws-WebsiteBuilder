import {resolveAsset} from './assets.mjs';

// Runs inside the isolated page. All observations are untrusted and bounded again in the Worker.
function measure(expectedWidth){
  const issues=[],warnings=[],routes=new Set();
  const root=document.documentElement;
  const visible=el=>el.getClientRects().length&&el.checkVisibility({opacityProperty:true,visibilityProperty:true});
  const label=el=>(el.tagName.toLowerCase()+(el.id?'#'+el.id:'.'+[...el.classList].slice(0,2).join('.'))).slice(0,75);
  const note=(list,msg)=>{if(list.length<12&&!list.includes(msg))list.push(msg.slice(0,180));};
  // Mobile Chromium can expand innerWidth to fit the overflowing element itself.
  if(root.scrollWidth>expectedWidth+1)note(issues,`Horizontal overflow ${root.scrollWidth-expectedWidth}px`);
  if(!document.querySelector('meta[name=viewport]'))note(warnings,'Check mobile viewport');
  if(!document.title.trim()||!root.lang.trim()||document.querySelectorAll('h1').length!==1)note(issues,'Require title, language and one H1');
  if(!document.body.innerText.trim())note(issues,'Empty page');
  if([...document.images].some(img=>img.complete&&!img.naturalWidth&&visible(img)))note(issues,'Broken visible image');
  if([...document.fonts].some(font=>font.status==='error'))note(issues,'Font loading error');
  if([...document.querySelectorAll('video')].some(v=>v.error&&visible(v)))note(issues,'Video playback error');
  if(/^(ar|fa|he|ur)(-|$)/i.test(root.lang)&&getComputedStyle(root).direction!=='rtl')note(issues,'Missing RTL direction');
  const nodes=[...document.querySelectorAll('body *')].slice(0,1800).filter(visible);
  const controls=[],sections=[];
  const luminance=color=>{
    const rgb=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    if(!rgb)return;
    return rgb.slice(1).reduce((sum,c,i)=>{const v=Number(c)/255;return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);},0);
  };
  for(const el of nodes){
    const box=el.getBoundingClientRect(),css=getComputedStyle(el);
    if(box.width<2||box.height<2)continue;
    const id=label(el);
    if((box.left< -2||box.right>expectedWidth+2)&&box.right>0&&box.left<expectedWidth)note(warnings,`Outside viewport: ${id}`);
    if(el.matches('section,header,footer,main>article')){
      sections.push({el,box});
      if(box.height>200&&!el.innerText.trim()&&!el.querySelector('img,video,svg,canvas')&&css.backgroundImage==='none')note(warnings,`Empty section: ${id}`);
    }
    if(el.matches('a,button,input,select,textarea,[role=button]')){
      if(controls.length<120)controls.push({el,box});
      if(Math.min(box.width,box.height)<24)note(warnings,`Small target: ${id}`);
    }
    if(el.matches('form')&&el.querySelector(':invalid')===null&&el.querySelector('input:not([type=hidden]),textarea')&&!el.noValidate)note(warnings,`Check form validation: ${id}`);
    if(el.matches('img')&&el.naturalHeight&&css.objectFit==='fill'&&Math.abs((box.width/box.height)/(el.naturalWidth/el.naturalHeight)-1)>.15)note(warnings,`Distorted image: ${id}`);
    if(el.matches('p,h1,h2,h3,h4,button,label,a,li,span')&&el.innerText?.trim()){
      if((/hidden|clip/.test(css.overflowX)&&el.scrollWidth>el.clientWidth+2||/hidden|clip/.test(css.overflowY)&&el.scrollHeight>el.clientHeight+2)&&css.textOverflow!=='ellipsis')note(warnings,`Clipped text: ${id}`);
      if(css.backgroundImage==='none'){
        const fg=luminance(css.color),bg=luminance(css.backgroundColor);
        if(fg!==undefined&&bg!==undefined&&(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)<3)note(warnings,`Low contrast: ${id}`);
      }
    }
  }
  for(let i=1;i<sections.length;i++){
    const prev=sections[i-1],next=sections[i],gap=next.box.top-prev.box.bottom;
    if(gap>innerHeight*.45&&prev.el.parentElement===next.el.parentElement)note(warnings,`Gap ${Math.round(gap)}px before ${label(next.el)}`);
  }
  for(const [i,{el,box:a}] of controls.entries())for(const {el:other,box:b} of controls.slice(i+1)){
    if(el.contains(other)||other.contains(el))continue;
    const w=Math.min(a.right,b.right)-Math.max(a.left,b.left),h=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);
    if(w>2&&h>2&&w*h>.35*Math.min(a.width*a.height,b.width*b.height))note(warnings,`Overlapping controls: ${label(el)}, ${label(other)}`);
  }
  for(const link of [...document.links].slice(0,300)){
    if(!link.href)continue;
    try{
      const u=new URL(link.href);
      if(u.protocol==='tel:'&&!/^\+?[\d\s().-]{5,}$/.test(decodeURIComponent(u.pathname)))note(issues,'Invalid telephone link');
      if(u.protocol==='mailto:'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u.pathname))note(issues,'Invalid email link');
      if(u.hostname==='wa.me'&&!/^\/\d{6,15}\/?$/.test(u.pathname))note(issues,'Invalid WhatsApp link');
      if(u.origin!==location.origin)continue;
      if(u.pathname===location.pathname&&u.hash&&!u.hash.startsWith('#/')&&!document.getElementById(decodeURIComponent(u.hash.slice(1))))note(warnings,`Missing anchor ${u.hash}`);
      routes.add(u.pathname);
    }catch{note(issues,'Malformed link');}
  }
  return {path:location.pathname.slice(0,300),lang:root.lang.slice(0,80),width:innerWidth,issues,warnings,
    routes:[...routes].slice(0,100),controls:controls.filter(({el})=>!el.closest('[data-hws-consent]')).length,
    buttons:controls.filter(({el})=>!el.closest('[data-hws-consent]')&&el.matches('button,select,input,[role=button]')).length,
    forms:document.forms.length,images:document.images.length,animations:document.getAnimations().length};
}

const hook=name=>`[data-hws-consent="${name}"]`;
async function consent(page,origin,other,tracking){
  const control=name=>page.locator(hook(name));
  const visible=async name=>control(name).waitFor({state:'visible',timeout:1300});
  const use=async name=>control(name).click({timeout:1300});
  const closed=async()=>control('banner').waitFor({state:'hidden',timeout:1300});
  const issues=[];
  let step='first visit';
  try{
    await visible('banner');
    const labels=async()=>Promise.all(['accept','reject','customize','preferences'].map(async name=>control(name).evaluate(el=>(el.innerText?.trim()||el.getAttribute('aria-label')||'').trim())));
    const firstLabels=await labels();
    if(new Set(firstLabels).size!==4)throw Error();
    if(await page.locator('footer '+hook('preferences')).count()!==1)throw Error();
    for(const name of ['accept','reject','customize','preferences']){
      const item=control(name);await visible(name);
      if(!await item.evaluate(el=>el.tabIndex>=0&&!!(el.innerText?.trim()||el.getAttribute('aria-label'))))throw Error();
    }
    step='customize';await use('customize');await visible('save');
    if(await control('analytics').isChecked()||await control('marketing').isChecked())throw Error();
    await page.reload({waitUntil:'load',timeout:3500});await visible('banner');
    step='reject and reload';await use('reject');await closed();
    await page.reload({waitUntil:'load',timeout:3500});await visible('preferences');await page.waitForTimeout(100);await closed();
    const verify=async(analytics,marketing)=>{
      await use('preferences');await visible('save');
      if(await control('analytics').isChecked()!==analytics||await control('marketing').isChecked()!==marketing)throw Error();
    };
    step='selective consent';await verify(false,false);await use('analytics');tracking.analytics=true;await use('save');await closed();
    if(other){step='language change';await page.goto(origin+other,{waitUntil:'load',timeout:3500});}
    else await page.reload({waitUntil:'load',timeout:3500});
    await visible('preferences');await closed();await verify(true,false);
    step='withdrawal';await use('analytics');tracking.analytics=false;await use('save');await closed();
    await page.reload({waitUntil:'load',timeout:3500});await visible('preferences');await verify(false,false);
    step='accept all';await page.context().clearCookies();await page.evaluate(()=>{localStorage.clear();sessionStorage.clear();});
    await page.goto(origin+(other??'/'),{waitUntil:'load',timeout:3500});await visible('banner');
    if(other&&(await labels()).every((label,i)=>label===firstLabels[i]))issues.push('Consent controls not translated');
    tracking.analytics=true;tracking.marketing=true;await use('accept');await closed();
    await page.reload({waitUntil:'load',timeout:3500});await visible('preferences');await verify(true,true);
  }catch{issues.push(`Consent check failed: ${step}`);}
  return issues;
}

export async function auditSite(page,files,origin,width,options,tracking){
  const widths=width===390?[320,375,430,768]:[1024,1366,1920];
  const views=[];
  async function inspect(w){
    const data=await page.evaluate(measure,w);
    if(data.width!==w)data.issues.push('Use a responsive viewport meta tag');
    for(const path of data.routes){
      if(!resolveAsset(files,path)&&data.issues.length<16)data.issues.push(`Missing internal destination: ${path.slice(0,120)}`);
    }
    delete data.routes;views.push({...data,width:w});
  }
  await inspect(width);
  for(const w of widths){
    await page.setViewportSize({width:w,height:w<800?844:900});await page.waitForTimeout(110);await inspect(w);
  }
  await page.setViewportSize({width,height:width<800?844:900});
  const routes=new Set(options.routes);
  for(const file of files.keys())if(/\.html?$/.test(file)&&!/(^|\/)(404|500|_not-found)\.html$/.test(file))routes.add('/'+file.replace(/(^|\/)index\.html$/,'$1'));
  routes.delete('/');
  for(const path of [...routes].slice(0,16)){
    if(!resolveAsset(files,path)){
      views[0].issues.push(`Missing requested route: ${path.slice(0,120)}`);continue;
    }
    await page.goto(origin+path,{waitUntil:'load',timeout:3500});await page.waitForTimeout(100);await inspect(width);
  }
  if(routes.size>16)views[0].warnings.push(`Partial route audit: 16 of ${routes.size}`);
  const other=views.find(v=>v.lang&&v.lang!==views[0].lang)?.path;
  if(options.consent){
    await page.goto(origin+'/',{waitUntil:'load',timeout:3500});
    views[0].issues.push(...await consent(page,origin,other,tracking));
    if(tracking.blocked.size)views[0].issues.push(`Tracking before consent or after withdrawal: ${[...tracking.blocked].join(', ')}`);
  }
  return views;
}
