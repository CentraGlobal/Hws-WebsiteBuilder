import { expect, test } from '@playwright/test';
import { AgentRuntime, approvedPreview } from '../src/edge/automation';
import { chooseOption, createTestProject } from './helpers';

const origin='http://127.0.0.1:8803';
const headers={origin,'content-type':'application/json'};
const prompt='  Analyse https://example.org/ avec les outils du modèle.\nÉcris les fichiers dans la structure que tu choisis.  ';
const input=(name:string)=>({kind:'automation',name,model:'fixture/native-stack',prompt,requestId:crypto.randomUUID()});

test('pas de runtime : aucun substitut ; aperçu sur une origine d’isolation approuvée uniquement', async()=>{
  await expect(new AgentRuntime({},'a'.repeat(64)).capabilities()).rejects.toMatchObject({status:503});
  const env={DEMO_MODE:'1',HWS_AGENT_PREVIEW_ORIGINS:'http://localhost:8802,http://127.0.0.1:8803'};
  expect(approvedPreview(env,origin,'http://localhost:8802/preview')).toBe('http://localhost:8802/preview');
  for (const url of [`${origin}/preview`,'https://not-approved.example.com/','javascript:alert(1)','http://user:pass@localhost:8802/preview']) expect(approvedPreview(env,origin,url)).toBeUndefined();
});

