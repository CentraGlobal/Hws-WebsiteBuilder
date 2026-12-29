import {useEffect,useState} from 'react';
import type {Domain,DomainAction} from '../site/domains';
import type {automationApi} from './api';
import {Dialog} from './components';

export function DomainSettings({api,locked}:{api:ReturnType<typeof automationApi>;locked:boolean}){
  const [domain,setDomain]=useState<Domain|null>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[confirm,setConfirm]=useState(false);
  useEffect(()=>{
    let active=true;
    api.domain().then(d=>{if(active)setDomain(d);}).catch(()=>{if(active)setError('Statut du domaine indisponible.');});
    return ()=>{active=false;};
  },[api]);
  async function send(action?:DomainAction){
    if(busy||locked)return;
    setConfirm(false);setBusy(true);setError('');
    try{setDomain(await api.domain(action));}
    catch(e){setError(e instanceof Error?e.message:'Opération non confirmée.');}
    finally{setBusy(false);}
  }
  const disabled=busy||locked;
  return <article className="version-detail" aria-label="Domaine personnalisé">
    <h3>Domaine personnalisé</h3>
    {error&&<p role="alert">{error}</p>}
    {domain===undefined?(error?<button className="button secondary" disabled={disabled} onClick={()=>void send()}>Actualiser</button>:<p>Chargement…</p>):domain===null?
      <form onSubmit={e=>{e.preventDefault();void send({action:'add',host:String(new FormData(e.currentTarget).get('host'))});}}>
        <label className="form-label">Sous-domaine du site<input name="host" placeholder="www.mon-site.fr" required maxLength={253}/></label>
        <button className="button secondary" disabled={disabled}>Connecter</button></form>:
      <><p role="status">{domain.host} · {({dns:'DNS à configurer',pending:'Validation SSL en attente',active:'Domaine connecté',removing:'Retrait à terminer'})[domain.status]}</p>
        {domain.status!=='removing'&&<><p>Conservez ces enregistrements chez votre fournisseur DNS. Le CNAME doit être en mode DNS seul.</p>
          <ul><li>CNAME · {domain.host} → {domain.target}</li><li>TXT · _hws.{domain.host} → {domain.proof}</li>
          {domain.records?.map((r,i)=><li key={i}>TXT · {r.name} → {r.value}</li>)}</ul>
          <button className="button secondary" disabled={disabled} onClick={()=>void send({action:'check',proof:domain.proof})}>Vérifier DNS et SSL</button></>}
        <button className="button quiet" disabled={disabled} onClick={()=>setConfirm(true)}>Déconnecter</button>
        {confirm&&<Dialog title="Déconnecter ce domaine ?" close={()=>setConfirm(false)}><p>Le site ne sera plus servi sur {domain.host}. Retirez aussi ses enregistrements DNS.</p>
          <button className="button secondary" onClick={()=>setConfirm(false)}>Annuler</button><button className="button primary" disabled={disabled} onClick={()=>void send({action:'remove',proof:domain.proof})}>Confirmer le retrait</button></Dialog>}</>}
    {busy&&<p role="status">Vérification en cours…</p>}
  </article>;
}
