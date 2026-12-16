import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {join} from 'node:path';
import {unstable_dev} from 'wrangler';
import {chromium,webkit} from 'playwright';
import {localAgent} from './local-agent.mjs';
import {isolatedKit} from './isolated.mjs';
import {workspacePath} from '../src/site/automation.ts';
import {guideNames,knowledge} from './profiles.mjs';

const model='test/isolated';
const token=randomUUID();
const origin='http://127.0.0.1:8813';
const previewOrigin='http://localhost:8814';
const api=(page,path,data)=>page.request.fetch(origin+path,{method:data?'POST':'GET',headers:{origin},data});
const tool=(name,args)=>({type:'function',id:randomUUID(),function:{name,arguments:JSON.stringify(args)}});
const write=(path,content)=>tool('write_file',{path,content});
function fixture(kit) {
  return async (action,input)=>{
    if(action==='models')return [{id:model,label:'Recette isolée',provider:'Test'}];
    if(input.messages.at(-1).role==='tool')return {content:'Fin du scénario de recette.'};
    const text=input.messages.at(-1).content;
    if(text==='SSR') return {tool_calls:[
      write('package.json',JSON.stringify({private:true,scripts:{build:'next build --webpack'},dependencies:{next:kit.installed.next,react:kit.installed.react,'react-dom':kit.installed['react-dom']}})),
      write('next.config.mjs','export default {experimental:{cpus:1}}'),
      write('app/layout.jsx',`export default function Layout({children}){return <html lang="fr"><body>{children}</body></html>}`),
      write('app/page.jsx',`import Button from './Button'; export const dynamic='force-dynamic';export default function Page(){return <main><h1>Page serveur</h1><p id="stamp">{Date.now()}</p><Button/></main>}`),
      write('app/Button.jsx',`'use client'; import React from 'react'; export default function Button(){const [open,set]=React.useState(false);const [ready,setReady]=React.useState(false);React.useEffect(()=>setReady(true),[]);return <button disabled={!ready} id="toggle" onClick={()=>set(true)}>{open?'Réussi':'Tester SSR'}</button>}`),
      tool('start_next',{}),tool('browser_session',{route:'/',width:390,actions:[{action:'click',selector:'#toggle',value:''}]})]};
    const pkg={private:true,dependencies:{react:kit.installed.react,'react-dom':kit.installed['react-dom'],vite:kit.installed.vite},scripts:{build:'vite build'}};
    const html=`<!doctype html><html lang="fr"><head><title>${text}</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="/main.jsx"></script></body></html>`;
    const component=`import React from 'react'; import {createRoot} from 'react-dom/client'; function App(){const [seen,set]=React.useState(false);return <main><h1>${text}</h1><button id="toggle" onClick={()=>set(true)}>Tester</button>{seen&&<p id="result">Action réussie</p>}</main>} createRoot(document.querySelector('#app')).render(<App/>);`;
    return {tool_calls:[write('package.json',JSON.stringify(pkg)),write('index.html',html),write('main.jsx',text==='Broken'?'invalid syntax }':component),
      tool('build_project',{directory:'dist'}),...(text==='Broken'?[]:[tool('browser_session',{width:390,route:'/',actions:[{action:'click',selector:'#toggle',value:''},{action:'visible',selector:'#result',value:''}]})])]};
  };
}

