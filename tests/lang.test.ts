// Spell language: lexer, parser, checker. Expected messages were written by hand before running the code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../src/core/lang/checker.ts';
import { build } from '../src/core/lang/compiler.ts';
import { unlockedAt, LOCKABLE, UNLOCK_LEVEL, MAX_UNLOCK_LEVEL } from '../src/core/lang/words.ts';
import { STARTER_SPELLS, STARTER_STAFF, EXAMPLE_SPELLS } from '../src/core/game/save.ts';
import { MONSTERS } from '../src/core/combat/monsters.ts';
import { Rng } from '../src/core/rng.ts';
import { randomSpell, randomJunk } from './helpers/gen.ts';

const errs = (src: string, level: number | null = null) => check(src, level === null ? null : unlockedAt(level)).errors.map((e) => `${e.line}:${e.col} ${e.msg}`);
const S = (...lines: string[]) => lines.join('\n');

test('good spells are accepted', () => {
  for (const src of [...STARTER_SPELLS, STARTER_STAFF]) assert.deepEqual(errs(src, 1), [], src);
  for (const src of EXAMPLE_SPELLS) assert.deepEqual(errs(src, null), [], src);
  for (const m of Object.values(MONSTERS)) if (m.spell) assert.deepEqual(errs(m.spell, null), [], m.id);
  assert.deepEqual(errs(S('spell x: bolt {', '  let e = FIRE', '  hit(e, 60)', '}'), 1), []);       // elements fit in variables
  assert.deepEqual(errs(S('', '# comment first', 'spell x: bolt { hit(FIRE, 1) }', '', '')), []);   // one-line spell, blank lines
  assert.deepEqual(errs(S('spell x: bolt {', '  if hp(target) < 30 { hit(FIRE, 1) }', '  else if hp(target) < 60 { hit(FROST, 2) }', '  else { hit(SHOCK, 3) }', '}')), []);
});

