// 0.4.0: familiar programs, the debugger's trace, editor keys, xp by level gap, personal bests, locked new words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../src/core/lang/compiler.ts';
import { check } from '../src/core/lang/checker.ts';
import { run, NULL_HOST } from '../src/core/lang/vm.ts';
import type { TraceStep } from '../src/core/lang/vm.ts';
import { familiarBudget, powerCost, EFFECT_COST, RUNE_BUDGET } from '../src/core/lang/costs.ts';
import { editKey } from '../src/core/lang/editkeys.ts';
import { createFight, act, verifyReplay, RULES_VERSION } from '../src/core/combat/engine.ts';
import type { FightSetup, Fight } from '../src/core/combat/engine.ts';
import { applyFight, gapPct, playerSetup, setFamiliar } from '../src/core/game/progress.ts';
import { newGame, checkSave } from '../src/core/game/save.ts';
import { unlockedAt } from '../src/core/lang/words.ts';
import { TEST_STAFF } from './helpers/gen.ts';

function setup(runes: string[], monsters: FightSetup['monsters'], familiarSrc = '', seed = 1): FightSetup {
  return {
    rules: RULES_VERSION, seed, px: 1, py: 3, monsters,
    player: { level: 1, maxhp: 100, speed: 100, staffSrc: TEST_STAFF, staffTier: 1, familiarSrc, runes: runes.map((src, i) => ({ name: 'r' + i, src, count: 50, skill: 1 })), mods: [], defs: [] },
  };
}
const dummy = (x: number, y: number, color = -1) => ({ kind: 'dummy', level: 1, x, y, color });

// --- familiar programs ---------------------------------------------------------------------

