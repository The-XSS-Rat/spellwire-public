// Server settings, read from the environment. Secrets are named, never printed.
export interface Config {
  port: number;
  baseUrl: string;        // public address, no trailing slash: https://spellwire.hackxpert.com
  origin: string;         // scheme://host[:port] of baseUrl: what an Origin header must equal
  secure: boolean;        // https → cookies get the __Host- prefix and the Secure flag
  issuer: string;         // https://kc.hackxpert.com/realms/labs
  clientId: string;
  sessionSecret: string;
  dataDir: string;
  staticDir: string;
  roles: string[];        // realm roles that make an account a member: the whole game
  free: boolean;          // any other account of the realm may play the free game (tier.ts); false: members only
  joinUrl: string;        // where premium is bought (SW_JOIN_URL, https): the "Get premium" link. Empty: the game only says how membership is had
  staffRoles: string[];   // realm roles that may also use the testing game and remove library spells
  stripeWebhookSecret: string;   // Stripe's signing secret for /stripe/webhook (SW_STRIPE_WEBHOOK_SECRET). Empty: paying unlocks nothing by itself
  stripePaymentLink: string;     // the premium payment link's id (plink_…): only a payment through it unlocks. Empty: any paid checkout with a reference
  hubToken: string;       // what Rat Pack sends to read progress (SW_HUB_TOKEN, 32+ characters). Empty: that route is off
  sessionSeconds: number;
  maxPlayers: number;
}

export function configFromEnv(env: Record<string, string | undefined>): Config {
  const missing = ['SW_BASE_URL', 'SW_OIDC_ISSUER', 'SW_SESSION_SECRET'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`missing settings: ${missing.join(', ')}`);
  const baseUrl = String(env.SW_BASE_URL).replace(/\/+$/, '');
  const u = new URL(baseUrl);
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !local) throw new Error('SW_BASE_URL must be https (http is only allowed on localhost)');
  if (u.pathname !== '/' && u.pathname !== '') throw new Error('SW_BASE_URL must not have a path');
  const secret = String(env.SW_SESSION_SECRET);
  if (secret.length < 32) throw new Error('SW_SESSION_SECRET must be at least 32 characters');
  const issuer = String(env.SW_OIDC_ISSUER).replace(/\/+$/, '');
  const iu = new URL(issuer);
  if (iu.protocol !== 'https:' && !(iu.hostname === 'localhost' || iu.hostname === '127.0.0.1')) throw new Error('SW_OIDC_ISSUER must be https');
  const hubToken = String(env.SW_HUB_TOKEN ?? '').trim();
  if (hubToken && hubToken.length < 32) throw new Error('SW_HUB_TOKEN must be at least 32 characters');
  const list = (v: string | undefined, d: string) => (v ?? d).split(',').map((s) => s.trim()).filter(Boolean);
  return {
    port: Number(env.PORT ?? 8080),
    baseUrl, origin: u.origin, secure: u.protocol === 'https:',
    issuer, clientId: env.SW_OIDC_CLIENT_ID ?? 'spellwire',
    sessionSecret: secret,
    dataDir: env.SW_DATA_DIR ?? './data',
    staticDir: env.SW_STATIC_DIR ?? './dist/client',
    roles: list(env.SW_ROLES, 'member,coach,admin'),
    free: (env.SW_FREE ?? '1') !== '0',
    joinUrl: /^https:\/\/[^\s"'<>]+$/.test(env.SW_JOIN_URL ?? '') ? String(env.SW_JOIN_URL) : '',
    staffRoles: list(env.SW_STAFF_ROLES, 'coach,admin'),
    stripeWebhookSecret: /^whsec_[A-Za-z0-9]{16,}$/.test(env.SW_STRIPE_WEBHOOK_SECRET ?? '') ? String(env.SW_STRIPE_WEBHOOK_SECRET) : '',
    stripePaymentLink: /^plink_[A-Za-z0-9]{6,}$/.test(env.SW_STRIPE_PAYMENT_LINK ?? '') ? String(env.SW_STRIPE_PAYMENT_LINK) : '',
    hubToken,
    sessionSeconds: Number(env.SW_SESSION_HOURS ?? 12) * 3600,
    maxPlayers: Number(env.SW_MAX_PLAYERS ?? 200),
  };
}