// [source, the exact message expected among the errors]
const BAD: [string, string][] = [
  [S('spell a: bolt {', '  let p = 50 +', '}'), "2:14 expected a value after '+'"],
  [S('spell a: bolt {', '  let p = 1', '  hit(FROST, target)', '}'), '3:14 power must be a number, got a unit'],
  [S('spell a: blot {', '  hit(FIRE, 1)', '}'), "1:10 unknown spell type 'blot', did you mean 'bolt'?"],
  [S('spell a: bolt {', '  hit(FIRE, 10', '}'), "2:13 expected ')' to close 'hit(' after '10'"],
  [S('spell a: bolt {', '  hit(FIRE, 10)'), "1:15 this '{' is never closed — add a '}'"],
  [S('spell a: bolt {', '  hit(FIRE, 10) hit(FROST, 5)', '}'), "2:17 expected a new line before 'hit' — one instruction per line"],
  [S('spell a: bolt {', '  p = 5', '  hit(FIRE, 1)', '}'), "2:3 unknown variable 'p' — make it first with 'let p = …'"],
  [S('spell a: bolt {', '  let p = true', '  hit(FIRE, p)', '}'), '3:13 power must be a number, got true/false'],
  [S('spell a: bolt {', '  if 5 { hit(FIRE, 1) }', '}'), "2:6 'if' needs a true/false test, got a number"],
  [S('spell a: bolt {', '  let x = 1', '}'), '1:7 this spell does nothing yet — add hit, afflict or shove'],
  [S('spell a: bind {', '  hit(FIRE, 5)', '}'), "2:3 bind spells can't hit — they capture and afflict"],
  [S('spell a: bolt {', '  capture()', '}'), "2:3 'capture' only works in bind spells"],
  [S('spell a: staff {', '  capture()', '}'), "2:3 'capture' only works in bind spells"],
  [S('spell a: bolt {', '  each { hit(FIRE, 5) }', '}'), "2:3 'each' only works in beam, burst and field spells"],
  [S('spell a: bolt {', '  give 5', '}'), "2:3 'give' only works in charms"],
  [S('spell a: charm {', '  hit(FIRE, 5)', '}'), "2:3 charms can't use 'hit' — they only 'give' a number"],
  [S('spell a: charm {', '  give input(5)', '}'), '2:14 input needs a plain number from 1 to 4'],
  [S('spell a: charm {', '  give hp(target)', '}'), "2:11 charms can't see 'target' — use input(1) to input(4)"],
  [S('spell a: charm {', '  let x = input(1)', '}'), "1:7 this charm never gives a number — add 'give'"],
  [S('spell a: bolt {', '  let hp = 5', '  hit(FIRE, 1)', '}'), "2:7 'hp' is a spell word and can't be a variable name"],
  [S('spell a: bolt {', '  let p = 1', '  let p = 2', '  hit(FIRE, p)', '}'), "3:7 'p' already exists — write 'p = …' to change it"],
  [S('spell a: bolt {', '  hit(FIRE)', '}'), "2:3 'hit' needs 2 values (element, power), got 1"],
  [S('spell a: bolt {', '  afflict(BURNING, 9)', '}'), '2:20 turns must be from 1 to 5'],
  [S('spell a: bolt {', '  shove(4)', '}'), '2:9 tiles must be from 1 to 3'],
  [S('spell a: bolt {', '  hit(FIRE, 3.5)', '}'), '2:13 spells use whole numbers only — no decimals'],
  [S('spell a: bolt {', '  hit(FIRE, 99999999999)', '}'), '2:13 the number 99999999999 is too big (the largest is 2147483647)'],
  [S('spell a: bolt {', '  hit(FIRE, 5) $', '}'), "2:16 the spell language has no '$'"],
  ['hit(FIRE, 5)', '1:1 a spell starts with: spell name: type {'],
  [S('spell a: bolt {', '  hit(FIRE, 5)', '}', 'hit(FIRE, 1)'), "4:1 nothing may follow the spell's closing '}', found 'hit'"],
  [S('spell a: bolt {', '  else { hit(FIRE, 5) }', '}'), "2:3 'else' has no 'if' before it"],
  [S('spell a: bolt {', '  let p = FIRE + 1', '  hit(FIRE, p)', '}'), "2:11 '+' needs numbers, got an element"],
  [S('spell a: bolt {', '  if color(target) == FIRE { hit(FIRE, 1) }', '}'), "2:23 can't compare a colour with an element"],
  [S('spell a: bolt {', '  hit(FIRE, hit(FIRE, 1))', '}'), "2:13 'hit' does not give a value — put it on its own line"],
  [S('spell a: bolt {', '  hp(target)', '  hit(FIRE, 1)', '}'), "2:3 'hp' gives a value — use it in a 'let' or a test"],
  [S('spell a: bolt {', '  p', '}'), "2:3 'p' can't stand alone — write 'p = …' or 'p(…)'"],
  ['spell : bolt {', "1:7 expected the spell's name, found ':'"],
  ['spell a bolt {', "1:9 expected ':', found 'bolt'"],
  [S('spell a: bolt', '{'), "1:10 expected '{' after 'bolt'"],
  [S('spell a: bolt {', '  let p = conut()', '  hit(FIRE, p)', '}'), "2:11 unknown word 'conut', did you mean 'count'?"],
  [S('spell a: bolt {', '  hit(FROTS, 5)', '}'), "2:7 unknown word 'FROTS', did you mean 'FROST'?"],
  [S('spell a: bolt {', '  FIRE = 5', '  hit(FIRE, 1)', '}'), "2:3 'FIRE' can't be changed"],
  [S('spell a: bolt {', '  let p = 5', '  p = target', '  hit(FIRE, p)', '}'), "3:7 'p' holds a number, it can't take a unit"],
  [S('spell a: bolt {', '  hit(FIRE, dist)', '}'), "2:13 'dist' needs brackets: dist(…)"],
  [S('spell a: bolt {', '  while 1 { }', '  hit(FIRE, 1)', '}'), "2:9 'while' needs a true/false test, got a number"],
  [S('spell a: bolt {', '  repeat true { }', '  hit(FIRE, 1)', '}'), "2:10 'repeat' needs a number, got true/false"],
  [S('spell a: bolt {', '  hit(FIRE, 1) and', '}'), "2:16 expected a new line before 'and' — one instruction per line"],
  [S('spell a: burst {', '  each { each { hit(FIRE, 1) } }', '}'), "2:10 'each' can't be inside another 'each'"],
  [S('spell hp: bolt {', '  hit(FIRE, 1)', '}'), "1:7 'hp' is a spell word and can't be a spell's name"],
  [S('spell a: bolt {', '  let p = not 5', '  hit(FIRE, 1)', '}'), "2:15 'not' needs true/false, got a number"],
  [S('spell a: bolt {', '  let p = 5 and true', '  hit(FIRE, 1)', '}'), "2:11 'and' needs true/false, got a number"],
  [S('spell a: bolt {', '  hit(FIRE, 1,)', '}'), "2:15 expected a value, found ')'"],
  [S('spell a: bolt {', '  let power = 1', '  hit(FIRE, powr)', '}'), "3:13 unknown word 'powr', did you mean 'power'?"],
  [S('spell a: bolt {', '  let q = 1', '  hit(FIRE, p)', '}'), "3:13 unknown word 'p'"],   // one-letter names get no guess
  [S('spell a: bolt {', '  if true {', '    let inner = 5', '  }', '  hit(FIRE, inner)', '}'), "5:13 unknown word 'inner'"],
  [S('spell a: bolt {', '  hit(FIRE, 1)', '}', '}'), "4:1 nothing may follow the spell's closing '}', found '}'"],
  [S('spell a: bolt {', '  let x = 12abc', '}'), "2:11 '12a…' is not a number or a name — names can't start with a digit"],
];

