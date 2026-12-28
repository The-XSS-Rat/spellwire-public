// The vocabulary of the spell language, and when each word unlocks.

export const SPELL_TYPES = ['strike', 'bolt', 'beam', 'burst', 'field', 'curse', 'bind', 'staff', 'charm', 'familiar'] as const;
export type SpellType = (typeof SPELL_TYPES)[number];
export const RUNE_TYPES = ['strike', 'bolt', 'beam', 'burst', 'field', 'curse', 'bind'] as const;
export const MULTI_TYPES: readonly string[] = ['beam', 'burst', 'field'];

export const ELEMENTS = ['FIRE', 'FROST', 'SHOCK', 'VENOM', 'LIGHT', 'SHADOW'] as const;
export const STATUSES = ['BURNING', 'FROZEN', 'STUNNED', 'POISONED', 'BLINDED', 'WEAKENED'] as const;
export const COLORS = ['RED', 'BLUE', 'YELLOW', 'GREEN', 'WHITE', 'BLACK'] as const;
export const ST_BURNING = 0, ST_FROZEN = 1, ST_STUNNED = 2, ST_POISONED = 3, ST_BLINDED = 4, ST_WEAKENED = 5;

export const KEYWORDS = ['spell', 'let', 'if', 'else', 'while', 'repeat', 'each', 'stop', 'give', 'and', 'or', 'not', 'true', 'false'] as const;
export const UNITS = ['self', 'target'] as const;

export type VType = 'int' | 'bool' | 'unit' | 'element' | 'status' | 'color';

export interface Fn {
  id: number;
  name: string;
  params: VType[];
  labels: string[];
  ret: VType | null; // null = an effect: it does something and gives no value
  extra: number;     // extra compute on top of the 1 every instruction costs
}

const fn = (id: number, name: string, params: VType[], labels: string[], ret: VType | null, extra = 0): Fn => ({ id, name, params, labels, ret, extra });

export const FN_DIST = 0, FN_HP = 1, FN_MAXHP = 2, FN_MANA = 3, FN_SPEED = 4, FN_HAS = 5, FN_RESIST = 6, FN_COLOR = 7,
  FN_MIN = 8, FN_MAX = 9, FN_ABS = 10, FN_TURN = 11, FN_RAND = 12, FN_COUNT = 13, FN_INPUT = 14, FN_LEVEL = 15, FN_DEF = 16;

export const FUNCTIONS: Record<string, Fn> = {
  dist: fn(FN_DIST, 'dist', ['unit', 'unit'], ['the first unit', 'the second unit'], 'int', 1),
  hp: fn(FN_HP, 'hp', ['unit'], ['the unit'], 'int'),
  maxhp: fn(FN_MAXHP, 'maxhp', ['unit'], ['the unit'], 'int'),
  mana: fn(FN_MANA, 'mana', ['unit'], ['the unit'], 'int'),
  speed: fn(FN_SPEED, 'speed', ['unit'], ['the unit'], 'int'),
  has: fn(FN_HAS, 'has', ['unit', 'status'], ['the unit', 'the status'], 'bool', 1),
  resist: fn(FN_RESIST, 'resist', ['unit', 'element'], ['the unit', 'the element'], 'int', 1),
  color: fn(FN_COLOR, 'color', ['unit'], ['the unit'], 'color'),
  min: fn(FN_MIN, 'min', ['int', 'int'], ['the first value', 'the second value'], 'int'),
  max: fn(FN_MAX, 'max', ['int', 'int'], ['the first value', 'the second value'], 'int'),
  abs: fn(FN_ABS, 'abs', ['int'], ['the value'], 'int'),
  turn: fn(FN_TURN, 'turn', [], [], 'int'),
  rand: fn(FN_RAND, 'rand', ['int'], ['the limit'], 'int', 1),
  count: fn(FN_COUNT, 'count', [], [], 'int'),
  input: fn(FN_INPUT, 'input', ['int'], ['the input number'], 'int'),
  level: fn(FN_LEVEL, 'level', ['unit'], ['the unit'], 'int'),
  def: fn(FN_DEF, 'def', ['unit'], ['the unit'], 'int'),
  hit: fn(100, 'hit', ['element', 'int'], ['element', 'power'], null),
  afflict: fn(101, 'afflict', ['status', 'int'], ['status', 'turns'], null),
  shove: fn(102, 'shove', ['int'], ['tiles'], null),
  capture: fn(103, 'capture', [], [], null),
  shield: fn(104, 'shield', ['int', 'int'], ['power', 'turns'], null),
  summon: fn(105, 'summon', ['element', 'int'], ['element', 'power'], null),
};

