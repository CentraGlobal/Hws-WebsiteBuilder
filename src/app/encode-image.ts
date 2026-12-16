import { imageTypes, maxImageBytes } from '../site/document';
import { responsiveWidths } from '../site/media';

export async function responsiveImage(file: File): Promise<FormData> {
  if (!imageTypes.some(type => type === file.type) || file.size > maxImageBytes) throw new Error('Choisissez une image JPEG, PNG ou WebP de 5 Mo maximum.');
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error('Ce fichier image ne peut pas être lu.'); }
  try {
    if (bitmap.width * bitmap.height > 48_000_000) throw new Error('L’image dépasse 48 mégapixels. Réduisez sa taille avant l’importation.');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('L’optimisation d’images est indisponible dans ce navigateur.');
    const original = Math.min(bitmap.width, 1600, Math.max(1, Math.floor(bitmap.width * 2200 / bitmap.height)));
    const sizes = [...responsiveWidths.filter(width => width < original), original];
    const data = new FormData();
    let total = 0;
    for (const width of sizes) {
      canvas.width = width;
      canvas.height = Math.max(1, Math.round(width * bitmap.height / bitmap.width));
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', width < 600 ? 0.78 : 0.82));
      if (!blob || blob.type !== 'image/webp') throw new Error('Ce navigateur ne peut pas exporter en WebP.');
      total += blob.size;
      if (total > maxImageBytes) throw new Error('Les images optimisées dépassent 5 Mo. Essayez un fichier moins détaillé.');
      data.set(width === original ? 'main' : `w${width}`, blob, `${width}.webp`);
    }
    return data;
  } finally { bitmap.close(); }
}
