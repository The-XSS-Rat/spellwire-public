// The free game's rules in the game itself (core/game/tier.ts): where a free wizard stops, and what stays open to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FREE_LEVEL, FREE_LESSONS, freeTrouble, stampTier } from '../src/core/game/tier.ts';
import { newGame, checkSave } from '../src/core/game/save.ts';
import { gainXp, freeCapped, xpForLevel, MAX_LEVEL } from '../src/core/game/progress.ts';
import { isOpen, membersOnly, nextStep, passWrite } from '../src/core/learn/state.ts';
import { LESSONS } from '../src/core/learn/lessons.ts';

test('a free wizard keeps its xp and stops rising at the free level; membership releases the levels it earned', () => {
  const s = newGame(1);
  stampTier(s, true);
  assert.deepEqual(gainXp(s, xpForLevel(FREE_LEVEL)).levels, [2, 3, 4]);
  assert.equal(freeCapped(s), false);                        // at the limit, with nothing waiting yet
  assert.deepEqual(gainXp(s, xpForLevel(7) - s.xp).levels, []);
  assert.deepEqual([s.level, s.xp, freeCapped(s)], [FREE_LEVEL, xpForLevel(7), true]);
  stampTier(s, false);                                       // the account became a member
  assert.equal('free' in s, false);
  assert.deepEqual(gainXp(s, 1).levels, [5, 6, 7]);
  assert.equal(freeCapped(s), false);
  // a membership that ended: the level stays where it was, and rises no further
  s.level = 12; s.xp = xpForLevel(14);
  stampTier(s, true);
  assert.deepEqual([gainXp(s, 500).levels, s.level], [[], 12]);
  // without the flag nothing is capped: the offline edition and every member
  const m = newGame(2);
  assert.equal(gainXp(m, xpForLevel(MAX_LEVEL) + 5000).levels.length, MAX_LEVEL - 1);
});

test('the Academy: a free wizard has the first six lessons, and is never pointed at a seventh', () => {
  const s = newGame(3);
  stampTier(s, true);
  for (let i = 0; i < FREE_LESSONS; i++) { assert.equal(isOpen(s, i), true, `lesson ${i + 1}`); assert.equal(membersOnly(s, i), false); passWrite(s, LESSONS[i].id); }
  assert.equal(isOpen(s, FREE_LESSONS), false);              // lesson 6 is written, and lesson 7 still does not open
  assert.equal(membersOnly(s, FREE_LESSONS), true);
  assert.equal(membersOnly(s, LESSONS.length - 1), true);
  const nx = nextStep(s);
  assert.ok(nx && nx.index < FREE_LESSONS && nx.step === 'use', 'what is left is using the free lessons in fights');
  for (let i = 0; i < FREE_LESSONS; i++) s.lessons[LESSONS[i].id].used = true;
  assert.equal(nextStep(s), null);
  stampTier(s, false);
  assert.equal(isOpen(s, FREE_LESSONS), true);
  assert.equal(nextStep(s)?.index, FREE_LESSONS);
  // the testing game is never limited
  const t = newGame(4);
  t.testing = true; t.free = true;
  assert.equal(isOpen(t, 15), true);
});

test('a save may carry the flag, and only as true or false', () => {
  const s = newGame(5);
  assert.ok(checkSave(JSON.parse(JSON.stringify(s))));
  assert.ok(checkSave(JSON.parse(JSON.stringify({ ...s, free: true }))));
  assert.equal(checkSave(JSON.parse(JSON.stringify({ ...s, free: 'yes' }))), null);
});

test('what a free account may store: nothing it did not have beyond the free game', () => {
  const s = newGame(6);
  assert.equal(freeTrouble(null, s), null);
  assert.equal(freeTrouble(null, { ...s, level: FREE_LEVEL }), null);
  assert.equal(freeTrouble(null, { ...s, level: FREE_LEVEL + 1 }), 'A free account stops at level 4.');
  assert.equal(freeTrouble({ ...s, level: 9 }, { ...s, level: 9 }), null);
  assert.equal(freeTrouble({ ...s, level: 9 }, { ...s, level: 10 }), 'A free account stops at level 4.');
  assert.equal(freeTrouble(s, { ...s, level: 'four' }), 'A free account stops at level 4.');
  const seen = { see: true, repair: false, write: false };
  assert.equal(freeTrouble(s, { ...s, lessons: { [LESSONS[FREE_LESSONS - 1].id]: seen } }), null);
  assert.equal(freeTrouble(s, { ...s, lessons: { [LESSONS[FREE_LESSONS].id]: seen } }), `Lesson ${FREE_LESSONS + 1} is for members.`);
  assert.equal(freeTrouble({ ...s, lessons: { [LESSONS[FREE_LESSONS].id]: seen } }, { ...s, lessons: { [LESSONS[FREE_LESSONS].id]: seen } }), null);
  assert.equal(freeTrouble('nonsense', 'nonsense'), 'A free account stops at level 4.');
});
