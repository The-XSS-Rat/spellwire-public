// Premium that is paid for: a payment event is believed only with Stripe's signature, counts once, unlocks only the
// account whose reference it carries, and is undone by a cancelled subscription or a full refund.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sign, signatureOk, readEvent, linkWithRef, TOLERANCE_SECONDS } from '../src/server/stripe.ts';
import { Store } from '../src/server/store.ts';
import { configFromEnv } from '../src/server/config.ts';

const SECRET = 'whsec_testtesttesttesttest0123';
const session = (over: Record<string, unknown> = {}) => ({ id: 'evt_1', type: 'checkout.session.completed', data: { object: {
  id: 'cs_test_1', payment_status: 'paid', client_reference_id: 'refrefrefrefrefref01', payment_link: 'plink_abc123', customer: 'cus_1', subscription: null, payment_intent: 'pi_1', ...over } } });

test('a signature: this body, this secret, not long ago; nothing else', () => {
  const raw = Buffer.from(JSON.stringify(session())), now = 1_800_000_000_000, t = now / 1000;
  assert.equal(signatureOk(SECRET, sign(SECRET, raw, t), raw, now), true);
  assert.equal(signatureOk(SECRET, sign(SECRET, raw, t), Buffer.from(raw.toString().replace('paid', 'paiD')), now), false);   // another body
  assert.equal(signatureOk(SECRET, sign('whsec_anotheranotheranother99', raw, t), raw, now), false);                        // another secret
  assert.equal(signatureOk(SECRET, sign(SECRET, raw, t - TOLERANCE_SECONDS - 5), raw, now), false);                         // too old: a replay
  assert.equal(signatureOk(SECRET, sign(SECRET, raw, t + TOLERANCE_SECONDS + 5), raw, now), false);                         // from the future
  assert.equal(signatureOk(SECRET, `${sign(SECRET, raw, t)},v1=${'0'.repeat(64)}`, raw, now), true);                         // one of several is enough
  for (const bad of [undefined, '', 't=1,v1=zz', `v1=${'a'.repeat(64)}`, `t=${t}`, ['a', 'b'] as unknown as string, 'x'.repeat(2000)]) assert.equal(signatureOk(SECRET, bad, raw, now), false);
  assert.equal(signatureOk('', sign('', raw, t), raw, now), false);                                                          // no secret set: nothing is believed
});

test('what an event means: a paid checkout through the premium link grants, a cancelled subscription or full refund revokes', () => {
  assert.deepEqual(readEvent(session(), 'plink_abc123')?.verdict, { do: 'grant', ref: 'refrefrefrefrefref01', paid: { session: 'cs_test_1', customer: 'cus_1', subscription: null, intent: 'pi_1' } });
  assert.equal(readEvent({ ...session(), type: 'checkout.session.async_payment_succeeded' }, '')?.verdict.do, 'grant');
  assert.equal(readEvent(session({ payment_status: 'no_payment_required' }), '')?.verdict.do, 'grant');                       // a full discount is a payment
  // a payment for something else in the same Stripe account unlocks nothing, whatever reference it carries
  assert.deepEqual(readEvent(session({ payment_link: 'plink_cheaper' }), 'plink_abc123')?.verdict, { do: 'nothing', why: 'another product' });
  assert.deepEqual(readEvent(session({ payment_status: 'unpaid' }), '')?.verdict, { do: 'nothing', why: 'not paid yet' });
  for (const ref of [null, '', 'short', 'has spaces in it here', '<script>alert(1)</script>']) assert.equal(readEvent(session({ client_reference_id: ref }), '')?.verdict.do, 'nothing', String(ref));
  assert.deepEqual(readEvent({ id: 'evt_2', type: 'customer.subscription.deleted', data: { object: { id: 'sub_9' } } }, '')?.verdict, { do: 'revoke', by: 'subscription', id: 'sub_9' });
  assert.deepEqual(readEvent({ id: 'evt_3', type: 'charge.refunded', data: { object: { refunded: true, payment_intent: 'pi_1' } } }, '')?.verdict, { do: 'revoke', by: 'intent', id: 'pi_1' });
  assert.equal(readEvent({ id: 'evt_4', type: 'charge.refunded', data: { object: { refunded: false, payment_intent: 'pi_1' } } }, '')?.verdict.do, 'nothing');   // a part refund keeps it
  assert.equal(readEvent({ id: 'evt_5', type: 'invoice.paid', data: { object: {} } }, '')?.verdict.do, 'nothing');
  for (const junk of [null, 'x', [], {}, { id: 5, type: 'x' }, { id: 'evt_1' }]) assert.equal(readEvent(junk, ''), null);
  assert.equal(linkWithRef('https://buy.example.com/abc', 'ref_1-x'), 'https://buy.example.com/abc?client_reference_id=ref_1-x');
  assert.equal(linkWithRef('https://buy.example.com/abc?locale=en', 'r'), 'https://buy.example.com/abc?locale=en&client_reference_id=r');
});

