import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {projectBriefs,fitContext} from './agent-session.mjs';
import {contextPolicy,technicalMemory} from './context-policy.mjs';

const site=(scope='a',id='one')=>({scope,id,turn:0,version:0,agent:'build',messages:[]});
function append(briefs,s,text){
  s.turn++;
  s.messages=[...s.messages.slice(-7),{role:'user',content:text}];
  briefs.append(s,s.turn===1);
}
function fixture(t){
  const db=new DatabaseSync(':memory:');
  const briefs=projectBriefs(db);
  t.after(()=>db.close());
  return {db,briefs,m:briefs.memory};
}

test('mémoire : migration répétable sans perte de consignes ou de classements du fournisseur',t=>{
  const {db,briefs,m}=fixture(t),s=site();
  const first='Fond bleu. Conserver les traductions.';
  append(briefs,s,first);
  append(briefs,s,'Garder la police Verdana.');
  const rule={index:2,part:1,kind:'persistent',priority:'high',target:'Garder la police Verdana.',evidence:'police Verdana'};
  assert.ok(m.classify(s,rule,2).recorded);
  append(briefs,s,'Remplace le fond bleu par du blanc.');
  const change={...rule,index:1,target:'Fond bleu.',kind:'superseded',evidence:'Remplace le fond bleu par du blanc'};
  assert.ok(m.classify({...s,agent:'plan'},change,3).error);
  assert.ok(m.classify(s,{...change,evidence:'Invention du modèle'},3).error);
  assert.ok(m.classify(s,{...change,part:2},3).error);
  assert.ok(m.classify(s,change,3).recorded);
  const before=[m.parts(s,1),m.parts(s,2)];
  db.exec(`CREATE TABLE memory_annotations AS
      SELECT scope,project,seq,part,changed_by AS source,changed_by AS turn,kind,priority,text AS evidence FROM memory_passages;
    ALTER TABLE memory_passages ADD COLUMN vector BLOB;
    ALTER TABLE memory_passages ADD COLUMN encoder TEXT;
    UPDATE memory_passages SET vector=x'00000000',encoder='test';
    CREATE TABLE memory_postings(term TEXT);CREATE TABLE memory_progress(seq INTEGER);`);
  projectBriefs(db);
  const reopened=projectBriefs(db);
  assert.deepEqual(db.prepare('PRAGMA table_info(memory_passages)').all().map(r=>r.name),['scope','project','seq','part','text','kind','priority','archived','changed_by']);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name IN ('memory_postings','memory_progress','memory_annotations')").get().n,0);
  assert.deepEqual([reopened.memory.parts(s,1),reopened.memory.parts(s,2)],before);
  assert.equal(reopened.read(s,1).prompt,first);
  assert.ok(reopened.memory.parts(s,1)[0].archived);
  assert.equal(reopened.memory.parts(s,1)[0].classifiedByModelAt,3);
  for(let i=0;i<85;i++)append(reopened,s,`Ancienne consigne ${i}`);
  append(reopened,s,'Révise le fond');
  const context=reopened.context(s,s.messages.slice())[0].content;
  assert.doesNotMatch(context,/Fond bleu\.|Ancienne consigne 20/);
  assert.match(context,/traductions/);assert.match(context,/Verdana/);
});

test('mémoire : parcours chronologique à la demande, isolé et sans classement local',t=>{
  const {db,briefs,m}=fixture(t),s=site();
  const long='texte '.repeat(400);
  append(briefs,s,long);
  for(let i=0;i<25;i++)append(briefs,s,`Consigne ${i}`);
  append(briefs,site('a','two'),'Autre site');append(briefs,site('b'),'Autre espace');
  const all=[];let before=0;
  do {
    const page=m.list(s,before);
    assert.ok(page.requests.length<=12);
    all.push(...page.requests);before=page.nextBefore;
  }while(before!==null);
  assert.deepEqual(all.map(r=>r.index),Array.from({length:26},(_,i)=>26-i));
  assert.ok(all.at(-1).truncated);assert.equal(briefs.read(s,1).prompt,long);
  assert.doesNotMatch(JSON.stringify(all),/Autre/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM memory_passages').get().n,0);
  db.exec('BEGIN IMMEDIATE');append(briefs,s,'Inachevé');db.exec('ROLLBACK');
  assert.equal(briefs.total(s),26);assert.deepEqual(m.parts(s,27),[]);
});

test('mémoire : capacité déclarée, priorités du contexte et invalidation des preuves par révision',t=>{
  const {briefs}=fixture(t),s=site();
  append(briefs,s,'Projet initial.');append(briefs,s,'Renouveler la présentation');
  s.review={revision:0,decision:'missing_input'};s.reviewNotes={revision:0,checks:[{requirement:'Attente photo',status:'missing_input'}]};
  assert.match(briefs.context(s,s.messages.slice())[0].content,/Attente photo/);
  const snap={selected:'x',versions:[{rid:'x',revision:0,checks:[{width:390,h1:1,overflow:false}]}]};
  assert.equal(technicalMemory(s,snap).checks[0].width,390);
  s.version=1;
  assert.doesNotMatch(briefs.context(s,s.messages.slice())[0].content,/Attente photo/);
  assert.equal(technicalMemory(s,snap).checks,undefined);
  const small=contextPolicy({contextTokens:16384},[],1),big=contextPolicy({contextTokens:131072},[]);
  assert.ok(small.maxBytes<big.maxBytes&&small.recallBytes<big.recallBytes);
  const current={role:'user',content:'Consigne en cours'},messages=[{role:'system',content:'système'},...briefs.context(s,s.messages.slice()),{role:'assistant',content:'a'.repeat(50000)},current];
  fitContext(messages,2,small.maxBytes);assert.equal(messages.at(-1),current);assert.equal(messages.length,3);
  assert.throws(()=>fitContext(messages,2,5),{reason:'context_limit'});
});
