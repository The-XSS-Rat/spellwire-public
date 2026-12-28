// Everything a save file holds, and the two ways a game starts.
import type { Item } from './items.ts';
import type { Lessons } from '../learn/state.ts';

export const SAVE_VERSION = 1;
/** Personal bests kept at most: one per kind of pack (lead monster × pack size). */
export const BEST_MAX = 128;

export interface SpellEntry { id: number; src: string }
/** A stack of enchanted runes. The source is frozen at enchanting time. */
export interface Stack { id: number; name: string; type: string; element: number; src: string; count: number }
export interface ChestState { solved: boolean; tries: number; seconds: number; diff: number; fun: number }

export interface Save {
  v: number;
  seed: number;
  testing: boolean;
  level: number;
  xp: number;
  coins: number;
  hides: number;
  empties: number;
  spells: SpellEntry[];
  nextId: number;
  stacks: Stack[];
  belt: number[];          // ids of the stacks carried into fights, 6 at most
  staffSrc: string;
  staffTier: number;
  familiarSrc?: string;    // the familiar spell summoned familiars run; missing in saves from before 0.4.0
  best?: Record<string, number>; // fewest ticks a win against each monster kind took; missing before 0.4.0
  free?: boolean;          // a free account's save on the server edition (tier.ts). The server sets it; missing: no limits
  skillUses: Record<string, number>;   // rune casts per type: what the seven rune-type skills are counted from (skills.ts)
  skillXp?: Record<string, number>;    // xp fights have added to warding, summoning and spellwriting; missing before 0.7.0
  items: Item[];
  seen: string[];          // monster kinds beaten at least once
  captured: string[];      // monster kinds captured at least once
  wins: number;
  fights: number;
  enchants: number;
  sinceRune: number;       // wins since the last empty rune dropped
  sinceItem: number;       // wins since the last equipment dropped
  x: number;
  y: number;
  defeated: number[];      // world spawn ids beaten since the last visit to the village
  chests: Record<string, ChestState>;
  animSpeed: number;
  lessons: Lessons;        // what the Academy remembers about each lesson
}

export const STARTER_SPELLS = [
  `spell ember: bolt {
  # a plain fire bolt: change the element or the power and see what happens
  hit(FIRE, 60)
}`,
  `spell ice_pick: strike {
  # close range; red monsters are weak to frost, so hit them harder
  let p = 40
  if color(target) == RED { p = 60 }
  hit(FROST, p)
}`,
];

export const STARTER_STAFF = `spell first_staff: staff {
  hit(FIRE, 19)
}`;

export const EXAMPLE_SPELLS = [
  `spell two_tongues: bolt {
  # reads the monster's colour and picks the element it is weak to
  let p = 56
  if color(target) == RED { hit(FROST, p) }
  else if color(target) == BLUE { hit(SHOCK, p) }
  else if color(target) == YELLOW { hit(VENOM, p) }
  else { hit(FIRE, p) }
}`,
  `spell storm: burst {
  # count() tells how many monsters the blast reaches: spread the power
  let p = 60
  if count() == 2 { p = 42 }
  if count() > 2 { p = 26 }
  if count() > 4 { p = 14 }
  each {
    if color(target) == GREEN { hit(FIRE, p) }
    else { hit(SHOCK, p) }
  }
}`,
  `spell sunlance: beam {
  let p = 58
  if count() > 1 { p = 40 }
  if count() > 2 { p = 26 }
  if count() > 4 { p = 16 }
  each { hit(LIGHT, p) }
}`,
  `spell ash_garden: field {
  # a field burns each monster up to 3 times at half strength
  let p = 58
  if count() > 1 { p = 38 }
  if count() > 2 { p = 24 }
  if count() > 4 { p = 14 }
  each { hit(FIRE, p) }
}`,
  `spell hex: curse {
  # curses pay half for statuses
  afflict(WEAKENED, 3)
  afflict(POISONED, 4)
  hit(SHADOW, 30)
}`,
  `spell snare: bind {
  # works on a monster at a quarter of its health or less
  if hp(target) * 4 <= maxhp(target) { capture() }
  else { afflict(FROZEN, 2) }
}`,
];

export function newGame(seed: number): Save {
  return {
    v: SAVE_VERSION, seed, testing: false,
    level: 1, xp: 0, coins: 0, hides: 0, empties: 0,
    spells: [{ id: 1, src: STARTER_SPELLS[0] }], nextId: 10,
    stacks: [], belt: [],
    staffSrc: STARTER_STAFF, staffTier: 1,
    skillUses: {}, items: [], seen: [], captured: [],
    wins: 0, fights: 0, enchants: 0, sinceRune: 0, sinceItem: 0,
    x: -1, y: -1, defeated: [], chests: {}, animSpeed: 0, lessons: {},
  };
}

