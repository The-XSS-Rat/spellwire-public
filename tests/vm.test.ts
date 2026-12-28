// Compiler and metered VM: exact compute costs, runaway spells, integer rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, disassemble } from '../src/core/lang/compiler.ts';
import { run, NULL_HOST } from '../src/core/lang/vm.ts';
import type { VmHost } from '../src/core/lang/vm.ts';
import { powerCost, totalPowerCost, delayTicks, RUNE_BUDGET, MAX_INSTRUCTIONS } from '../src/core/lang/costs.ts';
import { Rng } from '../src/core/rng.ts';
import { randomSpell } from './helpers/gen.ts';

const prog = (src: string) => { const b = build(src); assert.ok(b.ok && b.program, `${src}\n${b.errors.map((e) => `${e.line}:${e.col} ${e.msg}`).join('\n')}`); return b.program; };
const go = (src: string, budget = RUNE_BUDGET, targets = [1], host: VmHost = NULL_HOST) => run(prog(src), { budget, self: 0, targets, host, halfStatus: prog(src).type === 'curse' });
const charm = (expr: string, inputs: number[] = []) => run(prog(`spell c: charm {\n  ${expr}\n}`), { budget: 300, self: 0, targets: [], host: NULL_HOST, inputs });

test('compute is charged exactly: 1 per instruction, 10 per effect, power + power²/50', () => {
  assert.equal(powerCost(19), 26);
  assert.equal(powerCost(74), 183);
  assert.equal(powerCost(999), 20959);                          // "a 999 damage spell costs 20,959 compute"
  // PUSH FIRE, PUSH 19, HIT, HALT = 4 instructions + 10 + 26
  assert.equal(go('spell s: staff { hit(FIRE, 19) }', 40).used, 40);
  assert.equal(go('spell s: bolt { hit(FIRE, 74) }').used, 197);
  assert.deepEqual(disassemble(prog('spell s: staff { hit(FIRE, 19) }')), ['000 PUSH 0', '001 PUSH 19', '002 HIT', '003 HALT']);
});

test('power 74 is the most a rune can pay for; 75 and 999 fizzle and do nothing', () => {
  assert.equal(go('spell s: bolt { hit(FIRE, 74) }').ok, true);
  for (const p of [75, 999, 2147483647]) {
    const r = go(`spell s: bolt { hit(FIRE, ${p}) }`);
    assert.deepEqual([r.ok, r.fizzle, r.used, r.effects.length], [false, 'budget', 200, 0], String(p));
  }
});

test('power is charged on the running total, so many small hits are not a discount', () => {
  // six hits of 10 on one target: power 60 → 132, effects 60, 19 instructions = 211 > 200
  const six = 'spell s: bolt {\n' + '  hit(FIRE, 10)\n'.repeat(6) + '}';
  assert.equal(go(six).ok, false);
  assert.equal(go(six, 211).used, 211);
  // a loop of small hits pays the same as the unrolled version
  const loop = go('spell s: bolt {\n  repeat 6 { hit(FIRE, 10) }\n}', 1000);
  assert.equal(loop.effects.length, 6);
  assert.ok(loop.used > 132 + 60);
  // splitting over elements changes nothing
  const split = go('spell s: bolt {\n  hit(FIRE, 30)\n  hit(FROST, 30)\n}', 1000);
  assert.equal(split.used, 132 + 20 + 7);
});

test('multi-hit: the most expensive monster is paid in full, the others at half', () => {
  assert.equal(totalPowerCost([52, 52]), 106 + 53);
  assert.equal(totalPowerCost([40, 40, 40]), 72 + 36 + 36);
  assert.equal(totalPowerCost([10, 60]), 132 + 6);
  assert.equal(totalPowerCost([60, 10]), 132 + 6);              // order does not matter
  const each = (n: number, p: number) => go(`spell s: burst {\n  each { hit(FIRE, ${p}) }\n}`, 100000, Array.from({ length: n }, (_, i) => i + 1));
  const one = each(1, 40), three = each(3, 40);
  assert.equal(one.effects.length, 1);
  assert.equal(three.effects.length, 3);
  assert.deepEqual(three.effects.map((e) => e.target), [1, 2, 3]);   // nearest first, as given
  // instructions: EACH_INIT + (EACH_NEXT, PUSH, PUSH, HIT, JMP) per target + final EACH_NEXT + HALT
  assert.equal(one.used, 72 + 10 + (1 + 5 + 1 + 1));
  assert.equal(three.used, 72 + 36 + 36 + 30 + (1 + 15 + 1 + 1));
});

