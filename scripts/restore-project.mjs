// Offline only. Authenticate every part before exposing a NEW quarantine DB.
import {createDecipheriv} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {constants} from 'node:fs';
import {open,mkdtemp,rm,link,realpath,mkdir,writeFile,rename,rmdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {checkObject,digest,documents,keyFor,manifest,maxPart,maxTotal,nameOf,objects,point,tables} from '../runner/cloudflare/backup-format.mjs';
import {projectStore} from '../runner/cloudflare/storage.mjs';

export function sqliteStorage(db){
  return {sql:{exec(query,...args){
    if(!args.length&&/^\s*(CREATE|DROP)/.test(query))return db.exec(query);
    const stmt=db.prepare(query),params=args.map(a=>a instanceof ArrayBuffer?new Uint8Array(a):a);
    if(/^\s*SELECT/.test(query))return {toArray:()=>stmt.all(...params)};
    return stmt.run(...params);
  }},transactionSync(fn){
    db.exec('SAVEPOINT hws');
    try{const result=fn();db.exec('RELEASE hws');return result;}
    catch(error){db.exec('ROLLBACK TO hws; RELEASE hws');throw error;}
  }};
}

async function readPart(root,key,target,slot,size,copy){
  const path=nameOf(target,slot);
  const file=await open(join(root,path),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size<29||stat.size>maxPart+28||(size!==undefined&&stat.size!==size+28))throw Error('Invalid size');
    const body=Buffer.alloc(stat.size);
    let used=0;
    while(used<body.length){
      const {bytesRead}=await file.read(body,used,body.length-used,used);
      if(!bytesRead)throw Error('Short read');
      used+=bytesRead;
    }
    const decipher=createDecipheriv('aes-256-gcm',keyFor(key,path),body.subarray(0,12));
    decipher.setAAD(Buffer.from(path));decipher.setAuthTag(body.subarray(-16));
    const clear=Buffer.concat([decipher.update(body.subarray(12,-16)),decipher.final()]);
    if(copy)await copy(path,body);
    return clear;
  }finally{await file.close();}
}

async function recover(db,root,key,target,copy){
  const meta=manifest.parse(JSON.parse((await readPart(root,key,target,'manifest',undefined,copy)).toString()));
  if(meta.scope!==target.scope||meta.id!==target.id||meta.snapshot!==target.snapshot||meta.parts[0].kind!=='documents')throw Error('Wrong project');
  if(meta.parts.reduce((sum,p)=>sum+p.size,0)>maxTotal)throw Error('Archive too large');
  const store=projectStore(sqliteStorage(db));
  db.exec('CREATE TABLE recovered_objects(path TEXT PRIMARY KEY, data BLOB NOT NULL)');
  const put=db.prepare('INSERT INTO recovered_objects VALUES (?,?)');
  const {scope,id}=target;
  const inserts={
    messages:db.prepare('INSERT INTO messages(seq,id,speaker,text,at,delivered) VALUES(?,?,?,?,?,1)'),
    receipts:db.prepare('INSERT INTO receipts(id,digest) VALUES(?,?)'),
    project_briefs:db.prepare('INSERT INTO project_briefs(scope,project,seq,prompt,legacy) VALUES(?,?,?,?,?)'),
    memory_passages:db.prepare('INSERT INTO memory_passages(scope,project,seq,part,text,kind,priority,archived,changed_by) VALUES(?,?,?,?,?,?,?,?,?)'),
  };
  let state,remaining,index,seq=0,briefs=0;
  for(const [i,part] of meta.parts.entries()){
    const data=await readPart(root,key,target,i,part.size,copy);
    if(digest(data)!==part.sha256)throw Error('Invalid digest');
    if(i===0){
      const docs=documents.parse(JSON.parse(data.toString()));state=docs.state;
      if(state.id!==id||state.scope!==scope||state.version!==meta.revision)throw Error('Wrong revision');
      remaining=objects(docs);
      store.put('files',docs.files);
      if(docs.previous)store.put('previous',docs.previous);
    }else if(part.kind==='object'){
      const path=remaining.keys().next().value;
      if(!path||path!==part.object)throw Error('Unexpected object');
      index=checkObject(remaining.get(path),data,index);
      put.run(`sites/${scope}/${id}/${path}`,data);remaining.delete(path);
    }else{
      const rows=JSON.parse(data.toString());
      if(!Object.hasOwn(tables,part.kind)||!Array.isArray(rows)||rows.length>256)throw Error('Unexpected data');
      for(const row of rows){
        const r=tables[part.kind].parse(row);
        switch(part.kind){
          case 'messages':
            if(r.seq!==++seq)throw Error('Conversation gap');
            inserts.messages.run(r.seq,r.id,r.speaker,r.text,r.at);break;
          case 'receipts':inserts.receipts.run(r.id,r.digest);break;
          case 'project_briefs':
            if(r.seq!==++briefs)throw Error('Brief gap');
            inserts.project_briefs.run(scope,id,r.seq,r.prompt,r.legacy);break;
          case 'memory_passages':
            if(r.seq>briefs)throw Error('Missing brief');
            inserts.memory_passages.run(scope,id,r.seq,r.part,r.text,r.kind,r.priority,r.archived,r.changed_by);break;
        }
      }
    }
  }
  if(remaining.size||seq!==state.conversationSize)throw Error('Incomplete archive');
  const recent=store.conversation(Number.MAX_SAFE_INTEGER).messages;
  store.put('state',{...state,state:'paused',repositoryEligible:false,
    messages:recent.map(m=>({role:m.speaker==='agent'?'assistant':'user',content:m.text})),
    steps:recent.map(m=>({type:'message',id:m.id,speaker:m.speaker,text:m.text.slice(0,20000)}))});
  if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Database failure');
  return {revision:state.version,at:meta.at,messages:seq,briefs,versions:state.versions.length};
}

