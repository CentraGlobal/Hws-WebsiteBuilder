export const offers = {
  essential: { label: 'Essentiel', projects: 3, welcomeCredits: 250, description: 'Pour lancer et gérer vos premiers sites.' },
  studio: { label: 'Studio', projects: 12, welcomeCredits: 500, description: 'Pour gérer un portefeuille de sites.' },
  agency: { label: 'Agence', projects: 24, welcomeCredits: 1000, description: 'Pour gérer plusieurs projets clients.' },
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
  packs: { kind: CreditSource; balance: number; expiresAt: number | null }[];
  usage: UsageItem[];
  enabled: Charge[];
  canManage: boolean;
  hasPortal: boolean;
  suspended?:boolean;
  budget?:{daily:number;mission:number;used:number;pending:number;prices:{model:string;reserve:number;inputPerThousand:number;outputPerThousand:number}[]};
};
