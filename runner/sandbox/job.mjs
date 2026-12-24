import {mkdir,writeFile,readFile,readdir,lstat,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {satisfies} from 'semver';
import {assetPath} from './assets.mjs';
import {browse} from './browser.mjs';
import {research} from './research.mjs';

// Only this trusted program is invoked by Docker. No host files or service credentials are mounted.
const packages=JSON.parse(await readFile('/kit/package.json','utf8')).dependencies;
const installed={};
for (const name of Object.keys(packages)) {
  installed[name]=JSON.parse(await readFile(`/kit/node_modules/${name}/package.json`,'utf8')).version;
}
async function image({data,type,format}) {
  const {default:sharp}=await import('sharp');
  const bytes=Buffer.from(data,'base64');
  if(!['jpeg','png','webp'].includes(format)||bytes.length>8000000)throw Error('Unsupported image');
  if(type==='image/svg+xml'){
    const svg=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if(bytes.length>1000000||/<!DOCTYPE|<!ENTITY|<\s*(?:script|foreignObject|image|embed|iframe|object)\b|\bon\w+\s*=|@import|\bhref\s*=\s*['"](?!#)|url\(\s*['"]?(?!#)/i.test(svg))throw Error('Only static SVG artwork accepted');
  }
  const decoder=sharp(bytes,{limitInputPixels:32000000,failOn:'warning'});
  const meta=await decoder.metadata();
  const actual=meta.format==='heif'&&meta.compression==='av1'?'avif':meta.format==='svg'?'svg+xml':meta.format;
  if(!['jpeg','png','webp','avif','svg+xml'].includes(actual)||type!==`image/${actual}`||meta.pages>1)throw Error('Invalid image');
  for(const [size,quality] of [[2560,86],[1920,78],[1280,73],[960,68]]){
    const output=await decoder.clone().rotate().resize({width:size,height:size,fit:'inside',withoutEnlargement:true})
      .toFormat(format,format==='png'?{compressionLevel:8}:{quality}).toBuffer({resolveWithObject:true});
    if(output.data.length>4000000||(format==='webp'&&size>960&&output.data.length>750000))continue;
    return {width:output.info.width,height:output.info.height,data:output.data.toString('base64')};
  }
  throw Error('Image too large');
}
// Large clips enter a fresh, offline media job. No external filenames, options or
// URLs are accepted. Preserve the full duration and audio or reject the clip.
async function video({data,type,maxBytes}){
  if(!['video/mp4','video/webm'].includes(type)||typeof data!=='string'||data.length>16000000||
    !Number.isSafeInteger(maxBytes)||maxBytes<250000||maxBytes>4000000)throw Error('Invalid video job');
  const mp4=type==='video/mp4',source=Buffer.from(data,'base64');
  const file=mp4?'clip.mp4':'clip.webm',out=mp4?'out.mp4':'out.webm';
  await writeFile(file,source,{flag:'wx'});
  const input=['-protocol_whitelist','file','-f',mp4?'mov':'matroska'];
  function probe(path){
    const result=spawnSync('ffprobe',['-v','error',...input,'-show_entries','format=duration:stream=codec_type,width,height','-of','json',path],{timeout:4500,maxBuffer:64000,encoding:'utf8'});
    if(result.status!==0)throw Error('Unreadable video');
    const info=JSON.parse(result.stdout);
    const stream=info.streams.find(s=>s.codec_type==='video'),duration=Number(info.format?.duration);
    if(!stream||!(stream.width*stream.height<=8294400)||!(duration>0&&duration<=240))throw Error('Invalid video dimensions or duration');
    return {duration,audio:info.streams.some(s=>s.codec_type==='audio')};
  }
  const {duration,audio}=probe(file);
  const rate=Math.min(3000,Math.floor(maxBytes*8*0.78/duration/1000)-(audio?80:0));
  if(rate<90)throw Error('Video bitrate too low');
  const args=['-nostdin','-v','error','-xerror',...input,'-threads','2','-i',file,'-map','0:v:0','-map','0:a:0?',
    '-map_metadata','-1','-map_chapters','-1','-vf',"scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-threads','2','-pix_fmt','yuv420p',...(mp4?['-c:v','libx264','-preset','veryfast','-movflags','+faststart','-c:a','aac']:
      ['-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','6','-c:a','libopus']),
    '-b:v',`${rate}k`,'-maxrate',`${rate}k`,'-bufsize',`${rate*2}k`,'-ac','2','-b:a','64k',out];
  const result=spawnSync('ffmpeg',args,{timeout:90000,maxBuffer:64000});
  if(result.status!==0||(await lstat(out)).size>maxBytes)throw Error('Compression failed');
  const output=probe(out);
  if(Math.abs(output.duration-duration)>0.5||audio!==output.audio)throw Error('Incomplete video');
  return {data:(await readFile(out)).toString('base64')};
}

// A fixed, small RGB grid suppresses JPEG noise. Regional deltas are observations,
// never a pass/fail threshold or a claim of pixel-perfect similarity.
async function compare({reference,preview}){
  const {default:sharp}=await import('sharp');
  async function sample(jpeg){
    if(typeof jpeg!=='string'||jpeg.length>1800000)throw Error('Invalid comparison');
    const image=sharp(Buffer.from(jpeg,'base64'),{limitInputPixels:8_000_000,failOn:'warning'});
    const {format,width,height}=await image.metadata();
    if(format!=='jpeg')throw Error('Expected JPEG');
    return {width,height,rgb:await image.resize(96,96,{fit:'fill'}).toColourspace('srgb').removeAlpha().raw().toBuffer()};
  }
  const a=await sample(reference),b=await sample(preview);
  const grid=Array(9).fill(0);
  for(let i=0;i<a.rgb.length;i++){
    const cell=Math.floor(i/(96*32*3))*3+Math.floor(i/3%96/32);
    grid[cell]+=Math.abs(a.rgb[i]-b.rgb[i]);
  }
  const scale=n=>Math.round(n*1000/(32*32*3*255))/10;
  return {referenceSize:[a.width,a.height],previewSize:[b.width,b.height],meanDelta:scale(grid.reduce((n,d)=>n+d,0)/9),regions:grid.map(scale)};
}
async function compile({files,output,task}) {
  const manifest=JSON.parse(new Map(files).get('package.json')??'{}');
  if(!manifest.scripts?.build) throw Error('Missing package.json script: build');
  const chosen={};
  for(const deps of [manifest.dependencies,manifest.devDependencies,manifest.optionalDependencies]) {
    for(const [name,range] of Object.entries(deps??{})) {
      if(!Object.hasOwn(installed,name)||typeof range!=='string'||!satisfies(installed[name],range)) {
        throw Error(`Package not in the approved image: ${name}@${range}. Available: ${Object.hasOwn(installed,name)?installed[name]:'none'}`);
      }
      chosen[name]=packages[name];
    }
  }
  // Resolve only from the operator's integrity-locked graph. No user files, npmrc, scripts,
  // overrides, registry URLs, tokens or host directories are present during installation.
  const lock=JSON.parse(await readFile('/kit/package-lock.json','utf8'));
  lock.packages[''].dependencies=chosen;
  await writeFile('package.json',JSON.stringify({private:true,dependencies:chosen}));
  await writeFile('package-lock.json',JSON.stringify(lock));
  const install=spawnSync('npm',['ci','--offline','--cache=/kit/cache','--ignore-scripts','--no-audit','--no-fund','--logs-max=0'],{encoding:'utf8',timeout:35000,maxBuffer:64000});
  if(install.status!==0) throw Error(`Installation hors ligne impossible : ${install.stderr.slice(-800)}`);
  await unlink('package.json');await unlink('package-lock.json');
  for(const [path,text] of files) {
    if(!path||path.split('/').some(p=>!p||p==='.'||p==='..'||p==='node_modules'||p==='.npmrc')) throw Error('Invalid path');
    if(typeof text!=='string'&&(!assetPath(path)||!/\.(?:jpe?g|png|webp|woff2?|ttf|webm|mp4)$/i.test(path)||typeof text?.base64!=='string'))throw Error('Invalid binary asset');
    await mkdir(dirname(path),{recursive:true});await writeFile(path,typeof text==='string'?text:Buffer.from(text.base64,'base64'),{flag:'wx'});
  }
  const result=spawnSync('npm',['--offline','--ignore-scripts','run','build'],{encoding:'utf8',timeout:100000,maxBuffer:256000,env:{...process.env,CI:'true',RAYON_NUM_THREADS:'2',UV_THREADPOOL_SIZE:'2',NODE_OPTIONS:'--max-old-space-size=1350'}});
  if(result.status!==0) {
    // Preserve the cause and import location, not the tail of Vite's async stack.
    const lines=[result.stderr,result.stdout].join('\n').replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/)
      .filter(line=>line.trim()&&!/^\s*at\s/.test(line));
    const cause=lines.findIndex(line=>/ENOENT|cannot find|failed to resolve|could not resolve|syntaxerror|error:/i.test(line));
    const detail=lines.slice(Math.max(0,cause-1)).join('\n').slice(0,2450);
    throw Error(`Build failed (${result.status??result.signal}): ${detail}`);
  }
  if(task==='next') {
    if(!(await lstat('.next/BUILD_ID')).isFile()) throw Error('Next.js build not found');
    return {built:true};
  }
  if(!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(output)) throw Error('Invalid output');
  let dir='.';
  for(const segment of output.split('/')) {
    dir+='/'+segment;
    if(!(await lstat(dir).catch(()=>null))?.isDirectory()) throw Error(`Missing static output: ${output}. For Next.js use output: 'export'.`);
  }
  const assets=[];
  let bytes=0,visited=0;
  async function walk(prefix='') {
    for(const file of await readdir(dir+'/'+prefix,{withFileTypes:true})) {
      if(++visited>2200||prefix.length>370) throw Error('Directory limit');
      const name=prefix+file.name;
      if(file.isSymbolicLink()) throw Error('Symbolic links are not publishable');
      if(file.isDirectory()) {await walk(name+'/');continue;}
      if(!file.isFile()||!assetPath(name)) continue;
      const meta=await lstat(dir+'/'+name);
      bytes+=meta.size;
      if(!meta.isFile()||meta.nlink!==1||meta.size>4_000_000||bytes>12_000_000||assets.length>=600) throw Error('Invalid artifact or output limit exceeded');
      assets.push([name,(await readFile(dir+'/'+name)).toString('base64')]);
    }
  }
  await walk();return {assets};
}
async function render({route}) {
  const url=new URL(route,'http://127.0.0.1:3000');
  if(url.origin!=='http://127.0.0.1:3000') throw Error('Invalid server path');
  const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(6500)});
  if(!response.ok) return {status:response.status};
  let n=0;const chunks=[];
  for await(const chunk of response.body) {
    n+=chunk.length;if(n>4000000)throw Error('Response limit');chunks.push(chunk);
  }
  return {status:200,body:Buffer.concat(chunks).toString('base64'),type:response.headers.get('content-type')?.split(';')[0]};
}
let diagnostics=false;
try {
  let text='';process.stdin.setEncoding('utf8');for await (const part of process.stdin) text+=part;
  const input=JSON.parse(text);
  diagnostics=input.task==='compile'&&input.diagnostics===true;
  const result=input.task==='video'?await video(input):input.task==='compare'?await compare(input):input.task==='image'?await image(input):input.task==='research'?await research(input):input.task==='render'?await render(input):input.task==='browser'?await browse(input):input.task==='catalog'?{installed}:await compile(input);
  process.stdout.write(JSON.stringify(result));
} catch(error) {
  if(!diagnostics){process.stderr.write(String(error.message).slice(-2600));process.exitCode=1;}
  else {
    // Emit only a compact description from the offline build. No environment or full logs.
    const problem=String(error.message).split('\n').filter(line=>!/(?:token|cookie|secret|authorization|bearer|password|\.env|https?:\/\/)/i.test(line))
      .join('\n').replaceAll('/job/','').slice(0,1500);
    process.stdout.write(JSON.stringify({problem:problem||'Build failed'}));
  }
}
