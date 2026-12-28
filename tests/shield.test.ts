// shield(power, turns), level(u) and def(u): what they cost, what they do in a fight, and that old spells still compile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../src/core/lang/compiler.ts';
import { run, NULL_HOST } from '../src/core/lang/vm.ts';
import { powerCost, shieldCost, maxPowerFor, RUNE_BUDGET, EFFECT_COST } from '../src/core/lang/costs.ts';
import { createFight, act, verifyReplay, RULES_VERSION } from '../src/core/combat/engine.ts';
import type { FightSetup, Fight } from '../src/core/combat/engine.ts';
import { playOut, TEST_STAFF } from './helpers/gen.ts';

const go = (src: string, budget = RUNE_BUDGET) => {
  const b = build(src);
  assert.ok(b.ok && b.program, `${src}\n${b.errors.map((e) => `${e.line}:${e.col} ${e.msg}`).join('\n')}`);
  return run(b.program, { budget, self: 0, targets: [1], host: NULL_HOST });
};
const errs = (src: string) => build(src).errors.map((e) => e.msg);

function setup(runes: string[], monsters: FightSetup['monsters'], seed = 1): FightSetup {
  return {
    rules: RULES_VERSION, seed, px: 1, py: 3, monsters,
    player: { level: 1, maxhp: 100, speed: 100, staffSrc: TEST_STAFF, staffTier: 1, runes: runes.map((src, i) => ({ name: 'r' + i, src, count: 50, skill: 1 })), mods: [], defs: [] },
  };
}

test('the most one rune can pay for is power 74, and the wiki says so from the same numbers', () => {
  assert.equal(maxPowerFor(RUNE_BUDGET, EFFECT_COST + 4), 74);
  assert.equal(go('spell s: bolt { hit(FIRE, 74) }').ok, true);
  assert.equal(go('spell s: bolt { hit(FIRE, 50000) }').fizzle, 'budget');
});

test('shield costs its power once per turn it holds, plus the effect', () => {
  assert.equal(shieldCost(10, 3), powerCost(20) * 3);
  // PUSH 10, PUSH 3, SHIELD, HALT = 4 instructions; power 20 costs 28
  const r = go('spell s: bolt { shield(10, 3) }');
  assert.deepEqual([r.ok, r.used], [true, 4 + EFFECT_COST + 28 * 3]);
  assert.deepEqual(r.effects, [{ k: 'shield', target: 0, a: 10, b: 3 }]); // always on the caster
  assert.equal(go('spell s: bolt { shield(20, 3) }').fizzle, 'budget'); // power 40 costs 72, × 3 = 216
  assert.equal(go('spell s: bolt { shield(2147483647, 1) }').fizzle, 'budget'); // never overflows
});

test('shield refuses nonsense values', () => {
  assert.deepEqual(errs('spell s: bolt { shield(0, 2) }'), ['power must be 1 or more']);
  assert.deepEqual(errs('spell s: bolt { shield(5, 6) }'), ['turns must be from 1 to 5']);
  assert.equal(go('spell s: bolt {\n  let t = 0\n  shield(5, t)\n}').fizzle, 'badarg');
  assert.deepEqual(errs('spell s: staff { shield(5, 1) }'), ["the staff can't shield — it never runs out; put shields on runes"]);
  assert.ok(errs('spell c: charm { shield(5, 1) }').includes("charms can't use 'shield' — they only 'give' a number"));
});

test('a spell with only a shield is a spell that does something', () => {
  assert.equal(build('spell guard: bolt { shield(10, 2) }').ok, true);
});

test('level and def can be read, and are only words when called', () => {
  assert.equal(build('spell s: bolt {\n  if def(target) > 5 { hit(FIRE, 10 + level(self)) } else { hit(FIRE, 10) }\n}').ok, true);
  // spells written before these words existed keep compiling
  assert.equal(build('spell shield: bolt {\n  let level = 3\n  let def = 2\n  hit(FIRE, level + def)\n}').ok, true);
  assert.equal(build('spell s: bolt {\n  let def = 2\n  hit(FIRE, def + def(target))\n}').ok, true);
});

function shieldedVsNot(shieldSrc: string): [number[], number[], Fight] {
  const monsters = [{ kind: 'ember_bat', level: 5, x: 2, y: 3 }];
  const taken = (f: Fight) => f.events.filter((e) => e.t === 'hit' && e.id === 0).map((e) => e.dmg ?? 0);
  const a = createFight(setup(['spell w: bolt { hit(FIRE, 1) }'], monsters));
  const b = createFight(setup([shieldSrc], monsters));
  for (const f of [a, b]) {
    for (let i = 0; i < 3 && !f.over; i++) assert.equal(act(f, { k: 'rune', slot: 0, tx: 2, ty: 3 }), null);
  }
  return [taken(a), taken(b), b];
}

test('a shield makes every hit on you smaller, never below 1, and the fight still replays', () => {
  const [plain, shielded, f] = shieldedVsNot('spell g: bolt {\n  shield(6, 2)\n  hit(FIRE, 1)\n}');
  assert.ok(plain.length > 0 && shielded.length > 0, 'the bat must have hit');
  // hits that landed before the first shield went up are the same; every one after it is 6 smaller
  const up = f.events.findIndex((e) => e.t === 'shield' && e.id === 0 && (e.n ?? 0) > 0);
  const before = f.events.slice(0, up).filter((e) => e.t === 'hit' && e.id === 0).length;
  const n = Math.min(plain.length, shielded.length);
  assert.ok(n > before, 'the bat must have hit after the shield went up');
  for (let i = 0; i < n; i++) assert.equal(shielded[i], i < before ? plain[i] : Math.max(1, plain[i] - 6), `hit ${i}`);
  assert.ok(f.events.some((e) => e.t === 'shield' && e.id === 0 && e.n === 6));
  assert.equal(verifyReplay(f).ok, true);
});

test('shield(p, 1) holds until the start of your next turn, then drops', () => {
  const f = createFight(setup(['spell g: bolt {\n  shield(9, 1)\n  hit(FIRE, 1)\n}', 'spell w: bolt { hit(FIRE, 1) }'], [{ kind: 'dummy', level: 1, x: 5, y: 3 }]));
  const from = f.events.length;
  assert.equal(act(f, { k: 'rune', slot: 0, tx: 5, ty: 3 }), null);
  // act() hands back at the start of your next turn: the shield went up, held while others acted, and has just dropped
  const ev = f.events.slice(from);
  const up = ev.findIndex((e) => e.t === 'shield' && e.n === 9 && e.turns === 1);
  const down = ev.findIndex((e) => e.t === 'shield' && e.n === 0);
  assert.ok(up >= 0 && down > up, JSON.stringify(ev.map((e) => e.t)));
  assert.deepEqual([f.units[0].ward, f.units[0].wardTurns], [0, 0]);
});

test('a weaker shield never replaces a stronger one, and shields do not add up', () => {
  const f = createFight(setup(['spell a: bolt {\n  shield(9, 1)\n  shield(4, 3)\n}'], [{ kind: 'dummy', level: 1, x: 5, y: 3 }]));
  assert.equal(act(f, { k: 'rune', slot: 0, tx: 5, ty: 3 }), null);
  assert.deepEqual([f.units[0].ward, f.units[0].wardTurns], [9, 2]); // 3 turns, one of them already begun
});

test('fights without a shield keep their old hashes', () => {
  // playOut uses the staff only: nobody is ever shielded, so nothing about the hash may have changed
  const f = playOut(setup([], [{ kind: 'ember_bat', level: 3, x: 6, y: 3 }]));
  assert.equal(verifyReplay(f).ok, true);
});
