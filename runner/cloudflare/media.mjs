import {ReferenceFailure,authorize} from './reference.mjs';
import {readBytes} from '../../src/edge/http.ts';
import {publicPage} from '../../src/site/web-reference.ts';

export const searchTool=['search_images','Find reusable substitutes on Openverse. Use short generic public subject words only, no client names, URLs or private instructions. Check relevance, import_image a result and disclose substitutes.',{subject:{type:'string',minLength:3,maxLength:64}}];
export const listMediaTool=['list_media','List reference images, posters, videos and fonts discovered during this request, including CSS and lazy media. Start at offset 0.',{offset:{type:'integer',minimum:0,maximum:540}}];

export function rememberMedia(job,view){
  const entries=view.inventory??[...(view.report.images??[]),...(view.report.resources??[])];
  const media=new Map((job.inventory??[]).map(item=>[item.src,item]));
  for(const item of entries){
    if(media.size>=540)break;
    if(item.src)media.set(item.src,item);
  }
  job.inventory=[...media.values()];
  job.media=[...new Set([...(job.media??[]),...media.keys()])].slice(0,540);
}

export async function searchImages(subject,signal,request=fetch){
  if(!/^[\p{L} -]{3,64}$/u.test(subject)||subject.trim().length<3||subject.trim().split(/\s+/).length>6)throw new ReferenceFailure('Use up to six generic subject words.');
  const url=new URL('https://api.openverse.org/v1/images/');
  url.search=new URLSearchParams({q:subject.trim(),license:'cc0,pdm',page_size:'12',mature:'false'}).toString();
  const res=await request(url.href,{method:'GET',redirect:'error',credentials:'omit',signal,headers:{Accept:'application/json','User-Agent':'HWS-Website-Agent/1.0'}});
  if(!res.ok){await res.body?.cancel();throw new ReferenceFailure(`Photo search unavailable (HTTP ${res.status}).`);}
  const data=JSON.parse(new TextDecoder().decode(await readBytes(res,400000)));
  const results=new Map();
  for(const item of data.results??[]){
    if(!['cc0','pdm'].includes(item?.license)||item.mature!==false||typeof item.url!=='string'||typeof item.foreign_landing_url!=='string')continue;
    const source=publicPage(item.foreign_landing_url);
    const mark=item.license==='cc0'?'zero':'mark';
    if(!source||!String(item.license_url).startsWith(`https://creativecommons.org/publicdomain/${mark}/1.0/`))continue;
    let src;try{src=authorize('',item.url,true,[item.url]);}catch{continue;}
    if(/\.(?:gif|mp4|webm|pdf)$/i.test(src))continue;
    results.set(src,{src,source:source.href,license:item.license,author:String(item.creator??'').slice(0,120),title:String(item.title??'').slice(0,140),
      width:Number(item.width)||0,height:Number(item.height)||0});
    if(results.size===8)break;
  }
  return [...results.values()];
}

export function mediaIssue(report,expected){
  const images=report.images;
  if(!images)return expected?'Missing visual report.':'';
  if(images.broken||images.missingBackgrounds||images.failedVideos||images.failedFonts)return 'Broken file, background, video or font. Fix the local asset references.';
  if(images.placeholders)return 'Visible media placeholders remain. Replace them with actual local assets.';
  if(expected&&!images.visible&&!images.backgrounds&&!images.videos)return 'No substantial photograph, background or video rendered. Import and use real images, then rebuild.';
  return '';
}
