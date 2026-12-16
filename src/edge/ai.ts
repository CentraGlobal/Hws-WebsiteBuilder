import type { ChatInput, Turn } from '../site/assistant';
import type { AgentAttachment } from '../site/agent';

export interface CopyProvider {
  suggest(before: string, input: ChatInput, history: Turn[], budget: number, attachments?: readonly AgentAttachment[]): Promise<string>;
}

// Fixture locale, sans appel IA ni dépense. L’implémentation est substituable côté serveur.
export const demoProvider: CopyProvider = {
  async suggest(before, input, history, budget) {
    const fr = input.lang === 'fr';
    const direct = input.model === 'demo-direct';
    const last = history.findLast(turn => turn.section === input.section && turn.field === input.field && turn.lang === input.lang);
    const reuse = /^(suite|continue|repars de la dernière|use the last)/i.test(input.prompt);
    const source = (reuse && last ? last.suggestion : before).trim().replace(/[.!?]+$/, '');
    const quoted = input.prompt.match(/[«“"]([^»”"]+)[»”"]/u)?.[1]?.trim();
    let result = quoted ?? source;
    if (!quoted && (input.field === 'heading' || input.field === 'eyebrow')) {
      const lead = fr
        ? (input.tone === 'Chaleureux' ? 'Bienvenue · ' : direct ? 'Découvrez · ' : 'Un autre regard · ')
        : (input.tone === 'Chaleureux' ? 'Welcome · ' : direct ? 'Discover · ' : 'A new perspective · ');
      result = `${lead}${source}`;
    } else if (!quoted && input.field === 'body') {
      const lead = fr
        ? (input.tone === 'Professionnel' ? 'Notre approche : ' : direct ? 'En quelques mots : ' : 'Prenez un instant pour découvrir ceci : ')
        : (input.tone === 'Professionnel' ? 'Our approach: ' : direct ? 'In short: ' : 'Take a moment to discover this: ');
      result = `${lead}${source}.`;
    }
    let bounded = '';
    for (const char of result.trim() || (fr ? 'Nouvelle proposition' : 'New suggestion')) {
      if (bounded.length + char.length > budget) break;
      bounded += char;
    }
    return bounded;
  },
};
