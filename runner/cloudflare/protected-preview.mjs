import {accessUser,denied} from './access.mjs';
import preview from './preview.mjs';

export async function render(request,env,resolveKey){
  if(!await accessUser(request,env.HWS_ACCESS_AUD,resolveKey))return denied();
  const url=new URL(request.url);
  // Complete Access in a top-level tab without putting a render ticket in the login URL.
  if(request.method==='GET'&&url.origin===env.PREVIEW_ORIGIN&&url.pathname==='/access-ready'){
    return new Response('Accès à l’aperçu confirmé. Revenez dans le Studio pour afficher votre site.',{headers:{
      'Content-Type':'text/plain; charset=utf-8','Cache-Control':'private, no-store',
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer',
    }});
  }
  const response=await preview.fetch(request,env);
  if(request.method!=='GET'||response.status!==200||!response.headers.get('content-type')?.startsWith('text/html'))return response;
  // iframe.onload also fires on blocked redirects. Signal only from the rendered document.
  const signal=`<script>if(parent!==window)addEventListener('DOMContentLoaded',()=>parent.postMessage('hws:preview:loaded','*'),{once:true})</script>`;
  return new HTMLRewriter().on('head',{element(head){head.prepend(signal,{html:true});}}).transform(response);
}

export default {fetch(request,env){return render(request,env);}};
