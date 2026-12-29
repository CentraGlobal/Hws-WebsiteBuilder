import {WorkerEntrypoint} from 'cloudflare:workers';
import {writeEncrypted} from './vault-write.mjs';

// Write-only capability. Never bind this service to the Studio or preview.
export class BackupWriter extends WorkerEntrypoint {
  async append(point,slot,bytes){
    try{return await writeEncrypted(this.env.ARCHIVES,this.env.HWS_VAULT_KEY,point,slot,bytes);}
    catch{return false;}
  }
}
export default {fetch(){return new Response(null,{status:404});}};
