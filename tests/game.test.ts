// Progression: enchanting, loot, skills, coded equipment, the world map, and code purity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Rng } from '../src/core/rng.ts';
import { newGame, testingGame, STARTER_SPELLS } from '../src/core/game/save.ts';
import { passWrite, lessonState } from '../src/core/learn/state.ts';
import { completeWrite, completeRepair, keepSpell } from '../src/core/game/progress.ts';
import { LESSONS } from '../src/core/learn/lessons.ts';

/** A save as it stands after the first two lessons: two spells, two empty runes. */
function starter(seed: number) {
  const s = newGame(seed);
  s.spells.push({ id: 2, src: STARTER_SPELLS[1] });
  s.empties = 2;
  return s;
}
import { enchant, applyFight, fightSetup, skillLevel, xpForLevel, sellHides, buyRune, buyStaff, unlocked, playerSetup, toggleBelt, RUNE_PRICE, maxHp } from '../src/core/game/progress.ts';
import { makePuzzleEx, verifyCharm, makeItem, applyBonus } from '../src/core/game/items.ts';
import { makeWorld, findPath, isWalkable, T_CHEST } from '../src/core/game/world.ts';
import { ZONES, MONSTERS } from '../src/core/combat/monsters.ts';
import { createFight, act, verifyReplay } from '../src/core/combat/engine.ts';
import { botPlay } from '../src/core/game/bot.ts';
import { build } from '../src/core/lang/compiler.ts';

test('a new game starts with one spell, no runes and no advanced words: the Academy comes first', () => {
  const s = newGame(5);
  assert.deepEqual([s.level, s.empties, s.spells.length, s.stacks.length, Object.keys(s.lessons).length], [1, 0, 1, 0, 0]);
  const u = unlocked(s);
  assert.ok(u && u.size === 0);
  for (const sp of s.spells) assert.equal(build(sp.src, u).ok, true);
  assert.equal(unlocked(testingGame(5)), null);
});

test('enchanting: one empty rune makes 50, then 100–150, then 200–300 runes by skill level', () => {
  const s = starter(11);
  const r = enchant(s, 1);
  assert.ok(r.ok && r.made === 50 && r.stack.count === 50 && r.stack.type === 'bolt');
  assert.deepEqual([s.empties, s.belt.length], [1, 1]);
  assert.equal(enchant(s, 2).ok, true);
  const none = enchant(s, 1);
  assert.ok(!none.ok && /no empty rune/.test(none.why));
  for (let seed = 0; seed < 300; seed++) {
    const g = starter(seed);
    g.empties = 9;
    g.skillUses = { bolt: 25, strike: 100 };
    const b = enchant(g, 1), st = enchant(g, 2);
    assert.ok(b.ok && b.made >= 100 && b.made <= 150, `bolt ${seed}`);
    assert.ok(st.ok && st.made >= 200 && st.made <= 300, `strike ${seed}`);
    const again = starter(seed);                 // reloading cannot reroll it
    again.empties = 9; again.skillUses = { bolt: 25, strike: 100 };
    const b2 = enchant(again, 1);
    assert.ok(b2.ok && b.ok && b2.made === b.made);
  }
  assert.deepEqual([skillLevel(0), skillLevel(24), skillLevel(25), skillLevel(99), skillLevel(100)], [1, 1, 2, 2, 3]);
});

test('enchanting the same spell again tops the stack up; a broken or locked spell is refused', () => {
  const s = starter(3);
  s.empties = 5;
  enchant(s, 1); enchant(s, 1);
  assert.deepEqual(s.stacks.map((x) => x.count), [100]);
  s.spells.push({ id: 7, src: 'spell x: burst {\n  each { hit(FIRE, 5) }\n}' });
  const locked = enchant(s, 7);
  assert.ok(!locked.ok && /mistake/.test(locked.why));
  s.spells.push({ id: 8, src: 'spell st: staff { hit(FIRE, 5) }' });
  const staff = enchant(s, 8);
  assert.ok(!staff.ok && /not made into runes/.test(staff.why));
  assert.equal(s.empties, 3);
});

