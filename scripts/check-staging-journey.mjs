import {chromium} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const studio='https://hws-site-builder-staging.imad-0cc.workers.dev/recette/';
const preview='https://hws-site-builder-preview.imad-0cc.workers.dev';
const timeout=15*60_000;

// Never echo provider content, session data, preview tickets or Playwright errors.
export function verdict(s,prior){
  if(!s||s.state!=='idle')return 'Génération interrompue ou en attente';
  const version=s.versions?.find(v=>v.rid===s.selected);
  if(!Number.isInteger(s.calls)||s.calls<1||!version?.rid||version.rid===prior)return 'Aucune nouvelle version générée par IA';
  if(!Number.isInteger(s.revision)||s.build?.phase!=='ready'||s.build.revision!==s.revision||version.revision!==s.revision)return 'Aperçu obsolète';
  if(s.review?.decision!=='verified'||s.review.revision!==s.revision||!(s.review.checks>0))return 'Vérifications incomplètes';
  if(![390,1440].every(width=>version.checks?.some(c=>c.width===width&&c.overflow===false&&c.h1===1&&c.lang?.trim()&&c.title?.trim())))return 'Contrôles mobile ou ordinateur manquants';
  if(!s.preview?.startsWith(preview+'/__hws_preview/'))return 'Aperçu privé absent';
  return null;
}

async function journey(){
  const marker='Riad Test '+randomUUID().slice(0,8);
  let browser,stage='Ouverture du navigateur';
  try{
    browser=await chromium.launch({headless:false});
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    stage='Connexion Cloudflare Access et ouverture du projet fictif';
    console.log('Connectez-vous dans cette fenêtre, puis ouvrez un projet de recette existant. Attendez le signal avant tout envoi.');
    const [initial]=await Promise.all([
      page.waitForResponse(r=>r.url().startsWith(studio+'api/projects/')&&/\/projects\/[a-f0-9-]{36}\/automation$/.test(r.url())&&r.ok()&&page.url().startsWith(studio+'editor/'),{timeout}),
      page.goto(studio,{waitUntil:'domcontentloaded'}),
    ]);
    const base=initial.url(),before=await initial.json();
    if(before.state!=='idle'||!Number.isInteger(before.turn))throw Error();
    stage='Envoi manuel et acceptation de la demande';
    console.log(`Choisissez le modèle à tester et envoyez vous-même : « Remplace le titre principal H1 par ${marker}, reconstruis le site et vérifie le rendu sur mobile et ordinateur. »`);
    const sent=await page.waitForResponse(r=>r.url()===base+'/prompts'&&r.request().method()==='POST',{timeout});
    if(sent.status()!==202)throw Error();
    stage='Réponse du Moteur Cloudflare';
    const done=await page.waitForResponse(async r=>{
      if(r.url()!==base)return false;
      if(!r.ok())return true;
      const s=await r.json();
      return s.turn!==before.turn&&!['running','queued'].includes(s.state);
    },{timeout});
    if(!done.ok())throw Error();
    const result=await done.json();
    if(result.turn!==before.turn+1||result.model!==sent.request().postDataJSON().model)throw Error();
    const problem=verdict(result,before.selected);
    if(problem){stage=problem;throw Error();}
    for(const width of [1440,390]){
      stage=`Aperçu réel à ${width} px`;
      await page.setViewportSize({width,height:width===390?844:900});
      const [reopened]=await Promise.all([page.waitForResponse(r=>r.url()===base),page.reload({waitUntil:'domcontentloaded'})]);
      if(!reopened.ok())throw Error();
      const saved=await reopened.json();
      if(verdict(saved,before.selected)||saved.selected!==result.selected||saved.turn!==result.turn)throw Error();
      await page.getByRole('button',{name:'Aperçu',exact:true}).click();
      const iframe=page.locator('iframe[title="Aperçu isolé du projet"]');
      if(await iframe.getAttribute('sandbox')!=='allow-scripts'||await iframe.getAttribute('src')!==saved.preview)throw Error();
      const title=iframe.contentFrame().getByRole('heading',{level:1,name:marker,exact:true});
      await title.waitFor({state:'visible'});
      if(!await title.evaluate(el=>location.origin==='https://hws-site-builder-preview.imad-0cc.workers.dev'&&el.ownerDocument.documentElement.scrollWidth<=innerWidth+1))throw Error();
    }
    console.log('Parcours de modification validé : nouvelle version, revue et aperçu après rechargement.');
  }catch{
    console.error(`NON VALIDÉ : ${stage}.`);
    process.exitCode=1;
  }finally{await browser?.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await journey();
