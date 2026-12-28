// The hosted server: only members get in, sessions cannot be forged, and saves are per member.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server/app.ts';
import type { Running } from '../src/server/app.ts';
import { configFromEnv } from '../src/server/config.ts';
import { seal, unseal, setCookie, cookieName, uidOf } from '../src/server/cookies.ts';
import { startFakeIdp, Jar } from './helpers/fake-idp.ts';
import type { FakeIdp, Tamper } from './helpers/fake-idp.ts';
import { newGame, testingGame } from '../src/core/game/save.ts';
import { FREE_LEVEL, FREE_LESSONS, freeTrouble } from '../src/core/game/tier.ts';
import { sign } from '../src/server/stripe.ts';
import { LESSONS } from '../src/core/learn/lessons.ts';

const SECRET = 'test-secret-test-secret-test-secret-0123';
let idp: FakeIdp, app: Running, base: string, dir: string;

before(async () => {
  idp = await startFakeIdp();
  dir = mkdtempSync(join(tmpdir(), 'spellwire-test-'));
  const probe = await startServer({ ...configFromEnv({ SW_BASE_URL: 'http://127.0.0.1:1', SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port: 0 });
  const port = probe.port;
  await probe.close();
  app = await startServer({ ...configFromEnv({ SW_BASE_URL: `http://127.0.0.1:${port}`, SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port });
  base = `http://127.0.0.1:${port}`;
});
after(async () => { await app.close(); await idp.close(); rmSync(dir, { recursive: true, force: true }); });

const as = async (sub: string, roles: string[]): Promise<Jar> => { idp.user = { sub, roles }; idp.tamper = null; const j = new Jar(base); const r = await j.signIn(); assert.equal(r.status, 200, `sign-in as ${sub} ended with ${r.status}`); return j; };
const put = (j: Jar, body: unknown, headers: Record<string, string> = {}) => j.post('/api/save?slot=main', body, 'PUT', headers);

test('settings: https is required away from localhost, the secret must be long, and nothing secret is echoed', () => {
  assert.throws(() => configFromEnv({}), /missing settings: SW_BASE_URL, SW_OIDC_ISSUER, SW_SESSION_SECRET/);
  assert.throws(() => configFromEnv({ SW_BASE_URL: 'http://spellwire.hackxpert.com', SW_OIDC_ISSUER: 'https://kc.hackxpert.com/realms/labs', SW_SESSION_SECRET: SECRET }), /must be https/);
  let said = '';
  try { configFromEnv({ SW_BASE_URL: 'https://spellwire.hackxpert.com', SW_OIDC_ISSUER: 'https://kc.hackxpert.com/realms/labs', SW_SESSION_SECRET: 'short-secret-value' }); } catch (e) { said = String(e); }
  assert.match(said, /at least 32 characters/);
  assert.equal(said.includes('short-secret-value'), false);
  const c = configFromEnv({ SW_BASE_URL: 'https://spellwire.hackxpert.com/', SW_OIDC_ISSUER: 'https://kc.hackxpert.com/realms/labs', SW_SESSION_SECRET: SECRET });
  assert.deepEqual([c.baseUrl, c.origin, c.secure, c.clientId, c.roles, c.staffRoles], ['https://spellwire.hackxpert.com', 'https://spellwire.hackxpert.com', true, 'spellwire', ['member', 'coach', 'admin'], ['coach', 'admin']]);
});

test('cookies: on https the session cookie is __Host-, Secure, HttpOnly, SameSite=Lax, Path=/', () => {
  assert.equal(cookieName(true, 'sw_session'), '__Host-sw_session');
  assert.equal(setCookie(true, 'sw_session', 'v', 60), '__Host-sw_session=v; Path=/; HttpOnly; SameSite=Lax; Max-Age=60; Secure');
  assert.equal(setCookie(true, 'sw_session', 'v', 60).includes('Domain'), false);
  // a sealed value cannot be changed, moved to another purpose, or outlive its time
  const v = seal(SECRET, 'session', { uid: 'a' }, 60);
  assert.deepEqual(unseal<{ uid: string }>(SECRET, 'session', v)?.uid, 'a');
  assert.equal(unseal(SECRET, 'login', v), null);
  assert.equal(unseal('another-secret-another-secret-another!', 'session', v), null);
  const [body, mac] = v.split('.');
  const forged = Buffer.from(JSON.stringify({ uid: 'b', exp: 9999999999 })).toString('base64url');
  assert.equal(unseal(SECRET, 'session', `${forged}.${mac}`), null);
  assert.equal(unseal(SECRET, 'session', `${body}.${mac.slice(0, -2)}xx`), null);
  assert.equal(unseal(SECRET, 'session', v, Date.now() + 61_000), null);
  assert.equal(unseal(SECRET, 'session', 'garbage'), null);
  assert.equal(uidOf('user-1').length, 32);
  assert.notEqual(uidOf('user-1'), uidOf('user-2'));
});

test('without a session nothing of the game is reachable: only the health check, the public pages and the sign-in', async () => {
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  const home = await fetch(`${base}/play`, { redirect: 'manual' });
  assert.deepEqual([home.status, home.headers.get('location')], [302, '/auth/login']);
  assert.equal((await fetch(`${base}/`, { redirect: 'manual' })).status, 200);   // the front page is for everyone (tests/server-site.test.ts)
  for (const p of ['/app.js', '/app.css']) assert.equal((await fetch(base + p)).status, 401, p);
  for (const p of ['/api/me', '/api/save', '/api/library']) assert.equal((await fetch(base + p)).status, 401, p);
  assert.equal((await fetch(`${base}/api/save`, { method: 'PUT', body: '{}', headers: { 'content-type': 'application/json' } })).status, 401);
  assert.equal((await fetch(`${base}/secret.txt`)).status, 404);
  assert.equal((await fetch(`${base}/../etc/passwd`)).status, 404);
});

test('a member signs in through the code flow with PKCE and gets the game; headers lock the page down', async () => {
  const j = await as('user-member', ['free', 'member']);
  assert.deepEqual([idp.seen.challengeMethod, idp.seen.scope, idp.seen.clientId, idp.seen.redirectUri, idp.seen.verifierOk], ['S256', 'openid', 'spellwire', `${base}/auth/callback`, true]);
  const home = await j.go('/play');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<meta name="spellwire-hosted" content="1">/);
  const csp = home.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self';/);                // no inline script, no other host
  assert.equal(csp.includes("'unsafe-eval'"), false);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  assert.equal((await j.go('/app.js')).status, 200);
  const me = (await (await j.go('/api/me')).json()) as Record<string, unknown>;
  assert.deepEqual([me.callsign, me.staff, typeof me.csrf, (me.id as string).length], [null, false, 'string', 8]);
  assert.equal(JSON.stringify(me).includes('user-member'), false);   // the Keycloak subject never leaves the server
  assert.deepEqual([...j.cookies.keys()], ['sw_session']);           // the login cookie is gone again
});

test('an account without the member role gets in as a free player; a member is told it is a member', async () => {
  for (const roles of [['free'], [], ['default-roles-labs', 'ctf', 'podia-906']]) {
    const j = await as(`user-free-${roles.length}`, roles);
    const me = (await (await j.go('/api/me')).json()) as Record<string, unknown>;
    assert.deepEqual([me.free, me.staff, me.freeLevel, me.freeLessons, me.join], [true, false, FREE_LEVEL, FREE_LESSONS, null]);
    assert.equal((await j.go('/api/save?slot=test')).status, 403);   // the testing game stays with staff
  }
  idp.user = { sub: 'user-x', roles: ['member'] }; idp.tamper = 'no-roles-claim';
  const bare = new Jar(base);
  assert.equal((await bare.signIn()).status, 200);                  // no roles in the token means no roles: a free player
  assert.equal(((await (await bare.go('/api/me')).json()) as { free: boolean }).free, true);
  idp.tamper = null;
  const m = await as('user-member-tier', ['member']);
  assert.equal(((await (await m.go('/api/me')).json()) as { free: boolean }).free, false);
});

test('the free game: level 4, lessons 1 to 6 and no coded gear, checked by the server on every save', async () => {
  const f = await as('free-saver', []);
  const save = newGame(11);
  const done = { see: true, repair: true, write: true, used: false, tries: 1, hints: 0, hard: false, reviewAt: 0, stage: 0 };
  const lessons = (n: number) => Object.fromEntries(LESSONS.slice(0, n).map((l) => [l.id, done]));
  save.level = FREE_LEVEL; save.xp = 99999; save.lessons = lessons(FREE_LESSONS);
  assert.equal((await put(f, { rev: 0, save })).status, 200);       // all of the free game, with xp kept beyond it
  const got = (await (await f.go('/api/save')).json()) as { rev: number; save: Record<string, unknown> };
  assert.deepEqual([got.rev, got.save.free, got.save.level], [1, true, FREE_LEVEL]);
  // past the limits: each is refused with its reason, and nothing is stored
  const item = { id: 1, slot: 0, name: 'Visor I', desc: '+5%', mods: [], defs: [], puzzle: { tier: 1 }, solved: true, bonus: false, worn: true };
  for (const [change, why] of [
    [{ level: FREE_LEVEL + 1 }, /stops at level 4/], [{ lessons: lessons(FREE_LESSONS + 1) }, /Lesson 7 is for members/],
    [{ lessons: { ...lessons(FREE_LESSONS), [LESSONS[9].id]: { ...done, repair: false, write: false } } }, /Lesson 10 is for members/],
  ] as [Record<string, unknown>, RegExp][]) {
    const r = await put(f, { rev: 1, save: { ...save, ...change } });
    assert.equal(r.status, 403, JSON.stringify(change).slice(0, 50));
    const body = (await r.json()) as { why: string; limit: boolean };
    assert.match(body.why, why);
    assert.equal(body.limit, true);
  }
  assert.equal(freeTrouble(save, { ...save, items: [item] }), 'Coded gear is for members.');
  assert.equal(freeTrouble(save, { ...save, items: [{ ...item, solved: false, worn: false }] }), null);   // finding one is fine
  assert.equal(freeTrouble(save, { ...save, items: [{ ...item, puzzle: null }] }), null);                 // plain gear from a chest is fine
  assert.equal(((await (await f.go('/api/save')).json()) as { rev: number }).rev, 1);
  // a free player cannot write the flag away, and a member's save never carries it
  assert.equal((await put(f, { rev: 1, save: { ...save, free: false } })).status, 200);
  assert.equal(((await (await f.go('/api/save')).json()) as { save: { free?: boolean } }).save.free, true);
  const m = await as('member-saver', ['member']);
  assert.equal((await put(m, { rev: 0, save: { ...save, level: 12, free: true, lessons: lessons(LESSONS.length) } })).status, 200);
  assert.equal('free' in ((await (await m.go('/api/save')).json()) as { save: object }).save, false);
});

test('a membership that ended keeps what it had and gains nothing more', async () => {
  const m = await as('lapsing', ['member']);
  const save = newGame(12);
  save.level = 9;
  assert.equal((await put(m, { rev: 0, save })).status, 200);
  const f = await as('lapsing', []);                                 // the same account, signed in again without the role
  const got = (await (await f.go('/api/save')).json()) as { save: { level: number; free?: boolean } };
  assert.deepEqual([got.save.level, got.save.free], [9, true]);
  assert.equal((await put(f, { rev: 1, save: { ...save, coins: 5 } })).status, 200);      // playing on at level 9 is fine
  assert.equal((await put(f, { rev: 2, save: { ...save, level: 10 } })).status, 403);     // rising is not
});

/** A second server on its own port and data folder, with other settings, for as long as `run` takes. */
async function withServer(env: Record<string, string>, run: (at: string) => Promise<void>) {
  const d2 = mkdtempSync(join(tmpdir(), 'spellwire-test-other-'));
  const base2 = { SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: d2, SW_STATIC_DIR: 'dist/client', ...env };
  const probe = await startServer({ ...configFromEnv({ ...base2, SW_BASE_URL: 'http://127.0.0.1:1' }), port: 0 });
  const port = probe.port;
  await probe.close();
  const other = await startServer({ ...configFromEnv({ ...base2, SW_BASE_URL: `http://127.0.0.1:${port}` }), port });
  try { await run(`http://127.0.0.1:${port}`); } finally { await other.close(); rmSync(d2, { recursive: true, force: true }); }
}

test('with the free game switched off, only members get in', async () => {
  await withServer({ SW_FREE: '0' }, async (at) => {
    for (const roles of [['free'], []]) {
      idp.user = { sub: 'user-free', roles }; idp.tamper = null;
      const j = new Jar(at);
      const r = await j.signIn();
      assert.equal(r.status, 403);
      assert.match(await r.text(), /Spellwire is for members/);
      assert.equal(j.cookies.size, 0);
      assert.equal((await j.go('/api/me')).status, 401);
    }
    idp.user = { sub: 'user-in', roles: ['member'] };
    const m = new Jar(at);
    assert.equal((await m.signIn()).status, 200);
    assert.match(await (await fetch(`${at}/`)).text(), /Members: sign in/);
  });
});

test('the premium link: only an https address, shown on the front page and handed to the game', async () => {
  const link = 'https://buy.example.com/premium-123';
  await withServer({ SW_JOIN_URL: link }, async (at) => {
    const front = await (await fetch(`${at}/`)).text();
    assert.match(front, /membership comes with an invite from Uncle Rat, with the Endless community, or <a class="premium" href="https:\/\/buy\.example\.com\/premium-123" rel="noopener noreferrer">with premium<\/a>\./);
    idp.user = { sub: 'user-wants-premium', roles: [] }; idp.tamper = null;
    const j = new Jar(at);
    assert.equal((await j.signIn()).status, 200);
    assert.equal(((await (await j.go('/api/me')).json()) as { join: string }).join, link);
  });
  assert.equal((await (await fetch(`${base}/`)).text()).includes('class="premium"'), false);   // no address set: no link
  const settings = { SW_BASE_URL: 'https://spellwire.hackxpert.com', SW_OIDC_ISSUER: 'https://kc.hackxpert.com/realms/labs', SW_SESSION_SECRET: SECRET };
  assert.deepEqual([configFromEnv(settings).free, configFromEnv(settings).joinUrl], [true, '']);
  for (const bad of ['http://example.com/join', 'javascript:alert(1)', 'https://example.com/"><script>', 'https://example.com/a b']) {
    assert.equal(configFromEnv({ ...settings, SW_JOIN_URL: bad }).joinUrl, '', bad);
  }
});

test('the membership page as the join link: linked directly, with no payment reference, even when payments are switched on', async () => {
  const link = 'https://me.thexssrat.com/membership';
  await withServer({ SW_JOIN_URL: link, SW_STRIPE_WEBHOOK_SECRET: 'whsec_servertestservertest0001', SW_STRIPE_PAYMENT_LINK: 'plink_premium01' }, async (at) => {
    const front = await fetch(`${at}/`);
    assert.equal(front.status, 200);   // a link to click, never a redirect
    assert.match(await front.text(), /<a class="premium" href="https:\/\/me\.thexssrat\.com\/membership" rel="noopener noreferrer">as a monthly membership<\/a>/);
    idp.user = { sub: 'user-wants-membership', roles: [] }; idp.tamper = null;
    const j = new Jar(at);
    assert.equal((await j.signIn()).status, 200);
    assert.equal(((await (await j.go('/api/me')).json()) as { join: string }).join, link);
    assert.equal((await j.go('/premium')).headers.get('location'), link);   // an old link still works, and carries no reference
  });
});

test('a payment unlocks the game: only with Stripe\'s signature, only for the account whose reference it carries, and at once', async () => {
  const link = 'https://buy.example.com/premium-123', secret = 'whsec_servertestservertest0001';
  await withServer({ SW_JOIN_URL: link, SW_STRIPE_WEBHOOK_SECRET: secret, SW_STRIPE_PAYMENT_LINK: 'plink_premium01' }, async (at) => {
    const hook = (event: unknown, opts: { secret?: string; t?: number; header?: string } = {}) => {
      const raw = JSON.stringify(event);
      return fetch(`${at}/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': opts.header ?? sign(opts.secret ?? secret, raw, opts.t ?? Math.floor(Date.now() / 1000)) }, body: raw });
    };
    const paid = (id: string, ref: string, over: Record<string, unknown> = {}) => ({ id, type: 'checkout.session.completed', data: { object: { id: `cs_${id}`, payment_status: 'paid', client_reference_id: ref, payment_link: 'plink_premium01', customer: 'cus_1', subscription: 'sub_1', payment_intent: null, ...over } } });
    const meOf = async (j: Jar) => (await (await j.go('/api/me')).json()) as { free: boolean; join: string; premium: boolean };

    // the front page and the game both send a player through /premium, never straight to the payment page
    assert.match(await (await fetch(`${at}/`)).text(), /<a class="premium" href="\/premium" rel="noopener noreferrer">with premium<\/a>/);
    const visitor = await fetch(`${at}/premium`, { redirect: 'manual' });
    assert.deepEqual([visitor.status, visitor.headers.get('location')], [302, '/auth/login']);          // a payment needs an account to land on
    idp.user = { sub: 'buyer', roles: [] }; idp.tamper = null;
    const buyer = new Jar(at);
    assert.equal((await buyer.signIn()).status, 200);
    assert.deepEqual(await meOf(buyer).then((m) => [m.free, m.join, m.premium]), [true, '/premium', false]);
    const go = await buyer.go('/premium');
    const to = new URL(go.headers.get('location') ?? '');
    assert.equal(go.status, 302);
    assert.equal(`${to.origin}${to.pathname}`, link);
    const ref = to.searchParams.get('client_reference_id') ?? '';
    assert.match(ref, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(ref.includes('buyer'), false);                                                           // the reference says nothing about the account
    assert.equal(new URL((await buyer.go('/premium')).headers.get('location') ?? '').searchParams.get('client_reference_id'), ref);
    idp.user = { sub: 'bystander', roles: [] };
    const other = new Jar(at);
    assert.equal((await other.signIn()).status, 200);

    // nothing unlocks without Stripe's signature, with an old one, for another product, unpaid, or for a made-up reference
    const before = newGame(21);
    before.level = FREE_LEVEL + 1;
    assert.equal((await hook(paid('evt_forged', ref), { secret: 'whsec_somebodyelsesomebody99' })).status, 400);
    assert.equal((await hook(paid('evt_old', ref), { t: Math.floor(Date.now() / 1000) - 3600 })).status, 400);
    assert.equal((await hook(paid('evt_nosig', ref), { header: '' })).status, 400);
    assert.equal((await hook(paid('evt_cheap', ref, { payment_link: 'plink_cheaper99' }))).status, 200);
    assert.equal((await hook(paid('evt_unpaid', ref, { payment_status: 'unpaid' }))).status, 200);
    assert.equal((await hook(paid('evt_madeup', 'made-up-reference-000000000000'))).status, 200);
    assert.equal((await meOf(buyer)).free, true);
    assert.equal((await buyer.post('/api/save?slot=main', { rev: 0, save: before }, 'PUT')).status, 403);

    // the real thing: the same session is a member from the next request on, with no new sign-in
    assert.deepEqual(await (await hook(paid('evt_real', ref))).json(), { received: true });
    assert.deepEqual(await meOf(buyer).then((m) => [m.free, m.premium]), [false, true]);
    assert.equal((await meOf(other)).free, true);                                                        // nobody else
    assert.equal((await buyer.post('/api/save?slot=main', { rev: 0, save: before }, 'PUT')).status, 200);   // past the free limit now
    assert.equal('free' in ((await (await buyer.go('/api/save')).json()) as { save: object }).save, false);
    assert.deepEqual([(await buyer.go('/premium')).headers.get('location')], ['/play']);                 // already a member: nothing to buy

    // the subscription ends: back to the free game, keeping what was reached
    assert.equal((await hook({ id: 'evt_real', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1' } } })).status, 200);   // an event id already handled changes nothing
    assert.equal((await meOf(buyer)).free, false);
    assert.equal((await hook({ id: 'evt_end', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1' } } })).status, 200);
    assert.deepEqual(await meOf(buyer).then((m) => [m.free, m.premium]), [true, false]);
    const kept = (await (await buyer.go('/api/save')).json()) as { rev: number; save: { level: number; free?: boolean } };
    assert.deepEqual([kept.save.level, kept.save.free], [FREE_LEVEL + 1, true]);
    assert.equal((await buyer.post('/api/save?slot=main', { rev: kept.rev, save: { ...before, level: FREE_LEVEL + 2 } }, 'PUT')).status, 403);
    for (const method of ['GET', 'PUT']) assert.equal((await fetch(`${at}/stripe/webhook`, { method })).status, 404, method);
  });
  // without a signing secret there is no such door, and the link goes straight to the payment page as before
  await withServer({ SW_JOIN_URL: link }, async (at) => {
    assert.equal((await fetch(`${at}/stripe/webhook`, { method: 'POST', body: '{}' })).status, 404);
    idp.user = { sub: 'buyer-2', roles: [] }; idp.tamper = null;
    const j = new Jar(at);
    assert.equal((await j.signIn()).status, 200);
    assert.equal(((await (await j.go('/api/me')).json()) as { join: string }).join, link);
    assert.equal((await j.go('/premium')).headers.get('location'), link);
  });
});

test('hiscores: every player by total skill level, worked out by the server from the save it stored', async () => {
  const a = await as('hi-a', ['member']), b = await as('hi-b', []), c = await as('hi-c', ['member']);
  for (const [j, name] of [[a, 'HiAda'], [b, 'HiBob'], [c, 'HiCy']] as [Jar, string][]) assert.equal((await j.post('/api/callsign', { callsign: name })).status, 200);
  const strong = newGame(31);
  strong.skillUses = { bolt: 100, strike: 25 };          // bolt level 20, strike level 10: total 12 + 19 + 9
  strong.enchants = 10;                                  // runecrafting level 10: + 9
  const some = newGame(32);
  some.skillUses = { bolt: 25 };                         // total 12 + 9
  assert.equal((await put(a, { rev: 0, save: some })).status, 200);
  assert.equal((await put(b, { rev: 0, save: strong })).status, 200);
  const hs = (await (await c.go('/api/hiscores')).json()) as { rows: { rank: number; callsign: string; total: number; level: number; you: boolean }[]; you: { rank: number; total: number }; players: number };
  const mine = hs.rows.filter((r) => /^Hi(Ada|Bob|Cy)$/.test(r.callsign));
  assert.deepEqual(mine.map((r) => [r.callsign, r.total, r.you]), [['HiBob', 49, false], ['HiAda', 21, false], ['HiCy', 12, true]]);
  assert.ok(mine[0].rank < mine[1].rank && mine[1].rank < mine[2].rank);
  assert.deepEqual([hs.you.total, hs.you.rank === mine[2].rank, hs.players >= 3], [12, true, true]);
  // a board is no place for anything but a callsign and numbers
  assert.deepEqual(Object.keys(hs.rows[0]).sort(), ['callsign', 'level', 'rank', 'total', 'you']);
  assert.equal((await fetch(`${base}/api/hiscores`)).status, 401);
});

test('coach and admin get in too, as staff', async () => {
  for (const role of ['coach', 'admin']) {
    const j = await as(`user-${role}`, [role]);
    assert.equal(((await (await j.go('/api/me')).json()) as { staff: boolean }).staff, true);
  }
});

test('a token that does not check out never becomes a session', async () => {
  const cases: Tamper[] = ['alg-none', 'hs256', 'wrong-aud', 'wrong-iss', 'expired', 'bad-nonce', 'bad-sig', 'unknown-kid'];
  for (const t of cases) {
    idp.user = { sub: 'user-member', roles: ['member'] }; idp.tamper = t;
    const j = new Jar(base);
    const r = await j.signIn();
    assert.equal(r.status, 400, t ?? '');
    assert.match(await r.text(), /did not complete/);
    assert.equal(j.cookies.size, 0, `${t} left a cookie`);
  }
  idp.tamper = null;
});

test('the callback only works for the browser that started the sign-in, once', async () => {
  idp.user = { sub: 'user-member', roles: ['member'] }; idp.tamper = null;
  const victim = new Jar(base), attacker = new Jar(base);
  // the attacker starts a sign-in and hands the finished callback link to the victim
  const login = await attacker.go('/auth/login');
  const atIdp = await attacker.go(login.headers.get('location') ?? '');
  const callback = atIdp.headers.get('location') ?? '';
  assert.match(callback, /\/auth\/callback\?code=/);
  const r = await victim.go(callback);                         // the victim has no matching login cookie
  assert.equal(r.status, 400);
  assert.equal(victim.cookies.size, 0);
  // a wrong state is refused even with the right cookie
  const wrong = await attacker.go(callback.replace(/state=[^&]+/, 'state=somethingelse'));
  assert.equal(wrong.status, 400);
  assert.equal(attacker.cookies.has('sw_session'), false);
  // and after a refusal the login cookie is spent: the real callback no longer works either
  assert.equal((await attacker.go(callback)).status, 400);
});

test('a forged or edited session cookie is not a session', async () => {
  const j = await as('user-member', ['member']);
  const real = j.cookies.get('sw_session') ?? '';
  const [body, mac] = real.split('.');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
  assert.deepEqual(payload.roles, ['member']);
  const edited = Buffer.from(JSON.stringify({ ...payload, roles: ['admin'] })).toString('base64url');
  for (const bad of [`${edited}.${mac}`, `${body}.`, body, 'x.y', seal(SECRET, 'login', payload, 600), seal('wrong-secret-wrong-secret-wrong-secret!!', 'session', payload, 600)]) {
    const r = await fetch(`${base}/api/me`, { headers: { cookie: `sw_session=${bad}` } });
    assert.equal(r.status, 401);
  }
  assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: `sw_session=${real}` } })).status, 200);
});

test('saves: per member, guarded by CSRF token and Origin, with a revision so a stale device cannot overwrite', async () => {
  const a = await as('user-a', ['member']), b = await as('user-b', ['member']);
  assert.deepEqual(await (await a.go('/api/save')).json(), { rev: 0, save: null });
  const save = newGame(7);
  save.level = 3;
  // no token, wrong token, wrong origin, no origin, form content type: all refused
  const csrf = await a.csrf();
  const raw = (headers: Record<string, string>) => a.go('/api/save?slot=main', { method: 'PUT', body: JSON.stringify({ rev: 0, save }), headers });
  assert.equal((await raw({ 'content-type': 'application/json', origin: base })).status, 403);
  assert.equal((await raw({ 'content-type': 'application/json', origin: base, 'x-csrf-token': 'nope' })).status, 403);
  assert.equal((await raw({ 'content-type': 'application/json', origin: 'https://evil.example', 'x-csrf-token': csrf })).status, 403);
  assert.equal((await raw({ 'content-type': 'application/json', 'x-csrf-token': csrf })).status, 403);
  assert.equal((await raw({ 'content-type': 'text/plain', origin: base, 'x-csrf-token': csrf })).status, 403);
  assert.equal((await raw({ 'content-type': 'application/json', origin: base, 'x-csrf-token': await b.csrf() })).status, 403);   // another member's token
  assert.deepEqual(await (await a.go('/api/save')).json(), { rev: 0, save: null });
  // the real thing
  const ok = await put(a, { rev: 0, save });
  assert.deepEqual([ok.status, await ok.json()], [200, { rev: 1 }]);
  const got = (await (await a.go('/api/save')).json()) as { rev: number; save: { level: number } };
  assert.deepEqual([got.rev, got.save.level], [1, 3]);
  // a second device that still thinks revision 0 is current is told no, and nothing changes
  const stale = await put(a, { rev: 0, save: { ...save, level: 1 } });
  assert.deepEqual([stale.status, await stale.json()], [409, { rev: 1 }]);
  assert.equal(((await (await a.go('/api/save')).json()) as { save: { level: number } }).save.level, 3);
  assert.equal((await put(a, { rev: 1, save: { ...save, level: 4 } })).status, 200);
  // member b sees none of it
  assert.deepEqual(await (await b.go('/api/save')).json(), { rev: 0, save: null });
  // what is not a save is refused
  for (const bad of [{ rev: 2, save: 'x' }, { rev: 2, save: { ...save, level: 99 } }, { rev: 2, save: { ...save, testing: true } }, { rev: -1, save }, { save }, { rev: 2, save: [] }]) {
    assert.equal((await put(a, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  const big = await put(a, { rev: 2, save: { ...save, spells: [{ id: 1, src: 'x'.repeat(300_000) }] } });
  assert.equal(big.status, 413);
});

test('the testing game (everything unlocked) is for staff only', async () => {
  const member = await as('user-a', ['member']), coach = await as('user-coach', ['coach']);
  const t = testingGame(3);
  assert.equal((await member.go('/api/save?slot=test')).status, 403);
  assert.equal((await member.post('/api/save?slot=test', { rev: 0, save: t }, 'PUT')).status, 403);
  assert.equal((await coach.post('/api/save?slot=test', { rev: 0, save: t }, 'PUT')).status, 200);
  assert.equal((await member.post('/api/save?slot=main', { rev: 2, save: t }, 'PUT')).status, 400);   // nor may it be smuggled into the main slot
});

test('signing out needs the token too, and ends the session in this browser', async () => {
  const j = await as('user-a', ['member']);
  assert.equal((await j.go('/auth/logout', { method: 'POST' })).status, 403);
  assert.equal((await j.go('/auth/logout')).status, 404);                 // a link cannot sign you out
  const r = await j.post('/auth/logout', {});
  assert.equal(r.status, 200);
  assert.match(((await r.json()) as { url: string }).url, /\/realms\/labs\/logout\?client_id=spellwire&post_logout_redirect_uri=/);
  assert.deepEqual([...j.cookies], [['sw_sso', 'out']]);   // the session is gone; only the "no silent sign-in" marker is left
  assert.equal((await j.go('/api/me')).status, 401);
});
