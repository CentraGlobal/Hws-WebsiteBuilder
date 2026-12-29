import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdir,mkdtemp,readFile,rm,stat,writeFile,readdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {mirrorProject,restoreProject,sqliteStorage,verifyProject} from '../../scripts/restore-project.mjs';
import {inventory,retention} from '../../scripts/backup-retention.mjs';
import {projectStore} from './storage.mjs';
import {archiveProject,markDirty,runBackup} from './backup.mjs';
import {digest,nameOf} from './backup-format.mjs';
import {writeEncrypted} from './vault-write.mjs';
import {unstable_dev} from 'wrangler';
import {setTimeout as wait} from 'node:timers/promises';

test('workerd : sauvegarde par alarme dans R2 local, vérification hors ligne et cloisonnement', {timeout:30000},async t=>{
  const key=randomBytes(32).toString('hex'),token=randomUUID(),scope='a'.repeat(64),id=randomUUID();
  const worker=await unstable_dev('runner/cloudflare/fixture.mjs',{config:'runner/cloudflare/fixture.jsonc',local:true,ip:'127.0.0.1',port:0,inspectorPort:0,logLevel:'none',envFiles:['/dev/null'],persist:false,
    vars:{TEST_KEY:token,HWS_VAULT_KEY:key,PREVIEW_ORIGIN:'https://preview.example.test'},
    experimental:{disableExperimentalWarning:true,disableDevRegistry:true,watch:false,showInteractiveDevSession:false}});
  t.after(()=>worker.stop());
  const call=(path,method='GET',body)=>fetch(`http://127.0.0.1:${worker.port}`+path,{method,headers:{Authorization:`Bearer ${token}`,'X-HWS-Agent-Scope':scope,'content-type':'application/json'},body:JSON.stringify(body)});
  const path=`/v1/workspaces/${id}`;
  assert.equal((await call(path,'PUT',{name:'Essai',agent:'plan',model:'fixture/cloudflare',requestId:randomUUID(),prompt:'File courte'})).status,202);
  let result;
  for(let i=0;i<100;i++){
    result=await (await call(path)).json();
    if(['stored','delayed'].includes(result.backup?.status))break;
    await wait(100);
  }
  assert.equal(result.backup?.status,'stored');assert.equal(result.backup.snapshot,undefined);
  assert.equal(result.backup.revision,0);assert.equal(result.calls,1);
  const denied=await call(path+'/backup?path=manifest.bin');
  assert.equal(denied.status,404);assert.deepEqual(await denied.json(),{});
  const entries=await (await call('/test-archive')).json();
  await mkdir('.wrangler',{recursive:true});
  const root=await mkdtemp('.wrangler/backup-worker-');t.after(()=>rm(root,{recursive:true,force:true}));
  for(const [name,blob] of entries){
    assert.ok(name.startsWith(`v1/${scope}/${id}/`)&&!name.includes('..'));
    await mkdir(dirname(join(root,name)),{recursive:true});await writeFile(join(root,name),Buffer.from(blob,'base64'));
  }
  const report=await inventory(root,key,{scope,id});
  assert.deepEqual(report.unverified,[]);assert.equal(report.verified.length,1);assert.equal(report.verified[0].messages,2);
});

