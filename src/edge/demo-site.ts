/// <reference types="@cloudflare/workers-types" />
// This public endpoint has only a read-only service binding. The Studio resolves
// the approved project server-side; no project ID or ticket comes from the URL.
export const demoOrigin='https://hws-site-builder-demo-site1.imad-0cc.workers.dev';
export const demoKey=(project:string)=>`demo-${project}`;
export function demoRequest(request:Request){
  const url=new URL(request.url);
  if(url.origin!==demoOrigin||!['GET','HEAD'].includes(request.method)||
    /^\/(?:api|__hws_preview|_hws)(?:\/|$)/i.test(url.pathname))return;
  url.search='';
  return new Request(url,{method:request.method,redirect:'error'});
}

export default {
  async fetch(request,env){
    const clean=demoRequest(request);
    const absent=()=>new Response(null,{status:404,headers:{'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'}});
    if(!clean)return absent();
    try{
      const result=await env.RELEASE.fetch(clean);
      if(result.status!==200||!result.headers.has('X-HWS-Release'))return absent();
      const headers=new Headers(result.headers);
      headers.delete('Set-Cookie');headers.set('X-Robots-Tag','noindex, nofollow, noarchive');
      return new Response(request.method==='HEAD'?null:result.body,{headers});
    }catch{return absent();}
  },
} satisfies ExportedHandler<{RELEASE:Pick<Fetcher,'fetch'>}>;
