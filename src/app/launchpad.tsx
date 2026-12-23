import { ArrowRight, Braces, Fingerprint, Plus, ScanLine, Sparkles } from 'lucide-react';
import './launchpad.css';

export function Launchpad({ create, disabled }: { create: () => void; disabled: boolean }) {
  return <section className="launchpad" aria-labelledby="launchpad-title">
    <div className="launchpad-copy">
      <p className="launchpad-kicker"><Fingerprint size={16}/> HWS STUDIO <span/> MES SITES</p>
      <h1 id="launchpad-title">Votre site,<br/><em>en vos mots.</em></h1>
      <p>Décrivez votre activité et vos envies. L’agent prépare votre site et vous pouvez le tester en privé avant de le publier.</p>
      <div className="launchpad-actions"><button type="button" className="button primary" onClick={create} disabled={disabled}><Plus size={18}/> Créer un site<ArrowRight size={17}/></button></div>
    </div>
    <div className="launchpad-motif" aria-hidden="true">
      <span className="motif-coordinates"><ScanLine size={16}/> VOTRE PREMIER SITE</span>
      <div className="motif-plate motif-plate-back launch-flow"><Braces size={23}/><span>APERÇU</span><b>Votre site en privé</b></div>
      <div className="motif-plate motif-plate-front launch-flow"><Sparkles size={25}/><span>VOTRE IDÉE</span><b>« Un site pour mon riad »</b></div>
      <span className="motif-caption">DÉCRIVEZ → AJUSTEZ → PUBLIEZ</span>
    </div>
  </section>;
}
