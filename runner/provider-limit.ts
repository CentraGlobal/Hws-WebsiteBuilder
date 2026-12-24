import {z} from 'zod';

// Interpret only upstream errors, never generated content. The private transport
// passes a category and wait time, not provider messages or account information.
export function providerLimit(status:number, payload:unknown, retryHeader:string|null) {
  if(status===402||status===403){
    const source=z.object({error:z.object({metadata:z.object({limit_source:z.string()})})}).safeParse(payload);
    switch(source.data?.error.metadata.limit_source){
      case 'openrouter_key_limit': return {reason:'key_limit'};
      case 'openrouter_in_flight_budget': return {reason:'throttle'};
      case 'openrouter_credits': return {reason:'credit_limit'};
      case 'openrouter_workspace_budget':
      case 'openrouter_guardrail_budget': return {reason:'workspace_limit'};
    }
  }
  const text=JSON.stringify(payload??'').slice(0,32000).toLowerCase().replace(/[-_]/g,' ');
  if(status===402||/insufficient (quota|funds|credits?|balance)|billing hard limit|quota (?:has been )?(?:exhausted|exceeded|reached)|exceeded (?:your )?(?:current )?quota|(?:usage|spending|monthly|daily|credit|billing) limit (?:has been )?(?:exceeded|reached)|(?:out of|not enough) credits|credit balance is too low|budget exceeded/.test(text)) {
    return {reason:'quota'};
  }
  const delay=retryHeader===null?NaN:/^\d+$/.test(retryHeader)?Number(retryHeader):Math.ceil((Date.parse(retryHeader)-Date.now())/1000);
  if(status===429&&(Number.isFinite(delay)||/rate limit|too many requests|requests per minute|tokens per minute|throttl/.test(text))) {
    return {reason:'throttle',retryAfter:Number.isFinite(delay)?Math.max(0,delay):0};
  }
  if(status===401||status===403)return {reason:'access_denied'};
  if([400,422].includes(status)&&/stream(?:ing)? (?:is )?(?:not supported|unsupported|not allowed)|does not support stream(?:ing)?|unsupported stream(?:ing)?|stream must be false/.test(text))return {reason:'stream_unsupported'};
  if([400,422].includes(status)&&/unsupported image|image input (?:is )?not supported|does not support (?:image|vision)|invalid image format/.test(text))return {reason:'vision_unavailable'};
  if([400,422].includes(status)&&/tool (?:use|calls?|calling) (?:is )?not supported|does not support (?:tools|function calling)|unsupported tools/.test(text))return {reason:'tools_unavailable'};
  if(status===413||[400,422].includes(status)&&/context length exceeded|maximum context length|context window|input too long|prompt is too long|too many input tokens|request too large/.test(text))return {reason:'context_limit'};
  if(status===408||status===504)return {reason:'timeout'};
  if(status>=500)return {reason:'gateway_unavailable'};
  return {};
}

const completion=z.object({choices:z.array(z.object({finish_reason:z.string().nullish(),message:z.object({
  content:z.string().nullish(),tool_calls:z.array(z.object({id:z.string().min(1).max(160),type:z.literal('function'),function:z.object({name:z.string().max(80),arguments:z.string().max(120000)})})).max(20).nullish(),
})})).min(1)});

// Never execute a truncated tool call, even when its first arguments parse.
export function parseCompletion(payload:unknown) {
  // A length stop can leave even the tool envelope incomplete.
  const first=z.object({choices:z.array(z.object({finish_reason:z.string().nullish()}))}).safeParse(payload);
  const finish=first.success?first.data.choices[0]?.finish_reason:null;
  if(finish==='length'||finish==='max_tokens')return {reason:'output_limit'} as const;
  if(finish==='content_filter')return {reason:'filtered'} as const;
  const parsed=completion.safeParse(payload);
  if(!parsed.success)return {reason:'invalid_response'} as const;
  const {message}=parsed.data.choices[0];
  if(!message.tool_calls?.length&&!message.content?.trim())return {reason:'empty_response'} as const;
  return {message} as const;
}
