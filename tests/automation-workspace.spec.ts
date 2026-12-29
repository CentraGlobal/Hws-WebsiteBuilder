import { expect, test } from '@playwright/test';
import { AgentRuntime, approvedPreview,placementFor } from '../src/edge/automation';
import { chooseOption, createTestProject } from './helpers';

const origin='http://127.0.0.1:8803';
const headers={origin,'content-type':'application/json'};
const prompt='  Analyse https://example.org/ avec les outils du modèle.\nÉcris les fichiers dans la structure que tu choisis.  ';
const input=(name:string)=>({kind:'automation',name,model:'fixture/native-stack',prompt,requestId:crypto.randomUUID()});

test('Conversation : afficher uniquement le solde après chaque réponse, zéro compris',async({page})=>{
  const project=await createTestProject(page.request,'Solde client','blank');
  const model='openai/example';
  await page.route(`**${project.api}/automation**`,route=>{
    if(route.request().url().endsWith('/hosting'))return route.fulfill({json:{canPublish:false,generation:0,history:[]}});
    if(route.request().url().endsWith('/capabilities'))return route.fulfill({json:{runtime:'Test',metered:true,canCreate:true,models:[{id:model,label:'Test',provider:'openai'}],tools:[]}});
    return route.fulfill({json:{state:'idle',model,permissions:[],steps:[
      {type:'message',id:'a',speaker:'agent',text:'Première réponse',creditsRemaining:42},
      {type:'message',id:'b',speaker:'user',text:'Suite'},
      {type:'message',id:'c',speaker:'agent',text:'Réponse finale',creditsRemaining:0},
    ]}});
  });
  await page.goto(project.editor);await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  const messages=page.locator('.agent-message');
  await expect(messages.nth(0)).toContainText('Crédits restants : 42');
  await expect(messages.nth(1)).not.toContainText('Crédits restants');
  await expect(messages.nth(2)).toContainText('Crédits restants : 0');
  await expect(page.getByText(/jetons|tokens|réservation maximale/i)).toHaveCount(0);
});

test('Versions : présenter une sauvegarde retardée sans la confondre avec la version courante',async({page})=>{
  const project=await createTestProject(page.request,'Copie privée','blank');
  const model='fixture/site';
  await page.route(`**${project.api}/automation**`,route=>{
    const url=route.request().url();
    if(url.endsWith('/hosting'))return route.fulfill({json:{canPublish:false,generation:0,history:[]}});
    if(url.endsWith('/capabilities'))return route.fulfill({json:{runtime:'Test',canCreate:true,models:[{id:model,label:'Test',provider:'Test'}],tools:[]}});
    return route.fulfill({json:{state:'idle',model,revision:7,steps:[],permissions:[],backup:{status:'delayed',at:Date.now()-3600000,revision:6}}});
  });
  await page.goto(project.editor);await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByRole('button',{name:'Versions',exact:true}).click();
  await expect(page.getByText(/Copie de secours retardée/)).toContainText('révision 6');
});

test('Domaine personnalisé : instructions DNS, vérification et déconnexion confirmée',async({page})=>{
  const project=await createTestProject(page.request,'Domaine privé','blank');
  const model='fixture/site',proof=crypto.randomUUID(),host='www.atelier.example.org';
  let current:null|{host:string;proof:string;target:string;status:string}=null;
  const actions:string[]=[];
  await page.route(`**${project.api}/automation**`,route=>{
    const request=route.request(),url=request.url();
    if(url.endsWith('/hosting'))return route.fulfill({json:{canPublish:true,generation:1,history:[],domains:true}});
    if(url.endsWith('/domain')){
      if(request.method()==='POST'){
        const value=request.postDataJSON();actions.push(value.action);
        if(value.action==='add'){expect(value.host).toBe(host);current={host,proof,target:'connect.example.org',status:'dns'};}
        else {expect(value.proof).toBe(proof);if(value.action==='remove')current=null;else if(current)current.status='active';}
      }
      return route.fulfill({body:JSON.stringify(current),contentType:'application/json'});
    }
    if(url.endsWith('/capabilities'))return route.fulfill({json:{runtime:'Test',canCreate:true,models:[{id:model,label:'Test',provider:'Test'}],tools:[]}});
    return route.fulfill({json:{state:'idle',model,revision:1,steps:[],permissions:[]}});
  });
  await page.goto(project.editor);await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByRole('button',{name:'Versions',exact:true}).click();
  const box=page.getByLabel('Domaine personnalisé');
  await box.getByLabel('Sous-domaine du site').fill(host);await box.getByText('Connecter',{exact:true}).click();
  await expect(box).toContainText(proof);await box.getByText('Vérifier DNS et SSL').click();await expect(box).toContainText('Domaine connecté');
  await box.getByText('Déconnecter',{exact:true}).click();await page.getByRole('button',{name:'Annuler'}).click();
  expect(actions).toEqual(['add','check']);await box.getByText('Déconnecter',{exact:true}).click();await page.getByText('Confirmer le retrait').click();
  await expect(box.getByLabel('Sous-domaine du site')).toBeVisible();expect(actions).toEqual(['add','check','remove']);
});

