import {handle} from './accounts.mjs';
export default {async fetch(req,env){
  const u=new URL(req.url);
  if(!env.TEST_KEY||u.hostname!=='127.0.0.1'||req.headers.get('Authorization')!==`Bearer ${env.TEST_KEY}`)return new Response(null,{status:403});
  if(u.pathname==='/setup'){await env.ACCOUNTS.exec(env.TEST_SQL);return Response.json({ok:true});}
  let code;
  try{
    const response=await handle(new Request('https://hws-auth.internal'+u.pathname,req),env,async(_,type,otp)=>{if(type==='otp')code=otp;});
    if(code)response.headers.set('x-fixture-code',code);
    return response;
  }catch(error){return Response.json({error:error.name},{status:500});}
}};
