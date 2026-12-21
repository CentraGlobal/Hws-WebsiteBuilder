import {projectMemory} from './project-memory.mjs';

// Private adapter for the loopback Studio. No browser headers or model-controlled URL.
export function localAccess(port,token) {
  return async (scope,project,signal)=>{
    const response=await fetch(`http://127.0.0.1:${port}/__hws_agent_access`,{
      method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(6000)]),
      headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({scope,project}),
    });
    if(!response.ok)throw Error('Access check unavailable');
    return (await response.json()).allowed===true;
  };
}

// Private, project-scoped client instructions. No model replies, guides or tool
// outputs are promoted to requirements. Append in the request receipt transaction.
export function projectBriefs(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS project_briefs (
    scope TEXT NOT NULL, project TEXT NOT NULL, seq INTEGER NOT NULL,
    prompt TEXT NOT NULL, legacy INTEGER NOT NULL,
    PRIMARY KEY(scope,project,seq))`);
  const latest=db.prepare('SELECT max(seq) AS seq FROM project_briefs WHERE scope=? AND project=?');
  const put=db.prepare('INSERT INTO project_briefs VALUES (?,?,?,?,?)');
  const get=db.prepare('SELECT seq,prompt,legacy FROM project_briefs WHERE scope=? AND project=? AND seq=?');
  const total=s=>latest.get(s.scope,s.id).seq??0;
  const memory=projectMemory(db);
  function read(s,index) {
    const row=get.get(s.scope,s.id,index);
    return row?{index:row.seq,prompt:row.prompt,legacy:!!row.legacy}:null;
  }
  return {
    read,total,memory,
    append(s,create) {
      const own=!db.isTransaction;
      if(own)db.exec('BEGIN IMMEDIATE');
      try {
        let seq=total(s);
        function add(text,legacy){
          put.run(s.scope,s.id,++seq,text,legacy);
        }
        if(!seq&&!create)for(const m of s.messages.slice(0,-1))if(m.role==='user')add(m.content,1);
        add(s.messages.at(-1).content,0);
        if(own)db.exec('COMMIT');
      }catch(error){if(own)db.exec('ROLLBACK');throw error;}
    },
    context(s,recent,budget) {return memory.context(s,total(s),recent,budget);},
  };
}

// Keep the initial instructions and the current user request. Drop whole, completed
// tool exchanges first so tool_call_id pairs never get separated on long runs.
export function fitContext(messages,pinned=1,maxBytes=660000) {
  const sizes=messages.map(m=>Buffer.byteLength(JSON.stringify(m))+1);
  let size=1+sizes.reduce((a,b)=>a+b,0);
  function drop(index,count){
    messages.splice(index,count);
    for(const n of sizes.splice(index,count))size-=n;
  }
  while(messages.length>170||size>maxBytes) {
    const last=messages.findLastIndex(m=>m.role==='user');
    if(last>pinned) {drop(pinned,1);continue;}
    const first=last+1;
    const next=messages.findIndex((m,i)=>i>first&&m.role==='assistant');
    if(next>first) {drop(first,next-first);continue;}
    for(const m of messages) {
      if(m.role==='tool')m.content=m.content.slice(0,2000);
      for(const call of m.tool_calls??[]) {
        if(call.function.arguments.length>1000)call.function.arguments='{}';
      }
    }
    if(Buffer.byteLength(JSON.stringify(messages))>maxBytes||messages.length>170)throw Object.assign(Error('Context too large'),{reason:'context_limit'});
    break;
  }
}

// Only after an explicit size rejection. Keep the system, pinned brief, live
// prompt and latest *complete* tool exchange. Never replay earlier tools.
export function compactContext(messages,pinned) {
  const user=messages.findLastIndex(m=>m.role==='user');
  const last=messages.findLastIndex(m=>m.role==='assistant');
  const kept=[...messages.slice(0,pinned),messages[user]];
  if(last>user) {
    for(const m of messages.slice(last)) {
      if(m.role==='tool'&&m.content.length>1800)kept.push({...m,content:m.content.slice(0,1800)+' [truncated]'});
      else if(m.tool_calls)kept.push({...m,content:m.content?.slice(0,1000)??null,tool_calls:m.tool_calls.map(call=>
        call.function.arguments.length>1000?{...call,function:{...call.function,arguments:'{}'}}:call)});
      else kept.push(m);
    }
  }
  if(JSON.stringify(kept).length>=JSON.stringify(messages).length)return false;
  messages.splice(0,messages.length,...kept);
  return true;
}

const diagnostics={
  output_limit:'La réponse a été coupée à la limite de sortie du modèle. Aucun fragment n’a été exécuté.',
  response_too_large:'La réponse dépasse la taille acceptée par le service HWS.',
  context_limit:'Le contexte dépasse la capacité du modèle. Reprenez sur une étape plus ciblée ou avec un modèle à contexte plus large.',
  timeout:'Le délai de réponse est dépassé. La demande n’a pas été renvoyée automatiquement.',
  transport:'La liaison avec le service IA a été interrompue. Aucun renvoi automatique.',
  gateway_unavailable:'La passerelle IA n’a pas fourni de réponse exploitable. Réessayez plus tard.',
  catalog:'Le catalogue IA n’a pas pu être consulté. Actualisez la connexion.',
  model_unavailable:'Le modèle choisi ne figure plus dans le catalogue actif. Choisissez un autre modèle.',
  invalid_request:'Le service HWS n’a pas pu valider la requête avant envoi au modèle.',
  access_denied:'Le service IA a refusé l’accès. Vérifiez les droits du compte fournisseur.',
  tools_unavailable:'Le fournisseur indique que ce modèle ne prend pas en charge les outils demandés.',
  vision_unavailable:'Le modèle n’accepte pas les captures fournies.',
  filtered:'Le fournisseur a interrompu la réponse avec son filtre de contenu.',
  empty_response:'La réponse du modèle ne contenait ni texte ni opération.',
  invalid_response:'Le service IA a renvoyé une réponse illisible ou incomplète.',
  workspace_access:'La vérification des droits du projet n’a pas abouti.',
  runtime:'Le moteur local a rencontré une erreur pendant le traitement.'
};

export function interruption(error,stage,calls) {
  const status=Number.isInteger(error?.status)&&error.status>=400&&error.status<=599?error.status:null;
  const reason=error?.reason;
  const detail=Object.hasOwn(diagnostics,reason)?diagnostics[reason]:stage==='workspace_access'?diagnostics.workspace_access:
    error?.name==='TimeoutError'?diagnostics.timeout:stage==='inference'?
      (status?'Le service IA a refusé ou interrompu cette étape.':diagnostics.transport):diagnostics.runtime;
  return `Après ${calls} réponse${calls===1?'':'s'}${status?` · HTTP ${status}`:''} : ${detail} Les fichiers enregistrés sont conservés.`;
}
