import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {mime,resolveAsset} from './sandbox/assets.mjs';
import {journey,validateAssets} from './isolated.mjs';

import {scopedAsset} from './scoped-asset.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');
const refusal=status=>Object.assign(Error('Version inaccessible'),{status});
const output=z.string().max(120).regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/);
const mapOf=record=>new Map(JSON.parse(record.assets));
export function artifacts(db,kit,origin,buildFiles=s=>s.files) {
  db.exec(`CREATE TABLE IF NOT EXISTS artifacts (
    project TEXT NOT NULL, scope TEXT NOT NULL, rid TEXT PRIMARY KEY, meta TEXT NOT NULL, assets TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS proofs (project TEXT, scope TEXT, rid TEXT, width INTEGER, image BLOB, PRIMARY KEY(project,scope,rid,width));
    CREATE INDEX IF NOT EXISTS by_project ON artifacts(project,scope);`);
  const get=(s,rid)=>db.prepare('SELECT * FROM artifacts WHERE scope=? AND project=? AND rid=?').get(s.scope,s.id,rid);
  const list=s=>db.prepare('SELECT meta FROM artifacts WHERE scope=? AND project=? ORDER BY rowid DESC LIMIT 6').all(s.scope,s.id).map(row=>JSON.parse(row.meta));
  const hosts=new Map(),servers=new Map();
  const suffix=new URL(origin).host;
  const previewUrl=host=>origin.startsWith('https://')
    ?`${origin}/__hws_preview/${host.split('.')[0]}/`:`http://${host}/`;
  function address(s,rid) {
    const now=Date.now();
    for(const [host,ticket] of hosts) {
      if(ticket.expires<=now) hosts.delete(host);
      else if(ticket.rid===rid && ticket.id===s.id && ticket.scope===s.scope) return previewUrl(host);
    }
    const host=`${randomBytes(24).toString('hex')}.${suffix}`;
    hosts.set(host,{id:s.id,scope:s.scope,rid,expires:now+1800000});
    return previewUrl(host);
  }
  async function stop(s) {
    const entry=servers.get(s.id);
    if(!entry || entry.scope!==s.scope) return;
    servers.delete(s.id);hosts.delete(entry.host);clearTimeout(entry.timer);
    await entry.server.stop();
  }
  async function start(s,signal,update,observe) {
    s.recipe={kind:'next'};
    update('building','Compilation de Next.js');
    const server=await kit.startNext(buildFiles(s),signal);
    try {
      const reports=[];
      for(const width of [390,1440]) {
        update('checking',`Serveur Next.js · ${width} px`);
        const {report,capture}=await server.inspect({route:'/',width,actions:[]},signal);
        observe?.(report,capture);
        reports.push(report);
        if(report.errors.length||report.overflow||!report.text.trim()) throw Error(report.errors[0]??'Rendu Next.js à vérifier.');
      }
      await stop(s); signal.throwIfAborted();
      const host=`${randomBytes(24).toString('hex')}.${suffix}`;
      const item={server,host,id:s.id,scope:s.scope,revision:s.version,expires:server.expires};
      item.timer=setTimeout(()=>void stop(item),Math.max(0,item.expires-Date.now()));item.timer.unref();
      servers.set(s.id,item);hosts.set(host,item);
      delete s.artifact;delete s.entry;
      update('ready','Serveur Next.js privé prêt');
      return JSON.stringify({server:'Next.js',revision:s.version,reports,expires:new Date(item.expires).toISOString(),private:true});
    } catch(error) {await server.stop();throw error;}
  }
  async function serve(req,res) {
    const path=new URL(req.url,origin).pathname;
    const portable=req.headers.host===suffix && path.match(/^\/__hws_preview\/([a-f0-9]{48})\//);
    const ticket=hosts.get(portable?`${portable[1]}.${suffix}`:req.headers.host);
    if(!ticket||ticket.expires<=Date.now()||!['GET','HEAD'].includes(req.method)) return false;
    let result;
    if(ticket.server) {
      if(portable) return false;
      if(req.url.length>2048||!/^\/(?!\/)/.test(req.url))return false;
      result=await ticket.server.render(req.url);
      if(!result)return false;
    } else {
      const row=get(ticket,ticket.rid);
      if(!row) return false;
      const files=mapOf(row);
      const key=resolveAsset(files,portable?path.slice(portable[0].length-1):path);
      if(!key) return false;
      result={type:mime(key),bytes:scopedAsset(Buffer.from(files.get(key),'base64'),mime(key),portable&&portable[0],files)};
    }
    const source=portable?origin+portable[0]:"'self'";
    res.writeHead(200,{'Content-Type':result.type,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store',
      'Access-Control-Allow-Origin':'*','X-Robots-Tag':'noindex,nofollow','Permissions-Policy':'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy':`sandbox allow-scripts; default-src 'none'; script-src ${source} 'unsafe-inline'; style-src ${source} 'unsafe-inline'; img-src ${source} data:; font-src ${source} data:; connect-src ${source}; base-uri 'none'; form-action 'none'; worker-src 'none'`});
    res.end(req.method==='HEAD'?undefined:result.bytes);return true;
  }
  async function build(s,args,signal,update,observe) {
    const {directory}=z.strictObject({directory:output}).parse(args);
    s.recipe={kind:'build',directory};
    const started=Date.now();
    update('building','Compilation isolée');
    const {assets,bytes}=await kit.build(buildFiles(s),directory,signal);
    validateAssets(assets);
    const checks=[],images=[],imageReports=[],layouts=[];
    for(const width of [390,1440]) {
      update('checking',`Chromium · ${width} px`);
      const {report,capture}=await kit.inspect(assets,{width,route:'/',actions:[]},signal);
      observe?.(report,capture);
      const {title,h1,lang,overflow,errors,text}=report;
      if(errors.length || overflow || !text.trim()) throw Error(`Contrôle ${width} px : ${errors[0] || (overflow?'débordement horizontal':'page vide')}`);
      checks.push({width,title,h1,lang,overflow});
      if(report.images)imageReports.push({width,...report.images});
      if(report.layout)layouts.push({width,...report.layout});
      images.push([width,Buffer.from(capture,'base64')]);
    }
    signal.throwIfAborted();
    const rid=randomUUID();
    const meta={rid,revision:s.version,bytes,files:assets.length,duration:Date.now()-started,createdAt:new Date().toISOString(),checks};
    const previous={artifact:s.artifact,entry:s.entry,build:s.build};
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO artifacts VALUES (?,?,?,?,?)').run(s.id,s.scope,rid,JSON.stringify(meta),JSON.stringify(assets));
      db.prepare(`DELETE FROM artifacts WHERE scope=? AND project=? AND rid NOT IN
        (SELECT rid FROM artifacts WHERE scope=? AND project=? ORDER BY rowid DESC LIMIT 6)`).run(s.scope,s.id,s.scope,s.id);
      for(const [width,image] of images) db.prepare('INSERT INTO proofs VALUES (?,?,?,?,?)').run(s.id,s.scope,rid,width,image);
      db.prepare('DELETE FROM proofs WHERE scope=? AND project=? AND rid NOT IN (SELECT rid FROM artifacts WHERE scope=? AND project=?)').run(s.scope,s.id,s.scope,s.id);
      // The synchronous progress callback persists both session and view.
      // Pruning old versions must never commit without the new selection.
      s.artifact=rid;delete s.entry;
      update('ready','Aperçu compilé · contrôles techniques effectués');
      db.exec('COMMIT');
    } catch(error) {
      Object.assign(s,previous);
      if(db.isTransaction)db.exec('ROLLBACK');
      throw error;
    }
    await stop(s);
    // Feedback for the model, not a new publishing requirement or a design template.
    return {...meta,htmlFiles:assets.filter(([path])=>mime(path)==='text/html').length,
      rasterFiles:assets.filter(([path])=>/\.(?:avif|webp|png|jpe?g|gif)$/i.test(path)).length,imageReports,layouts};
  }
  async function interact(s,args,signal) {
    const live=servers.get(s.id);
    if(live&&live.scope===s.scope)return live.server.inspect(args,signal);
    const row=get(s,s.artifact??'');if(!row) throw refusal(404);
    const {report,capture}=await kit.inspect(JSON.parse(row.assets),journey.parse(args),signal);
    signal.throwIfAborted();
    return {report,capture};
  }
  function snapshot(s) {
    const versions=list(s);
    const live=servers.get(s.id);
    if(live&&live.scope===s.scope&&live.expires>Date.now()) return {versions,revision:s.version,build:s.build,inspection:s.inspection,
      server:{expires:live.expires,revision:live.revision},preview:`http://${live.host}/`};
    const expired=!s.artifact&&s.build?.phase==='ready';
    return {versions,revision:s.version,build:expired?{phase:'failed',detail:'Session privée terminée. Demandez à l’agent de relancer Next.js.',revision:s.build.revision}:s.build,selected:s.artifact,inspection:s.inspection,
      ...(versions.some(v=>v.rid===s.artifact)?{preview:address(s,s.artifact)}:{})};
  }
  function pack(s,rid) {
    const row=get(s,rid);if(!row) throw refusal(404);
    const chunks=[],entries=[];let offset=0;
    for(const [path,value] of mapOf(row)) {
      const data=Buffer.from(value,'base64');
      entries.push({path,offset,size:data.length,digest:sha(data)});chunks.push(data);offset+=data.length;
    }
    const header=Buffer.from(JSON.stringify({rid,entries}));
    const length=Buffer.alloc(4);length.writeUInt32BE(header.length);
    return Buffer.concat([length,header,...chunks]);
  }
  function proof(s,rid,width) {
    const row=db.prepare('SELECT image FROM proofs WHERE project=? AND scope=? AND rid=? AND width=?').get(s.id,s.scope,rid,width);
    if(!row) throw refusal(404);
    return Buffer.from(row.image);
  }
  return {get,list,serve,build,interact,snapshot,pack,proof,start,stop,shutdown:()=>Promise.all([...servers.values()].map(stop))};
}