test(`${BAD.length} bad spells give the expected line:column message`, () => {
  for (const [src, want] of BAD) {
    const got = errs(src);
    assert.ok(got.includes(want), `\n--- spell ---\n${src}\n--- wanted ---\n${want}\n--- got ---\n${got.join('\n')}`);
  }
});

test('typing mistakes stop at the first one; wrong names and values are all listed', () => {
  assert.equal(errs(S('spell a: bolt {', '  let p = 50 +', '  hit(FIRE, )', '}')).length, 1);
  const many = errs(S('spell storm: burst {', '  let p = 70', '  if conut() > 2 { p = 16 }', '  each {', '    hit(SHOK, p)', '    hit(FIRE, target)', '  }', '}'));
  assert.deepEqual(many, [
    "3:6 unknown word 'conut', did you mean 'count'?",
    "5:9 unknown word 'SHOK', did you mean 'SHOCK'?",
    '6:15 power must be a number, got a unit',
  ]);
});

test('the storm spell is refused on day 1, word by word, and fine once unlocked', () => {
  const storm = S('spell storm: burst {', '  let p = 70', '  if count() == 2 { p = 45 }', '  if count() > 2 { p = 16 }', '  each {',
    '    if color(target) == GREEN { hit(FIRE, p) }', '    else { hit(SHOCK, p) }', '  }', '}');
  assert.deepEqual(errs(storm, 1), [
    "1:14 'burst' is not unlocked yet",
    "3:6 'count' is not unlocked yet",
    "4:6 'count' is not unlocked yet",
    "5:3 'each' is not unlocked yet",
  ]);
  assert.deepEqual(errs(storm, 5), []);
});

// One small spell per lockable word.
const USES: Record<string, string> = {
  maxhp: 'spell a: bolt { hit(FIRE, maxhp(self)) }',
  abs: 'spell a: bolt { hit(FIRE, abs(3)) }',
  POISONED: 'spell a: bolt { afflict(POISONED, 1) }',
  curse: 'spell a: curse { hit(FIRE, 1) }',
  WEAKENED: 'spell a: bolt { afflict(WEAKENED, 1) }',
  resist: 'spell a: bolt { hit(FIRE, resist(target, FIRE) + 60) }',
  repeat: 'spell a: bolt {\n repeat 2 { hit(FIRE, 1) }\n}',
  while: 'spell a: bolt {\n while false { stop }\n hit(FIRE, 1)\n}',
  turn: 'spell a: bolt { hit(FIRE, turn()) }',
  burst: 'spell a: burst { hit(FIRE, 1) }',
  each: 'spell a: burst {\n each { hit(FIRE, 1) }\n}',
  count: 'spell a: bolt { hit(FIRE, count()) }',
  bind: 'spell a: bind { afflict(FROZEN, 1) }',
  capture: 'spell a: bind { capture() }',
  beam: 'spell a: beam { hit(FIRE, 1) }',
  LIGHT: 'spell a: bolt { hit(LIGHT, 1) }',
  field: 'spell a: field { hit(FIRE, 1) }',
  SHADOW: 'spell a: bolt { hit(SHADOW, 1) }',
  shove: 'spell a: bolt { shove(1) }',
  rand: 'spell a: bolt { hit(FIRE, rand(5)) }',
  BLINDED: 'spell a: bolt { afflict(BLINDED, 1) }',
  mana: 'spell a: bolt { hit(FIRE, mana(self)) }',
  speed: 'spell a: bolt { hit(FIRE, speed(self)) }',
  STUNNED: 'spell a: bolt { afflict(STUNNED, 1) }',
  shield: 'spell a: bolt { shield(1, 1) }',
  def: 'spell a: bolt { hit(FIRE, def(target) + 1) }',
  level: 'spell a: bolt { hit(FIRE, level(self)) }',
  summon: 'spell a: bolt { summon(FIRE, 1) }',
  familiar: 'spell a: familiar { hit(FIRE, 1) }',
};

