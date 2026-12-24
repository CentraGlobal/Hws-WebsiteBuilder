// Personal interactive development only. No HTTP listener, project prompts or Worker bindings.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const home=join(root,'.wrangler','codex-private');
const cli=join(home,'node_modules','.bin','codex');
const config=['--strict-config','-c','forced_login_method="chatgpt"','-c','model_provider="openai"'];

export function localEnv(source){
  const names=['HOME','PATH','USER','LANG','LC_ALL','TERM','COLORTERM','TMPDIR','SHELL'];
  return {...Object.fromEntries(names.filter(k=>source[k]).map(k=>[k,source[k]])),CODEX_HOME:home};
}

export function proPlan(account){
  if(account?.type!=='chatgpt'||!['pro','prolite'].includes(account.planType))throw Error('Connexion ChatGPT Pro requise pour ce profil.');
  return account.planType;
}

async function checkAccount(env){
  const child=spawn(cli,['app-server','--stdio','--forced-login-method','chatgpt',...config],{
    cwd:root,env,stdio:['pipe','pipe','ignore'],timeout:15000,
  });
  const send=data=>child.stdin.write(JSON.stringify(data)+'\n');
  child.stdin.on('error',()=>child.kill());
  try{
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    send({id:1,method:'initialize',params:{clientInfo:{name:'hws_local_dev',version:'1.0.0'}}});
    for await(const line of createInterface({input:child.stdout})){
      const message=JSON.parse(line);
      if(message.id===1&&!message.error){
        send({method:'initialized'});
        send({id:2,method:'account/read',params:{refreshToken:false}});
      }
      if(message.id===2)return proPlan(message.result?.account);
    }
    throw Error('Account check incomplete');
  }finally{child.stdin.end();child.kill();}
}

async function main(args){
  if(args.length&&!(args.length===1&&args[0]==='--status'))throw Error('Unsupported option');
  const env=localEnv(process.env);
  const plan=await checkAccount(env);
  console.log(`HWS · Codex connecté via ChatGPT (${plan}).`);
  if(args[0]==='--status')return;
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Terminal required');
  const child=spawn(cli,[...config,'--no-daemon','--cd',root,'--sandbox','workspace-write','--ask-for-approval','on-request'],{cwd:root,env,stdio:'inherit'});
  process.exitCode=await new Promise((resolve,reject)=>{
    child.once('error',reject);child.once('exit',code=>resolve(code??1));
  });
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main(process.argv.slice(2)).catch(()=>{
    console.error('Démarrage refusé. Vérifiez le terminal interactif et le profil local avec npm run codex:status.');
    process.exitCode=1;
  });
}
