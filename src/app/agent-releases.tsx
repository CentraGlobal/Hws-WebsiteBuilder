import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, CloudUpload, History, Monitor, RefreshCw, Smartphone, TriangleAlert } from 'lucide-react';
import type { ArtifactVersion, AutomationSnapshot, HostingStatus, PublicationDecision } from '../site/automation';
import type { automationApi } from './api';
import { Dialog } from './components';
import './agent-releases.css';

const date = new Intl.DateTimeFormat('fr-FR',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const actions={publish:'Publier cette version',rollback:'Restaurer en ligne',offline:'Mettre hors ligne'};
type Decision = PublicationDecision & { version:ArtifactVersion };
type Props = { api: ReturnType<typeof automationApi>; snapshot?: AutomationSnapshot; locked:boolean };

function VerifiedVersion({version}:{version:ArtifactVersion}) {
  return <article className="version-detail">
    <header><strong>Révision {version.revision} · {version.checks[0]?.title || 'Sans titre'}</strong><time dateTime={version.createdAt}>{date.format(new Date(version.createdAt))}</time></header>
    <p className="small muted">{version.files} fichiers · {(version.bytes/1_000_000).toLocaleString('fr-FR',{maximumFractionDigits:2})} Mo · {(version.duration/1000).toFixed(1)} s</p>
    <ul>{version.checks.map(v=>{
      const complete=v.title.trim()&&v.lang.trim()&&v.h1===1&&!v.overflow;
      const Device=v.width<800?Smartphone:Monitor;
      return <li key={v.width}><Device size={16}/>{v.width} px · {v.lang||'Langue absente'} · {v.h1} H1{complete?<Check size={18} aria-label="Contrôles de base réussis"/>:<TriangleAlert size={18} aria-label="Vérifications à compléter"/>}</li>;
    })}</ul>
  </article>;
}

export function AgentReleases({api,snapshot,locked}:Props) {
  const [hosting,setHosting]=useState<HostingStatus>();
  const [refresh,setRefresh]=useState(0);
  const [decision,setDecision]=useState<Decision>();
  const [error,setError]=useState('');
  const [working,setWorking]=useState(false);
  const [proof,setProof]=useState<{version:ArtifactVersion;width:390|1440}>();
  const [unavailable,setUnavailable]=useState(false);
  const selected=snapshot?.versions?.find(row=>row.rid===snapshot.selected);
  useEffect(()=>{
    const controller=new AbortController();
    void api.hosting(controller.signal).then(value=>{if(!controller.signal.aborted) setHosting(value);},cause=>{
      if(!controller.signal.aborted)setError(cause.message??'Hébergement indisponible.');
    });
    return ()=>controller.abort();
  },[api,refresh]);
  const prepare=(action:Decision['action'],version:ArtifactVersion)=>{
    if(hosting) {setError(''); setDecision({action,rid:version.rid,generation:hosting.generation,version});}
  };
  async function apply() {
    if(working||!decision||locked) return;
    setWorking(true);setError('');
    try {
      const {action,rid,generation}=decision;
      setHosting(await api.changeHosting({action,rid,generation}));setDecision(undefined);
    } catch(reason){setError(reason instanceof Error?reason.message:'Vérifiez le statut de publication.');setRefresh(n=>n+1);}
    finally{setWorking(false);}
  }
  const eligible=selected && snapshot?.state==='idle' && snapshot?.build?.phase==='ready' && snapshot.revision===selected.revision &&
    selected.checks.every(test=>!test.overflow&&test.h1===1&&test.lang.trim()&&test.title.trim());
  return <section className="agent-delivery" aria-label="Versions et hébergement">
    <header><h2>Versions et hébergement</h2><button type="button" className="icon-button" disabled={working} onClick={()=>{setError('');setRefresh(n=>n+1);}} aria-label="Actualiser les versions"><RefreshCw size={17}/></button></header>
    {error&&!decision&&<p role="alert" className="inline-error">{error}</p>}
    <div className="delivery-state" role="status"><div><strong>{hosting?.url?'En ligne':hosting?'Site privé':'Vérification du canal…'}</strong>
      {hosting?.url&&<a target="_blank" rel="noopener noreferrer" href={hosting.url}>Ouvrir la version diffusée <ArrowUpRight size={15}/></a>}</div>
      {hosting?.url&&hosting.canPublish&&<button type="button" className="button secondary" disabled={locked||working} onClick={()=>prepare('offline',hosting.history.find(item=>item.rid===hosting.current)!)}>Mettre hors ligne</button>}
    </div>
    {hosting&&!hosting.canPublish&&<p className="muted small">Aperçu privé uniquement. La diffusion nécessite un propriétaire autorisé, une offre active et un domaine configuré.</p>}
    <h3><CloudUpload size={17}/> Version de travail</h3>
    {selected?<><VerifiedVersion version={selected}/>
      <div className="proof-actions">{([390,1440] as const).map(width=><button className="button secondary" type="button" key={width} onClick={()=>{setUnavailable(false);setProof({version:selected,width});}}>{width===390?<Smartphone size={15}/>:<Monitor size={15}/>}Capture {width} px</button>)}</div>
      {snapshot?.revision!==selected.revision?<p>Les sources ont changé. Demandez à l’agent de recompiler avant publication.</p>:!eligible&&<p>Publication en attente : vérifiez la compilation, le titre, la langue et le H1.</p>}
      {hosting?.canPublish&&selected.rid!==hosting.current&&<button className="button primary" type="button" disabled={!eligible||locked||working} onClick={()=>prepare('publish',selected)}>Publier cette version</button>}
    </>:<p className="muted">{snapshot?.server?'Le serveur Next.js est un aperçu privé. La diffusion R2 accepte les exports statiques uniquement.':'Demandez à l’agent de compiler le projet. Une version apparaît après les contrôles mobile et ordinateur.'}</p>}
    {proof&&<Dialog title={`Capture Chromium · R${proof.version.revision} · ${proof.width} px`} close={()=>setProof(undefined)} variant="proof-modal">
      {unavailable?<p role="alert">Capture indisponible pour cette version.</p>:<img alt={`Contrôle visuel à ${proof.width} pixels`} src={api.proof(proof.version.rid,proof.width)} onError={()=>setUnavailable(true)}/>}
    </Dialog>}
    {!!hosting?.history.length&&<><h3><History size={17}/> Historique de diffusion</h3>{hosting.history.map(version=><div className="delivery-row" key={version.rid}><VerifiedVersion version={version}/>
      {version.rid===hosting.current?<strong>Version active</strong>:hosting.canPublish&&<button type="button" className="button secondary" disabled={locked||working} onClick={()=>prepare('rollback',version)}>Restaurer en ligne</button>}</div>)}</>}
    {decision&&<Dialog title={actions[decision.action]+' ?'} close={()=>{if(!working)setDecision(undefined);}}>
      <VerifiedVersion version={decision.version}/>
      <p>{decision.action==='offline'?'L’adresse du site ne répondra plus aux visiteurs.':'Cette version remplacera le site visible à son adresse de diffusion.'} Les fichiers de travail ne changeront pas.</p>
      {error&&<p role="alert" className="inline-error">{error}</p>}
      <button type="button" className="button primary" disabled={working||locked||decision.generation!==hosting?.generation} onClick={()=>void apply()}>{working?'Opération en cours…':'Confirmer'}</button>
    </Dialog>}
  </section>;
}
