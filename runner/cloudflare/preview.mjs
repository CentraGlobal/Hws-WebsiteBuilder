// Only rendering; no access to the named agent binding or any bucket.
export default {
  async fetch(req,env){
    const url=new URL(req.url);
    if(url.origin===env.PREVIEW_ORIGIN&&['GET','HEAD'].includes(req.method)&&
      /^\/__hws_preview\/[0-9a-f]{64}\/[0-9a-f]{48}\//.test(url.pathname)){
      return env.RENDER.fetch(new Request(url,{method:req.method,redirect:'error'}));
    }
    return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
  },
};
