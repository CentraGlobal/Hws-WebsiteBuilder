import {z} from 'zod';

// One private queue per engine. Never accept caller-supplied priorities, times,
// limits, callbacks or payloads. The project remains the durable source of work.
const ticket=z.strictObject({scope:z.string().regex(/^[a-f0-9]{64}$/),project:z.uuid(),run:z.uuid(),step:z.uuid()});
const grant=ticket.extend({token:z.uuid()});
export const leaseMs=12*60000;
const waitingMs=60000;
const slots=2;

export function scheduler(storage){
  const sql=(query,...args)=>storage.sql.exec(query,...args);
  const first=(query,...args)=>sql(query,...args).toArray()[0];
  sql(`CREATE TABLE IF NOT EXISTS lanes (
      turn INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, project TEXT NOT NULL,
      run TEXT NOT NULL, step TEXT NOT NULL UNIQUE, token TEXT, expires INTEGER NOT NULL,
      UNIQUE(scope,project));
    CREATE INDEX IF NOT EXISTS expiry ON tickets(expires);
    CREATE UNIQUE INDEX IF NOT EXISTS active_space ON tickets(scope) WHERE token IS NOT NULL;`);

  function clean(now){
    sql('DELETE FROM tickets WHERE expires<=?',now);
    sql('DELETE FROM lanes WHERE NOT EXISTS (SELECT 1 FROM tickets WHERE tickets.scope=lanes.scope)');
  }
  function claim(input,now){
    const {scope,project,run,step}=ticket.parse(input);
    return storage.transactionSync(()=>{
      clean(now);
      const row=first('SELECT run,step,token FROM tickets WHERE scope=? AND project=?',scope,project);
      if(row){
        // An ambiguous RPC outcome never gives a second consumer the old token.
        if(row.step!==step||row.run!==run||row.token)return {status:'wait'};
        sql('UPDATE tickets SET expires=? WHERE step=?',now+waitingMs,step);
      }else{
        if(first('SELECT count(*) n FROM tickets WHERE scope=?',scope).n>=8||
          first('SELECT count(*) n FROM tickets').n>=128)return {status:'full'};
        sql('INSERT OR IGNORE INTO lanes(scope) VALUES(?)',scope);
        sql('INSERT INTO tickets(scope,project,run,step,expires) VALUES(?,?,?,?,?)',scope,project,run,step,now+waitingMs);
      }
      const free=slots-first('SELECT count(*) n FROM tickets WHERE token IS NOT NULL').n;
      if(free<=0)return {status:'wait'};
      // Reserve free positions for the oldest eligible lanes even when another
      // tenant polls first. Only the FIFO head of each lane can take its turn.
      const heads=sql(`SELECT t.step FROM lanes l JOIN tickets t ON t.scope=l.scope
        WHERE NOT EXISTS (SELECT 1 FROM tickets a WHERE a.scope=l.scope AND a.token IS NOT NULL)
        AND t.seq=(SELECT min(seq) FROM tickets q WHERE q.scope=l.scope)
        ORDER BY l.turn LIMIT ?`,free).toArray();
      if(!heads.some(head=>head.step===step))return {status:'wait'};
      const token=crypto.randomUUID(),expires=now+leaseMs;
      sql('UPDATE tickets SET token=?,expires=? WHERE step=?',token,expires,step);
      return {status:'granted',token,expires};
    });
  }
  function remove(input,running){
    const {scope,project,run,step,token}=(running?grant:ticket).parse(input);
    return storage.transactionSync(()=>{
      const removed=first(`DELETE FROM tickets WHERE scope=? AND project=? AND run=? AND step=? AND token IS ? RETURNING seq`,
        scope,project,run,step,token??null);
      if(removed&&running){
        sql('DELETE FROM lanes WHERE scope=?',scope);
        sql('INSERT INTO lanes(scope) SELECT ? WHERE EXISTS (SELECT 1 FROM tickets WHERE scope=?)',scope,scope);
      }else if(removed)sql('DELETE FROM lanes WHERE scope=? AND NOT EXISTS (SELECT 1 FROM tickets WHERE scope=?)',scope,scope);
      return !!removed;
    });
  }
  return {claim,cancel:input=>remove(input,false),release:input=>remove(input,true),
    sweep(now){return storage.transactionSync(()=>{clean(now);return first('SELECT min(expires) next FROM tickets').next;});}};
}
