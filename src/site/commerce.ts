export const offers = {
  essential: { label: 'Essentiel', projects: 1, welcomeCredits: 250, description: 'Pour lancer votre site.' },
  studio: { label: 'Studio', projects: 1, welcomeCredits: 500, description: 'Pour enrichir votre site avec l’IA.' },
  agency: { label: 'Agence', projects: 1, welcomeCredits: 1000, description: 'Pour les modifications fréquentes de votre site.' },
} as const;
export const offerIds = ['essential', 'studio', 'agency'] as const;
export type Offer = typeof offerIds[number];
export const chargeIds = [...offerIds, 'credits'] as const;
export type Charge = typeof chargeIds[number];
export const trial = { days: 7, projects: 1, credits: 250 } as const;
export const topup = { credits: 500, days: 90 } as const;
export type CreditSource = 'trial' | 'hosting' | 'topup' | 'adjustment';
export type UsageItem = { id: string; at: number; units: number; model: string; state: 'pending' | 'spent' | 'returned';project?:string;input?:number;output?:number };
export type CommerceSummary = {
  status: 'development' | 'trial' | 'active' | 'expired' | 'past_due';
  until: number | null;
  plan: Offer | null;
  projects: number;
  limit: number;
  canEdit: boolean;
  canPublish: boolean;
  credits: number | null;
  enabled: Charge[];
  canManage: boolean;
  hasPortal: boolean;
  suspended?:boolean;
};
