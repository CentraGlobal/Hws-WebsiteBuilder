import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './studio.css';
import './product.css';
import './workbench.css';
import './appearance.css';
import { Brand } from './studio-identity';
import { projectApi,accountApi,bindContext,studioBase } from './api';
import type {Profile} from '../site/accounts';
import type { ProjectKind } from '../site/automation';

const Dashboard = lazy(() => import('./dashboard'));
const Studio = lazy(() => import('./studio'));
const StandalonePreview = lazy(() => import('./standalone-preview'));
const AgentStudio = lazy(() => import('./agent-studio'));
const Accounts = lazy(()=>import('./accounts'));
const editorId = location.pathname.slice(studioBase.length).match(/^\/editor\/([\da-f-]{36})\/?$/)?.[1];
const isPrivatePreview = new URLSearchParams(location.search).get('mode') === 'preview';

const loading = <main className="loading"><Brand/><p role="status">Ouverture de votre espace…</p></main>;
function EditorEntry({ id,profile }: { id: string;profile?:Profile }) {
  const [kind, setKind] = useState<ProjectKind>();
  const [name,setName] = useState('');
  const [legacyComposer, setLegacyComposer] = useState(false);
  const [issue, setIssue] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setIssue('');
    projectApi(id).kind(controller.signal).then(value => {
      if (!controller.signal.aborted) { setKind(value.kind); setName(value.name); setLegacyComposer(value.legacyComposer === true); }
    }, error => { if (!controller.signal.aborted) setIssue(error instanceof Error ? error.message : 'Espace de travail indisponible.'); });
    return () => controller.abort();
  }, [id, attempt]);
  if (issue) return <main className="loading"><Brand/><p role="alert">{issue}</p><button type="button" className="button secondary" onClick={() => retry(n => n + 1)}>Réessayer</button><a href="/">Retour aux sites web</a></main>;
  if (!kind) return loading;
  if (kind === 'legacy' && isPrivatePreview) return <StandalonePreview projectId={id}/>;
  if (kind === 'legacy' && (legacyComposer || new URLSearchParams(location.search).get('mode')==='legacy')) return <Studio projectId={id} legacyComposer={legacyComposer}/>;
  return <AgentStudio projectId={id} name={name} historical={kind==='legacy'} previewFirst={isPrivatePreview} locked={profile?.role==='viewer'} canDeploy={!studioBase&&(!profile||profile.role==='owner')}/>;
}

function SessionGate(){
  const [account,setAccount]=useState<Awaited<ReturnType<typeof accountApi.current>>>();
  const [issue,setIssue]=useState(false);
  useEffect(()=>{
    let controller:AbortController|undefined;
    const check=()=>{
      controller?.abort();const next=controller=new AbortController();
      void accountApi.current(next.signal).then(value=>{
        if(next.signal.aborted)return;
        bindContext(value.profile?.contextId);setAccount(value);setIssue(false);
      },()=>{if(!next.signal.aborted)setIssue(true);});
    };
    check();
    const channel=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('hws-identity');
    const visible=()=>{if(document.visibilityState==='visible'&&account?.enabled)check();};
    const timer=account?.profile?setInterval(visible,30000):undefined;
    channel?.addEventListener('message',check);
    window.addEventListener('hws-session-expired',check);
    document.addEventListener('visibilitychange',visible);
    window.addEventListener('pageshow',visible);
    return ()=>{controller?.abort();channel?.close();clearInterval(timer);window.removeEventListener('hws-session-expired',check);document.removeEventListener('visibilitychange',visible);window.removeEventListener('pageshow',visible);};
  },[account?.enabled,!!account?.profile]);
  if(issue)return <main className="loading"><Brand/><p role="alert">Impossible de vérifier la session.</p><button className="button secondary" onClick={()=>location.reload()}>Réessayer</button></main>;
  if(!account)return loading;
  const profile=account.profile??undefined;
  if(account.enabled&&(!profile||new URLSearchParams(location.search).get('vue')==='compte'))return <Accounts key={profile?.contextId} profile={profile}/>;
  return editorId?<EditorEntry key={profile?.contextId} id={editorId} profile={profile}/>:<Dashboard key={profile?.contextId} profile={profile}/>;
}
createRoot(document.querySelector('#root')!).render(<Suspense fallback={loading}>
  <SessionGate/>
</Suspense>);
