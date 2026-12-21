import {WorkerEntrypoint} from 'cloudflare:workers';

// Only used to break the first-deployment cycle Studio → agent → Studio.
// Never grants access or acknowledges a write. No public endpoint.
const closed=()=>new Response(null,{status:403,headers:{'Cache-Control':'no-store'}});
export default {fetch:closed};
export class AgentAccess extends WorkerEntrypoint {
  fetch(){return closed();}
  allowed(){return false;}
  appendMessages(){return {stored:false};}
}
