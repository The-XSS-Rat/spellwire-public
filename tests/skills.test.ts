// Skills (core/game/skills.ts): twelve of them, level 1 to 99, trained by doing. What a fight reads did not change:
// a rune type's tier is still 25 and 100 casts, and those are now its levels 10 and 20.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SKILLS, CRAFTS, SKILL_NAMES, SKILL_HOW, SKILL_MAX, TIER2_LEVEL, TIER3_LEVEL, XP_CAST, XP_ENCHANT, XP_CHEST, XP_CHARM, XP_LESSON_WRITTEN, XP_LESSON_USED, XP_SHIELD, XP_SUMMON, XP_IDEA,
  skillXpFor, skillLevelOf, skillXp, skillLevels, skillProgress, skillUpsSince, totalLevel, ideasIn } from '../src/core/game/skills.ts';
import { newGame, testingGame, checkSave } from '../src/core/game/save.ts';
import { skillLevel, skillOf, fightSetup, applyFight, enchant, SKILL_L2, SKILL_L3 } from '../src/core/game/progress.ts';
import { createFight, act } from '../src/core/combat/engine.ts';
import { botPlay } from '../src/core/game/bot.ts';
import { RUNE_TYPES } from '../src/core/lang/words.ts';
import { LESSONS } from '../src/core/learn/lessons.ts';

test('twelve skills: the seven rune types and five crafts, each with a name', () => {
  assert.equal(SKILLS.length, 12);
  assert.deepEqual(SKILLS.slice(0, 7), [...RUNE_TYPES]);
  assert.deepEqual([...CRAFTS], ['runecrafting', 'spellwriting', 'warding', 'summoning', 'tinkering']);
  for (const s of SKILLS) assert.ok(SKILL_NAMES[s], s);
  for (const c of CRAFTS) assert.ok(SKILL_HOW[c].length <= 40, c);
});

test('the curve: whole numbers, always rising, level 99 at the top; and a rune type\'s tiers are its levels 10 and 20', () => {
  assert.deepEqual([skillXpFor(1), skillXpFor(2), skillXpFor(TIER2_LEVEL), skillXpFor(TIER3_LEVEL), skillXpFor(SKILL_MAX)], [0, 7, 247, 997, 24500]);
  for (let l = 1; l < SKILL_MAX; l++) assert.ok(skillXpFor(l + 1) > skillXpFor(l) && Number.isInteger(skillXpFor(l)), `level ${l}`);
  assert.deepEqual([skillLevelOf(0), skillLevelOf(6), skillLevelOf(7), skillLevelOf(24499), skillLevelOf(24500), skillLevelOf(9e9)], [1, 1, 2, 98, 99, 99]);
  // what a fight reads (the tier, from casts) and what the player sees (the level) never disagree
  for (let casts = 0; casts <= 3000; casts++) {
    const level = skillLevelOf(casts * XP_CAST), tier = level >= TIER3_LEVEL ? 3 : level >= TIER2_LEVEL ? 2 : 1;
    assert.equal(tier, skillLevel(casts), `${casts} casts: level ${level}`);
  }
  assert.deepEqual([skillLevelOf(SKILL_L2 * XP_CAST), skillLevelOf((SKILL_L2 - 1) * XP_CAST), skillLevelOf(SKILL_L3 * XP_CAST), skillLevelOf((SKILL_L3 - 1) * XP_CAST)], [10, 9, 20, 19]);
});

test('a save from before skills existed has them at once, counted from what it holds', () => {
  const s = testingGame(5);                     // bolt 30 casts, strike 30, burst 110: as the testing game always started
  assert.equal(s.skillXp, undefined);
  assert.deepEqual([skillLevels(s).bolt, skillLevels(s).strike, skillLevels(s).burst, skillLevels(s).beam], [11, 11, 21, 1]);   // 30 casts are level 11, 110 casts level 21
  assert.deepEqual([skillOf(s, 'bolt'), skillOf(s, 'burst'), skillOf(s, 'beam')], [2, 3, 1]);
  assert.equal(totalLevel(newGame(1)), 12);
  // runecrafting from enchants, tinkering from chests and charms, spellwriting from lessons
  const before = skillLevels(s);
  assert.equal(enchant(s, s.spells[0].id).ok, true);
  assert.equal(skillXp(s, 'runecrafting'), XP_ENCHANT);
  s.enchants = 10;
  assert.deepEqual(skillUpsSince(before, s), [{ skill: 'runecrafting', level: skillLevelOf(10 * XP_ENCHANT) }]);
  s.chests = { 1: { solved: true, tries: 1, seconds: 9, diff: 0, fun: 0 }, 2: { solved: false, tries: 3, seconds: 9, diff: 0, fun: 0 } };
  s.items = [{ id: 1, slot: 0, name: 'x', desc: '', mods: [], defs: [], puzzle: { tier: 1 } as never, solved: true, bonus: false, worn: false },
    { id: 2, slot: 1, name: 'y', desc: '', mods: [], defs: [], puzzle: null, solved: true, bonus: false, worn: false }];
  assert.equal(skillXp(s, 'tinkering'), XP_CHEST + XP_CHARM);                 // an unsolved chest and plain gear count for nothing
  const done = { see: true, repair: true, write: true, used: true, tries: 0, hints: 0, hard: false, reviewAt: 0, stage: 0 };
  s.lessons = { [LESSONS[0].id]: done, [LESSONS[1].id]: { ...done, used: false } };
  assert.equal(skillXp(s, 'spellwriting'), 2 * XP_LESSON_WRITTEN + XP_LESSON_USED);
  const p = skillProgress(s, 'bolt');
  assert.deepEqual([p.level, p.xp, p.into, p.span], [11, 300, 0, skillXpFor(12) - 300]);
  assert.ok(checkSave(JSON.parse(JSON.stringify({ ...s, skillXp: { warding: 30 } }))));
  assert.equal(checkSave(JSON.parse(JSON.stringify({ ...s, skillXp: { warding: -1 } }))), null);
});

