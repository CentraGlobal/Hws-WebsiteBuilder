import { ArrowLeft, Braces, CircleAlert, Eye, FolderOpen, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { BuildStatus } from '../site/projects';
import { WebSourceList } from './web-source-fields';

const activity = { queued: 'En attente du build', reading: 'Lecture des références web', building: 'Génération du site par l’IA', validating: 'Validation de la structure', ready: 'Site généré', failed: 'Build à relancer' } as const;
const tabs = [['preview', 'Aperçu', Eye], ['code', 'Code', Braces]] as const;
type Tab = typeof tabs[number][0];

export function BuildProgress({ name, build, notice, busy, retry }: { name: string; build: BuildStatus; notice: string; busy: boolean; retry: () => void }) {
  const [tab, setTab] = useState<Tab>('preview');
  return <div className="editor-shell lab build-studio">
    <header className="build-header"><a href="/" className="icon-button" aria-label="Retour aux projets"><ArrowLeft size={19}/></a><b>{name}</b><div role="group" aria-label="Outils du Studio" className="lab-segments">{tabs.map(([id, title, Icon]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}><Icon size={15}/>{title}</button>)}</div></header>
    <div className="build-grid">
      <aside className="build-tree" aria-label="Arborescence du projet"><FolderOpen size={19}/><h2>Arborescence</h2><p className="muted small">Les pages et fichiers apparaissent après la validation du résultat. Aucun contenu fictif ne remplace le build.</p></aside>
      <main className="build-main">
        {build.state === 'failed' ? <CircleAlert size={30} aria-hidden="true"/> : <Sparkles size={30} aria-hidden="true"/>}
        <h1>{activity[build.state]}</h1>
        <p className="muted">{build.label} · Tentative {build.attempt}</p>
        <p role={build.state === 'failed' ? 'alert' : 'status'}>{build.error ?? (tab === 'code' ? 'La structure et les fichiers seront visibles ici.' : 'Le build continue si vous quittez cet écran. Vous pourrez revenir à ce projet.')}</p>
        {!!build.webSources?.length && <WebSourceList sources={build.webSources}/>}
        {notice && <p role="status" className="small muted">{notice}</p>}
        {build.state === 'failed' && <button type="button" disabled={busy} className="button primary" onClick={retry}>Relancer le build</button>}
      </main>
    </div>
  </div>;
}
