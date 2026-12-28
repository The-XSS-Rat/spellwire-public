// Silent sign-in (prompt=none) through the shared XSS Rat account: probe, fallback, loop guard, logout marker.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { startServer } from '../src/server/app.ts';
import type { Running } from '../src/server/app.ts';
import { configFromEnv } from '../src/server/config.ts';
import { isPageNavigation, isSilentError, markerSet, safeNext } from '../src/server/silent.ts';
import { startFakeIdp, Jar } from './helpers/fake-idp.ts';
import type { FakeIdp } from './helpers/fake-idp.ts';

const SECRET = 'test-secret-test-secret-test-secret-0123';
let idp: FakeIdp, app: Running, base: string, dir: string;

before(async () => {
  idp = await startFakeIdp();
  dir = mkdtempSync(join(tmpdir(), 'spellwire-silent-'));
  const probe = await startServer({ ...configFromEnv({ SW_BASE_URL: 'http://127.0.0.1:1', SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port: 0 });
  const port = probe.port;
  await probe.close();
  app = await startServer({ ...configFromEnv({ SW_BASE_URL: `http://127.0.0.1:${port}`, SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port });
  base = `http://127.0.0.1:${port}`;
});
after(async () => { await app.close(); await idp.close(); rmSync(dir, { recursive: true, force: true }); });

const NAV = {
  accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document',
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
};
interface Hit { status: number; location: string | null; setCookies: string[]; body: string }

/** A browser for these tests. node:http, not fetch: fetch always sends its own Sec-Fetch-Mode (cors). */
class Browser {
  cookies = new Map<string, string>();
  hits: Hit[] = [];
  go(url: string, headers: Record<string, string> = NAV, method = 'GET', body?: string): Promise<Hit> {
    const abs = url.startsWith('http') ? url : base + url;
    const h: Record<string, string> = { ...headers };
    if (abs.startsWith(base) && this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    return new Promise((resolve, reject) => {
      const rq = request(abs, { method, headers: h }, (rs) => {
        let text = '';
        rs.on('data', (c) => { text += c; });
        rs.on('end', () => {
          const setCookies = rs.headers['set-cookie'] ?? [];
          if (abs.startsWith(base)) for (const c of setCookies) {
            const [pair, ...attrs] = c.split(';');
            const i = pair.indexOf('=');
            const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
            if (value === '' || attrs.some((a) => /max-age=0\b/i.test(a))) this.cookies.delete(name); else this.cookies.set(name, value);
          }
          const hit = { status: rs.statusCode ?? 0, location: rs.headers.location ?? null, setCookies, body: text };
          this.hits.push(hit);
          resolve(hit);
        });
      });
      rq.on('error', reject);
      rq.end(body);
    });
  }
  /** Opens a page and follows redirects (through the fake Keycloak too) like a browser does. */
  async open(path: string, headers: Record<string, string> = NAV): Promise<Hit> {
    this.hits = [];
    let r = await this.go(path, headers);
    for (let i = 0; i < 8 && r.status === 302 && r.location; i++) r = await this.go(r.location.startsWith('http') ? r.location : base + r.location);
    return r;
  }
}

test('signed in at Keycloak: opening the front page signs in without a click and comes back to it', async () => {
  idp.signedIn = true; idp.user = { sub: 'silent-1', roles: ['member'] }; idp.tamper = null;
  const b = new Browser();
  const r = await b.open('/wiki');
  assert.equal(r.status, 200);
  assert.deepEqual(b.hits.slice(0, 2).map((h) => h.location?.replace(/\?.*$/, '')), ['/auth/login', `${idp.issuer}/auth`]);
  assert.equal(b.hits[0].location, '/auth/login?silent=1&next=%2Fwiki');
  assert.equal(idp.seen.prompt, 'none');
  assert.equal(idp.seen.challengeMethod, 'S256');
  assert.equal(idp.seen.verifierOk, true);
  const cb = b.hits.find((h) => h.setCookies.some((c) => c.startsWith('sw_session=')))!;
  assert.equal(cb.location, '/wiki');
  assert.ok(b.cookies.get('sw_session'));
  assert.match(r.body, /id="play-now"/);
  // signed in: the next page load is not probed, even without the marker
  b.cookies.delete('sw_sso');
  const again = await b.go('/');
  assert.equal(again.status, 200);
  assert.match(again.body, /id="play-now"/);
});

test('not signed in at Keycloak: login_required & co. → back on the page, signed out, no error, no loop', async () => {
  idp.signedIn = false;
  try {
    for (const err of ['login_required', 'interaction_required', 'consent_required']) {
      idp.silentError = err;
      const b = new Browser();
      const r = await b.open('/');
      assert.equal(r.status, 200, err);
      assert.equal(b.hits.length, 5, err);   // page → /auth/login?silent=1 → Keycloak → callback → page
      assert.equal(b.hits[3].location, '/');
      assert.equal(b.cookies.get('sw_session'), undefined);
      assert.equal(b.cookies.get('sw_login'), undefined);
      assert.equal(b.cookies.get('sw_sso'), '1');
      assert.match(r.body, /id="sign-in"/);
      // loop guard: the marker is there, the page is simply served
      const again = await b.go('/');
      assert.equal(again.status, 200);
      assert.equal(again.location, null);
    }
    // the login cookie got lost (another tab): still quiet
    const lost = await new Browser().go('/auth/callback?error=login_required&state=x');
    assert.deepEqual([lost.status, lost.location], [302, '/']);
  } finally { idp.signedIn = true; idp.silentError = 'login_required'; }
});

test('a silent sign-in that does not check out stays quiet; a normal one still says what went wrong', async () => {
  idp.signedIn = true; idp.user = { sub: 'silent-2', roles: ['member'] };
  idp.tamper = 'bad-sig';
  try {
    const b = new Browser();
    const r = await b.open('/wiki');
    assert.equal(r.status, 200);
    assert.equal(b.cookies.get('sw_session'), undefined);
    const click = new Jar(base);
    const n = await click.signIn();
    assert.equal(n.status, 400);
  } finally { idp.tamper = null; }
  // a normal sign-in refused by Keycloak still shows the page it always showed
  const j = new Jar(base);
  const lr = await j.go('/auth/login');
  const st = new URL(lr.headers.get('location')!).searchParams.get('state');
  assert.equal((await j.go(`/auth/callback?error=access_denied&state=${st}`)).status, 400);
});

test('signing out sets the "out" marker: no silent sign-in until "Sign in" is pressed', async () => {
  idp.signedIn = true; idp.user = { sub: 'silent-3', roles: ['member'] };
  const b = new Browser();
  await b.open('/');
  assert.ok(b.cookies.get('sw_session'));
  const me = JSON.parse((await b.go('/api/me', { accept: 'application/json' })).body) as { csrf: string };
  const out = await b.go('/auth/logout', { 'content-type': 'application/json', origin: base, 'x-csrf-token': me.csrf }, 'POST', '{}');
  assert.equal(out.status, 200);
  assert.ok(out.setCookies.some((c) => /^sw_sso=out; .*HttpOnly; SameSite=Lax; Max-Age=43200/.test(c)), out.setCookies.join(' | '));
  // still signed in at Keycloak (in this fake), but the page stays signed out
  const page = await b.open('/');
  assert.equal(b.hits.length, 1);
  assert.match(page.body, /id="sign-in"/);
  // a hand-made silent URL does not get around it, and keeps the marker
  const s = await b.go('/auth/login?silent=1&next=/wiki');
  assert.deepEqual([s.status, s.location, s.setCookies.length], [302, '/wiki', 0]);
  // "Sign in" (→ /play → /auth/login) clears it and signs in as always
  const r = await b.open('/play');
  assert.equal(r.status, 200);
  assert.equal(idp.seen.prompt, null);
  assert.equal(b.cookies.get('sw_sso'), undefined);
  assert.ok(b.cookies.get('sw_session'));
  // /auth/switch signs out too, with the same marker
  const sw = await b.go('/auth/switch');
  assert.ok(sw.setCookies.some((c) => c.startsWith('sw_sso=out;')));
});

test('only top-level page loads by browsers are probed', async () => {
  const not = async (path: string, headers: Record<string, string>, label: string) => {
    const r = await new Browser().go(path, headers);
    assert.notEqual(r.location?.startsWith('/auth/login?silent=1'), true, label);
    assert.equal(r.setCookies.some((c) => c.startsWith('sw_sso=')), false, label);
  };
  await not('/api/me', NAV, 'API');
  await not('/site/site.css', NAV, 'asset');
  await not('/', { ...NAV, 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }, 'XHR');
  await not('/', { ...NAV, accept: 'application/json' }, 'JSON accept');
  await not('/', { ...NAV, 'sec-purpose': 'prefetch' }, 'prefetch');
  await not('/', { ...NAV, 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' }, 'crawler');
  await not('/', { ...NAV, 'user-agent': 'curl/8.0' }, 'curl');
  await not('/', { accept: NAV.accept }, 'no user agent');
  await not('/', { ...NAV, cookie: 'sw_sso=1' }, 'marker');
  const head = await new Browser().go('/', NAV, 'HEAD');
  assert.equal(head.status, 200, 'HEAD');
  // /play keeps its old behaviour: straight to the normal sign-in
  assert.equal((await new Browser().go('/play')).location, '/auth/login');
});

test('helpers: marker cookie flags, silent errors, safe next, navigation check', () => {
  const c = markerSet(true, '1');
  for (const f of [/^__Host-sw_sso=1;/, /; Path=\//, /; HttpOnly/, /; SameSite=Lax/, /; Secure/, /Max-Age=300/]) assert.match(c, f);
  assert.doesNotMatch(c, /Domain/i);
  for (const e of ['login_required', 'interaction_required', 'consent_required']) assert.ok(isSilentError(e));
  assert.ok(!isSilentError('access_denied'));
  for (const ok of ['/', '/wiki', '/wiki/', '/wiki/spells', '/play']) assert.equal(safeNext(ok), ok);
  for (const bad of ['//evil.example', 'https://evil.example', '/api/me', '/wiki/../x', '', null]) assert.equal(safeNext(bad), '/');
  assert.ok(isPageNavigation('GET', NAV));
  assert.ok(!isPageNavigation('POST', NAV));
});
