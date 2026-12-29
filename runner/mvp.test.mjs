// Real local Studio, CloudProject, queue, Chromium, Docker and local R2.
// Only scripted inference. No external repository, payment or DNS mutation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {setTimeout as wait} from 'node:timers/promises';
import {chromium} from 'playwright';
import {unstable_dev} from 'wrangler';
import {isolatedKit} from './isolated.mjs';
import {brief,edit,verifyVisitor} from './mvp-journey.mjs';

const local={local:true,ip:'127.0.0.1',port:0,inspectorPort:0,logLevel:'none',envFiles:['/dev/null'],persist:false,
  experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}};

test('MVP local : premier prompt dans le Studio → génération → publication → correction → incident → restauration',{timeout:210000},async t=>{
  const key=randomUUID(),kit=await isolatedKit();
  let agent;
  const bridge=createServer(async(req,res)=>{
    try{
      if(req.method==='GET'&&/^\/__hws_preview\/[a-f0-9]{64}\/[a-f0-9]{48}\//.test(req.url)){
        const view=await fetch(`http://127.0.0.1:${agent.port}${req.url}`,{redirect:'error',headers:{Authorization:`Bearer ${key}`}});
        for(const k of ['content-type','content-security-policy','referrer-policy','cache-control'])if(view.headers.has(k))res.setHeader(k,view.headers.get(k));
        res.writeHead(view.status);return res.end(Buffer.from(await view.arrayBuffer()));
      }
      if(req.url!=='/'||req.method!=='POST'||req.headers.authorization!==`Bearer ${key}`)return res.writeHead(403).end();
      const body=[];for await(const part of req)body.push(part);
      const input=JSON.parse(Buffer.concat(body)),signal=AbortSignal.timeout(70000);
      if(!['compile','browser'].includes(input.task))return res.writeHead(400).end();
      const result=input.task==='compile'?await kit.build(input.files,input.output,signal):
        await kit.inspect(input.assets,{width:input.width,route:input.route,actions:input.actions},signal,input.audit);
      res.end(JSON.stringify(result));
    }catch{res.writeHead(502).end();}
  });
  bridge.listen(0,'127.0.0.1');await once(bridge,'listening');
  const port=bridge.address().port,preview=`http://localhost:${port}`;
  let studio,browser;
  t.after(async()=>{await browser?.close();await studio?.stop();await agent?.stop();bridge.close();});
  agent=await unstable_dev('runner/cloudflare/fixture.mjs',{...local,config:'runner/cloudflare/fixture.jsonc',vars:{
    TEST_MVP:'1',TEST_KEY:key,TEST_KIT:`http://127.0.0.1:${port}/`,TEST_VITE:kit.installed.vite,PREVIEW_ORIGIN:preview}});
  studio=await unstable_dev('src/edge/index.ts',{...local,config:'wrangler.jsonc',vars:{DEMO_MODE:'1',AI_MODE:'off',AI_GATEWAY_DISCOVERY:'off',
    HWS_AGENT_LOCAL_TOKEN:key,HWS_AGENT_LOCAL_ORIGIN:`http://127.0.0.1:${agent.port}`,HWS_AGENT_PREVIEW_ORIGINS:preview}});
  const origin=`http://127.0.0.1:${studio.port}`;
  browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(12000);
  const button=name=>page.getByRole('button',{name,exact:true});
  await page.goto(origin);await button('Refuser l’optionnel').click();
  await button('Créer un site').click();
  const dialog=page.getByRole('dialog',{name:'Créer un site'});
  await dialog.getByLabel('Prompt complet').fill(brief);
  const start=dialog.getByRole('button',{name:'Créer mon site',exact:true});
  const created=page.waitForResponse(r=>r.url()===origin+'/api/projects'&&r.request().method()==='POST');
  await start.click();const response=await created;
  assert.equal(response.request().postDataJSON().prompt,brief);assert.equal(response.status(),201);
  await page.waitForURL(/\/editor\/[a-f0-9-]{36}$/);
  const id=new URL(page.url()).pathname.split('/').at(-1);
  const api=origin+`/api/projects/${id}/automation`;
  const get=async(path='')=>{const r=await page.request.get(api+path);assert.equal(r.status(),200);return r.json();};
  async function settle(turn){
    for(let n=0;n<250;n++){
      const s=await get();if(s.turn===turn&&!['running','queued'].includes(s.state))return s;
      await wait(300);
    }
    assert.fail('Délai de génération dépassé');
  }
  async function review(turn,hours){
    const s=await settle(turn);
    assert.equal(s.state,'idle',`${s.pauseReason} ${s.steps.at(-1)?.title}`);
    assert.ok(s.selected&&s.verifiedRelease===s.selected);assert.equal(s.review.decision,'verified');
    assert.equal(s.progress.verified,s.progress.total);assert.equal(s.conversationSize,turn*2);
    const frame=page.frameLocator('iframe[title="Aperçu isolé du projet"]');
    assert.ok(s.preview,'aperçu absent');
    await frame.getByText(hours,{exact:true}).waitFor();
    await frame.getByRole('button',{name:'Menu',exact:true}).click();await frame.getByText('Visiter',{exact:true}).waitFor();
    return s.selected;
  }
  const send=async prompt=>{
    await page.getByLabel('Votre consigne',{exact:true}).fill(prompt);
    const pending=page.waitForResponse(r=>r.url()===api+'/prompts'&&r.request().method()==='POST');
    await button('Envoyer').click();assert.equal((await pending).status(),202);
  };
  async function publish(rid,previous){
    await button('Publier').click();const confirm=button('Confirmer la publication');await confirm.waitFor();
    assert.equal((await get('/hosting')).current,previous);await confirm.click();
    await page.getByRole('link',{name:'Ouvrir mon site'}).waitFor();
    const live=await get('/hosting');assert.equal(live.current,rid);
    await page.keyboard.press('Escape');return live;
  }
  await page.reload();
  const first=await review(1,'Samedi 10 h – 16 h');
  assert.equal((await get('/hosting')).current,undefined);
  const live=await publish(first,undefined);
  await verifyVisitor(browser,live.url,first,false);
  await send(edit);const second=await review(2,'Samedi 10 h – 17 h');assert.notEqual(first,second);
  await verifyVisitor(browser,live.url,first,false);
  const updated=await publish(second,first);assert.equal(updated.url,live.url);
  await verifyVisitor(browser,updated.url,second,true);
  const original=await get('/file?path=index.html');
  assert.equal(original.revision,4);
  await button('Fichiers').click();await button('index.html').click();
  const editor=page.getByRole('textbox',{name:'Code de index.html'});
  await editor.click();await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(original.text.replace('</html>','<script type="module" src="/missing.js"></script></html>'));
  await button('Sauvegarder').click();
  await button('Corriger l’erreur').waitFor({timeout:40000});
  const failed=await get();assert.equal(failed.turn,2);assert.equal(failed.repairable,true);
  assert.equal(failed.selected,second);assert.equal(failed.build.phase,'failed');
  const repair=page.waitForResponse(r=>r.url()===api+'/repair');await button('Corriger l’erreur').click();
  assert.equal((await repair).status(),202);
  const fixed=await review(3,'Samedi 10 h – 17 h');assert.notEqual(fixed,second);
  assert.equal((await get('/file?path=index.html')).text,original.text);
  assert.equal((await get('/hosting')).current,second);
  await send('quota');const blocked=await settle(4);
  // The simulated provider accepted prepare_work, then refused generation.
  assert.equal(blocked.pauseReason,'quota');assert.equal(blocked.calls,1);assert.equal(blocked.selected,fixed);
  await page.reload();assert.equal((await get('/hosting')).current,second);
  const reopened=await get();assert.equal(reopened.state,'paused');assert.equal(reopened.calls,blocked.calls);
  const decide=(action,rid,generation)=>page.request.post(api+'/hosting',{headers:{origin},data:{action,rid,generation}});
  assert.equal((await decide('rollback',first,live.generation)).status(),409);
  await verifyVisitor(browser,live.url,second,true);
  const rollback=await decide('rollback',first,updated.generation);assert.equal(rollback.status(),200);
  await verifyVisitor(browser,live.url,first,false);
  assert.equal((await decide('offline',first,(await rollback.json()).generation)).status(),200);
  const visitor=await browser.newPage();assert.equal((await visitor.goto(live.url)).status(),404);
});