test('the store: one reference per account, each event once, and it is all still there after a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spellwire-premium-'));
  try {
    const a = 'a'.repeat(32), b = 'b'.repeat(32);
    const store = new Store(dir);
    await store.init();
    let n = 0;
    const make = () => `reference-number-${String(++n).padStart(4, '0')}`;
    const refA = await store.premiumRef(a, 1000, make);
    assert.equal(await store.premiumRef(a, 2000, make), refA);                       // asked again within the week: the same one
    const refB = await store.premiumRef(b, 3000, make);
    assert.notEqual(refA, refB);
    const paid = { session: 'cs_1', customer: 'cus_1', subscription: 'sub_1', intent: null };
    assert.deepEqual(await store.applyPayment('evt_1', { do: 'grant', ref: 'never-handed-out-000', paid }, 5000), { did: 'nothing', uids: [], why: 'a reference this game did not hand out' });
    assert.deepEqual(await store.applyPayment('evt_2', { do: 'grant', ref: refA, paid }, 5000), { did: 'granted', uids: [a] });
    assert.deepEqual([store.isPremium(a), store.isPremium(b)], [true, false]);
    assert.deepEqual(await store.applyPayment('evt_2', { do: 'grant', ref: refB, paid }, 5000), { did: 'seen', uids: [] });      // delivered twice: counted once
    assert.equal(store.isPremium(b), false);
    const again = new Store(dir);
    await again.init();
    assert.deepEqual([again.isPremium(a), again.premiumCount()], [true, 1]);
    assert.deepEqual(await again.applyPayment('evt_2', { do: 'revoke', by: 'subscription', id: 'sub_1' }, 6000), { did: 'seen', uids: [] });
    assert.deepEqual(await again.applyPayment('evt_3', { do: 'revoke', by: 'subscription', id: 'sub_other' }, 6000), { did: 'nothing', uids: [], why: 'nobody had premium through that' });
    assert.deepEqual(await again.applyPayment('evt_4', { do: 'revoke', by: 'subscription', id: 'sub_1' }, 6000), { did: 'revoked', uids: [a] });
    assert.equal(again.isPremium(a), false);
    assert.notEqual(await again.premiumRef(a, 1000 + 8 * 24 * 3600 * 1000, make), refA);   // after a week: a new one
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('settings: a signing secret and a payment link id are taken only in their own shape', () => {
  const base = { SW_BASE_URL: 'https://spellwire.hackxpert.com', SW_OIDC_ISSUER: 'https://kc.hackxpert.com/realms/labs', SW_SESSION_SECRET: 'test-secret-test-secret-test-secret-0123' };
  assert.deepEqual([configFromEnv(base).stripeWebhookSecret, configFromEnv(base).stripePaymentLink], ['', '']);
  const c = configFromEnv({ ...base, SW_STRIPE_WEBHOOK_SECRET: SECRET, SW_STRIPE_PAYMENT_LINK: 'plink_1Abc23' });
  assert.deepEqual([c.stripeWebhookSecret, c.stripePaymentLink], [SECRET, 'plink_1Abc23']);
  assert.equal(configFromEnv({ ...base, SW_STRIPE_WEBHOOK_SECRET: 'sk_live_not_a_webhook_secret' }).stripeWebhookSecret, '');
  assert.equal(configFromEnv({ ...base, SW_STRIPE_PAYMENT_LINK: 'https://buy.stripe.com/abc' }).stripePaymentLink, '');
});
