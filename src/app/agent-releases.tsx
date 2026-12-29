import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, CloudUpload, History, Monitor, RefreshCw, Smartphone, TriangleAlert } from 'lucide-react';
import type { ArtifactVersion, AutomationSnapshot, HostingStatus, PublicationDecision } from '../site/automation';
import {publicationIssue} from '../site/automation';
import type { automationApi } from './api';
import { Dialog } from './components';
import type {usePublication} from './agent-deploy';
import './agent-releases.css';
import {DomainSettings} from './domains';

const date = new Intl.DateTimeFormat('fr-FR',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const actions={publish:'Publier cette version',rollback:'Restaurer en ligne',offline:'Mettre hors ligne'};
type Decision = PublicationDecision & { version:ArtifactVersion };
type Props = { api: ReturnType<typeof automationApi>; snapshot?: AutomationSnapshot; locked:boolean; publication?:ReturnType<typeof usePublication> };

function VerifiedVersion({version}:{version:ArtifactVersion}) {
  return <article className="version-detail">
    <header><strong>Version {version.revision} · {version.checks[0]?.title || 'Sans titre'}</strong><time dateTime={version.createdAt}>{date.format(new Date(version.createdAt))}</time></header>
    <ul>{version.checks.map(v=>{
      const complete=v.title.trim()&&v.lang.trim()&&v.h1===1&&!v.overflow;
      const Device=v.width<800?Smartphone:Monitor;
      return <li key={v.width}><Device size={16}/>{v.width<800?'Téléphone':'Ordinateur'} · {complete?'Contrôles de base réussis':'À vérifier'}{complete?<Check size={18}/>:<TriangleAlert size={18}/>}</li>;
    })}</ul>
  </article>;
}

export function AgentReleases({api,snapshot,locked,publication}:Props) {
  const [readOnly,setHosting]=useState<HostingStatus>();
  const hosting=publication?.status??readOnly;
  const [refresh,setRefresh]=useState(0);
  const [decision,setDecision]=useState<Decision>();
  const [error,setError]=useState('');
  const [working,setWorking]=useState(false);
  const [proof,setProof]=useState<{version:ArtifactVersion;width:390|1440}>();
  const [unavailable,setUnavailable]=useState(false);
  const selected=snapshot?.versions?.find(row=>row.rid===snapshot.selected);
  const shared=!!publication;
  useEffect(()=>{
    if(shared)return;
    const controller=new AbortController();
    void api.hosting(controller.signal).then(value=>{if(!controller.signal.aborted) setHosting(value);},cause=>{
      if(!controller.signal.aborted)setError(cause.message??'Hébergement indisponible.');
    });
    return ()=>controller.abort();
  },[api,refresh,shared]);
  const prepare=(action:Decision['action'],version:ArtifactVersion)=>{
    if(hosting) {setError(''); setDecision({action,rid:version.rid,generation:hosting.generation,version});}
  };
  async function apply() {
    if(working||!decision||locked) return;
    setWorking(true);setError('');
    try {
      const {action,rid,generation}=decision;
      if(action==='publish'&&publication){setDecision(undefined);await publication.publish({action,rid,generation});return;}
      setHosting(await api.changeHosting({action,rid,generation}));setDecision(undefined);
    } catch(reason){setError(reason instanceof Error?reason.message:'Vérifiez le statut de publication.');setRefresh(n=>n+1);}
    finally{setWorking(false);if(decision.action!=='publish')publication?.refresh();}
  }
  const issue=selected&&snapshot?publicationIssue(snapshot,selected.rid,!!snapshot.repository):undefined;
  const eligible=!!selected&&!issue&&snapshot?.repository!=='blocked';
  return <section className="agent-delivery" aria-label="Versions et hébergement">
    <header><h2>Versions et hébergement</h2><button type="button" className="icon-button" disabled={working} onClick={()=>{setError('');if(publication)publication.refresh();else setRefresh(n=>n+1);}} aria-label="Actualiser les versions"><RefreshCw size={17}/></button></header>
    {publication?.error&&!hosting&&<p role="alert">{publication.error}</p>}
    {hosting?.deployment?.phase==='failed'&&<p role="alert">La dernière publication n’a pas été confirmée. Votre brouillon est conservé.</p>}
    {error&&!decision&&<p role="alert" className="inline-error">{error}</p>}
    <div className="delivery-state" role="status"><div><strong>{hosting?.url?'En ligne':hosting?'Site privé':error?'État de publication inconnu':'Vérification de la mise en ligne…'}</strong>
      {hosting?.url&&<a target="_blank" rel="noopener noreferrer" href={hosting.url}>Ouvrir la version diffusée <ArrowUpRight size={15}/></a>}</div>
      {hosting?.url&&hosting.canPublish&&<button type="button" className="button secondary" disabled={locked||working} onClick={()=>prepare('offline',hosting.history.find(item=>item.rid===hosting.current)!)}>Mettre hors ligne</button>}
    </div>
    {hosting&&!hosting.canPublish&&<p className="muted small">{hosting.blockedReason??'Aperçu privé uniquement. La diffusion nécessite un propriétaire autorisé, une offre active et un domaine configuré.'}</p>}
    {hosting?.domains&&<DomainSettings api={api} locked={locked}/>}
    <h3><CloudUpload size={17}/> Votre brouillon</h3>
    {snapshot?.backup&&<p className="muted small" role="status">
      {snapshot.backup.status==='delayed'?'Copie de secours retardée. Nouvelle tentative automatique. ':snapshot.backup.status==='pending'?'Copie de secours programmée. ':''}
      {snapshot.backup.at&&<>Dernière copie chiffrée : révision {snapshot.backup.revision}, le {new Date(snapshot.backup.at).toLocaleString('fr-FR')}.</>}
    </p>}
    {selected?<><VerifiedVersion version={selected}/>
      <div className="proof-actions">{([390,1440] as const).map(width=><button className="button secondary" type="button" key={width} onClick={()=>{setUnavailable(false);setProof({version:selected,width});}}>{width===390?<><Smartphone size={15}/>Vue téléphone</>:<><Monitor size={15}/>Vue ordinateur</>}</button>)}</div>
      {issue&&<p>{issue}</p>}
      {hosting?.canPublish&&selected.rid!==hosting.current&&<button className="button primary" type="button" disabled={!eligible||locked||working} onClick={()=>prepare('publish',selected)}>Publier cette version</button>}
    </>:<p className="muted">{snapshot?.server?'Cet aperçu est réservé aux essais et ne peut pas être publié tel quel.':'Votre première version apparaîtra ici après les vérifications sur téléphone et ordinateur.'}</p>}
    {proof&&<Dialog title={`Version ${proof.version.revision} · ${proof.width===390?'Téléphone':'Ordinateur'}`} close={()=>setProof(undefined)} variant="proof-modal">
      {unavailable?<p role="alert">Capture indisponible pour cette version.</p>:<img alt={`Contrôle visuel à ${proof.width} pixels`} src={api.proof(proof.version.rid,proof.width)} onError={()=>setUnavailable(true)}/>}
    </Dialog>}
    {!!hosting?.history.length&&<><h3><History size={17}/> Versions publiées</h3>{hosting.history.map(version=><div className="delivery-row" key={version.rid}><VerifiedVersion version={version}/>
      {version.rid===hosting.current?<strong>Version active</strong>:hosting.canPublish&&<button type="button" className="button secondary" disabled={locked||working} onClick={()=>prepare('rollback',version)}>Restaurer en ligne</button>}</div>)}</>}
    {decision&&<Dialog title={actions[decision.action]+' ?'} close={()=>{if(!working)setDecision(undefined);}}>
      <VerifiedVersion version={decision.version}/>
      <p>{decision.action==='offline'?'L’adresse du site ne répondra plus aux visiteurs.':'Cette version remplacera le site visible à son adresse de diffusion.'} Les fichiers de travail ne changeront pas.</p>
      {error&&<p role="alert" className="inline-error">{error}</p>}
      <button type="button" className="button primary" disabled={working||locked||decision.generation!==hosting?.generation} onClick={()=>void apply()}>{working?'Opération en cours…':'Confirmer'}</button>
    </Dialog>}
  </section>;
}
