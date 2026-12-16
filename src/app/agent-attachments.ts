import { attachmentSchema, maxAttachmentImage, maxAttachmentPdf, maxAttachmentText, type AgentAttachment } from '../site/agent';

const textExtensions = /\.(?:txt|md|markdown|csv|tsv|json|jsonc|ya?ml|xml|html?|css|jsx?|tsx?|sql|toml|log)$/i;

function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('La pièce jointe n’a pas pu être lue.'));
    reader.readAsDataURL(blob);
  });
}

async function referenceImage(file: File) {
  if (file.size > 5_000_000) throw new Error('Les images jointes doivent peser au plus 5 Mo avant optimisation.');
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('Cette image ne peut pas être décodée.'); });
  try {
    if (bitmap.width * bitmap.height > 32_000_000) throw new Error('Cette image dépasse 32 mégapixels. Réduisez-la avant de la joindre.');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('L’optimisation d’images n’est pas disponible dans ce navigateur.');
    for (const [size, quality] of [[1400, .86], [1152, .78], [900, .7]]) {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', quality);
      if (data.length <= maxAttachmentImage) return data;
    }
    throw new Error('Cette image est trop lourde après optimisation.');
  } finally { bitmap.close(); }
}

export async function prepareAttachment(file: File): Promise<AgentAttachment> {
  const name = file.name.replace(/[\u0000-\u001f\u007f/\\]/g, '_').trim().slice(0, 100) || 'Pièce jointe';
  if (!file.size) throw new Error(`${name} est vide.`);
  if (/^image\/(jpeg|png|webp)$/.test(file.type) || /\.(png|jpe?g|webp)$/i.test(name)) return attachmentSchema.parse({ kind: 'image', name, data: await referenceImage(file) });
  if (file.type === 'application/pdf' || /\.pdf$/i.test(name)) {
    if (file.size > 1_080_000) throw new Error('Les PDF joints sont limités à 1,08 Mo.');
    if (!/^%PDF-[12]\.\d/.test(await file.slice(0, 8).text()) || !(await file.slice(-1024).text()).includes('%%EOF')) throw new Error(`${name} n’est pas un PDF valide.`);
    const data = await dataUrl(new Blob([file], { type: 'application/pdf' }));
    if (data.length > maxAttachmentPdf) throw new Error('Le PDF dépasse la taille acceptée.');
    return attachmentSchema.parse({ kind: 'pdf', name, data });
  }
  if (file.type.startsWith('text/') || textExtensions.test(name)) {
    if (file.size > maxAttachmentText) throw new Error('Les pièces jointes texte sont limitées à 24 ko par fichier.');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
    catch { throw new Error(`${name} n’est pas encodé en UTF‑8.`); }
    if (text.includes('\0')) throw new Error(`${name} n’est pas un fichier texte.`);
    return attachmentSchema.parse({ kind: 'text', name, text });
  }
  throw new Error(`Format non pris en charge : ${name}. Joignez du texte UTF‑8, un PDF, ou une image PNG, JPEG ou WebP.`);
}
