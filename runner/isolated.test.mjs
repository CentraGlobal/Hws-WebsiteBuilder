import test from 'node:test';
import assert from 'node:assert/strict';
import {isolatedKit,validateAssets,journey} from './isolated.mjs';
import {browsePublicPage} from './public-page.mjs';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {samplePage} from './cloudflare/consent-fixture.mjs';
import {runLab} from './cloudflare/lab.mjs';
const kit=await isolatedKit();
const signal=()=>AbortSignal.timeout(130000);
test('Laboratoire staging : export réel et interactions sans fournisseur',async()=>{
  const result=await runLab(kit.installed.vite,async({task,files,output,assets,...options})=>{
    if(task==='compile')return kit.build(files,output,signal());
    assert.equal(task,'browser');
    return kit.inspect(assets,options,signal());
  });
  assert.deepEqual(result,{widths:[390,1440]});
});
test('Contrôle réel : consentement entre deux langues, petit écran, débordement, chevauchements, espaces et liens',async()=>{
  const source=samplePage('<html lang="fr"><title>Riad</title><h1>Accueil</h1><a href="/en/">English</a></html>');
  const other=samplePage('<html lang="en"><title>Riad</title><h1>Home</h1><a href="/">Français</a></html>',true);
  const files=html=>[['index.html',Buffer.from(html).toString('base64')],['en/index.html',Buffer.from(other).toString('base64')]];
  const audit=(html,width)=>kit.inspect(files(html),{route:'/',width,actions:[]},signal(),{routes:['/en/'],consent:true});
  for(const width of [390,1440]){
    const {report}=await audit(source,width);
    assert.deepEqual(report.views.flatMap(v=>v.issues),[]);
    assert.ok(report.views.some(v=>v.lang==='en'));
    assert.deepEqual(report.views.filter(v=>v.path==='/').map(v=>v.width).sort((a,b)=>a-b),width===390?[320,375,390,430,768]:[1024,1366,1440,1920]);
  }
  const broken=source.replace('apply(false,false)','apply(true,true)').replace('<h1>',`<script>fetch('https://www.google-analytics.com/collect',{mode:'no-cors'})</script><style>@media(max-width:330px){.wide{width:480px}}.over{position:absolute;left:0;top:5px}</style><section class="wide">1</section><section style="margin-top:500px">2</section><button class="over">Un</button><button class="over">Deux</button><a href="/absent">Lien</a><h1>`);
  const {report}=await audit(broken,390);
  assert.match(report.views[0].issues.join(),/Consent check failed/);
  assert.match(report.views[0].issues.join(),/Tracking before consent/);
  assert.match(report.views[0].issues.join(),/Missing internal destination/);
  assert.match(report.views[0].warnings.join(),/Overlapping controls/);
  assert.match(report.views[0].warnings.join(),/Gap 500px/);
  assert.ok(report.views.find(v=>v.width===320).issues.some(i=>i.includes('overflow')));
  assert.equal(report.overflow,false);
});
test('Un bouton sans effet ne produit pas de preuve de parcours',async()=>{
  const assets=[['index.html',Buffer.from('<h1>Riad</h1><button id="noop">Voir</button><button id="open" onclick="document.querySelector(\'h1\').textContent=\'Tarifs\'">Tarifs</button>').toString('base64')]];
  const run=(selector,value)=>kit.inspect(assets,{width:1440,route:'/',actions:[{action:'click',selector},{action:'text',selector:'h1',value}]},signal());
  assert.equal((await run('#noop','Riad')).report.changed,false);
  assert.equal((await run('#open','Tarifs')).report.changed,true);
  await assert.rejects(run('#noop','Tarifs'),/Text assertion failed/);
});
test('site de recette indépendant : hydratation, ouverture du menu au toucher, styles et découverte des liens',async()=>{
  const requests=[];
  const read=async url=>{
    requests.push(url);
    if(url.endsWith('.png'))return pixel;
    const sheet=url.endsWith('.css'),script=url.endsWith('.js');
    const text=sheet?'h1{font-size:38px;color:#312369}':script?`document.body.innerHTML='<h1>Éditions du vent</h1><p>Un catalogue de livres illustrés à découvrir dans notre librairie de démonstration.</p><img src="https://cdn.example.org/cover.png" alt="Livre"><button id="open">Explorer</button>';document.querySelector('button').onclick=()=>document.body.insertAdjacentHTML('beforeend','<nav><a href="/catalogue">Catalogue</a></nav>');fetch('https://other.example.org/private').catch(()=>{})`:
      '<!doctype html><html lang="fr"><head><title>Recette</title><link rel="stylesheet" href="https://cdn.example.org/test.css"><script defer src="https://cdn.example.org/test.js"></script><script src="https://127.0.0.1/blocked.js"></script></head><body></body></html>';
    return {type:sheet?'text/css':script?'text/javascript':'text/html',data:Buffer.from(text).toString('base64')};
  };
  let capture;
  const r=JSON.parse(await browsePublicPage('https://example.org/',{width:390,actions:[{action:'click',selector:'#open'}]},signal(),kit,read,data=>capture=data));
  assert.ok(capture?.startsWith('/9j/'));assert.ok(!JSON.stringify(r).includes(capture));
  assert.ok(r.rendered);assert.equal(r.actions,1);assert.equal(r.headings[0],'Éditions du vent');
  assert.equal(r.links[0].url,'https://example.org/catalogue');assert.equal(r.styles.find(el=>el.tag==='H1').size,'38px');
  assert.equal(r.images[0].width,1);
  assert.deepEqual(requests.sort(),['https://example.org/','https://cdn.example.org/test.css','https://cdn.example.org/test.js','https://cdn.example.org/cover.png'].sort());
});
const react={react:kit.installed.react,'react-dom':kit.installed['react-dom']};
const pixel={type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='};
test('images : refus des octets invalides ou du type falsifié',async()=>{
  await assert.rejects(kit.image({...pixel,data:Buffer.from('not an image').toString('base64')},'webp',signal()));
  await assert.rejects(kit.image({...pixel,type:'image/jpeg'},'webp',signal()));
  const script='<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>';
  await assert.rejects(kit.image({data:Buffer.from(script).toString('base64'),type:'image/svg+xml'},'webp',signal()));
});
const fixture=(build,deps)=>['package.json',JSON.stringify({private:true,scripts:{build,prebuild:'exit 31',postinstall:'exit 32'},dependencies:deps})];
test('MP4 : recompression hors ligne puis décodage dans le navigateur du projet',async()=>{
  const clip=execFileSync('docker',['run','--rm','--pull=never','--network','none','--entrypoint','ffmpeg','hws-agent-kit:v1',
    '-v','error','-f','lavfi','-i','testsrc2=size=640x360:rate=24','-t','9','-c:v','libx264','-threads','2','-preset','ultrafast','-crf','0',
    '-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{maxBuffer:15000000,timeout:25000});
  assert.ok(clip.length>4000000&&clip.length<=12000000,`Fixture size: ${clip.length}`);
  const {data}=await kit.video({type:'video/mp4',data:clip.toString('base64'),maxBytes:2000000},signal());
  assert.ok(Buffer.from(data,'base64').length<=2000000);
  const html=Buffer.from('<h1>Rivage</h1><video muted width="320" height="180" src="/intro.mp4"></video>').toString('base64');
  const {report}=await kit.inspect([['index.html',html],['intro.mp4',data]],{width:390,route:'/',actions:[]},signal());
  assert.equal(report.images.videos,1);assert.equal(report.images.failedVideos,0);
});
test('Vite : police WOFF2 et vidéo WebM réelles dans Chromium hors ligne',async()=>{
  const browser=await chromium.launch({timeout:10000});
  let video;
  try{
    const page=await browser.newPage();
    video=await page.evaluate(async()=>{
      const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;
      const ctx=canvas.getContext('2d'),recorder=new MediaRecorder(canvas.captureStream(10),{mimeType:'video/webm;codecs=vp8'});
      const blob=new Promise((resolve,reject)=>{recorder.ondataavailable=e=>resolve(e.data);recorder.onerror=reject;setTimeout(()=>reject(Error('Capture timeout')),5000);});
      recorder.start();
      for(const color of ['red','blue','green']){ctx.fillStyle=color;ctx.fillRect(0,0,320,180);await new Promise(r=>setTimeout(r,130));}
      recorder.stop();return btoa(String.fromCharCode(...new Uint8Array(await (await blob).arrayBuffer())));
    });
  }finally{await browser.close();}
  const font=await readFile(new URL('../node_modules/@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2',import.meta.url),'base64');
  const files=[fixture('vite build',{vite:kit.installed.vite}),['public/title.woff2',{base64:font}],['public/intro.webm',{base64:video}],
    ['index.html','<style>@font-face{font-family:Test;src:url(/title.woff2)}h1{font-family:Test}</style><h1>Test</h1><video muted width="320" height="180" src="/intro.webm"></video>']];
  const {assets}=await kit.build(files,'dist',signal());
  const {report}=await kit.inspect(assets,{route:'/',width:1440,actions:[]},signal());
  assert.equal(report.images.videos,1);assert.equal(report.images.failedVideos,0);assert.equal(report.images.failedFonts,0);
  assert.deepEqual(report.errors,[]);
});
test('Vite : une feuille importée absente remonte sa cause, pas la pile interne',async()=>{
  const files=[fixture('vite build',{vite:kit.installed.vite}),['index.html','<link rel="stylesheet" href="/base.css">'],['base.css','@import "./absente.css";']];
  await assert.rejects(kit.build(files,'dist',signal()),error=>{
    assert.match(error.message,/absente\.css/);assert.doesNotMatch(error.message,/at async|loadImportContent/);return true;
  });
});
const component=`'use client'; import React from 'react'; export default function App(){const [n,set]=React.useState(0);return <main><h1>Exécution</h1><button id="test" onClick={()=>set(n+1)}>Compteur {n}</button>{n>0&&<p id="ok">Réponse interactive</p>}</main>}`;
for(const next of [false,true]) test(`${next?'Next.js':'Vite'} + React : compilation puis vraie interaction dans un second conteneur`,async()=>{
  const files=next?[fixture('next build --webpack',{...react,next:kit.installed.next}),['next.config.mjs',`export default {output:'export',experimental:{cpus:1}}`],
    ['app/layout.jsx',`export const metadata={title:'Recette Next'};export default function Layout({children}){return <html lang="fr"><body>{children}</body></html>}`],['app/page.jsx',component]]:
    [fixture('vite build',{...react,vite:kit.installed.vite}),['index.html','<!doctype html><html lang="fr"><meta name="viewport" content="width=device-width"><title>Recette Vite</title><div id="root"></div><script type="module" src="/src.jsx"></script></html>'],['src.jsx',component+`; import {createRoot} from 'react-dom/client';createRoot(document.querySelector('#root')).render(<App/>);`]];
  const image=await kit.image(pixel,'webp',signal());
  assert.equal(image.width,1);
  files.push(['public/images/asset.webp',{base64:image.data}]);
  if(!next) {
    files.push(['src/pixel.png',{base64:pixel.data}]);
    files[2][1]+=`import photo from './src/pixel.png';document.body.dataset.photo=photo;`;
  }
  const {assets,bytes}=await kit.build(files,next?'out':'dist',signal());
  assert.equal(new Map(assets).get('images/asset.webp'),image.data);
  if(!next)assert.ok(assets.some(([path,data])=>path.endsWith('.js')&&Buffer.from(data,'base64').toString().includes(pixel.data)));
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
