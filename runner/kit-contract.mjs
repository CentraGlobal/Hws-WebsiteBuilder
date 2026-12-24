import {z} from 'zod';

// Shared across the Docker and Cloudflare adapters. No Node process APIs here.
export const normalizedImage=z.strictObject({width:z.int().min(1).max(2560),height:z.int().min(1).max(2560),data:z.string().min(4).max(5333336).base64()});
const size=z.array(z.int().positive()).length(2),delta=z.number().min(0).max(100);
export const comparison=z.strictObject({referenceSize:size,previewSize:size,meanDelta:delta,regions:z.array(delta).length(9)});
export const proof=z.object({report:z.object({title:z.string().max(220),lang:z.string().max(100),description:z.string().max(360),
  changed:z.boolean().optional(),
  change:comparison.optional(),
  views:z.array(z.object({path:z.string().max(300),lang:z.string().max(80),width:z.int().min(320).max(1920),
    issues:z.array(z.string().max(200)).max(40),warnings:z.array(z.string().max(200)).max(16),
    buttons:z.int().nonnegative(),controls:z.int().nonnegative(),forms:z.int().nonnegative(),images:z.int().nonnegative(),animations:z.int().nonnegative()})).max(22).optional(),
  layout:z.object({height:z.number(),viewport:z.number(),smallTargets:z.int().nonnegative(),landmarks:z.array(z.object({
    tag:z.string().max(12),box:z.array(z.number()).length(4),font:z.string().max(90),size:z.string().max(40),
  })).max(24)}).optional(),
  images:z.object({elements:z.int().nonnegative(),uniqueSources:z.int().nonnegative(),loaded:z.int().nonnegative(),broken:z.int().nonnegative(),pending:z.int().nonnegative(),
    visible:z.int().nonnegative().optional(),backgrounds:z.int().nonnegative().optional(),missingBackgrounds:z.int().nonnegative().optional(),
    videos:z.int().nonnegative().optional(),failedVideos:z.int().nonnegative().optional(),failedFonts:z.int().nonnegative().optional(),placeholders:z.int().nonnegative().optional()}).optional(),
  canonical:z.string().max(400),h1:z.number().int().nonnegative(),overflow:z.boolean(),width:z.number().int(),path:z.string().max(300),
  text:z.string().max(3800),actions:z.number().int(),controls:z.array(z.array(z.string().max(150))).max(30),errors:z.array(z.string().max(260)).max(6)}),
  capture:z.string().max(1_800_000).startsWith('/9j/').base64()});
export const journey=z.strictObject({width:z.number().int().min(320).max(1920),route:z.string().max(320).regex(/^\/(?!\/)[^\\\u0000-\u001f]*$/),
  actions:z.array(z.strictObject({action:z.enum(['click','fill','press','select','hover','scroll','visible','hidden','checked','text']),selector:z.string().min(1).max(200),value:z.string().max(500).default('')})).max(12)});
