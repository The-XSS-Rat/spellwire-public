// What a party fight pays, and the check a save must pass before the server runs a fight on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../src/core/rng.ts';
import { createFight, act, outcomeOf, seatsOf, RULES_VERSION } from '../src/core/combat/engine.ts';
import type { Fight } from '../src/core/combat/engine.ts';
import { botAction, botPlay } from '../src/core/game/bot.ts';
import { newGame, testingGame, checkSave, EXAMPLE_SPELLS } from '../src/core/game/save.ts';
import type { Save } from '../src/core/game/save.ts';
import { partySetup, fightSetup, applyFight, enchant, playerSetup, completeWrite, keepSpell, PARTY_SPOTS, maxHp } from '../src/core/game/progress.ts';
import { makeItem } from '../src/core/game/items.ts';
import { LESSONS } from '../src/core/learn/lessons.ts';

const BAT = [{ kind: 'ember_bat', level: 1 }];
const PACK = [{ kind: 'ember_bat', level: 2 }, { kind: 'frost_slug', level: 2 }];

/** A member a few lessons in: two written lessons, a stack of each spell on the belt. */
function student(seed: number): Save {
  const s = newGame(seed);
  for (const [id, src] of [['hit', 'spell chill: bolt {\n  hit(FROST, 44)\n}'], ['let', 'spell charge: bolt {\n  let p = 30\n  p = p + 20\n  hit(SHOCK, p)\n}']] as const) {
    completeWrite(s, id);
    assert.equal(enchant(s, keepSpell(s, src)).ok, true);
  }
  return s;
}
const play = (f: Fight) => { let n = 0; while (!f.over && n++ < 500) assert.equal(act(f, botAction(f)), null); return f; };

test('a party setup: one seat per save in order, the seed is the caller\'s, a party of one is a fight alone', () => {
  const a = student(1), b = student(2), c = newGame(3);
  const setup = partySetup([a, b, c], PACK, 777);
  assert.deepEqual([setup.rules, setup.seed, setup.monsters.length], [RULES_VERSION, 777, 2]);
  assert.deepEqual(seatsOf(setup).map((s) => [s.x, s.y]), PARTY_SPOTS.slice(0, 3));
  assert.deepEqual(seatsOf(setup).map((s) => s.player), [a, b, c].map(playerSetup));
  assert.deepEqual(setup.monsters, fightSetup(a, PACK).monsters);                    // the same pack a member alone would meet
  const one = partySetup([a], BAT, 5);
  assert.equal(one.allies, undefined);
  assert.deepEqual({ ...one, seed: 0 }, { ...fightSetup(a, BAT), seed: 0 });
  assert.throws(() => partySetup([], BAT, 1));
  assert.throws(() => partySetup([a, b, c, a, b], BAT, 1));
  // nothing in a member's save decides the dice
  assert.equal(partySetup([{ ...a, seed: 99 }], BAT, 5).seed, 5);
});

test('everyone is paid from their own seat: own runes, own skills, own lessons; the kills and their xp are the party\'s', () => {
  const a = student(11), b = student(12);
  b.belt = [b.belt[1]];                                                             // b only carries the second spell
  const before = [structuredClone(a), structuredClone(b)];
  const f = play(createFight(partySetup([a, b], PACK, 4242)));
  assert.equal(f.over, 'win');
  const reps = [applyFight(a, f, 0), applyFight(b, f, 1)];
  for (let i = 0; i < 2; i++) {
    const s = [a, b][i], was = before[i], st = f.seats[i].stats;
    assert.equal(reps[i].result, 'win');
    assert.deepEqual([s.fights, s.wins], [1, 1]);
    assert.equal(reps[i].runesUsed, st.used.reduce((x, y) => x + y, 0));
    assert.equal(s.stacks.reduce((x, y) => x + y.count, 0), was.stacks.reduce((x, y) => x + y.count, 0) - reps[i].runesUsed);
    assert.deepEqual(s.skillUses, Object.keys(st.uses).length ? { bolt: st.uses.bolt } : {});
    assert.deepEqual([...s.seen].sort(), ['ember_bat', 'frost_slug']);              // both beat both monsters, whoever struck the last blow
    assert.deepEqual(reps[i].firsts.slice().sort(), ['ember_bat', 'frost_slug']);
    assert.ok(reps[i].xp >= 8 * 2 + 8 * 2 + 2 * (30 + 20));
    assert.equal(s.xp, was.xp + reps[i].xp);
  }
  // lesson marks follow the runes each one cast: a used both spells' ideas if they cast both; b never carried the first spell
  const idea = (id: string) => LESSONS.find((l) => l.id === id)?.title;
  assert.ok(reps[0].mastered.includes(idea('hit') as string));
  assert.equal(f.seats[1].stats.used[0] > 0, reps[1].mastered.includes(idea('let') as string));
  assert.equal(b.lessons.let.used, f.seats[1].stats.used[0] > 0);
  // the two saves were paid independently: different drops are fine, the same fight is not booked twice into one
  assert.notEqual(a, b);
});

