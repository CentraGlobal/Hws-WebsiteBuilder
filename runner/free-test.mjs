// Optional single-user trial only. No HTTP port, account, or remote fallback.
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {request} from 'node:http';
import {Readable} from 'node:stream';
import {setTimeout as wait} from 'node:timers/promises';
import {receiveCompletion} from './chat-transport.ts';

export const freeModel={id:'local/qwen3-4b',label:'Gratuit · Qwen3 4B',provider:'Local',vision:false,localTest:true,contextTokens:65536};

export async function startFreeTest() {
  const root='.wrangler/free-test';
  const dir=await mkdtemp(`${root}/run-`),socketPath=`${dir}/model.sock`;
  const server=spawn(`${root}/llama-server`,[
    '--host',socketPath,'--model',`${root}/qwen.gguf`,'--alias',freeModel.id,
    '--ctx-size',String(freeModel.contextTokens),'--parallel','1','--jinja','--no-ui','--no-slots',
    '--no-mmproj','--cache-ram','0','--sleep-idle-seconds','300','--log-disable',
  ],{env:{PATH:'/usr/bin:/bin'},stdio:'ignore'});
  let stopped=false;
  const closed=new Promise(resolve=>server.once('close',()=>{stopped=true;resolve();}));
  server.once('error',()=>{stopped=true;});
  const terminate=()=>{if(!stopped)server.kill();};
  process.once('exit',terminate);
  async function close() {
    terminate();await closed;process.off('exit',terminate);
    await rm(dir,{recursive:true,force:true});
  }
  function call(path,signal,body) {
    return new Promise((resolve,reject)=>{
      const req=request({socketPath,path,method:body?'POST':'GET',signal,agent:false,
        headers:{'content-type':'application/json'}},res=>{
        resolve(new Response(Readable.toWeb(res),{status:res.statusCode,headers:{'content-type':res.headers['content-type']??''}}));
      });
      req.on('error',reject);req.end(body);
    });
  }
  for(let n=0;n<240&&!stopped;n++) {
    const health=await call('/health',AbortSignal.timeout(1000)).catch(()=>null);
    await health?.body?.cancel();
    if(health?.ok)return {
      close,available:()=>!stopped,
      async generate({messages,tools,stream},signal,onProgress) {
        const body=JSON.stringify({model:freeModel.id,messages,tools,stream,temperature:0.2});
        const {status,payload}=await receiveCompletion(abort=>call('/v1/chat/completions',abort,body),signal,()=>onProgress?.(true));
        if(status!==200)throw Object.assign(Error('Local inference unavailable'),{status,reason:payload.reason});
        return payload;
      },
    };
    await wait(250);
  }
  await close();throw Error('Modèle local indisponible');
}
