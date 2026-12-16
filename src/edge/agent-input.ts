import { isVisual, type AgentAttachment, type ReasoningEffort } from '../site/agent';
import type { ModelOption } from '../site/assistant';
import { HttpError, imageType } from './http';

export function checkAgentInput(model: ModelOption, variant: ReasoningEffort | undefined, items: readonly AgentAttachment[]) {
  if (variant && !model.reasoningEfforts?.includes(variant)) throw new HttpError(422, 'Cette variante n’est pas prise en charge par le modèle sélectionné.');
  if (items.some(isVisual) && !model.vision) throw new HttpError(422, 'Ce modèle n’accepte pas les images ni les captures. Choisissez un modèle compatible ou retirez-les.');
  if (items.some(item => item.kind === 'pdf') && !model.pdf) throw new HttpError(422, 'Ce modèle n’accepte pas les PDF. Choisissez un modèle compatible ou joignez le texte du document.');
  let textBytes = 0;
  for (const item of items) {
    if (item.kind === 'text') { textBytes += new TextEncoder().encode(item.text).length; continue; }
    const [prefix, payload] = item.data.split(',', 2);
    let bytes: string;
    try { bytes = atob(payload); } catch { throw new HttpError(422, 'L’encodage d’une pièce jointe est invalide.'); }
    if (item.kind === 'pdf') {
      if (!/^%PDF-[12]\.\d/.test(bytes) || !bytes.slice(-1024).includes('%%EOF')) throw new HttpError(422, 'Le document joint n’est pas un PDF valide.');
    } else {
      // Inspect only the bytes needed for the MIME check; never decode or execute attachments on the Worker.
      const header = Uint8Array.from(bytes.slice(0, 32) + bytes.slice(-2), value => value.charCodeAt(0));
      if (`data:${imageType(header)};base64` !== prefix) throw new HttpError(422, 'Le contenu de l’image ne correspond pas à son format.');
    }
  }
  if (textBytes > 48_000) throw new HttpError(413, 'Les fichiers texte joints dépassent ensemble 48 ko.');
}
