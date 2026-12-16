import { maxImageBytes } from '../site/document';
import type { ImageProfile } from '../site/media';
import { HttpError, imageType, readBytes } from './http';

type Variant = { bytes: Uint8Array; width: number; height: number };
type Upload = { bytes: Uint8Array; type: string; profile?: ImageProfile; variants?: Variant[] };

export function webpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 30 || imageType(bytes) !== 'image/webp') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) + 8 !== bytes.length || view.getUint32(16, true) + 20 > bytes.length) return null;
  const tag = String.fromCharCode(...bytes.subarray(12, 16));
  if (tag === 'VP8X') return { width: 1 + (bytes[24] | bytes[25] << 8 | bytes[26] << 16), height: 1 + (bytes[27] | bytes[28] << 8 | bytes[29] << 16) };
  if (tag === 'VP8L' && bytes[20] === 47) {
    const size = view.getUint32(21, true);
    return { width: 1 + (size & 0x3fff), height: 1 + (size >>> 14 & 0x3fff) };
  }
  if (tag === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 42) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  return null;
}

export async function readImageUpload(request: Request): Promise<Upload> {
  const declared = request.headers.get('Content-Type') ?? '';
  if (!declared.startsWith('multipart/form-data;')) {
    const bytes = await readBytes(request, maxImageBytes);
    const type = imageType(bytes);
    if (!type || declared !== type) throw new HttpError(415, 'Choisissez une image JPEG, PNG ou WebP valide.');
    return { bytes, type };
  }
  const body = await readBytes(request, maxImageBytes + 16 * 1024);
  const invalid = () => new HttpError(415, 'Le format d’image optimisé est invalide.');
  let data: FormData;
  try { data = await new Response(body, { headers: { 'Content-Type': declared } }).formData(); }
  catch { throw invalid(); }
  async function read(file: FormDataEntryValue): Promise<Variant> {
    if (typeof file === 'string' || file.type !== 'image/webp' || file.size > maxImageBytes) throw invalid();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const shape = webpDimensions(bytes);
    if (!shape || !shape.width || !shape.height || shape.width > 1600 || shape.height > 2200) throw invalid();
    return { ...shape, bytes };
  }
  const entries = [...data.entries()];
  if (!entries.length || entries.length > 3 || new Set(entries.map(([key]) => key)).size !== entries.length) throw invalid();
  const master = data.get('main');
  if (!master) throw invalid();
  const main = await read(master);
  const variants: Variant[] = [];
  let total = main.bytes.byteLength;
  for (const [key, value] of entries) {
    if (key === 'main') continue;
    const variant = await read(value);
    if (!['w480', 'w960'].includes(key) || key !== `w${variant.width}` || variant.width >= main.width || Math.abs(variant.height - main.height * variant.width / main.width) > 1.8) throw invalid();
    variants.push(variant);
    total += variant.bytes.byteLength;
  }
  if (total > maxImageBytes) throw new HttpError(413, 'Les fichiers optimisés dépassent 5 Mo.');
  return { bytes: main.bytes, type: 'image/webp', profile: { width: main.width, height: main.height, variants: variants.map(item => item.width).sort((a,b) => a - b) }, variants };
}
