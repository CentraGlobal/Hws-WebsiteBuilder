import {useState} from 'react';
import {ArrowUpRight,CloudUpload} from 'lucide-react';
import type {AutomationSnapshot} from '../site/automation';
import type {automationApi} from './api';
import {Dialog} from './components';

const phases=['Vérification des droits et de la version','Publication et contrôle de la page d’accueil','Vérification de la version active','Site en ligne'];

export function AgentDeploy({api,snapshot,disabled,refresh}:{api:ReturnType<typeof automationApi>;snapshot?:AutomationSnapshot;disabled:boolean;refresh:()=>void}) {
  const [phase,setPhase]=useState(-1),[error,setError]=useState(''),[url,setUrl]=useState('');
  const busy=phase>=0&&!error&&!url;
  async function deploy() {
    if(!snapshot||busy)return;
    setError('');setUrl('');setPhase(0);
    const rid=snapshot.selected;
    if(!rid||snapshot.state!=='idle'||snapshot.build?.phase!=='ready'||snapshot.revision!==snapshot.versions?.find(v=>v.rid===rid)?.revision) {
      setError('Il faut une version statique à jour, compilée et vérifiée sur mobile et ordinateur. Consultez Versions.');return;
    }
    const tab=window.open('about:blank','_blank');
    if(tab){tab.opener=null;tab.document.title='HWS · Déploiement';tab.document.body.textContent=phases[0]+'…';}
    const advance=(step:number)=>{setPhase(step);if(tab&&!tab.closed)tab.document.body.textContent=phases[step]+'…';};
    try {
      const status=await api.hosting();
      if(!status.canPublish)throw Error('La publication nécessite un compte propriétaire, une offre active et un domaine configuré. Votre aperçu est privé.');
      if(status.current!==rid) {
        advance(1);
        await api.changeHosting({action:'publish',rid,generation:status.generation});
      }
      advance(2);
      const result=await api.hosting();
      if(result.current!==rid||!result.url||!result.canPublish)throw Error('La version active a changé. Vérifiez les versions avant de réessayer.');
      setUrl(result.url);setPhase(3);refresh();
      if(tab&&!tab.closed)tab.location.replace(result.url);
    } catch(reason){tab?.close();setError(reason instanceof Error?reason.message:'Vérification impossible. Consultez Versions.');}
  }
  return <>
    <button type="button" className="button primary deploy-site" disabled={disabled||!snapshot||busy} onClick={()=>void deploy()}><CloudUpload size={17}/>Déployer mon site</button>
    {phase>=0&&<Dialog title="Déploiement du site" close={()=>{if(!busy)setPhase(-1);}}>
      {error?<p role="alert">{error}</p>:<><p role="status">{phases[phase]}</p><progress className="deploy-progress" value={phase+1} max={phases.length} aria-label="Progression du déploiement"/></>}
      {url&&<a href={url} target="_blank" rel="noopener noreferrer" className="button primary">Ouvrir mon site <ArrowUpRight size={16}/></a>}
    </Dialog>}
  </>;
}
