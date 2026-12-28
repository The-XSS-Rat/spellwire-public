// Callsigns and published names: what is allowed. Keycloak holds no names, so every member picks a callsign.
const RESERVED = ['admin', 'staff', 'coach', 'moderator', 'mod', 'system', 'spellwire', 'xssrat', 'unclerat', 'uncle_rat', 'wesley', 'support', 'official', 'server', 'null', 'undefined'];
// Deliberately short and blunt: callsigns are the only free text other members see.
const BLOCKED = ['fuck', 'shit', 'cunt', 'bitch', 'nigg', 'fag', 'rape', 'nazi', 'hitler', 'whore', 'slut', 'dick', 'cock', 'pussy', 'porn', 'sex', 'kill', 'kys', 'retard', 'asshole', 'bastard', 'wank', 'twat', 'penis', 'vagina', 'anal', 'cum'];

const squash = (s: string) => s.toLowerCase().replace(/[_\-]/g, '').replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't');

/** null when the name is fine, else what is wrong with it (said to the member). */
export function callsignProblem(name: unknown): string | null {
  if (typeof name !== 'string') return 'A callsign is text.';
  if (name.length < 3 || name.length > 16) return 'A callsign is 3 to 16 characters long.';
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) return 'A callsign starts with a letter and uses only letters, digits, _ and -.';
  const s = squash(name);
  if (RESERVED.some((r) => s === squash(r)) || s.startsWith('admin') || s.startsWith('staff') || s.includes('xssrat') || s.includes('unclerat')) return 'That callsign is reserved.';
  if (BLOCKED.some((b) => s.includes(b))) return 'Pick a callsign everyone is comfortable reading.';
  return null;
}

/** The same decency rule for spell names in the public library. */
export function nameIsDecent(name: string): boolean {
  const s = squash(name);
  return !BLOCKED.some((b) => s.includes(b));
}

/** What members can say to each other: a fixed list, so there is nothing to moderate. British spelling. */
export const PHRASES: string[] = [
  'Hello!', 'Party up?', 'Follow me', 'Need help with a chest', 'Stuck on a lesson', 'Which lesson are you on?',
  'Try my spell in the library', 'Good fight!', 'Well played', 'Thanks!', 'Got it!', 'Be right back',
];