test('a fight trains what was done in it: the rune types cast, shields, familiars, and the ideas in the spells of a win', () => {
  const s = testingGame(77);
  s.spells = [{ id: 1, src: 'spell guard: bolt {\n  if hp(self) * 2 < maxhp(self) { shield(10, 2) }\n  shield(4, 1)\n  hit(FROST, 40)\n}' }, { id: 2, src: 'spell pal: bolt {\n  summon(SHOCK, 12)\n  hit(SHOCK, 20)\n}' }];
  assert.equal(enchant(s, 1).ok && enchant(s, 2).ok, true);
  const before = skillLevels(s), casts = { ...s.skillUses };
  const f = createFight(fightSetup(s, [{ kind: 'ember_bat', level: 3 }]));
  botPlay(f, act);
  assert.equal(f.over, 'win');
  const rep = applyFight(s, f);
  const bolts = (s.skillUses.bolt ?? 0) - (casts.bolt ?? 0);
  assert.ok(bolts > 0);
  assert.equal(skillXp(s, 'bolt'), (s.skillUses.bolt ?? 0) * XP_CAST);
  assert.ok((s.skillXp?.warding ?? 0) >= XP_SHIELD && (s.skillXp?.warding ?? 0) % XP_SHIELD === 0, `warding ${s.skillXp?.warding}`);
  // the spells cast used hit, if/else-free tests, sums… : count what the Academy would count, four xp an idea
  assert.equal(s.skillXp?.spellwriting, ideasIn(s.spells.filter((sp) => f.seats[0].stats.used[sp.id - 1] > 0).map((sp) => sp.src)) * XP_IDEA);
  assert.deepEqual(rep.skillUps, skillUpsSince(before, s));
  assert.ok(rep.skillUps.some((u) => u.skill === 'warding'));
  assert.ok(rep.skillUps.every((u) => u.level > before[u.skill]));
  // a familiar called in a fight trains summoning
  const g = createFight(fightSetup(s, [{ kind: 'volt_golem', level: 6 }, { kind: 'ember_bat', level: 3 }]));
  s.belt = [s.stacks.find((x) => x.name === 'pal')?.id ?? -1];
  const h = createFight(fightSetup(s, [{ kind: 'ember_bat', level: 3 }]));
  botPlay(h, act);
  applyFight(s, h);
  assert.ok((s.skillXp?.summoning ?? 0) >= XP_SUMMON, `summoning ${s.skillXp?.summoning}`);
  void g;
  // a lost or fled fight trains the casting, not the spellwriting
  const lost = testingGame(78);
  const l = createFight(fightSetup(lost, [{ kind: 'night_reaper', level: 19 }, { kind: 'night_reaper', level: 19 }, { kind: 'night_reaper', level: 19 }]));
  botPlay(l, act);
  assert.notEqual(l.over, 'win');
  applyFight(lost, l);
  assert.equal(lost.skillXp?.spellwriting ?? 0, 0);
});

test('ideas in a spell: what the Academy teaches, counted once each', () => {
  assert.equal(ideasIn([]), 0);
  assert.equal(ideasIn(['spell a: bolt {\n  hit(FIRE, 10)\n}']), 1);
  const rich = 'spell b: burst {\n  let p = 30\n  # if this were code it would count: while repeat\n  each { if hp(target) > 10 { hit(FIRE, p) } else { hit(FROST, p - 5) } }\n}';
  assert.ok(ideasIn([rich]) >= 5, String(ideasIn([rich])));
  assert.equal(ideasIn([rich, rich]), ideasIn([rich]));
  assert.equal(ideasIn(['spell c: bolt {\n  # while repeat shield summon\n  hit(FIRE, 1)\n}']), 1);   // a note is not code
});
