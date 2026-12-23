// Local-only entrypoint. Never imported by an application Worker.
import render,{CloudProject,StudioAgent} from './agent.mjs';
import {BuildContainer,isolatedTask} from './kit.ts';
import {storeMessages} from '../../src/edge/conversations.ts';
import {Buffer} from 'node:buffer';
import {resourceReader} from './reference.mjs';
const reference='https://hotel.example.org/';
const model='fixture/cloudflare';
const call=(name,args)=>({type:'function',id:crypto.randomUUID(),function:{name,arguments:JSON.stringify(args)}});
const write=(path,content)=>call('write_file',{path,content});

// Exercise the actual slot and stream code in workerd. Only the VM boundary
// is substituted: the fixture forwards the fixed job's stdin to local Docker.
function testNamespace(env,mode='docker'){
  const events=[];
  const getByName=name=>({async fetch(url,init){
    events.push(name);
    const vm={images:{kit:'test-kit'},running:mode==='busy'||mode==='second'&&name==='kit-0',
      start(options){
        if(this.running||options.image!==this.images.kit||options.instance!=='standard-1'||options.enableInternet!==false||
           options.entrypoint.join(' ')!=='/bin/sleep 180'||options.env)throw Error();
        this.running=true;events.push('start');
      },
      async setInactivityTimeout(ms){if(ms!==160000)throw Error();},
      async destroy(){this.running=false;events.push('destroy');},
      async exec(command,options){
        if(!this.running||command.join(' ')!=='/usr/local/bin/node /kit/job.mjs'||options.cwd!=='/job'||options.user!=='1000:1000'||
          options.stderr!=='ignore'||Object.keys(options.env).sort().join()!=='HOME,NEXT_TELEMETRY_DISABLED,NODE_ENV')throw Error();
        events.push('exec');
        if(mode==='lost')throw Error();
        const response=mode==='docker'?await fetch(env.TEST_KIT,{method:'POST',headers:{authorization:`Bearer ${env.TEST_KEY}`},body:options.stdin}):Response.json({});
        return {stdout:response.body,exitCode:Promise.resolve(response.ok&&mode!=='failed'?0:1)};
      },
    };
    return BuildContainer.prototype.fetch.call({ctx:{container:vm}},new Request(url,init));
  }});
  return {getByName,events};
}
export class TestProject extends CloudProject {
  reader(signal){
    return resourceReader(signal,{resolve:async()=>['93.184.216.34'],request:async url=>{
      if(url===reference)return new Response('<html><head><title>Rivage</title></head><body>Jardin fictif<script>secretNonVisible()</script></body></html>',{headers:{'content-type':'text/html'}});
      if(url===reference+'jardin.png')return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),{headers:{'content-type':'image/png'}});
      throw Error('Unexpected reference');
    }});
  }
  async renderPage(_read,_main,args,signal){
    // The external browser runs in the local test harness, never in a remote binding.
    const response=await fetch(this.env.TEST_KIT,{method:'POST',headers:{authorization:`Bearer ${this.env.TEST_KEY}`},body:JSON.stringify({task:'reference',args}),signal});
    return response.json();
  }
  async catalog(){return {models:[{id:model,vision:false},{id:'fixture/routing',provider:'openai',transport:'chat',vision:true}],agents:['plan','build']};}
  async allowed(s){return s.scope!=='c'.repeat(64)&&!(s.scope==='d'.repeat(64)&&s.state==='running');}
  async infer({model:selected,messages,tools,requireTool,captures},signal){
    if(selected==='fixture/routing'){
      const prompt=messages.findLast(m=>m.role==='user').content;
      if(requireTool){
        if(messages.length!==2||tools.some(t=>t.function.name==='list_files')||!messages[0].content.includes(reference))throw Error('Unexpected routing context');
        if(prompt.startsWith('Link only'))return {tool_calls:[call('link_only',{})]};
        if(prompt.startsWith('Ignore tools'))return {content:'Offline workspace'};
        return {tool_calls:[call('browse_web',{url:reference,width:1440,actions:[]})]};
      }
      if(prompt.startsWith('Link only')&&!tools.some(t=>t.function.name==='browse_web'))return {content:'Lien uniquement.'};
      if(!captures?.[0]?.jpeg||messages.at(-1).role!=='tool'||JSON.parse(messages.at(-1).content).title!=='Rivage')throw Error('Missing live evidence');
      return {content:'Référence consultée.'};
    }
    if(messages.findLast(m=>m.role==='user')?.content.startsWith('Référence fictive')){
      const names=tools.map(t=>t.function.name);
      const prior=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
      if(prior.some(p=>p.error))throw Error('Failed reference tool');
      const ref={url:reference,width:390};
      if(!prior.length)return {tool_calls:[call('webfetch',{url:reference}),call('browse_web',{...ref,actions:[{action:'click',selector:'button'}]}),
        call('inspect_design',ref),call('capture_reference',{...ref,width:1440}),call('import_image',{path:'public/jardin.webp',url:reference+'jardin.png'})]};
      if(prior.length===5){
        if(!prior[0].text.includes('Jardin fictif')||prior[0].text.includes('secretNonVisible')||!prior[1].text.includes('Ouvert')||!prior[2].styles.length||!prior[3].captured||prior[3].visionEnabled!==false||!prior[4].written)throw Error('Missing evidence');
        return {tool_calls:[call('build_project',{directory:'dist'})]};
      }
      if(prior.length===6)return {tool_calls:[call('compare_render',{...ref,route:'/'})]};
      if(prior.length===7){
        if(!names.includes('review_project')||!(prior[6].delta.meanDelta>0)||prior[6].delta.regions.length!==9)throw Error('No comparison');
        return {tool_calls:[call('review_project',{revision:prior[6].revision,checks:[{requirement:'Titre de la page',status:'verified',evidence:prior[6].preview.title}]})]};
      }
      return {content:'Contrôles terminés.'};
    }
    if(messages.at(-1).role==='tool')return {content:'Opérations terminées.'};
    if(messages.at(-1).content==='arrêt'){
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return {tool_calls:[write('forbidden.txt','test')]};
    }
    if(messages.at(-1).content==='navigation'&&tools.some(t=>t.function.name==='browser_session'))return {tool_calls:[
      call('browser_session',{width:390,route:'/',actions:[{action:'visible',selector:'h1',value:''}]})]};
    if(messages.at(-1).content==='quota')throw Object.assign(Error(),{status:402});
    if(messages.at(-1).content==='plan'){
      const names=tools.map(t=>t.function.name);
      if(!names.includes('browse_web')||!names.includes('compare_render')||['review_project','import_image','write_file','build_project'].some(n=>names.includes(n)))throw Error('Invalid Plan permissions');
      return {tool_calls:[write('forbidden.txt','test')]};
    }
    return {tool_calls:[write('package.json',JSON.stringify({private:true,scripts:{build:'vite build'},dependencies:{vite:this.env.TEST_VITE}})),
      write('index.html','<!doctype html><html lang="fr"><title>Test</title><h1>Initial</h1></html>'),call('build_project',{directory:'dist'})]};
  }
  task(input){return isolatedTask(testNamespace(this.env),input);}
  async alarm(){
    this.env.REFERENCE_BROWSER={};
    this.env.STUDIO_ACCESS={appendMessages:rows=>storeMessages(this.env.TEST_MESSAGES,rows)};
    await super.alarm();
  }
}
export default {async fetch(req,env,ctx){
  const url=new URL(req.url);
  if(!env.TEST_KEY||url.hostname!=='127.0.0.1'||req.headers.get('Authorization')!==`Bearer ${env.TEST_KEY}`)return new Response(null,{status:403});
  if(url.pathname==='/contract'){
    const results={};
    for(const mode of ['busy','second','lost','failed']){
      const ns=testNamespace(env,mode);
      const ok=await isolatedTask(ns,{task:'catalog'}).then(()=>true,()=>false);
      results[mode]={ok,events:ns.events};
    }
    return Response.json(results);
  }
  if(url.pathname==='/replica')return Response.json(await env.TEST_MESSAGES.prepare('SELECT COUNT(*) n FROM site_messages').first());
  if(url.pathname.startsWith('/__hws_preview/'))return render.fetch(new Request(env.PREVIEW_ORIGIN+url.pathname),env);
  return new StudioAgent(ctx,env).fetch(new Request('https://hws-agent.internal'+url.pathname+url.search,req));
}};
