import {Layers3} from 'lucide-react';
import type {AgentId} from '../site/automation';
import {StudioSelect} from './studio-controls';

const profiles = {
  build: {label:'Build',detail:'Créer, modifier et tester les fichiers du projet.'},
  plan: {label:'Plan',detail:'Lire, explorer les références et proposer une démarche sans modifier le site.'},
  'hws-web-architect': {label:'HWS Web Architect',detail:'Concevoir le site, étudier les références, vérifier le mobile, le SEO et le parcours de réservation.'},
};
export function AgentPicker({available,value,change,disabled,caption}:{available?:AgentId[];value:AgentId;change:(next:AgentId)=>void;disabled:boolean;caption?:string}) {
  if(!available?.length)return null;
  return <StudioSelect label="Agent" caption={caption} icon={<Layers3 size={16}/>} className="agent-profile-picker" title={profiles[value].detail}
    value={value} onChange={v=>change(v as AgentId)} disabled={disabled} choices={available.map(id=>({value:id,...profiles[id]}))}/>;
}
