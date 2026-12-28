import {createHash,sign} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {workspacePath} from '../src/site/automation.ts';

const org='HWS-Development';
export const siteOrganizationId=225894232;
// Public identifiers of the dedicated, repository-scoped installation. Only
// the signing key is a secret; an old installation must never be used instead.
const publisherApp='6432351';
const publisherInstallation='198521769';
const isPublisher=(appId=publisherApp,installationId=publisherInstallation)=>
  appId===publisherApp&&installationId===publisherInstallation;
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const requireSafe=value=>{if(!value)throw Error('Repository safety check failed');};
const sha=value=>{requireSafe(/^[a-f0-9]{40}$/.test(value));return value;};
const siteName=(scope,project)=>'hws-site-'+createHash('sha256').update(`${scope}:${project}`).digest('hex').slice(0,24);
// HWS-Development members inherit Write. Customers publish via the server's
// GitHub App and never need membership or credentials of their own.
const checkOrganization=policy=>requireSafe(policy.id===siteOrganizationId&&policy.login===org&&policy.default_repository_permission==='write');
const checkRepository=(repo,name)=>requireSafe(repo.private===true&&repo.visibility==='private'&&repo.full_name===`${org}/${name}`&&
  repo.owner?.id===siteOrganizationId&&Number.isSafeInteger(repo.id)&&repo.id>0&&!repo.archived&&!repo.fork&&/^[\w-]+$/.test(repo.default_branch));
const matchesDestination=(record,name)=>record.organization===org&&record.organizationId===siteOrganizationId&&record.name===name;

// Only a server-designated HWS demo may opt in after creation. This does not
// authorize a push: the Studio must independently confirm the owner, the
// deployment operation and the exact selected release before each write.
export function repositoryEligibility(env,site,record){
  if(env.HWS_REPO_SYNC!=='1')return;
  if(record&&!matchesDestination(record,siteName(site.scope,site.id)))return 'blocked';
  if(site.repositoryEligible&&site.repositoryOrganizationId!==siteOrganizationId)return 'blocked';
  const designated=typeof site.id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(site.id)&&env.HWS_DEMO_PROJECT===site.id;
  if(!site.repositoryEligible&&!designated)return;
  return isPublisher(env.HWS_GITHUB_APP_ID,env.HWS_GITHUB_INSTALLATION_ID)&&!!env.HWS_GITHUB_APP_KEY?'eligible':'blocked';
}

// Only the provisioner gets an installation-wide administration token. The
// writer receives a short-lived token restricted to one immutable repository ID.
export function githubApp({appId=publisherApp,installationId=publisherInstallation,privateKey}) {
  requireSafe(isPublisher(appId,installationId)&&privateKey);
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
    const installation=await request(jwt,`/app/installations/${installationId}`);
    requireSafe(installation.id===Number(installationId)&&installation.app_id===Number(appId)&&
      installation.target_type==='Organization'&&installation.account?.id===siteOrganizationId&&
      installation.account.login===org&&!installation.suspended_at&&installation.repository_selection==='selected'&&
      installation.permissions?.administration==='write'&&installation.permissions.contents==='write'&&
      installation.permissions.organization_administration==='read');
    if(id!==undefined)requireSafe(Number.isSafeInteger(id)&&id>0&&id!==1515125225);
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
    else requireSafe(typeof value?.base64==='string'&&/\.(?:webp|png|jpe?g|webm|mp4|woff2?|ttf)$/i.test(path));
  }
}

