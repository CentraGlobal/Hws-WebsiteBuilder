import {AsyncLocalStorage} from 'node:async_hooks';

// Authenticated workspace is process-local scheduling metadata. Never place it
// in a provider request or pass it to untrusted build or browser processes.
export const workspaceContext=new AsyncLocalStorage();

// FIFO within a workspace; rotate workspaces on every released slot. A caller
// waiting for a slot owns no CPU or provider request and can cancel immediately.
export function fairSlots(limit,maxWaiting) {
  const waiting=new Map();
  let active=0,queued=0,last;
  function drain() {
    while(active<limit&&queued) {
      let key=waiting.keys().next().value;
      if(key===last&&waiting.size>1) {
        const batch=waiting.get(key);waiting.delete(key);waiting.set(key,batch);
        key=waiting.keys().next().value;
      }
      const queue=waiting.get(key);
      const ticket=queue.shift();waiting.delete(key);
      if(queue.length)waiting.set(key,queue);
      last=key;queued--;active++;
      ticket.signal.removeEventListener('abort',ticket.cancel);
      ticket.resolve();
    }
  }
  return async function schedule(signal,work) {
    signal.throwIfAborted();
    if(queued>=maxWaiting)throw Object.assign(Error('File de travail pleine.'),{status:429});
    const key=workspaceContext.getStore()??'local';
    await new Promise((resolve,reject)=>{
      const queue=waiting.get(key)??[];
      const ticket={signal,resolve,cancel:()=>{
        const index=queue.indexOf(ticket);
        if(index<0)return;
        queue.splice(index,1);queued--;
        if(!queue.length)waiting.delete(key);
        reject(signal.reason);
      }};
      signal.addEventListener('abort',ticket.cancel,{once:true});
      queue.push(ticket);waiting.set(key,queue);queued++;drain();
    });
    try {signal.throwIfAborted();return await work();}
    finally {active--;drain();}
  };
}
