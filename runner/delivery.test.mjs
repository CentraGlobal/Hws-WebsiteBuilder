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
    if(action==='models')return [{id:model,label:'Recette isolée',provider:'Test',vision:true}];
    if(input.messages.at(-1).role==='tool') {
      if(input.captures?.length) {
        const {revision}=input.captures[0];
        const pair=input.captures.filter(c=>c.source==='preview');
        const journey=input.captures.find(c=>c.source==='journey');
        const report=JSON.parse(input.messages.at(-1).content);
        if(pair.some(c=>!c.jpeg.startsWith('/9j/'))||!pair.some(c=>c.width===390)||!pair.some(c=>c.width===1440)||
          !journey||journey.revision!==revision||!report.layout?.landmarks.length)throw Error('Preuves incomplètes');
        return {tool_calls:[tool('review_project',{revision,checks:[{requirement:'Parcours',status:'verified',evidence:'Deux largeurs et interaction au toucher'}]})]};
      }
      return {content:'Fin du scénario de recette.'};
    }
    const text=input.messages.at(-1).content;
    if(text==='SSR') return {tool_calls:[
      write('package.json',JSON.stringify({private:true,scripts:{build:'next build --webpack'},dependencies:{next:kit.installed.next,react:kit.installed.react,'react-dom':kit.installed['react-dom']}})),
      write('next.config.mjs','export default {experimental:{cpus:1}}'),
      write('app/layout.jsx',`export default function Layout({children}){return <html lang="fr"><body>{children}</body></html>}`),
      write('app/page.jsx',`import Button from './Button'; export const dynamic='force-dynamic';export default function Page(){return <main><h1>Page serveur</h1><p id="stamp">{Date.now()}</p><Button/></main>}`),
      write('app/Button.jsx',`'use client'; import React from 'react'; export default function Button(){const [open,set]=React.useState(false);const [ready,setReady]=React.useState(false);React.useEffect(()=>setReady(true),[]);return <button disabled={!ready} id="toggle" onClick={()=>set(true)}>{open?'Réussi':'Tester SSR'}</button>}`),
      tool('start_next',{}),tool('browser_session',{route:'/',width:390,actions:[{action:'click',selector:'#toggle',value:''}]})]};
    const pkg={private:true,dependencies:{react:kit.installed.react,'react-dom':kit.installed['react-dom'],vite:kit.installed.vite},scripts:{build:'vite build'}};
    const html=`<!doctype html><html lang="fr"><head><title>${text}</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${text==='Gamma'?'<img src="/images/visuel.webp" alt="Test local">':''}<div id="app"></div><script type="module" src="/main.jsx"></script></body></html>`;
    const component=`import React from 'react'; import {createRoot} from 'react-dom/client'; function App(){const [seen,set]=React.useState(false);return <main><h1>${text}</h1>${text==='Gamma'?'<img src="/images/visuel.webp" alt="Image React"/>':''}<button id="toggle" onClick={()=>set(true)}>Tester</button>{seen&&<p id="result">Action réussie</p>}</main>} createRoot(document.querySelector('#app')).render(<App/>);`;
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
      assert.equal(await page.getByRole('button',{name:'Options avancées'}).count(),0);
      await page.getByRole('combobox',{name:'Agent',exact:true}).waitFor();
      assert.equal(await page.getByRole('combobox',{name:'Agent',exact:true}).innerText(),'HWS Web Architect');
      return {page,base:`/api/projects/${id}/automation`};
    }
    const state=async p=>(await api(p.page,p.base)).json();
    const hosting=async p=>(await api(p.page,p.base+'/hosting')).json();
    const decide=(p,action,rid,generation)=>api(p.page,p.base+'/hosting',{action,rid,generation});
    async function awaitBuild(p,broken=false,ssr=false) {
      for(let n=0;n<300;n++) {
        const snapshot=await state(p);
        assert.deepEqual(snapshot.permissions,[]);
        assert.ok(!JSON.stringify(snapshot).includes('base64,'));
        assert.notEqual(snapshot.state,'failed');
        if(snapshot.state==='idle') {
          assert.equal(snapshot.build?.phase,broken?'failed':'ready',JSON.stringify(snapshot.build));
          if(!broken) {
            assert.equal(snapshot.inspection?.actions,ssr?1:2,JSON.stringify(snapshot.steps));
            assert.equal(snapshot.review?.decision,'verified');assert.equal(snapshot.review.revision,snapshot.revision);
          } else assert.notEqual(snapshot.review?.decision,'verified');
          return snapshot.selected;
        }
        await new Promise(r=>setTimeout(r,250));
      }
      throw Error('Build timed out');
    }
    async function send(p,prompt) {
      const result=await api(p.page,p.base+'/prompts',{model,prompt,expectedTurn:(await state(p)).turn,requestId:randomUUID()});
      assert.equal(result.status(),202);
    }
    const a=await create('Alpha',1365);
    const first=await awaitBuild(a);
    if(process.env.HWS_WEBKIT_CHECK==='1') {
      const safari=await webkit.launch();
      try {
        const ctx=await safari.newContext({storageState:await a.page.context().storageState(),viewport:{width:390,height:844},hasTouch:true});
        const phone=await ctx.newPage();phone.setDefaultTimeout(12000);
        await phone.goto(a.page.url());
        await phone.getByRole('button',{name:'Voir l’aperçu',exact:true}).tap();
        const frame=phone.frameLocator('iframe[title="Aperçu isolé du projet"]');
        await frame.locator('#toggle').tap();await frame.locator('#result').waitFor();
      }finally{await safari.close();}
    }
    const preview=a.page.frameLocator('iframe[title="Aperçu isolé du projet"]');
    await preview.getByText('Tester').click();await preview.getByText('Action réussie').waitFor();
    await a.page.getByRole('button',{name:'Versions',exact:true}).click();
    await a.page.getByRole('button',{name:'Vue téléphone'}).click();
    await a.page.getByRole('dialog').locator('img').evaluate(img=>img.decode());
    await a.page.keyboard.press('Escape');
    if(process.env.HWS_QA_DIR) await a.page.screenshot({path:join(process.env.HWS_QA_DIR,'versions-desktop.png')});
    await a.page.getByRole('button',{name:'Publier cette version',exact:true}).click();
    assert.equal((await hosting(a)).generation,0);
    await a.page.getByRole('button',{name:'Confirmer',exact:true}).click();
    await a.page.getByRole('dialog').getByText('Site en ligne',{exact:true}).waitFor();
    await a.page.keyboard.press('Escape');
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
    const other=await awaitBuild(b);
    await b.page.getByRole('button',{name:'Versions',exact:true}).tap();
    await b.page.getByText('Votre brouillon',{exact:true}).waitFor();
    await b.page.getByRole('button',{name:'Vue ordinateur'}).waitFor();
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
    await b.page.getByRole('button',{name:'Publier',exact:true}).tap();
    assert.equal((await hosting(b)).current,undefined);
    await b.page.getByRole('button',{name:'Confirmer la publication'}).tap();
    await b.page.getByText('Site en ligne',{exact:true}).waitFor();
    const popup=b.page.waitForEvent('popup');
    await b.page.getByRole('link',{name:'Ouvrir mon site'}).tap();
    const deployed=await popup;
    await deployed.getByRole('heading',{name:'Beta'}).waitFor({timeout:15000});
    assert.equal(await deployed.evaluate(()=>window.opener===null),true);
    assert.equal((await hosting(b)).current,other);
    await deployed.close();
    const distinct=await hosting(b);assert.notEqual(distinct.url,live.url);await check(distinct.url,'Beta');
    await a.page.getByRole('button',{name:'Activité',exact:true}).click();
    await a.page.getByRole('button',{name:'Journal',exact:true}).click();
    const button=name=>a.page.getByRole('button',{name,exact:true});
    const before=await state(a);
    const edit={action:'save',revision:before.revision,path:'main.jsx',text:'interdit'};
    assert.equal((await api(b.page,a.base+'/sources',edit)).status(),404);
    await button('Fichiers').click();await button('main.jsx').click();
    const code=a.page.getByRole('textbox',{name:'Code de main.jsx'});
    await code.waitFor();assert.equal(await button('Sauvegarder').count(),0);
    await code.click();await a.page.keyboard.press('End');await a.page.keyboard.insertText('// abandon');
    await button('Sauvegarder').waitFor();await button('index.html').click();await button('main.jsx').click();
    await code.waitFor();assert.equal(await button('Sauvegarder').count(),0);
    const original=await (await api(a.page,a.base+'/file?path=main.jsx')).json();
    assert.ok(!original.text.includes('abandon'));
    await code.click();await a.page.keyboard.press('ControlOrMeta+a');await a.page.keyboard.insertText(original.text.replace('Alpha','Privé'));
    await button('Sauvegarder').click();await button('Sauvegarder').waitFor({state:'detached'});
    await button('Activité').click();await preview.getByRole('heading',{name:'Privé'}).waitFor({timeout:45000});
    assert.equal((await state(a)).calls,before.calls);assert.equal((await hosting(a)).current,first);
    assert.equal((await api(a.page,a.base+'/sources',edit)).status(),409);await check(live.url,'Alpha');
    await button('Restaurer l’étape précédente').click();await button('Restaurer le brouillon').click();
    await preview.getByRole('heading',{name:'Alpha'}).waitFor({timeout:45000});
    assert.equal((await state(a)).revision,before.revision+2);assert.equal((await hosting(a)).current,first);
    const upload=a.page.getByRole('button',{name:'Importer des images'});
    await upload.waitFor();
    const chooser=a.page.waitForEvent('filechooser');await upload.click();
    const png=await a.page.screenshot({clip:{x:0,y:0,width:64,height:48}});
    await (await chooser).setFiles({name:'visuel.png',mimeType:'image/png',buffer:png});
    await a.page.getByText(/1 photo ajoutée/).waitFor();
    const imagePath='/image?path=public%2Fimages%2Fvisuel.webp';
    const saved=await api(a.page,a.base+imagePath);assert.equal(saved.status(),200);assert.equal(saved.headers()['content-type'],'image/webp');
    assert.equal((await api(b.page,a.base+imagePath)).status(),404);
    assert.equal((await a.page.request.post(origin+a.base+imagePath,{headers:{origin,'content-type':'image/png'},data:png})).status(),409);
    await a.page.getByRole('button',{name:'Fichiers',exact:true}).click();
    for(const name of ['public','images','visuel.webp'])await a.page.getByRole('button',{name,exact:true}).click();
    await a.page.getByRole('img',{name:'public/images/visuel.webp'}).evaluate(img=>img.decode());
    await a.page.getByRole('button',{name:'Activité',exact:true}).click();
    const beforeBuild=await state(a);assert.equal(beforeBuild.imagesAdded,true);
    await a.page.getByRole('button',{name:'Recompiler sans appel IA'}).click();
    await a.page.getByLabel('Dossier de sortie').fill('dist');
    await a.page.getByRole('button',{name:'Autoriser cette compilation'}).click();
    await a.page.getByText('Aperçu compilé · contrôles techniques effectués',{exact:true}).last().waitFor();
    for(let n=0;n<100&&(await state(a)).selected===beforeBuild.selected;n++)await new Promise(r=>setTimeout(r,200));
    const afterBuild=await state(a);assert.notEqual(afterBuild.selected,beforeBuild.selected);
    assert.equal(afterBuild.imagesAdded,false);assert.equal(afterBuild.calls,beforeBuild.calls);
    assert.equal((await hosting(a)).current,first);
    await send(a,'Gamma');const second=await awaitBuild(a);
    if(process.env.HWS_WEBKIT_CHECK==='1') {
      const safari=await webkit.launch();
      try {
        const ctx=await safari.newContext({storageState:await a.page.context().storageState(),viewport:{width:390,height:844},hasTouch:true,reducedMotion:'reduce'});
        const phone=await ctx.newPage();phone.setDefaultTimeout(12000);
        await phone.goto(a.page.url());
        await phone.getByRole('button',{name:'Voir l’aperçu',exact:true}).tap();
        const frame=phone.frameLocator('iframe[title="Aperçu isolé du projet"]');
        for(const label of ['Test local','Image React']) {
          assert.equal(await frame.getByAltText(label).evaluate(async img=>{await img.decode();return img.naturalWidth;}),64);
        }
        await frame.locator('#toggle').tap();await frame.locator('#result').waitFor();
      } finally {await safari.close();}
    }
    const loaded=site.waitForResponse(response=>new URL(response.url()).pathname==='/images/visuel.webp');
    assert.equal((await decide(a,'publish',second,1)).status(),200);await check(live.url,'Gamma');
    assert.equal(await site.getByAltText('Test local').evaluate(async img=>{await img.decode();return img.naturalWidth;}),64);
    assert.ok((await loaded.then(response=>response.body())).equals(await saved.body()));
    await send(a,'Broken');assert.equal(await awaitBuild(a,true),second);
    assert.equal((await decide(a,'publish',second,2)).status(),422);await check(live.url,'Gamma');
    assert.equal((await decide(a,'rollback',first,2)).status(),200);await check(live.url,'Alpha');
    assert.equal((await decide(a,'offline',first,3)).status(),200);
    assert.equal((await site.goto(live.url)).status(),404);await check(distinct.url,'Beta');
    const c=await create('SSR',1365);
    c.page.on('pageerror',e=>console.log('SSR page error',e.message.slice(0,150)));
    c.page.on('response',r=>{if(r.status()>=400)console.log('SSR status',r.status(),new URL(r.url()).pathname);});
    await awaitBuild(c,false,true);
    await c.page.getByRole('button',{name:'Arrêter le serveur'}).waitFor();
    const frame=c.page.frameLocator('iframe[title="Aperçu isolé du projet"]');
    await frame.getByRole('button',{name:'Tester SSR'}).click();await frame.getByText('Réussi').waitFor();
    await c.page.getByRole('button',{name:'Arrêter le serveur'}).click();
    await c.page.getByText(/Votre aperçu apparaîtra ici/).waitFor();
    assert.equal((await hosting(c)).generation,0);
  } finally {await browser?.close();await worker?.stop();await agent.stop();}
});
