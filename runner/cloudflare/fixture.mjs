// Local-only entrypoint. Never imported by an application Worker.
import render,{CloudProject,StudioAgent} from './agent.mjs';
export {GenerationQueue} from './agent.mjs';
import {BuildContainer,isolatedTask} from './kit.ts';
import {storeMessages} from '../../src/edge/conversations.ts';
import {Buffer} from 'node:buffer';
import {resourceReader} from './reference.mjs';
import {samplePage} from './consent-fixture.mjs';
import {BackupWriter} from './vault.mjs';
const reference='https://hotel.example.org/';
const model='fixture/cloudflare';
const localCatalog={runtime:'Local workerd',version:'1',agents:['build','plan'],canCreate:true,canStart:true,generationMode:'provider',tools:[],models:[{id:model,label:'Modèle de test',provider:'Test',vision:false,localTest:true}]};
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
  constructor(ctx,env){
    super(ctx,env);
    if(env.HWS_VAULT_KEY)this.env.BACKUP_WRITER=new BackupWriter(ctx,env);
  }
  async protect(){
    if(this.env.HWS_VAULT_KEY){
      const record=this.store.get('backup');
      if(record?.due)this.store.atomic(()=>this.store.put('backup',{...record,due:Date.now()-1}));
    }
    return super.protect();
  }
  coordinator(){
    const state=this.store.get('state');
    if(state?.messages?.at(-1)?.content==='File indisponible'&&state.turn===1&&state.calls===1)return {
      claim:async()=>{throw Error('Service inaccessible');},cancel:async()=>false,
      release:grant=>super.coordinator().release(grant),
    };
    return super.coordinator();
  }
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
  async catalog(){return this.env.TEST_MVP==='1'?localCatalog:{models:[{id:model,vision:false},{id:'fixture/routing',provider:'openai',transport:'chat',vision:true}],agents:['plan','build']};}
  async search(){return [{src:reference+'paysage.svg',license:'cc0',author:'Fixture',source:reference+'source'}];}
  async allowed(s){
    if(s.messages?.at(-1)?.content==='Droits retirés en cours de lot'&&s.version>0)return false;
    return s.scope!=='c'.repeat(64)&&!(s.scope==='d'.repeat(64)&&s.state==='running');
  }
  async infer({model:selected,messages,tools,captures},signal){
    if(tools[0]?.function.name==='compare_requests'){
      const data=JSON.parse(messages[1].content);
      if(!data.previous||data.revision!==3||!data.files.some(([p,v])=>p==='index.html'&&v.includes('Maison')))throw Error('État incohérent');
      return {tool_calls:[call('compare_requests',{compatible:data.proposed==='File courte',reason:'Le menu demandé précédemment serait supprimé.'})]};
    }
    const currentPrompt=messages.findLast(m=>m.role==='user')?.content;
    if(currentPrompt==='File indisponible'){
      if(messages.at(-1).role==='user')return {tool_calls:[call('list_files',{})]};
      return {content:'Lecture conservée.'};
    }
    if(currentPrompt==='File bloquée'){
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return {content:'Résultat annulé'};
    }
    if(['File courte','Supprime le menu'].includes(currentPrompt)){
      if(tools[0]?.function.name==='prepare_work')return {tool_calls:[call('prepare_work',{intent:'advice',requirements:['Test'],routes:[],languages:[],compareReference:false})]};
      return {content:'Étape unique'};
    }
    if(currentPrompt?.startsWith('Incident : '))return {content:'Analyse terminée.'};
    const repair=this.env.TEST_MVP==='1'&&currentPrompt?.startsWith('Corrige uniquement l’erreur de compilation');
    if(repair||currentPrompt==='Site bilingue avec menu'||this.env.TEST_MVP==='1'&&currentPrompt.includes('Atelier Sillage')){
      const pilot=this.env.TEST_MVP==='1';
      const updated=pilot&&currentPrompt.includes('17 h');
      const requirements=['Menu','Langues'];
      if(tools[0]?.function.name==='prepare_work')return {tool_calls:[call('prepare_work',{intent:'change',requirements,routes:['/','/en/'],languages:['fr','en'],compareReference:false})]};
      const results=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
      if(repair&&!results.length){
        if(!messages[0].content.includes('Manual build failure')||!messages[0].content.includes('index.html'))throw Error('Missing diagnostics');
        return {tool_calls:[call('apply_changes',{revision:5,changes:[{op:'edit',path:'index.html',find:'<script type="module" src="/missing.js"></script>',replace:''}]}),call('build_project',{directory:'dist'})]};
      }
      const menu=`<style>a{display:inline-flex;align-items:center;padding:0 12px;min-height:48px}</style><button style="height:48px" id="open" onclick="document.querySelector('nav').hidden=false">Menu</button>`;
      if(updated&&!results.length)return {tool_calls:[call('apply_changes',{revision:3,changes:[
        {op:'edit',path:'index.html',find:'16 h',replace:'17 h'},
        {op:'edit',path:'public/en/index.html',find:'4 pm',replace:'5 pm'}]}),call('build_project',{directory:'dist'})]};
      if(!results.length)return {tool_calls:[
        write('package.json',JSON.stringify({private:true,scripts:{build:'vite build'},dependencies:{vite:this.env.TEST_VITE}})),
        write('index.html',`<html lang="fr"><title>Maison</title><h1>${pilot?'Atelier Sillage':'Maison'}</h1>${pilot?'<p>Samedi 10 h – 16 h</p>':''}${menu}<nav hidden>Visiter</nav><a href="/en/">English</a></html>`),
        write('public/en/index.html',samplePage(`<html lang="en"><title>House</title><h1>${pilot?'Atelier Sillage':'House'}</h1>${pilot?'<p>Saturday 10 am – 4 pm</p>':''}${menu}<nav hidden>Visit</nav><a href="/">Français</a></html>`,true)),
        call('build_project',{directory:'dist'})]};
      const built=updated||repair?2:4;
      const review=()=>call('review_project',{revision:results[built-1].revision,checks:requirements.map(requirement=>({requirement,status:'verified',evidence:'Menu disponible dans les deux langues'}))});
      if(results.length===built)return {tool_calls:[review()]};
      if(results.length===built+1){
        if(!results[built].error?.includes('browser_session'))throw Error('Missing interaction gate');
        return {tool_calls:['/','/en/'].flatMap(route=>[390,1440].map(width=>call('browser_session',{route,width,actions:[
          {action:'click',selector:'#open',value:''},{action:'text',selector:'nav',value:route==='/'?'Visiter':'Visit'}]})))};
      }
      if(results.length===built+5)return {tool_calls:[review()]};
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
    if(currentPrompt==='navigation'){
      const results=messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
      if(tools.some(t=>['write_file','apply_changes','build_project'].includes(t.function.name)))throw Error('Audit must be read-only');
      if(results.length===2){
        if(![390,1440].every(width=>results.some(r=>r.width===width&&r.views?.length)))throw Error('Missing automatic audit');
        return {tool_calls:[call('browser_session',{width:390,route:'/',actions:[{action:'visible',selector:'h1',value:''}]})]};
      }
      if(results.length===3)return {tool_calls:[call('review_project',{revision:4,checks:[{requirement:'Titre',status:'verified',evidence:'Titre Initial vérifié sur les deux écrans.'}]})]};
      if(results.at(-1)?.decision!=='verified')throw Error('Missing review');
      return {content:'Audit terminé.'};
    }
    if(messages.at(-1).role==='tool')return {content:'Opérations terminées.'};
    if(messages.at(-1).content==='arrêt'){
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return {tool_calls:[write('forbidden.txt','test')]};
    }
    if(messages.at(-1).content==='quota')throw Object.assign(Error(),{status:402});
    if(messages.at(-1).content==='plan'){
      const names=tools.map(t=>t.function.name);
      if(!names.includes('browse_web')||!names.includes('compare_render')||['review_project','import_image','import_media','write_file','build_project'].some(n=>names.includes(n)))throw Error('Invalid Plan permissions');
      return {tool_calls:[write('forbidden.txt','test')]};
    }
    return {tool_calls:[write('package.json',JSON.stringify({private:true,scripts:{build:'vite build'},dependencies:{vite:this.env.TEST_VITE}})),
      write('index.html','<!doctype html><html lang="fr"><title>Test</title><h1>Initial</h1></html>'),call('build_project',{directory:'dist'})]};
  }
  task(input){
    const job=this.store.get('job');
    const space=this.store.get('state').scope;
    if(input.task==='compile'&&!job?.capacityRetries&&((job?.type==='build'&&space==='4'.repeat(64))||space==='5'.repeat(64))){
      return isolatedTask(testNamespace(this.env,'busy'),input);
    }
    return isolatedTask(testNamespace(this.env),input);
  }
  async alarm(){
    this.env.REFERENCE_BROWSER={};
    this.env.STUDIO_ACCESS={appendMessages:rows=>storeMessages(this.env.TEST_MESSAGES,rows,async(scope,project)=>
      this.env.SITES.idFromName(`${scope}:${project}`).toString()===this.address)};
    // Model a lost invocation using the local SQLite state, never a production route.
    const state=this.store.get('state'),incident=state?.messages?.at(-1)?.content;
    if(state?.waitingSince&&incident==='File indisponible'){
      state.waitingSince=Date.now()-16*60000;this.store.atomic(()=>this.save(state));
    }
    if(state?.state==='queued'&&incident?.startsWith('Incident : ')){
      const job=this.store.get('job');
      if(incident==='Incident : révision')job.binding.revision++;
      else if(incident==='Incident : mission')job.binding.runId=crypto.randomUUID();
      else if(incident==='Incident : espace')job.binding.scope='0'.repeat(64);
      else {
        state.state='running';state.preparing=incident!=='Incident : envoi';
        if(incident==='Incident : répétition')job.preparationRetried=true;
      }
      this.store.atomic(()=>{this.store.put('job',job);this.save(state);});
    }
    await super.alarm();
  }
}
export default {async fetch(req,env,ctx){
  const url=new URL(req.url);
  if(!env.TEST_KEY||url.hostname!=='127.0.0.1'||req.headers.get('Authorization')!==`Bearer ${env.TEST_KEY}`)return new Response(null,{status:403});
  if(env.TEST_MVP==='1'&&url.pathname==='/v1/capabilities')return Response.json(localCatalog);
  if(url.pathname==='/test-archive'&&env.HWS_VAULT_KEY){
    const {objects}=await env.ARCHIVES.list({limit:10});
    return Response.json(await Promise.all(objects.map(async item=>[item.key,Buffer.from(await (await env.ARCHIVES.get(item.key)).arrayBuffer()).toString('base64')])));
  }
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
  if(url.pathname==='/replica-contract'&&req.method==='POST'){
    try{
      return Response.json(await storeMessages(env.TEST_MESSAGES,await req.json(),async(scope,project)=>
        scope==='a'.repeat(64)&&project==='05a420c9-4dc7-4240-bc2d-90c9bff1ffbd'));
    }catch{return new Response(null,{status:403});}
  }
  if(url.pathname.startsWith('/__hws_preview/'))return render.fetch(new Request(env.PREVIEW_ORIGIN+url.pathname),env);
  return new StudioAgent(ctx,env).fetch(new Request('https://hws-agent.internal'+url.pathname+url.search,req));
}};