test('after a win: runes are used up, xp and hides arrive, a first win gives an empty rune', () => {
  const s = starter(21);
  enchant(s, 1); enchant(s, 2);
  const f = createFight(fightSetup(s, [{ kind: 'ember_bat', level: 1 }]));
  botPlay(f, act);
  assert.equal(f.over, 'win');
  assert.equal(verifyReplay(f).ok, true);
  const used = f.stats.used.reduce((a, b) => a + b, 0);
  const rep = applyFight(s, f);
  assert.equal(rep.runesUsed, used);
  assert.equal(s.stacks.reduce((a, b) => a + b.count, 0), 100 - used);
  assert.deepEqual(rep.firsts, ['ember_bat']);
  assert.equal(rep.xp, 8 + 40);
  assert.ok(rep.empties >= 1 && s.empties === rep.empties);
  assert.equal(s.hides, 1);
  assert.deepEqual(rep.levels, [2]);                 // 48 xp ≥ 40
  assert.deepEqual(rep.mastered, []);                // no lesson written yet, so nothing to master
  assert.equal(unlocked(s)?.size, 0);                // levels make you stronger; they no longer unlock words
  assert.equal(s.fights, 1);
});

test('drops: an empty rune and a piece of equipment always arrive within 15 wins', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const s = newGame(seed);
    passWrite(s, 'charm');                       // coded equipment only drops once charms have been taught
    s.seen = Object.keys(MONSTERS);
    s.empties = 50; enchant(s, 1);
    let gapRune = 0, gapItem = 0;
    for (let i = 0; i < 60; i++) {
      const f = createFight(fightSetup(s, [{ kind: 'ember_bat', level: 1 }]));
      botPlay(f, act);
      const before = s.empties, items = s.items.length;
      const rep = applyFight(s, f);
      if (rep.result !== 'win') continue;
      gapRune = s.empties > before ? 0 : gapRune + 1;
      gapItem = s.items.length > items ? 0 : gapItem + 1;
      assert.ok(gapRune < 15 && gapItem < 15, `seed ${seed}: ${gapRune} ${gapItem}`);
    }
    assert.ok(s.items.length >= 4);
  }
});

test('the shop: hides sell for coins, an empty rune costs 16 hides, staffs get dearer', () => {
  const s = newGame(2);
  s.hides = 20;
  assert.equal(sellHides(s, 99), 20);
  assert.equal(s.coins, 100);
  assert.equal(RUNE_PRICE, 80);
  assert.equal(buyRune(s), null);
  assert.deepEqual([s.coins, s.empties], [20, 1]);
  assert.match(buyRune(s) ?? '', /costs 80/);
  assert.match(buyStaff(s) ?? '', /costs 150/);
  s.coins = 150;
  assert.equal(buyStaff(s), null);
  assert.equal(playerSetup(s).staffTier, 2);
});

test('the belt holds 6 stacks', () => {
  const s = testingGame(4);
  s.empties = 20;
  for (const sp of s.spells) enchant(s, sp.id);
  assert.equal(s.stacks.length, 8);
  assert.equal(s.belt.length, 6);
  assert.match(toggleBelt(s, s.stacks[7].id) ?? '', /carry 6/);
  assert.equal(toggleBelt(s, s.belt[0]), null);
  assert.equal(toggleBelt(s, s.stacks[7].id), null);
  assert.equal(playerSetup(s).runes.length, 6);
});

test('levels: xp needed grows, and health with it', () => {
  assert.deepEqual([xpForLevel(1), xpForLevel(2), xpForLevel(3), xpForLevel(20)], [0, 40, 120, 7600]);
  assert.deepEqual([maxHp(1), maxHp(20)], [120, 462]);
});

test('coded equipment: 2,000 puzzles are all solved by their hidden program, and copying the table fails', () => {
  const rng = new Rng(31337);
  let cheats = 0, cheatFails = 0, tiers = [0, 0, 0, 0];
  for (let i = 0; i < 2000; i++) {
    const tier = 1 + (i % 3);
    const { puzzle, solution } = makePuzzleEx(rng, tier);
    tiers[puzzle.tier]++;
    assert.equal(puzzle.rows.length, 5);
    assert.ok(puzzle.hidden.length >= 3, `hidden rows ${puzzle.hidden.length}`);
    const v = verifyCharm(puzzle, solution, null);
    assert.deepEqual([v.ok, v.bonus], [true, true], solution);
    // the cheat: answer exactly the rows that are shown, and 0 otherwise
    const rows = puzzle.rows.map((r) => `  if ${r.inp.map((x, k) => `input(${k + 1}) == ${x}`).join(' and ')} { give ${r.out < 0 ? `0 - ${-r.out}` : r.out} }`);
    const cheat = `spell c: charm {\n${rows.join('\n')}\n  give 0\n}`;
    cheats++;
    if (!verifyCharm(puzzle, cheat, null).ok) cheatFails++;
  }
  assert.ok(tiers[1] > 300 && tiers[2] > 300 && tiers[3] > 300);
  assert.ok(cheatFails * 100 >= cheats * 97, `table copying passed ${cheats - cheatFails} of ${cheats}`);
});

