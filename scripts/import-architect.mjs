import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {guideNames,knowledge,privateBundlePath} from '../runner/profiles.mjs';

const root=process.argv[2]?resolve(process.argv[2]):join(homedir(),'.config','opencode');
const skill=join(root,'skills','website-creation-launch');
const files={};
for(const name of guideNames) {
  const path=name==='hws-web-architect.md'?join(root,'agents',name):join(skill,name);
  try {files[name]=await readFile(path,'utf8');}
  catch(error) {
    if(error.code!=='ENOENT'||name!=='website-creation-launch.md') throw error;
    files[name]=await readFile(fileURLToPath(new URL('../runner/website-creation-launch.md',import.meta.url)),'utf8');
    console.log('Complément de lancement : version fournie par le service HWS.');
  }
}
const bundle=knowledge(files);
await mkdir(dirname(privateBundlePath),{recursive:true,mode:0o700});
const staging=privateBundlePath+'.'+randomUUID();
await writeFile(staging,JSON.stringify(bundle),{mode:0o600,flag:'wx'});
await rename(staging,privateBundlePath);
console.log('Profil privé HWS prêt :',guideNames.length,'documents ·',bundle.version.slice(0,12));
