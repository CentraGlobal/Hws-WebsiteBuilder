/// <reference types="@cloudflare/workers-types" />
import { offers, topup, trial, type CommerceSummary, type CreditSource, type Offer, type UsageItem } from '../site/commerce.ts';
import { HttpError } from './http.ts';

const day = 86_400_000;
export const developmentProjectLimit = 24;
const walletKey = 'commerce:wallet';
const subscriptionKey = 'commerce:subscription';
const trialKey = 'commerce:trial';
type KV = DurableObjectStorage['kv'];
type Pack = { id: string; kind: CreditSource; balance: number; expiresAt: number | null };
type Allocation = { id: string; amount: number };
type Usage = UsageItem & { allocations: Allocation[] };
export type Access = { status: CommerceSummary['status']; until: number | null; plan: Offer | null; canEdit: boolean; canPublish: boolean; limit: number };
export type SubscriptionState = { id: string; customer: string; plan: Offer; status: 'active' | 'past_due' | 'ended'; until: number; version: number };

export function commerceMode(env: { DEMO_MODE?: string; HWS_RUNTIME?: string; HWS_COMMERCE?: string }) {
  return env.HWS_RUNTIME === 'authenticated' || env.HWS_COMMERCE === 'trial';
}
const inDate = (p: Pack, now: number) => p.expiresAt === null || p.expiresAt > now;
export const getSubscription = (store: KV) => store.get<SubscriptionState>(subscriptionKey);

export function status(store: KV, enforce: boolean, now: number, startTrial = true): Access {
  if (!enforce) return { status: 'development', until: null, plan: null, canEdit: true, canPublish: true, limit: developmentProjectLimit };
  const sub = getSubscription(store);
  if (sub) {
    const active = sub.status === 'active' && sub.until > now;
    return { status: active ? 'active' : sub.status === 'past_due' ? 'past_due' : 'expired', until: sub.until, plan: sub.plan, canEdit: active, canPublish: active, limit: offers[sub.plan].projects };
  }
  let until = store.get<number>(trialKey);
  if (!until && startTrial) {
    until = now + trial.days * day;
    store.put(trialKey, until);
    store.put<Pack[]>(walletKey, [...(store.get<Pack[]>(walletKey) ?? []), { id: 'trial', kind: 'trial', balance: trial.credits, expiresAt: until }]);
  }
  const open = !!until && until > now;
  return { status: open ? 'trial' : 'expired', until: until ?? null, plan: null, canEdit: open, canPublish: false, limit: trial.projects };
}

export function updateSubscription(store: KV, next: SubscriptionState, now: number) {
  const previous = getSubscription(store);
  if(previous&&previous.customer!==next.customer)return false;
  if (previous && (next.version < previous.version || (previous.id !== next.id && previous.status !== 'ended' && previous.until > now))) return false;
  if (previous?.status === 'ended' && previous.id === next.id && next.status !== 'ended') return false;
  store.put(subscriptionKey, next);
  // Per workspace, not per renewal/replayed event: the HWS welcome grant is one-time.
  if (next.status === 'active' && next.until > now && !store.get('commerce:welcome')) {
    store.put('commerce:welcome', true);
    const packs = (store.get<Pack[]>(walletKey) ?? []).filter(pack => pack.kind !== 'trial' && inDate(pack, now));
    store.put<Pack[]>(walletKey, [...packs, { id: 'hosting', kind: 'hosting', balance: offers[next.plan].welcomeCredits, expiresAt: null }]);
  }
  return true;
}

export function addTopup(store: KV, id: string, customer: string, paidAt: number, now: number) {
  const marker = `commerce:topup:${id}`;
  if (store.get(marker) || store.get(`commerce:refunded:${id}`)) return false;
  if (getSubscription(store)?.customer !== customer) throw new HttpError(409, 'Le client de la recharge ne correspond pas à cet espace.');
  const packs = (store.get<Pack[]>(walletKey) ?? []).filter(pack => inDate(pack, now));
  if (packs.length >= 128) throw new HttpError(409, 'Trop de lots actifs. Contactez HWS.');
  store.put(marker, paidAt);
  const expiresAt = paidAt + topup.days * day;
  if (expiresAt > now) store.put(walletKey, [...packs, { id, kind: 'topup', balance: topup.credits, expiresAt } satisfies Pack]);
  return true;
}

export function revokeTopup(store: KV, id: string) {
  store.put(`commerce:refunded:${id}`, true);
  store.put(walletKey, (store.get<Pack[]>(walletKey) ?? []).filter(pack => pack.id !== id));
}

export function debit(store: KV, id: string, units: number, model: string, now: number) {
  const key = `commerce:usage:${id}`;
  const existing = store.get<Usage>(key);
  if (existing && existing.state !== 'returned') throw new HttpError(409, 'Cette demande a déjà été facturée ou est en cours de vérification.');
  if (!Number.isSafeInteger(units) || units <= 0 || units > 1000) throw new HttpError(503, 'Coût du modèle indisponible.');
  const packs = (store.get<Pack[]>(walletKey) ?? []).filter(pack => inDate(pack, now)).sort((a,b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
  if (packs.reduce((sum, pack) => sum + pack.balance, 0) < units) throw new HttpError(402, 'Crédits IA insuffisants. Consultez Offre et crédits.');
  let left = units;
  const allocations: Allocation[] = [];
  for (const pack of packs) {
    if (!left) break;
    const amount = Math.min(left, pack.balance);
    if (!amount) continue;
    pack.balance -= amount; left -= amount; allocations.push({ id: pack.id, amount });
  }
  store.put(walletKey, packs);
  store.put<Usage>(key, { id, at: now, units, model, state: 'pending', allocations });
  const recent = (store.get<string[]>('commerce:recent-usage') ?? []).filter(recentId => recentId !== id);
  store.put('commerce:recent-usage', [id, ...recent].slice(0, 20));
}

export function settle(store: KV, id: string, ok: boolean, now: number, actual?:number) {
  const key = `commerce:usage:${id}`;
  const row = store.get<Usage>(key);
  if (!row || row.state !== 'pending') return;
  const charged=ok?actual??row.units:0;
  if(!Number.isSafeInteger(charged)||charged<0||charged>row.units)throw new HttpError(409,'Montant incohérent.');
  if (charged<row.units) {
    const packs = store.get<Pack[]>(walletKey) ?? [];
    let refund=row.units-charged;
    for (const allocation of [...row.allocations].reverse()) {
      const amount=Math.min(allocation.amount,refund);refund-=amount;
      const pack = packs.find(item => item.id === allocation.id && inDate(item, now));
      if (pack) pack.balance += amount;
    }
    store.put(walletKey, packs);
  }
  store.put(key, { ...row, units:ok?charged:row.units, state: ok ? 'spent' : 'returned' });
}

export function wallet(store: KV, now: number) {
  const packs = (store.get<Pack[]>(walletKey) ?? []).filter(pack => inDate(pack, now)).map(({ kind, balance, expiresAt }) => ({ kind, balance, expiresAt }));
  const usage = (store.get<string[]>('commerce:recent-usage') ?? []).flatMap(id => {
    const item = store.get<Usage>(`commerce:usage:${id}`);
    return item ? [{ id, at: item.at, units: item.units, model: item.model, state: item.state,project:item.project,input:item.input,output:item.output }] : [];
  });
  return { packs, usage, credits: packs.reduce((sum, pack) => sum + pack.balance, 0) };
}
