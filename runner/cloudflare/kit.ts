/// <reference types="@cloudflare/workers-types" />
import {DurableObject} from 'cloudflare:workers';
import {readBytes} from '../../src/edge/http';

// Two scheduling slots, never two jobs in one container. The VM, not the UID,
// is the security boundary under Cloudflare's durable_object scheduling policy.
export class BuildContainer extends DurableObject {
  private busy=false;
  async fetch(req:Request):Promise<Response>{
    const vm=this.ctx.container;
    if(!vm||!vm.images.kit||req.method!=='POST'||!req.body)return new Response(null,{status:503});
    if(this.busy||vm.running)return new Response(null,{status:429});
    this.busy=true;
    try{return await runContainer(vm,req.body);}
    finally{this.busy=false;}
  }
}

export async function runContainer(vm:NonNullable<DurableObjectState['container']>,stdin:ReadableStream<Uint8Array>){
  const deadline=AbortSignal.timeout(150000);
  let stopping:Promise<void>|undefined;
  const stop=()=>{if(vm.running)stopping??=vm.destroy();return stopping;};
  const abort=()=>{void stop()?.catch(()=>{});};
  deadline.addEventListener('abort',abort,{once:true});
  try {
    vm.start({image:vm.images.kit,instance:'standard-1',enableInternet:false,entrypoint:['/bin/sleep','180']});
    await vm.setInactivityTimeout(160000);
    const job=await vm.exec(['/usr/local/bin/node','/kit/job.mjs'],{cwd:'/job',user:'1000:1000',signal:deadline,
      env:{HOME:'/tmp',NODE_ENV:'production',NEXT_TELEMETRY_DISABLED:'1'},stdin,stdout:'pipe',stderr:'ignore'});
    if(!job.stdout)throw Error();
    const [output,code]=await Promise.all([readBytes(new Response(job.stdout),17000000),job.exitCode]);
    if(code!==0||deadline.aborted)throw Error();
    return new Response(output,{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  }catch{return new Response(null,{status:502});}
  finally{deadline.removeEventListener('abort',abort);await stop();}
}

export async function isolatedTask(namespace:DurableObjectNamespace,input:object,signalFromCaller?:AbortSignal){
  const body=JSON.stringify(input),signal=AbortSignal.timeout(160000);
  const deadline=signalFromCaller?AbortSignal.any([signalFromCaller,signal]):signal;
  for(const wait of signalFromCaller?[0,1500,4000,8000]:[0]){
    if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
    for(const slot of ['kit-0','kit-1']){
      deadline.throwIfAborted();
      const result=await namespace.getByName(slot).fetch('https://job.internal/',{method:'POST',body,signal:deadline});
      // Both busy: wait without repeating inference. A lost response is never retried.
      if(result.status===429){await result.body?.cancel();continue;}
      if(!result.ok)throw Error('Isolated task failed');
      return result.json();
    }
  }
  throw Object.assign(Error('Build capacity reached'),{reason:'capacity'});
}
