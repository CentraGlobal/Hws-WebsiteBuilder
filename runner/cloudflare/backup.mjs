import {Buffer} from 'node:buffer';
import {checkObject,digest,documents,manifest,maxPart,maxParts,maxTotal,objects,owner,tables} from './backup-format.mjs';

const encode=value=>Buffer.from(JSON.stringify(value));
const queries={
  messages:'SELECT seq,id,speaker,text,at FROM messages ORDER BY seq',
  receipts:'SELECT id,digest FROM receipts ORDER BY id',
  project_briefs:'SELECT seq,prompt,legacy FROM project_briefs WHERE scope=? AND project=? ORDER BY seq',
  memory_passages:'SELECT seq,part,text,kind,priority,archived,changed_by FROM memory_passages WHERE scope=? AND project=? ORDER BY seq,part',
};

// A point exists only after the authenticated manifest is written. Partial
// uploads cannot displace an older point. No job, session or release channel.
export async function archiveProject({storage,store,source,writer,identity,authorize,valid,now=Date.now()}){
  const target={...owner.parse(identity),snapshot:crypto.randomUUID()};
  const check=()=>{if(!valid())throw Error('Snapshot superseded');};
  if(await authorize()!==true)throw Error('Backup denied');
  check();
  const docs=documents.parse({state:store.get('state'),files:store.get('files')??[],previous:store.get('previous')});
  const {state}=docs;
  if(state.scope!==target.scope||state.id!==target.id)throw Error('Owner mismatch');
  const parts=[];let total=0;
  async function append(kind,data,object){
    check();total+=data.length;
    if(parts.length>=maxParts||!data.length||data.length>maxPart||total>maxTotal)throw Error('Backup exceeds limit');
    const sha256=digest(data);
    if(await writer.append(target,parts.length,new Uint8Array(data))!==true)throw Error('Backup write refused');
    check();parts.push({kind,size:data.length,sha256,...(object?{object}:{})});
  }
  await append('documents',encode(docs));
  for(const [kind,query] of Object.entries(queries)){
    const args=query.includes('WHERE')?[state.scope,state.id]:[];
    let offset=0;
    // Page the private history, never keep a SQLite cursor across external I/O.
    const limit=kind==='memory_passages'||kind==='receipts'?256:32;
    while(true){
      check();
      const rows=storage.sql.exec(`${query} LIMIT ? OFFSET ?`,...args,limit,offset).toArray();
      if(!rows.length)break;
      for(const row of rows)tables[kind].parse(row);
      await append(kind,encode(rows));offset+=rows.length;
      if(rows.length<limit)break;
    }
    if(kind==='messages'&&offset!==state.conversationSize)throw Error('Incomplete history');
  }
  let index;
  for(const [path,spec] of objects(docs)){
    check();
    const file=await source.get(`sites/${target.scope}/${target.id}/${path}`);
    if(!file||file.size>maxPart)throw Error('Backup source unavailable');
    const data=Buffer.from(await file.arrayBuffer());
    index=checkObject(spec,data,index);
    await append('object',data,path);
  }
  if(await authorize()!==true)throw Error('Backup denied');
  check();
  const record=manifest.parse({...target,format:1,at:now,revision:state.version,parts});
  if(await writer.append(target,'manifest',new Uint8Array(encode(record)))!==true)throw Error('Backup not confirmed');
  return {at:now,revision:state.version,snapshot:target.snapshot};
}

const interval=15*60000;
// The dirty marker and the change that caused it share the project transaction.
export function markDirty(store,now=Date.now()){
  const previous=store.get('backup')??{};
  store.put('backup',{...previous,change:crypto.randomUUID(),due:previous.due??now+interval});
}
export async function runBackup(options,now=Date.now()){
  const {store}=options,record=store.get('backup');
  if(!record?.due||record.due>now)return record?.due;
  const valid=()=>store.get('backup')?.change===record.change;
  let last;
  try{last=await archiveProject({...options,valid,now});}
  catch{/* Only the failure count and next attempt are retained. */}
  return store.atomic(()=>{
    const current=store.get('backup');
    if(!valid()){
      const due=now+interval;store.put('backup',{...current,due});return due;
    }
    if(last){store.put('backup',{last});return;}
    const failures=Math.min(8,(record.failures??0)+1);
    const due=now+Math.min(3600000,30000*2**(failures-1));
    store.put('backup',{...record,failures,due});return due;
  });
}