// One bounded step per publication alarm. Only the operator's integration can
// create the association. Never look up an unknown repository by name.
export async function pushSiteSnapshot({scope,project,rid,revision,files,allowed,authorize,guard,store}) {
  const name=siteName(scope,project);
  const base=`/repos/${org}/${name}`;
  const record=store.get('publication-repository')??{name,organization:org,organizationId:siteOrganizationId};
  const save=()=>store.put('publication-repository',record);
  requireSafe(matchesDestination(record,name)&&files.length>0&&await guard());
  exportable(files,allowed);
  const admin=await authorize();
  const policy=await admin(`/orgs/${org}`);
  checkOrganization(policy);
  if(!record.id){
    requireSafe(await guard());
    // If the create response is lost, require operator reconciliation. Never
    // issue a second creation or attach a repository found by its name.
    requireSafe(!record.creating);record.creating=true;save();
    const repo=await admin(`/orgs/${org}/repos`,'POST',{name,private:true,auto_init:true,has_wiki:false,has_projects:false,has_issues:false});
    checkRepository(repo,name);
    record.id=repo.id;record.branch=repo.default_branch;delete record.creating;save();
  }
  const api=await authorize(record.id);
  const repo=await api(base);checkRepository(repo,name);
  requireSafe(repo.id===record.id&&repo.default_branch===record.branch);
  const git=(path,body,method=body?'POST':'GET')=>api(`${base}/git/${path}`,method,body);
  const ref=async()=>sha((await git('ref/heads/'+record.branch)).object.sha);
  const current=await ref();
  if(!record.head){
    const initial=await git('commits/'+current);
    requireSafe(initial.parents?.length===0&&initial.sha===current);
    const root=await git('trees/'+sha(initial.tree.sha));
    requireSafe(!root.truncated&&root.tree.length===1&&root.tree[0].path==='README.md'&&root.tree[0].type==='blob');
    record.head=current;save();
  }
  // Reconcile a lost PATCH response before accepting any later revision.
  if(record.pending&&current===record.pending.sha){
    record.head=current;record.synced=record.pending.rid;delete record.pending;save();
  }
  requireSafe(current===record.head);
  if(record.synced===rid){delete record.pending;delete record.upload;save();return {done:true};}
  if(record.pending?.rid!==rid){
    if(record.upload?.rid!==rid)record.upload={rid,blobs:[]};
    const blobs=record.upload.blobs;
    const media=files.filter(([,file])=>typeof file!=='string');
    for(const [,file] of media.slice(blobs.length,blobs.length+6)){
      requireSafe(await guard());
      blobs.push(sha((await git('blobs',{content:file.base64,encoding:'base64'})).sha));save();
    }
    if(blobs.length<media.length)return {done:false};
    let i=0;
    const tree=files.map(([path,file])=>({path,mode:'100644',type:'blob',...(typeof file==='string'?{content:file}:{sha:blobs[i++]})}));
    requireSafe(await guard());
    const root=sha((await git('trees',{tree})).sha);
    const commit=sha((await git('commits',{tree:root,parents:[current],message:`Site · R${revision} · ${rid}`})).sha);
    record.pending={rid,sha:commit};delete record.upload;save();
  }
  requireSafe(await ref()===current&&await guard());
  await git('refs/heads/'+record.branch,{sha:record.pending.sha,force:false},'PATCH');
  requireSafe(await ref()===record.pending.sha);
  record.head=record.pending.sha;record.synced=rid;delete record.pending;save();
  return {done:true};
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
    register.run(s.scope,s.id,org,siteName(s.scope,s.id));
  }
  function status(s) {
    const row=lookup.get(s.scope,s.id);
    if(!row)return;
    return !authorize||row.organization!==org?'blocked':row.synced===s.version?'synced':row.retry?'retrying':'pending';
  }
  async function sync(row) {
    const {scope,project,name}=row;
    const put=(columns,...values)=>db.prepare(`UPDATE site_repos SET ${columns} WHERE scope=? AND project=?`).run(...values,scope,project);
    requireSafe(name===siteName(scope,project)&&await canEdit(scope,project));
    const admin=await authorize();
    const policy=await admin(`/orgs/${org}`);
    checkOrganization(policy);
    if(!row.repo) {
      // A collision, including a lost creation response, never authorizes adoption.
      const repo=await admin(`/orgs/${org}/repos`,'POST',{name,private:true,auto_init:true,has_wiki:false,has_projects:false,has_issues:false});
      checkRepository(repo,name);
      row.repo=repo.id;row.branch=repo.default_branch;
      put('repo=?,branch=?',row.repo,row.branch);
      // Provision immediately, even during a long first turn. Content can only
      // leave the runtime in a later pass, once the workspace is idle.
      return;
    }
    const api=await authorize(row.repo),base=`/repos/${org}/${name}`;
    const repo=await api(base);checkRepository(repo,name);requireSafe(repo.id===row.repo&&repo.default_branch===row.branch);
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
