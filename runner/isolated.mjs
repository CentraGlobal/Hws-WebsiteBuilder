import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {setTimeout as pause} from 'node:timers/promises';
import {z} from 'zod';
import {assetPath} from './sandbox/assets.mjs';

const docker=promisify(execFile);
const imageTag='hws-agent-kit:v1';
const proof=z.object({report:z.object({title:z.string().max(220),lang:z.string().max(100),description:z.string().max(360),
  canonical:z.string().max(400),h1:z.number().int().nonnegative(),overflow:z.boolean(),width:z.number().int(),path:z.string().max(300),
  text:z.string().max(3800),actions:z.number().int(),controls:z.array(z.array(z.string().max(150))).max(30),errors:z.array(z.string().max(260)).max(6)}),
  capture:z.string().max(1_800_000).startsWith('/9j/').base64()});
export const journey=z.strictObject({width:z.number().int().min(320).max(1920),route:z.string().max(320).regex(/^\/(?!\/)[^\\\u0000-\u001f]*$/),
  actions:z.array(z.strictObject({action:z.enum(['click','fill','press','select','hover','scroll','visible']),selector:z.string().min(1).max(200),value:z.string().max(500).default('')})).max(12)});

export function validateAssets(assets) {
  if(!Array.isArray(assets)||assets.length>600) throw Error('Nombre de fichiers invalide.');
  const paths=new Set();let bytes=0;
  for(const pair of assets) {
    if(!Array.isArray(pair)||pair.length!==2) throw Error('Fichier invalide.');
    const [path,body]=pair;
    if(!assetPath(path)||paths.has(path)||typeof body!=='string'||body.length>5_333_336) throw Error('Sortie non autorisée.');
    const data=Buffer.from(body,'base64');
    if(data.length>4_000_000||data.toString('base64')!==body) throw Error('Ressource invalide.');
    paths.add(path);bytes+=data.length;
  }
  if(!paths.has('index.html')||bytes>12_000_000) throw Error('Sortie manquante (index.html) ou trop volumineuse.');
  return bytes;
}

// The host never evaluates a project command. Only JSON travels across the container boundary.
// Names are generated here, never supplied by a model. No bind mounts, network or Docker socket.
let running=0;
const containerArgs=(name)=>['run','--pull=never','--rm','--init','--name',name,'--label','hws.isolated=true','--network','none',
  '--user','1000:1000','--read-only','--security-opt','no-new-privileges','--cap-drop','ALL','--memory','2g','--memory-swap','2g',
  '--cpus','2','--pids-limit','192','--ulimit','nofile=1024:1024','--shm-size','128m','--log-driver','none',
  '--tmpfs','/job:rw,exec,nosuid,nodev,size=1024m,uid=1000,gid=1000','--tmpfs','/tmp:rw,nosuid,nodev,size=192m,uid=1000,gid=1000'];
const remove=name=>docker('docker',['rm','-f',name],{timeout:5000}).catch(()=>{});
async function invoke(image,input,signal,existing) {
  signal.throwIfAborted();
  if(running>=(input.task==='render'?10:2)) throw Error('Capacité des tâches isolées atteinte.');
  running++;
  const name=`hws-job-${randomUUID()}`;
  try {
    const args=existing?['exec','-i',existing,'node','/kit/job.mjs']:[...containerArgs(name),'-i',image];
    const raw=await new Promise((resolve,reject)=>{
      const child=spawn('docker',args,{stdio:['pipe','pipe','pipe'],shell:false});
      const chunks=[];let bytes=0,error='',failed;
      function fail(reason) { if(!failed) {failed=reason;child.kill('SIGKILL');} }
      const abort=()=>fail(Error('Tâche annulée.'));
      const timer=setTimeout(()=>fail(Error('Délai maximal de la tâche atteint.')),['compile','next'].includes(input.task)?112000:input.task==='render'?9000:35000);
      signal.addEventListener('abort',abort,{once:true});
      child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>17_000_000)fail(Error('Sortie trop volumineuse.'));else chunks.push(chunk);});
      child.stderr.on('data',chunk=>{error=(error+String(chunk)).slice(-2800);});
      child.once('error',()=>fail(Error('Docker non disponible.')));
      child.stdin.on('error',()=>{});
      child.once('close',code=>{
        clearTimeout(timer);signal.removeEventListener('abort',abort);
        if(failed) reject(failed);
        else if(code!==0) reject(Error(code===125?'Environnement Docker indisponible.':error||`Arrêt du conteneur (${code}).`));
        else resolve(Buffer.concat(chunks).toString('utf8'));
      });
      child.stdin.end(JSON.stringify(input));
    });
    try {return JSON.parse(raw);} catch {throw Error('La sortie de la tâche est illisible.');}
  } finally {
    if(!existing) await remove(name);
    running--;
  }
}

let servers=0;
async function nextServer(image,files,signal) {
  if(servers>=2) throw Error('Limite de deux serveurs privés atteinte.');
  servers++;
  const name=`hws-next-${randomUUID()}`;
  const expires=Date.now()+600000;
  let closed=false;
  async function stop(){if(!closed){closed=true;clearTimeout(timer);servers--;await remove(name);}}
  const timer=setTimeout(()=>void stop(),600000);timer.unref();
  const render=async route=>{
    if(closed || Date.now()>=expires) throw Error('Serveur expiré.');
    const result=await invoke(image,{task:'render',route},AbortSignal.timeout(9000),name);
    if(result.status!==200) return null;
    const {type,body}=z.object({type:z.string().regex(/^(?:text\/(?:html|plain|javascript|css|x-component)|application\/(?:json|javascript|xml)|font\/woff2?|image\/(?:webp|svg\+xml|jpeg|avif|png|gif|x-icon))$/),body:z.string().max(5333336).base64()}).parse(result);
    return {type,bytes:Buffer.from(body,'base64')};
  };
  try {
    // No exposed port. Only a fixed GET relay inside this network namespace can reach the server.
    await docker('docker',[...containerArgs(name),'-d','--entrypoint','sleep',image,'600'],{timeout:12000});
    await invoke(image,{task:'next',files},signal,name);
    await docker('docker',['exec','-d',name,'node','/kit/node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','3000'],{timeout:5500});
    for(let tries=0;tries<16;tries++) {
      signal.throwIfAborted();
      if(await render('/').catch(()=>null)) return {expires,stop,render,inspect:async(options,abort)=>proof.parse(await invoke(image,{task:'browser',server:true,...journey.parse(options)},abort,name))};
      await pause(300);
    }
    throw Error('Le serveur Next.js ne répond pas sur /.');
  } catch(error) { await stop();throw error; }
}

export async function isolatedKit() {
  const image=(await docker('docker',['image','inspect','--format','{{.Id}}',imageTag],{timeout:4500})).stdout.trim();
  if(!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('Image non identifiée.');
  const {installed}=await invoke(image,{task:'catalog'},AbortSignal.timeout(10000));
  return {image,installed,research:({url,width,actions,resources},signal)=>invoke(image,{task:'research',url,width,actions,resources},signal),
    startNext:(files,signal)=>nextServer(image,files,signal),
    async build(files,output,signal) {
      const {assets}=await invoke(image,{task:'compile',files,output},signal);
      const bytes=validateAssets(assets);return {assets,bytes};
    },
    async inspect(assets,options,signal) {
      const data=await invoke(image,{task:'browser',assets,...journey.parse(options)},signal);
      return proof.parse(data);
    },
  };
}
