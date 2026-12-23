import {z} from 'zod';
import {visualMessage,type Capture} from '../visual-context.ts';
import type {Model} from './catalog.ts';

export type Step={model:string;messages:unknown[];tools:unknown[];stream:boolean;captures?:Capture[];requireTool?:true};
const name=z.string().min(1).max(80);
const id=z.string().min(1).max(160);
const tool=z.object({type:z.literal('function'),function:z.object({name,description:z.string(),parameters:z.record(z.string(),z.unknown())})});
const call=z.object({id,type:z.literal('function'),function:z.object({name,arguments:z.string()})});
const history=z.array(z.discriminatedUnion('role',[
  z.object({role:z.literal('system'),content:z.string()}),z.object({role:z.literal('user'),content:z.string()}),
  z.object({role:z.literal('assistant'),content:z.string().nullish(),tool_calls:z.array(call).nullish()}),
  z.object({role:z.literal('tool'),tool_call_id:id,content:z.string()}),
]));

// Keep tool IDs round-trip safe. Only HWS functions are offered, never hosted tools.
export function gatewayInput(model:Model,input:Step):Record<string,unknown>{
  const visual=input.captures?.length?visualMessage(input.captures):undefined;
  if(model.transport==='chat'||model.transport==='byok'){
    const cap=model.provider==='openai'?'max_completion_tokens':'max_tokens';
    return {messages:visual?[...input.messages,visual]:input.messages,tools:input.tools,stream:input.stream,[cap]:model.outputTokens,
      ...(input.requireTool?{tool_choice:'required',parallel_tool_calls:false}:{})};
  }
  const tools=input.tools.map(t=>tool.parse(t).function);
  const messages=history.parse(input.messages);
  const system=messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
  if(model.transport==='responses'){
    const items:unknown[]=[];
    for(const m of messages){
      if(m.role==='system')continue;
      if(m.role==='tool')items.push({type:'function_call_output',call_id:m.tool_call_id,output:m.content});
      else {
        if(m.content)items.push({role:m.role,content:m.content});
        if(m.role==='assistant')for(const c of m.tool_calls??[])items.push({type:'function_call',call_id:c.id,...c.function});
      }
    }
    if(visual)items.push({role:'user',content:visual.content.map(p=>p.type==='text'?{type:'input_text',text:p.text}:{type:'input_image',image_url:p.image_url.url})});
    return {instructions:system,input:items,tools:tools.map(t=>({type:'function',...t,strict:false})),store:false,stream:false,max_output_tokens:model.outputTokens};
  }
  const turns:{role:'user'|'assistant';content:unknown[]}[]=[];
  function add(role:'user'|'assistant',block:unknown){
    if(turns.at(-1)?.role!==role)turns.push({role,content:[]});
    turns.at(-1)!.content.push(block);
  }
  for(const m of messages){
    if(m.role==='system')continue;
    if(m.role==='tool')add('user',{type:'tool_result',tool_use_id:m.tool_call_id,content:m.content});
    else {
      if(m.content)add(m.role,{type:'text',text:m.content});
      if(m.role==='assistant')for(const c of m.tool_calls??[])add('assistant',{type:'tool_use',id:c.id,name:c.function.name,input:JSON.parse(c.function.arguments)});
    }
  }
  for(const p of visual?.content??[])add('user',p.type==='text'?p:{type:'image',source:{type:'base64',media_type:'image/jpeg',data:p.image_url.url.split(',')[1]}});
  return {system,messages:turns,tools:tools.map(({name,description,parameters})=>({name,description,input_schema:parameters})),stream:false,max_tokens:model.outputTokens};
}

const block=z.discriminatedUnion('type',[
  z.object({type:z.literal('text'),text:z.string()}),
  z.object({type:z.literal('tool_use'),id,name,input:z.record(z.string(),z.unknown())}),
  z.object({type:z.enum(['thinking','redacted_thinking'])}),
]);
const output=z.discriminatedUnion('type',[
  z.object({type:z.literal('message'),role:z.literal('assistant'),status:z.literal('completed').optional(),content:z.array(z.object({type:z.literal('output_text'),text:z.string()}))}),
  z.object({type:z.literal('function_call'),status:z.literal('completed').optional(),call_id:id,name,arguments:z.string()}),
  z.object({type:z.literal('reasoning')}),
]);

// Non-chat protocols are consumed as bounded, complete JSON. Reject partial actions before
// handing anything to the shared Chat Completions validator and tool loop.
export async function gatewayOutput(model:Model,response:Response){
  if(!response.ok||model.transport==='chat'||model.transport==='byok')return response;
  const reader=response.body?.getReader();
  if(!reader)throw Error('Missing completion');
  const decoder=new TextDecoder('utf8',{fatal:true});
  let bytes=0,body='';
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      if((bytes+=value.byteLength)>500000)throw Error('Oversized response');
      body+=decoder.decode(value,{stream:true});
    }
  }finally{await reader.cancel().catch(()=>{});}
  const raw=JSON.parse(body+decoder.decode());
  const texts:string[]=[],calls:z.infer<typeof call>[]=[];
  if(model.transport==='messages'){
    const message=z.object({role:z.literal('assistant'),stop_reason:z.enum(['end_turn','stop_sequence','tool_use']),content:z.array(block)}).parse(raw);
    for(const part of message.content){
      if(part.type==='text')texts.push(part.text);
      if(part.type==='tool_use')calls.push({type:'function',id:part.id,function:{name:part.name,arguments:JSON.stringify(part.input)}});
    }
    if((message.stop_reason==='tool_use')!==!!calls.length)throw Error('Incomplete tool use');
  }else{
    const result=z.object({status:z.literal('completed'),error:z.null().optional(),output:z.array(output)}).parse(raw);
    for(const part of result.output){
      if(part.type==='message')texts.push(...part.content.map(c=>c.text));
      if(part.type==='function_call')calls.push({type:'function',id:part.call_id,function:{name:part.name,arguments:part.arguments}});
    }
  }
  if(new Set(calls.map(c=>c.id)).size!==calls.length)throw Error('Duplicate tool call');
  for(const c of calls)JSON.parse(c.function.arguments);
  const message={content:texts.join('\n')||null,...(calls.length?{tool_calls:calls}:{})};
  return Response.json({choices:[{message,finish_reason:calls.length?'tool_calls':'stop'}]});
}
