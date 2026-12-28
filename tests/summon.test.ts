// summon(ELEMENT, power): what it costs, how a familiar fights, and that it never stands in for a player.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../src/core/lang/compiler.ts';
import { run, NULL_HOST } from '../src/core/lang/vm.ts';
import { powerCost, summonCost, SUMMON_COST, SUMMON_TURNS, RUNE_BUDGET, EFFECT_COST } from '../src/core/lang/costs.ts';
import { createFight, act, verifyReplay, isSeat, familiarHp, RULES_VERSION } from '../src/core/combat/engine.ts';
import type { FightSetup, Fight } from '../src/core/combat/engine.ts';
import { TEST_STAFF } from './helpers/gen.ts';

const go = (src: string, budget = RUNE_BUDGET) => {
  const b = build(src);
  assert.ok(b.ok && b.program, `${src}\n${b.errors.map((e) => `${e.line}:${e.col} ${e.msg}`).join('\n')}`);
  return run(b.program, { budget, self: 0, targets: [1], host: NULL_HOST });
};
const errs = (src: string) => build(src).errors.map((e) => e.msg);

function setup(runes: string[], monsters: FightSetup['monsters'], seed = 1, maxhp = 100): FightSetup {
  return {
    rules: RULES_VERSION, seed, px: 1, py: 3, monsters,
    player: { level: 1, maxhp, speed: 100, staffSrc: TEST_STAFF, staffTier: 1, runes: runes.map((src, i) => ({ name: 'r' + i, src, count: 50, skill: 1 })), mods: [], defs: [] },
  };
}
const familiars = (f: Fight) => f.units.filter((u) => u.kind === 'familiar');

test('summon costs 20 plus its power once for each of its 3 bolts', () => {
  assert.equal(summonCost(10), SUMMON_COST + powerCost(10) * SUMMON_TURNS);
  // PUSH FIRE, PUSH 10, SUMMON, HALT = 4 instructions
  const r = go('spell s: bolt { summon(FIRE, 10) }');
  assert.deepEqual([r.ok, r.used], [true, 4 + EFFECT_COST + 20 + 12 * 3]);
  assert.deepEqual(r.effects, [{ k: 'summon', target: 0, a: 0, b: 10 }]); // always beside the caster
  assert.equal(go('spell s: bolt { summon(FIRE, 40) }').fizzle, 'budget'); // 20 + 72 × 3 = 236
  assert.equal(go('spell s: bolt { summon(FIRE, 2147483647) }').fizzle, 'budget');
});

test('summon refuses nonsense and the staff', () => {
  assert.deepEqual(errs('spell s: bolt { summon(FIRE, 0) }'), ['power must be 1 or more']);
  assert.deepEqual(errs('spell s: staff { summon(FIRE, 5) }'), ["the staff can't summon — it never runs out; put familiars on runes"]);
  assert.equal(go('spell s: bolt {\n  let p = 0\n  summon(FIRE, p)\n}').fizzle, 'badarg');
  assert.equal(build('spell summon: bolt {\n  let summon = 3\n  hit(FIRE, summon)\n}').ok, true); // older spells keep compiling
});

test('a familiar appears beside you, bolts the nearest monster 3 times for you, then fades', () => {
  const f = createFight(setup(['spell s: bolt { summon(SHOCK, 10) }', 'spell w: bolt { hit(FIRE, 1) }'], [{ kind: 'dummy', level: 1, x: 6, y: 3 }]));
  assert.equal(act(f, { k: 'rune', slot: 0, tx: 6, ty: 3 }), null);
  const [fam] = familiars(f);
  assert.ok(fam, 'no familiar');
  assert.equal(isSeat(fam), false);
  assert.equal(fam.maxhp, familiarHp(10));
  const at = f.events.find((e) => e.t === 'summon' && e.ok);
  assert.equal(Math.max(Math.abs((at?.x ?? 0) - 1), Math.abs((at?.y ?? 0) - 3)), 1, 'appears beside the caster');
  for (let i = 0; i < 6 && fam.alive; i++) assert.equal(act(f, { k: 'rune', slot: 1, tx: 6, ty: 3 }), null);
  assert.equal(fam.alive, false);
  const bolts = f.events.filter((e) => e.t === 'hit' && e.id === 1 && e.el === 2);
  assert.equal(bolts.length, SUMMON_TURNS);
  assert.ok(bolts.every((e) => e.dmg === 10));
  assert.ok(f.events.some((e) => e.t === 'die' && e.id === fam.id && e.s === 'fade'));
  assert.equal(f.stats.dealt >= 30 || f.seats[0].stats.dealt >= 30, true, 'its damage is counted for the player');
  assert.equal(f.awaiting && f.turn === 0, true, 'the player is the only one ever asked to choose');
  assert.equal(verifyReplay(f).ok, true);
});

test('a new familiar sends the old one away: one each', () => {
  const f = createFight(setup(['spell s: bolt { summon(FIRE, 5) }'], [{ kind: 'dummy', level: 1, x: 6, y: 3 }]));
  assert.equal(act(f, { k: 'rune', slot: 0, tx: 6, ty: 3 }), null);
  assert.equal(act(f, { k: 'rune', slot: 0, tx: 6, ty: 3 }), null);
  assert.equal(familiars(f).filter((u) => u.alive).length, 1);
});

test('monsters may go for the familiar, and a familiar never keeps a lost fight going', () => {
  // a strong pack against a player with 1 health: the player goes down, the fight is lost even with a familiar up
  const f = createFight(setup(['spell s: bolt { summon(FIRE, 20) }'], [{ kind: 'ember_bat', level: 30, x: 4, y: 3 }, { kind: 'ember_bat', level: 30, x: 4, y: 4 }], 3, 1));
  act(f, { k: 'rune', slot: 0, tx: 4, ty: 3 });
  let guard = 0;
  while (!f.over && guard++ < 50) if (act(f, { k: 'wait' }) !== null) break;
  assert.equal(f.over, 'lose');
  assert.ok(familiars(f).every((u) => !u.alive));
  assert.equal(verifyReplay(f).ok, true);
});

test('the dummy-test fight and replays work with familiars in many random fights', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const f = createFight(setup(['spell s: bolt {\n  summon(VENOM, 8)\n  hit(VENOM, 20)\n}'], [{ kind: 'ember_bat', level: 3, x: 6, y: 3 }, { kind: 'ember_bat', level: 3, x: 7, y: 5 }], seed));
    let guard = 0;
    while (!f.over && guard++ < 80) {
      const m = f.units.find((u) => u.side === 1 && u.alive);
      if (!m) break;
      if (act(f, { k: 'rune', slot: 0, tx: m.x, ty: m.y }) !== null && act(f, { k: 'wait' }) !== null) break;
    }
    assert.equal(verifyReplay(f).ok, true, `seed ${seed}`);
  }
});
