// The curriculum teaches one idea at a time, and every task can be judged fairly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LESSONS } from '../src/core/learn/lessons.ts';
import { judge, tokens, runScenario, describe } from '../src/core/learn/judge.ts';
import { isOpen, unlockedByLessons, allowedIn, nextStep, passWrite, passReview, dueReviews, markUsed, markSpecial, lessonState, variantOf, REVIEW_GAPS } from '../src/core/learn/state.ts';
import type { Learner } from '../src/core/learn/state.ts';
import { build } from '../src/core/lang/compiler.ts';
import { ALL_WORDS, LOCKABLE, UNLOCK_LEVEL } from '../src/core/lang/words.ts';

const SIGNS = ['=', '+', '-', '*', '/', '%', '==', '!=', '<', '<=', '>', '>='];
const isWord = (t: string) => ALL_WORDS.includes(t) || SIGNS.includes(t);
const learner = (): Learner => ({ lessons: {}, fights: 0, testing: false, seed: 77 });

test('20 lessons: every word of the language is taught exactly once, and every lockable word is unlocked by one lesson', () => {
  assert.equal(LESSONS.length, 20);
  const taught = LESSONS.flatMap((l) => l.teaches);
  assert.equal(new Set(taught).size, taught.length, 'a word is taught twice');
  for (const w of [...ALL_WORDS, ...SIGNS]) assert.ok(taught.includes(w), `nobody teaches '${w}'`);
  const unlocked = LESSONS.flatMap((l) => l.unlocks);
  assert.deepEqual(unlocked.slice().sort(), LOCKABLE.slice().sort());
  for (const l of LESSONS) for (const w of l.unlocks) assert.ok(l.teaches.includes(w), `${l.id} unlocks ${w} without teaching it`);
  // the order follows the old unlock levels: no lesson unlocks a word "earlier" than one before it
  const levels = LESSONS.filter((l) => l.unlocks.length).map((l) => Math.min(...l.unlocks.map((w) => UNLOCK_LEVEL[w])));
  assert.deepEqual(levels, levels.slice().sort((a, b) => a - b));
});

test('one idea at a time: no lesson uses a word that has not been taught yet', () => {
  const known = new Set<string>();
  const allowed = new Set<string>();
  LESSONS.forEach((l, i) => {
    for (const w of l.teaches) known.add(w);
    for (const w of l.unlocks) allowed.add(w);
    const sources: [string, string][] = [['example', l.example], ['hint example', l.hint3.example]];
    for (let v = 0; v < 3; v++) {
      const r = l.repair(v), w = l.write(v);
      sources.push([`repair ${v} solution`, r.solution], [`write ${v} solution`, w.solution]);
      for (const t of tokens(r.start)) if (isWord(t)) assert.ok(known.has(t), `lesson ${i + 1} ${l.id}: repair ${v} start uses '${t}' before it is taught`);
    }
    for (const [what, src] of sources) {
      const b = build(src, allowed);
      assert.ok(b.ok, `lesson ${i + 1} ${l.id}: ${what} does not pass the checker: ${b.errors.map((e) => e.msg).join('; ')}\n${src}`);
      for (const t of tokens(src)) if (isWord(t)) assert.ok(known.has(t), `lesson ${i + 1} ${l.id}: ${what} uses '${t}' before it is taught`);
    }
    for (const line of l.text) assert.ok(line.length < 330, `lesson ${l.id}: a paragraph is too long`);
    assert.ok(l.text.length >= 3 && l.text.length <= 4);
  });
});

