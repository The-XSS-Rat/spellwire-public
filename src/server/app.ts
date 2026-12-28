// The Spellwire server: members sign in through Keycloak, get the game, their saves, the live world and the spell library.
// Anyone may read the front page and the wiki; the game itself (/play) and everything under /api is for signed-in members.
// Rules kept here: sessions in a __Host- cookie; every state-changing route needs the session's CSRF token and a matching Origin.
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse, Server } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createHash } from 'node:crypto';
import type { Config } from './config.ts';
import { Oidc, OidcError } from './oidc.ts';
import { seal, unseal, parseCookies, cookieName, setCookie, clearCookie, randomToken, uidOf, safeEqual } from './cookies.ts';
import { Store, MAX_SAVE_BYTES } from './store.ts';
import { FREE_LEVEL, FREE_LESSONS, freeTrouble, stampTier } from '../core/game/tier.ts';
import { signatureOk, readEvent, linkWithRef, isMembershipPage } from './stripe.ts';
import { LESSONS } from '../core/learn/lessons.ts';
import type { Slot } from './store.ts';
import { Hub } from './hub.ts';
import { callsignProblem, PHRASES } from './names.ts';
import { AUTH_SLOT, CTA_SLOT, LOGIN_HELP } from '../site/slots.ts';
import { SUB, progressBody } from './progress.ts';
import { isPageNavigation, isSilentError, markerClear, markerSet, readMarker, safeNext } from './silent.ts';

interface Session { uid: string; roles: string[]; csrf: string }
interface Login { state: string; verifier: string; nonce: string; silent?: boolean; next?: string }
export interface Running { server: Server; port: number; hub: Hub; store: Store; close: () => Promise<void> }

const LOGIN_SECONDS = 600;

