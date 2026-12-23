import {accessUser,denied} from './access.mjs';
import {base64url} from 'jose';

async function digest(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return base64url.encode(new Uint8Array(bytes));
}

// Private staging only: each human admitted by the Studio Access application
// owns a separate workspace. No local password, registration or delegated roles.
export async function session(request,env,resolveKey){
  if(request.method!=='GET'||request.url!=='https://hws-auth.internal/session')return denied();
  const user=await accessUser(request,env.HWS_ACCESS_AUD,resolveKey);
  if(!user)return denied();
  const workspaceId='access_'+await digest(user.sub);
  const contextId=await digest(request.headers.get('Cf-Access-Jwt-Assertion'));
  return Response.json({workspaceId,contextId,email:user.email},{headers:{'Cache-Control':'no-store'}});
}

export default {fetch(request,env){return session(request,env);}};