test('création Hostinger → espace d’agents : consigne intacte, activité native, fichiers et navigateur isolé',async({page},info)=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByRole('button',{name:'Créer un site',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Créer un site'});
  await dialog.getByLabel('Nom du site').fill('Atelier orienté agents');
  await chooseOption(page,dialog.getByRole('combobox',{name:'Modèle IA',exact:true}),'Modèle du runtime de recette');
  await dialog.getByLabel('Prompt complet').fill(prompt);
  const posted=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/projects');
  await dialog.getByRole('button',{name:'Démarrer l’agent'}).click();
  expect((await posted).postDataJSON()).toEqual({...input('Atelier orienté agents'),requestId:expect.any(String)});
  await expect(page).toHaveURL(/\/editor\//);
  await expect(page.getByRole('heading',{name:'Atelier orienté agents'})).toBeVisible();
  const id=page.url().split('/').at(-1);
  expect((await page.request.get(`/api/projects/${id}/build`)).status()).toBe(404);
  expect((await page.request.get(`/api/projects/${id}/workspace`)).status()).toBe(404);
  await expect(page.getByText('Résultat de la fixture')).toBeVisible();
  const nav=page.getByRole('navigation',{name:'Vues du workspace'});
  await nav.getByRole('button',{name:'Fichiers'}).click();
  await page.getByRole('button',{name:'src',exact:true}).click();
  await page.getByRole('button',{name:'client.ts',exact:true}).click();
  await expect(page.getByText('export const result = "créé par le runtime";', {exact:true})).toBeVisible();
  await nav.getByRole('button',{name:'Aperçu',exact:true}).click();
  await expect(page.locator('iframe[title="Aperçu isolé du projet"]')).toHaveAttribute('sandbox','allow-scripts');
  await expect(page.frameLocator('iframe').getByRole('heading',{name:'Rendu séparé'})).toBeVisible();
  await nav.getByRole('button',{name:'Outils'}).click();
  await expect(page.getByText('MCP · playwright')).toBeVisible();
  await expect(page.getByText('Non connecté', {exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('workspace-outils.png')});
  await page.reload();
  await expect(page.getByRole('heading',{name:'Atelier orienté agents'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Publier le site'})).toHaveCount(0);
});

test('actions de session et choix ponctuel ; isolation inter-espace, chemins et ancien moteur refusés',async({page,browser})=>{
  await page.request.get('/api/projects');
  const data=input('Atelier actions');
  const created=await page.request.post('/api/projects',{headers,data});
  expect(created.status()).toBe(201);
  const {id}=await created.json();
  expect((await (await page.request.post('/api/projects',{headers,data})).json()).id).toBe(id);
  expect((await page.request.post('/api/projects',{headers,data:{...data,prompt:'nouveau texte'}})).status()).toBe(409);
  expect((await page.request.post('/api/projects',{headers,data:{name:'Ancien',model:'gpt-test',prompt:prompt.trim(),requestId:crypto.randomUUID()}})).status()).toBe(422);
  const api=`/api/projects/${id}/automation`;
  expect((await page.request.get(`${api}/file?${new URLSearchParams({path:'../.dev.vars'})}`)).status()).toBe(422);
  const stranger=await browser.newContext({baseURL:origin});
  try { await stranger.request.get('/api/projects'); expect((await stranger.request.get(api)).status()).toBe(404); }
  finally { await stranger.close(); }
  await page.goto(`/editor/${id}`);
  await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByLabel('Votre consigne').fill('Examine la référence, puis attends ma confirmation.');
  await page.getByRole('button',{name:'Envoyer',exact:true}).click();
  await expect(page.getByText('Autoriser webfetch ?')).toBeVisible();
  await page.getByRole('button',{name:'Autoriser une fois'}).click();
  await expect(page.getByText('Autorisation ponctuelle reçue.')).toBeVisible();
  await page.getByRole('button',{name:'Arrêter',exact:true}).click();
  await expect(page.getByText('Session disponible',{exact:true})).toBeVisible();
});

test('l’aperçu hors liste est refusé et le workspace reste lisible au toucher',async({browser})=>{
  for(const viewport of [{width:320,height:740},{width:390,height:844},{width:430,height:932},{width:844,height:390}]) {
    const context=await browser.newContext({viewport,hasTouch:true,reducedMotion:'reduce',baseURL:origin});
    try {
      await context.request.get('/api/projects');
      const {id}=await (await context.request.post('/api/projects',{headers,data:input('Refus de l’aperçu')})).json();
      const page=await context.newPage();
      await page.goto(`/editor/${id}?mode=preview`);
      await page.getByRole('button',{name:'Refuser l’optionnel'}).tap();
      await expect(page.getByText(/Aucun aperçu isolé/)).toBeVisible();
      await expect(page.locator('iframe')).toHaveCount(0);
      await page.getByRole('button',{name:'Activité',exact:true}).tap();
      await expect(page.getByLabel('Votre consigne')).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await context.close(); }
  }
});

test('le véritable éditeur d’un brouillon hérité n’ouvre plus le composeur HWS ; aucun repli ni nouveau brouillon',async({page})=>{
  const project=await createTestProject(page.request,'Hébergement conservé','blank');
  const before=await (await page.request.get(`${project.api}/workspace`)).json();
  const blocked=/\/assistant\/models|\/assistant\/threads\/[^/]+\/messages|\/api\/models|\/automation\/prompts/;
  const requests:string[]=[];
  page.on('request', request => { if(blocked.test(request.url())) requests.push(request.url()); });
  await page.goto(project.editor);
  await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  const terminal=page.getByRole('region',{name:'Terminal de l’agent'});
  await expect(terminal).toContainText('Aucune session reliée à ce projet');
  await expect(page.getByRole('button',{name:'Ajouter une référence web'})).toHaveCount(0);
  await expect(page.getByRole('combobox',{name:'Action du Studio'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Modèle IA',exact:true})).toHaveCount(0);
  await terminal.getByLabel('Votre consigne').fill(prompt);
  await terminal.getByLabel('Votre consigne').press('Control+Enter');
  await expect(terminal.getByRole('button',{name:'Envoyer',exact:true})).toBeDisabled();
  await page.reload();
  await expect(terminal.getByLabel('Votre consigne')).toHaveValue(prompt);
  await page.getByRole('button',{name:'Anciennes conversations',exact:true}).click();
  const archived=page.getByRole('dialog',{name:'Anciennes conversations'});
  await expect(archived.getByText('Aucun message archivé.')).toBeVisible();
  await expect(archived.getByRole('button',{name:'Envoyer',exact:true})).toHaveCount(0);
  const {threads:[thread]}=await (await page.request.get(`${project.api}/assistant/threads`)).json();
  for(const path of [`/assistant/threads/${thread.id}/messages`,'/files/agent','/vision','/build/retry']) {
    expect((await page.request.post(project.api+path,{headers,data:{}})).status()).toBe(410);
  }
  expect(requests).toEqual([]);
  expect(await (await page.request.get(`${project.api}/workspace`)).json()).toEqual(before);
});

test('une session explicitement reliée reçoit les messages du terminal du même projet, sans lire ses fichiers historiques',async({page})=>{
  const project=await createTestProject(page.request,'Brouillon lié','business');
  const before=await (await page.request.get(`${project.api}/workspace`)).json();
  const mock=await page.request.post('http://127.0.0.1:8802/__fixture/attach',{headers:{Authorization:'Bearer fixture-runtime-credential-not-a-secret'},data:{id:project.id}});
  expect(mock.status()).toBe(200);
  await page.goto(project.editor);
  await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  const terminal=page.getByRole('region',{name:'Terminal de l’agent'});
  await expect(terminal.getByText('Session disponible',{exact:true})).toBeVisible();
  await terminal.getByLabel('Votre consigne').fill(prompt);
  const path=`${project.api}/automation/prompts`;
  const actual=page.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname===path);
  await terminal.getByRole('button',{name:'Envoyer',exact:true}).click();
  expect((await actual).postDataJSON()).toEqual({model:'fixture/native-stack',prompt,requestId:expect.any(String)});
  await expect(terminal.getByText('Autoriser webfetch ?')).toBeVisible();
  await page.getByRole('navigation',{name:'Vues du workspace'}).getByRole('button',{name:'Fichiers',exact:true}).click();
  await expect(page.getByRole('button',{name:'src',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'site.json',exact:true})).toHaveCount(0);
  await expect(terminal.getByLabel('Votre consigne')).toBeVisible();
  expect(await (await page.request.get(`${project.api}/workspace`)).json()).toEqual(before);
  await expect(page).toHaveURL(new RegExp(`${project.editor}$`));
});

test('AI Builder : sélectionner un modèle au premier envoi, puis en changer sans recréer le site',async({page})=>{
  const project=await createTestProject(page.request,'Site conservé','blank');
  const before=await (await page.request.get(`${project.api}/workspace`)).json();
  const models=Array.from({length:32},(_,i)=>({id:`demo/test-${i}`,label:`IA de recette ${i}`,provider:i%2?'A':'B'}));
  const capabilities={runtime:'Test catalogue',canStart:true,canCreate:true,tools:[],models,agents:['build','plan','hws-web-architect']};
  const sent:unknown[]=[];
  let chosen='';
  await page.route('**/api/automation',route=>route.fulfill({json:{mode:'automation',capabilities}}));
  await page.route(`**${project.api}/automation**`,async route=>{
    const path=new URL(route.request().url()).pathname;
    if (path.endsWith('/capabilities')) return route.fulfill({json:capabilities});
    if (path.endsWith('/start')||path.endsWith('/prompts')) {
      const data=route.request().postDataJSON();sent.push(data);chosen=data.model;
      return route.fulfill({status:202,json:{accepted:true}});
    }
    return chosen ? route.fulfill({json:{state:'idle',name:'Site conservé',model:chosen,steps:[],permissions:[]}}) : route.fulfill({status:404,json:{error:'Absent'}});
  });
  await page.goto(project.editor);
  await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  for (const i of [28,17]) {
    const profile=page.getByRole('combobox',{name:'Agent',exact:true});
    await chooseOption(page,profile,i===28?'Plan':'HWS Web Architect');
    if(i===28)await expect(page.getByText(/Lecture seule · aucune écriture/)).toBeVisible();
    const button=page.getByRole('button',{name:'Modèle IA',exact:true});
    await button.click();
    const picker=page.getByRole('dialog',{name:'Catalogue des modèles IA'});
    await picker.getByRole('searchbox').fill(`test-${i}`);
    await picker.getByRole('button',{name:models[i].label,exact:true}).click();
    await expect(button).toContainText(models[i].label);
    await page.getByLabel('Votre consigne').fill(prompt);
    const expected=i===28?'/automation/start':'/automation/prompts';
    const outgoing=page.waitForRequest(req=>req.method()==='POST'&&req.url().endsWith(expected));
    await page.getByRole('button',{name:'Envoyer',exact:true}).click();await outgoing;
    await expect(page.getByLabel('Votre consigne')).toHaveValue('');
    await expect(page.getByText('Session disponible',{exact:true})).toBeVisible();
  }
  expect(sent).toEqual([28,17].map(i=>({requestId:expect.any(String),model:models[i].id,prompt,agent:i===28?'plan':'hws-web-architect'})));
  expect(await (await page.request.get(`${project.api}/workspace`)).json()).toEqual(before);
});

test('le profil de création est distinct du modèle et ne livre aucun guide dans le navigateur',async({page})=>{
  const data={mode:'automation',capabilities:{runtime:'Recette',canCreate:true,agents:['build','plan','hws-web-architect'],models:[{id:'fixture/native-stack',label:'Modèle de recette',provider:'Test'}],tools:[]}};
  await page.route('**/api/automation',route=>route.fulfill({json:data}));
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByRole('button',{name:'Créer un site',exact:true}).click();
  const form=page.getByRole('dialog',{name:'Créer un site'});
  await form.getByLabel('Nom du site').fill('Site de recette');
  await chooseOption(page,form.getByRole('combobox',{name:'Agent',exact:true}),'HWS Web Architect');
  await chooseOption(page,form.getByRole('combobox',{name:'Modèle IA',exact:true}),'Modèle de recette');
  await form.getByLabel('Prompt complet').fill('Projet de recette indépendant');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const post=page.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname==='/api/projects');
  await form.getByRole('button',{name:'Démarrer l’agent'}).click();
  expect((await post).postDataJSON()).toEqual({name:'Site de recette',model:'fixture/native-stack',agent:'hws-web-architect',prompt:'Projet de recette indépendant',kind:'automation',requestId:expect.any(String)});
});
