import {createHash,sign} from 'node:crypto';
import {workspacePath} from '../src/site/automation.ts';

const org='CentraGlobal';
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const requireSafe=value=>{if(!value)throw Error('Repository safety check failed');};
const sha=value=>{requireSafe(/^[a-f0-9]{40}$/.test(value));return value;};

// Only the provisioner gets an installation-wide administration token. The
// writer receives a short-lived token restricted to one immutable repository ID.
export function githubApp({appId,installationId,privateKey}) {
  requireSafe(/^\d+$/.test(appId)&&/^\d+$/.test(installationId)&&privateKey);
  async function request(token,path,method='GET',body) {
    const response=await fetch('https://api.github.com'+path,{
      method,redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Authorization:`Bearer ${token}`,Accept:'application/vnd.github+json','User-Agent':'HWS-Builder','Content-Type':'application/json'},
      body:JSON.stringify(body),
    });
    if(!response.ok){await response.body?.cancel();throw Error('Repository service unavailable');}
    return response.json();
  }
  return async id=>{
    const now=Math.floor(Date.now()/1000);
    const payload=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iat:now-60,exp:now+480,iss:appId});
    const jwt=payload+'.'+sign('RSA-SHA256',Buffer.from(payload),privateKey).toString('base64url');
    const options=id?{repository_ids:[id],permissions:{contents:'write'}}:{permissions:{administration:'write',organization_administration:'read'}};
    const {token}=await request(jwt,`/app/installations/${installationId}/access_tokens`,'POST',options);
    requireSafe(token);
    return request.bind(null,token);
  };
}

// Explicit tree allowlist: never serialize session state, prompts, capabilities,
// proofs or private guides. Reject the entire revision on a suspicious path.
function exportable(files,allowed) {
  for(const [path,value] of files) {
    requireSafe(workspacePath(path)&&allowed(path,true)&&!/(^|\/)(?:\.github|\.cloudflare|\.gitmodules|\.local|secrets?|credentials?|agent-profiles|logs?)(?:\.|\/|$)|\.(?:sqlite|log|db|pfx)$/i.test(path));
    if(typeof value==='string')requireSafe(allowed(value,true)&&!/(?:-----BEGIN [^\n]*PRIVATE KEY|github_pat_|gh[pousr]_[\w]{20}|__hws_preview\/|[a-f0-9]{48}\.localhost|\/p\/[a-f0-9-]{36}\/[a-f0-9]{32}|(?:password|api[_-]?key|access[_-]?token|secret)\s*['"]?\s*[:=]\s*['"][^'"\s]{8})/i.test(value));
    else requireSafe(typeof value?.base64==='string'&&/\.(?:webp|png|jpe?g)$/i.test(path));
  }
}

