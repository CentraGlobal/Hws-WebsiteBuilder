import { expect, test } from '@playwright/test';
import { addTopup, debit, revokeTopup, settle, status, updateSubscription, wallet, type SubscriptionState } from '../src/edge/commerce';
import { signedEvent, stripeAction, stripeConfig, StripeClient } from '../src/edge/stripe';

function memory() {
  const entries = new Map<string, unknown>();
  return { get: (key: string) => structuredClone(entries.get(key)), put: (key: string, value: unknown) => entries.set(key, structuredClone(value)) } as unknown as DurableObjectStorage['kv'];
}
const day = 86_400_000;
const now = 1_797_202_000_000;
const active: SubscriptionState = { id: 'sub_fixture', customer: 'cus_fixture', plan: 'essential', status: 'active', until: now + 31 * day, version: 1 };

test('essai : 7 jours, un crédit d’accueil unique, date fixe et aucune publication', () => {
  const kv = memory();
  expect(status(kv, true, now)).toMatchObject({ status: 'trial', limit: 1, canEdit: true, canPublish: false, until: now + 7 * day });
  status(kv, true, now + day);
  expect(wallet(kv, now + day).credits).toBe(250);
  expect(status(kv, true, now + 7 * day)).toMatchObject({ status: 'expired', canEdit: false, canPublish: false });
  expect(wallet(kv, now + 7 * day).credits).toBe(0);
});

test('abonnement, expiration et ordre des événements : renouveler ne regonfle pas les crédits', () => {
  const kv = memory();
  expect(updateSubscription(kv, active, now)).toBe(true);
  expect(status(kv, true, now)).toMatchObject({ status: 'active', limit: 3, canPublish: true });
  debit(kv, 'msg', 8, 'Modèle de recette', now);
  settle(kv, 'msg', true, now);
  expect(updateSubscription(kv, { ...active, version: 2, until: now + 60 * day }, now)).toBe(true);
  expect(wallet(kv, now).credits).toBe(242);
  updateSubscription(kv, { ...active, version: 3, status: 'ended' }, now);
  expect(updateSubscription(kv, { ...active, version: 2 }, now)).toBe(false);
  expect(status(kv, true, now)).toMatchObject({ status: 'expired', canPublish: false });
});

test('recharges : déduplication, consommation par expiration puis restitution et remboursement', () => {
  const kv = memory(); updateSubscription(kv, active, now);
  expect(addTopup(kv, 'pi_a', active.customer, now, now)).toBe(true);
  expect(addTopup(kv, 'pi_a', active.customer, now, now)).toBe(false);
  expect(wallet(kv, now).credits).toBe(750);
  debit(kv, 'msg1', 120, 'Modèle', now);
  expect(wallet(kv, now).packs.find(p => p.kind === 'topup')?.balance).toBe(380);
  expect(() => debit(kv, 'msg1', 120, 'Modèle', now)).toThrow('déjà');
  expect(() => debit(kv, 'trop', 700, 'Modèle', now)).toThrow('insuffisants');
  settle(kv, 'msg1', false, now);
  settle(kv, 'msg1', false, now);
  expect(wallet(kv, now).credits).toBe(750);
  expect(wallet(kv, now + 90 * day).credits).toBe(250);
  revokeTopup(kv, 'pi_a');
  expect(addTopup(kv, 'pi_a', active.customer, now, now)).toBe(false);
  expect(wallet(kv, now).credits).toBe(250);
});

const config = stripeConfig({ STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture', STRIPE_PRICES: JSON.stringify({ essential: 'price_one', studio: 'price_two', agency: 'price_three', credits: 'price_four' }) })!;

test('Stripe : seuls les prix côté serveur et les URL hébergées autorisées sont utilisés', async () => {
  const transport = async (url: string | URL | Request, options?: RequestInit) => {
    expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect((options?.headers as Headers).get('Idempotency-Key')).toBe('hws:nonce-fixture');
    const body = options?.body as URLSearchParams;
    expect(body.get('line_items[0][price]')).toBe('price_two');
    expect(body.get('subscription_data[metadata][hws_workspace]')).toBe('hws_scope');
    expect(body.get('mode')).toBe('subscription');
    return Response.json({ url: 'https://checkout.stripe.com/c/pay/example' });
  };
  const args = ['https://studio.example.test', 'hws_scope', 'studio', undefined, 'nonce-fixture', now + 2700000] as const;
  await expect(new StripeClient(config, transport as typeof fetch).checkout(...args)).resolves.toContain('checkout.stripe.com');
  const other = (async () => Response.json({ url: 'https://checkout.stripe.com.example.test/' })) as typeof fetch;
  await expect(new StripeClient(config, other).checkout(...args)).rejects.toMatchObject({ status: 502 });
});

test('Stripe : la signature doit correspondre au corps exact, à la fenêtre et au mode', async () => {
  const body = JSON.stringify({ id: 'evt_fixture', created: now / 1000, type: 'customer.subscription.updated', livemode: false, data: { object: { id: 'sub_fixture', metadata: { hws_workspace: 'hws_scope' } } } });
  const enc = new TextEncoder();
  const timestamp = now / 1000;
  const key = await crypto.subtle.importKey('raw', enc.encode(config.webhook), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${body}`))), v => v.toString(16).padStart(2, '0')).join('');
  const request = (payload = body) => new Request('https://studio.example.test/api/commerce/webhook', { method: 'POST', headers: { 'Stripe-Signature': `t=${timestamp},v1=${digest}` }, body: payload });
  const valid = await signedEvent(request(), config, now);
  expect(stripeAction(valid)).toEqual({ kind: 'subscription', id: 'sub_fixture', version: timestamp });
  await expect(signedEvent(request(`${body} `), config, now)).rejects.toMatchObject({ status: 400 });
  await expect(signedEvent(request(), config, now + 301000)).rejects.toMatchObject({ status: 400 });
  await expect(signedEvent(request(), { ...config, live: true }, now)).rejects.toMatchObject({ status: 400 });
});