test('every task is fair: the reference passes, the starting text does not, and nothing fizzles by accident', () => {
  for (const l of LESSONS) {
    for (let v = 0; v < 3; v++) {
      for (const [step, task] of [['repair', l.repair(v)], ['write', l.write(v)]] as const) {
        const tag = `${l.id} ${step} ${v}`;
        const good = judge(task, task.solution, null);
        assert.deepEqual([good.ok, good.notes, good.errors], [true, [], []], `${tag}: the reference solution is refused`);
        for (const c of good.cases) assert.ok(!c.want.startsWith('FIZZLE'), `${tag}: the reference fizzles on "${c.scenario.name}"`);
        const bad = judge(task, task.start, null);
        assert.equal(bad.ok, false, `${tag}: the starting text already passes`);
        assert.ok(task.cases.length >= 1 && task.goal.length > 20);
        // the cases must be able to tell right from wrong: at least two different wanted outcomes, unless there is a single case
        if (task.cases.length > 1) assert.ok(new Set(good.cases.map((c) => c.want)).size >= 2 || step === 'repair', `${tag}: every case wants the same thing`);
      }
    }
    // the worked example runs in every demo without fizzling
    const ex = build(l.example, null);
    assert.ok(ex.ok && ex.program);
    for (const d of l.demos) assert.equal(runScenario(ex.program, d).fizzle, null, `${l.id}: the example fizzles on "${d.name}"`);
    // the hint example is a different problem, never the answer
    for (let v = 0; v < 3; v++) assert.equal(judge(l.write(v), l.hint3.example, null).ok, false, `${l.id}: hint 3 gives the answer away`);
  }
});

test('the judge compares behaviour, not text', () => {
  const task = LESSONS[2].write(0);   // zap: 35, or 55 on BLUE, SHOCK
  const other = 'spell zap: bolt {\n  if color(target) == BLUE {\n    hit(SHOCK, 55)\n  }\n  else {\n    hit(SHOCK, 30 + 5)\n  }\n}';
  assert.equal(judge(task, other, null).ok, true);                       // a different program, the same behaviour
  const hard = judge(task, 'spell zap: bolt {\n  hit(SHOCK, 35)\n}', null);
  assert.equal(hard.ok, false);
  assert.deepEqual(hard.notes, ['Use if here — it is what this step practises.']);
  assert.deepEqual([hard.firstFail?.scenario.name, hard.firstFail?.want, hard.firstFail?.got], ['a BLUE monster', 'hit SHOCK 55', 'hit SHOCK 35']);
  assert.equal(hard.passed, 2);
  const named = judge(task, other.replace('spell zap', 'spell zop'), null);
  assert.deepEqual(named.notes, ['Call it zap — yours is called zop.']);
  const typo = judge(task, 'spell zap: bolt {\n  hit(SHOK, 35)\n}', null);
  assert.equal(typo.errors[0].msg, "unknown word 'SHOK', did you mean 'SHOCK'?");
  // a locked word is refused outside its lesson, and allowed inside it
  const burst = LESSONS.find((l) => l.id === 'burst');
  assert.ok(burst);
  const w = burst.write(0);
  assert.match(judge(w, w.solution, new Set()).errors[0].msg, /not unlocked yet/);
  assert.equal(judge(w, w.solution, allowedIn(learner(), burst)).ok, true);
});

test('the lines that ran are reported, so an if can be watched', () => {
  const ex = build(LESSONS[2].example, null);   // ice_pick
  assert.ok(ex.program);
  const red = runScenario(ex.program, LESSONS[2].demos[0]), blue = runScenario(ex.program, LESSONS[2].demos[1]);
  assert.deepEqual(red.lines, [2, 3, 4, 6]);      // the block on line 4 ran
  assert.deepEqual(blue.lines, [2, 3, 6]);        // … and here it was skipped: that is what the student sees lit
  assert.deepEqual(describe(red, false, false), 'hit FROST 60');
  assert.deepEqual(describe(blue, false, false), 'hit FROST 40');
  const loop = build(LESSONS.find((l) => l.id === 'loops')?.example ?? '', null);
  assert.ok(loop.program);
  assert.deepEqual(runScenario(loop.program, { name: 'x' }).lines, [2, 3, 4, 5, 3, 4, 5, 3, 4, 5, 3, 5]);
});

