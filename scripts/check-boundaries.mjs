// Validate the deployable module graph, not the private working directory.
// No credentials, project data or developer-only adapters are required.
import {isBuiltin} from 'node:module';
import {readdirSync,readFileSync} from 'node:fs';
import {posix} from 'node:path';
import ts from 'typescript';

const layers={
  'src/site':['src/site'],
  'src/app':['src/app','src/site'],
  'src/edge':['src/edge','src/site'],
  'runner/sandbox':['runner/sandbox'],
};
const violations=[];
let inspected=0;
for(const [layer,allowed] of Object.entries(layers)){
  for(const entry of readdirSync(layer,{recursive:true,withFileTypes:true})){
    if(!entry.isFile()||!/\.(?:[cm]?js|tsx?)$/.test(entry.name))continue;
    const file=posix.join(entry.parentPath.replaceAll('\\','/'),entry.name);
    if(file.includes('/node_modules/'))continue;
    inspected++;
    const source=readFileSync(file,'utf8');
    for(const {fileName:spec} of ts.preProcessFile(source,true,true).importedFiles){
      const local=spec.startsWith('.')||spec.startsWith('/');
      const path=posix.join(posix.dirname(file),spec);
      const forbidden=local
        ? spec.startsWith('/')||!allowed.some(base=>path.startsWith(base+'/'))
        : (isBuiltin(spec)&&layer!=='runner/sandbox')||(spec.startsWith('cloudflare:')&&layer!=='src/edge');
      if(forbidden)violations.push(`${file} → ${spec}`);
    }
  }
}
if(violations.length)throw Error('Imports inter-couches interdits :\n'+violations.join('\n'));
console.log(`Architecture : ${inspected} modules contrôlés (Studio, contrats, Worker et conteneur).`);