test('a runaway spell stops exactly at the budget, for every budget from 0 to 500', () => {
  const loops = [
    'spell s: bolt {\n  while true { }\n  hit(FIRE, 1)\n}',
    'spell s: bolt {\n  let i = 0\n  while i >= 0 { i = i + 1 }\n  hit(FIRE, 1)\n}',
    'spell s: bolt {\n  while true { hit(FIRE, 1) }\n}',
    'spell s: bolt {\n  repeat 2000000000 { repeat 2000000000 { } }\n  hit(FIRE, 1)\n}',
  ].map(prog);
  for (let budget = 0; budget <= 500; budget++) {
    for (const p of loops) {
      const r = run(p, { budget, self: 0, targets: [1], host: NULL_HOST });
      assert.equal(r.ok, false);
      assert.equal(r.fizzle, 'budget');
      assert.equal(r.used, budget);
      assert.equal(r.effects.length, 0);          // a fizzle does nothing at all
      assert.ok(r.steps <= budget);
    }
  }
});

test('5,000 random programs all halt within budget, and never spend more than they have', () => {
  const rng = new Rng(99);
  const host: VmHost = { ...NULL_HOST, hp: () => 40, maxhp: () => 100, dist: () => 3, rand: (n) => rng.int(n), has: () => rng.int(2) === 0, color: () => rng.int(6) };
  let ok = 0, fizz = 0;
  for (let i = 0; i < 5000; i++) {
    const b = build(randomSpell(rng));
    if (!b.ok || !b.program) continue;
    const budget = rng.int(400);
    const r = run(b.program, { budget, self: 0, targets: [1, 2, 3].slice(0, 1 + rng.int(3)), host });
    assert.ok(r.used <= budget);
    assert.ok(r.steps <= budget);
    if (r.ok) ok++; else { fizz++; assert.equal(r.used, budget); assert.equal(r.effects.length, 0); }
    for (const e of r.effects) assert.ok(Number.isInteger(e.a) && Number.isInteger(e.b));
  }
  assert.ok(ok > 200 && fizz > 200, `ok=${ok} fizz=${fizz}`);
});

test('whole numbers only: division rounds toward zero, overflow and division by zero fizzle', () => {
  assert.equal(charm('give 7 / 2').give, 3);
  assert.equal(charm('give (0 - 7) / 2').give, -3);
  assert.equal(charm('give -7 / 2').give, -3);
  assert.equal(charm('give -7 % 2').give, -1);
  assert.equal(charm('give 7 % -2').give, 1);
  assert.equal(charm('give 2 + 3 * 4').give, 14);
  assert.equal(charm('give (2 + 3) * 4').give, 20);
  assert.equal(charm('give 10 - 4 - 3').give, 3);
  assert.equal(Object.is(charm('give 0 * -5').give, 0), true);    // never a negative zero
  assert.equal(charm('give 2147483647 + 1').fizzle, 'overflow');
  assert.equal(charm('give 65536 * 65536').fizzle, 'overflow');
  assert.equal(charm('give 2147483647 + 0').give, 2147483647);
  assert.equal(charm('give 1 / (input(1) - input(1))', [5]).fizzle, 'divzero');
  assert.equal(charm('give 5 % input(2)', [1, 0]).fizzle, 'divzero');
  assert.equal(charm('give input(1) * 2 + input(2)', [4, 3]).give, 11);
});

