// Local-only entrypoint. Never imported by an application Worker.
import render,{CloudProject,StudioAgent} from './agent.mjs';
import {BuildContainer,isolatedTask} from './kit.ts';
import {storeMessages} from '../../src/edge/conversations.ts';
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
  async catalog(){return {models:[{id:model,vision:false}],agents:['plan','build']};}
  async allowed(s){return s.scope!=='c'.repeat(64)&&!(s.scope==='d'.repeat(64)&&s.state==='running');}
  async infer({messages,tools},signal){
    if(messages.at(-1).role==='tool')return {content:'Opérations terminées.'};
    if(messages.at(-1).content==='arrêt'){
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return {tool_calls:[write('forbidden.txt','test')]};
    }
    if(messages.at(-1).content==='navigation'&&tools.some(t=>t.function.name==='browser_session'))return {tool_calls:[
      call('browser_session',{width:390,route:'/',actions:[{action:'visible',selector:'h1',value:''}]})]};
    if(messages.at(-1).content==='quota')throw Object.assign(Error(),{status:402});
    if(messages.at(-1).content==='plan')return {tool_calls:[write('forbidden.txt','test')]};
    return {tool_calls:[write('package.json',JSON.stringify({private:true,scripts:{build:'vite build'},dependencies:{vite:this.env.TEST_VITE}})),
      write('index.html','<!doctype html><html lang="fr"><title>Test</title><h1>Initial</h1></html>'),call('build_project',{directory:'dist'})]};
  }
  task(input){return isolatedTask(testNamespace(this.env),input);}
  async alarm(){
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
