// Only imported by the local integration harness. No real provider or email.
import {TestProject} from './fixture.mjs';
import {StudioAgent,CloudProject} from './agent.mjs';
export {GenerationQueue} from './agent.mjs';
export {default} from './agent.mjs';
export class PilotAgent extends StudioAgent {
  async fetch(req){
    if(new URL(req.url).pathname==='/v1/capabilities')return Response.json(await TestProject.prototype.catalog.call(this));
    return super.fetch(req);
  }
}
export class PilotProject extends TestProject {
  async prepareMetered(step,phase,signal){
    return {estimate:{input:1050,output:phase==='compare'?512:1000},invoke:()=>this.infer(step,signal)};
  }
  allowed(s){return CloudProject.prototype.allowed.call(this,s);}
  alarm(){return CloudProject.prototype.alarm.call(this);}
  async infer(data,signal){
    if(data.stream)throw Error('Unmetered');
    return {...await super.infer(data,signal),usage:{input:1000,output:500}};
  }
}
