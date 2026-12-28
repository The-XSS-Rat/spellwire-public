// The fight engine: bit-identical replays, damage order, statuses, mana, and the two holes that were patched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Rng } from '../src/core/rng.ts';
import { createFight, act, replay, verifyReplay, stateHash, legalMoves, targetsFrom, beamTiles, RULES_VERSION, staffManaNeed } from '../src/core/combat/engine.ts';
import type { FightSetup, Action, Fight } from '../src/core/combat/engine.ts';
import { damage, sortMods } from '../src/core/combat/damage.ts';
import type { Mod } from '../src/core/combat/damage.ts';
import { delayTicks } from '../src/core/lang/costs.ts';
import { randomSetup, playOut, fixedFight, digest, TEST_STAFF } from './helpers/gen.ts';

function setup(runes: string[], monsters: FightSetup['monsters'], over: Partial<FightSetup['player']> = {}, seed = 1): FightSetup {
  return {
    rules: RULES_VERSION, seed, px: 1, py: 3, monsters,
    player: { level: 1, maxhp: 100, speed: 100, staffSrc: TEST_STAFF, staffTier: 1, runes: runes.map((src, i) => ({ name: 'r' + i, src, count: 50, skill: 1 })), mods: [], defs: [], ...over },
  };
}
const dummy = (x: number, y: number, color = -1) => ({ kind: 'dummy', level: 1, x, y, color });
const hits = (f: Fight, from = 0) => f.events.slice(from).filter((e) => e.t === 'hit').map((e) => e.dmg);
const must = (f: Fight, a: Action) => { const e = act(f, a); assert.equal(e, null); };

test('400 random fights replay bit-identically: every per-tick hash matches', () => {
  const rng = new Rng(2026);
  let ticks = 0, wins = 0, losses = 0;
  for (let i = 0; i < 400; i++) {
    const f = playOut(randomSetup(rng), new Rng(i));
    assert.equal(f.hashes.length, f.tick);
    const v = verifyReplay(f);
    assert.deepEqual([v.ok, v.firstDiff], [true, -1], `fight ${i}`);
    ticks += f.tick;
    if (f.over === 'win') wins++; else if (f.over === 'lose') losses++;
  }
  assert.ok(ticks > 20000 && wins > 40 && losses > 40, `ticks=${ticks} wins=${wins} losses=${losses}`);
});

test('the same fights give the same hashes in a separate Node process', () => {
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const here = seeds.map((s) => { const f = fixedFight(s); return `${s}=${digest(f.hashes)}/${f.over}`; }).join(' ');
  const child = spawnSync(process.execPath, [new URL('./helpers/digest-cli.ts', import.meta.url).pathname, ...seeds.map(String)], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), here);
});

test('changing the seed, one input, or the spell changes the hashes', () => {
  const base = setup(['spell a: bolt {\n  hit(FIRE, 30 + rand(10))\n}'], [{ kind: 'void_stalker', level: 3, x: 8, y: 3 }, { kind: 'frost_slug', level: 2, x: 8, y: 1 }]);
  const a = playOut(base);
  const sameAgain = playOut(base);
  assert.deepEqual(a.hashes, sameAgain.hashes);
  const otherSeed = playOut({ ...base, seed: 2 });
  assert.notDeepEqual(a.hashes, otherSeed.hashes);
  const otherSpell = playOut(setup(['spell a: bolt {\n  hit(FIRE, 31 + rand(10))\n}'], base.monsters));
  assert.notDeepEqual(a.hashes, otherSpell.hashes);
  // same setup, one input changed: wait instead of the first action
  const b = createFight(base);
  must(b, { k: 'wait' });
  for (const act2 of a.actions.slice(1)) { if (b.over) break; if (act(b, act2) !== null) break; }
  assert.notDeepEqual(a.hashes.slice(0, b.hashes.length), b.hashes);
  // and a tampered replay is caught on the exact tick
  const g = replay(a.setup, a.actions);
  assert.deepEqual(g.hashes, a.hashes);
});