test('coded equipment: wrong, wasteful and non-charm programs get the right verdict', () => {
  const { puzzle, solution } = makePuzzleEx(new Rng(8), 1);
  const wrong = verifyCharm(puzzle, 'spell c: charm { give 12345 }', null);
  assert.ok(!wrong.ok && wrong.fail && wrong.fail.hidden === false && wrong.fail.got === 12345);
  const bolt = verifyCharm(puzzle, 'spell c: bolt { hit(FIRE, 1) }', null);
  assert.ok(!bolt.ok && /needs a charm/.test(bolt.errors[0].msg));
  const broken = verifyCharm(puzzle, 'spell c: charm { give }', null);
  assert.ok(!broken.ok && broken.errors.length === 1);
  const slow = solution.replace('{\n', '{\n  let w = 0\n  repeat 9 { w = w + 1 }\n');
  const v = verifyCharm(puzzle, slow, null);
  assert.deepEqual([v.ok, v.bonus], [true, false]);
  const it = makeItem(77, 6, new Rng(1));
  const before = it.mods.concat(it.defs as never[]).map((m) => m.value);
  applyBonus(it);
  assert.ok(it.mods.concat(it.defs as never[]).every((m, i) => m.value > before[i]));
});

test('the world: same map every time, everything reachable, zones get harder eastwards', () => {
  const w = makeWorld(), w2 = makeWorld();
  assert.deepEqual(w.tiles, w2.tiles);
  assert.deepEqual(w.spawns, w2.spawns);
  assert.equal(w.spawns.length, 31);
  assert.deepEqual(w.chests.map((c) => c.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(isWalkable(w.tiles[w.start.y * w.w + w.start.x]));
  const none = () => false;
  for (const s of w.spawns) {
    assert.ok(findPath(w, w.start.x, w.start.y, s.x, s.y, none).length > 0, `spawn ${s.id} unreachable`);
    const Z = ZONES[s.zone];
    for (const g of s.group) {
      assert.ok(MONSTERS[g.kind], g.kind);
      if (!s.boss) assert.ok(g.level >= Z.lo && g.level <= Z.hi && Z.kinds.includes(g.kind));
    }
    if (!s.boss) assert.ok(s.group.length >= Z.groupLo && s.group.length <= Z.groupHi);
  }
  for (const c of w.chests) {
    assert.equal(w.tiles[c.y * w.w + c.x], T_CHEST);
    assert.ok(findPath(w, w.start.x, w.start.y, c.x, c.y, none).length > 0, `chest ${c.n} unreachable`);
  }
  const first = w.spawns.filter((s) => s.zone === 1).sort((a, b) => a.x - b.x)[0];
  assert.deepEqual(first.group.map((g) => g.level), [1]);
  assert.equal(w.spawns.filter((s) => s.boss).length, 1);
  // every monster kind lives somewhere
  const kinds = new Set(w.spawns.flatMap((s) => s.group.map((g) => g.kind)));
  assert.equal(kinds.size, 12);
});

test('the core is pure: no clock, no randomness, no decimals, no outside access', () => {
  const banned: [RegExp, string][] = [
    [/Math\.random/, 'Math.random'], [/\bDate\b/, 'Date'], [/performance\./, 'performance'], [/setTimeout|setInterval/, 'timers'],
    [/\brequire\(/, 'require'], [/\bfetch\(/, 'fetch'], [/\bprocess\./, 'process'], [/\bwindow\b|\bdocument\b|localStorage/, 'browser globals'],
    [/Math\.(floor|ceil|round|trunc|sqrt|pow|sin|cos|log)/, 'float maths'], [/parseFloat|toFixed/, 'float text'],
    [/(^|[^\w.])\d+\.\d+/, 'a decimal number'], [/from 'node:/, 'node modules'], [/\benum\s/, 'enum'],
  ];
  const files: string[] = [];
  const walk = (dir: string) => { for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
  walk(new URL('../src/core', import.meta.url).pathname);
  assert.ok(files.length >= 15);
  for (const file of files) {
    const code = readFileSync(file, 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
    const noStrings = code.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
    for (const [re, name] of banned) assert.equal(re.test(noStrings), false, `${file} uses ${name}`);
  }
});

test('the Academy: writing a lesson pays xp and an empty rune, unlocks its words, and keeps the spell', () => {
  const s = newGame(31);
  const r0 = completeRepair(s, 'hit');
  assert.deepEqual([r0.first, r0.xp, s.empties], [true, 10, 0]);
  assert.equal(completeRepair(s, 'hit').xp, 0);              // only the first time
  const w = completeWrite(s, 'hit');
  assert.deepEqual([w.first, w.xp, w.empties, w.words, s.empties], [true, 20, 1, [], 1]);
  assert.equal(completeWrite(s, 'hit').first, false);
  const id = keepSpell(s, LESSONS[0].write(0).solution);
  assert.equal(s.spells.length, 2);
  assert.equal(keepSpell(s, LESSONS[0].write(0).solution), id);   // the same spell is not added twice
  assert.equal(keepSpell(s, LESSONS[0].write(1).solution), id);   // a new version of "chill" replaces the old one
  assert.equal(s.spells.length, 2);
  // lesson 9 unlocks maxhp, abs and POISONED
  for (const l of LESSONS.slice(1, 8)) completeWrite(s, l.id);
  assert.equal(unlocked(s)?.size, 0);
  assert.equal(enchant(s, s.spells.push({ id: 90, src: 'spell rot: bolt {\n  afflict(POISONED, 2)\n}' }) && 90).ok, false);
  const nine = completeWrite(s, 'fractions');
  assert.deepEqual(nine.words, ['maxhp', 'abs', 'POISONED']);
  assert.equal(enchant(s, 90).ok, true);
  assert.equal(s.empties, 8);                                   // 9 lessons paid 9 runes, one was just used
});

test('"use it in a fight": winning with a rune that uses the idea masters the lesson', () => {
  const s = starter(77);
  for (const id of ['hit', 'let', 'if']) completeWrite(s, id);
  enchant(s, 1);                                                // ember: uses hit only
  const f = createFight(fightSetup(s, [{ kind: 'frost_slug', level: 1 }]));
  botPlay(f, act);
  assert.equal(f.over, 'win');
  const before = s.xp;
  const rep = applyFight(s, f);
  assert.deepEqual(rep.mastered, ['Your first spell']);
  assert.equal(lessonState(s, 'hit').used, true);
  assert.equal(lessonState(s, 'if').used, false);
  assert.equal(s.xp - before, rep.xp);
  assert.ok(rep.xp >= 30 + 8);
  // ice_pick uses let and if
  enchant(s, 2);
  s.belt = [s.stacks[1].id];
  const g = createFight(fightSetup(s, [{ kind: 'ember_bat', level: 1 }]));
  botPlay(g, act);
  assert.deepEqual(applyFight(s, g).mastered, ['Names for numbers', 'Decisions']);
});

test('equipment waits for the charm lesson, and never asks for more than was taught', () => {
  const s = starter(5);
  s.seen = Object.keys(MONSTERS);
  s.empties = 50; enchant(s, 1);
  for (let i = 0; i < 20; i++) { const f = createFight(fightSetup(s, [{ kind: 'ember_bat', level: 1 }])); botPlay(f, act); applyFight(s, f); }
  assert.equal(s.items.length, 0);
  passWrite(s, 'charm');
  s.level = 12;
  for (let i = 0; i < 40; i++) { const f = createFight(fightSetup(s, [{ kind: 'ember_bat', level: 1 }])); botPlay(f, act); applyFight(s, f); }
  assert.ok(s.items.length >= 2);
  for (const it of s.items) assert.ok(it.puzzle && it.puzzle.tier <= 2, 'loops are not taught yet, so no tier-3 charm');
});
