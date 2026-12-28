// Generators shared by tests: random legal spells, random junk, and a fixed fight.
import { Rng } from '../../src/core/rng.ts';
import { ELEMENTS, STATUSES, COLORS } from '../../src/core/lang/words.ts';
import { createFight, act, RULES_VERSION } from '../../src/core/combat/engine.ts';
import type { Fight, FightSetup, Action } from '../../src/core/combat/engine.ts';
import { botAction } from '../../src/core/game/bot.ts';
import { MONSTER_IDS } from '../../src/core/combat/monsters.ts';

/** A random spell the checker must accept (with every word unlocked). */
export function randomSpell(rng: Rng): string {
  const multi = rng.int(3) === 0;
  const type = multi ? rng.pick(['beam', 'burst', 'field']) : rng.pick(['bolt', 'strike', 'curse', 'staff']);
  const vars: string[] = [];
  let n = 0;
  const int = (d: number): string => {
    const r = rng.int(d <= 0 ? 3 : 12);
    switch (r) {
      case 0: return String(rng.int(61));
      case 1: return vars.length ? rng.pick(vars) : '7';
      case 2: return rng.pick(['hp(target)', 'maxhp(self)', 'dist(self, target)', 'turn()', 'count()', 'mana(self)', 'speed(target)', 'resist(target, FIRE)']);
      case 3: return `(${int(d - 1)} + ${int(d - 1)})`;
      case 4: return `(${int(d - 1)} - ${int(d - 1)})`;
      case 5: return `${int(d - 1)} * ${rng.int(4)}`;
      case 6: return `${int(d - 1)} / ${1 + rng.int(5)}`;
      case 7: return `${int(d - 1)} % ${1 + rng.int(5)}`;
      case 8: return `min(${int(d - 1)}, ${int(d - 1)})`;
      case 9: return `max(${int(d - 1)}, ${int(d - 1)})`;
      case 10: return `abs(-${int(d - 1)})`;
      default: return `rand(${1 + rng.int(9)})`;
    }
  };
  const bool = (d: number): string => {
    const r = rng.int(d <= 0 ? 4 : 8);
    switch (r) {
      case 0: return rng.int(2) ? 'true' : 'false';
      case 1: return `${int(d - 1)} ${rng.pick(['<', '<=', '>', '>=', '==', '!='])} ${int(d - 1)}`;
      case 2: return `has(target, ${rng.pick(STATUSES)})`;
      case 3: return `color(target) ${rng.pick(['==', '!='])} ${rng.pick(COLORS)}`;
      case 4: return `not ${bool(d - 1)}`;
      case 5: return `(${bool(d - 1)} and ${bool(d - 1)})`;
      case 6: return `(${bool(d - 1)} or ${bool(d - 1)})`;
      default: return `self == target`;
    }
  };
  const lines: string[] = [];
  const block = (depth: number, ind: string, inEach: boolean) => {
    const count = 1 + rng.int(4);
    const mark = vars.length;
    for (let i = 0; i < count; i++) {
      const r = rng.int(depth <= 0 ? 6 : 11);
      if (r === 0) { const v = `v${n++}`; lines.push(`${ind}let ${v} = ${int(2)}`); vars.push(v); }
      else if (r === 1 && vars.length) lines.push(`${ind}${rng.pick(vars)} = ${int(2)}`);
      else if (r === 2) lines.push(`${ind}hit(${rng.pick(ELEMENTS)}, ${int(1)})`);
      else if (r === 3) lines.push(`${ind}afflict(${rng.pick(STATUSES)}, ${1 + rng.int(5)})`);
      else if (r === 4) lines.push(`${ind}shove(${1 + rng.int(3)})`);
      else if (r === 5) lines.push(`${ind}# a comment`);
      else if (r === 6) {
        lines.push(`${ind}if ${bool(2)} {`); block(depth - 1, ind + '  ', inEach);
        if (rng.int(2)) { lines.push(`${ind}}`); lines.push(`${ind}else {`); block(depth - 1, ind + '  ', inEach); }
        lines.push(`${ind}}`);
      }
      else if (r === 7) { lines.push(`${ind}while ${bool(1)} {`); block(depth - 1, ind + '  ', inEach); lines.push(`${ind}}`); }
      else if (r === 8) { lines.push(`${ind}repeat ${int(1)} {`); block(depth - 1, ind + '  ', inEach); lines.push(`${ind}}`); }
      else if (r === 9 && multi && !inEach) { lines.push(`${ind}each {`); block(depth - 1, ind + '  ', true); lines.push(`${ind}}`); }
      else if (r === 10) lines.push(`${ind}if ${bool(1)} { stop }`);
      else lines.push(`${ind}hit(FIRE, ${rng.int(30)})`);
    }
    vars.length = mark; // variables die with their block
  };
  lines.push(`spell r${rng.int(1000)}: ${type} {`);
  block(3, '  ', false);
  lines.push('  hit(FROST, 1)');
  lines.push('}');
  return lines.join('\n');
}

