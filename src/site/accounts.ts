import {z} from 'zod';

export const role=z.enum(['owner','editor','viewer']);
const id=z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const email=z.string().trim().max(254).toLowerCase().pipe(z.email());
const name=z.string().trim().min(1).max(70);
const password=z.string().min(12).max(128);
const otp=z.string().regex(/^\d{6}$/);
const memberRole=z.enum(['viewer','editor']);
export const principal=z.strictObject({workspaceId:id,role,projectId:z.uuid().optional(),contextId:id.optional()});
export type Principal=z.infer<typeof principal>;
export const commands={
  register:z.strictObject({email,name,password,termsVersion:z.string().regex(/^[\w.-]{1,64}$/).optional()}),login:z.strictObject({email,password:z.string().min(1).max(128)}),
  resend:z.strictObject({email}),verify:z.strictObject({email,otp}),forgot:z.strictObject({email}),
  reset:z.strictObject({email,otp,password}),logout:z.strictObject({}),others:z.strictObject({}),
  profile:z.strictObject({name}),remove:z.strictObject({password}),
  enable:z.strictObject({password}),disable:z.strictObject({password}),challenge:z.strictObject({otp}),
  invite:z.strictObject({email,role:memberRole,projectId:z.uuid().optional()}),
  accept:z.strictObject({id:z.uuid()}),switch:z.strictObject({id:z.uuid().nullable()}),
  revoke:z.strictObject({id:z.uuid()}),role:z.strictObject({id:z.uuid(),role:memberRole}),
};
export type Command=keyof typeof commands;
const grant=z.object({id:z.uuid(),email,role:memberRole,projectId:z.uuid().nullable(),accepted:z.boolean()});
export const profile=z.object({name,email,role,contextId:id,projectId:z.uuid().optional(),twoFactor:z.boolean(),provider:z.literal('access').optional(),
  active:z.uuid().nullable(),shared:z.array(grant),members:z.array(grant)});
export type Profile=z.infer<typeof profile>;
export const accountReply=z.object({step:z.enum(['verify','login','challenge','reset','done']).optional(),profile:profile.nullable().optional()});
