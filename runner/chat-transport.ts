import {parseCompletion,providerLimit} from './provider-limit.ts';

// Private Worker → runner protocol. While a request is live only progress flags
// leave the Worker. An incomplete stream must never become executable tools.
export const stepType='application/x-hws-step+json';
type Result={status:number;payload:unknown};
type Send=(signal:AbortSignal)=>Promise<Response>;
const failure=(reason:string,status=502):Result=>({status,payload:{reason}});
const invalid=()=>failure('invalid_response');

function complete(payload:unknown):Result {
  const parsed=parseCompletion(payload);
  if(!parsed.message)return failure(parsed.reason);
  const usage=(payload as {usage?:Record<string,unknown>})?.usage;
  const input=usage?.input_tokens??usage?.prompt_tokens,output=usage?.output_tokens??usage?.completion_tokens;
  return {status:200,payload:Number.isSafeInteger(input)&&Number.isSafeInteger(output)?{...parsed.message,usage:{input,output}}:parsed.message};
}

function assembler() {
  type Call={id:string;type:'function';function:{name:string;arguments:string}};
  const calls=new Map<number,Call>();
  let content='';
  return (data:string,progress:()=>void):Result|undefined=>{
    if(data==='[DONE]')return failure('stream_interrupted'); // no finish_reason
    let chunk;
    try {chunk=JSON.parse(data);}catch{return invalid();}
    if(chunk?.error||chunk?.errors)return {status:502,payload:{reason:'gateway_unavailable',...providerLimit(502,chunk,null)}};
    if(!Array.isArray(chunk?.choices))return invalid();
    const choice=chunk.choices.find((item:{index?:number})=>item?.index===0||item?.index===undefined);
    if(!choice)return; // usage only
    const delta=choice.delta??{};
    if(choice.finish_reason==='length'||choice.finish_reason==='max_tokens')return failure('output_limit');
    if(choice.finish_reason==='content_filter')return failure('filtered');
    if(delta.content!=null&&typeof delta.content!=='string')return invalid();
    if(delta.content){content+=delta.content;progress();}
    if(content.length>500000)return failure('response_too_large');
    // Reasoning tokens indicate activity, but are never copied into the result.
    if(delta.reasoning_content||delta.reasoning)progress();
    if(delta.tool_calls!=null&&!Array.isArray(delta.tool_calls))return invalid();
    for(const part of delta.tool_calls??[]) {
      const index=part?.index;
      if(!Number.isInteger(index)||index<0||index>=20||part.type&&part.type!=='function')return invalid();
      const call=calls.get(index)??{id:'',type:'function',function:{name:'',arguments:''}};
      if(part.id!=null) {
        if(typeof part.id!=='string'||(call.id&&part.id!==call.id))return invalid();
        call.id=part.id;
      }
      const {name,arguments:args}=part.function??{};
      if(name!=null&&typeof name!=='string'||args!=null&&typeof args!=='string')return invalid();
      if(name)call.function.name+=name;
      if(args)call.function.arguments+=args;
      if(call.function.arguments.length>120000)return failure('response_too_large');
      if(name||args||part.id)progress();
      calls.set(index,call);
    }
    const finish=choice.finish_reason;
    if(!finish)return;
    if(!['stop','tool_calls'].includes(finish)||finish==='tool_calls'&&!calls.size)return invalid();
    const ordered=[...calls.entries()].sort(([a],[b])=>a-b);
    if(ordered.some(([index,c],i)=>index!==i||!c.function.name||!c.id)||new Set(ordered.map(([,c])=>c.id)).size!==calls.size)return invalid();
    const message={content:content||null,...(calls.size?{tool_calls:ordered.map(([,call])=>call)}:{})};
    return complete({choices:[{finish_reason:finish,message}]});
  };
}

