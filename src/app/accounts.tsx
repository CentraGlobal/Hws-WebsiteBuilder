import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ArrowRight,ArrowLeft,LogOut,ShieldCheck,UsersRound} from 'lucide-react';
import {accountApi,projectsApi} from './api';
import {Brand,StudioFooter} from './studio-identity';
import {AppearanceControl} from './appearance';
import type {Command,Profile} from '../site/accounts';
import './accounts.css';

const titles={login:'Connexion',register:'Créer votre compte',verify:'Confirmer votre adresse',forgot:'Mot de passe oublié',reset:'Nouveau mot de passe',challenge:'Double vérification'};
type Step=keyof typeof titles;
const fieldData=(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();return Object.fromEntries(new FormData(event.currentTarget));};
const roleName={viewer:'Lecture seule',editor:'Édition',owner:'Propriétaire'};
const password=<label>Mot de passe actuel<input type="password" name="password" autoComplete="current-password" required maxLength={128}/></label>;

export default function Accounts({profile,termsVersion}:{profile?:Profile;termsVersion?:string}){
  const [step,setStep]=useState<Step>('login');
  const [email,setEmail]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
  const [sites,setSites]=useState<{id:string;name:string}[]>([]);
  const [confirm,setConfirm]=useState(false);
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{heading.current?.focus();},[step]);
  useEffect(()=>{
    if(profile?.role!=='owner'||profile.provider==='access')return;
    const controller=new AbortController();
    void projectsApi.list(controller.signal).then(({projects})=>setSites(projects.filter(p=>!p.archived).map(p=>({id:p.id,name:p.automation?.name??p.summary?.name??p.id}))),()=>{if(!controller.signal.aborted)setError('Liste des sites indisponible.');});
    return ()=>controller.abort();
  },[profile?.contextId]);
  function go(next:Step){setError('');setNote('');setStep(next);}
  async function submit(op:Command,data:object={}){
    if(busy)return;
    setBusy(true);setNote('');setError('');
    try {
      const result=await accountApi.submit(op,data);
      if(result.step!=='done'){
        go(result.step);
        if(result.step==='login')setNote(op==='verify'?'Adresse confirmée. Connectez-vous.':'Mot de passe modifié. Connectez-vous.');
        if(op==='resend')setNote('Un nouveau code a été demandé.');
        return;
      }
      if(typeof BroadcastChannel!=='undefined'){
        const channel=new BroadcastChannel('hws-identity');channel.postMessage('refresh');channel.close();
      }
      if(['logout','remove','switch','accept'].includes(op))location.replace('/');
      else location.reload();
    }catch(cause){setError(cause instanceof Error?cause.message:'Opération impossible.');}
    finally{setBusy(false);}
  }
  const code=['verify','challenge','reset'].includes(step);
  const alerts=<>{error&&<p role="alert" className="inline-error">{error}</p>}{note&&<p role="status">{note}</p>}</>;
  const team=profile?.role==='owner';
  if(profile?.provider==='access')return <div className="dashboard-shell account-shell">
    <header><Brand/><AppearanceControl/></header>
    <main className="account-login"><section className="account-box">
      <h1>Mon espace privé</h1><p>{profile.email}</p>
      <p>La connexion à cet espace de préproduction est gérée par Cloudflare Access.</p>
      <div className="account-line"><a className="button quiet" href="/">Mes sites</a>
        <a className="button secondary" href="/cdn-cgi/access/logout">Déconnexion</a></div>
    </section></main><StudioFooter/>
  </div>;
  return <div className="dashboard-shell account-shell">
    <header><Brand/><AppearanceControl/></header>
    {!profile?<main className="account-login">
      <section className="account-box">
        <h1 ref={heading} tabIndex={-1}>{titles[step]}</h1>
        {code&&<p>Entrez le code à six chiffres envoyé par e-mail{email?` à ${email}`:''}.</p>}
        {step==='forgot'&&<p>Si votre adresse correspond à un compte, vous recevrez un code de réinitialisation.</p>}
        {alerts}
        <form key={step} onSubmit={event=>{
          const values=fieldData(event);
          if(step==='verify'||step==='reset')values.email=email;
          void submit(step,values);
        }}>
          {step==='register'&&<label>Nom complet<input name="name" autoComplete="name" required maxLength={70}/></label>}
          {!code&&<label>Adresse e-mail<input type="email" name="email" required autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)}/></label>}
          {code&&<label>Code de vérification<input name="otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required/></label>}
          {step==='login'?password:['register','reset'].includes(step)&&<label>Mot de passe · 12 caractères minimum<input type="password" name="password" autoComplete="new-password" minLength={12} maxLength={128} required/></label>}
          {step==='register'&&termsVersion&&<label><span><input type="checkbox" name="termsVersion" required value={termsVersion}/> J’accepte les <a href="/conditions" target="_blank" rel="noopener noreferrer">conditions d’utilisation</a> et j’ai lu la <a href="/confidentialite" target="_blank" rel="noopener noreferrer">politique de confidentialité</a>.</span></label>}
          <button className="button primary" disabled={busy}>{busy?'Vérification…':step==='login'?'Se connecter':step==='forgot'?'Recevoir le code':step==='register'?'Créer mon compte':'Confirmer'}<ArrowRight size={16}/></button>
        </form>
        {step==='login'?<div className="account-line"><button className="button quiet" disabled={busy} onClick={()=>go('forgot')}>Mot de passe oublié ?</button><button className="button quiet" disabled={busy} onClick={()=>go('register')}>Créer un compte</button></div>:
          <button className="button quiet" disabled={busy} onClick={()=>go('login')}><ArrowLeft size={16}/> Retour à la connexion</button>}
        {(step==='verify'||step==='login'&&email)&&<button className="button quiet" disabled={busy} onClick={()=>void submit('resend',{email})}>Renvoyer le code de confirmation</button>}
      </section>
    </main>:<main className="account-settings">
      <div className="account-line"><a className="button quiet" href="/"><ArrowLeft size={16}/>Mes sites</a><button disabled={busy} className="button secondary" onClick={()=>void submit('logout')}><LogOut size={16}/>Déconnexion</button></div>
      <h1>Mon compte</h1>{alerts}
      {termsVersion&&<div className="account-line"><a href="/conditions" target="_blank" rel="noopener noreferrer">Conditions</a><a href="/confidentialite" target="_blank" rel="noopener noreferrer">Confidentialité</a><a href="/assistance" target="_blank" rel="noopener noreferrer">Assistance et demandes sur mes données</a></div>}
      <section className="account-box"><h2>{profile.email}</h2><p>{roleName[profile.role]}{profile.projectId?' · Un seul site':''}</p>
        <form onSubmit={e=>void submit('profile',fieldData(e))}><label>Nom complet<input name="name" required defaultValue={profile.name} maxLength={70}/></label><button className="button secondary" disabled={busy}>Enregistrer le profil</button></form>
      </section>
      <section className="account-box"><h2><UsersRound size={19}/> Espaces et invitations</h2>
        {profile.active&&<button disabled={busy} className="button secondary" onClick={()=>void submit('switch',{id:null})}>Revenir à mon espace</button>}
        {profile.shared.map(g=><div key={g.id} className="account-line"><span>{g.email} · {roleName[g.role]} · {g.projectId?'Un site':'Tous les sites'}</span>
          {profile.active===g.id?<strong>Espace actif</strong>:<button disabled={busy} className="button secondary" onClick={()=>void submit(g.accepted?'switch':'accept',{id:g.id})}>{g.accepted?'Ouvrir':'Accepter'}</button>}
        </div>)}
        {team&&<><form onSubmit={event=>{const data=fieldData(event);if(data.projectId==='all')delete data.projectId;void submit('invite',data);}}>
          <label>E-mail du collaborateur<input type="email" required name="email"/></label>
          <label>Accès<select name="projectId" required defaultValue="">
            <option value="" disabled>Choisir un périmètre</option>{sites.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}<option value="all">Tous les sites actuels et futurs</option>
          </select></label>
          <label>Rôle<select name="role"><option value="viewer">Lecture seule</option><option value="editor">Édition</option></select></label>
          <button className="button primary" disabled={busy}>Inviter</button>
        </form>{profile.members.map(g=><div key={g.id} className="account-line"><span>{g.email} · {g.accepted?'Accès actif':'En attente'} · {g.projectId?sites.find(s=>s.id===g.projectId)?.name??'Un site':'Tous les sites'}</span>
          <select aria-label={`Rôle de ${g.email}`} value={g.role} disabled={busy} onChange={e=>void submit('role',{id:g.id,role:e.target.value})}><option value="viewer">Lecture seule</option><option value="editor">Édition</option></select>
          <button className="button secondary" disabled={busy} onClick={()=>void submit('revoke',{id:g.id})}>Retirer l’accès</button>
        </div>)}</>}
      </section>
      <section className="account-box"><h2><ShieldCheck size={19}/> Sécurité</h2>
        <p>Double vérification par e-mail : {profile.twoFactor?'activée':'désactivée'}.</p>
        <form onSubmit={e=>void submit(profile.twoFactor?'disable':'enable',fieldData(e))}>{password}<button disabled={busy} className="button secondary">{profile.twoFactor?'Désactiver':'Activer'} la double vérification</button></form>
        <button disabled={busy} className="button secondary" onClick={()=>void submit('others')}>Déconnecter les autres appareils</button>
      </section>
      <section className="account-box"><h2>Supprimer le compte</h2>
        {confirm?<form onSubmit={e=>void submit('remove',fieldData(e))}><p>Vous perdrez l’accès à votre espace. Cette action ne supprime pas les fichiers du moteur et ne résilie pas un abonnement.</p>{password}<button disabled={busy} className="button secondary">Confirmer la suppression</button><button type="button" className="button quiet" onClick={()=>setConfirm(false)}>Annuler</button></form>:<button className="button quiet" onClick={()=>setConfirm(true)}>Supprimer mon compte</button>}
      </section>
    </main>}
    <StudioFooter/>
  </div>;
}
