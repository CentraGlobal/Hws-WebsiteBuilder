// Independent, read-only acceptance for the dedicated Atelier Sillage pilot.
// Login is interactive in an ephemeral context. No credentials or URLs in logs.
import {chromium} from 'playwright';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {z} from 'zod';
import {brief,edit,verifyVisitor} from '../runner/mvp-journey.mjs';
import {automationSnapshot,conversationPage,publicationIssue} from '../src/site/automation.ts';

const host=z.string().regex(/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/).refine(s=>!/(?:^|\.)(localhost|internal|test|invalid|example)$/.test(s));
const settings=z.object({HWS_STUDIO_HOST:host,HWS_AGENT_DELIVERY_ZONE:host,HWS_PILOT_PROJECT:z.uuid(),
  HWS_PILOT_SCOPE:z.string().regex(/^[a-f0-9]{64}$/),HWS_PILOT_TURN:z.enum(['1','2'])});
const check=value=>{if(!value)throw Error('Unconfirmed');};
const gh=path=>JSON.parse(execFileSync('gh',['api','--hostname','github.com',path],{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','ignore']}));
let stage='configuration du projet pilote',browser;
try{
  const e=settings.parse(process.env),project=e.HWS_PILOT_PROJECT,turn=Number(e.HWS_PILOT_TURN);
  const origin=`https://${e.HWS_STUDIO_HOST}`,zone=e.HWS_AGENT_DELIVERY_ZONE;
  check(!e.HWS_STUDIO_HOST.endsWith('.'+zone)&&e.HWS_STUDIO_HOST!==zone&&!e.HWS_STUDIO_HOST.includes('staging'));
  stage='connexion du propriétaire';
  browser=await chromium.launch({headless:false});
  const studio=await browser.newContext({serviceWorkers:'block'});
  const page=await studio.newPage();
  console.log('Connectez-vous au Studio dans la fenêtre ouverte et ouvrez le projet pilote.');
  await page.goto(`${origin}/editor/${project}`,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Versions',exact:true}).waitFor({timeout:180000});
  check(page.url().split('?')[0]===`${origin}/editor/${project}`);
  const read=async suffix=>{
    const response=await studio.request.get(`${origin}/api/projects/${project}/automation${suffix}`,{maxRedirects:0,timeout:15000});
    check(response.status()===200);return response.json();
  };
  stage='consignes et revue du moteur';
  const s=automationSnapshot.parse(await read('')),rid=s.selected;
  check(s.state==='idle'&&s.turn===turn&&s.calls>0&&s.conversationSize===turn*2&&rid&&!publicationIssue(s,rid,true));
  check(s.progress?.verified>0&&s.repository==='synced'&&!s.model.startsWith('fixture/')&&!s.model.startsWith('test/'));
  const history=conversationPage.parse(await read('/conversation'));
  check(history.source==='runtime'&&history.messages.length===turn*2&&history.messages.every((m,i)=>m.seq===i+1&&
    (i%2?m.speaker==='agent':m.speaker==='user'&&m.text===[brief,edit][i/2])));
  stage='diffusion et autorisation';
  const status=await read('/hosting');
  check(status.canPublish&&status.current===rid&&status.deployment?.phase==='online'&&status.deployment.rid===rid);
  const url=new URL(status.url);
  check(url.href===`https://${url.hostname}/`&&url.hostname.endsWith('.'+zone)&&z.uuid().safeParse(url.hostname.slice(0,-zone.length-1)).success);
  stage='dépôt GitHub privé et commit de la révision';
  const name='hws-site-'+createHash('sha256').update(`${e.HWS_PILOT_SCOPE}:${project}`).digest('hex').slice(0,24);
  const repo=`HWS-Development/${name}`,record=gh(`repos/${repo}`);
  check(record.full_name===repo&&record.owner.id===225894232&&record.private&&record.visibility==='private'&&!record.fork&&!record.archived);
  const head=gh(`repos/${repo}/commits/HEAD`);
  check(head.commit.message===`Site · R${s.revision} · ${rid}`);
  stage='visite anonyme mobile et ordinateur';
  await verifyVisitor(browser,url.href,rid,turn===2);
  stage='stabilité de la version en ligne';
  const final=await read('/hosting');
  check(final.current===rid&&final.generation===status.generation&&final.deployment?.phase==='online'&&gh(`repos/${repo}/commits/HEAD`).sha===head.sha);
  stage='copie de secours de la révision';
  const after=automationSnapshot.parse(await read(''));
  check(after.turn===turn&&after.selected===rid&&after.state==='idle'&&after.backup?.status==='stored'&&after.backup.revision===s.revision);
  console.log(JSON.stringify({result:'pilot-verified',at:new Date().toISOString(),turn,revision:s.revision,release:rid,commit:head.sha,model:s.model,calls:s.calls}));
}catch{
  console.error(`NON VALIDÉ : ${stage}.`);process.exitCode=1;
}finally{await browser?.close();}
