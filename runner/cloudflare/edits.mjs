import {z} from 'zod';
import {workspacePath} from '../../src/site/automation.ts';
import {mime} from '../sandbox/assets.mjs';
import {ReferenceFailure} from './reference.mjs';

const path=z.string().min(1).max(380);
const change=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('edit'),path,find:z.string().min(1).max(40000),replace:z.string().max(90000)}),
  z.strictObject({op:z.literal('move'),path,to:path}),
  z.strictObject({op:z.literal('delete'),path}),
]);
const patch=z.strictObject({revision:z.int().nonnegative(),changes:z.array(change).min(1).max(40)});
export const editTools=[
  ['search_code','Literal search in all project text files. Search a filename or route to locate dependencies. Offset starts at 0.',{query:{type:'string',minLength:1,maxLength:300},offset:{type:'integer',minimum:0,maximum:2000000}}],
  ['apply_changes','Atomic edits at the current revision. edit replaces one unique literal. move renames a file. delete removes one draft file only. Include edits to imports, links and translations in the same batch. Replace media by importing a temporary file then deleting the old file and moving the new one.',z.toJSONSchema(patch).properties],
];
export function searchCode(files,{query,offset}){
  let count=0;
  const matches=[];
  for(const [path,text] of files){
    if(typeof text!=='string')continue;
    let line=1,from=0;
    for(let at=text.indexOf(query);at>=0;at=text.indexOf(query,at+query.length)){
      if(count++<offset)continue;
      if(matches.length===40)return {matches,next:count-1};
      for(;from<at;from++)if(text[from]==='\n')line++;
      matches.push({path,line,excerpt:text.slice(Math.max(at-80,0),at+query.length+80)});
    }
  }
  return {matches,next:null};
}
const reject=message=>{throw new ReferenceFailure(message);};
function safe(path){
  if(!workspacePath(path)||/[?#]/.test(path)||path.split('/').some(x=>x.startsWith('.')))reject('Use a project-relative file path.');
}
export function applyChanges(files,input,revision,check){
  const batch=patch.parse(input);
  if(batch.revision!==revision)reject(`Stale revision. Read the current files at revision ${revision}.`);
  const next=new Map(files);
  for(const c of batch.changes){
    safe(c.path);
    if(!next.has(c.path))reject(`Missing source: ${c.path}`);
    const old=next.get(c.path);
    if(c.op==='edit'){
      if(typeof old!=='string'||!old.includes(c.find)||old.indexOf(c.find)!==old.lastIndexOf(c.find))reject('Expected exactly one matching passage. Read the file and include more surrounding text.');
      const value=old.replace(c.find,()=>c.replace);
      if(value.length>90000||value.includes('\0')||!check(value,true))reject('Invalid resulting file.');
      next.set(c.path,value);
    }else{
      if(c.path==='package.json')reject('Keep the project build manifest.');
      if(c.op==='move'){
        safe(c.to);
        if(next.has(c.to)||mime(c.to)!==mime(c.path)||typeof old==='object'&&!mime(c.to))reject('Use an unused destination with the same file type.');
        next.set(c.to,old);
      }
      next.delete(c.path);
    }
  }
  if(!next.size)reject('Empty project.');
  for(const name of next.keys()){
    for(let i=name.indexOf('/');i>=0;i=name.indexOf('/',i+1)){
      if(next.has(name.slice(0,i)))reject('A file cannot also be a directory.');
    }
  }
  if(files.size===next.size&&[...files].every(([p,v])=>next.get(p)===v))reject('No changes were made.');
  return next;
}