test('publication : suivi serveur après rechargement, sans nouvelle demande ni succès anticipé',async({page})=>{
  const project=await createTestProject(page.request,'Atelier publication','blank');
  const rid=crypto.randomUUID(),operation=crypto.randomUUID(),model='fixture/site';
  let phase='',posts=0;
  await page.route(`**${project.api}/automation**`,route=>{
    const req=route.request();
    if(req.url().endsWith('/hosting')){
      if(req.method()==='POST'){
        posts++;expect(req.postDataJSON()).toEqual({action:'publish',rid,generation:0});phase='saving';
      }
      return route.fulfill({json:{canPublish:true,generation:phase==='online'?1:0,history:[],
        ...(phase?{deployment:{id:operation,rid,phase}}:{}),
        ...(phase==='online'?{current:rid,url:'https://atelier.example.test/'}:{})}});
    }
    if(req.url().endsWith('/capabilities'))return route.fulfill({json:{runtime:'Test',canCreate:true,models:[{id:model,label:'Test',provider:'Test'}],tools:[]}});
    const checks=[390,1440].map(width=>({width,overflow:false,title:'Atelier',h1:1,lang:'fr'}));
    return route.fulfill({json:{state:'idle',model,revision:1,selected:rid,versions:[{rid,revision:1,checks}],steps:[],permissions:[],build:{phase:'ready',revision:1}}});
  });
  await page.goto(project.editor);await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByRole('button',{name:'Publier',exact:true}).click();expect(posts).toBe(0);
  await page.getByRole('button',{name:'Confirmer la publication'}).click();
  const dialog=page.getByRole('dialog',{name:'Mise en ligne du site'});
  await expect(dialog.getByRole('status')).toContainText('Enregistrement');
  await expect(dialog.getByRole('link')).toHaveCount(0);
  phase='deploying';await page.reload();
  await expect(dialog.getByRole('status')).toContainText('Mise en ligne');
  phase='verifying';await expect(dialog.getByRole('status')).toContainText('Vérification');
  await expect(dialog.getByRole('link')).toHaveCount(0);
  phase='online';await expect(dialog.getByRole('link')).toHaveAttribute('href','https://atelier.example.test/');
  await expect(dialog.getByRole('progressbar')).toHaveAttribute('value','100');
  expect(posts).toBe(1);
});

test('les cartes AI Builder montrent le hero compilé et conservent un repli sans génération',async({page},info)=>{
  await page.request.get('/api/projects');
  const created=await page.request.post('/api/projects',{headers,data:input('Hero de recette')});
  expect(created.status()).toBe(201);
  const {id}=await created.json();
  const rid=crypto.randomUUID();let proofs=0,posts=0;
  const jpeg=await page.screenshot({type:'jpeg'});
  await page.route(`**/api/projects/${id}/automation**`,route=>{
    if(route.request().method()!=='GET'){posts++;return route.abort();}
    if(route.request().url().includes('/proofs/')){proofs++;return route.fulfill({contentType:'image/jpeg',body:jpeg});}
    return route.fulfill({json:{state:'idle',model:'fixture/native-stack',steps:[],permissions:[],selected:rid,versions:[{rid}]}});
  });
  await page.goto('/');await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  const image=page.getByRole('img',{name:'Aperçu de la page d’accueil : Hero de recette'});
  await expect(image).toBeVisible();await image.evaluate((img:HTMLImageElement)=>img.decode());
  await expect(image).toHaveAttribute('src',/^blob:/);
  for(const [width,height] of [[320,740],[390,844],[844,390],[1440,900]]) {
    await page.setViewportSize({width,height});
    expect(await image.evaluate(el=>getComputedStyle(el).objectFit==='cover'&&getComputedStyle(el).objectPosition==='50% 0%'&&document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:info.outputPath(`hero-card-${width}.png`)});
  }
  expect(proofs).toBe(1);expect(posts).toBe(0);
  await page.route(`**/api/projects/${id}/automation**`,route=>route.fulfill({status:503,json:{error:'Indisponible'}}));
  await page.reload();
  await expect(page.getByRole('img',{name:'Aperçu de la page d’accueil : Hero de recette'})).toHaveCount(0);
  await expect(page.getByText('Suivre la création du site',{exact:true})).toBeVisible();
});