function gatePage(title: string, lines: string[], link?: { href: string; text: string }): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Spellwire</title></head>
<body style="margin:0;background:#05070d;color:#d7e3f4;font:15px/1.5 ui-monospace,Menlo,Consolas,monospace;display:flex;min-height:100vh;align-items:center;justify-content:center">
<div style="max-width:560px;margin:24px;padding:26px 28px;border:1px solid rgba(34,227,255,.35);background:#0a101c">
<div style="letter-spacing:.3em;color:#22e3ff;font-weight:700;margin-bottom:14px">SPELLWIRE</div>
<h1 style="font-size:18px;margin:0 0 10px;color:#fff">${esc(title)}</h1>
${lines.map((l) => `<p style="margin:8px 0">${esc(l)}</p>`).join('\n')}
${link ? `<p style="margin:18px 0 0"><a style="color:#22e3ff" href="${esc(link.href)}">${esc(link.text)}</a></p>` : ''}
</div></body></html>`;
}

export async function startServer(cfg: Config): Promise<Running> {
  const store = new Store(cfg.dataDir);
  await store.init();
  const hub = new Hub(cfg.maxPlayers, store);
  const oidc = new Oidc(cfg.issuer, cfg.clientId, cfg.baseUrl);

  const etagOf = (body: Buffer) => `"${createHash('sha256').update(body).digest('base64url').slice(0, 20)}"`;
  const files = new Map<string, { body: Buffer; type: string; etag: string }>();
  for (const [path, name, type] of [['/play', 'index.html', 'text/html; charset=utf-8'], ['/app.js', 'app.js', 'text/javascript; charset=utf-8'], ['/app.css', 'app.css', 'text/css; charset=utf-8']]) {
    const body = await readFile(join(cfg.staticDir, name));
    files.set(path, { body, type, etag: etagOf(body) });
  }

  // The public site: the front page and wiki (HTML, with a slot for the right button) and their pictures, film, style and script.
  // Only files that were in the folder at start are ever served, by exact name: a request cannot reach anything else.
  const SITE_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.webm': 'video/webm', '.mp4': 'video/mp4', '.woff2': 'font/woff2',
  };
  const sitePages = new Map<string, string>();
  const siteFiles = new Map<string, { body: Buffer; type: string; etag: string }>();
  const loadSite = async (dir: string, prefix: string) => {
    let names: string[] = [];
    try { names = await readdir(dir); } catch { return; }   // a build without the public pages still serves the game
    for (const name of names.sort()) {
      const type = SITE_TYPES[extname(name)];
      if (!type) { if (!name.includes('.')) await loadSite(join(dir, name), `${prefix}${name}/`); continue; }
      const body = await readFile(join(dir, name));
      if (type.startsWith('text/html')) sitePages.set(prefix + name, body.toString('utf8'));
      else siteFiles.set(prefix + name, { body, type, etag: etagOf(body) });
    }
  };
  await loadSite(join(cfg.staticDir, 'site'), '');

  const wsOrigin = cfg.origin.replace(/^http/, 'ws');
  const CSP_APP = `default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ${wsOrigin}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  const CSP_GATE = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  const CSP_SITE = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  const baseHeaders = (csp: string): Record<string, string> => ({
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'content-security-policy': csp, 'cache-control': 'no-store',
    ...(cfg.secure ? { 'strict-transport-security': 'max-age=31536000' } : {}),
  });

  const send = (res: ServerResponse, status: number, body: string | Buffer, type: string, extra: Record<string, string | string[]> = {}, csp = CSP_APP) => {
    res.writeHead(status, { ...baseHeaders(csp), 'content-type': type, ...extra });
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, value: unknown) => send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');
  const html = (res: ServerResponse, status: number, page: string, extra: Record<string, string | string[]> = {}) => send(res, status, page, 'text/html; charset=utf-8', extra, CSP_GATE);
  const redirect = (res: ServerResponse, to: string, cookies: string[] = []) => { res.writeHead(302, { ...baseHeaders(CSP_GATE), location: to, ...(cookies.length ? { 'set-cookie': cookies } : {}) }); res.end(); };

  const sessionOf = (req: IncomingMessage): Session | null => {
    const s = unseal<Session>(cfg.sessionSecret, 'session', parseCookies(req.headers.cookie)[cookieName(cfg.secure, 'sw_session')]);
    if (!s || typeof s.uid !== 'string' || !/^[0-9a-f]{32}$/.test(s.uid) || !Array.isArray(s.roles) || typeof s.csrf !== 'string') return null;
    // with the free game switched off, a session that holds no member role is no session
    if (!cfg.free && !s.roles.some((r) => cfg.roles.includes(r)) && !store.isPremium(s.uid)) return null;
    return s;
  };
  const isStaff = (s: Session) => s.roles.some((r) => cfg.staffRoles.includes(r));
  /** A member plays the whole game. Any other signed-in account plays the free game (core/game/tier.ts). */
  const hasRole = (s: Session) => s.roles.some((r) => cfg.roles.includes(r));
  const isMember = (s: Session) => hasRole(s) || store.isPremium(s.uid);   // by role, or by premium that was paid for
  /** Where "Get premium" leads: through this server when a payment can find its account again, else straight to the payment page. */
  const paysHere = () => cfg.stripeWebhookSecret !== '' && !isMembershipPage(cfg.joinUrl);   // the membership page finds the account itself and gives the realm role
  const premiumHref = () => (cfg.joinUrl ? (paysHere() ? '/premium' : cfg.joinUrl) : '');

  /** A state-changing request must come from our own page: right Origin, right CSRF token, JSON body. */
  const guarded = (req: IncomingMessage, s: Session): boolean => {
    const token = req.headers['x-csrf-token'];
    return req.headers.origin === cfg.origin && typeof token === 'string' && safeEqual(token, s.csrf) && String(req.headers['content-type'] ?? '').startsWith('application/json');
  };

  /** The body exactly as it was sent: a signature is checked over the bytes, not over what they parse to. */
  const readRaw = (req: IncomingMessage, limit: number): Promise<Buffer | undefined> => new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0, done = false;
    const finish = (v: Buffer | undefined) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { chunks.length = 0; finish(undefined); } else if (!done) chunks.push(c); });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(undefined));
  });

  const readBody = (req: IncomingMessage, limit: number): Promise<unknown | undefined> => new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0, done = false;
    const finish = (v: unknown | undefined) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c: Buffer) => {
      size += c.length;
      // too large: stop keeping it, but let the upload drain so the refusal can still be answered
      if (size > limit) { chunks.length = 0; finish(undefined); } else if (!done) chunks.push(c);
    });
    req.on('end', () => { try { finish(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { finish(undefined); } });
    req.on('error', () => finish(undefined));
  });

  // small fixed-window limits per member and kind of action
  const windows = new Map<string, { n: number; until: number }>();
  const allow = (uid: string, kind: string, max: number, seconds: number): boolean => {
    const key = `${uid}:${kind}`, now = Date.now();
    let w = windows.get(key);
    if (!w || w.until <= now) { w = { n: 0, until: now + seconds * 1000 }; windows.set(key, w); }
    if (windows.size > 20000) for (const [k, v] of windows) if (v.until <= now) windows.delete(k);
    return ++w.n <= max;
  };

  const validSave = (save: unknown, slot: Slot): save is { level: number } => {
    if (typeof save !== 'object' || save === null || Array.isArray(save)) return false;
    const s = save as Record<string, unknown>;
    return typeof s.v === 'number' && typeof s.level === 'number' && Number.isInteger(s.level) && s.level >= 1 && s.level <= 20
      && typeof s.xp === 'number' && s.xp >= 0 && Array.isArray(s.spells) && Array.isArray(s.stacks) && Array.isArray(s.items)
      && typeof s.lessons === 'object' && s.lessons !== null && s.testing === (slot === 'test');
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', cfg.baseUrl);
    const path = url.pathname;
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST' && method !== 'PUT') return send(res, 405, 'method not allowed', 'text/plain');

    if (path === '/healthz') return send(res, 200, 'ok', 'text/plain');

    // --- Stripe says a payment for premium went through, or was undone. Believed only with Stripe's signature. -------
    if (path === '/stripe/webhook') {
      if (!cfg.stripeWebhookSecret || method !== 'POST') return json(res, 404, { why: 'not found' });
      const raw = await readRaw(req, 256 * 1024);
      if (!raw || !signatureOk(cfg.stripeWebhookSecret, req.headers['stripe-signature'], raw, Date.now())) {
        console.log(JSON.stringify({ ev: 'premium', did: 'refused', why: 'signature' }));
        return json(res, 400, { why: 'signature' });
      }
      let event: unknown;
      try { event = JSON.parse(raw.toString('utf8')); } catch { return json(res, 400, { why: 'not json' }); }
      const read = readEvent(event, cfg.stripePaymentLink);
      if (!read) return json(res, 400, { why: 'not an event' });
      const r = await store.applyPayment(read.id, read.verdict, Date.now());
      for (const uid of r.uids) hub.tierChanged(uid, r.did === 'granted');
      console.log(JSON.stringify({ ev: 'premium', did: r.did, who: r.uids.map((u) => u.slice(0, 8)), why: r.why }));
      return json(res, 200, { received: true });   // also for events that change nothing: Stripe only needs to know it arrived
    }

    // --- Rat Pack asks for one account's progress, server to server. The account asked for is never logged. ----------
    if (path === '/api/internal/progress') {
      if (!cfg.hubToken) return json(res, 503, { why: 'not configured' });
      if (!safeEqual(String(req.headers.authorization ?? ''), `Bearer ${cfg.hubToken}`)) return json(res, 401, { why: 'not allowed' });
      if (method !== 'GET') return json(res, 405, { why: 'method not allowed' });
      const sub = url.searchParams.get('sub') ?? '';
      if (!SUB.test(sub)) return json(res, 400, { why: 'bad sub' });
      const written = await store.lessonsWritten(uidOf(sub));
      return written ? json(res, 200, progressBody(written)) : json(res, 404, { why: 'no saved game' });
    }

    // --- signing in ----------------------------------------------------------------------------
    // Silent sign-in (silent.ts): /auth/login?silent=1 asks Keycloak with prompt=none and never shows an error page.
    if (path === '/auth/login' && method === 'GET' && url.searchParams.get('silent') === '1') {
      const next = safeNext(url.searchParams.get('next'));
      // signed out here on purpose: stay signed out (and keep the "out" marker) until "Sign in" is pressed
      if (readMarker(cfg.secure, req.headers.cookie) === 'out') return redirect(res, next);
      try {
        const b = await oidc.begin({ silent: true });
        const login: Login = { state: b.state, verifier: b.verifier, nonce: b.nonce, silent: true, next };
        return redirect(res, b.url, [setCookie(cfg.secure, 'sw_login', seal(cfg.sessionSecret, 'login', { ...login }, LOGIN_SECONDS), LOGIN_SECONDS), markerSet(cfg.secure, '1')]);
      } catch {
        return redirect(res, next, [markerSet(cfg.secure, '1')]);
      }
    }
    if (path === '/auth/login' && method === 'GET') {
      try {
        const b = await oidc.begin();
        const login: Login = { state: b.state, verifier: b.verifier, nonce: b.nonce };
        // pressing "Sign in" clears the silent sign-in marker, so signing out here no longer holds it back afterwards
        return redirect(res, b.url, [setCookie(cfg.secure, 'sw_login', seal(cfg.sessionSecret, 'login', { ...login }, LOGIN_SECONDS), LOGIN_SECONDS), markerClear(cfg.secure)]);
      } catch (e) {
        console.log(JSON.stringify({ ev: 'login-unavailable', why: e instanceof Error ? e.message : 'error' }));
        return html(res, 502, gatePage('Sign-in is not available right now', ['Spellwire could not reach the account service. Try again in a minute.'], { href: '/play', text: 'Try again' }));
      }
    }
    if (path === '/auth/callback' && method === 'GET') {
      const login = unseal<Login>(cfg.sessionSecret, 'login', parseCookies(req.headers.cookie)[cookieName(cfg.secure, 'sw_login')]);
      const gone = clearCookie(cfg.secure, 'sw_login');
      const code = url.searchParams.get('code'), state = url.searchParams.get('state');
      // A silent round trip never shows an error: back to the page, signed out; the marker stops another probe.
      // login_required & co. also when the login cookie was lost (a second tab, it expired).
      const silent = login?.silent === true;
      const quiet = () => redirect(res, safeNext(login?.next), [gone, markerSet(cfg.secure, '1')]);
      if (isSilentError(url.searchParams.get('error')) && (silent || !login)) return quiet();
      if (silent && (!code || !state || !safeEqual(state, login.state))) return quiet();
      if (!login || !code || !state || !safeEqual(state, login.state)) {
        return html(res, 400, gatePage('That sign-in did not complete', ['The sign-in was cancelled, took too long, or was started in another window.', LOGIN_HELP], { href: '/play', text: 'Start again' }), { 'set-cookie': [gone] });
      }
      try {
        const who = await oidc.finish(code, login.verifier, login.nonce);
        const roles = who.roles.filter((r) => cfg.roles.includes(r));
        const uid = uidOf(who.sub);
        if (roles.length === 0 && !cfg.free && !store.isPremium(uid)) {
          if (silent) return quiet();   // not offered uninvited: the "for members" page waits for a click on Sign in
          console.log(JSON.stringify({ ev: 'refused', uid: uid.slice(0, 8), why: 'not a member' }));
          return html(res, 403, gatePage('Spellwire is for members', [
            'You are signed in, but this account is not a member yet.', LOGIN_HELP,
            'Membership is granted by The XSS Rat (Uncle Rat): with an invite link, or as part of the Endless community.',
          ], { href: '/auth/switch', text: 'Sign out and use another account' }), { 'set-cookie': [gone] });
        }
        const session: Session = { uid, roles, csrf: randomToken() };
        console.log(JSON.stringify({ ev: 'signed-in', uid: uid.slice(0, 8), tier: roles.length ? 'member' : 'free' }));
        return redirect(res, silent ? safeNext(login.next) : '/play', [gone, setCookie(cfg.secure, 'sw_session', seal(cfg.sessionSecret, 'session', { ...session }, cfg.sessionSeconds), cfg.sessionSeconds)]);
      } catch (e) {
        console.log(JSON.stringify({ ev: 'sign-in-failed', why: e instanceof OidcError ? e.message : 'error' }));
        if (silent) return quiet();
        return html(res, 400, gatePage('That sign-in did not complete', ['The account service answered with something Spellwire could not verify.', LOGIN_HELP], { href: '/play', text: 'Start again' }), { 'set-cookie': [gone] });
      }
    }
    // Signing out sets the "out" marker: no silent sign-in for 12 hours, until "Sign in" is pressed.
    if (path === '/auth/switch' && method === 'GET') return redirect(res, await oidc.logoutUrl(cfg.baseUrl), [clearCookie(cfg.secure, 'sw_session'), markerSet(cfg.secure, 'out')]);

    const s = sessionOf(req);

    if (path === '/auth/logout' && method === 'POST') {
      if (!s || !guarded(req, s)) return json(res, 403, { why: 'not allowed' });
      res.setHeader('set-cookie', [clearCookie(cfg.secure, 'sw_session'), markerSet(cfg.secure, 'out')]);
      return json(res, 200, { url: await oidc.logoutUrl(cfg.baseUrl) });
    }

    // --- premium: on to the payment page, with a reference that finds this account again ------------------------
    if (path === '/premium' && method === 'GET') {
      if (!cfg.joinUrl) return send(res, 404, 'not found', 'text/plain');
      if (!s) return redirect(res, '/auth/login');                       // sign in first: a payment needs an account to land on
      if (isMember(s)) return redirect(res, '/play');
      if (!paysHere()) return redirect(res, cfg.joinUrl);
      if (!allow(s.uid, 'premium', 30, 3600)) return send(res, 429, 'Try again in a while.', 'text/plain');
      return redirect(res, linkWithRef(cfg.joinUrl, await store.premiumRef(s.uid, Date.now(), () => randomToken(24))));
    }

    // --- the public pages: front page, wiki, and what they show ------------------------------------
    if (method === 'GET' || method === 'HEAD') {
      const pageName = path === '/' ? 'index.html' : path === '/wiki' || path === '/wiki/' ? 'wiki/index.html' : /^\/wiki\/[a-z]{1,24}$/.test(path) ? `${path.slice(1)}.html` : null;
      if (pageName) {
        const page = sitePages.get(pageName);
        if (!page) return path === '/' ? redirect(res, '/play') : send(res, 404, 'not found', 'text/plain');
        // Signed out, a real page load, no marker: once through Keycloak with prompt=none (silent.ts). Signed in there →
        // back here signed in, with "Play now" instead of "Sign in". The marker is set now, so nothing can loop.
        if (!s && isPageNavigation(method, req.headers) && !readMarker(cfg.secure, req.headers.cookie)) {
          return redirect(res, `/auth/login?silent=1&next=${encodeURIComponent(safeNext(path))}`, [markerSet(cfg.secure, '1')]);
        }
        // the one thing that differs per visitor: a signed-in member gets "Play now", anyone else the way to sign in
        const auth = s ? '<a class="btn play" id="play-now" href="/play">▶ Play now</a>' : `<a class="btn" id="sign-in" href="/play">${cfg.free ? 'Sign in' : 'Members: sign in'}</a>`;
        const cta = s ? '<a class="btn play big" href="/play">▶ Play now</a>'
          : cfg.free
            ? `<a class="btn play big" href="/play">Play free</a><span class="note">${LOGIN_HELP}</span><span class="note">Free with any XSS Rat account, up to level ${FREE_LEVEL}. Members get all ${LESSONS.length} lessons, every spell type and coded gear: membership comes with an invite from Uncle Rat, ${cfg.joinUrl ? `with the Endless community, or <a class="premium" href="${premiumHref()}" rel="noopener noreferrer">${isMembershipPage(cfg.joinUrl) ? 'as a monthly membership' : 'with premium'}</a>` : 'or with the Endless community'}.</span>`
            : '<a class="btn play big" href="/play">Sign in and play</a><span class="note">${LOGIN_HELP}</span><span class="note">Spellwire is for members of The XSS Rat. Membership comes with an invite from Uncle Rat, or with the Endless community.</span>';
        const body = page.split(AUTH_SLOT).join(auth).split(CTA_SLOT).join(cta);
        return send(res, 200, method === 'HEAD' ? '' : body, 'text/html; charset=utf-8', {}, CSP_SITE);
      }
      if (path.startsWith('/site/')) {
        const f = siteFiles.get(path.slice(6));
        if (!f) return send(res, 404, 'not found', 'text/plain');
        const head = { etag: f.etag, 'cache-control': 'public, max-age=3600', 'accept-ranges': 'bytes' };
        if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, { ...baseHeaders(CSP_SITE), ...head }); return res.end(); }
        // a film is asked for in pieces: one range of bytes at a time
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
        if (range && (range[1] !== '' || range[2] !== '')) {
          const size = f.body.length;
          const from = range[1] === '' ? Math.max(0, size - Number(range[2])) : Number(range[1]);
          const to = range[1] === '' || range[2] === '' ? size - 1 : Math.min(size - 1, Number(range[2]));
          if (from > to || from >= size) return send(res, 416, 'range not satisfiable', 'text/plain', { 'content-range': `bytes */${size}` }, CSP_SITE);
          return send(res, 206, method === 'HEAD' ? '' : f.body.subarray(from, to + 1), f.type, { ...head, 'content-range': `bytes ${from}-${to}/${size}`, 'content-length': String(to - from + 1) }, CSP_SITE);
        }
        return send(res, 200, method === 'HEAD' ? '' : f.body, f.type, { ...head, 'content-length': String(f.body.length) }, CSP_SITE);
      }
    }

    // --- the game itself ------------------------------------------------------------------------
    const file = files.get(path);
    if (file && (method === 'GET' || method === 'HEAD')) {
      if (!s) return path === '/play' ? redirect(res, '/auth/login') : send(res, 401, 'sign in first', 'text/plain');
      if (req.headers['if-none-match'] === file.etag) { res.writeHead(304, { ...baseHeaders(CSP_APP), etag: file.etag, 'cache-control': 'no-cache' }); return res.end(); }
      return send(res, 200, method === 'HEAD' ? '' : file.body, file.type, { etag: file.etag, 'cache-control': 'no-cache' });
    }

    if (!path.startsWith('/api/')) return send(res, 404, 'not found', 'text/plain');
    if (!s) return json(res, 401, { why: 'signed out' });
    const me = store.player(s.uid);

    if (path === '/api/me' && method === 'GET') {
      return json(res, 200, { id: s.uid.slice(0, 8), callsign: me?.callsign ?? null, staff: isStaff(s), csrf: s.csrf, phrases: PHRASES, online: hub.online(),
        free: !isMember(s), freeLevel: FREE_LEVEL, freeLessons: FREE_LESSONS, join: premiumHref() || null, premium: store.isPremium(s.uid) });
    }
    if (path === '/api/save' && method === 'GET') {
      const slot = url.searchParams.get('slot') === 'test' ? 'test' : 'main';
      if (slot === 'test' && !isStaff(s)) return json(res, 403, { why: 'the testing game is for staff' });
      const cur = await store.readSave(s.uid, slot);
      if (cur && slot === 'main' && typeof cur.save === 'object' && cur.save !== null) stampTier(cur.save as { free?: boolean }, !isMember(s));
      return json(res, 200, cur ?? { rev: 0, save: null });   // no save yet is an answer, not an error
    }

    if (path === '/api/library' && method === 'GET') return json(res, 200, { list: store.list(s.uid) });
    if (path === '/api/hiscores' && method === 'GET') return json(res, 200, store.hiscores(s.uid));

    // everything below changes something
    if (method !== 'POST' && method !== 'PUT') return json(res, 405, { why: 'method not allowed' });
    if (!guarded(req, s)) return json(res, 403, { why: 'this request did not come from the game page' });

    if (path === '/api/save' && method === 'PUT') {
      const slot: Slot = url.searchParams.get('slot') === 'test' ? 'test' : 'main';
      if (slot === 'test' && !isStaff(s)) return json(res, 403, { why: 'the testing game is for staff' });
      // while a party fight runs (or is being gathered) the server keeps the save: it books the result itself
      if (slot === 'main' && hub.parties.locked(s.uid)) return json(res, 423, { why: 'Your game is in a party fight. The server saves it when the fight ends.' });
      if (!allow(s.uid, 'save', 40, 60)) return json(res, 429, { why: 'saving too often' });
      const body = (await readBody(req, MAX_SAVE_BYTES)) as { rev?: unknown; save?: unknown } | undefined;
      if (body === undefined) return json(res, 413, { why: 'that save is too large or is not JSON' });
      if (typeof body !== 'object' || body === null || typeof body.rev !== 'number' || !Number.isInteger(body.rev) || body.rev < 0 || !validSave(body.save, slot)) return json(res, 400, { why: 'that is not a Spellwire save' });
      if (slot === 'main') {
        // a free account's save is checked against the one it had: it may keep what it has, and gain nothing members-only
        if (!isMember(s)) {
          const had = await store.readSave(s.uid, 'main');
          const why = freeTrouble(had ? had.save : null, body.save);
          if (why) return json(res, 403, { why, limit: true });
        }
        stampTier(body.save as { free?: boolean }, !isMember(s));
      }
      const r = await store.writeSave(s.uid, slot, body.rev, body.save);
      if (r.ok && me && slot === 'main') hub.refresh(s.uid, me.callsign, body.save.level);
      return json(res, r.ok ? 200 : 409, { rev: r.rev });
    }
    if (path === '/api/callsign' && method === 'POST') {
      if (!allow(s.uid, 'callsign', 8, 3600)) return json(res, 429, { why: 'You have changed your callsign a lot. Try again later.' });
      const body = (await readBody(req, 512)) as { callsign?: unknown } | undefined;
      const problem = callsignProblem(body?.callsign);
      if (problem) return json(res, 400, { why: problem });
      const name = String(body?.callsign);
      if ((await store.setCallsign(s.uid, name)) === 'taken') return json(res, 409, { why: 'Somebody already has that callsign.' });
      hub.refresh(s.uid, name, store.player(s.uid)?.level ?? 1);
      return json(res, 200, { callsign: name });
    }
    if (path === '/api/library' && method === 'POST') {
      const body = (await readBody(req, 16384)) as { do?: unknown; src?: unknown; id?: unknown } | undefined;
      if (!body || typeof body !== 'object') return json(res, 400, { why: 'bad request' });
      if (body.do === 'publish') {
        // above the 20-spell cap, so the cap (not the limiter) is what a member normally meets
        if (!allow(s.uid, 'publish', 40, 3600)) return json(res, 429, { why: 'You have published a lot. Try again later.' });
        const r = await store.publish(s.uid, body.src);
        return json(res, r.ok ? 200 : 400, r);
      }
      const id = typeof body.id === 'number' && Number.isInteger(body.id) ? body.id : -1;
      if (body.do === 'star') {
        if (!allow(s.uid, 'star', 60, 60)) return json(res, 429, { why: 'slow down' });
        const n = await store.star(s.uid, id);
        return n === null ? json(res, 404, { why: 'that spell is gone' }) : json(res, 200, { stars: n });
      }
      if (body.do === 'remove') return (await store.unpublish(s.uid, id, isStaff(s))) ? json(res, 200, { ok: true }) : json(res, 404, { why: 'that spell is not yours to remove' });
      return json(res, 400, { why: 'bad request' });
    }
    return json(res, 404, { why: 'not found' });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.log(JSON.stringify({ ev: 'error', path: (req.url ?? '').split('?')[0], why: e instanceof Error ? e.message : 'error' }));
      if (!res.headersSent) send(res, 500, 'something went wrong', 'text/plain'); else res.end();
    });
  });
  server.requestTimeout = 20_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 60;

  // the live world: only a signed-in member with a callsign, and only from our own page
  server.on('upgrade', (req, socket, head) => {
    const refuse = (code: number, text: string) => { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    try {
      if (new URL(req.url ?? '/', cfg.baseUrl).pathname !== '/ws') return refuse(404, 'Not Found');
      if (req.headers.origin !== cfg.origin) return refuse(403, 'Forbidden');
      const s = sessionOf(req);
      if (!s) return refuse(401, 'Unauthorized');
      const me = store.player(s.uid);
      if (!me) return refuse(409, 'Conflict');
      hub.accept(req, socket, head, { uid: s.uid, callsign: me.callsign, level: me.level, free: !isMember(s), role: hasRole(s) });
    } catch { refuse(400, 'Bad Request'); }
  });

  await new Promise<void>((resolve) => server.listen(cfg.port, resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : cfg.port;
  return {
    server, port, hub, store,
    close: () => new Promise<void>((resolve) => { hub.close(); server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
