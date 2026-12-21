import {realpathSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

// One active registry owns each local store. A second runner would otherwise
// treat another process's running sessions as interrupted. The auxiliary
// transaction takes an OS-backed lock without blocking reads of agent.sqlite.
export function openRuntimeStore(database){
  const db=new DatabaseSync(database);
  let owner;
  function close(){
    try {db.close();} finally {owner?.close();}
  }
  try {
    if(database!==':memory:'){
      owner=new DatabaseSync(`${realpathSync(database)}.owner.sqlite`);
      try {owner.exec('BEGIN IMMEDIATE');}
      catch(error){
        if(error.errcode!==5)throw error;
        throw Object.assign(Error('Un moteur HWS utilise déjà cette base.'),{code:'HWS_STORE_BUSY'});
      }
    }
    return {db,close};
  }catch(error){close();throw error;}
}

// Normalize both the session and its technical status. Never replay work on
// restart: the previous provider request may already have been billed.
export function markInterrupted(session){
  session.state='failed';
  session.error='Session interrompue. La dernière demande n’a pas été relancée.';
  for(const step of session.steps){
    if(step.type==='tool'&&['pending','running'].includes(step.state)){
      step.state='error';step.title='Opération interrompue.';
    }
  }
  if(['building','checking'].includes(session.build?.phase)){
    session.build={phase:'failed',detail:'Compilation interrompue.',revision:session.build.revision};
  }
}
