import {accessUser,denied} from './access.mjs';
import {z} from 'zod';
import {readBytes} from '../../src/edge/http.ts';
import {intervention,workspace} from '../../src/edge/operations.ts';

const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
const date=ts=>esc(new Date(ts).toISOString().replace('T',' ').slice(0,16));
const html=body=>new Response(`<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>HWS · Opérations</title><style>
body{margin:auto;padding:24px;max-width:1050px;background:#f5f6fa;color:#202138;font:16px/1.5 system-ui;overflow-wrap:anywhere}section,article{background:white;border:1px solid #dedfee;border-radius:14px;padding:18px;margin:12px 0}a{color:#4931b0}form{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:12px 0}button,input{font:inherit;min-height:44px;padding:0 12px;border:1px solid #aaa;border-radius:8px}button{background:#4332a7;color:white;cursor:pointer}h2{font-size:20px}small{display:block;color:#555}</style><header><a href="/">HWS Studio · Opérations</a></header><main>${body}</main></html>`,{headers:{
  'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"}});
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${esc(value)}">`;
const number=(name,label,min=0)=>`<label>${label} <input type="number" name="${name}" min="${min}" required></label>`;
const labels={ready:'Mission terminée',online:'Site en ligne',failed:'Échec de génération',paused:'Mission en pause',publication_failed:'Échec de publication',backup_failed:'Copie retardée',email_failed:'Notification en échec'};
function detail(s){
  const form=(action,label,fields='')=>`<form method="post">${hidden('action',action)+hidden('version',s.version)+hidden('requestId',crypto.randomUUID())+fields}<label><input type="checkbox" required name="confirm"> Confirmer</label><button>${label}</button></form>`;
  return html(`<h1>Espace client</h1><section>${s.suspended?'Suspendu':esc(s.access.status)} · ${esc(s.access.plan)} · ${s.wallet.credits} crédits disponibles
    <p>Consommation : ${s.totals?.credits??0} crédits · coût fournisseur estimé : ${((s.totals?.microUSD??0)/1000000).toFixed(4)} USD</p>
    ${form(s.suspended?'resume':'suspend',s.suspended?'Réactiver':'Suspendre')}
    ${form('limit','Appliquer le plafond',number('units',`Crédits par jour (actuel : ${esc(s.limit??'offre')})`))}
    ${form('credit','Créditer',number('units','Crédits exceptionnels, valables 90 jours',1))}</section>
    <h2>Sites</h2>${s.projects.map(p=>`<article>${esc(p.name)} · ${p.archived?'Archivé':esc(p.phase??'Privé')}<small>${esc(p.id)}</small></article>`).join('')}
    <h2>Débits à vérifier auprès du fournisseur</h2>${s.pending.map(p=>`<article>${esc(p.model)} · ${p.units} crédits · ${date(p.at)} UTC<small>${esc(p.project)} / ${esc(p.id)}</small>${form('reconcile','Confirmer la consommation',hidden('id',p.id)+number('input','Entrée')+number('output','Sortie'))}${form('refund','Confirmer le refus et restituer',hidden('id',p.id))}</article>`).join('')}
    <h2>Activité et incidents</h2>${s.events.map(e=>`<article>${date(e.at)} UTC · ${esc(labels[e.kind]??e.kind)} · ${esc(e.reason)}<small>${esc(e.project)}</small>${e.resolved?'Traité':['ready','online'].includes(e.kind)?'':form('resolve','Marquer comme traité',hidden('id',e.id))}</article>`).join('')}
    <h2>Journal des interventions</h2>${s.audit.map(a=>`<p>${date(a.at)} UTC · ${esc(a.actor)} · ${esc(JSON.stringify(a.change))}</p>`).join('')}`);
}
export async function operate(req,env,resolveKey){
  const url=new URL(req.url);
  if(url.origin!==env.HWS_OPS_ORIGIN||url.protocol!=='https:'||!env.OPERATIONS)return denied();
  const actor=await accessUser(req,env.HWS_OPS_AUD,resolveKey);
  if(!actor||!Array.isArray(env.HWS_OPERATORS)||!env.HWS_OPERATORS.includes(actor.email.toLowerCase()))return denied();
  const service=env.OPERATIONS;
  if(req.method==='GET'&&url.pathname==='/'){
    const rows=await service.list(url.searchParams.get('after')??'');
    return html(`<h1>Clients</h1>${rows.map(r=>`<article><a href="/space/${esc(r.id)}">${esc(r.email)}</a> · ${esc(r.status)} · ${r.sites} sites · ${r.credits} crédits · ${r.incidents} incidents</article>`).join('')}${rows.length===25?`<a href="/?after=${encodeURIComponent(rows.at(-1).id)}">Suivants</a>`:''}`);
  }
  const space=workspace.safeParse(url.pathname.match(/^\/space\/([\w-]+)$/)?.[1]);if(!space.success)return denied();
  if(req.method==='GET')return detail(await service.inspect(space.data));
  if(req.method!=='POST'||req.headers.get('origin')!==url.origin||req.headers.get('content-type')?.split(';')[0]!=='application/x-www-form-urlencoded')return denied();
  const data=new URLSearchParams(new TextDecoder().decode(await readBytes(req,2048)));
  if(data.get('confirm')!=='on')return denied();
  const int=name=>Number(z.string().regex(/^\d{1,9}$/).parse(data.get(name)));
  const action=data.get('action'),id=data.get('id');
  const change=action==='reconcile'||action==='refund'?{action:'reconcile',id,outcome:action==='refund'?'refused':{input:int('input'),output:int('output')}}:
    action==='resolve'?{action,id}:['limit','credit'].includes(action)?{action,units:int('units')}:{action};
  await service.act(space.data,intervention.parse({actor:actor.email,requestId:data.get('requestId'),version:int('version'),change}));
  return Response.redirect(url.origin+url.pathname,303);
}
export default {async fetch(req,env){try{return await operate(req,env);}catch{return new Response('Opération non confirmée. Actualisez le dossier.',{status:409,headers:{'Cache-Control':'no-store'}});}}};