test('répartition : le site reste sur son moteur après redimensionnement, une panne ne crée pas de deuxième fil',async()=>{
  const visits:string[]=[];
  const service=(name:string)=>({fetch:async()=>{visits.push(name);return Response.json({state:'idle',model:'fixture/agent',steps:[],permissions:[]});}});
  const env={HWS_AGENT:service('default'),HWS_POOL_A:service('A'),HWS_POOL_B:service('B'),HWS_AGENT_POOL:'HWS_POOL_A,HWS_POOL_B'};
  const id='00000001-431e-4783-913b-d422b869b101';
  const assigned=placementFor(env,id);
  expect(assigned).toBe('HWS_POOL_B');
  env.HWS_AGENT_POOL='HWS_POOL_A';
  await new AgentRuntime(env,'a'.repeat(64),assigned).snapshot(id);
  await expect(new AgentRuntime({...env,HWS_POOL_B:undefined},'a'.repeat(64),assigned).snapshot(id)).rejects.toMatchObject({status:503});
  await new AgentRuntime(env,'a'.repeat(64),placementFor(env,id)).snapshot(id);
  expect(visits).toEqual(['B','A']);
});

test('aperçu privé : reprise après une session séparée sans exposer le ticket',async({page})=>{
  const project=await createTestProject(page.request,'Aperçu privé','blank');
  const host='https://hws-site-builder-preview.test.workers.dev';
  let ready=false;
  await page.route(`**${project.api}/automation`,route=>route.fulfill({json:{
    state:'idle',steps:[],permissions:[],revision:1,turn:0,calls:0,preview:host+'/__hws_preview/test/ticket/',
  }}));
  await page.route(`${host}/**`,route=>route.fulfill({contentType:'text/html',body:ready
    ? `<button onclick="this.textContent='Ouvert'">Menu</button><script>parent.postMessage('hws:preview:loaded','*')</script>`:''}));
  await page.goto(project.editor);
  await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  const link=page.getByRole('link',{name:'Vérifier mon accès'});
  await expect(link).toHaveAttribute('href',host+'/access-ready',{timeout:12000});
  ready=true;
  await link.click();
  await page.bringToFront();
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  const menu=page.frameLocator('iframe[title="Aperçu isolé du projet"]').getByRole('button');
  await menu.click();
  await expect(menu).toHaveText('Ouvert');
  await expect(link).toHaveCount(0);
});