async function fixture(t){
  await mkdir('.wrangler',{recursive:true});
  const root=await mkdtemp('.wrangler/backup-test-');t.after(()=>rm(root,{recursive:true,force:true}));
  const db=new DatabaseSync(':memory:');t.after(()=>{if(db.isOpen)db.close();});
  const storage=sqliteStorage(db),store=projectStore(storage);
  const key=randomBytes(32).toString('hex'),rid=randomUUID();
  const identity={scope:randomBytes(32).toString('hex'),id:randomUUID()};
  const state={...identity,model:'fixture/test',agent:'build',version:5,turn:2,conversationSize:0,steps:[],selected:rid,
    ticket:{key:'private'},runId:randomUUID(),verifiedRelease:rid,repositoryEligible:true,messages:[{role:'user',content:'Projet fictif'}]};
  const html=Buffer.from('<h1>Projet fictif</h1>'),media=Buffer.from('exemple de média');
  const entries=[{path:'index.html',size:html.length,offset:0,digest:digest(html)}];
  const header=Buffer.from(JSON.stringify({rid,entries})),size=Buffer.alloc(4);size.writeUInt32BE(header.length);
  const version=`versions/${rid}`;
  const sourceData=new Map([[version,Buffer.concat([size,header,html])],[version+'.json',Buffer.from(JSON.stringify({entries,start:4+header.length}))],
    [version+'.390',Buffer.from([255,216,255,1])],[version+'.1440',Buffer.from([255,216,255,2])],[`media/${digest(media)}`,media]]);
  state.versions=[{rid,revision:5,bytes:html.length,files:1,duration:100,createdAt:new Date().toISOString(),
    checks:[390,1440].map(width=>({width,title:'Test',h1:1,lang:'fr',overflow:false}))}];
  store.briefs.append(state,true);
  storage.sql.exec('INSERT INTO memory_passages VALUES(?,?,?,?,?,?,?,?,?)',identity.scope,identity.id,1,1,'Projet fictif','persistent',1,0,1);
  for(let n=1;n<=35;n++)store.message(state,n%2?'user':'agent',`Message privé ${n}`);
  const receipt=randomUUID();store.accept(receipt,digest('fixture'));
  store.put('state',state);store.put('job',{prompt:'private'});store.put('files',[['index.html',html.toString()]]);
  store.put('previous',{files:[['visuel.webp',{bytes:media.length,hash:digest(media)}]]});
  const bucket={async put(path,bytes,options){
    assert.equal(options.onlyIf.etagDoesNotMatch,'*');
    const file=join(root,path);await mkdir(dirname(file),{recursive:true});
    await writeFile(file,bytes,{flag:'wx'});return {size:bytes.length};
  }};
  const prefix=`sites/${identity.scope}/${identity.id}/`;
  const source={async get(path){assert.ok(path.startsWith(prefix));const data=sourceData.get(path.slice(prefix.length));return data&&{size:data.length,arrayBuffer:()=>data};}};
  const writer={append:(...args)=>writeEncrypted(bucket,key,...args)};
  return {db,root,key,identity,state,sourceData,storage,store,writer,source,receipt,valid:()=>true,authorize:async()=>true};
}

test('Sinistre : restaurer en isolation après perte totale des sources SQLite et des objets',async t=>{
  const f=await fixture(t),point={...f.identity,snapshot:(await archiveProject(f)).snapshot};
  const expected=[...f.sourceData];f.db.close();f.sourceData.clear();
  const output=join(f.root,'result.sqlite');
  const report=await restoreProject(f.root,f.key,point,output);
  assert.equal(report.messages,35);assert.equal(report.briefs,1);assert.equal(report.revision,5);
  assert.equal((await stat(output)).mode&0o777,0o600);
  const db=new DatabaseSync(output);t.after(()=>db.close());
  const store=projectStore(sqliteStorage(db)),s=store.get('state');
  assert.equal(s.state,'paused');assert.equal(s.repositoryEligible,false);
  for(const name of ['ticket','verifiedRelease','runId','canRetry'])assert.equal(s[name],undefined);
  assert.equal(store.get('job'),null);assert.equal(store.receipt(f.receipt),digest('fixture'));
  assert.equal(store.briefs.read(s,1).prompt,'Projet fictif');assert.equal(store.briefs.memory.parts(s,1)[0].kind,'persistent');
  assert.equal(store.conversation(36).messages.at(-1).text,'Message privé 35');
  assert.equal(store.get('files')[0][1],'<h1>Projet fictif</h1>');assert.equal(store.get('previous').files[0][0],'visuel.webp');
  for(const [path,bytes] of expected)assert.deepEqual(Buffer.from(db.prepare('SELECT data FROM recovered_objects WHERE path=?').get(`sites/${s.scope}/${s.id}/${path}`).data),bytes);
  await assert.rejects(restoreProject(f.root,f.key,point,output),{code:'EEXIST'});
});

test('Copie indépendante : relire la destination, refuser les doublons, restaurer après perte de la première archive',async t=>{
  const f=await fixture(t),target={...f.identity,snapshot:(await archiveProject(f)).snapshot};
  const volume=await mkdtemp('.wrangler/mirror-test-');t.after(()=>rm(volume,{recursive:true,force:true}));
  await assert.rejects(mirrorProject(f.root,f.key,target,f.root));
  const report=await mirrorProject(f.root,f.key,target,volume);
  await assert.rejects(mirrorProject(f.root,f.key,target,volume),{code:'EEXIST'});
  const second=join(volume,`hws-${target.snapshot}`,'archive');
  await rm(f.root,{recursive:true});
  assert.deepEqual(await restoreProject(second,f.key,target,join(volume,'recovered.sqlite')),report);
});

