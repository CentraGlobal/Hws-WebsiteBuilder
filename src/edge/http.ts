export class HttpError extends Error {
  status:number;
  constructor(status: number, message: string) { super(message); this.status=status; }
}

export const json = (data: unknown, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

export async function readBytes(request: Pick<Request, 'headers' | 'body'>, max: number) {
  if (Number(request.headers.get('Content-Length')) > max) throw new HttpError(413, 'Ce fichier ou document est trop volumineux.');
  if (!request.body) throw new HttpError(400, 'Données manquantes.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new HttpError(413, 'Ce fichier ou document est trop volumineux.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function readJson(request: Pick<Request, 'headers' | 'body'>, max = 768 * 1024): Promise<unknown> {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') throw new HttpError(415, 'Format JSON attendu.');
  const body = await readBytes(request, max);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
  catch { throw new HttpError(400, 'JSON invalide.'); }
}

export const tokenPattern = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
export const sitePattern = `/s/(${tokenPattern})`;

export function imageType(bytes: Uint8Array) {
  if (bytes.length > 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)) return 'image/png';
  if (bytes.length > 10 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217) return 'image/jpeg';
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length > 20 && tag(0) === 'RIFF' && tag(8) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(tag(12))) return 'image/webp';
  return null;
}
