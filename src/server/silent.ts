// Silent sign-in through the shared XSS Rat account (Wesley, Dec 2026: "stop asking for login if you are logged in anyway").
// Same design as the coach site: a signed-out visit to a public page goes once through Keycloak with prompt=none. Signed in
// there → signed in here and back on the same page, no click; otherwise straight back, signed out, no error.
// A marker cookie stops loops: "1" after a probe (a few minutes), "out" after signing out here (12 hours). Pressing
// "Sign in" clears it. Pure functions only.
import type { IncomingHttpHeaders } from 'node:http';
import { cookieName, parseCookies, setCookie, clearCookie } from './cookies.ts';

export const MARKER = 'sw_sso';
export const PROBE_SECONDS = 5 * 60;
export const OUT_SECONDS = 12 * 3600;

/** Keycloak's answers to prompt=none that only mean "not signed in there (or it needs a click)". */
const SILENT_ERRORS = new Set(['login_required', 'interaction_required', 'consent_required', 'account_selection_required']);
export const isSilentError = (code: string | null | undefined): boolean => SILENT_ERRORS.has(String(code ?? ''));

// Crawlers, link unfurlers and scripted clients: never bounced through Keycloak.
const BOT_UA = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|preview|whatsapp|telegram|discord|slack|curl|wget|python|httpclient|okhttp|go-http|java\/|libwww|headless|lighthouse|pingdom|uptime|monitor|node-fetch|undici/i;

export const markerSet = (secure: boolean, value: '1' | 'out'): string => setCookie(secure, MARKER, value, value === 'out' ? OUT_SECONDS : PROBE_SECONDS);
export const markerClear = (secure: boolean): string => clearCookie(secure, MARKER);
export const readMarker = (secure: boolean, cookie: string | undefined): string | null => parseCookies(cookie)[cookieName(secure, MARKER)] || null;

/** Pages a silent sign-in may come back to: the front page, the wiki and the game. Anything else → the front page. */
export function safeNext(v: string | null | undefined): string {
  const s = String(v ?? '');
  return /^\/(wiki(\/([a-z]{1,24})?)?|play)?$/.test(s) ? s : '/';
}

/**
 * Only a real top-level page load by a browser: GET, asks for HTML, a navigation to a document (when the browser says
 * so), not a prefetch, not a crawler or script. Sign-in state and the marker are the caller's checks.
 */
export function isPageNavigation(method: string | undefined, h: IncomingHttpHeaders): boolean {
  if (method !== 'GET') return false;
  const g = (k: string): string => { const v = h[k]; return Array.isArray(v) ? v.join(',') : v ?? ''; };
  const mode = g('sec-fetch-mode'), dest = g('sec-fetch-dest');
  if (mode && mode !== 'navigate') return false;
  if (dest && dest !== 'document') return false;
  if (!/text\/html/i.test(g('accept'))) return false;
  if (/prefetch|prerender/i.test(`${g('sec-purpose')} ${g('purpose')} ${g('x-purpose')} ${g('x-moz')}`)) return false;
  const ua = g('user-agent');
  return !!ua && !BOT_UA.test(ua);
}