test('a familiar spell is a spell type of its own, with what a familiar may do', () => {
  assert.equal(build('spell imp: familiar {\n  afflict(FROZEN, 1)\n  hit(FROST, 5)\n}').ok, true);
  for (const w of ['summon(FIRE, 1)', 'shield(1, 1)', 'capture()']) {
    assert.match(build(`spell imp: familiar { ${w} }`).errors.map((e) => e.msg).join(), /a familiar can't use/, w);
  }
});

test('a familiar runs its owner\'s familiar spell, with one bolt\'s compute, and its effects count for the owner', () => {
  const imp = 'spell imp: familiar {\n  afflict(FROZEN, 1)\n  hit(FROST, 7)\n}';
  // power 15: 49 compute a turn, enough for a status, a small hit and the instructions around them
  const f = createFight(setup(['spell s: bolt { summon(FIRE, 15) }', 'spell w: bolt { hit(FIRE, 1) }'], [dummy(5, 3)], imp));
  assert.equal(act(f, { k: 'rune', slot: 0, tx: 5, ty: 3 }), null);
  for (let i = 0; i < 3 && !f.events.some((e) => e.t === 'cast' && e.s === 'familiar'); i++) act(f, { k: 'rune', slot: 1, tx: 5, ty: 3 });
  const cast = f.events.find((e) => e.t === 'cast' && e.s === 'familiar');
  assert.ok(cast, 'the familiar cast its program');
  assert.ok((cast?.used ?? 0) <= familiarBudget(15));
  assert.ok(f.events.some((e) => e.t === 'status' && e.id === 1 && e.st === 1), 'FROZEN from the program');
  assert.ok(f.events.some((e) => e.t === 'hit' && e.id === 1 && e.el === 1 && e.dmg === 7), 'FROST 7 from the program');
  assert.ok(!f.events.some((e) => e.t === 'hit' && e.id === 1 && e.el === 0 && e.dmg === 15), 'no plain FIRE bolt');
  assert.ok(f.seats[0].stats.dealt >= 7, 'its damage counts for the owner');
  assert.equal(verifyReplay(f).ok, true);
});

test('a familiar program that asks for too much fizzles on that turn only', () => {
  assert.equal(familiarBudget(10), powerCost(10) + EFFECT_COST + 20);
  const greedy = 'spell imp: familiar { hit(FIRE, 60) }';
  const f = createFight(setup(['spell s: bolt { summon(FIRE, 10) }', 'spell w: bolt { hit(FIRE, 1) }'], [dummy(5, 3)], greedy));
  act(f, { k: 'rune', slot: 0, tx: 5, ty: 3 });
  for (let i = 0; i < 3; i++) act(f, { k: 'rune', slot: 1, tx: 5, ty: 3 });
  const famId = f.units.find((u) => u.kind === 'familiar')?.id;
  assert.ok(f.events.some((e) => e.t === 'fizzle' && e.id === famId));
  assert.equal(f.seats[0].stats.fizzles, 0, 'a familiar\'s fizzle is not the player\'s');
});

test('setFamiliar takes only familiar spells, and the setup carries it', () => {
  const s = newGame(1);
  s.testing = true;
  s.spells.push({ id: 50, src: 'spell imp: familiar { hit(FIRE, 5) }' }, { id: 51, src: 'spell b: bolt { hit(FIRE, 5) }' });
  assert.match(setFamiliar(s, 51) ?? '', /only a familiar spell/);
  assert.equal(setFamiliar(s, 50), null);
  assert.equal(playerSetup(s).familiarSrc, 'spell imp: familiar { hit(FIRE, 5) }');
  assert.ok(checkSave(JSON.parse(JSON.stringify(s))), 'a save with a familiar spell is a valid save');
  assert.ok(checkSave(JSON.parse(JSON.stringify(newGame(2)))), 'a save without one still is');
});

// --- the new words are taught before they can be used ---------------------------------------

test('shield, def, level, summon and familiar unlock with lessons 19 and 20', () => {
  const early = unlockedAt(12);
  assert.ok(!check('spell a: bolt { shield(1, 1) }', early).ok);
  assert.ok(!check('spell a: bolt { summon(FIRE, 1) }', early).ok);
  assert.ok(!check('spell a: familiar { hit(FIRE, 1) }', early).ok);
  assert.ok(check('spell a: bolt { shield(1, 1) }', unlockedAt(13)).ok);
  // runes already enchanted keep working in fights: fights build without a lock
  assert.ok(build('spell a: bolt { shield(1, 1) }').ok);
});

// --- the debugger's trace ----------------------------------------------------------------------

test('the trace has one step per instruction, the lines, the variables and the compute', () => {
  const b = build('spell s: bolt {\n  let p = 10\n  p = p + 5\n  hit(FIRE, p)\n}');
  assert.ok(b.ok && b.program);
  assert.deepEqual(b.program.names?.slice(0, 1), ['p']);
  const steps: TraceStep[] = [];
  const r = run(b.program, { budget: RUNE_BUDGET, self: 0, targets: [1], host: NULL_HOST, trace: (t) => steps.push(t) });
  assert.equal(r.ok, true);
  assert.equal(steps[steps.length - 1].used, r.used);
  assert.deepEqual([...new Set(steps.map((t) => t.line))], [2, 3, 4]);
  const after3 = steps.filter((t) => t.line === 3).pop();
  assert.equal(after3?.slots[0], 15);
  assert.equal(steps.every((t, i) => i === 0 || t.used >= steps[i - 1].used), true);
  // without a trace the result is the same
  assert.deepEqual(run(b.program, { budget: RUNE_BUDGET, self: 0, targets: [1], host: NULL_HOST }), r);
});

test('a fizzle is the last step of the trace', () => {
  const b = build('spell s: bolt { hit(FIRE, 500) }');
  const steps: TraceStep[] = [];
  run(b.program!, { budget: RUNE_BUDGET, self: 0, targets: [1], host: NULL_HOST, trace: (t) => steps.push(t) });
  assert.equal(steps[steps.length - 1].fizzle, 'budget');
});

// --- editor keys ---------------------------------------------------------------------------------

test('Enter keeps the indent, and goes one step in after a {', () => {
  const t = 'spell s: bolt {';
  assert.deepEqual(editKey(t, t.length, t.length, 'Enter'), { text: t + '\n  ', caret: t.length + 3 });
  const u = 'spell s: bolt {\n  let p = 1';
  assert.deepEqual(editKey(u, u.length, u.length, 'Enter'), { text: u + '\n  ', caret: u.length + 3 });
  const v = 'spell s: bolt {}';
  assert.deepEqual(editKey(v, v.length - 1, v.length - 1, 'Enter'), { text: 'spell s: bolt {\n  \n}', caret: 18 });
});

test('a } on an empty indented line steps out; Tab adds two spaces', () => {
  const t = 'spell s: bolt {\n  hit(FIRE, 1)\n  ';
  assert.deepEqual(editKey(t, t.length, t.length, '}'), { text: 'spell s: bolt {\n  hit(FIRE, 1)\n}', caret: t.length - 1 });
  assert.equal(editKey('  x', 3, 3, '}'), null);           // not an empty line
  assert.deepEqual(editKey('ab', 1, 1, 'Tab'), { text: 'a  b', caret: 3 });
  assert.equal(editKey('ab', 0, 2, 'Tab'), null);          // a selection: left alone
  assert.equal(editKey('ab', 1, 1, 'x'), null);
});

// --- xp by level gap, and personal bests ---------------------------------------------------------

test('kill xp follows the level gap, from a quarter to double', () => {
  assert.deepEqual([gapPct(-10), gapPct(-4), gapPct(0), gapPct(2), gapPct(9)], [25, 25, 100, 140, 200]);
});

function wonFight(level: number, monsterLevel: number, seed = 1): Fight {
  const f = createFight({ ...setup(['spell b: bolt { hit(FIRE, 74) }'], [{ kind: 'ember_bat', level: monsterLevel, x: 4, y: 3 }], '', seed), player: { ...setup([], []).player, level, runes: [{ name: 'b', src: 'spell b: bolt { hit(FROST, 74) }', count: 50, skill: 1 }] } });
  for (let i = 0; i < 20 && !f.over; i++) {
    const m = f.units.find((u) => u.side === 1 && u.alive);
    if (!m || act(f, { k: 'rune', slot: 0, tx: m.x, ty: m.y }) !== null) act(f, { k: 'wait' });
  }
  assert.equal(f.over, 'win');
  return f;
}

test('a level 5 player beating a level 1 bat gets a quarter of the kill xp, and is told why', () => {
  const s = newGame(1);
  s.level = 5;
  s.seen.push('ember_bat'); // no first-win bonus
  const f = wonFight(5, 1);
  const rep = applyFight(s, f);
  assert.equal(rep.xpPct, 25);
  assert.equal(rep.xp, 2); // 8 × 25%
});

test('the kill xp share is the rule\'s own number for a pack on one level, and a mixed pack is not called by one name', () => {
  const s = newGame(1);
  s.level = 5;
  s.seen.push('ember_bat', 'moss_spider');
  const f = createFight({ ...setup([], [{ kind: 'ember_bat', level: 2, x: 4, y: 3 }, { kind: 'moss_spider', level: 2, x: 4, y: 4 }]), player: { ...setup([], []).player, level: 5, runes: [{ name: 'b', src: 'spell b: bolt { hit(FROST, 74) }', count: 50, skill: 1 }], maxhp: 400 } });
  for (let i = 0; i < 30 && !f.over; i++) {
    const m = f.units.find((u) => u.side === 1 && u.alive);
    if (!m || act(f, { k: 'rune', slot: 0, tx: m.x, ty: m.y }) !== null) act(f, { k: 'wait' });
  }
  assert.equal(f.over, 'win');
  const rep = applyFight(s, f);
  assert.equal(rep.xpPct, 40);            // three levels below: 40%, not 38
  assert.equal(rep.xp, 12);               // (16 + 16) × 40% = 12.8, rounded down once
  assert.deepEqual([rep.best?.count, rep.best?.same], [2, false]);
});

test('a win records the time against that kind of pack, and only a faster win replaces it', () => {
  const s = newGame(1);
  const a = applyFight(s, wonFight(1, 1, 1));
  assert.equal(a.best?.prev, null);
  assert.equal(s.best?.['ember_batx1'], a.best?.ticks);
  const slow = wonFight(1, 1, 1);
  slow.tick = (a.best?.ticks ?? 0) + 50;
  const b = applyFight(s, slow);
  assert.equal(b.best?.prev, a.best?.ticks);
  assert.equal(s.best?.['ember_batx1'], a.best?.ticks, 'a slower win keeps the best');
  assert.ok(checkSave(JSON.parse(JSON.stringify(s))));
});
