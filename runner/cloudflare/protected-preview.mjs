import {accessUser,denied} from './access.mjs';
import preview from './preview.mjs';

export async function render(request,env,resolveKey){
  if(!await accessUser(request,env.HWS_ACCESS_AUD,resolveKey))return denied();
  return preview.fetch(request,env);
}

export default {fetch(request,env){return render(request,env);}};
