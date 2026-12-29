/// <reference types="@cloudflare/workers-types" />
import type {AgentRuntime} from './automation';
import {deploying, type DeploymentStatus, type HostingStatus, type PublicationDecision} from '../site/automation.ts';
import {changeHosting,checkPackage,checkedVersion,hostingStatus,verifyActivation,type Channel,type Verification} from './hosting.ts';
import {HttpError} from './http.ts';

type Job=DeploymentStatus & {generation:number;started:number;retries:number;verification?:Verification};
type Target={channel:Channel;agent:AgentRuntime;bucket:R2Bucket;authorized:()=>boolean};
type Storage=Pick<DurableObjectStorage,'kv'|'setAlarm'|'transactionSync'>;
const key=(project:string)=>`deploy:${project}`;
const queue='deploy:scheduled';
const conflict=()=>new HttpError(409,'Une publication est en cours ou la version a changé. Actualisez les versions.');

// One durable alarm per directory. Jobs have separate state, and take turns
// between bounded batches. Only the directory can turn a project ID into a target.
export class Deployments {
  private storage:Storage;
  constructor(storage:Storage){this.storage=storage;}
  private job(project:string){return this.storage.kv.get<Job>(key(project));}
  private pending(){return this.storage.kv.get<Record<string,number>>(queue)??{};}
  active(project:string){return deploying(this.job(project));}
  permits(project:string,rid:string,operation:string){
    const job=this.job(project);
    return job?.phase==='saving'&&job.id===operation&&job.rid===rid&&Date.now()-job.started<900_000;
  }
  status(project:string,head:HostingStatus):HostingStatus {
    const job=this.job(project);
    if(!job||(!deploying(job)&&head.generation>job.generation+(job.phase==='online'?1:2)))return head;
    const {id,rid,phase,incident,retryAt}=job;
    const deployment={id,rid,phase,incident,retryAt};
    // Never show a pointer waiting for its HTTP probe as an approved public version.
    if((phase==='verifying'||phase==='failed')&&job.verification&&head.current===rid&&head.generation===job.generation+1){
      const {current,history}=job.verification.previous;
      return {...head,current,history,url:phase==='verifying'&&current?head.url:undefined,deployment};
    }
    return {...head,deployment};
  }
  async start(target:Target,input:PublicationDecision){
    const {channel:c,agent,bucket,authorized}=target;
    if(input.action!=='publish'||!authorized())throw new HttpError(403,'Publication non autorisée.');
    const head=await hostingStatus(bucket,c,true);
    const previous=this.job(c.project);
    if(previous?.rid===input.rid&&previous.generation===input.generation&&deploying(previous))return this.status(c.project,head);
    if(head.generation!==input.generation||this.active(c.project))throw conflict();
    if(head.current===input.rid){
      if(previous?.phase==='failed'&&previous.rid===input.rid)throw conflict();
      return head;
    }
    const snap=await agent.snapshot(c.project);
    checkedVersion(snap,input.rid,true);
    if(!snap.repository||snap.repository==='blocked')throw new HttpError(409,'La publication de ce projet doit être configurée par HWS.');
    const now=Date.now();
    // Arm before returning the receipt. A failed scheduling call must never
    // leave an active job blocking the project without a wake-up.
    await this.storage.setAlarm(now+1);
    this.storage.transactionSync(()=>{
      if(!authorized()||this.active(c.project)||this.job(c.project)?.id!==previous?.id)throw conflict();
      this.storage.kv.put(key(c.project),{id:crypto.randomUUID(),rid:input.rid,phase:'checking',generation:input.generation,started:now,retries:0} satisfies Job);
      this.storage.kv.put(queue,{...this.pending(),[c.project]:now});
    });
    return this.status(c.project,head);
  }
  async alarm(resolve:(project:string)=>Target|undefined){
    const next=Object.entries(this.pending()).sort((a,b)=>a[1]-b[1])[0];
    if(!next)return;
    const [project,due]=next;
    if(due>Date.now()){await this.storage.setAlarm(due);return;}
    // A restart must recover the job even if it happens during a network call.
    await this.storage.setAlarm(Date.now()+90_000);
    const job=this.job(project);
    let delay=1;
    if(job&&deploying(job)){
      delete job.retryAt;
      try{
        const target=resolve(project);
        if(!target)throw conflict();
        const {channel:c,agent,bucket,authorized}=target;
        const allowed=()=>authorized()&&Date.now()-job.started<900_000;
        const restoring=()=>{
          // Persist the failure before compensating. A lost R2 response must
          // never turn an already rejected release into a successful one.
          job.incident='restoration';this.storage.kv.put(key(project),job);
        };
        if(job.phase==='verifying'&&job.verification){
          await verifyActivation(bucket,c,job.rid,job.verification,()=>job.incident!=='restoration'&&allowed(),restoring);
          job.phase='online';
        }else{
          if(!allowed())throw conflict();
          const head=await hostingStatus(bucket,c,true);
          if(head.generation!==job.generation)throw conflict();
          if(job.phase==='checking'){
            const version=checkedVersion(await agent.snapshot(project),job.rid,true);
            await checkPackage(await agent.artifact(project,job.rid),version);
            job.phase='saving';
          }else if(job.phase==='saving'){
            const result=await agent.syncRelease(project,job.rid,job.id);
            if(result.done)job.phase='deploying';
          }else if(job.phase==='deploying'){
            await changeHosting(bucket,c,agent,{action:'publish',generation:job.generation,rid:job.rid},allowed,verification=>{
              job.verification=verification;job.phase='verifying';
              this.storage.kv.put(key(project),job);
            },restoring);
            job.phase='online';
          }
        }
        job.retries=0;delete job.incident;
      }catch(error){
        if(error instanceof HttpError&&error.status===502&&job.incident==='restoration')job.incident='verifying';
        else if(job.incident!=='restoration'&&job.phase!=='failed'&&job.phase!=='online')job.incident=job.phase;
        const temporary=!(error instanceof HttpError)||[429,503].includes(error.status);
        if(temporary&&job.retries<3&&(job.incident==='restoration'||Date.now()-job.started<900_000)){
          delay=[3000,12000,30000][job.retries++];job.retryAt=Date.now()+delay;
        }
        else job.phase='failed';
      }
    }
    const times=this.storage.transactionSync(()=>{
      const pending=this.pending();
      if(job)this.storage.kv.put(key(project),job);
      if(deploying(job))pending[project]=Date.now()+delay;
      else delete pending[project];
      this.storage.kv.put(queue,pending);
      return Object.values(pending);
    });
    if(times.length)await this.storage.setAlarm(Math.min(...times));
  }
}
