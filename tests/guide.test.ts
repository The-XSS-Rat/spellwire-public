// The beginner's guide ticks itself off from the save alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GUIDE, guideState, FIRST_STEPS } from '../src/core/learn/guide.ts';
import { LESSONS } from '../src/core/learn/lessons.ts';
import { STARTER_STAFF } from '../src/core/game/save.ts';
import { newGame, STARTER_SPELLS } from '../src/core/game/save.ts';
import { build } from '../src/core/lang/compiler.ts';

test('a new game starts at step 1 with nothing done', () => {
  const g = guideState(newGame(1));
  assert.equal(g.next, 0);
  assert.equal(g.count, 0);
  assert.equal(g.done.length, GUIDE.length);
});

test('each step is ticked by what the player really did, in any order', () => {
  const s = newGame(1);
  const lesson = { see: true, repair: true, write: true, used: false, hard: false, tries: 1, hints: 0, fights: 0, due: [] };
  s.lessons.hit = lesson as never;
  assert.equal(guideState(s).next, 1);
  s.enchants = 1;
  s.wins = 1;
  assert.equal(guideState(s).next, 3);
  s.level = 2; // a later step done early still counts
  assert.equal(guideState(s).count, 4);
  s.chests['1'] = { solved: true, tries: 1, seconds: 30, diff: 0, fun: 0 };
  assert.equal(guideState(s).next, 4);
  // the starter spell does not count as your own; an edited one does
  assert.equal(GUIDE[4].done(s), false);
  s.spells.push({ id: 99, src: STARTER_SPELLS[0].replace('60', '55') });
  assert.equal(GUIDE[4].done(s), true);
  s.lessons.let = lesson as never;
  const g = guideState(s);
  assert.equal(FIRST_STEPS, 7);
  assert.ok(g.done.slice(0, FIRST_STEPS).every(Boolean), 'first steps all done');
  assert.ok(g.next >= FIRST_STEPS, 'the guide goes on to the next goals');
  // the next goals: level 5 already counts; a staff of your own, three chests, charms, a capture, level 10, every lesson
  s.staffSrc = STARTER_STAFF.replace('19', '18');
  s.chests['2'] = { solved: true, tries: 1, seconds: 30, diff: 0, fun: 0 };
  s.chests['3'] = { solved: true, tries: 1, seconds: 30, diff: 0, fun: 0 };
  s.level = 10;
  s.captured.push('ember_bat');
  for (const l of LESSONS) s.lessons[l.id] = lesson as never;
  const all = guideState(s);
  assert.deepEqual([all.next, all.count], [-1, GUIDE.length]);
});

test('an unsolved chest is not an opened chest', () => {
  const s = newGame(1);
  s.chests['1'] = { solved: false, tries: 3, seconds: 90, diff: 0, fun: 0 };
  assert.equal(GUIDE[3].done(s), false);
});

test('the starter spells really are spells, so "own spell" is judged against working code', () => {
  for (const src of STARTER_SPELLS) assert.equal(build(src).ok, true);
});
