// Only loaded by staging-test.jsonc in local workerd. No external service bindings.
import studio,{ProjectDirectory as Directory} from '../../src/edge/index.ts';
const origin='https://hws-site-builder-staging.validation.workers.dev';
const envFor=env=>({...env,HWS_STUDIO_ORIGIN:origin,HWS_RUNTIME:'authenticated',HWS_STUDIO_ONLY:'1',HWS_ACCOUNTS:'1',
  HWS_AUTH:{fetch:async req=>req.headers.get('Cf-Access-Jwt-Assertion')==='sample'?
    Response.json({workspaceId:'access_'+'a'.repeat(43),contextId:'b'.repeat(43),email:'owner@example.test'}):new Response(null,{status:403})},
  HWS_AGENT:{fetch:async req=>req.url==='https://hws-agent.internal/v1/lab'&&req.method==='POST'&&!req.body&&[...req.headers.keys()].join()==='x-hws-agent-scope'?
    Response.json({widths:[390,1440]}):new URL(req.url).pathname==='/v1/capabilities'?
    Response.json({runtime:'Test',canCreate:true,models:[{id:'fixture/model',label:'Test',provider:'Test'}],tools:[]}):Response.json({accepted:true},{status:202})},
});
export class ProjectDirectory extends Directory {
  constructor(ctx,env){super(ctx,envFor(env));}
}
export default {fetch(req,env,ctx){
  const url=new URL(req.url);
  if(url.hostname!=='127.0.0.1'||!env.TEST_KEY||req.headers.get('x-test')!==env.TEST_KEY)return new Response(null,{status:403});
  return studio.fetch(new Request(origin+url.pathname,req),envFor(env),ctx);
}};
