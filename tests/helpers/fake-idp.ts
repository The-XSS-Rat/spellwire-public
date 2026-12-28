// A small stand-in for Keycloak, for tests: OpenID Connect discovery, an authorize endpoint that signs the chosen
// test user in at once, a token endpoint that checks the PKCE verifier, and the realm's public key.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { generateKeyPairSync, createSign, createHash, createHmac, randomBytes } from 'node:crypto';

export interface TestUser { sub: string; roles: string[] }
export type Tamper = null | 'alg-none' | 'hs256' | 'wrong-aud' | 'wrong-iss' | 'expired' | 'bad-nonce' | 'bad-sig' | 'unknown-kid' | 'no-roles-claim';

export interface FakeIdp {
  issuer: string;
  user: TestUser;
  tamper: Tamper;
  /** false: nobody is signed in at the provider, so prompt=none answers error=login_required (or `silentError`). */
  signedIn: boolean;
  silentError: string;
  seen: { prompt: string | null; challengeMethod: string | null; scope: string | null; clientId: string | null; redirectUri: string | null; verifierOk: boolean | null; tokenCalls: number };
  close: () => Promise<void>;
}

const b64 = (v: Buffer | string) => Buffer.from(v).toString('base64url');

export async function startFakeIdp(): Promise<FakeIdp> {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'k1', use: 'sig', alg: 'RS256' };
  const codes = new Map<string, { user: TestUser; nonce: string; challenge: string; clientId: string; redirectUri: string }>();
  let server: Server;
  const idp: FakeIdp = {
    issuer: '', user: { sub: 'user-1', roles: ['member'] }, tamper: null, signedIn: true, silentError: 'login_required',
    seen: { prompt: null, challengeMethod: null, scope: null, clientId: null, redirectUri: null, verifierOk: null, tokenCalls: 0 },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };

  const sign = (claims: Record<string, unknown>): string => {
    const t = idp.tamper;
    const header = { alg: t === 'alg-none' ? 'none' : t === 'hs256' ? 'HS256' : 'RS256', typ: 'JWT', kid: t === 'unknown-kid' ? 'nope' : 'k1' };
    const body = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
    if (t === 'alg-none') return `${body}.`;
    if (t === 'hs256') return `${body}.${b64(createHmac('sha256', JSON.stringify(jwk)).update(body).digest())}`;   // the classic key-confusion attack
    const key = t === 'bad-sig' ? other.privateKey : privateKey;
    return `${body}.${b64(createSign('RSA-SHA256').update(body).sign(key))}`;
  };

  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', idp.issuer);
    const json = (v: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (url.pathname === '/realms/labs/.well-known/openid-configuration') {
      return json({ issuer: idp.issuer, authorization_endpoint: `${idp.issuer}/auth`, token_endpoint: `${idp.issuer}/token`, jwks_uri: `${idp.issuer}/certs`, end_session_endpoint: `${idp.issuer}/logout` });
    }
    if (url.pathname === '/realms/labs/certs') return json({ keys: [jwk] });
    if (url.pathname === '/realms/labs/auth') {
      const q = url.searchParams;
      idp.seen.prompt = q.get('prompt');
      if (q.get('prompt') === 'none' && !idp.signedIn) {
        res.writeHead(302, { location: `${q.get('redirect_uri')}?error=${idp.silentError}&state=${encodeURIComponent(q.get('state') ?? '')}` });
        return res.end();
      }
      idp.seen.challengeMethod = q.get('code_challenge_method'); idp.seen.scope = q.get('scope'); idp.seen.clientId = q.get('client_id'); idp.seen.redirectUri = q.get('redirect_uri');
      const code = randomBytes(12).toString('hex');
      // a browser can say who it is with a cookie "as=<sub>|<role,role>", so two browsers can be two members
      const as = /(?:^|;\s*)as=([^;]+)/.exec(req.headers.cookie ?? '');
      const chosen: TestUser = as ? { sub: decodeURIComponent(as[1]).split('|')[0], roles: (decodeURIComponent(as[1]).split('|')[1] ?? '').split(',').filter(Boolean) } : { ...idp.user };
      codes.set(code, { user: chosen, nonce: q.get('nonce') ?? '', challenge: q.get('code_challenge') ?? '', clientId: q.get('client_id') ?? '', redirectUri: q.get('redirect_uri') ?? '' });
      res.writeHead(302, { location: `${q.get('redirect_uri')}?code=${code}&state=${encodeURIComponent(q.get('state') ?? '')}` });
      return res.end();
    }
    if (url.pathname === '/realms/labs/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        idp.seen.tokenCalls++;
        const f = new URLSearchParams(raw);
        const c = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? '');   // a code works once
        const verifierOk = !!c && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === c.challenge;
        idp.seen.verifierOk = verifierOk;
        if (!c || !verifierOk || f.get('client_id') !== c.clientId || f.get('redirect_uri') !== c.redirectUri || f.get('grant_type') !== 'authorization_code') return json({ error: 'invalid_grant' }, 400);
        const now = Math.floor(Date.now() / 1000);
        const t = idp.tamper;
        const claims: Record<string, unknown> = {
          iss: t === 'wrong-iss' ? 'https://evil.example/realms/labs' : idp.issuer,
          aud: t === 'wrong-aud' ? 'some-other-client' : c.clientId, azp: t === 'wrong-aud' ? 'some-other-client' : c.clientId,
          sub: c.user.sub, iat: now, exp: t === 'expired' ? now - 600 : now + 300,
          nonce: t === 'bad-nonce' ? 'not-the-nonce' : c.nonce,
        };
        if (t !== 'no-roles-claim') claims.realm_access = { roles: c.user.roles };
        json({ access_token: 'x', token_type: 'Bearer', id_token: sign(claims) });
      });
      return;
    }
    if (url.pathname === '/realms/labs/logout') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('signed out'); }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  idp.issuer = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/realms/labs`;
  return idp;
}

/** A browser-like client for tests: keeps cookies, never follows redirects by itself. */
export class Jar {
  cookies = new Map<string, string>();
  base: string;
  constructor(base: string) { this.base = base; }
  private header(): string { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  async go(path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<Response> {
    const url = path.startsWith('http') ? path : this.base + path;
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    if (url.startsWith(this.base) && this.cookies.size) headers.cookie = this.header();
    const r = await fetch(url, { ...init, headers, redirect: 'manual' });
    if (url.startsWith(this.base)) for (const c of r.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
      if (value === '' || attrs.some((a) => /max-age=0\b/i.test(a))) this.cookies.delete(name); else this.cookies.set(name, value);
    }
    return r;
  }
  /** Follows the sign-in dance: /play → /auth/login → the identity provider → /auth/callback → /play. Returns the last response. */
  async signIn(): Promise<Response> {
    let r = await this.go('/play');
    for (let i = 0; i < 6 && r.status === 302; i++) r = await this.go(r.headers.get('location') ?? '/');
    return r;
  }
  async csrf(): Promise<string> { return ((await (await this.go('/api/me')).json()) as { csrf: string }).csrf; }
  async post(path: string, body: unknown, method = 'POST', headers: Record<string, string> = {}): Promise<Response> {
    return this.go(path, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin: this.base, 'x-csrf-token': await this.csrf(), ...headers } });
  }
}