export async function receiveCompletion(send:Send,signal:AbortSignal,onProgress:()=>void,
  timing={firstMs:180_000,idleMs:120_000}):Promise<Result> {
  const controller=new AbortController();
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  const cancel=()=>{controller.abort();void reader?.cancel().catch(()=>{});};
  let timer:ReturnType<typeof setTimeout>|undefined;
  let started=false,streaming=false,timedOut=false;
  function arm(ms:number) {
    clearTimeout(timer);
    timer=setTimeout(()=>{timedOut=true;cancel();},ms);
  }
  const progress=()=>{started=true;arm(timing.idleMs);onProgress();};
  signal.throwIfAborted();
  signal.addEventListener('abort',cancel,{once:true});
  arm(timing.firstMs);
  try {
    const response=await send(controller.signal);
    controller.signal.throwIfAborted();
    const status=response.status;
    if(status===504||status===408||status===524){void response.body?.cancel().catch(()=>{});return failure('upstream_timeout',status);}
    streaming=response.ok&&response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='text/event-stream';
    if(!response.body)return response.ok?invalid():{status,payload:providerLimit(status,null,response.headers.get('retry-after'))};
    reader=response.body.getReader();
    const decode=new TextDecoder('utf-8',{fatal:true});
    const consume=assembler();
    let bytes=0,buffer='',record:string[]=[];
    const max=response.ok?(streaming?8_000_000:500_000):32_000;
    while(true) {
      const {done,value}=await reader.read();
      controller.signal.throwIfAborted();
      if(done)break;
      bytes+=value.length;
      if(bytes>max) {
        if(!response.ok)break;
        return failure('response_too_large');
      }
      buffer+=decode.decode(value,{stream:true});
      if(!streaming){if(response.ok&&value.length)progress();continue;}
      let end;
      while((end=buffer.indexOf('\n'))!==-1) {
        const line=buffer.slice(0,end).replace(/\r$/,'');buffer=buffer.slice(end+1);
        if(line.startsWith('data:'))record.push(line.slice(5).trimStart());
        else if(!line&&record.length) {
          const result=consume(record.join('\n'),progress);record=[];
          if(result)return result;
        }
      }
    }
    if(streaming)return failure('stream_interrupted');
    // Some Chat Completions providers return ordinary JSON even for stream:true.
    let payload;
    try {payload=JSON.parse(buffer+decode.decode());}catch{if(response.ok)return invalid();}
    if(!response.ok)return {status,payload:providerLimit(status,payload,response.headers.get('retry-after'))};
    if((payload?.error||payload?.errors)&&!payload.choices)return {status:502,payload:providerLimit(502,payload,null)};
    return complete(payload);
  } catch {
    if(signal.aborted)throw signal.reason;
    if(timedOut)return failure(started?'stream_idle':'first_response_timeout',504);
    return failure(streaming?'stream_interrupted':'transport');
  } finally {
    clearTimeout(timer);signal.removeEventListener('abort',cancel);
    cancel();
  }
}

// Keep the private HTTP hop alive independently from the upstream idle timer.
// Whitespace is valid JSON padding. No partial content or provider body is relayed.
export function stepResponse(send:Send,signal:AbortSignal):Response {
  const lifetime=new AbortController();
  let timer:ReturnType<typeof setInterval>;
  const stop=()=>{clearInterval(timer);signal.removeEventListener('abort',stop);lifetime.abort();};
  const stream=new ReadableStream<Uint8Array>({
    start(out) {
      if(signal.aborted){out.close();return;}
      signal.addEventListener('abort',stop,{once:true});
      const encoder=new TextEncoder();
      let active=false;
      const beat=()=>out.enqueue(encoder.encode(active?'\n':' '));
      beat();timer=setInterval(beat,15000);
      void receiveCompletion(send,lifetime.signal,()=>{active=true;}).then(result=>{
        if(!lifetime.signal.aborted){out.enqueue(encoder.encode(JSON.stringify(result)));out.close();}
      }).catch(()=>{if(!lifetime.signal.aborted)out.error(new Error('Step interrupted'));}).finally(stop);
    },
    cancel:stop,
  });
  return new Response(stream,{headers:{'Content-Type':stepType,'Cache-Control':'no-store, no-transform'}});
}

// Runner side. This watchdog measures silence of the local service only, not
// model latency. Heartbeats must not extend the Worker's provider deadline.
export async function requestStep(send:Send,signal:AbortSignal,onProgress?:(receiving:boolean)=>void,quietMs=90_000) {
  const watchdog=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const reset=()=>{clearTimeout(timer);timer=setTimeout(()=>watchdog.abort(),quietMs);};
  const transport=AbortSignal.any([signal,watchdog.signal]);
  reset();
  try {
    transport.throwIfAborted();
    const response=await send(transport);
    let status=response.status,payload;
    if(response.headers.get('content-type')?.split(';')[0]===stepType&&response.body) {
      const reader=response.body.getReader();
      const decoder=new TextDecoder('utf-8',{fatal:true});
      let text='';
      while(true) {
        const {done,value}=await reader.read();
        if(done)break;
        reset();
        const piece=decoder.decode(value,{stream:true});
        if(!text&&!piece.trim()) {onProgress?.(piece.includes('\n'));continue;}
        text+=piece;
        if(text.length>1_000_000){void reader.cancel().catch(()=>{});throw Error('Invalid step size');}
      }
      const envelope=JSON.parse(text+decoder.decode());
      if(!Number.isInteger(envelope.status)||!envelope.payload)throw Error('Invalid step envelope');
      status=envelope.status;payload=envelope.payload;
    } else {
      if(response.ok)throw Error('Unexpected step protocol');
      payload=await response.json().catch(()=>null);
    }
    transport.throwIfAborted();
    if(status!==200)throw Object.assign(Error('Inference unavailable'),{status,reason:payload?.reason,retryAfter:payload?.retryAfter});
    return payload;
  } catch(error) {
    if(signal.aborted)throw signal.reason;
    if(watchdog.signal.aborted)throw Object.assign(Error('Local step timeout'),{reason:'runner_timeout'});
    if(error instanceof Error&&'status' in error)throw error;
    throw Object.assign(Error('Private transport interrupted'),{reason:'runner_interrupted'});
  } finally {clearTimeout(timer);}
}
