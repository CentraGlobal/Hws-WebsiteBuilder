import {z} from 'zod';
import {conversationMessage,conversationPage} from '../site/automation';

const batch=z.array(conversationMessage.extend({scope:z.string().regex(/^[a-f0-9]{64}$/),project:z.uuid()})).min(1).max(8);
// Only client-visible, private conversation messages cross this boundary. No system context,
// tool arguments, credentials, screenshots or private preview links.
const schema=`CREATE TABLE IF NOT EXISTS site_messages (
  scope TEXT NOT NULL, project TEXT NOT NULL, seq INTEGER NOT NULL,
  id TEXT NOT NULL, speaker TEXT NOT NULL CHECK(speaker IN ('user','agent')),
  text TEXT NOT NULL, at INTEGER, PRIMARY KEY(scope,project,seq), UNIQUE(scope,project,id))`;

type ReplicaAuthorization=(scope:string,project:string)=>Promise<boolean>;
export async function storeMessages(db:D1Database,value:unknown,allowed:ReplicaAuthorization) {
  const rows=batch.parse(value);
  const {scope,project}=rows[0];
  if(rows.some((row,i)=>row.scope!==scope||row.project!==project||(i>0&&row.seq<=rows[i-1].seq))||
    await allowed(scope,project)!==true)throw new Error('Réplication refusée');
  // Idempotent after lost acknowledgments. A collision with different data
  // must fail the entire transaction instead of replacing a customer's message.
  const insert=db.prepare(`INSERT INTO site_messages(scope,project,seq,id,speaker,text,at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(scope,project,seq) DO UPDATE SET id=CASE WHEN excluded.id=site_messages.id
      AND excluded.speaker=site_messages.speaker AND excluded.text=site_messages.text AND excluded.at IS site_messages.at
      THEN site_messages.id ELSE NULL END`);
  await db.batch([db.prepare(schema),...rows.map(row=>insert.bind(row.scope,row.project,row.seq,row.id,row.speaker,row.text,row.at))]);
  return {stored:true};
}

export async function replicatedPage(db:D1Database,scope:string,project:string,before:number) {
  const rows=await db.prepare(`SELECT seq,id,speaker,text,at FROM site_messages
    WHERE scope=? AND project=? AND seq<? ORDER BY seq DESC LIMIT 9`)
    .bind(scope,project,before).all<{seq:number}>();
  const messages=rows.results.slice(0,8).reverse();
  return conversationPage.parse({messages,before:rows.results.length>8?messages[0].seq:null,source:'replica'});
}