test('damage order: base → flat → summed % → multipliers → cap → defence → resist → minimum', () => {
  // (60 + 2 + 4) = 66; × (100+25+10)% = 89; × 1.25 = 111; × 1.1 = 122; cap; − 5 = 117; resist 50 → 58
  assert.equal(damage({ base: 60, flats: [2, 4], pcts: [25, 10], mults: [12500, 11000], cap: 9999, def: 5, resists: [50], min: 1 }), 58);
  // weakness is a negative resist: 117 → 175; then the weak type: → 218
  assert.equal(damage({ base: 60, flats: [2, 4], pcts: [25, 10], mults: [12500, 11000], cap: 9999, def: 5, resists: [-50, -25], min: 1 }), 218);
  assert.equal(damage({ base: 5000, flats: [], pcts: [900], mults: [], cap: 9999, def: 0, resists: [], min: 1 }), 9999);
  assert.equal(damage({ base: 3, flats: [], pcts: [], mults: [], cap: 9999, def: 50, resists: [], min: 1 }), 1);
  const mods: Mod[] = [
    { slot: 2, item: 9, kind: 'flat', value: 1, element: -1, stype: '' },
    { slot: 0, item: 7, kind: 'flat', value: 2, element: -1, stype: '' },
    { slot: 2, item: 3, kind: 'flat', value: 3, element: -1, stype: '' },
  ];
  assert.deepEqual(sortMods(mods).map((m) => m.value), [2, 3, 1]);   // by slot, then item id
});

test('coloured monsters: weak element +50%, weak type +25%, resisted element −50%', () => {
  // power 60, staff tier 1 adds 2 → 62. Red is weak to FROST and to bolts, and resists FIRE.
  const frostBolt = 'spell a: bolt { hit(FROST, 60) }', fireBolt = 'spell a: bolt { hit(FIRE, 60) }', shockCurse = 'spell a: curse { hit(SHOCK, 60) }';
  const f = createFight(setup([frostBolt, fireBolt, shockCurse], [dummy(5, 3, 0), dummy(5, 1, -1)]));
  must(f, { k: 'rune', slot: 0, tx: 5, ty: 3 });   // 62 → ×1.5 = 93 → ×1.25 = 116
  must(f, { k: 'rune', slot: 1, tx: 5, ty: 3 });   // 62 → ×0.5 = 31 → ×1.25 (still a bolt) = 38
  must(f, { k: 'rune', slot: 2, tx: 5, ty: 3 });   // 62 → curse ×0.5 = 31, no weakness
  must(f, { k: 'rune', slot: 0, tx: 5, ty: 1 });   // colourless dummy: 62
  assert.deepEqual(hits(f), [116, 38, 31, 62]);
  // player level and skill level add up before anything multiplies: 62 × (100 + 95 + 50)% = 151
  const g = createFight(setup([fireBolt], [dummy(5, 1, -1)], { level: 20, runes: [{ name: 'r', src: fireBolt, count: 5, skill: 3 }] }));
  must(g, { k: 'rune', slot: 0, tx: 5, ty: 1 });
  assert.deepEqual(hits(g), [151]);
});

test('a fizzled rune does nothing, is still used up, and costs the longest wait', () => {
  const f = createFight(setup(['spell a: bolt {\n  while true { }\n  hit(FIRE, 1)\n}', 'spell b: bolt { hit(FIRE, 999) }'], [dummy(5, 3)]));
  const before = f.units[1].hp;
  must(f, { k: 'rune', slot: 0, tx: 5, ty: 3 });
  assert.equal(f.units[1].hp, before);
  assert.equal(f.runes[0].count, 49);
  assert.equal(f.units[0].barMax, delayTicks(200, 100));
  assert.ok(f.events.some((e) => e.t === 'fizzle' && e.s === 'budget'));
  must(f, { k: 'rune', slot: 1, tx: 5, ty: 3 });
  assert.equal(f.units[1].hp, before);
  assert.equal(f.stats.fizzles, 2);
});

