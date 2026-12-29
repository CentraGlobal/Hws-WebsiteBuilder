import { z } from 'zod';
import { chargeIds, offerIds, type Charge, type Offer } from '../site/commerce';
import type { SubscriptionState } from './commerce';
import { HttpError, readBytes } from './http';

export type StripeEnv = { STRIPE_SECRET_KEY?: string; STRIPE_WEBHOOK_SECRET?: string; STRIPE_PRICES?: string };
const apiVersion = '2025-09-30.clover';
const keys = z.object({ essential: z.string(), studio: z.string(), agency: z.string(), credits: z.string() }).strict();
export function stripeConfig(env: StripeEnv) {
  if (!/^(?:sk|rk)_(?:test|live)_\w+$/.test(env.STRIPE_SECRET_KEY ?? '') || !/^whsec_\w+$/.test(env.STRIPE_WEBHOOK_SECRET ?? '')) return null;
  try {
    const prices = keys.parse(JSON.parse(env.STRIPE_PRICES ?? ''));
    if (Object.values(prices).some(id => !/^price_\w+$/.test(id)) || new Set(Object.values(prices)).size !== chargeIds.length) return null;
    return { key: env.STRIPE_SECRET_KEY!, webhook: env.STRIPE_WEBHOOK_SECRET!, prices, live: env.STRIPE_SECRET_KEY!.includes('_live_') };
  } catch { return null; }
}
type Config = NonNullable<ReturnType<typeof stripeConfig>>;
const workspaceId = z.string().regex(/^[\w-]{1,128}$/);
const customerId = z.string().regex(/^cus_\w+$/);
const subscriptionId = z.string().regex(/^sub_\w+$/);
const checkoutId = z.string().regex(/^cs_(?:test|live)_\w+$/);
const paymentId = z.string().regex(/^pi_\w+$/);
const eventSchema = z.object({ id: z.string().regex(/^evt_\w+$/), created: z.number().int().positive(), type: z.string(), livemode: z.boolean(), data: z.object({ object: z.record(z.string(), z.unknown()) }) });

export async function signedEvent(request: Request, config: Config, now = Date.now()) {
  const signature = request.headers.get('Stripe-Signature') ?? '';
  const invalid = () => new HttpError(400, 'Signature Stripe invalide.');
  if (signature.length > 2048) throw invalid();
  const pairs = signature.split(',').map(value => value.trim());
  const t = pairs.find(entry => /^t=\d{1,12}$/.test(entry))?.slice(2);
  const digests = pairs.filter(entry => /^v1=[0-9a-f]{64}$/i.test(entry)).map(entry => entry.slice(3));
  if (!t || !digests.length || Math.abs(now / 1000 - Number(t)) > 300) throw invalid();
  const body = await readBytes(request, 256 * 1024);
  const enc = new TextEncoder();
  const prefix = enc.encode(`${t}.`);
  const raw = new Uint8Array(prefix.length + body.length); raw.set(prefix); raw.set(body, prefix.length);
  const key = await crypto.subtle.importKey('raw', enc.encode(config.webhook), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  let valid = false;
  for (const digest of digests) {
    const bytes = Uint8Array.from(digest.match(/../g)!, value => Number.parseInt(value, 16));
    if (await crypto.subtle.verify('HMAC', key, bytes, raw)) { valid = true; break; }
  }
  if (!valid) throw invalid();
  let parsed: z.infer<typeof eventSchema>;
  try { parsed = eventSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))); }
  catch { throw new HttpError(400, 'Événement Stripe invalide.'); }
  if (parsed.livemode !== config.live) throw invalid();
  return parsed;
}

