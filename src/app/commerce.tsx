import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, CircleAlert, CreditCard, RotateCw, Wallet } from 'lucide-react';
import { offerIds, offers, topup, trial, type Charge, type CommerceSummary } from '../site/commerce';
import { commerceApi } from './api';
import { Dialog } from './components';
import './commerce.css';

const format = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });
const source = { trial: 'Essai', hosting: 'Crédits de bienvenue', topup: 'Recharge',adjustment:'Ajustement HWS' };
const states = { pending: 'En attente', spent: 'Débit confirmé', returned: 'Rendus' };

export function OfferView({ access, reload }: { access?: CommerceSummary; reload: () => Promise<void> }) {
  const [buy, setBuy] = useState<Charge | 'portal' | null>(null);
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(false);
  const guard = useRef(false);
  const returned = new URL(location.href).searchParams.get('paiement') === 'retour';
  useEffect(() => {
    if (!returned) return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, 5000);
    const stop = window.setTimeout(() => clearInterval(timer), 45_000);
    return () => { clearTimeout(stop); clearInterval(timer); };
  }, [returned, reload]);
  const open = (charge: Charge | 'portal') => { setError(''); setBuy(charge); };
  async function submit() {
    if (!buy || guard.current) return;
    guard.current = true; setWaiting(true); setError('');
    try {
      const result = await (buy === 'portal' ? commerceApi.portal() : commerceApi.checkout(buy));
      const url = new URL(result.url);
      const expected = buy === 'portal' ? 'https://billing.stripe.com' : 'https://checkout.stripe.com';
      if (url.origin !== expected) throw new Error('Lien de paiement non reconnu.');
      location.assign(url.href);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Le paiement ne peut pas être ouvert.'); }
    finally { guard.current = false; setWaiting(false); }
  }
  if (!access) return <div className="commerce-panel"><p>Impossible de lire l’offre pour cet espace.</p><button className="button secondary" type="button" onClick={() => void reload()}>Réessayer</button></div>;
  const title = access.status === 'development' ? 'Espace de développement' : access.status === 'trial' ? 'Essai gratuit' : access.status === 'past_due' ? 'Paiement à régulariser' : access.status === 'expired' ? 'Accès expiré' : `Offre ${offers[access.plan!].label}`;
  return <div className="commerce-content">
    {returned && <p role="status" className="commerce-note"><CircleAlert size={16}/> La page de retour ne vaut pas confirmation. L’accès est mis à jour après validation du paiement.</p>}
    <section className="commerce-panel" aria-label="Votre accès">
      <div className="commerce-group"><div><p className="commerce-kicker">VOTRE ACCÈS</p><h2>{title}</h2></div><button type="button" className="icon-button" aria-label="Actualiser le solde" onClick={() => void reload()}><RotateCw size={17}/></button></div>
      <div className="commerce-stats"><div><span>Sites dans l’espace</span><strong>{access.projects} / {access.limit}</strong><small>Archives incluses</small></div><div><span>Crédits disponibles</span><strong>{access.credits ?? '—'}</strong><small>{access.credits === null ? 'Non décomptés dans cet espace' : 'Solde partagé entre les projets'}</small></div></div>
      {access.status === 'trial' && <p className="commerce-note"><CircleAlert size={16}/> Aperçu privé uniquement. L’essai se termine le {format.format(access.until!)}.</p>}
      {['expired', 'past_due'].includes(access.status) && <p className="commerce-note"><CircleAlert size={16}/> Vos brouillons sont conservés. La mise en ligne reprend avec un hébergement actif.</p>}
      {access.suspended?<p role="alert">Espace suspendu. La gestion de votre abonnement reste accessible. <a href="/assistance">Contacter HWS</a></p>:access.status === 'active' && <p className="commerce-ok"><Check size={16}/> Publication incluse. Période payée jusqu’au {format.format(access.until!)}.</p>}
      {access.hasPortal && <button className="button secondary" type="button" onClick={() => open('portal')}><CreditCard size={16}/> Gérer abonnement et factures <ArrowUpRight size={15}/></button>}
    </section>
    <section className="commerce-panel" aria-label="Offres d’hébergement">
      <h2>Offres d’hébergement</h2>
      <p className="muted small">L’essai dure {trial.days} jours, avec {trial.projects} site et {trial.credits} crédits. Un hébergement actif est nécessaire pour publier.</p>
      <div className="commerce-offers">{offerIds.map(id => <article key={id}><h3>{offers[id].label}</h3><p className="muted small">{offers[id].description}</p>
        <ul><li>{offers[id].projects} sites</li><li>{offers[id].welcomeCredits} crédits de bienvenue, une fois</li></ul>
        {access.enabled.includes(id) && <button className="button secondary" type="button" onClick={() => open(id)}>Voir le prix et choisir <ArrowUpRight size={16}/><span className="sr-only"> {offers[id].label}</span></button>}
      </article>)}</div>
      {!access.enabled.length && !access.hasPortal && <p className="muted small">La facturation en ligne n’est pas ouverte pour cet espace.</p>}
    </section>
    <section className="commerce-panel" aria-label="Crédits et consommation">
      <div className="commerce-group"><h2><Wallet size={18}/> Crédits et consommation</h2>{access.enabled.includes('credits') && <button className="button secondary" type="button" onClick={() => open('credits')}>Recharger {topup.credits} crédits</button>}</div>
      {access.budget&&<p>Depuis minuit UTC : {access.budget.used} / {access.budget.daily} crédits, réservations incluses. Plafond par mission : {access.budget.mission}. {access.budget.pending} opération(s) en attente.</p>}
      {access.budget&&<details><summary>Tarifs des modèles en crédits</summary><p className="muted small">Une mission peut nécessiter plusieurs appels. Chaque appel réserve le maximum indiqué, puis le débit est arrondi au crédit supérieur. Une consommation incertaine reste en attente de vérification.</p>
        <ul className="commerce-ledger">{access.budget.prices.map(p=><li key={p.model}><span>{p.model}<br/>{p.inputPerThousand} en entrée · {p.outputPerThousand} en sortie pour 1 000 jetons</span><b>Réservation : {p.reserve}</b></li>)}</ul></details>}
      <p className="muted small">Le coût de la demande dépend du modèle choisi. Les recharges expirent après {topup.days} jours.</p>
      {!!access.packs.length && <ul className="commerce-ledger">{access.packs.map((pack, i) => <li key={`${pack.kind}-${i}`}><span>{source[pack.kind]} · {pack.expiresAt ? `jusqu’au ${format.format(pack.expiresAt)}` : 'sans date de péremption'}</span><b>{pack.balance} crédits</b></li>)}</ul>}
      {!!access.usage.length && <ul className="commerce-ledger">{access.usage.map(item => <li key={item.id}><span>{item.model} · {format.format(item.at)}{item.input!==undefined&&<small> · {item.input} jetons reçus / {item.output} produits</small>}</span><b>{item.units} · {states[item.state]}</b></li>)}</ul>}
      {!access.usage.length && <p className="muted small">Aucune consommation enregistrée.</p>}
    </section>
    {buy && <Dialog title={buy === 'portal' ? 'Gérer la facturation' : buy === 'credits' ? 'Recharger des crédits' : `Choisir ${offers[buy].label}`} close={() => { if (!waiting) setBuy(null); }}>
      <p className="muted">{buy === 'portal' ? 'Le portail Stripe permet de gérer le renouvellement, vos moyens de paiement et vos factures.' : 'Le montant, la devise et la périodicité seront affichés sur Stripe avant votre confirmation. Rien n’est débité dans le Studio.'}</p>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <button type="button" className="button primary" disabled={waiting} onClick={() => void submit()}>{waiting ? 'Ouverture…' : 'Continuer sur Stripe'} <ArrowUpRight size={16}/></button>
    </Dialog>}
  </div>;
}
