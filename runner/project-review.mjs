// One review cycle per user turn. The model chooses requirements and journeys;
// the runtime only knows which revision and browser observations really exist.
export const reviewFields={
  revision:{type:'integer',minimum:0},
  checks:{type:'array',minItems:1,maxItems:40,items:{type:'object',additionalProperties:false,
    required:['requirement','status','evidence'],properties:{
      requirement:{type:'string',minLength:1,maxLength:300},
      status:{type:'string',enum:['verified','fix','missing_input']},
      evidence:{type:'string',minLength:1,maxLength:600},
    }}},
};

export function projectReview(saved={}) {
  let {revision,decision,reminded=false,interactive=false,journey=false}=saved;
  const widths=new Set(saved.widths);
  const issues=new Set(saved.issues);
  function reset(version) {
    revision=version;decision=undefined;reminded=false;interactive=false;journey=false;
    widths.clear();issues.clear();
  }
  return {
    snapshot(){return {revision,decision,reminded,interactive,journey,widths:[...widths],issues:[...issues]};},
    reset,
    observe(version,report,compiled=true,interacted=false) {
      if(version!==revision)reset(version);
      decision=undefined;
      const key=`${report.path??'/'}:${report.width}`;
      if(report.overflow||report.errors?.length||report.images?.broken)issues.add(key);
      else {issues.delete(key);widths.add(report.width);if(interacted&&report.actions>0)journey=true;}
      if(compiled&&(report.views?report.views.some(v=>[v.buttons,v.controls,v.forms].some(n=>n>0)):report.controls?.some(([tag])=>['BUTTON','INPUT','SELECT','TEXTAREA','FORM'].includes(tag))))interactive=true;
    },
    failed(version,path,width) {
      if(revision!==version)reset(version);
      issues.add(`${path}:${width}`);decision=undefined;
    },
    status(version) {
      if(revision!==version)return 'No observations of the current revision yet.';
      return `Observed widths: ${[...widths].join(', ')||'none'}. Failed views: ${issues.size}. Interaction checked: ${journey}. Interaction required: ${interactive}. Review: ${decision??'pending'}.`;
    },
    record(version,args) {
      if(args.revision!==version||args.checks.some(c=>!c.requirement.trim()||!c.evidence.trim()))return {error:'Use the current revision and specific evidence for each requirement.'};
      const fix=args.checks.some(c=>c.status==='fix');
      const missing=args.checks.some(c=>c.status==='missing_input');
      const verified=args.checks.some(c=>c.status==='verified');
      if(!fix&&verified&&(revision!==version||decision==='fix'||issues.size||![...widths].some(w=>w<800)||![...widths].some(w=>w>=800)||interactive&&!journey)) {
        return {error:'Inspect this revision on mobile and desktop, address failed views, and test an interactive journey for interactive sites before marking it verified.'};
      }
      if(revision!==version)reset(version);
      decision=fix?'fix':missing?'missing_input':'verified';
      return {decision,revision,checks:args.checks.length};
    },
    reminder(version) {
      if(revision!==version||reminded||decision==='verified'||decision==='missing_input')return false;
      reminded=true;
      return true;
    },
    pending(version){return revision===version&&decision!=='verified'&&decision!=='missing_input';},
  };
}