export class StripeClient {
  constructor(private readonly config: Config, private readonly transport: typeof fetch = fetch) {}
  private async request(path: string, form?: URLSearchParams, idempotency?: string) {
    const headers = new Headers({ Authorization: `Bearer ${this.config.key}`, 'Stripe-Version': apiVersion });
    if (form) headers.set('Content-Type', 'application/x-www-form-urlencoded');
    if (idempotency) headers.set('Idempotency-Key', idempotency);
    const failure = () => new HttpError(502, 'Le service de paiement est indisponible. Réessayez.');
    try {
      const send=this.transport;
      const response = await send(`https://api.stripe.com/v1/${path}`, { method: form ? 'POST' : 'GET', body: form, headers, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw failure(); }
      const bytes = await readBytes(response, 256 * 1024);
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch { throw failure(); }
  }
  async checkout(origin: string, workspace: string, charge: Charge, customer: string | undefined, nonce: string, expires: number) {
    const params = new URLSearchParams({ mode: charge === 'credits' ? 'payment' : 'subscription', client_reference_id: workspace,
      success_url: `${origin}/?vue=offre&paiement=retour`, cancel_url: `${origin}/?vue=offre`, expires_at: String(Math.floor(expires / 1000)),
      'line_items[0][price]': this.config.prices[charge], 'line_items[0][quantity]': '1', 'metadata[hws_workspace]': workspace, 'metadata[hws_charge]': charge });
    if (customer) params.set('customer', customerId.parse(customer));
    if (charge !== 'credits') params.set('subscription_data[metadata][hws_workspace]', workspace);
    else {
      params.set('payment_intent_data[metadata][hws_workspace]', workspace);
      params.set('payment_intent_data[metadata][hws_charge]', 'credits');
      params.set('invoice_creation[enabled]', 'true');
    }
    const data = z.object({ url: z.string() }).safeParse(await this.request('checkout/sessions', params, `hws:${nonce}`));
    if (!data.success) throw new HttpError(502, 'Stripe n’a pas retourné de lien de paiement.');
    return hosted(data.data.url, 'checkout.stripe.com');
  }
  async portal(origin: string, customer: string) {
    const data = z.object({ url: z.string() }).safeParse(await this.request('billing_portal/sessions', new URLSearchParams({ customer: customerId.parse(customer), return_url: `${origin}/?vue=offre` })));
    if (!data.success) throw new HttpError(502, 'Le portail de facturation est indisponible.');
    return hosted(data.data.url, 'billing.stripe.com');
  }
  async subscription(id: string, version: number) {
    const raw = await this.request(`subscriptions/${subscriptionId.parse(id)}`);
    const schema = z.object({ id: subscriptionId, customer: customerId, status: z.string(), metadata: z.object({ hws_workspace: workspaceId }), items: z.object({ data: z.array(z.object({ price: z.object({ id: z.string() }), current_period_end: z.number().int().positive() })).length(1) }) });
    const result = schema.safeParse(raw);
    if (!result.success||result.data.id!==id) throw new HttpError(422, 'Abonnement HWS non reconnu.');
    const entry = result.data;
    const first = entry.items.data[0];
    const plan = offerIds.find(id => this.config.prices[id] === first.price.id);
    if (!plan) throw new HttpError(422, 'Ce tarif Stripe n’est pas associé à une offre HWS.');
    const sub: SubscriptionState = { id: entry.id, customer: entry.customer, plan, status: entry.status === 'active' ? 'active' : ['past_due', 'unpaid', 'incomplete'].includes(entry.status) ? 'past_due' : 'ended', until: first.current_period_end * 1000, version };
    return { workspace: entry.metadata.hws_workspace, sub };
  }
  async topup(id: string) {
    id = checkoutId.parse(id);
    const params = new URLSearchParams({ 'expand[0]': 'line_items', 'expand[1]': 'payment_intent.latest_charge' });
    const raw = await this.request(`checkout/sessions/${id}?${params}`);
    const checked = z.object({ id: checkoutId, mode: z.literal('payment'), payment_status: z.literal('paid'), status: z.literal('complete'), customer: customerId,
      client_reference_id: workspaceId, metadata: z.object({ hws_workspace: workspaceId, hws_charge: z.literal('credits') }),
      payment_intent: z.object({ id: paymentId, status: z.literal('succeeded'), latest_charge: z.object({ created: z.number().int().positive(), amount_refunded: z.literal(0), disputed: z.literal(false) }) }),
      line_items: z.object({ data: z.array(z.object({ quantity: z.literal(1), price: z.object({ id: z.literal(this.config.prices.credits) }) })).length(1) }),
    }).safeParse(raw);
    if (!checked.success || checked.data.id !== id || checked.data.client_reference_id !== checked.data.metadata.hws_workspace) return null;
    return { workspace: checked.data.client_reference_id, id: checked.data.payment_intent.id, customer: checked.data.customer, at: checked.data.payment_intent.latest_charge.created * 1000 };
  }
  async refundOwner(id: string) {
    const result = z.object({ id: paymentId, metadata: z.object({ hws_workspace: workspaceId, hws_charge: z.literal('credits') }) }).safeParse(await this.request(`payment_intents/${paymentId.parse(id)}`));
    return result.success && result.data.id === id ? { workspace: result.data.metadata.hws_workspace, id } : null;
  }
}

function hosted(raw: string, host: string) {
  try { const url = new URL(raw); if (url.origin === `https://${host}` && !url.username && !url.password) return url.href; } catch { /* reject */ }
  throw new HttpError(502, 'Lien de paiement non reconnu.');
}

export function stripeAction(event: Awaited<ReturnType<typeof signedEvent>>) {
  const item = event.data.object;
  if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed') {
    const parsed = z.object({ parent: z.object({ subscription_details: z.object({ subscription: subscriptionId, metadata: z.object({ hws_workspace: workspaceId }) }) }) }).safeParse(item);
    if (parsed.success) return { kind: 'subscription' as const, id: parsed.data.parent.subscription_details.subscription, version: event.created };
  }
  if (['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','customer.subscription.paused','customer.subscription.resumed'].includes(event.type)) {
    const metadata = z.object({ hws_workspace: workspaceId }).safeParse(item.metadata);
    const id = subscriptionId.safeParse(item.id);
    if (metadata.success && id.success) return { kind: 'subscription' as const, id: id.data, version: event.created };
  }
  if (['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)) {
    const metadata = z.object({ hws_workspace: workspaceId, hws_charge: z.literal('credits') }).safeParse(item.metadata);
    const id = checkoutId.safeParse(item.id);
    if (metadata.success && id.success && item.payment_status === 'paid') return { kind: 'topup' as const, id: id.data };
  }
  if (['charge.refunded', 'charge.dispute.created'].includes(event.type)) {
    const id = paymentId.safeParse(item.payment_intent);
    if (id.success) return { kind: 'refund' as const, id: id.data };
  }
  return null;
}
