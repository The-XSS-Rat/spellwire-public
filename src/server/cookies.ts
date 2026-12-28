// Signed cookies. A cookie value is base64url(JSON) + "." + HMAC-SHA256, with the purpose mixed into the MAC
// so a login cookie can never be replayed as a session cookie.
import { createHmac, timingSafeEqual, randomBytes, createHash } from 'node:crypto';

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

function mac(secret: string, purpose: string, body: string): Buffer {
  return createHmac('sha256', secret).update(purpose).update('\n').update(body).digest();
}

export function seal(secret: string, purpose: string, value: Record<string, unknown>, maxAgeSeconds: number, now = Date.now()): string {
  const body = b64(JSON.stringify({ ...value, exp: Math.floor(now / 1000) + maxAgeSeconds }));
  return `${body}.${b64(mac(secret, purpose, body))}`;
}

/** The value inside a sealed cookie, or null when it is forged, for another purpose, malformed or expired. */
export function unseal<T>(secret: string, purpose: string, sealed: string | undefined, now = Date.now()): (T & { exp: number }) | null {
  if (!sealed || sealed.length > 4096) return null;
  const dot = sealed.indexOf('.');
  if (dot < 1 || dot !== sealed.lastIndexOf('.')) return null;
  const body = sealed.slice(0, dot);
  let given: Buffer;
  try { given = Buffer.from(sealed.slice(dot + 1), 'base64url'); } catch { return null; }
  const want = mac(secret, purpose, body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const v = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { exp: number };
    if (typeof v !== 'object' || v === null || typeof v.exp !== 'number' || v.exp * 1000 <= now) return null;
    return v;
  } catch { return null; }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header || header.length > 8192) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    if (!(k in out)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

/** __Host- cookies: Secure, Path=/, no Domain — the browser then refuses any other host's attempt to set them. */
export function cookieName(secure: boolean, base: string): string { return secure ? `__Host-${base}` : base; }

export function setCookie(secure: boolean, base: string, value: string, maxAgeSeconds: number): string {
  return `${cookieName(secure, base)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}
export function clearCookie(secure: boolean, base: string): string { return setCookie(secure, base, '', 0); }

export const randomToken = (bytes = 24): string => randomBytes(bytes).toString('base64url');
export const sha256url = (s: string): string => createHash('sha256').update(s).digest('base64url');
/** A member's id inside Spellwire: a hash of the Keycloak subject. No name, no e-mail. */
export const uidOf = (sub: string): string => createHash('sha256').update('spellwire-uid\n' + sub).digest('hex').slice(0, 32);

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
