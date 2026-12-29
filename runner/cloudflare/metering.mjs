import {z} from 'zod';
const usage=z.strictObject({input:z.int().nonnegative().max(2000000),output:z.int().nonnegative().max(1000000)}).refine(v=>v.input+v.output>0);
const pause=reason=>Object.assign(Error('Commercial admission refused'),{reason});
export async function measuredStep(service,s,signal,invoke,estimate){
  if(!estimate||!Number.isSafeInteger(estimate.input)||estimate.input<=0||!Number.isSafeInteger(estimate.output)||estimate.output<=0)throw pause('count_unavailable');
  const req={scope:s.scope,project:s.id,model:s.model,run:s.runId,step:s.queueStep,estimate};
  signal.throwIfAborted();
  const result=await service.reserveStep(req);
  if(result!=='approved')throw pause(['credits','limit','reconcile'].includes(result)?result:'billing');
  let response,dispatched=false;
  const settle=async outcome=>{
    for(let attempt=0;attempt<2;attempt++){
      try{return await service.finishStep({...req,outcome});}catch{/* Replay the receipt, never the inference. */}
    }
    return false;
  };
  try{
    signal.throwIfAborted();dispatched=true;response=await invoke(estimate?.output);
  }catch(error){
    const refused=!dispatched||[400,402,403,413,422,429].includes(error?.status);
    const confirmed=await settle(refused?'refused':'uncertain');
    if(!confirmed?.ok)throw pause('reconcile');
    throw error;
  }
  const measured=usage.safeParse(response?.usage);
  const receipt=await settle(measured.success?measured.data:'uncertain');
  if(!receipt?.ok||!measured.success||!Number.isSafeInteger(receipt.credits)||receipt.credits<0)throw pause('reconcile');
  s.creditsRemaining=receipt.credits;
  const {usage:_,...message}=response;
  return message;
}