export function siteRepositories(db,{authorize,read,canEdit}) {
  db.exec(`CREATE TABLE IF NOT EXISTS site_repos (
    scope TEXT,project TEXT,organization TEXT,name TEXT UNIQUE,repo INTEGER UNIQUE,branch TEXT,head TEXT,
    pending TEXT,pending_version INTEGER,synced INTEGER DEFAULT -1, retry INTEGER DEFAULT 0,
    PRIMARY KEY(scope,project))`);
  // Older rows have no verified destination. Never retarget them, even if
  // creation was still pending when the configured organization changed.
  if(!db.prepare('PRAGMA table_info(site_repos)').all().some(column=>column.name==='organization')){
    db.exec('ALTER TABLE site_repos ADD COLUMN organization TEXT');
  }
  const lookup=db.prepare('SELECT * FROM site_repos WHERE scope=? AND project=?');
  const register=db.prepare('INSERT INTO site_repos(scope,project,organization,name) VALUES(?,?,?,?)');
  function create(s) {
    const suffix=createHash('sha256').update(`${s.scope}:${s.id}`).digest('hex').slice(0,24);
    register.run(s.scope,s.id,org,'hws-site-'+suffix);
  }
  function status(s) {
    const row=lookup.get(s.scope,s.id);
    if(!row)return;
    return !authorize||row.organization!==org?'blocked':row.synced===s.version?'synced':row.retry?'retrying':'pending';
  }
  async function sync(row) {
    const {scope,project,name}=row;
    const put=(columns,...values)=>db.prepare(`UPDATE site_repos SET ${columns} WHERE scope=? AND project=?`).run(...values,scope,project);
    requireSafe(await canEdit(scope,project));
    const admin=await authorize();
    const policy=await admin(`/orgs/${org}`);
    requireSafe(policy.login===org&&policy.default_repository_permission==='none');
    const validate=repo=>requireSafe(repo.private===true&&repo.visibility==='private'&&repo.full_name===`${org}/${name}`&&Number.isSafeInteger(repo.id)&&repo.id>0);
    if(!row.repo) {
      // A collision, including a lost creation response, never authorizes adoption.
      const repo=await admin(`/orgs/${org}/repos`,'POST',{name,private:true,auto_init:true,has_wiki:false,has_projects:false,has_issues:false});
      validate(repo);requireSafe(/^[\w.-]+$/.test(repo.default_branch));
      row.repo=repo.id;row.branch=repo.default_branch;
      put('repo=?,branch=?',row.repo,row.branch);
      // Provision immediately, even during a long first turn. Content can only
      // leave the runtime in a later pass, once the workspace is idle.
      return;
    }
    const api=await authorize(row.repo),base=`/repos/${org}/${name}`;
    const repo=await api(base);validate(repo);requireSafe(repo.id===row.repo&&repo.default_branch===row.branch);
    const git=(path,body,method=body?'POST':'GET')=>api(`${base}/git/${path}`,method,body);
    const ref=async()=>sha((await git('ref/heads/'+row.branch)).object.sha);
    let current=await ref();
    if(row.pending) {
      if(current!==row.pending) {
        requireSafe(current===row.head&&await canEdit(scope,project));
        await git('refs/heads/'+row.branch,{sha:row.pending,force:false},'PATCH');
        current=await ref();
      }
      requireSafe(current===row.pending);
      put('head=?,synced=pending_version,pending=NULL,pending_version=NULL,retry=0',current);return;
    }
    if(!row.head)put('head=?',current);
    else requireSafe(current===row.head);
    const {files,version,allowed}=read(scope,project);
    if(!files.length){put('synced=?,retry=0',version);return;}
    exportable(files,allowed);
    const tree=[];
    for(const [path,file] of files) {
      const item={path,mode:'100644',type:'blob'};
      if(typeof file==='string')item.content=file;
      else item.sha=sha((await git('blobs',{content:file.base64,encoding:'base64'})).sha);
      tree.push(item);
    }
    const root=sha((await git('trees',{tree})).sha);
    const commit=sha((await git('commits',{tree:root,parents:[current],message:`Site · R${version}`})).sha);
    put('pending=?,pending_version=?,retry=0',commit,version);
  }
  // The working copy itself is the durable outbox. Coalesce intermediate
  // writes of a running job and retry ambiguous ref updates by reading HEAD.
  const next=db.prepare(`SELECT r.* FROM site_repos r JOIN session_views v ON v.id=r.project AND v.scope=r.scope
    WHERE r.organization=? AND r.retry<=? AND (r.repo IS NULL OR json_extract(v.view,'$.state')!='running') AND r.synced<json_extract(v.view,'$.version')
    ORDER BY r.retry,r.rowid LIMIT 1`);
  let running;
  function tick() {
    if(!authorize||running)return running;
    const row=next.get(org,Date.now());if(!row)return;
    running=sync(row).catch(()=>{
      db.prepare('UPDATE site_repos SET retry=? WHERE scope=? AND project=?').run(Date.now()+60000,row.scope,row.project);
    }).finally(()=>{running=undefined;});
    return running;
  }
  const timer=authorize?setInterval(tick,1500).unref():undefined;
  return {create,status,tick,close(){clearInterval(timer);return running;}};
}
