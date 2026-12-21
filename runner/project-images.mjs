import {assetPath,mime} from './sandbox/assets.mjs';

const fail=status=>{throw Object.assign(Error('Image non disponible'),{status});};
export const raster=path=>assetPath(path)&&/\.(?:jpe?g|png|webp)$/i.test(path);

// Store metadata in the working tree; only materialize binary content for preview/build.
export function projectImages(db,kit,save) {
  db.exec(`CREATE TABLE IF NOT EXISTS project_images (
    scope TEXT NOT NULL, project TEXT NOT NULL, path TEXT NOT NULL, bytes BLOB NOT NULL,
    PRIMARY KEY(scope,project,path))`);
  const insert=db.prepare('INSERT INTO project_images VALUES (?,?,?,?)');
  const read=db.prepare('SELECT bytes FROM project_images WHERE scope=? AND project=? AND path=?');
  function bytes(s,path) {
    const row=read.get(s.scope,s.id,path);
    if(!row)fail(404);
    return Buffer.from(row.bytes);
  }
  function check(files,path) {
    if(!raster(path)||path.length>220)fail(422);
    if(files.size>=200)fail(413);
    for(const key of files.keys())if(path===key||key.startsWith(path+'/')||path.startsWith(key+'/'))fail(409);
  }
  async function add(s,files,path,source,signal) {
    check(files,path);
    const type=mime(path);
    const normalized=await kit.image(source,type.slice(6),signal).catch(()=>fail(415));
    signal.throwIfAborted();
    const data=Buffer.from(normalized.data,'base64');
    const used=s.files.reduce((n,[,file])=>n+(file?.bytes??0),0);
    if(data.length>4000000||used+data.length>12000000)fail(413);
    const meta={type,bytes:data.length,width:normalized.width,height:normalized.height};
    const previous=s.files;
    db.exec('BEGIN IMMEDIATE');
    try {
      insert.run(s.scope,s.id,path,data);
      s.files=[...previous,[path,meta]];s.version++;
      save(s);db.exec('COMMIT');
    } catch(error) {
      db.exec('ROLLBACK');if(s.files!==previous){s.files=previous;s.version--;}
      throw error;
    }
    files.set(path,meta);
    return {path,...meta};
  }
  return {check,add,bytes,buildFiles:s=>s.files.map(([path,file])=>[path,typeof file==='string'?file:{base64:bytes(s,path).toString('base64')}])};
}