/** Level at which a word unlocks. Words that are missing here are known from day 1. */
export const UNLOCK_LEVEL: Record<string, number> = {
  maxhp: 2, abs: 2, POISONED: 2,
  curse: 3, WEAKENED: 3, resist: 3,
  repeat: 4, while: 4, turn: 4,
  burst: 5, each: 5, count: 5,
  bind: 6, capture: 6,
  beam: 7, LIGHT: 7,
  field: 8, SHADOW: 8,
  shove: 9, rand: 9,
  BLINDED: 10,
  mana: 11, speed: 11,
  STUNNED: 12,
  shield: 13, def: 13, level: 13,
  summon: 14, familiar: 14,
};
export const LOCKABLE: string[] = Object.keys(UNLOCK_LEVEL);
export const MAX_UNLOCK_LEVEL = 14;

/** The lockable words a player of this level may use. */
export function unlockedAt(level: number): Set<string> {
  const s = new Set<string>();
  for (const w of LOCKABLE) if (UNLOCK_LEVEL[w] <= level) s.add(w);
  return s;
}
export function wordsUnlockedExactlyAt(level: number): string[] {
  return LOCKABLE.filter((w) => UNLOCK_LEVEL[w] === level);
}

export const ALL_WORDS: string[] = [
  ...KEYWORDS, ...SPELL_TYPES, ...UNITS, ...ELEMENTS, ...STATUSES, ...COLORS, ...Object.keys(FUNCTIONS),
];

export const TYPE_NAMES: Record<VType, string> = {
  int: 'a number', bool: 'true/false', unit: 'a unit', element: 'an element', status: 'a status', color: 'a colour',
};

/** One-line help for every word, shown in the spellbook. */
export const WORD_HELP: Record<string, string> = {
  let: 'let p = 40 — makes a variable',
  if: 'if test { … } — runs the block only when the test is true',
  else: 'else { … } — runs when the if test was false',
  while: 'while test { … } — repeats as long as the test is true',
  repeat: 'repeat 3 { … } — repeats a fixed number of times',
  each: 'each { … } — runs once per monster in the area; target is that monster',
  stop: 'stop — ends the spell here, keeping what it already did',
  give: 'give value — a charm\'s answer',
  and: 'a and b — true when both are', or: 'a or b — true when either is', not: 'not a — flips true/false',
  self: 'you, the caster', target: 'the unit being aimed at',
  strike: 'strike — melee, range 1, hits 25% harder',
  bolt: 'bolt — one target up to 6 tiles away',
  beam: 'beam — a line of 6 tiles, hits everything on it',
  burst: 'burst — a 3×3 blast up to 5 tiles away',
  field: 'field — a 3×3 zone that burns up to 3 times at half strength',
  curse: 'curse — statuses cost half, hits land at half',
  bind: 'bind — captures a monster at 25% health or less, range 3',
  staff: 'staff — your staff\'s program, paid with mana',
  charm: 'charm — a program that unlocks magic equipment',
  familiar: 'familiar — the program your summoned familiar runs on each of its turns; load it in the spellbook',
  hit: 'hit(ELEMENT, power) — damage; power costs power + power²/50 compute',
  afflict: 'afflict(STATUS, turns) — 1 to 5 turns',
  shove: 'shove(tiles) — pushes the target 1 to 3 tiles away',
  capture: 'capture() — bind spells only',
  summon: 'summon(ELEMENT, power) — a familiar beside you bolts the nearest monster with that power, 3 times. Runes only',
  shield: 'shield(power, turns) — every hit on you is power smaller; costs what a hit of 2 × power costs, every turn. Runes only',
  dist: 'dist(a, b) — tiles between two units',
  hp: 'hp(u) — current health', maxhp: 'maxhp(u) — full health',
  mana: 'mana(u) — current mana', speed: 'speed(u) — the unit\'s speed',
  has: 'has(u, STATUS) — true when the unit has that status',
  resist: 'resist(u, ELEMENT) — 50 resists, -50 weak, 0 neither',
  color: 'color(u) — RED, BLUE, YELLOW, GREEN, WHITE or BLACK',
  min: 'min(a, b) — the smaller', max: 'max(a, b) — the larger', abs: 'abs(a) — drops the minus sign',
  turn: 'turn() — which turn of yours this is, from 1',
  rand: 'rand(n) — a number from 0 to n-1, from the fight\'s seed',
  count: 'count() — how many monsters the spell will reach',
  input: 'input(1) … input(4) — a charm\'s inputs',
  level: 'level(u) — the unit\'s level',
  def: 'def(u) — flat defence: armour plus any shield',
};
