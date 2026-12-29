import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {scheduler,leaseMs} from './scheduler.mjs';

function database(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  return {sql:{exec(query,...args){
    if(query.startsWith('CREATE'))return db.exec(query);
    const rows=db.prepare(query).all(...args);
    return {toArray:()=>rows};
  }},transactionSync(fn){
    db.exec('BEGIN');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }};
}
const item=n=>({scope:n.toString(16).padStart(64,'0'),project:randomUUID(),run:randomUUID(),step:randomUUID()});
function acquire(queue,request,now=1){
  const result=queue.claim(request,now);
  assert.equal(result.status,'granted');
  return {...request,token:result.token};
}

test('File SQLite : rotation par espace et FIFO par projet malgré des sondages inversés',t=>{
  const storage=database(t),q=scheduler(storage);
  const pinned=acquire(q,item(0)),active=acquire(q,item(1));
  const first=item(1),second=item(1),other=item(2),last=item(3);
  for(const ticket of [first,second,other,last])assert.equal(q.claim(ticket,2).status,'wait');
  assert.equal(q.release(active),true);
  const after=scheduler(storage);
  for(const ticket of [last,second,first])assert.equal(after.claim(ticket,3).status,'wait');
  assert.ok(after.release(acquire(after,other,4)));
  assert.equal(after.claim(first,5).status,'wait');
  assert.ok(after.release(acquire(after,last,6)));
  assert.equal(after.claim(second,7).status,'wait');
  assert.ok(after.release(acquire(after,first,8)));
  assert.ok(after.release(acquire(after,second,9)));assert.ok(after.release(pinned));
  assert.equal(after.sweep(10),null);
});

test('File SQLite : perte d’accusé, expiration et refus de libération par un ancien titulaire',t=>{
  const q=scheduler(database(t)),a=item(1),old=acquire(q,a);
  assert.deepEqual(q.claim(a,2),{status:'wait'});
  assert.equal(q.cancel(a),false);
  for(const replacement of [{scope:item(2).scope},{run:randomUUID()},{project:randomUUID()},{step:randomUUID()},{token:randomUUID()}]){
    assert.equal(q.release({...old,...replacement}),false);
  }
  assert.equal(q.sweep(leaseMs),leaseMs+1);
  const fresh=acquire(q,a,leaseMs+1);
  assert.notEqual(fresh.token,old.token);assert.equal(q.release(old),false);
  assert.equal(q.claim(item(1),leaseMs+2).status,'wait');
  assert.equal(q.release(fresh),true);assert.equal(q.release(fresh),false);
  assert.equal(q.sweep(2*leaseMs),null);
});

test('File SQLite : validation stricte, annulation ciblée et récupération des attentes abandonnées',t=>{
  const q=scheduler(database(t)),a=item(1),b=item(2),c=item(3);
  for(const extra of [{scope:'x'},{step:'invalid'},{priority:1},{prompt:'privé'},{expires:999}])assert.throws(()=>q.claim({...a,...extra},1));
  assert.equal(q.sweep(1),null);
  const active=acquire(q,a);acquire(q,b);
  assert.equal(q.claim(c,2).status,'wait');assert.equal(q.cancel({...c,run:randomUUID()}),false);
  assert.equal(q.cancel(c),true);assert.equal(q.cancel(c),false);
  assert.equal(q.claim(c,3).status,'wait');
  q.release(active);
  const d=item(4);assert.equal(q.claim(d,50000).status,'wait');
  acquire(q,d,60004);
});

test('File SQLite : 128 places, huit par espace, aucune famine sous pression continue',t=>{
  const q=scheduler(database(t));
  const requests=Array.from({length:16},(_,n)=>Array.from({length:8},()=>item(n)));
  const active=[];
  for(const [n,items] of requests.entries()){
    for(const request of items){
      const result=q.claim(request,1);
      if(result.token)active.push({...request,token:result.token});
      else assert.equal(result.status,'wait');
    }
    assert.equal(q.claim(item(n),1).status,'full');
  }
  assert.equal(active.length,2);assert.equal(q.claim(item(42),1).status,'full');
  const served=Array(16).fill(0);
  for(let round=0;round<64;round++){
    assert.equal(active.length,2);assert.notEqual(active[0].scope,active[1].scope);
    for(const lease of active.splice(0)){
      const i=parseInt(lease.scope,16);assert.equal(lease.step,requests[i][served[i]++].step);
      assert.ok(q.release(lease));
    }
    assert.ok(Math.max(...served)-Math.min(...served)<=1);
    for(let i=15;i>=0;i--){
      const request=requests[i][served[i]];if(!request)continue;
      const result=q.claim(request,round+2);
      if(result.token)active.push({...request,token:result.token});
    }
  }
  assert.equal(q.sweep(70),null);
});