test(`all ${LOCKABLE.length} lockable words are refused when locked and fine when unlocked`, () => {
  assert.deepEqual(Object.keys(USES).sort(), LOCKABLE.slice().sort());
  for (const w of LOCKABLE) {
    const lvl = UNLOCK_LEVEL[w];
    const all = new Set(LOCKABLE);
    all.delete(w);
    const locked = check(USES[w], all).errors.map((e) => e.msg);
    assert.deepEqual(locked, [`'${w}' is not unlocked yet`], w);
    assert.equal(check(USES[w], new Set([w, ...(w === 'each' ? ['burst'] : w === 'capture' ? ['bind'] : [])])).ok, true, w);
    assert.ok(lvl >= 2 && lvl <= MAX_UNLOCK_LEVEL, w);
    assert.equal(unlockedAt(lvl).has(w), true);
    assert.equal(unlockedAt(lvl - 1).has(w), false);
  }
});

test('20,000 random legal spells are all accepted and compile within the size limit or say why', () => {
  const rng = new Rng(4242);
  let compiled = 0;
  for (let i = 0; i < 20000; i++) {
    const src = randomSpell(rng);
    const r = check(src, null);
    assert.deepEqual(r.errors, [], src);
    const b = build(src, null);
    if (b.ok) compiled++; else assert.match(b.errors[0].msg, /too big/, src);
  }
  assert.ok(compiled > 19000);
});

test('200,000 pieces of junk never crash the checker, and every error points inside the text', () => {
  const rng = new Rng(777);
  let bad = 0;
  for (let i = 0; i < 200000; i++) {
    const src = randomJunk(rng);
    const r = check(src, i % 2 ? null : unlockedAt(1));
    if (r.ok) continue;
    bad++;
    assert.ok(r.errors.length > 0);
    const lines = src.split('\n');
    for (const e of r.errors) {
      assert.ok(e.line >= 1 && e.line <= lines.length, `line ${e.line} outside text\n${src}`);
      assert.ok(e.col >= 1 && e.col <= lines[e.line - 1].length + 1, `col ${e.col} outside line ${e.line}\n${src}`);
      assert.ok(e.msg.length > 0);
    }
  }
  assert.ok(bad > 150000);
});

test('hostile input: deep nesting and huge text are refused politely', () => {
  assert.match(errs('spell a: bolt {\n  let p = ' + '('.repeat(500) + '1' + ')'.repeat(500) + '\n  hit(FIRE, p)\n}')[0], /nested too deeply/);
  assert.match(errs('spell a: bolt {\n' + '  if true {\n'.repeat(200) + '}'.repeat(200) + '\n}')[0], /nested too deeply/);
  assert.match(errs('spell a: bolt {\n  let p = ' + '-'.repeat(3000) + '1\n}')[0], /nested too deeply/);
  assert.match(errs('spell a: bolt {\n' + '  hit(FIRE, 1)\n'.repeat(2000) + '}')[0], /too long/);
  assert.match(errs('spell ' + 'x'.repeat(40) + ': bolt { hit(FIRE, 1) }')[0], /name is too long/);
});
