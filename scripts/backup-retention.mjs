// Read-only inventory. A corrupted point, an old key or a legal hold must never
// become an instruction for the application to delete a customer's history.
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {owner,point} from '../runner/cloudflare/backup-format.mjs';
import {readKey,verifyProject} from './restore-project.mjs';

const day=86400000;
export function retention(points,now){
  const groups=new Set();
  return [...points].sort((a,b)=>b.at-a.at).map((p,i)=>{
    const date=new Date(p.at),age=now-p.at;
    const group=age<2*day?'recent':age<30*day?`day:${Math.floor(p.at/day)}`:
      age<92*day?`week:${Math.floor((p.at/day+3)/7)}`:age<366*day?`month:${date.toISOString().slice(0,7)}`:null;
    const keep=i<2||group==='recent'||(group!==null&&!groups.has(group));
    groups.add(group);
    return {...p,action:keep?'keep':'review'};
  });
}
export async function inventory(root,secret,expected,now=Date.now()){
  const {scope,id}=owner.parse(expected),verified=[],unverified=[];
  for(const entry of await readdir(join(root,'v1',scope,id),{withFileTypes:true})){
    const snapshot=entry.name;
    if(!entry.isDirectory()||!point.safeParse({scope,id,snapshot}).success)continue;
    try{
      const report=await verifyProject(root,secret,{scope,id,snapshot});
      if(report.at>now)throw Error();
      verified.push({snapshot,...report});
    }catch{unverified.push(snapshot);}
  }
  return {verified:retention(verified,now),unverified};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const [root,scope,id]=process.argv.slice(2);
    const report=await inventory(root,await readKey(),{scope,id});
    console.log(JSON.stringify(report));
    if(!report.verified.length||report.unverified.length)process.exitCode=1;
  }catch{console.error('Vérification des sauvegardes impossible.');process.exitCode=1;}
}