test('a member who left gets no reward and still pays their runes; one who went down shares the win', () => {
  const a = student(21), b = student(22), c = student(23);
  const f = createFight(partySetup([a, b, c], BAT, 9));
  assert.equal(act(f, botAction(f, 0), 0), null);                                    // a casts once…
  while (!f.over && f.turn !== 0) assert.equal(act(f, { k: 'wait' }), null);
  if (!f.over) assert.equal(act(f, { k: 'flee' }, 0), null);                         // …and leaves on their next turn
  play(f);
  assert.deepEqual([f.over, outcomeOf(f, 0), outcomeOf(f, 1)], ['win', 'flee', 'win']);
  const ra = applyFight(a, f, 0), rb = applyFight(b, f, 1);
  assert.deepEqual([ra.result, ra.xp, ra.hides, ra.empties, ra.item, ra.mastered, a.wins, a.fights, a.seen], ['flee', 0, 0, 0, null, [], 0, 1, []]);
  assert.equal(ra.runesUsed, f.seats[0].stats.used.reduce((x, y) => x + y, 0));
  assert.ok(ra.runesUsed >= 1);
  assert.deepEqual([rb.result, b.wins, b.seen], ['win', 1, ['ember_bat']]);
  // down, not gone: the win is theirs too
  const d = student(31), e = student(32);
  const weak = partySetup([d, e], [{ kind: 'frost_slug', level: 1 }], 3);
  weak.player = { ...weak.player, maxhp: 8 };
  const g = createFight(weak);
  while (!g.over && g.units[0].alive) assert.equal(act(g, g.turn === 0 ? { k: 'wait' } : { k: 'wait' }), null);
  play(g);
  assert.deepEqual([g.units[0].alive, g.over], [false, 'win']);
  const rd = applyFight(d, g, 0);
  assert.deepEqual([rd.result, d.wins, d.seen], ['win', 1, ['frost_slug']]);
  assert.ok(rd.xp > 0);
});

test('checkSave accepts every save the game itself makes', () => {
  const rng = new Rng(5);
  const saves: Save[] = [newGame(1), newGame(-2147483648), testingGame(7), student(8)];
  // a long career: lessons, fights, items worn and unworn, runes running out
  const s = student(40);
  for (const l of LESSONS) completeWrite(s, l.id);
  for (const src of EXAMPLE_SPELLS) keepSpell(s, src);
  s.empties += 6;
  for (const sp of s.spells) enchant(s, sp.id);
  for (let i = 0; i < 6; i++) { const it = makeItem(s.nextId++, 1 + rng.int(20), rng); it.worn = i % 2 === 0; s.items.push(it); }
  for (let i = 0; i < 40; i++) { const f = createFight(fightSetup(s, i % 3 ? BAT : PACK)); botPlay(f, act); applyFight(s, f); saves.push(structuredClone(s)); }
  s.chests['1'] = { solved: true, tries: 2, seconds: 61, diff: 3, fun: 4 };
  s.x = 20; s.y = 9; s.defeated = [1, 2, 3]; s.animSpeed = 2;
  saves.push(s);
  for (const sv of saves) {
    assert.equal(checkSave(sv), sv);
    const wire = JSON.parse(JSON.stringify(sv));                                     // as it arrives from a browser and comes back from disk
    assert.equal(checkSave(wire), wire);
    // and what passes can be fought with
    assert.equal(playerSetup(wire).maxhp, maxHp(wire.level));
  }
});

