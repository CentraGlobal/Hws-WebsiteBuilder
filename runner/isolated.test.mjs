import test from 'node:test';
import assert from 'node:assert/strict';
import {isolatedKit,validateAssets,journey} from './isolated.mjs';
const kit=await isolatedKit();
const signal=()=>AbortSignal.timeout(130000);
const react={react:kit.installed.react,'react-dom':kit.installed['react-dom']};
const fixture=(build,deps)=>['package.json',JSON.stringify({private:true,scripts:{build,prebuild:'exit 31',postinstall:'exit 32'},dependencies:deps})];
const component=`'use client'; import React from 'react'; export default function App(){const [n,set]=React.useState(0);return <main><h1>Exécution</h1><button id="test" onClick={()=>set(n+1)}>Compteur {n}</button>{n>0&&<p id="ok">Réponse interactive</p>}</main>}`;
for(const next of [false,true]) test(`${next?'Next.js':'Vite'} + React : compilation puis vraie interaction dans un second conteneur`,async()=>{
  const files=next?[fixture('next build --webpack',{...react,next:kit.installed.next}),['next.config.mjs',`export default {output:'export',experimental:{cpus:1}}`],
    ['app/layout.jsx',`export const metadata={title:'Recette Next'};export default function Layout({children}){return <html lang="fr"><body>{children}</body></html>}`],['app/page.jsx',component]]:
    [fixture('vite build',{...react,vite:kit.installed.vite}),['index.html','<!doctype html><html lang="fr"><meta name="viewport" content="width=device-width"><title>Recette Vite</title><div id="root"></div><script type="module" src="/src.jsx"></script></html>'],['src.jsx',component+`; import {createRoot} from 'react-dom/client';createRoot(document.querySelector('#root')).render(<App/>);`]];
  const {assets,bytes}=await kit.build(files,next?'out':'dist',signal());
  assert.ok(bytes>5000);
  const {report}=await kit.inspect(assets,{route:'/',width:next?1440:390,actions:[{action:'click',selector:'#test'},{action:'visible',selector:'#ok'}]},signal());
  assert.equal(report.h1,1);assert.equal(report.errors.length,0,JSON.stringify(report.errors));assert.match(report.text,/Compteur 1/);
});
test('sorties non valides, paquets hors catalogue et origine extérieure refusés',async()=>{
  assert.throws(()=>validateAssets([['../index.html','']]));
  assert.throws(()=>journey.parse({route:'//other.com/',width:390,actions:[]}));
  await assert.rejects(kit.build([fixture('exit 0',{denied:'1.0.0'})],'dist',signal()),/approved image/);
});
test('Next.js SSR : réponses dynamiques sur le même serveur, hydratation, interaction et arrêt',async()=>{
  const server=await kit.startNext([fixture('next build --webpack',{...react,next:kit.installed.next}),
    ['next.config.mjs','export default {experimental:{cpus:1}}'],['app/layout.jsx',`export default function Layout({children}){return <html lang="fr"><body>{children}</body></html>}`],
    ['app/Button.jsx',component],['app/page.jsx',`import Button from './Button';export const dynamic='force-dynamic';export default function Page(){return <><Button/><p>{Date.now()}</p></>}`]],signal());
  try {
    const one=await server.render('/');const two=await server.render('/');
    assert.match(one.bytes.toString(),/Exécution/);assert.notDeepEqual(one.bytes,two.bytes);
    const {report}=await server.inspect({width:390,route:'/',actions:[{action:'click',selector:'#test'},{action:'visible',selector:'#ok'}]},signal());
    assert.match(report.text,/Compteur 1/);
  } finally {await server.stop();}
  await assert.rejects(server.render('/'),/expiré/);
});