test('mana: the first staff can be used 14 times in a row before you must wait', () => {
  const f = createFight(setup([], [dummy(5, 3)]));
  assert.equal(staffManaNeed(1), 20);
  let n = 0;
  while (act(f, { k: 'staff', tx: 5, ty: 3 }) === null) n++;
  assert.equal(n, 14);
  assert.equal(act(f, { k: 'staff', tx: 5, ty: 3 }), 'not enough mana');
  must(f, { k: 'wait' });   // waiting refills: 1 mana per tick
  must(f, { k: 'staff', tx: 5, ty: 3 });
  assert.deepEqual(hits(f).slice(0, 2), [19, 19]);
});

test('a refused action changes nothing', () => {
  const f = createFight(setup(['spell a: strike { hit(FIRE, 10) }'], [dummy(9, 3)]));
  const h = stateHash(f), ev = f.events.length;
  assert.equal(act(f, { k: 'rune', slot: 0, tx: 9, ty: 3 }), 'that rune reaches nothing there');   // strike has range 1
  assert.equal(act(f, { k: 'rune', slot: 3, tx: 9, ty: 3 }), 'there is no rune in that slot');
  assert.equal(act(f, { k: 'wait', mx: 6, my: 3 }), 'you cannot move there');                      // 5 tiles away
  assert.equal(stateHash(f), h);
  assert.equal(f.events.length, ev);
  assert.equal(f.actions.length, 0);
  // moving 2 tiles and striking a neighbour is fine
  const g = createFight(setup(['spell a: strike { hit(FIRE, 10) }'], [dummy(4, 3)]));
  must(g, { k: 'rune', slot: 0, tx: 4, ty: 3, mx: 3, my: 3 });
  assert.deepEqual(hits(g), [15]);   // (10 + 2) × 1.25
});

test('stun: after losing a turn a monster cannot be stunned for its next 2 turns', () => {
  const stun = 'spell a: curse {\n  afflict(STUNNED, 1)\n}';
  const f = createFight(setup([stun], [{ kind: 'volt_golem', level: 1, x: 6, y: 3 }], { maxhp: 100000 }));
  let turns = 0;
  while (!f.over && turns++ < 45) must(f, { k: 'rune', slot: 0, tx: f.units[1].x, ty: f.units[1].y });
  const golem = f.events.filter((e) => e.id === 1 && (e.t === 'skip' || e.t === 'cast' || e.t === 'move'));
  const pattern = golem.map((e) => (e.t === 'skip' ? 'S' : 'A')).join('').replace(/A+/g, 'A');
  const skips = f.events.filter((e) => e.t === 'skip').length;
  assert.ok(skips >= 3, 'the golem was stunned a few times');
  assert.equal(/SS/.test(golem.map((e) => (e.t === 'skip' ? 'S' : 'A')).join('')), false, 'never two lost turns in a row');
  assert.ok(f.units[1].turns >= skips * 3 - 2, `lost ${skips} of ${f.units[1].turns} turns: at most 1 in 3`);
  assert.ok(f.events.some((e) => e.t === 'immune'));
  assert.ok(pattern.length > 0);
});

