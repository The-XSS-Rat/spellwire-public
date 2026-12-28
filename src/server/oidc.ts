// OpenID Connect sign-in against Keycloak: authorization code flow with PKCE (S256), public client, no client secret.
// The id token is verified here: RS256 signature against the realm's published keys, issuer, audience, expiry and nonce.
import { createPublicKey, verify as verifySig } from 'node:crypto';
import { sha256url, randomToken } from './cookies.ts';

export interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; end_session_endpoint?: string }
export interface Identity { sub: string; roles: string[] }
interface Jwk { kty?: string; kid?: string; use?: string; alg?: string; n?: string; e?: string }

export class OidcError extends Error {}

export class Oidc {
  private disc: { at: number; value: Discovery } | null = null;
  private keys: { at: number; list: Jwk[] } | null = null;
  private issuer: string;
  private clientId: string;
  private redirectUri: string;

  constructor(issuer: string, clientId: string, baseUrl: string) {
    this.issuer = issuer;
    this.clientId = clientId;
    this.redirectUri = `${baseUrl}/auth/callback`;
  }

  private async getJson(url: string, init?: RequestInit): Promise<unknown> {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(6000), redirect: 'error' });
    if (!r.ok) throw new OidcError(`identity provider answered ${r.status}`);
    return r.json();
  }

  async discovery(): Promise<Discovery> {
    if (this.disc && Date.now() - this.disc.at < 600_000) return this.disc.value;
    const d = (await this.getJson(`${this.issuer}/.well-known/openid-configuration`)) as Discovery;
    if (!d || d.issuer !== this.issuer) throw new OidcError('identity provider reports a different issuer');
    for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
      if (typeof d[k] !== 'string' || new URL(d[k]).origin !== new URL(this.issuer).origin) throw new OidcError(`identity provider's ${k} is on another host`);
    }
    this.disc = { at: Date.now(), value: d };
    return d;
  }

  /** Everything needed to start a sign-in: where to send the browser, and what to remember until it comes back.
   *  `silent`: prompt=none, so Keycloak answers at once (signed in there, or login_required) and never shows a page. */
  async begin(opts: { silent?: boolean } = {}): Promise<{ url: string; state: string; verifier: string; nonce: string }> {
    const d = await this.discovery();
    const state = randomToken(), verifier = randomToken(48), nonce = randomToken();
    const q = new URLSearchParams({
      client_id: this.clientId, response_type: 'code', scope: 'openid', redirect_uri: this.redirectUri,
      state, nonce, code_challenge: sha256url(verifier), code_challenge_method: 'S256',
    });
    if (opts.silent) q.set('prompt', 'none');
    return { url: `${d.authorization_endpoint}?${q}`, state, verifier, nonce };
  }

  private async jwks(force = false): Promise<Jwk[]> {
    if (!force && this.keys && Date.now() - this.keys.at < 600_000) return this.keys.list;
    if (force && this.keys && Date.now() - this.keys.at < 30_000) return this.keys.list; // at most one refetch per 30 s
    const d = await this.discovery();
    const j = (await this.getJson(d.jwks_uri)) as { keys?: Jwk[] };
    this.keys = { at: Date.now(), list: Array.isArray(j.keys) ? j.keys : [] };
    return this.keys.list;
  }

  /** Trades the code for tokens and returns who signed in. Throws OidcError on anything that does not check out. */
  async finish(code: string, verifier: string, nonce: string): Promise<Identity> {
    const d = await this.discovery();
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri, client_id: this.clientId, code_verifier: verifier });
    const tok = (await this.getJson(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body })) as { id_token?: string };
    if (typeof tok.id_token !== 'string') throw new OidcError('no id token came back');
    return this.verifyIdToken(tok.id_token, nonce);
  }

  async verifyIdToken(jwt: string, nonce: string, now = Date.now()): Promise<Identity> {
    const parts = jwt.split('.');
    if (parts.length !== 3 || jwt.length > 16384) throw new OidcError('id token is malformed');
    let header: { alg?: string; kid?: string }, p: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch { throw new OidcError('id token is malformed'); }
    if (header.alg !== 'RS256') throw new OidcError('id token is not signed with RS256');   // never "none", never HMAC
    let key = (await this.jwks()).find((k) => k.kid === header.kid && k.kty === 'RSA');
    if (!key) key = (await this.jwks(true)).find((k) => k.kid === header.kid && k.kty === 'RSA');
    if (!key) throw new OidcError('id token is signed with an unknown key');
    const ok = verifySig('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: key as never, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
    if (!ok) throw new OidcError('id token signature is wrong');
    const sec = Math.floor(now / 1000);
    if (p.iss !== this.issuer) throw new OidcError('id token is from another issuer');
    const aud = Array.isArray(p.aud) ? p.aud : [p.aud];
    if (!aud.includes(this.clientId)) throw new OidcError('id token is for another client');
    if (p.azp !== undefined && p.azp !== this.clientId) throw new OidcError('id token is for another client');
    if (typeof p.exp !== 'number' || p.exp + 30 < sec) throw new OidcError('id token has expired');
    if (typeof p.iat === 'number' && p.iat - 60 > sec) throw new OidcError('id token is from the future');
    if (typeof p.nonce !== 'string' || p.nonce !== nonce) throw new OidcError('id token does not belong to this sign-in');
    if (typeof p.sub !== 'string' || !p.sub) throw new OidcError('id token names nobody');
    const ra = p.realm_access as { roles?: unknown } | undefined;
    const roles = ra && Array.isArray(ra.roles) ? ra.roles.filter((r): r is string => typeof r === 'string') : [];
    return { sub: p.sub, roles };
  }

  /** Where to send the browser to end the Keycloak session too. */
  async logoutUrl(baseUrl: string): Promise<string> {
    try {
      const d = await this.discovery();
      if (!d.end_session_endpoint) return `${baseUrl}/`;
      return `${d.end_session_endpoint}?${new URLSearchParams({ client_id: this.clientId, post_logout_redirect_uri: `${baseUrl}/` })}`;
    } catch { return `${baseUrl}/`; }
  }
}