test('checkSave refuses anything the engine or the reward rules could trip over', () => {
  const good = () => JSON.parse(JSON.stringify(student(50))) as Record<string, any>;
  assert.notEqual(checkSave(good()), null);
  const bad: [string, (s: Record<string, any>) => void][] = [
    ['not version 1', (s) => { s.v = 2; }],
    ['level 0', (s) => { s.level = 0; }], ['level 21', (s) => { s.level = 21; }], ['level 1.5', (s) => { s.level = 1.5; }], ['level as text', (s) => { s.level = '3'; }],
    ['negative xp', (s) => { s.xp = -1; }], ['xp beyond 32 bits', (s) => { s.xp = 2 ** 40; }], ['NaN hides', (s) => { s.hides = NaN; }],
    ['belt not a list', (s) => { s.belt = 'all'; }], ['belt of seven', (s) => { s.belt = [1, 2, 3, 4, 5, 6, 7]; }], ['belt with text', (s) => { s.belt = ['x']; }],
    ['stacks not a list', (s) => { s.stacks = {}; }], ['stack without a source', (s) => { delete s.stacks[0].src; }], ['a fractional stack', (s) => { s.stacks[0].count = 0.5; }],
    ['a negative stack', (s) => { s.stacks[0].count = -3; }], ['a spell far too long', (s) => { s.stacks[0].src = 'x'.repeat(8001); }], ['an element that does not exist', (s) => { s.stacks[0].element = 6; }],
    ['staff tier 6', (s) => { s.staffTier = 6; }], ['staff source missing', (s) => { s.staffSrc = null; }],
    ['skill uses as a list', (s) => { s.skillUses = []; }], ['skill uses with text', (s) => { s.skillUses = { bolt: 'many' }; }],
    ['an item without mods', (s) => { s.items = [{ id: 1, slot: 0, name: 'x', desc: 'y', defs: [], puzzle: null, solved: true, bonus: false, worn: true }]; }],
    ['a mod of an unknown kind', (s) => { s.items = [{ id: 1, slot: 0, name: 'x', desc: 'y', mods: [{ slot: 0, item: 1, kind: 'pow', value: 9, element: -1, stype: '' }], defs: [], puzzle: null, solved: true, bonus: false, worn: true }]; }],
    ['a fractional mod', (s) => { s.items = [{ id: 1, slot: 0, name: 'x', desc: 'y', mods: [{ slot: 0, item: 1, kind: 'mult', value: 1.5, element: -1, stype: '' }], defs: [], puzzle: null, solved: true, bonus: false, worn: true }]; }],
    ['a mod beyond any item', (s) => { s.items = [{ id: 1, slot: 0, name: 'x', desc: 'y', mods: [{ slot: 0, item: 1, kind: 'flat', value: 1e9, element: -1, stype: '' }], defs: [], puzzle: null, solved: true, bonus: false, worn: true }]; }],
    ['seen with numbers', (s) => { s.seen = [1]; }], ['fights missing', (s) => { delete s.fights; }], ['sinceRune negative', (s) => { s.sinceRune = -1; }],
    ['lessons as a list', (s) => { s.lessons = []; }], ['a lesson that is not a record', (s) => { s.lessons.hit = true; }], ['a lesson with a count as text', (s) => { s.lessons.hit.tries = '0'; }],
    ['defeated with text', (s) => { s.defeated = ['all']; }], ['testing as a number', (s) => { s.testing = 1; }], ['nextId fractional', (s) => { s.nextId = 10.1; }],
  ];
  for (const [what, breakIt] of bad) { const s = good(); breakIt(s); assert.equal(checkSave(s), null, what); }
  for (const junk of [null, undefined, 7, 'save', [], [good()], () => 1]) assert.equal(checkSave(junk), null);
});
