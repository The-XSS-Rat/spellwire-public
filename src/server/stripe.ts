// Premium that is paid for: Stripe tells the game when a payment went through (a webhook), and the game then counts
// that account as a member. Nothing in here talks to Stripe. The game only listens, and it believes a message only
// when its signature checks out against the secret that Stripe and this server share.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const TOLERANCE_SECONDS = 300;   // a signed message older than this is not acted on: it could be a replay
export const REF = /^[A-Za-z0-9_-]{16,64}$/;

/** The Stripe-Signature header for a body, as Stripe makes it. The tests sign with it; the server never does. */
export function sign(secret: string, raw: Buffer | string, t: number): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex')}`;
}

/** True when the header signs exactly this body with this secret, no longer ago than the tolerance. */
export function signatureOk(secret: string, header: string | string[] | undefined, raw: Buffer, nowMs: number): boolean {
  if (!secret || typeof header !== 'string' || header.length > 1000) return false;
  let t = 0;
  const given: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === 't' && /^\d{1,12}$/.test(v)) t = Number(v);
    else if (k === 'v1' && /^[0-9a-f]{64}$/.test(v)) given.push(v);
  }
  if (!t || given.length === 0 || Math.abs(nowMs / 1000 - t) > TOLERANCE_SECONDS) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex'));
  return given.some((g) => { const b = Buffer.from(g); return b.length === want.length && timingSafeEqual(b, want); });
}

export interface Paid { session: string; customer: string | null; subscription: string | null; intent: string | null }
export type Verdict =
  | { do: 'grant'; ref: string; paid: Paid }
  | { do: 'revoke'; by: 'subscription' | 'intent'; id: string }
  | { do: 'nothing'; why: string };

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Bag) : {});
const id = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_]{3,255}$/.test(v) ? v : null);

/**
 * What a (verified) Stripe event means for the game. `paymentLink` is the id of the premium payment link: when it is
 * set, a payment through anything else in the same Stripe account unlocks nothing, whatever reference it carries.
 * Null: not an event at all.
 */
export function readEvent(event: unknown, paymentLink: string): { id: string; verdict: Verdict } | null {
  const e = bag(event), eid = id(e.id);
  if (!eid || typeof e.type !== 'string') return null;
  const o = bag(bag(e.data).object);
  if (e.type === 'checkout.session.completed' || e.type === 'checkout.session.async_payment_succeeded') {
    if (paymentLink && o.payment_link !== paymentLink) return { id: eid, verdict: { do: 'nothing', why: 'another product' } };
    if (o.payment_status !== 'paid' && o.payment_status !== 'no_payment_required') return { id: eid, verdict: { do: 'nothing', why: 'not paid yet' } };
    const session = id(o.id);
    if (typeof o.client_reference_id !== 'string' || !REF.test(o.client_reference_id) || !session) return { id: eid, verdict: { do: 'nothing', why: 'no reference' } };
    return { id: eid, verdict: { do: 'grant', ref: o.client_reference_id, paid: { session, customer: id(o.customer), subscription: id(o.subscription), intent: id(o.payment_intent) } } };
  }
  if (e.type === 'customer.subscription.deleted') {
    const sub = id(o.id);
    return { id: eid, verdict: sub ? { do: 'revoke', by: 'subscription', id: sub } : { do: 'nothing', why: 'no subscription' } };
  }
  if (e.type === 'charge.refunded') {
    const intent = id(o.payment_intent);
    return { id: eid, verdict: o.refunded === true && intent ? { do: 'revoke', by: 'intent', id: intent } : { do: 'nothing', why: 'not a full refund' } };
  }
  return { id: eid, verdict: { do: 'nothing', why: 'not about premium' } };
}

/** The payment link with the account's reference on it: how a payment finds its way back to the account that made it. */
/** Our own membership page (Wesley, 27 Dec 2026). It is no payment link: it needs no reference and unlocks by the member role. */
export const isMembershipPage = (url: string): boolean => /^https:\/\/me\.thexssrat\.com\/membership(?:[/?#]|$)/.test(url);

export function linkWithRef(joinUrl: string, ref: string): string {
  return `${joinUrl}${joinUrl.includes('?') ? '&' : '?'}client_reference_id=${encodeURIComponent(ref)}`;
}