/** Everything unlocked, level 12, coins and runes: for trying things out. Has its own save slot. */
export function testingGame(seed: number): Save {
  const s = newGame(seed);
  s.testing = true;
  s.level = 12;
  s.xp = 20 * 11 * 12;
  s.coins = 2000;
  s.hides = 30;
  s.empties = 8;
  s.staffTier = 3;
  s.spells = [...STARTER_SPELLS, ...EXAMPLE_SPELLS].map((src, i) => ({ id: i + 1, src }));
  s.nextId = 20;
  s.skillUses = { bolt: 30, strike: 30, burst: 110 };
  return s;
}

// --- reading a save that came from outside ---------------------------------------------------------

const MAX_SRC = 8000;         // characters in one spell
const INT_MAX = 2147483647;
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isList = (v: unknown, max: number, each: (x: unknown) => boolean): boolean => Array.isArray(v) && v.length <= max && v.every(each);
const count = (v: unknown) => isInt(v, 0, INT_MAX);

/**
 * Checks every field the fight engine and the reward rules read, so the server can run them on a save a browser sent
 * without trusting its shape: right types, whole numbers, sane sizes. Returns the save, or null when it is not one.
 * It says nothing about whether the progress in it was earned.
 */
export function checkSave(raw: unknown): Save | null {
  if (!isObj(raw)) return null;
  const s = raw;
  const mod = (m: unknown) => isObj(m) && isInt(m.slot, 0, 15) && isInt(m.item, 0, INT_MAX) && (m.kind === 'flat' || m.kind === 'pct' || m.kind === 'mult')
    && isInt(m.value, -1000000, 1000000) && isInt(m.element, -1, 5) && isStr(m.stype, 16);
  const def = (m: unknown) => isObj(m) && isInt(m.slot, 0, 15) && isInt(m.item, 0, INT_MAX) && (m.kind === 'def' || m.kind === 'res')
    && isInt(m.value, -1000000, 1000000) && isInt(m.element, -1, 5);
  const item = (it: unknown) => isObj(it) && isInt(it.id, 0, INT_MAX) && isInt(it.slot, 0, 15) && isStr(it.name, 120) && isStr(it.desc, 400)
    && isList(it.mods, 16, mod) && isList(it.defs, 16, def) && (it.puzzle === null || isObj(it.puzzle))
    && typeof it.solved === 'boolean' && typeof it.bonus === 'boolean' && typeof it.worn === 'boolean';
  const stack = (st: unknown) => isObj(st) && isInt(st.id, 0, INT_MAX) && isStr(st.name, 64) && isStr(st.type, 16) && isInt(st.element, -1, 5)
    && isStr(st.src, MAX_SRC) && isInt(st.count, 0, 10000000);
  const lesson = (l: unknown) => isObj(l) && typeof l.see === 'boolean' && typeof l.repair === 'boolean' && typeof l.write === 'boolean' && typeof l.used === 'boolean'
    && typeof l.hard === 'boolean' && count(l.tries) && count(l.hints) && count(l.reviewAt) && count(l.stage);
  const record = (v: unknown, max: number, each: (x: unknown) => boolean) => isObj(v) && Object.keys(v).length <= max && Object.keys(v).every((k) => k.length <= 32 && each(v[k]));
  const ok = s.v === SAVE_VERSION && isInt(s.seed, -INT_MAX - 1, INT_MAX) && typeof s.testing === 'boolean'
    && isInt(s.level, 1, 20) && count(s.xp) && count(s.coins) && count(s.hides) && count(s.empties)
    && isList(s.spells, 500, (x) => isObj(x) && isInt(x.id, 0, INT_MAX) && isStr(x.src, MAX_SRC * 4)) && count(s.nextId)
    && isList(s.stacks, 300, stack) && isList(s.belt, 6, (x) => isInt(x, 0, INT_MAX))
    && isStr(s.staffSrc, MAX_SRC) && isInt(s.staffTier, 1, 5)
    && (s.familiarSrc === undefined || isStr(s.familiarSrc, MAX_SRC)) && (s.best === undefined || record(s.best, BEST_MAX, count))
    && (s.free === undefined || typeof s.free === 'boolean')
    && record(s.skillUses, 32, count) && (s.skillXp === undefined || record(s.skillXp, 16, count)) && isList(s.items, 500, item)
    && isList(s.seen, 64, (x) => isStr(x, 32)) && isList(s.captured, 64, (x) => isStr(x, 32))
    && count(s.wins) && count(s.fights) && count(s.enchants) && count(s.sinceRune) && count(s.sinceItem)
    && isInt(s.x, -1, 100000) && isInt(s.y, -1, 100000) && isList(s.defeated, 500, (x) => isInt(x, 0, INT_MAX))
    && isObj(s.chests) && isInt(s.animSpeed, 0, 9) && record(s.lessons, 64, lesson);
  return ok ? (raw as unknown as Save) : null;
}
