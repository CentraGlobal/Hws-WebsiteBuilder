// Output limits are NOT context windows. Estimate a transport envelope using
// declared capacity only. The provider's own tokenizer remains authoritative.
const bytes=value=>Buffer.byteLength(JSON.stringify(value));
export function contextPolicy(model,tools,captures=0){
  const window=Number.isSafeInteger(model.contextTokens)&&model.contextTokens>0?model.contextTokens:65536;
  const reserve=Math.min(model.outputTokens??8192,Math.floor(window/3));
  const toolsSize=bytes(tools);
  const maxBytes=Math.min(660000,699900-toolsSize,(window-reserve-1536*captures)*2-toolsSize-1024);
  return {maxBytes,recallBytes:Math.min(48000,Math.max(0,Math.floor(maxBytes*0.22)))};
}

// Return machine-observed facts separately from model-authored review notes.
// Notes are never projected onto another revision, including after a restore.
export function reviewNotes(s){
  if(s.review?.revision===s.version&&s.reviewNotes?.revision===s.version)
    return s.reviewNotes?.checks.slice(0,8);
}
export function technicalMemory(s,snapshot){
  const revision=s.version;
  const build=snapshot.build;
  const compiled=snapshot.versions.find(row=>row.rid===snapshot.selected);
  const current=compiled?.revision===revision;
  return {
    revision,recipe:s.recipe,previewRevision:snapshot.server?.revision??compiled?.revision,
    build:build&&{phase:build.phase,revision:build.revision},
    checks:current?compiled.checks.map(({width,h1,overflow})=>({width,h1,overflow})):undefined,
    review:s.review?.revision===revision?s.review.decision:undefined,
    changed:s.changes?.slice(-12),
  };
}

export function changed(s,path){
  s.changes=[...(s.changes??[]).filter(row=>row.path!==path),{revision:s.version,path}].slice(-12);
}

export function limitedList(items,maxBytes){
  const list=[];
  for(const item of items){
    maxBytes-=bytes(item)+1;
    if(maxBytes<0)break;
    list.push(item);
  }
  return JSON.stringify(list);
}
