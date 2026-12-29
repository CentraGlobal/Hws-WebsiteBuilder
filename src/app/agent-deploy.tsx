import {useEffect,useRef,useState} from 'react';
import {ArrowUpRight,CloudUpload} from 'lucide-react';
import {deploying,publicationIssue,type AutomationSnapshot,type DeploymentPhase,type HostingStatus,type PublicationDecision} from '../site/automation';
import type {automationApi} from './api';
import {Dialog} from './components';

const phases:Record<DeploymentPhase,[number,string]>={
  checking:[10,'Vérification de votre site…'],saving:[35,'Enregistrement de la version…'],
  deploying:[65,'Mise en ligne…'],verifying:[90,'Vérification de la page en ligne…'],
  online:[100,'Site en ligne'],failed:[0,'Publication non confirmée. Consultez Versions avant de réessayer.'],
};
type Api=ReturnType<typeof automationApi>;

// Both publication buttons share one observer. GETs can resume an existing job,
// but only the explicit confirmation handler below may issue a POST.
export function usePublication(api:Api,snapshot:AutomationSnapshot|undefined,enabled:boolean,disabled:boolean){
  const [status,setStatus]=useState<HostingStatus>();
  const [error,setError]=useState('');
  const [open,setOpen]=useState(false);
  const [sending,setSending]=useState(false);
  const [confirm,setConfirm]=useState<PublicationDecision>();
  const [refresh,setRefresh]=useState(0);
  const lock=useRef(false);
  const expected=useRef<string|undefined>(undefined);
  const pending=deploying(status?.deployment);
  const busy=pending||sending;
  useEffect(()=>{
    if(!enabled||sending)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let misses=0;
    async function poll(){
      try{
        const next=await api.hosting(controller.signal);
        if(controller.signal.aborted||lock.current)return;
        misses=0;setStatus(next);
        if(deploying(next.deployment)){
          expected.current=next.deployment?.rid;
          setOpen(true);setConfirm(undefined);setError('');
          timer=setTimeout(poll,1500);
        }
      }catch{
        if(controller.signal.aborted)return;
        if(++misses<4)timer=setTimeout(poll,2000*misses);
        else setError('Suivi momentanément indisponible. Actualisez les versions pour vérifier le résultat.');
      }
    }
    void poll();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[api,enabled,sending,refresh]);
  function prepare(){
    if(busy){setOpen(true);return;}
    setError('');
    const rid=snapshot?.selected;
    if(!status?.canPublish){setError(status?.blockedReason??'La publication n’est pas disponible pour ce projet. Votre aperçu reste privé.');setOpen(true);return;}
    const issue=snapshot&&rid?publicationIssue(snapshot,rid,!!snapshot.repository):'Aucun aperçu prêt à publier.';
    if(!rid||issue||snapshot?.repository==='blocked'){setError(issue??'La synchronisation de ce projet est bloquée.');setOpen(true);return;}
    if(status.current===rid){expected.current=rid;setOpen(true);return;}
    setConfirm({action:'publish',rid,generation:status.generation});
  }
  async function publish(input:PublicationDecision){
    if(!enabled||disabled||busy||lock.current||input.action!=='publish')return;
    lock.current=true;expected.current=input.rid;setConfirm(undefined);setOpen(true);setSending(true);setError('');
    try{
      if(input.rid!==snapshot?.selected)throw Error('La version a changé. Vérifiez votre site avant de confirmer.');
      const result=await api.changeHosting(input);
      setStatus(result);
      if(!deploying(result.deployment)&&result.current!==input.rid)throw Error(phases.failed[1]);
    }catch(reason){setError(reason instanceof Error?reason.message:phases.failed[1]);}
    finally{lock.current=false;setSending(false);}
  }
  const job=status?.deployment;
  const phase=sending?'checking':job?.phase??(status?.current?'online':'failed');
  const success=!error&&phase==='online'&&status?.url&&status.current&&expected.current===status.current&&(!job||job.rid===status.current);
  const failed=phase==='failed'||phase==='online'&&!success;
  const [progress,label]=phases[failed?'failed':phase];
  const issue=job?.incident;
  const detail=issue==='restoration'?'Rétablissement de la version précédente non confirmé. Vérifiez le site avant toute nouvelle publication.':
    issue==='verifying'?'La version n’a pas passé les contrôles en ligne. Consultez Versions avant de réessayer.':
    issue==='saving'?'Enregistrement dans le dépôt privé non confirmé. Consultez Versions avant de réessayer.':
    issue==='checking'?'Le contrôle de la version a échoué. Vérifiez le brouillon.':label;
  const next=pending&&job?.retryAt?`Nouvelle tentative automatique à ${new Date(job.retryAt).toLocaleTimeString('fr-FR')}.`:'';
  const controls=<>
    <button type="button" className="button primary deploy-site" disabled={!busy&&(disabled||!snapshot||!status&&!error)} onClick={prepare}><CloudUpload size={17}/>{busy?'Publication…':'Publier'}</button>
    {confirm&&<Dialog title="Mettre votre site en ligne ?" close={()=>setConfirm(undefined)}>
      <p>Les visiteurs verront cette version de votre site. Si une version est déjà en ligne, elle sera remplacée.</p>
      <button type="button" className="button secondary" onClick={()=>setConfirm(undefined)}>Annuler</button>
      <button type="button" className="button primary" disabled={disabled||busy||confirm.rid!==snapshot?.selected} onClick={()=>void publish(confirm)}>Confirmer la publication</button>
    </Dialog>}
    {open&&<Dialog title="Mise en ligne du site" close={()=>{if(!busy||error)setOpen(false);}}>
      {error||failed?<p role="alert">{error||detail}</p>:<><p role="status">{issue==='restoration'?'Rétablissement de la version précédente…':label} {next}</p><progress className="deploy-progress" value={progress} max={100} aria-label="Progression du déploiement"/></>}
      {error&&<button type="button" className="button secondary" onClick={()=>{setError('');setRefresh(n=>n+1);}}>Actualiser le statut</button>}
      {success&&<a href={status.url} target="_blank" rel="noopener noreferrer" className="button primary">Ouvrir mon site <ArrowUpRight size={16}/></a>}
    </Dialog>}
  </>;
  return {controls,publish,status,busy,error,refresh:()=>{setError('');setRefresh(n=>n+1);}};
}