test('tests and jumps: and/or short-circuit, if/else, while, repeat, stop', () => {
  assert.equal(charm('if 1 < 2 and 2 < 3 { give 1 }\n  give 0').give, 1);
  assert.equal(charm('if 1 > 2 or 2 < 3 { give 1 }\n  give 0').give, 1);
  assert.equal(charm('if not (1 < 2) { give 1 }\n  give 0').give, 0);
  assert.equal(charm('if false and 1 / 0 == 0 { give 1 }\n  give 0').give, 0);     // right side never runs
  assert.equal(charm('if true or 1 / 0 == 0 { give 1 }\n  give 0').give, 1);
  assert.equal(charm('let s = 0\n  let i = 1\n  while i <= 10 {\n    s = s + i\n    i = i + 1\n  }\n  give s').give, 55);
  assert.equal(charm('let s = 0\n  repeat 4 { s = s + 3 }\n  give s').give, 12);
  assert.equal(charm('let s = 0\n  repeat -3 { s = s + 3 }\n  give s').give, 0);
  assert.equal(charm('let a = 5\n  if a > 3 { a = a * 2 }\n  else { a = 0 }\n  give a').give, 10);
  const stopped = go('spell s: bolt {\n  hit(FIRE, 5)\n  stop\n  hit(FIRE, 50)\n}');
  assert.deepEqual(stopped.effects.map((e) => e.b), [5]);        // stop keeps what was done
});

test('bad values fizzle: negative power, turns outside 1–5, rand(0)', () => {
  assert.equal(go('spell s: bolt {\n  let p = 0 - 5\n  hit(FIRE, p)\n}').fizzle, 'badarg');
  assert.equal(go('spell s: bolt {\n  let t = 6\n  afflict(BURNING, t)\n}').fizzle, 'badarg');
  assert.equal(go('spell s: bolt {\n  let t = 0\n  shove(t)\n}').fizzle, 'badarg');
  assert.equal(go('spell s: bolt {\n  hit(FIRE, rand(0))\n}').fizzle, 'badarg');
  assert.equal(go('spell s: bolt { hit(FIRE, 0) }').effects.length, 0);   // power 0 is legal and does nothing
});

test('statuses, shove and capture have fixed prices; curses pay half for statuses', () => {
  // PUSH, PUSH, AFFLICT, HALT = 4; effect 10; BURNING 6 per turn
  assert.equal(go('spell s: bolt { afflict(BURNING, 2) }').used, 4 + 10 + 12);
  assert.equal(go('spell s: curse { afflict(BURNING, 2) }').used, 4 + 10 + 6);
  assert.equal(go('spell s: bolt { afflict(STUNNED, 1) }').used, 4 + 10 + 40);
  assert.equal(go('spell s: bolt { shove(3) }').used, 3 + 10 + 15);
  assert.equal(go('spell s: bind { capture() }').used, 2 + 10 + 50);
  assert.equal(go('spell s: bolt { afflict(STUNNED, 5) }').fizzle, 'budget');   // 5 turns of stun cannot be paid
});

test('asking about the fight costs 2 for dist, has, resist and rand, 1 for the rest', () => {
  const host: VmHost = { ...NULL_HOST, dist: () => 4, hp: () => 33 };
  // PUSH FIRE, SELF, TARGET, CALL dist(+1), HIT, HALT = 6 +1 extra; power 4 → 4; effect 10
  assert.equal(go('spell s: bolt { hit(FIRE, dist(self, target)) }', 200, [1], host).used, 7 + 4 + 10);
  // PUSH FIRE, TARGET, CALL hp, HIT, HALT = 5; power 33 → 33 + 21; effect 10
  assert.equal(go('spell s: bolt { hit(FIRE, hp(target)) }', 200, [1], host).used, 5 + 54 + 10);
});

test('a spell over 1,024 instructions is refused before it is saved', () => {
  const big = build('spell s: bolt {\n' + '  hit(FIRE, 1)\n'.repeat(400) + '}');
  assert.equal(big.ok, false);
  assert.match(big.errors[0].msg, /too big \(1201 instructions, the limit is 1024\)/);
  assert.equal(build('spell s: bolt {\n' + '  hit(FIRE, 1)\n'.repeat(341) + '}').ok, true);   // 341*3+1 = 1024
  assert.equal(MAX_INSTRUCTIONS, 1024);
});

test('the speed bar: 10 + compute/10, scaled by speed', () => {
  assert.equal(delayTicks(40, 100), 14);    // the first staff
  assert.equal(delayTicks(200, 100), 30);   // a full rune
  assert.equal(delayTicks(0, 100), 10);
  assert.equal(delayTicks(40, 140), 10);    // red bat
  assert.equal(delayTicks(40, 70), 20);     // blue slug
});