test('Coffre : refus de substitution, mauvaise clé, réécriture et corruption sans sortie partielle',async t=>{
  const f=await fixture(t),target={...f.identity,snapshot:(await archiveProject(f)).snapshot};
  const path=join(f.root,nameOf(target,0)),bytes=await readFile(path);
  assert.equal(bytes.includes('Projet fictif'),false);
  await assert.rejects(f.writer.append(target,0,Buffer.from('collision')),{code:'EEXIST'});
  await assert.rejects(verifyProject(f.root,randomBytes(32).toString('hex'),target));
  const wrong={...target,id:randomUUID()},other=join(f.root,nameOf(wrong,'manifest'));
  await mkdir(dirname(other),{recursive:true});await writeFile(other,await readFile(join(f.root,nameOf(target,'manifest'))));
  await assert.rejects(verifyProject(f.root,f.key,wrong));
  bytes[14]^=1;await writeFile(path,bytes);
  const output=join(f.root,'unsafe.sqlite');await assert.rejects(restoreProject(f.root,f.key,target,output));
  await assert.rejects(stat(output),{code:'ENOENT'});
  assert.ok(!(await readdir(f.root)).some(name=>name.startsWith('.hws-restore-')));
  assert.deepEqual((await inventory(f.root,f.key,f.identity)).unverified,[target.snapshot]);
});

test('Échec de copie : droits retirés, modification concurrente, média altéré, chemins invalides et export incomplet',async t=>{
  const f=await fixture(t);let writes=0,permissions=0;
  const writer={async append(_,slot){assert.notEqual(slot,'manifest');writes++;return true;}};
  await assert.rejects(archiveProject({...f,writer,authorize:async()=>false}),/denied/);assert.equal(writes,0);
  await assert.rejects(archiveProject({...f,writer,authorize:async()=>++permissions===1}),/denied/);
  await assert.rejects(archiveProject({...f,writer,valid:()=>false}),/superseded/);
  const media=[...f.sourceData.keys()].find(p=>p.startsWith('media/'));
  f.sourceData.get(media)[0]^=1;await assert.rejects(archiveProject({...f,writer}),/media/);
  f.sourceData.get(media)[0]^=1;f.sourceData.delete(`versions/${f.state.selected}.390`);
  await assert.rejects(archiveProject({...f,writer}),/unavailable/);
  f.store.put('files',[['../bad','data']]);await assert.rejects(archiveProject({...f,writer}));
});

test('Mutation en cours de copie : pas de manifeste ni de confirmation pour un instantané incohérent',async t=>{
  const f=await fixture(t),now=Date.now();markDirty(f.store,now-900000);
  const written=[];
  const writer={async append(...args){
    written.push(args[1]);
    const ok=await f.writer.append(...args);
    f.store.atomic(()=>{f.store.put('files',[['new.txt','Nouvelle version']]);markDirty(f.store,now);});
    return ok;
  }};
  const retry=await runBackup({...f,writer},now);
  assert.deepEqual(written,[0]);assert.equal(f.store.get('backup').last,undefined);assert.ok(retry>now);
  await runBackup(f,retry);
  const report=await inventory(f.root,f.key,f.identity,retry);
  assert.equal(report.unverified.length,1);assert.equal(report.verified.length,1);
});

test('Programmation : regroupement, nouvel essai durable, dernière copie préservée, aucune erreur brute',async t=>{
  const f=await fixture(t),now=Date.now();markDirty(f.store,now);markDirty(f.store,now+3000);
  const due=await runBackup(f,now+10000);assert.equal(due,now+900000);
  await runBackup(f,due);const last=f.store.get('backup').last;assert.equal(last.revision,5);
  markDirty(f.store,due);const fail={...f,writer:{append(){throw Error('Détail privé');}}};
  const retry=await runBackup(fail,due+900000);assert.equal(retry,due+930000);
  const reopened=projectStore(f.storage),record=reopened.get('backup');
  assert.deepEqual(record.last,last);assert.equal(JSON.stringify(record).includes('privé'),false);
  await runBackup({...f,store:reopened},retry);assert.notEqual(reopened.get('backup').last.snapshot,last.snapshot);
  assert.equal((await inventory(f.root,f.key,f.identity,retry)).verified.length,2);
});

test('Rétention : conserver les deux derniers points, les copies récentes et les jalons historiques',()=>{
  const now=Date.UTC(2026,11,29,12),ago=days=>({at:now-days*86400000});
  const result=retention([0,0.1,4,4.1,40,40.1,110,110.1,500].map(ago),now);
  assert.deepEqual(result.map(r=>r.action),['keep','keep','keep','review','keep','review','keep','review','review']);
  assert.deepEqual(retention([ago(400),ago(500)],now).map(r=>r.action),['keep','keep']);
});