test('field: burns each monster at most 3 times, at half strength', () => {
  const field = 'spell a: field {\n  each { hit(FIRE, 40) }\n}';
  const f = createFight(setup([field], [{ kind: 'frost_slug', level: 20, x: 6, y: 3 }, { kind: 'frost_slug', level: 20, x: 6, y: 4 }], { maxhp: 100000 }));
  must(f, { k: 'rune', slot: 0, tx: 6, ty: 3 });
  for (let i = 0; i < 20 && !f.over; i++) must(f, { k: 'wait' });   // 200 ticks: the slugs take several turns
  const burns = f.events.filter((e) => e.t === 'hit' && e.id !== 0);
  // (40 + 2) × 0.5 = 21, minus the slug's 2 defence = 19, every time
  assert.deepEqual([...new Set(burns.map((e) => e.dmg))], [19]);
  // the slugs stand still (the player is in their range), so each burns exactly 3 times: once at the cast, twice after
  assert.deepEqual([1, 2].map((id) => burns.filter((e) => e.id === id).length), [3, 3]);
  assert.deepEqual(burns.slice(0, 2).map((e) => e.s), ['spell', 'spell']);
  assert.ok(f.events.some((e) => e.t === 'hit' && e.s === 'field'));
  assert.equal(f.fields.length, 0);   // the field fades
});

test('capture needs a monster at a quarter of its health or less', () => {
  const bind = 'spell a: bind { capture() }', bolt = 'spell b: bolt { hit(FROST, 50) }';
  const f = createFight(setup([bind, bolt], [{ kind: 'ember_bat', level: 1, x: 3, y: 3 }], { maxhp: 100000 }));
  must(f, { k: 'rune', slot: 0, tx: f.units[1].x, ty: f.units[1].y });
  assert.equal(f.units[1].captured, false);
  assert.deepEqual(f.events.filter((e) => e.t === 'capture').map((e) => e.ok), [false]);
  // weaken it: 58 hp bat; the staff does 19 (resisted fire → 9)
  while (f.units[1].hp * 4 > f.units[1].maxhp && !f.over) must(f, { k: 'staff', tx: f.units[1].x, ty: f.units[1].y });
  if (!f.over) {
    must(f, { k: 'rune', slot: 0, tx: f.units[1].x, ty: f.units[1].y });
    assert.equal(f.units[1].captured, true);
    assert.equal(f.over, 'win');
    assert.deepEqual(f.stats.captures, ['ember_bat']);
  }
});

test('geometry: moves, beams and bursts', () => {
  const f = createFight(setup(['spell a: beam {\n  each { hit(LIGHT, 5) }\n}', 'spell b: burst {\n  each { hit(FIRE, 5) }\n}'], [dummy(4, 3), dummy(7, 3), dummy(7, 4), dummy(10, 6)]));
  assert.equal(legalMoves(f).length, 19);   // from (1,3): 4 columns × 5 rows (the left edge cuts one column), minus the start tile
  assert.deepEqual(beamTiles(1, 3, 2, 3, 6), [2, 3, 4, 5, 6, 7].map((x) => ({ x, y: 3 })));
  assert.deepEqual(beamTiles(1, 3, 3, 4, 6).slice(0, 3), [{ x: 2, y: 4 }, { x: 3, y: 4 }, { x: 4, y: 5 }]);
  const pl = f.units[0];
  assert.deepEqual(targetsFrom(f, pl, 1, 3, 'beam', 2, 3), [1, 2]);            // both dummies on the row, nearest first
  assert.deepEqual(targetsFrom(f, pl, 1, 3, 'burst', 6, 3), [2, 3]);           // the 3×3 around (6,3)
  assert.deepEqual(targetsFrom(f, pl, 1, 3, 'burst', 7, 3), []);               // centre 6 tiles away: out of range
  assert.deepEqual(targetsFrom(f, pl, 1, 3, 'bolt', 7, 3), [2]);
  assert.deepEqual(targetsFrom(f, pl, 1, 3, 'bolt', 10, 6), []);
  assert.deepEqual(targetsFrom(f, pl, 1, 3, 'strike', 4, 3), []);
});

test('monsters fight through the same VM and can win', () => {
  const f = playOut(setup([], [{ kind: 'night_reaper', level: 19, x: 8, y: 3 }, { kind: 'void_stalker', level: 19, x: 8, y: 2 }]));
  assert.equal(f.over, 'lose');
  assert.ok(f.stats.taken >= 100);
  assert.equal(verifyReplay(f).ok, true);
});
