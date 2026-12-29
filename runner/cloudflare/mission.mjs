import {z} from 'zod';
import {ReferenceFailure} from './reference.mjs';

export function retryDelay(error,attempt=0){
  // Never infer a refusal from a timeout, a lost stream, or an unknown gateway response.
  if(error.status!==429||error.reason!=='throttle'||attempt>=2)return;
  const seconds=error.retryAfter??0;
  if(!Number.isFinite(seconds)||seconds<0||seconds>300)return;
  return 1000*Math.max(seconds,attempt===0?15:60);
}

const label=z.string().trim().min(1).max(300);
const route=z.string().max(300).regex(/^\/(?!\/)[^?#\\\u0000-\u001f]*$/);
const plan=z.strictObject({
  intent:z.enum(['change','audit','advice']),
  // Leave a slot for the independent regression review.
  requirements:z.array(label).min(1).max(39),
  languages:z.array(z.string().regex(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/)).max(12),
  routes:z.array(route).max(16),
  compareReference:z.boolean(),
});
const {properties,required}=z.toJSONSchema(plan);
export const planningTool={type:'function',function:{name:'prepare_work',description:'List every requested change and constraint separately, in the client language. Include affected routes, active languages and whether visual comparison is requested. Use advice only for questions, audit for inspection only. No implementation yet.',parameters:{type:'object',properties,required,additionalProperties:false}}};
export const planningInstructions=`Before executing, call prepare_work alone. Use the complete request and previous decisions. Resolve follow-ups including answers to earlier questions. Distinguish corrections from questions. Include constraints on what must not change, deletion and translation requests. Use [] when languages or routes are unknown. Do not invent requirements. Do not ask the client to plan or choose technology.`;
export const consentInstructions=`Every site including existing sites needs localized cookie consent. Preserve the working implementation without duplicating it. For offline checks mark controls with data-hws-consent values: banner (first visit), accept, reject, customize, preferences (accessible button in footer), analytics and marketing (labelled checkboxes), save. The preferences button must open the choices directly. Store choices across reloads and languages. Guard storage failures in sandboxed previews. Never load optional scripts, pixels or emit events without corresponding consent, and stop them on withdrawal. Use a mobile viewport meta tag, one H1, language and title on each page. Prefer search_code and apply_changes for small edits. For every interactive page test a meaningful journey at 390 and 1440 via browser_session ending with a visible assertion. Test all relevant controls and forms with fictitious input. Use static exports for language routes.`;

export function auditChanges(before,after){
  const alerts=new Set();
  for(const old of before){
    const view=after.find(v=>v.width===old.width&&v.path===old.path);
    if(!view)alerts.add(`Page removed: ${old.path}`);
    else {
      if(view.lang!==old.lang)alerts.add(`Language changed: ${view.path}`);
      for(const k of ['forms','controls','images'])if(view[k]<old[k])alerts.add(`${view.path} ${view.width}px: ${k} ${old[k]} → ${view[k]}`);
    }
  }
  for(const v of after)for(const warning of v.warnings)alerts.add(`${v.width}px ${v.path}: ${warning}`);
  return [...alerts].slice(0,20).map(a=>a.slice(0,240));
}

export function parseMission(response,check,creating){
  const calls=response.tool_calls??[];
  if(calls.length!==1||calls[0].function.name!=='prepare_work')return;
  const raw=calls[0].function.arguments;
  if(!check(raw,true))return;
  let value;
  try{value=plan.parse(JSON.parse(raw));}catch{return;}
  if(creating&&value.intent!=='change')return;
  if(new Set(value.requirements).size!==value.requirements.length)return;
  return value;
}

export function validateReview(job,s,args){
  const labels=new Set(args.checks.map(c=>c.requirement.trim()));
  const required=[...(job.mission?.requirements??[]),...(job.checklist??[]).map(c=>c.requirement)];
  if(labels.size!==args.checks.length||required.some(label=>!labels.has(label)))throw new ReferenceFailure('Include every prior requirement exactly once. Keep the original labels and update the evidence.');
  if(job.fixRevision===s.version&&args.checks.every(c=>c.status==='verified'))throw new ReferenceFailure('An unresolved defect was reported on this revision. Correct it before rebuilding and reviewing.');
  if(args.checks.some(c=>c.status==='fix'))return;
  if(args.checks.every(c=>c.status==='missing_input'))return;
  const version=s.versions.find(v=>v.rid===s.selected&&v.revision===s.version);
  if(!version||s.build?.phase!=='ready'||s.build.revision!==s.version)throw new ReferenceFailure('Build and inspect the current revision before verifying it.');
  if(job.mission?.intent==='audit'&&![390,1440].every(width=>job.audited?.[width]===version.rid))throw new ReferenceFailure('Run browser_session on / with empty actions at 390 and 1440. Resolve audit failures before approving this export.');
  if(job.mission?.intent==='change'&&version.rid===job.initialRelease)throw new ReferenceFailure('Build the requested changes. The selected preview predates this task.');
  if(job.mediaProblem)throw new ReferenceFailure(job.mediaProblem);
  if(job.alerts?.length&&!labels.has('Layout and regression'))throw new ReferenceFailure('Check and explain each reported difference under Layout and regression.');
  for(const v of job.views??[]){
    if([v.buttons,v.controls,v.forms].some(n=>n>0)&&[390,1440].includes(v.width)&&!job.journeys?.includes(`${v.path}:${v.width}`))throw new ReferenceFailure(`Test ${v.path} at ${v.width}px with browser_session. Verify an observable change with a final visible, hidden, text or checked assertion.`);
  }
  if(job.mission?.compareReference&&args.checks.every(c=>c.status==='verified')){
    if(![390,1440].every(width=>job.comparisons?.[width]===s.selected))throw new ReferenceFailure('Compare the current export with the reference at 390 and 1440 before approving it.');
  }
}