test('pause après vérification : accès tactile à l’aperçu et préparation sans envoi',async({browser},info)=>{
  const context=await browser.newContext({baseURL:origin,hasTouch:true,reducedMotion:'reduce'});
  try {
    const page=await context.newPage();
    const project=await createTestProject(page.request,'Session en pause','blank');
    const model='fixture/native-stack',selected=crypto.randomUUID();
    const capabilities={runtime:'Recette',agents:['build','plan'],models:[{id:model,label:'Modèle de recette',provider:'Test',vision:true}],canCreate:true,tools:[{id:'import_image',state:'declared'}],generationMode:'provider'};
    const snapshot={name:'Recette',state:'paused',model,turn:3,canRetry:true,steps:[{type:'message',id:'a',speaker:'user',text:'Ajuste la page d’accueil.'}],permissions:[],revision:20,selected,versions:[{rid:selected,revision:20}],
      calls:36,pauseReason:'quota',review:{decision:'incomplete',revision:20,checks:0},
      preview:'http://localhost:8802/preview',build:{phase:'ready',revision:20,detail:'Version privée vérifiée'}};
    let posts=0;
    await page.route(`**${project.api}/automation**`,route=>{
      if(route.request().method()!=='GET'){posts++;return route.abort();}
      return route.fulfill({json:route.request().url().endsWith('capabilities')?capabilities:snapshot});
    });
    await page.route(snapshot.preview,route=>route.fulfill({contentType:'text/html; charset=utf-8',body:'<h1>Essai privé</h1>'}));
    await page.goto(project.editor);await page.getByRole('button',{name:'Refuser l’optionnel'}).tap();
    const pause=page.getByRole('region',{name:'Suite de la session'});
    for(const [width,height] of [[320,740],[390,844],[430,932],[844,390],[768,1024],[1365,850]]) {
      await page.setViewportSize({width,height});
      await expect(pause.getByRole('button',{name:'Réessayer'})).toBeEnabled();
      await expect(page.getByText(/36 réponses du modèle|captures du site et des références|Brouillon privé|Voir l’aperçu|Préparer la suite|Conversation du site/)).toHaveCount(0);
      await expect(page.getByRole('button',{name:'Options avancées',exact:true})).toHaveCount(0);
      await expect(page.getByRole('combobox',{name:'Agent',exact:true})).toBeVisible();
      await expect(page.getByRole('combobox',{name:'Modèle IA',exact:true})).toBeVisible();
      await page.getByRole('button',{name:'Journal',exact:true}).tap();
      await expect(page.getByText(/36 réponses du modèle/)).toBeVisible();
      await expect(page.getByText(/Revue incomplète/)).toBeVisible();
      await page.getByRole('button',{name:'Journal',exact:true}).tap();
      await expect(pause).toContainText('Une limite du service de création');
      await expect(page.getByText('Exécution interrompue')).toHaveCount(0);
      expect(await pause.getByRole('button').evaluateAll(buttons=>buttons.every(b=>b.clientWidth>=b.scrollWidth&&b.clientHeight>=b.scrollHeight&&b.getBoundingClientRect().height>=44&&document.documentElement.scrollWidth<=innerWidth))).toBe(true);
      await page.screenshot({path:info.outputPath(`pause-${width}.png`)});
      if(width<=900)await page.getByRole('button',{name:'Voir l’aperçu',exact:true}).tap();
      await expect(page.frameLocator('iframe').getByText('Essai privé')).toBeVisible();
      await page.getByRole('button',{name:'Activité',exact:true}).tap();
      const field=page.getByLabel('Votre consigne');
      await expect(field).toHaveValue('');
      await expect(page.getByLabel('Budget de génération')).toHaveCount(0);
      await expect(page.getByText(/Aucun plafond HWS/)).toHaveCount(0);
      const upload=page.getByRole('button',{name:'Importer des images'});
      await expect(upload).toBeVisible();
      expect(await upload.evaluate(el=>el.getBoundingClientRect().height>=44&&el.getBoundingClientRect().width>=44&&el.clientWidth>=el.scrollWidth&&document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      const chooser=page.waitForEvent('filechooser');await upload.tap();await (await chooser).setFiles([]);
      await page.screenshot({path:info.outputPath(`provider-${width}.png`)});
      await field.fill('');
    }
    snapshot.revision=21;await page.reload();
    await expect(page.getByText('L’aperçu affiche la version précédente.')).toBeVisible();await expect(page.getByText(/Revue incomplète/)).toHaveCount(0);expect(posts).toBe(0);
  } finally {await context.close();}
});

test('Collaboration : suivre la première mission, différer une demande et confirmer un conflit sans double envoi',async({page})=>{
  const project=await createTestProject(page.request,'Espace partagé','blank');
  const model='fixture/native-stack',runId=crypto.randomUUID(),posts:string[]=[];
  const prompt='Supprime le menu de la page Home';
  const base={model,agent:'build',steps:[{type:'message',id:'a',speaker:'user',text:'Ajoute un menu sur la page Home'}],permissions:[],calls:1,revision:11,turn:7};
  let id='',confirmed=false;
  await page.route(`**${project.api}/automation**`,route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(path.endsWith('/capabilities'))return route.fulfill({json:{runtime:'Test',collaboration:true,agents:['build'],models:[{id:model,label:'Test',provider:'Test'}],canCreate:true,tools:[]}});
    if(req.method()==='POST'){
      const body=req.postDataJSON();posts.push(path.split('/').at(-1)!);
      if(path.endsWith('/defer')){expect(body).toMatchObject({prompt,expectedTurn:7,runId});id=body.requestId;}
      if(path.endsWith('/follow')){expect(body).toEqual({action:'approve',id,revision:12});confirmed=true;}
      return route.fulfill({status:202,json:{accepted:true}});
    }
    return route.fulfill({json:confirmed?{...base,state:'idle',turn:8}:id?{...base,state:'paused',revision:12,followUp:{id,prompt,reason:'Cette action supprimerait le nouveau menu.',stage:'confirm'}}:{...base,state:'running',runId,canDefer:true,progress:{total:3,verified:1}}});
  });
  await page.goto(project.editor);await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await expect(page.getByText('Ajoute un menu sur la page Home')).toBeVisible();
  await expect(page.getByText(/1 \/ 3 points vérifiés/)).toBeVisible();
  await page.getByLabel('Votre consigne').fill(prompt);await expect(page.getByRole('button',{name:'Envoyer',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Mettre en attente'}).click();
  await expect(page.getByText('Cette action supprimerait le nouveau menu.')).toBeVisible();expect(posts).toEqual(['defer']);
  await page.getByRole('button',{name:'Appliquer malgré le risque'}).click();await expect(page.getByText('Confirmation nécessaire')).toHaveCount(0);
  expect(posts).toEqual(['defer','follow']);
});

test('file partagée : état visible et arrêt ciblé sur mobile sans nouvel envoi',async({page})=>{
  const project=await createTestProject(page.request,'File partagée','blank');
  const model='fixture/native-stack',runId=crypto.randomUUID();
  const base={model,steps:[],permissions:[],calls:0,revision:1,turn:1};
  const posts:Array<[string,unknown]>=[];
  await page.route(`**${project.api}/automation**`,route=>{
    const req=route.request();
    if(req.method()!=='GET'){
      posts.push([new URL(req.url()).pathname,req.postDataJSON()]);
      return route.fulfill({status:202,json:{accepted:true}});
    }
    if(req.url().endsWith('capabilities'))return route.fulfill({json:{runtime:'Recette',models:[{id:model,label:'Test',provider:'Test'}],canCreate:true,tools:[]}});
    return route.fulfill({json:posts.length?{...base,state:'failed',error:'Travail arrêté.'}:
      {...base,state:'queued',runId,waitingSince:Date.now()-1000,retryAt:Date.now()+3000}});
  });
  await page.setViewportSize({width:320,height:740});
  await page.goto(project.editor);await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  const notice=page.locator('.agent-workbench-status').getByText(/En file d’attente/);
  await expect(notice).toBeVisible();
  const stop=page.getByRole('button',{name:'Arrêter',exact:true});
  await expect(stop).toBeEnabled();
  expect(await stop.evaluate(el=>el.getBoundingClientRect().height>=44&&document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await stop.click();await expect(notice).toHaveCount(0);
  expect(posts).toEqual([[`${project.api}/automation/abort`,{runId}]]);
});

test('génération longue : relance uniquement au clic, sans transmettre le brouillon',async({browser},info)=>{
  const context=await browser.newContext({baseURL:origin,hasTouch:true,reducedMotion:'reduce'});
  try {
    const page=await context.newPage();
    const project=await createTestProject(page.request,'Réponse longue','blank');
    const model='fixture/native-stack';
    const capabilities={runtime:'Recette',models:[{id:model,label:'Test',provider:'Test'}],canCreate:true,tools:[]};
    const base={model,steps:[],permissions:[],calls:6,revision:11,turn:7};
    let posts=0,paused=false,receiving=false;
    await page.route(`**${project.api}/automation**`,route=>{
      if(route.request().method()!=='GET'){
        posts++;expect(route.request().url()).toMatch(/\/automation\/retry$/);
        expect(route.request().postDataJSON()).toEqual({requestId:expect.any(String),expectedTurn:7,revision:11});
        paused=false;return route.fulfill({status:202,json:{accepted:true}});
      }
      const snapshot=paused?{...base,state:'paused',canRetry:true,pauseReason:'upstream_timeout'}:
        {...base,state:'running',inference:{receiving,seconds:107}};
      return route.fulfill({json:route.request().url().endsWith('capabilities')?capabilities:snapshot});
    });
    await page.setViewportSize({width:390,height:844});
    await page.goto(project.editor);await page.getByRole('button',{name:'Refuser l’optionnel'}).tap();
    await expect(page.getByText('En attente du modèle · 107 s')).toBeVisible();
    receiving=true;
    await expect(page.getByText('Réception de la réponse · 107 s')).toBeVisible();
    await expect(page.getByRole('button',{name:'Arrêter',exact:true})).toBeEnabled();
    paused=true;
    const pause=page.getByRole('region',{name:'Suite de la session'});
    await expect(pause).toContainText('Le modèle n’a pas répondu à temps');
    await expect(page.getByText(/Exécution interrompue|Réception de la réponse/)).toHaveCount(0);
    for(const [width,height] of [[320,740],[390,844],[430,932],[844,390],[1440,900]]) {
      await page.setViewportSize({width,height});
      const prepare=pause.getByRole('button',{name:'Réessayer'});
      expect(await prepare.evaluate(el=>el.getBoundingClientRect().height>=44&&el.scrollWidth<=el.clientWidth&&document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:info.outputPath(`timeout-${width}.png`)});
    }
    expect(posts).toBe(0);
    const field=page.getByLabel('Votre consigne');
    await field.fill('Brouillon distinct');await pause.getByRole('button',{name:'Réessayer'}).tap();
    await expect(pause).toHaveCount(0);await expect(field).toHaveValue('Brouillon distinct');expect(posts).toBe(1);
  } finally {await context.close();}
});

test('Une revue suspendue propose la reprise, une question demande une réponse sans renvoi automatique',async({page})=>{
  const project=await createTestProject(page.request,'Suivi de recette','blank');
  const model='fixture/native-stack';
  const capabilities={runtime:'Recette',models:[{id:model,label:'Test',provider:'Test'}],canCreate:true,tools:[]};
  let posts=0;
  await page.route(`**${project.api}/automation**`,route=>{
    const request=route.request();
    if(request.method()!=='GET'){
      expect(request.url()).toMatch(/\/automation\/retry$/);
      expect(request.postDataJSON()).toEqual({requestId:expect.any(String),expectedTurn:3,revision:5});
      posts++;return route.fulfill({status:202,json:{accepted:true}});
    }
    const snapshot={model,state:'paused',turn:posts?4:3,revision:5,permissions:[],canRetry:!posts,
      pauseReason:posts?'missing_input':'review',steps:posts?[{type:'message',speaker:'agent',id:'question',text:'Quel est votre numéro de téléphone ?'}]:[]};
    return route.fulfill({json:request.url().endsWith('/capabilities')?capabilities:snapshot});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(project.editor);await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  const pause=page.getByRole('region',{name:'Suite de la session'});
  await expect(pause).toContainText('Les vérifications ne sont pas terminées');
  expect(posts).toBe(0);
  await pause.getByRole('button',{name:'Réessayer'}).click();
  await expect(pause).toContainText('Une information manque');
  await expect(page.getByText('Quel est votre numéro de téléphone ?')).toBeVisible();
  await expect(pause.getByRole('button')).toHaveCount(0);
  await page.getByLabel('Votre consigne').fill('Masque le téléphone pour le moment.');
  await expect(page.getByRole('button',{name:'Envoyer',exact:true})).toBeEnabled();
  expect(posts).toBe(1);
});

test('reprendre une consigne complète ne déclenche aucun envoi et préserve le brouillon',async({page},info)=>{
  const project=await createTestProject(page.request,'Récupération','blank');
  const retryPrompt='Projet fictif\n'+'x'.repeat(21000)+' fin';
  const model='fixture/native-stack';
  const capabilities={runtime:'Recette',models:[{id:model,label:'Test',provider:'Test'}],canCreate:true,tools:[]};
  let posts=0;
  await page.route(`**${project.api}/automation**`,route=>{
    if(route.request().method()!=='GET'){posts++;return route.abort();}
    return route.fulfill({json:route.request().url().endsWith('capabilities')?capabilities:{name:'Récupération',model,state:'failed',steps:[],permissions:[],retryPrompt,error:'Réponse non conforme à la confidentialité du projet.'}});
  });
  await page.goto(project.editor);
  await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  const restore=page.getByRole('button',{name:/Reprendre la consigne/});
  const field=page.getByLabel('Votre consigne');
  await expect(page.getByText(/La cause exacte/)).toBeVisible();
  for(const [width,height] of [[1365,850],[320,740],[430,932],[844,390],[390,844]]) {
    await page.setViewportSize({width,height});
    await expect(restore).toBeVisible();
    expect(await restore.evaluate(b=>b.clientWidth>=b.scrollWidth&&b.clientHeight>=b.scrollHeight&&b.getBoundingClientRect().height>=44&&document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:info.outputPath(`reprise-${width}.png`)});
  }
  await field.fill('Mon brouillon');await page.reload();
  await expect(field).toHaveValue('Mon brouillon');await expect(restore).toHaveCount(0);
  await field.fill('');await restore.click();
  await expect(field).toHaveValue(retryPrompt);await expect(field).toBeFocused();
  await page.reload();await expect(field).toHaveValue(retryPrompt);expect(posts).toBe(0);
});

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
  const nav=page.getByRole('navigation',{name:'Mon site',exact:true});
  await expect(nav.getByRole('button')).toHaveText(['Activité','Fichiers','Versions']);
  await expect(page.getByRole('button',{name:'Options avancées'})).toHaveCount(0);
  await page.getByRole('button',{name:'Journal',exact:true}).click();
  await expect(page.getByText('Résultat de la fixture')).toBeVisible();
  await nav.getByRole('button',{name:'Fichiers'}).click();
  await page.getByRole('button',{name:'src',exact:true}).click();
  await page.getByRole('button',{name:'client.ts',exact:true}).click();
  await expect(page.getByText('export const result = "créé par le runtime";', {exact:true})).toBeVisible();
  await nav.getByRole('button',{name:'Activité',exact:true}).click();
  await expect(page.locator('iframe[title="Aperçu isolé du projet"]')).toHaveAttribute('sandbox','allow-scripts');
  await expect(page.frameLocator('iframe').getByRole('heading',{name:'Rendu séparé'})).toBeVisible();
  await expect(nav.getByRole('button')).toHaveText(['Activité','Fichiers','Versions']);
  await page.screenshot({path:info.outputPath('workspace-apercu.png')});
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
  await page.getByLabel('Votre consigne').fill('Examine la référence puis compile le projet.');
  await page.getByRole('button',{name:'Envoyer',exact:true}).click();
  await page.getByRole('button',{name:'Journal',exact:true}).click();
  await expect(page.getByText('Lecture publique simulée')).toBeVisible();
  await expect(page.getByText('Autoriser webfetch ?')).toHaveCount(0);
  await expect(page.getByText('Autoriser build_project ?')).toBeVisible();
  await page.getByRole('button',{name:'Autoriser une fois'}).click();
  await expect(page.getByText('Autorisation ponctuelle reçue.')).toBeVisible();
  await page.getByRole('button',{name:'Arrêter',exact:true}).click();
  await expect(page.getByRole('button',{name:'Arrêter',exact:true})).toHaveCount(0);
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
      await expect(page.getByText(/Votre aperçu apparaîtra ici/)).toBeVisible();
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
  await expect(terminal).toContainText('Discussion introuvable');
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
  await expect(terminal.getByLabel('Votre consigne')).toBeEditable();
  await terminal.getByLabel('Votre consigne').fill(prompt);
  const path=`${project.api}/automation/prompts`;
  const actual=page.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname===path);
  await terminal.getByRole('button',{name:'Envoyer',exact:true}).click();
  expect((await actual).postDataJSON()).toEqual({model:'fixture/native-stack',prompt,requestId:expect.any(String)});
  await terminal.getByRole('button',{name:'Journal',exact:true}).click();
  await expect(terminal.getByText('Lecture publique simulée')).toBeVisible();
  await expect(terminal.getByText('Autoriser webfetch ?')).toHaveCount(0);
  await page.getByRole('navigation',{name:'Mon site',exact:true}).getByRole('button',{name:'Fichiers',exact:true}).click();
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
  await expect(page.getByRole('button',{name:'Options avancées'})).toHaveCount(0);
  for (const i of [28,17]) {
    const profile=page.getByRole('combobox',{name:'Agent',exact:true});
    await chooseOption(page,profile,i===28?'Plan':'HWS Web Architect');
    if(i===28)await expect(page.getByText(/Conseils uniquement/)).toBeVisible();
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
    await expect(page.getByRole('region',{name:'Activité de l’agent'})).toBeVisible();
  }
  expect(sent).toEqual([28,17].map(i=>({requestId:expect.any(String),model:models[i].id,prompt,agent:i===28?'plan':'hws-web-architect'})));
  expect(await (await page.request.get(`${project.api}/workspace`)).json()).toEqual(before);
});

for(const width of [390,1440])test(`catalogue Cloudflare : filtres, motifs et génération bloquée à ${width}px`,async({page})=>{
  const models=[{id:'google/demo',label:'Gemini test',provider:'google',vision:true,contextTokens:16000},
    {id:'google/photo',label:'Image test',provider:'google',unavailableReason:'Usage spécialisé.'},
    {id:'anthropic/demo',label:'Claude test',provider:'anthropic'}];
  const capabilities={runtime:'Cloudflare',agents:['build','plan','hws-web-architect'],catalogOnly:true,catalogStatus:'complete',canCreate:false,canStart:false,models,tools:[]};
  let sends=0;
  await page.route('**/api/automation',route=>route.fulfill({json:{mode:'automation',capabilities}}));
  await page.route('**/api/projects',route=>{
    if(route.request().method()!=='POST')return route.continue();
    sends++;return route.abort();
  });
  await page.setViewportSize({width,height:844});await page.goto('/');
  await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByRole('button',{name:'Créer un site',exact:true}).click();
  const form=page.getByRole('dialog',{name:'Créer un site'});
  await form.getByLabel('Nom du site').fill('Site de recette');
  await form.getByLabel('Prompt complet').fill('Consigne de recette complète');
  await chooseOption(page,form.getByRole('combobox',{name:'Agent',exact:true}),'HWS Web Architect');
  const trigger=form.getByRole('button',{name:'Modèle IA',exact:true});
  await trigger.click();
  const dialog=page.getByRole('dialog',{name:'Catalogue des modèles IA'});
  await expect(dialog.getByRole('button',{name:'Image test'})).toBeDisabled();
  await expect(dialog.getByText('Usage spécialisé.')).toBeVisible();
  await chooseOption(page,dialog.getByRole('combobox',{name:'Fournisseur',exact:true}),'google');
  await expect(dialog.getByRole('button',{name:'Claude test'})).toHaveCount(0);
  await dialog.getByRole('checkbox').check();
  await expect(dialog.getByRole('button',{name:'Image test'})).toHaveCount(0);
  await dialog.getByRole('searchbox').fill('google/demo');
  await expect(dialog.getByText(/Images en entrée/)).toBeVisible();
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy();
  await dialog.getByRole('button',{name:'Gemini test'}).click();
  await expect(trigger).toContainText('Gemini test');
  await expect(form.getByRole('button',{name:'Démarrer l’agent'})).toBeDisabled();
  expect(sends).toBe(0);
});

test('catalogue partiel : attendre Sol, conserver la consigne et ne rien envoyer automatiquement',async({page})=>{
  let checks=0;
  const sent:unknown[]=[];
  await page.route('**/api/automation',route=>{
    const recovered=++checks>1;
    const models=[{id:'@cf/test',label:'Alternative',provider:'Test'}];
    if(recovered)models.push({id:'openai/gpt-6.2-sol',label:'Sol',provider:'Test'});
    return route.fulfill({json:{mode:'automation',capabilities:{runtime:'Recette',canCreate:true,generationMode:'provider',catalogStatus:recovered?'complete':'hosted-only',models,tools:[]}}});
  });
  await page.route('**/api/projects',route=>{
    if(route.request().method()!=='POST')return route.continue();
    sent.push(route.request().postDataJSON());
    return route.fulfill({status:422,json:{error:'Recette'}});
  });
  await page.goto('/');await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByRole('button',{name:'Créer un site',exact:true}).click();
  const form=page.getByRole('dialog',{name:'Créer un site'});
  const input=form.getByLabel('Décrivez votre site');
  await input.fill(prompt);
  await expect(form.getByRole('button',{name:'Vérifier à nouveau'})).toBeVisible();
  await expect(form.locator('[type=submit]')).toBeDisabled();
  await form.getByRole('button',{name:'Vérifier à nouveau'}).click();
  const create=form.getByRole('button',{name:'Créer mon site'});
  await expect(create).toBeEnabled();await expect(input).toHaveValue(prompt);
  expect(sent).toHaveLength(0);expect(checks).toBe(2);
  await create.click();await expect(form.getByRole('alert')).toBeVisible();
  expect(sent).toEqual([expect.objectContaining({model:'openai/gpt-6.2-sol',prompt})]);
});

test('création mobile en une consigne, sans nom ni réglage technique',async({page})=>{
  const models=['astra','sol'].map(id=>({id:`openai/gpt-6.2-${id}`,label:id,provider:'Test'}));
  await page.route('**/api/automation',route=>route.fulfill({json:{mode:'automation',capabilities:{runtime:'Recette',canCreate:true,generationMode:'provider',agents:['build','plan','hws-web-architect'],models,tools:[]}}}));
  await page.route('**/api/projects',route=>route.request().method()==='POST'?route.fulfill({status:422,json:{error:'Recette'}}):route.continue());
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByRole('button',{name:'Créer un site',exact:true}).click();
  const form=page.getByRole('dialog',{name:'Créer un site'});
  await form.getByLabel('Décrivez votre site').fill(prompt);
  const post=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/projects');
  await form.getByRole('button',{name:'Créer mon site'}).click();
  expect((await post).postDataJSON()).toEqual({name:expect.stringMatching(/^Mon site \d+$/),model:'openai/gpt-6.2-sol',agent:'hws-web-architect',prompt,kind:'automation',requestId:expect.any(String)});
});

test('le profil de création est distinct du modèle et ne livre aucun guide dans le navigateur',async({page})=>{
  const data={mode:'automation',capabilities:{runtime:'Recette',canCreate:true,generationMode:'provider',agents:['build','plan','hws-web-architect'],models:[{id:'fixture/native-stack',label:'Modèle de recette',provider:'Test'}],tools:[]}};
  await page.route('**/api/automation',route=>route.fulfill({json:data}));
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');await page.getByRole('button',{name:'Refuser l’optionnel'}).click();
  await page.getByRole('button',{name:'Créer un site',exact:true}).click();
  const form=page.getByRole('dialog',{name:'Créer un site'});
  await form.getByRole('button',{name:/Personnaliser le nom/}).click();
  await form.getByLabel('Nom du site').fill('Site de recette');
  await chooseOption(page,form.getByRole('combobox',{name:'Agent',exact:true}),'HWS Web Architect');
  await chooseOption(page,form.getByRole('combobox',{name:'Modèle IA',exact:true}),'Modèle de recette');
  await form.getByLabel('Prompt complet').fill('Projet de recette indépendant');
  await expect(form.getByLabel('Budget de génération')).toHaveCount(0);
  await expect(form.getByText(/peut être facturée/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const post=page.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname==='/api/projects');
  await form.getByRole('button',{name:'Démarrer l’agent'}).click();
  expect((await post).postDataJSON()).toEqual({name:'Site de recette',model:'fixture/native-stack',agent:'hws-web-architect',prompt:'Projet de recette indépendant',kind:'automation',requestId:expect.any(String)});
});
