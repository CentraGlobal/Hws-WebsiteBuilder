import {Buffer} from 'node:buffer';
import {projectBriefs} from '../agent-session.mjs';

// Per-site SQLite, owned by Cloudflare, not the disposable Linux container.
// A document may exceed the per-row limit. Commit its chunks in a single
// transaction with the receipt, conversation and initial job state.
export function projectStore(storage){
  const sql=(query,...values)=>storage.sql.exec(query,...values);
  const atomic=fn=>storage.transactionSync(fn);
  sql(`CREATE TABLE IF NOT EXISTS documents(name TEXT,part INTEGER,data BLOB NOT NULL,PRIMARY KEY(name,part));
    CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,digest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY,id TEXT UNIQUE,speaker TEXT,text TEXT,at INTEGER,delivered INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS pending ON messages(seq) WHERE delivered=0;`);
  const briefs=projectBriefs({exec:sql,transactionSync:atomic,isTransaction:true,
    prepare:q=>({get:(...v)=>sql(q,...v).toArray()[0],all:(...v)=>sql(q,...v).toArray(),run:(...v)=>sql(q,...v)})});
  function get(name){
    const chunks=sql('SELECT data FROM documents WHERE name=? ORDER BY part',name).toArray();
    return chunks.length?JSON.parse(Buffer.concat(chunks.map(row=>Buffer.from(row.data))).toString()):null;
  }
  function remove(name){sql('DELETE FROM documents WHERE name=?',name);}
  function put(name,value){
    const data=Buffer.from(JSON.stringify(value));
    remove(name);
    for(let i=0;i<data.length;i+=524288){
      const block=data.subarray(i,i+524288);
      sql('INSERT INTO documents VALUES(?,?,?)',name,i,block.buffer.slice(block.byteOffset,block.byteOffset+block.byteLength));
    }
  }
  function message(state,speaker,text){
    const id=crypto.randomUUID();
    sql('INSERT INTO messages(seq,id,speaker,text,at) VALUES(?,?,?,?,?)',++state.conversationSize,id,speaker,text,Date.now());
    state.steps.push({type:'message',id,speaker,text:text.slice(0,20000),...(speaker==='agent'&&Number.isSafeInteger(state.creditsRemaining)?{creditsRemaining:state.creditsRemaining}:{})});
  }
  function conversation(before){
    const rows=sql('SELECT seq,id,speaker,text,at FROM messages WHERE seq<? ORDER BY seq DESC LIMIT 9',before).toArray();
    return {messages:rows.slice(0,8).reverse(),before:rows.length>8?rows[7].seq:null,source:'runtime'};
  }
  async function replicate(service,now=Date.now()){
    const retry=get('replica-retry');
    if(retry?.at>now)return retry.at;
    const s=get('state');if(!s)return;
    const rows=sql('SELECT seq,id,speaker,text,at FROM messages WHERE delivered=0 ORDER BY seq LIMIT 8').toArray();
    if(!rows.length)return;
    try{
      const result=await service.appendMessages(rows.map(row=>({...row,scope:s.scope,project:s.id})));
      if(result?.stored!==true)throw Error('Replica unavailable');
    }catch{
      // Never persist the RPC error: it may contain message data. The private
      // outbox stays authoritative even across eviction or a lost acknowledgment.
      const failures=Math.min(8,(retry?.failures??0)+1);
      const delay=Math.min(3600000,30000*2**(failures-1));
      const at=now+Math.floor(delay*(0.9+Math.random()*0.1));
      atomic(()=>put('replica-retry',{failures,at}));
      return at;
    }
    atomic(()=>{
      sql('UPDATE messages SET delivered=1 WHERE delivered=0 AND seq<=?',rows.at(-1).seq);
      remove('replica-retry');
    });
    return rows.length===8?now+1000:undefined;
  }
  return {get,put,remove,atomic,briefs,message,conversation,replicate,
    receipt:id=>sql('SELECT digest FROM receipts WHERE id=?',id).toArray()[0]?.digest,
    accept:(id,digest)=>sql('INSERT INTO receipts VALUES(?,?)',id,digest)};
}