const PIECES = ['spell', 'let', 'if', 'else', 'while', 'repeat', 'each', 'stop', 'give', 'and', 'or', 'not', 'true', 'false',
  'bolt', 'burst', 'charm', 'hit', 'afflict', 'FIRE', 'BURNING', 'RED', 'target', 'self', 'hp', 'input', 'x', 'p', 'q9',
  '{', '}', '(', ')', ',', ':', '=', '==', '!=', '<', '<=', '+', '-', '*', '/', '%', '\n', '\n', ' ', ' ', '#', '0', '7', '42', '2147483647', '99999999999',
  '$', '"', '.', ';', '\t', '\r', 'é', '\u0000', '@', '!', '3.5'];

/** Random text made of plausible and implausible pieces. */
export function randomJunk(rng: Rng): string {
  const n = rng.int(60);
  let s = rng.int(3) === 0 ? 'spell a: bolt {\n' : '';
  for (let i = 0; i < n; i++) s += rng.pick(PIECES) + (rng.int(3) === 0 ? ' ' : '');
  return s;
}

const RUNES = [
  'spell a: bolt {\n  hit(FIRE, 60)\n}',
  'spell b: strike {\n  let p = 40\n  if color(target) == RED { p = 60 }\n  hit(FROST, p)\n}',
  'spell c: burst {\n  let p = 40\n  if count() > 1 { p = 24 }\n  if count() > 2 { p = 14 }\n  each { hit(SHOCK, p) }\n}',
  'spell d: curse {\n  afflict(POISONED, 3)\n  afflict(STUNNED, 1)\n  hit(SHADOW, 20)\n}',
  'spell e: field {\n  let p = 30\n  if count() > 1 { p = 16 }\n  each { hit(VENOM, p) }\n}',
  'spell f: beam {\n  let p = 30 + rand(10)\n  if count() > 1 { p = 20 }\n  each { hit(LIGHT, p) }\n}',
  'spell g: bind {\n  if hp(target) * 4 <= maxhp(target) { capture() }\n  else { afflict(FROZEN, 1) }\n}',
  'spell h: bolt {\n  while true { }\n  hit(FIRE, 1)\n}',
  'spell i: bolt {\n  shove(2)\n  hit(SHOCK, 30)\n}',
];
export const TEST_STAFF = 'spell s: staff {\n  hit(FIRE, 19)\n}';

export function randomSetup(rng: Rng): FightSetup {
  const level = 1 + rng.int(20);
  const count = 1 + rng.int(6);
  const spots = [[8, 3], [8, 1], [8, 5], [9, 2], [9, 4], [10, 3]];
  const runes = [];
  for (let i = 0; i < 6; i++) runes.push({ name: 'r' + i, src: rng.pick(RUNES), count: 1 + rng.int(6), skill: 1 + rng.int(3) });
  return {
    rules: RULES_VERSION, seed: rng.next() | 0,
    player: { level, maxhp: 100 + 12 * (level - 1), speed: 100, staffSrc: TEST_STAFF, staffTier: 1 + rng.int(3), runes, mods: [], defs: [] },
    px: 1, py: 3,
    monsters: Array.from({ length: count }, (_, i) => ({ kind: rng.pick(MONSTER_IDS), level: 1 + rng.int(level), x: spots[i][0], y: spots[i][1] })),
  };
}

/** A random fight for a party of `size`: every member has their own level, staff and runes. */
export function randomPartySetup(rng: Rng, size: number): FightSetup {
  const setup = randomSetup(rng);
  const spots = [[1, 1], [1, 5], [0, 3]];
  setup.allies = [];
  for (let i = 1; i < size; i++) {
    const level = 1 + rng.int(20);
    const runes = [];
    for (let k = 0; k < 6; k++) runes.push({ name: 'r' + k, src: rng.pick(RUNES), count: 1 + rng.int(6), skill: 1 + rng.int(3) });
    setup.allies.push({ player: { level, maxhp: 100 + 12 * (level - 1), speed: 90 + rng.int(30), staffSrc: TEST_STAFF, staffTier: 1 + rng.int(3), runes, mods: [], defs: [] }, x: spots[i - 1][0], y: spots[i - 1][1] });
  }
  return setup;
}

/** One fixed party fight, used to compare hashes across separate processes. */
export function fixedPartyFight(seed: number): Fight {
  const rng = new Rng(seed);
  return playOut(randomPartySetup(rng, 2 + rng.int(3)), new Rng(seed ^ 0x5bd1e995));
}

/** Plays a fight with the bot, with a little seeded noise so runs differ. */
export function playOut(setup: FightSetup, noise: Rng | null = null, maxTurns = 300): Fight {
  const f = createFight(setup);
  let turns = 0;
  while (!f.over && f.awaiting && turns++ < maxTurns) {
    let a: Action = botAction(f);
    if (noise && noise.int(6) === 0) a = { k: 'wait' };
    const err = act(f, a);
    if (err) throw new Error('illegal bot action: ' + err);
  }
  while (!f.over && f.awaiting) act(f, { k: 'flee' });   // in a party every member still standing leaves in turn
  return f;
}

/** One fixed fight, used to compare hashes across separate processes. */
export function fixedFight(seed: number): Fight {
  return playOut(randomSetup(new Rng(seed)), new Rng(seed ^ 0x5bd1e995));
}

export function digest(hashes: readonly number[]): string {
  let h = 0x811c9dc5 | 0;
  for (const x of hashes) { h = Math.imul(h ^ (x & 0xffff), 0x01000193); h = Math.imul(h ^ (x >>> 16), 0x01000193); }
  return `${hashes.length}:${(h >>> 0).toString(16)}`;
}
