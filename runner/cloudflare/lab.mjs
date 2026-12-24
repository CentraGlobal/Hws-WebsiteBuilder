import {applyChanges} from './edits.mjs';
import {proof,journey} from '../kit-contract.mjs';

// Only the staging entrypoint supplies this capability. No project, storage or provider input.
export async function runLab(vite,task){
  if(!vite)throw Error('Missing compiler');
  const source=new Map([
    ['package.json',JSON.stringify({private:true,scripts:{build:'vite build'},dependencies:{vite}})],
    ['public/obsolete.txt','Ancien tarif'],
    ['index.html',`<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Atelier fictif</title>
      <main><h1>Ancien titre</h1><button onclick="document.querySelector('p').hidden=false">Horaires</button><p hidden>Samedi de 10 à 16 h</p></main></html>`],
  ]);
  const edited=applyChanges(source,{revision:1,changes:[
    {op:'edit',path:'index.html',find:'Ancien titre',replace:'Atelier du samedi'},
    {op:'delete',path:'public/obsolete.txt'},
  ]},1,text=>!text.includes('Ancien titre'));
  if(edited.has('public/obsolete.txt')||!source.has('public/obsolete.txt'))throw Error('Edit failed');
  const {assets}=await task({task:'compile',files:[...edited],output:'dist'});
  if(!assets.some(([p])=>p==='index.html')||assets.some(([p])=>p==='obsolete.txt'))throw Error('Invalid export');
  const widths=[];
  for(const width of [390,1440]){
    const options=journey.parse({width,route:'/',actions:[
      {action:'text',selector:'h1',value:'Atelier du samedi'},
      {action:'hidden',selector:'p'}, {action:'click',selector:'button'},
      {action:'text',selector:'p',value:'Samedi de 10 à 16 h'},
    ]});
    const {report:r}=proof.parse(await task({task:'browser',assets,...options}));
    if(r.width!==width||r.actions!==options.actions.length||!r.changed||r.errors.length||r.overflow||r.h1!==1||r.lang!=='fr'||
      r.title!=='Atelier fictif'||!r.text.includes('Atelier du samedi')||!r.text.includes('Samedi de 10 à 16 h'))throw Error('Render failed');
    widths.push(width);
  }
  return {widths};
}
