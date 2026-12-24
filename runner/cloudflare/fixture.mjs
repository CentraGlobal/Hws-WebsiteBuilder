// Local-only entrypoint. Never imported by an application Worker.
import render,{CloudProject,StudioAgent} from './agent.mjs';
import {BuildContainer,isolatedTask} from './kit.ts';
import {storeMessages} from '../../src/edge/conversations.ts';
import {Buffer} from 'node:buffer';
import {resourceReader} from './reference.mjs';
import {samplePage} from './consent-fixture.mjs';
const reference='https://hotel.example.org/';
const model='fixture/cloudflare';
const call=(name,args)=>({type:'function',id:crypto.randomUUID(),function:{name,arguments:JSON.stringify(args)}});
const write=(path,content)=>call('write_file',{path,content:path==='index.html'?samplePage(content):content});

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
      if([reference,'https://riad.example.net/fr/','https://villa.example.com/'].includes(url))return new Response('<html><head><title>Rivage</title></head><body>Jardin fictif<script>secretNonVisible()</script></body></html>',{headers:{'content-type':'text/html'}});
      if(url===reference+'jardin.png')return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),{headers:{'content-type':'image/png'}});
      if(url===reference+'paysage.svg')return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#003088"/></svg>',{headers:{'content-type':'image/svg+xml'}});
      throw Error('Unexpected reference');
    }});
  }
  async renderPage(_read,_main,args,signal){
    if(args.url==='https://villa.example.com/')throw Error('Rendering unavailable');
    // The external browser runs in the local test harness, never in a remote binding.
    const response=await fetch(this.env.TEST_KIT,{method:'POST',headers:{authorization:`Bearer ${this.env.TEST_KEY}`},body:JSON.stringify({task:'reference',args}),signal});
    return response.json();
  }
  async catalog(){return {models:[{id:model,vision:false},{id:'fixture/routing',provider:'openai',transport:'chat',vision:true}],agents:['plan','build']};}
  async search(){return [{src:reference+'paysage.svg',license:'cc0',author:'Fixture',source:reference+'source'}];}
  async allowed(s){return s.scope!=='c'.repeat(64)&&!(s.scope==='d'.repeat(64)&&s.state==='running');}
  async infer({model:selected,messages,tools,captures},signal){
    const currentPrompt=messages.findLast(m=>m.role==='user')?.content;
    if(currentPrompt==='Site bilingue avec menu'){
      const requirements=['Menu','Langues'];
      if(tools[0]?.function.name==='prepare_work')return {tool_calls:[call('prepare_work',{intent:'change',requirements,routes:['/','/en/'],languages:['fr','en'],compareReference:false})]};
      const results=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
      const menu=`<style>a{display:inline-flex;align-items:center;padding:0 12px;min-height:48px}</style><button style="height:48px" id="open" onclick="document.querySelector('nav').hidden=false">Menu</button>`;
      if(!results.length)return {tool_calls:[
        write('package.json',JSON.stringify({private:true,scripts:{build:'vite build'},dependencies:{vite:this.env.TEST_VITE}})),
        write('index.html',`<html lang="fr"><title>Maison</title><h1>Maison</h1>${menu}<nav hidden>Visiter</nav><a href="/en/">English</a></html>`),
        write('public/en/index.html',samplePage(`<html lang="en"><title>House</title><h1>House</h1>${menu}<nav hidden>Visit</nav><a href="/">Français</a></html>`,true)),
        call('build_project',{directory:'dist'})]};
      const review=()=>call('review_project',{revision:3,checks:requirements.map(requirement=>({requirement,status:'verified',evidence:'Menu disponible dans les deux langues'}))});
      if(results.length===4)return {tool_calls:[review()]};
      if(results.length===5){
        if(!results[4].error?.includes('browser_session'))throw Error('Missing interaction gate');
        return {tool_calls:['/','/en/'].flatMap(route=>[390,1440].map(width=>call('browser_session',{route,width,actions:[
          {action:'click',selector:'#open',value:''},{action:'text',selector:'nav',value:route==='/'?'Visiter':'Visit'}]})))};
      }
      if(results.length===9)return {tool_calls:[review()]};
      if(results.at(-1).decision!=='verified')throw Error('Missing successful review');
      return {content:'Menu testé en français et en anglais.'};
    }
    if(currentPrompt==='Attente temporaire'&&messages.at(-1).role==='tool'){
      if(!this.store.get('job').rateRetries)throw Object.assign(Error(),{status:429,reason:'throttle',retryAfter:1});
      if(messages.filter(m=>m.role==='tool').length!==1)throw Error('Unexpected tool replay');
      return {content:'Analyse reprise.'};
    }
    if(currentPrompt==='Attente temporaire')return {tool_calls:[call('list_files',{})]};
    if(currentPrompt==='Interruption du flux')throw Object.assign(Error(),{status:502,reason:'stream_interrupted'});
    if(tools.length===1&&tools[0].function.name==='prepare_work'){
      const label=currentPrompt.startsWith('Référence fictive')?'Titre de la page':currentPrompt.startsWith('Remplacement fictif')?'Photo':
        currentPrompt==='Correction avec oubli'?'Adresse du jardin':currentPrompt==='Coordonnées manquantes'?'Téléphone':'Titre';
      return {tool_calls:[call('prepare_work',{intent:currentPrompt==='navigation'?'audit':'change',requirements:[label],routes:['/'],languages:['fr'],compareReference:false})]};
    }
    if(currentPrompt==='Travail sans preuve')return {content:'Tout est terminé.'};
    if(currentPrompt==='Modification sans revue'){
      if(messages.at(-1).role==='user')return {tool_calls:[call('search_code',{query:'Initial',offset:0})]};
      const last=JSON.parse(messages.at(-1).content);
      if(last.matches?.[0]?.path==='index.html')return {tool_calls:[call('apply_changes',{revision:2,changes:[{op:'edit',path:'index.html',find:'Initial',replace:'Candidat'}]}),call('build_project',{directory:'dist'})]};
      if(!last.rid)throw Error('Expected a candidate release');
      return {content:'Tout est prêt.'};
    }
    if(currentPrompt==='Coordonnées manquantes'){
      if(messages.at(-1).role==='user')return {tool_calls:[call('review_project',{revision:0,checks:[{requirement:'Téléphone',status:'missing_input',evidence:'Numéro absent du brief'}]})]};
      return {content:'Quel est votre numéro de téléphone ?'};
    }
    if(currentPrompt==='Correction avec oubli'){
      const prior=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
      const title={requirement:'Titre visible',status:'verified',evidence:'Titre Test'};
      const correction={requirement:'Adresse du jardin',status:'fix',evidence:'Adresse absente'};
      if(!prior.length)return {tool_calls:[call('review_project',{revision:2,checks:[correction]})]};
      if(prior.length===1&&!messages[0].content.includes('Continue the current task'))return {content:'Tout est terminé.'};
      if(prior.length===1)return {tool_calls:[write('index.html','<html lang="fr"><title>Test</title><h1>Jardin</h1><p>Place des Lys</p></html>'),call('build_project',{directory:'dist'})]};
      if(prior.length===3)return {tool_calls:[call('review_project',{revision:3,checks:[title]})]};
      if(prior.length===4){
        if(!prior[3].error?.includes('prior requirement')||!messages[0].content.includes('Adresse du jardin'))throw Error('Forgot the outstanding check');
        return {tool_calls:[call('review_project',{revision:3,checks:[title,{...correction,status:'verified',evidence:'Place des Lys'}]})]};
      }
      return {content:'Adresse vérifiée.'};
    }
    if(messages.findLast(m=>m.role==='user')?.content.startsWith('Remplacement fictif')){
      const prior=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
      if(prior.length===1)return {tool_calls:[call('build_project',{directory:'dist'})]};
      if(prior.length===2&&prior[1].error?.includes('No substantial'))return {tool_calls:[call('search_images',{subject:'garden'})]};
      if(prior.length===3)return {tool_calls:[call('import_image',{url:prior[2].results[0].src,path:'public/paysage.webp'}),
        write('index.html','<html lang="fr"><title>Hôtel</title><h1>Jardin</h1><div style="height:250px;background:url(/paysage.webp)"></div></html>'),call('build_project',{directory:'dist'})]};
      if(prior.at(-1).decision!=='verified'){
        const built=prior.at(-1);
        if(!built.reports?.every(r=>r.images.backgrounds===1))throw Error('No visible background');
        return {tool_calls:[call('review_project',{revision:built.revision,checks:[{requirement:'Photo',status:'verified',evidence:'Fond visible aux deux largeurs'}]})]};
      }
      return {content:'Photo de remplacement.'};
    }
    if(selected==='fixture/routing'){
      const prompt=messages.findLast(m=>m.role==='user').content;
      if(prompt==='Revois la référence sur mobile'&&messages.at(-1).role==='user'){
        const url='https://riad.example.net/fr/';
        if(!messages[0].content.includes(url))throw Error('Missing project URL');
        return {tool_calls:[call('capture_reference',{url,width:390})]};
      }
      if(prompt.startsWith('Link only')&&messages.at(-1).role==='user')return {content:'Lien uniquement.'};
      if(prompt.includes('villa.example.com')&&!captures&&JSON.parse(messages.at(-1).content).staticHTML)return {content:'HTML uniquement.'};
      if(!captures?.[0]?.jpeg||messages.at(-1).role!=='tool'||JSON.parse(messages.at(-1).content).title!=='Rivage')throw Error('Missing live evidence');
      return {content:'Référence consultée.'};
    }
    if(messages.findLast(m=>m.role==='user')?.content.startsWith('Référence fictive')){
      const names=tools.map(t=>t.function.name);
      const [initial,...prior]=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
      if(!initial?.images.some(img=>img.src===reference+'jardin.png'))throw Error('No automatic visit');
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
    if(messages.findLast(m=>m.role==='user')?.content==='Recette'&&messages[0].content.includes('Continue the current task')){
      return {tool_calls:[call('review_project',{revision:2,checks:[{requirement:'Titre',status:'verified',evidence:'Test sur les deux largeurs'}]})]};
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
      if(!names.includes('browse_web')||!names.includes('compare_render')||['review_project','import_image','import_media','write_file','build_project'].some(n=>names.includes(n)))throw Error('Invalid Plan permissions');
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