test('Studio → service → Docker → Chromium → transfert R2 → deux espaces, échec, restauration et retrait', {timeout:210000},async()=>{
  const kit=await isolatedKit();
  const guides=knowledge(Object.fromEntries(guideNames.map(name=>[name,'Guide privé de recette : '+name])));
  const agent=localAgent({token,kit,inference:fixture(kit),safePath:workspacePath,database:':memory:',previewOrigin,guides});
  agent.server.listen(0,'127.0.0.1');await once(agent.server,'listening');
  agent.previewServer.listen(8814,'127.0.0.1');await once(agent.previewServer,'listening');
  let worker,browser;
  try {
    worker=await unstable_dev('src/edge/index.ts',{config:'wrangler.jsonc',envFiles:['/dev/null'],local:true,ip:'127.0.0.1',port:8813,inspectorPort:0,logLevel:'none',persist:false,
      vars:{DEMO_MODE:'1',AI_MODE:'off',AI_GATEWAY_DISCOVERY:'off',AI_GATEWAY_TOKEN:'',HWS_AGENT_LOCAL_ORIGIN:`http://127.0.0.1:${agent.server.address().port}`,HWS_AGENT_LOCAL_TOKEN:token,HWS_AGENT_PREVIEW_ORIGINS:previewOrigin},
      experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}});
    browser=await chromium.launch();
    async function create(name,width) {
      const ctx=await browser.newContext({viewport:{width,height:844},hasTouch:width<800});
      const page=await ctx.newPage();page.setDefaultTimeout(15000);
      await page.request.get(origin+'/api/projects');
      await page.goto(origin);await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
      const created=await api(page,'/api/projects',{kind:'automation',name,model,prompt:name,agent:'hws-web-architect',requestId:randomUUID()});
      assert.equal(created.status(),201);
      const {id}=await created.json();
      await page.goto(`${origin}/editor/${id}`);
      await page.getByRole('combobox',{name:'Agent',exact:true}).waitFor();
      assert.equal(await page.getByRole('combobox',{name:'Agent',exact:true}).innerText(),'HWS Web Architect');
      return {page,base:`/api/projects/${id}/automation`};
    }
    const state=async p=>(await api(p.page,p.base)).json();
    const hosting=async p=>(await api(p.page,p.base+'/hosting')).json();
    const decide=(p,action,rid,generation)=>api(p.page,p.base+'/hosting',{action,rid,generation});
    async function approve(p,broken=false,ssr=false) {
      const btn=p.page.getByRole('button',{name:'Autoriser une fois'});
      await btn.click();
      for(let n=0;n<300;n++) {
        const snapshot=await state(p);
        if(snapshot.state==='idle') {
          assert.equal(snapshot.build?.phase,broken?'failed':'ready',JSON.stringify(snapshot.build));
          if(!broken) assert.equal(snapshot.inspection?.actions,ssr?1:2,JSON.stringify(snapshot.steps));
          return snapshot.selected;
        }
        await new Promise(r=>setTimeout(r,250));
      }
      throw Error('Build timed out');
    }
    async function send(p,prompt) {
      const result=await api(p.page,p.base+'/prompts',{model,prompt,requestId:randomUUID()});
      assert.equal(result.status(),202);
    }
    const a=await create('Alpha',1365);
    const first=await approve(a);
    if(process.env.HWS_WEBKIT_CHECK==='1') {
      const safari=await webkit.launch();
      try {
        const ctx=await safari.newContext({storageState:await a.page.context().storageState(),viewport:{width:390,height:844},hasTouch:true});
        const phone=await ctx.newPage();phone.setDefaultTimeout(12000);
        await phone.goto(a.page.url());
        await phone.getByRole('button',{name:'Aperçu',exact:true}).tap();
        const frame=phone.frameLocator('iframe[title="Aperçu isolé du projet"]');
        await frame.locator('#toggle').tap();await frame.locator('#result').waitFor();
      }finally{await safari.close();}
    }
    const preview=a.page.frameLocator('iframe[title="Aperçu isolé du projet"]');
    await preview.getByText('Tester').click();await preview.getByText('Action réussie').waitFor();
    await a.page.getByRole('button',{name:'Versions',exact:true}).click();
    await a.page.getByRole('button',{name:'Capture 390 px'}).click();
    await a.page.getByRole('dialog').locator('img').evaluate(img=>img.decode());
    await a.page.keyboard.press('Escape');
    if(process.env.HWS_QA_DIR) await a.page.screenshot({path:join(process.env.HWS_QA_DIR,'versions-desktop.png')});
    await a.page.getByRole('button',{name:'Publier cette version',exact:true}).click();
    assert.equal((await hosting(a)).generation,0);
    await a.page.getByRole('button',{name:'Confirmer',exact:true}).click();
    await a.page.getByRole('link',{name:'Ouvrir la version diffusée'}).waitFor();
    const live=await hosting(a);assert.equal(live.current,first);
    assert.equal((await (await api(a.page,'/api/projects')).json()).projects[0].agentSite,live.url);
    const site=await browser.newPage();site.setDefaultTimeout(8000);
    async function check(url,text) {
      const response=await site.goto(url);assert.equal(response.status(),200);
      await site.getByRole('heading',{name:text}).waitFor();await site.locator('#toggle').click();await site.locator('#result').waitFor();
    }
    await check(live.url,'Alpha');
    assert.equal((await site.goto(live.url+'api/projects')).status(),404);
    assert.equal((await decide(a,'offline',first,0)).status(),409);
    const b=await create('Beta',390);
    assert.equal((await api(b.page,a.base+'/hosting')).status(),404);
    assert.equal((await api(b.page,a.base+`/proofs/${first}/390`)).status(),404);
    assert.equal((await decide(b,'publish',first,0)).status(),422);
    const other=await approve(b);
    await b.page.getByRole('button',{name:'Versions',exact:true}).tap();
    await b.page.getByText('Version de travail').waitFor();
    await b.page.getByRole('button',{name:'Capture 1440 px'}).waitFor();
    await b.page.getByText('Site privé',{exact:true}).waitFor();
    await b.page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.innerText==='Publier cette version'&&!b.disabled));
    for(const [width,height] of [[320,740],[430,932],[844,390],[768,1024],[1024,768],[1440,900],[1920,1080],[390,844]]) {
      await b.page.setViewportSize({width,height});
      assert.equal(await b.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`overflow at ${width}`);
      const tabs=await b.page.locator('.agent-workbench-nav button').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().y));
      assert.equal(new Set(tabs).size,1,`wrapped tabs at ${width}`);
    }
    if(process.env.HWS_QA_DIR) await b.page.screenshot({path:join(process.env.HWS_QA_DIR,'versions-mobile.png'),fullPage:true});
    assert.equal(await b.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.equal((await decide(b,'publish',other,0)).status(),200);
    const distinct=await hosting(b);assert.notEqual(distinct.url,live.url);await check(distinct.url,'Beta');
    await a.page.getByRole('button',{name:'Activité',exact:true}).click();
    await send(a,'Gamma');const second=await approve(a);
    assert.equal((await decide(a,'publish',second,1)).status(),200);await check(live.url,'Gamma');
    await send(a,'Broken');assert.equal(await approve(a,true),second);
    assert.equal((await decide(a,'publish',second,2)).status(),422);await check(live.url,'Gamma');
    assert.equal((await decide(a,'rollback',first,2)).status(),200);await check(live.url,'Alpha');
    assert.equal((await decide(a,'offline',first,3)).status(),200);
    assert.equal((await site.goto(live.url)).status(),404);await check(distinct.url,'Beta');
    const c=await create('SSR',1365);
    c.page.on('pageerror',e=>console.log('SSR page error',e.message.slice(0,150)));
    c.page.on('response',r=>{if(r.status()>=400)console.log('SSR status',r.status(),new URL(r.url()).pathname);});
    await approve(c,false,true);
    await c.page.getByRole('button',{name:'Arrêter le serveur'}).waitFor();
    const frame=c.page.frameLocator('iframe[title="Aperçu isolé du projet"]');
    await frame.getByRole('button',{name:'Tester SSR'}).click();await frame.getByText('Réussi').waitFor();
    await c.page.getByRole('button',{name:'Arrêter le serveur'}).click();
    await c.page.getByText(/Aucun aperçu isolé/).waitFor();
    assert.equal((await hosting(c)).generation,0);
  } finally {await browser?.close();await worker?.stop();await agent.stop();}
});
