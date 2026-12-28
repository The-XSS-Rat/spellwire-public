// Seeded random numbers and hashing. 32-bit integer maths only, identical in Node and every browser.

export class Rng {
  s: number;
  constructor(seed: number) { this.s = seed | 0; }
  /** Next unsigned 32-bit integer (mulberry32). */
  next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }
  /** Integer in 0 … n-1. */
  int(n: number): number { return n <= 1 ? 0 : this.next() % n; }
  /** Integer in lo … hi, both included. */
  range(lo: number, hi: number): number { return lo + this.int(hi - lo + 1); }
  pick<T>(list: readonly T[]): T { return list[this.int(list.length)]; }
}

export const HASH_SEED = 0x811c9dc5 | 0;

/** Folds one integer into an FNV-1a style 32-bit hash. */
export function hashInt(h: number, x: number): number {
  h = Math.imul(h ^ (x & 0xff), 0x01000193);
  h = Math.imul(h ^ ((x >>> 8) & 0xff), 0x01000193);
  h = Math.imul(h ^ ((x >>> 16) & 0xff), 0x01000193);
  h = Math.imul(h ^ ((x >>> 24) & 0xff), 0x01000193);
  return h | 0;
}

export function hashStr(h: number, s: string): number {
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ (s.charCodeAt(i) & 0xffff), 0x01000193);
  return h | 0;
}

export function mix(a: number, b: number): number { return hashInt(hashInt(HASH_SEED, a), b); }

/** Unsigned hex, 8 digits. */
export function hex(h: number): string { return (h >>> 0).toString(16).padStart(8, '0'); }
