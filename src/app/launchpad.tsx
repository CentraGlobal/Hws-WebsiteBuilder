import { ArrowRight, Braces, Fingerprint, Plus, ScanLine, Sparkles } from 'lucide-react';
import './launchpad.css';

export function Launchpad({ create, disabled }: { create: () => void; disabled: boolean }) {
  return <section className="launchpad" aria-labelledby="launchpad-title">
    <div className="launchpad-copy">
      <p className="launchpad-kicker"><Fingerprint size={16}/> HWS STUDIO <span/> ESPACE D’AGENTS</p>
      <h1 id="launchpad-title">Décrivez.<br/><em>Pilotez.</em></h1>
      <p>Choisissez un modèle IA et écrivez votre consigne. Le Studio réunit l’activité de l’agent, les fichiers du projet et son aperçu.</p>
      <div className="launchpad-actions"><button type="button" className="button primary" onClick={create} disabled={disabled}><Plus size={18}/> Créer un site<ArrowRight size={17}/></button></div>
    </div>
    <div className="launchpad-motif" aria-hidden="true">
      <span className="motif-coordinates"><ScanLine size={16}/> 01 / ESPACE DE TRAVAIL</span>
      <div className="motif-plate motif-plate-back launch-flow"><Braces size={23}/><span>WORKSPACE</span><b>Fichiers et outils</b></div>
      <div className="motif-plate motif-plate-front launch-flow"><Sparkles size={25}/><span>INSTRUCTION</span><b>Votre vision en mots.</b></div>
      <span className="motif-caption">CONSIGNE → AGENT → APERÇU</span>
    </div>
  </section>;
}