export async function restoreProject(root,key,expected,output){
  const target=point.parse(expected);
  const tmp=await mkdtemp(join(dirname(output),'.hws-restore-'));
  try{
    const path=join(tmp,'quarantine.sqlite');
    const file=await open(path,'wx',0o600);await file.close();
    const db=new DatabaseSync(path);
    let report;
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN IMMEDIATE');
      report=await recover(db,root,key,target);db.exec('COMMIT');
    }finally{db.close();}
    // Hard link is atomic and fails if the operator selected an existing file.
    await link(path,output);return report;
  }finally{await rm(tmp,{recursive:true,force:true});}
}

export async function readKey(){
  if(process.stdin.isTTY)throw Error('Use protected input');
  let secret='';for await(const chunk of process.stdin){secret+=chunk;if(secret.length>68)throw Error();}
  return secret.trim();
}
export async function verifyProject(root,key,expected,copy){
  const db=new DatabaseSync(':memory:');
  try{return await recover(db,root,key,point.parse(expected),copy);}finally{db.close();}
}

// Copy only authenticated ciphertext to a fresh directory on an operator-owned
// mounted volume, then independently read it back before exposing the result.
export async function mirrorProject(root,key,expected,volume){
  const target=point.parse(expected),destination=await realpath(volume);
  if(destination===await realpath(root))throw Error('Use a separate destination');
  const tmp=await mkdtemp(join(destination,'.hws-copy-'));
  const output=join(destination,`hws-${target.snapshot}`);
  let reserved=false;
  try{
    await verifyProject(root,key,target,async(path,bytes)=>{
      const file=join(tmp,path);
      await mkdir(dirname(file),{recursive:true,mode:0o700});
      await writeFile(file,bytes,{flag:'wx',mode:0o600,flush:true});
    });
    const report=await verifyProject(tmp,key,target);
    await mkdir(output,{mode:0o700});reserved=true;
    await rename(tmp,join(output,'archive'));
    return report;
  }catch(error){
    await rm(tmp,{recursive:true,force:true});
    if(reserved)await rmdir(output).catch(()=>{});
    throw error;
  }
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const [mode,root,scope,id,snapshot,output]=process.argv.slice(2);
    if(!output||!['restore','mirror'].includes(mode))throw Error();
    const mirror=mode==='mirror';
    console.log(mirror?'Copie chiffrée vérifiée':'Restauration isolée vérifiée',
      await (mirror?mirrorProject:restoreProject)(root,await readKey(),{scope,id,snapshot},output));
  }catch{console.error('Restauration refusée. Vérifiez le point de sauvegarde, la clé et la destination.');process.exitCode=1;}
}
