// One ordered conversation per (authenticated workspace, site). Messages are
// immutable. The delivery flag is the durable outbox: ack only after D1 commits.
export function conversations(db,replicate) {
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_messages (
    scope TEXT NOT NULL, project TEXT NOT NULL, seq INTEGER NOT NULL,
    id TEXT NOT NULL, speaker TEXT NOT NULL, text TEXT NOT NULL, at INTEGER,
    delivered INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(scope,project,seq),
    UNIQUE(scope,project,id));
    CREATE INDEX IF NOT EXISTS conversation_retries ON conversation_messages(retry_at) WHERE delivered=0;`);
  const append=db.prepare(`INSERT INTO conversation_messages(scope,project,seq,id,speaker,text,at)
    VALUES(?,?,?,?,?,?,?)`);
  const last=db.prepare('SELECT MAX(seq) AS seq FROM conversation_messages WHERE scope=? AND project=?');
  const page=db.prepare(`SELECT seq,id,speaker,text,at FROM conversation_messages
    WHERE scope=? AND project=? AND seq<? ORDER BY seq DESC LIMIT 9`);
  const pending=db.prepare(`SELECT scope,project,seq,id,speaker,text,at FROM conversation_messages
    WHERE delivered=0 AND retry_at<=? AND (scope,project)=(SELECT scope,project FROM conversation_messages
      WHERE delivered=0 AND retry_at<=? ORDER BY retry_at,rowid LIMIT 1) ORDER BY seq LIMIT 8`);
  const retry=db.prepare('UPDATE conversation_messages SET retry_at=? WHERE scope=? AND project=? AND seq=? AND delivered=0');
  const waiting=db.prepare('SELECT MIN(retry_at) AS due FROM conversation_messages WHERE delivered=0');
  const ack=db.prepare('UPDATE conversation_messages SET delivered=1 WHERE scope=? AND project=? AND seq=? AND id=?');
  let busy=false,closed=false,timer,delay=500,due=Infinity;
  function schedule(ms) {
    if(!replicate||busy||closed||Date.now()+ms>=due)return;
    clearTimeout(timer);due=Date.now()+ms;
    timer=setTimeout(()=>{timer=undefined;due=Infinity;void flush().catch(()=>schedule(30000));},ms);timer.unref();
  }
  async function flush() {
    if(!replicate||closed||busy)return;
    busy=true;let rows=[];
    try {
      const now=Date.now();rows=pending.all(now,now);
      if(!rows.length)return;
      await replicate(rows);
      if(closed)return;
      for(const row of rows)ack.run(row.scope,row.project,row.seq,row.id);
      delay=500;
    } catch {
      if(!closed) {
        const next=Date.now()+delay+Math.floor(Math.random()*delay/3);
        for(const row of rows)retry.run(next,row.scope,row.project,row.seq);
        delay=Math.min(delay*2,30000);
      }
    } finally {
      busy=false;
      if(!closed) {
        const {due:next}=waiting.get();
        if(next!==null)schedule(Math.max(20,next-Date.now()));
      }
    }
  }
  schedule(1000);
  return {
    record(s,step,text=step.text,at=Date.now()) {
      const seq=(last.get(s.scope,s.id).seq??0)+1;
      append.run(s.scope,s.id,seq,step.id,step.speaker,text,at);
      s.conversationSize=seq;schedule(50);
    },
    read(s,before) {
      const rows=page.all(s.scope,s.id,before??Number.MAX_SAFE_INTEGER);
      const messages=rows.slice(0,8).reverse();
      return {messages,before:rows.length>8?messages[0].seq:null,source:'runtime'};
    },
    flush,close(){closed=true;clearTimeout(timer);},
  };
}

export function localReplica(port,token) {
  return async rows=>{
    const response=await fetch(`http://127.0.0.1:${port}/__hws_conversations`,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(rows),
    });
    if(!response.ok||!(await response.json()).stored)throw Error('Replica unavailable');
  };
}
