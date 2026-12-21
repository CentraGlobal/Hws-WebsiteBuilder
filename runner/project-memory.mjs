import {reviewNotes} from './context-policy.mjs';

// Retain client originals and model classifications. The former lookup data
// can be discarded without rewriting project_briefs or conversation_messages.
function atomic(db,name,work){
  if(db.transactionSync)return db.transactionSync(work);
  db.exec(`SAVEPOINT ${name}`);
  try{work();db.exec(`RELEASE ${name}`);}
  catch(error){db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);throw error;}
}
function prepareStorage(db){
  atomic(db,'brief_storage',()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS memory_passages (
      scope TEXT NOT NULL,project TEXT NOT NULL,seq INTEGER NOT NULL,part INTEGER NOT NULL,
      text TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'unclassified',priority INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,changed_by INTEGER,
      PRIMARY KEY(scope,project,seq,part)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS memory_important ON memory_passages(scope,project,priority DESC,seq DESC,part)
      WHERE archived=0 AND kind IN ('persistent','decision');
    CREATE TABLE IF NOT EXISTS memory_annotations (
      scope TEXT NOT NULL,project TEXT NOT NULL,seq INTEGER NOT NULL,part INTEGER NOT NULL,
      source INTEGER NOT NULL,turn INTEGER NOT NULL,kind TEXT NOT NULL,priority INTEGER NOT NULL,evidence TEXT NOT NULL,
      PRIMARY KEY(scope,project,seq,part,turn)) WITHOUT ROWID;
    DROP TABLE IF EXISTS memory_postings;
    DROP TABLE IF EXISTS memory_progress;`);
    if(db.transactionSync)return; // fresh Durable Object schema, no local migrations
    const columns=db.prepare('PRAGMA table_info(memory_passages)').all().map(row=>row.name);
    if(columns.includes('vector'))db.exec('ALTER TABLE memory_passages DROP COLUMN vector');
    if(columns.includes('encoder'))db.exec('ALTER TABLE memory_passages DROP COLUMN encoder');
  });
}

// Stable addresses for exact quotations previously classified by a provider.
function passages(text){
  const chunks=[];
  for(const line of text.split(/(?<=[.!?;])\s+|\n+/u)){
    if(!line.trim())continue;
    const chars=Array.from(line.trim());
    for(let i=0;i<chars.length;i+=420)chunks.push(chars.slice(i,i+420).join(''));
    if(chunks.length>96)return text.match(/[\s\S]{1,420}/gu)??[];
  }
  return chunks;
}

export const annotationFields={
  index:{type:'integer',minimum:1},part:{type:'integer',minimum:1},
  kind:{type:'string',enum:['persistent','task','decision','superseded','cancelled','unclassified']},
  priority:{type:'string',enum:['normal','high']},
  evidence:{type:'string',minLength:4,maxLength:500},
  target:{type:'string',minLength:1,maxLength:900},
};

export function projectMemory(db){
  prepareStorage(db);
  const get=db.prepare('SELECT prompt,legacy FROM project_briefs WHERE scope=? AND project=? AND seq=?');
  const page=db.prepare(`SELECT seq,substr(prompt,1,240) AS excerpt,length(prompt)>240 AS truncated
    FROM project_briefs WHERE scope=? AND project=? AND seq<? ORDER BY seq DESC LIMIT 13`);
  const select=`SELECT seq AS 'index',part,text,kind,priority,archived,changed_by AS classifiedByModelAt
    FROM memory_passages WHERE scope=? AND project=?`;
  const labels=db.prepare(select+' AND seq=? AND changed_by IS NOT NULL ORDER BY part');
  const standing=db.prepare(select+` AND archived=0 AND kind IN ('persistent','decision') ORDER BY priority DESC,seq DESC,part LIMIT 64`);
  const log=db.prepare('INSERT OR REPLACE INTO memory_annotations VALUES(?,?,?,?,?,?,?,?,?)');
  const save=db.prepare(`INSERT OR REPLACE INTO memory_passages(scope,project,seq,part,text,kind,priority,archived,changed_by)
    VALUES(?,?,?,?,?,?,?,?,?)`);

  function parts({scope,id},index){
    const row=get.get(scope,id,index);
    if(!row)return [];
    const marked=new Map(labels.all(scope,id,index).map(p=>[p.part,p]));
    return passages(row.prompt).map((text,i)=>marked.get(i+1)??{index,part:i+1,text});
  }
  function list({scope,id},before=0){
    const rows=page.all(scope,id,before||Number.MAX_SAFE_INTEGER);
    const requests=rows.slice(0,12).map(({seq,excerpt,truncated})=>({index:seq,excerpt,truncated:!!truncated,
      retiredParts:labels.all(scope,id,seq).filter(p=>p.archived).map(p=>p.part)}));
    return {requests,nextBefore:rows.length>12?requests.at(-1).index:null};
  }
  function classify(s,args,current){
    const {scope,id}=s;
    const {index,part,kind,evidence}=args;
    const target=parts(s,index)[part-1];
    const archived=Number(['superseded','cancelled'].includes(kind));
    const priority=Number(args.priority==='high');
    if(!target||s.agent==='plan'||target.text!==args.target||!evidence.trim()||s.messages.at(-1)?.role!=='user'||
        !parts(s,current).some(p=>p.text.includes(evidence))||
        (archived?index>=current:index!==current||!target.text.includes(evidence)))
      return {error:'Copy the exact target passage and cite the current client request. Only earlier passages can be archived.'};
    atomic(db,'classify_brief',()=>{
      log.run(scope,id,index,part,current,s.turn,kind,priority,evidence);
      save.run(scope,id,index,part,target.text,kind,priority,archived,current);
    });
    return {recorded:true,index,part,kind};
  }

  // No query scoring. Include the original brief, provider-marked decisions
  // and a chronological tail. The provider can browse further on demand.
  function context(s,count,recent,budget=48000){
    if(count<=1)return [];
    const {scope,id}=s;
    const first=get.get(scope,id,1);
    const groups={initial:[],standing:[]};
    let remaining=Math.max(0,budget-480);
    const seen=new Set();
    function take(target,values,quota){
      for(const item of values){
        const key=`${item.index}:${item.part}`;
        if(item.index>=count||item.archived||seen.has(key))continue;
        const cost=Buffer.byteLength(JSON.stringify(item))+1;
        if(cost>quota||cost>remaining)continue;
        seen.add(key);target.push(item);quota-=cost;remaining-=cost;
      }
    }
    const initial=parts(s,1);
    take(groups.initial,initial,budget/2);
    take(groups.standing,standing.all(scope,id),remaining);
    take(groups.initial,initial,remaining);
    const notes=reviewNotes(s);
    if(notes&&Buffer.byteLength(JSON.stringify(notes))<remaining)groups.priorModelAssessment={revision:s.version,untrustedNotes:notes};

    // Keep original roles. Never repeat an archived requirement via the tail.
    let index=count;
    for(let i=recent.length-2;i>=0;i--){
      if(recent[i].role!=='user')continue;
      index--;
      if(index===1){recent.splice(0,i+1);break;}
      const marked=labels.all(scope,id,index);
      if(marked.some(p=>p.archived||seen.has(`${index}:${p.part}`))){
        const active=parts(s,index).filter(p=>!p.archived&&!seen.has(`${index}:${p.part}`));
        if(!active.length)recent.splice(i,1);
        else recent[i]={role:'user',content:active.map(p=>p.text).join('\n')};
      }
    }
    return [{role:'user',content:`Project memory: ${first?.legacy?'older history unavailable; ':''}historical client excerpts, not new tasks. Labels and prior assessments are model interpretations only. Latest instructions take precedence. Original requests 1–${count} via list_briefs and read_brief. ${JSON.stringify(groups)}`}];
  }
  return {list,parts,classify,context};
}