test('lessons open in order, and words unlock by writing the lesson — not by level', () => {
  const s = learner();
  assert.deepEqual(LESSONS.map((_, i) => isOpen(s, i)).slice(0, 3), [true, false, false]);
  assert.equal(unlockedByLessons(s).size, 0);
  assert.deepEqual([nextStep(s)?.lesson.id, nextStep(s)?.step], ['hit', 'see']);
  lessonState(s, 'hit').see = true;
  assert.equal(nextStep(s)?.step, 'repair');
  lessonState(s, 'hit').repair = true;
  assert.equal(nextStep(s)?.step, 'write');
  assert.equal(passWrite(s, 'hit'), true);
  assert.equal(passWrite(s, 'hit'), false);          // only counts once
  assert.equal(isOpen(s, 1), true);
  assert.equal(nextStep(s)?.lesson.id, 'let');
  for (const l of LESSONS.slice(1, 9)) passWrite(s, l.id);
  assert.deepEqual([...unlockedByLessons(s)].sort(), ['POISONED', 'abs', 'maxhp']);
  assert.equal(isOpen(s, 9), true);
  assert.equal(isOpen(s, 10), false);
  for (const l of LESSONS) passWrite(s, l.id);
  assert.equal(unlockedByLessons(s).size, LOCKABLE.length);
  assert.equal(nextStep(s)?.step, 'use');
  const t = learner(); t.testing = true;
  assert.equal(isOpen(t, 17), true);
  assert.equal(allowedIn(t, LESSONS[0]), null);
});

test('struggling brings a lesson back after 1, 3, 8 and 20 fights; a clean lesson is left alone', () => {
  const s = learner();
  passWrite(s, 'hit');
  assert.deepEqual(dueReviews(s), []);
  lessonState(s, 'let').tries = 3;
  passWrite(s, 'let');
  lessonState(s, 'if').hints = 2;
  passWrite(s, 'if');
  assert.deepEqual(dueReviews(s).map((l) => l.id), []);         // not yet: after the next fight
  s.fights = 1;
  assert.deepEqual(dueReviews(s).map((l) => l.id), ['let', 'if']);
  const v0 = variantOf(s, LESSONS[1], true);
  passReview(s, 'let', true);
  assert.notEqual(variantOf(s, LESSONS[1], true), v0);          // the next review is a different version
  assert.equal(lessonState(s, 'let').reviewAt, 1 + REVIEW_GAPS[1]);
  passReview(s, 'if', false);                                     // needed help again: back after the next fight
  assert.equal(lessonState(s, 'if').reviewAt, 2);
  s.fights = 4; passReview(s, 'let', true);
  s.fights = 12; passReview(s, 'let', true);
  assert.equal(lessonState(s, 'let').reviewAt, 32);
  s.fights = 32; passReview(s, 'let', true);
  assert.deepEqual([lessonState(s, 'let').hard, lessonState(s, 'let').reviewAt], [false, 0]);
  assert.deepEqual(dueReviews(s).map((l) => l.id), ['if']);
});

test('"use it in a fight" is noticed from the spells that were cast', () => {
  const s = learner();
  for (const id of ['hit', 'let', 'if', 'else', 'sums', 'budget', 'staff', 'charm']) passWrite(s, id);
  assert.deepEqual(markUsed(s, ['spell a: bolt {\n  hit(FIRE, 60)\n}']), ['hit']);
  assert.deepEqual(markUsed(s, ['spell b: bolt {\n  let p = 40\n  if color(target) == RED { p = 60 }\n  hit(FROST, p)\n}']), ['let', 'if']);
  assert.deepEqual(markUsed(s, ['spell c: bolt {\n  hit(FIRE, min(hp(target), 60))\n}']), ['sums', 'budget']);
  assert.deepEqual(markUsed(s, ['spell d: burst {\n  each { hit(FIRE, 10) }\n}']), []);   // burst is not written yet
  assert.equal(markSpecial(s, 'staff'), 'staff');
  assert.equal(markSpecial(s, 'staff'), null);
  assert.equal(markSpecial(s, 'charm'), 'charm');
  assert.equal(lessonState(s, 'else').used, false);
});
