// The curriculum: one idea at a time, in a fixed order.
// Every idea has four steps: SEE it run, REPAIR a broken spell, WRITE your own, USE it in a fight.
// A lesson may only use words taught in it or before it (tests/learn.test.ts enforces that).
import type { Scenario, Task, TargetSpec } from './judge.ts';

export interface Lesson {
  id: string;
  title: string;
  idea: string;              // one sentence
  teaches: string[];         // every word and sign first explained here
  unlocks: string[];         // lockable words this lesson opens
  marks: string[];           // a rune "uses the idea" when its spell holds any of these
  special?: 'staff' | 'charm';
  text: string[];            // the explanation, a few short paragraphs
  example: string;           // a spell that works, to run and read
  demos: Scenario[];         // situations to run the example in
  repair: (v: number) => Task;
  write: (v: number) => Task;
  hint2: string;             // "which word do I need?"
  hint3: { text: string; example: string }; // a worked example of a different problem
}

const RED = 0, BLUE = 1, YELLOW = 2, GREEN = 3, WHITE = 4, BLACK = 5;
const BURNING = 0, FROZEN = 1, STUNNED = 2, POISONED = 3, WEAKENED = 5;
const sp = (...lines: string[]) => lines.join('\n');
const pick = <T>(v: number, list: T[]): T => list[((v % list.length) + list.length) % list.length];
const one = (name: string, t: TargetSpec = {}, more: Partial<Scenario> = {}): Scenario => ({ name, targets: [t], ...more });
const many = (name: string, ts: TargetSpec[], more: Partial<Scenario> = {}): Scenario => ({ name, targets: ts, ...more });
const crowd = (n: number): TargetSpec[] => { const out: TargetSpec[] = []; for (let i = 0; i < n; i++) out.push({ dist: 3 }); return out; };
const counts = (list: number[]): Scenario[] => list.map((n) => many(`${n} monster${n > 1 ? 's' : ''} in reach`, crowd(n)));
const charmCase = (inputs: number[]): Scenario => ({ name: `inputs ${inputs.join(', ')}`, inputs });

export const LESSONS: Lesson[] = [
  // 1 ------------------------------------------------------------------------------------------
  {
    id: 'hit', title: 'Your first spell', idea: 'A spell is a named program; hit(ELEMENT, power) does the damage.',
    teaches: ['spell', 'hit', 'bolt', 'strike', 'FIRE', 'FROST', 'SHOCK', 'VENOM'], unlocks: [], marks: ['hit'],
    text: [
      'A spell is a small program with a name and a type.',
      'The first line names it: this one is called ember and it is a bolt — it flies at one target up to 6 tiles away. A strike is the same idea at arm\'s length.',
      'Between { and } are its instructions, one per line. hit(FIRE, 40) deals FIRE damage with power 40.',
      'Lines that start with # are notes for people. The spell ignores them.',
    ],
    example: sp('spell ember: bolt {', '  # element first, then the power', '  hit(FIRE, 40)', '}'),
    demos: [one('a grey training dummy')],
    repair: (v) => pick(v, [
      { goal: 'This spell should hit with SHOCK at power 30. A comma is missing. The checker shows the line and column of the mistake — fix it.',
        start: sp('spell spark: bolt {', '  hit(SHOCK 30)', '}'), solution: sp('spell spark: bolt {', '  hit(SHOCK, 30)', '}'), cases: [one('a training dummy')] },
      { goal: 'This spell should hit with SHOCK at power 35. One word is misspelt. The checker shows where — fix it.',
        start: sp('spell spark: bolt {', '  hit(SHOK, 35)', '}'), solution: sp('spell spark: bolt {', '  hit(SHOCK, 35)', '}'), cases: [one('a training dummy')] },
      { goal: 'This spell should hit with SHOCK at power 25. A bracket is never closed. The checker shows where — fix it.',
        start: sp('spell spark: bolt {', '  hit(SHOCK, 25', '}'), solution: sp('spell spark: bolt {', '  hit(SHOCK, 25)', '}'), cases: [one('a training dummy')] },
    ]),
    write: (v) => {
      const p = pick(v, [45, 50, 55]);
      return { goal: `Write a bolt called chill that hits with FROST at power ${p}.`, start: sp('spell chill: bolt {', '  ', '}'),
        solution: sp('spell chill: bolt {', `  hit(FROST, ${p})`, '}'), cases: [one('a training dummy')], name: 'chill', type: 'bolt' };
    },
    hint2: 'You need hit(ELEMENT, power): the element first, then a comma, then the power.',
    hint3: { text: 'A different problem: a strike that hits with VENOM at power 20.', example: sp('spell sting: strike {', '  hit(VENOM, 20)', '}') },
  },
  // 2 ------------------------------------------------------------------------------------------
  {
    id: 'let', title: 'Names for numbers', idea: 'let makes a variable: a name that holds a number you can change and reuse.',
    teaches: ['let', '=', '+', '*'], unlocks: [], marks: ['let'],
    text: [
      'let p = 30 makes a variable: a name for a number.',
      'p = p + 20 changes it: take what p holds, add 20, store it back. Now p holds 50. * multiplies.',
      'Use the name wherever a number fits: hit(FIRE, p) hits with power 50.',
      'let makes a new name once. After that you change it with = alone; a second let for the same name is a mistake.',
    ],
    example: sp('spell surge: bolt {', '  let p = 30', '  p = p + 20', '  hit(FIRE, p)', '}'),
    demos: [one('a grey training dummy')],
    repair: (v) => pick(v, [
      { goal: 'This spell should double p and hit with FROST at the result, 40. One name is being made twice.',
        start: sp('spell twin: bolt {', '  let p = 20', '  let p = p * 2', '  hit(FROST, p)', '}'), solution: sp('spell twin: bolt {', '  let p = 20', '  p = p * 2', '  hit(FROST, p)', '}'), cases: [one('a training dummy')] },
      { goal: 'This spell should triple p and hit with FROST at the result, 45. A name is used before it was made.',
        start: sp('spell twin: bolt {', '  p = 15', '  p = p * 3', '  hit(FROST, p)', '}'), solution: sp('spell twin: bolt {', '  let p = 15', '  p = p * 3', '  hit(FROST, p)', '}'), cases: [one('a training dummy')] },
      { goal: 'This spell should double p and hit with FROST at the result, 50. The last line uses a name that does not exist.',
        start: sp('spell twin: bolt {', '  let p = 25', '  p = p * 2', '  hit(FROST, q)', '}'), solution: sp('spell twin: bolt {', '  let p = 25', '  p = p * 2', '  hit(FROST, p)', '}'), cases: [one('a training dummy')] },
    ]),
    write: (v) => {
      const [a, b] = pick(v, [[25, 15], [30, 12], [20, 24]]);
      return { goal: `Write a bolt called charge. Make a variable holding ${a}. On the next line add ${b} to it. Then hit with SHOCK using the variable.`,
        start: sp('spell charge: bolt {', '  ', '}'), solution: sp('spell charge: bolt {', `  let p = ${a}`, `  p = p + ${b}`, '  hit(SHOCK, p)', '}'),
        cases: [one('a training dummy')], name: 'charge', type: 'bolt', must: ['let'] };
    },
    hint2: 'let name = number makes the variable. name = name + number changes it afterwards.',
    hint3: { text: 'A different problem: start at 10, triple it, hit with VENOM.', example: sp('spell bite: bolt {', '  let v = 10', '  v = v * 3', '  hit(VENOM, v)', '}') },
  },
  // 3 ------------------------------------------------------------------------------------------
  {
    id: 'if', title: 'Decisions', idea: 'if runs a block only when its test is true.',
    teaches: ['if', '==', 'color', 'target', 'RED', 'BLUE', 'YELLOW', 'GREEN', 'WHITE', 'BLACK'], unlocks: [], marks: ['if'],
    text: [
      'if test { … } runs its block only when the test is true. Otherwise the block is skipped. A short block may also sit on one line: if test { p = 60 }.',
      'color(target) asks the monster you aim at for its colour. == compares two things: two equals signs, because a single = stores a value.',
      'On a RED monster the test is true, so p becomes 60. On any other monster p stays 40.',
      'Red monsters are weak to FROST. A spell that looks first can afford to hit harder exactly where it pays.',
    ],
    // the block is on its own line here, so the lit lines show it being skipped
    example: sp('spell ice_pick: strike {', '  let p = 40', '  if color(target) == RED {', '    p = 60', '  }', '  hit(FROST, p)', '}'),
    demos: [one('a RED monster', { color: RED, dist: 1 }), one('a BLUE monster', { color: BLUE, dist: 1 })],
    repair: (v) => {
      const cases = [one('a RED monster', { color: RED, dist: 1 }), one('a BLUE monster', { color: BLUE, dist: 1 }), one('a GREEN monster', { color: GREEN, dist: 1 })];
      const solution = sp('spell ice_pick: strike {', '  let p = 40', '  if color(target) == RED { p = 60 }', '  hit(FROST, p)', '}');
      const goal = 'This strike must hit with FROST at 60 on RED monsters and at 40 on every other colour.';
      return pick(v, [
        { goal: goal + ' The test has a typing mistake.', start: solution.replace('== RED', '= RED'), solution, cases },
        { goal: goal + ' It reads fine, but it tests for the wrong thing: run it and see which case fails.', start: solution.replace('== RED', '== BLUE'), solution, cases },
        { goal: goal + ' A block is never closed.', start: solution.replace('{ p = 60 }', '{ p = 60'), solution, cases },
      ]);
    },
    write: (v) => {
      const [a, b] = pick(v, [[35, 55], [30, 58], [40, 60]]);
      return { goal: `Write a bolt called zap. Its power is ${a}. If the target is BLUE, the power is ${b} instead. It hits with SHOCK.`,
        start: sp('spell zap: bolt {', '  ', '}'), solution: sp('spell zap: bolt {', `  let p = ${a}`, `  if color(target) == BLUE { p = ${b} }`, '  hit(SHOCK, p)', '}'),
        cases: [one('a BLUE monster', { color: BLUE }), one('a RED monster', { color: RED }), one('a YELLOW monster', { color: YELLOW })], name: 'zap', type: 'bolt', must: ['if'] };
    },
    hint2: 'if test { … } — and the test here is color(target) == SOME_COLOUR, with two equals signs.',
    hint3: { text: 'A different problem: hit GREEN monsters harder with FIRE.', example: sp('spell torch: bolt {', '  let p = 30', '  if color(target) == GREEN { p = 50 }', '  hit(FIRE, p)', '}') },
  },
  // 4 ------------------------------------------------------------------------------------------
  {
    id: 'else', title: 'Either, or', idea: 'else is the other road: its block runs when the if test was false.',
    teaches: ['else', 'has', 'afflict', 'BURNING', 'FROZEN'], unlocks: [], marks: ['else'],
    text: [
      'else { … } goes on its own line after the if block. It runs when the test was false, so exactly one of the two blocks runs.',
      'has(target, BURNING) is true when the monster is burning right now.',
      'afflict(BURNING, 2) sets it on fire for 2 of its turns: it takes damage at the start of each.',
      'First cast: it is not burning, so the else block runs. Second cast: it burns, so the if block runs. A block may hold several lines.',
    ],
    example: sp('spell two_tongues: bolt {', '  if has(target, BURNING) {', '    hit(FROST, 50)', '  }', '  else {', '    afflict(BURNING, 2)', '    hit(FIRE, 30)', '  }', '}'),
    demos: [one('a monster that is not burning'), one('a BURNING monster', { st: [BURNING] })],
    repair: (v) => {
      const cases = [one('a FROZEN monster', { st: [FROZEN] }), one('a monster that is not frozen')];
      const solution = sp('spell thaw: bolt {', '  if has(target, FROZEN) {', '    hit(FIRE, 60)', '  }', '  else {', '    afflict(FROZEN, 2)', '    hit(FROST, 20)', '  }', '}');
      const goal = 'If the target is FROZEN: hit it with FIRE at 60. Otherwise: freeze it for 2 turns and hit with FROST at 20.';
      return pick(v, [
        { goal: goal + ' The two blocks are the wrong way round.', start: sp('spell thaw: bolt {', '  if has(target, FROZEN) {', '    afflict(FROZEN, 2)', '    hit(FROST, 20)', '  }', '  else {', '    hit(FIRE, 60)', '  }', '}'), solution, cases },
        { goal: goal + ' A frozen target is getting both parts: the second must only run when it is not frozen.', start: sp('spell thaw: bolt {', '  if has(target, FROZEN) {', '    hit(FIRE, 60)', '  }', '  afflict(FROZEN, 2)', '  hit(FROST, 20)', '}'), solution, cases },
        { goal: goal + ' It asks about the wrong status.', start: solution.replace('has(target, FROZEN)', 'has(target, BURNING)'), solution, cases },
      ]);
    },
    write: (v) => {
      const [a, t, b] = pick(v, [[55, 2, 25], [60, 3, 20], [50, 2, 30]]);
      return { goal: `Write a bolt called judge. If the target is BURNING: hit with FIRE at ${a}. Otherwise: set it BURNING for ${t} turns and hit with FIRE at ${b}.`,
        start: sp('spell judge: bolt {', '  ', '}'),
        solution: sp('spell judge: bolt {', '  if has(target, BURNING) {', `    hit(FIRE, ${a})`, '  }', '  else {', `    afflict(BURNING, ${t})`, `    hit(FIRE, ${b})`, '  }', '}'),
        cases: [one('a BURNING monster', { st: [BURNING] }), one('a monster that is not burning')], name: 'judge', type: 'bolt', must: ['else'] };
    },
    hint2: 'if test { … } then, on a new line, else { … }. The test is has(target, STATUS).',
    hint3: { text: 'A different problem: freeze once, then punish.', example: sp('spell frostbite: bolt {', '  if has(target, FROZEN) {', '    hit(FROST, 55)', '  }', '  else {', '    afflict(FROZEN, 1)', '  }', '}') },
  },
  // 5 ------------------------------------------------------------------------------------------
  {
    id: 'sums', title: 'Sums', idea: 'Spells calculate with whole numbers, and can ask the fight for numbers to calculate with.',
    teaches: ['-', '/', '%', 'dist', 'hp', 'self'], unlocks: [], marks: ['-', '/', '%', 'dist', 'hp'],
    text: [
      'Spells do whole-number sums: + - * / and % (the remainder).',
      '* and / go before + and -; brackets go first of all. 20 + (6 - d) * 5 is 45 at 1 tile and 20 at 6 tiles.',
      'dist(self, target) counts the tiles between you and the monster. hp(target) gives its health; hp(self) gives yours.',
      'Division throws the remainder away: 7 / 2 is 3. The remainder is 7 % 2, which is 1.',
    ],
    example: sp('spell frost_lance: bolt {', '  let d = dist(self, target)', '  let p = 20 + (6 - d) * 5', '  hit(FROST, p)', '}'),
    demos: [one('a monster 1 tile away', { dist: 1 }), one('a monster 6 tiles away', { dist: 6 })],
    repair: (v) => {
      const cases = [one('a monster 1 tile away', { dist: 1 }), one('a monster 3 tiles away', { dist: 3 }), one('a monster 6 tiles away', { dist: 6 })];
      const solution = sp('spell frost_lance: bolt {', '  let d = dist(self, target)', '  let p = 20 + (6 - d) * 5', '  hit(FROST, p)', '}');
      const goal = 'The power must be 20, plus 5 for every tile closer than 6: 45 at 1 tile, 35 at 3 tiles, 20 at 6 tiles.';
      return pick(v, [
        { goal: goal + ' The sum is worked out in the wrong order.', start: solution.replace('20 + (6 - d) * 5', '20 + 6 - d * 5'), solution, cases },
        { goal: goal + ' The brackets are around the wrong part.', start: solution.replace('20 + (6 - d) * 5', '(20 + 6 - d) * 5'), solution, cases },
        { goal: goal + ' Two numbers are the wrong way round.', start: solution.replace('(6 - d)', '(d - 6)'), solution, cases },
      ]);
    },
    write: (v) => {
      const a = pick(v, [60, 64, 56]);
      return { goal: `Write a bolt called reaper. Its power is ${a} minus a quarter of the target's health: hp(target) / 4. It hits with FIRE.`,
        start: sp('spell reaper: bolt {', '  ', '}'), solution: sp('spell reaper: bolt {', `  hit(FIRE, ${a} - hp(target) / 4)`, '}'),
        cases: [one('a monster with 40 health', { hp: 40 }), one('a monster with 100 health', { hp: 100 }), one('a monster with 7 health', { hp: 7 })], name: 'reaper', type: 'bolt', must: ['hp'] };
    },
    hint2: 'You need hp(target), the / sign and a - sign. No brackets needed: / is done before - anyway.',
    hint3: { text: 'A different problem: hit harder the more health you yourself have lost.', example: sp('spell spite: bolt {', '  let lost = 100 - hp(self)', '  hit(FIRE, 20 + lost / 10)', '}') },
  },
  // 6 ------------------------------------------------------------------------------------------
  {
    id: 'budget', title: 'Paying for power', idea: 'Every cast has 200 compute; a spell that asks for more fizzles.',
    teaches: ['min', 'max', 'stop', '<', '>', '<=', '>=', '!='], unlocks: [], marks: ['min', 'max', 'stop'],
    text: [
      'Every cast gets 200 compute. Each instruction costs 1, each effect 10, and power P costs P + P×P÷50: power 40 costs 72, power 70 costs 168.',
      'Ask for more than you can pay and the spell fizzles: nothing happens, and the rune is still used up.',
      'min(a, b) gives the smaller of two numbers, max(a, b) the larger. min(p, 70) means: p, but never more than 70.',
      'stop ends the spell at once, keeping what it already did. Tests can compare sizes too: < less, > greater, <= and >=, and != for "not equal".',
    ],
    example: sp('spell greed: bolt {', '  let p = hp(target)', '  p = min(p, 70)', '  hit(FIRE, p)', '}'),
    demos: [one('a monster with 30 health', { hp: 30 }), one('a monster with 400 health', { hp: 400, maxhp: 400 })],
    repair: (v) => {
      const cases = [one('a monster with 20 health', { hp: 20 }), one('a monster with 70 health', { hp: 70 }), one('a monster with 500 health', { hp: 500, maxhp: 500 })];
      const solution = sp('spell greed: bolt {', '  let p = hp(target)', '  p = min(p, 70)', '  hit(FIRE, p)', '}');
      const goal = 'The power should equal the target\'s health, but never more than 70 — so it never fizzles.';
      return pick(v, [
        { goal: goal + ' Right now nothing limits the power.', start: sp('spell greed: bolt {', '  let p = hp(target)', '  hit(FIRE, p)', '}'), solution, cases },
        { goal: goal + ' It picks the larger number where it should pick the smaller.', start: solution.replace('min(p, 70)', 'max(p, 70)'), solution, cases },
        { goal: goal + ' The limit is set too high to pay for.', start: solution.replace('min(p, 70)', 'min(p, 90)'), solution, cases },
      ]);
    },
    write: (v) => {
      const k = pick(v, [15, 12, 20]);
      return { goal: `Write a bolt called mercy. If the target has less than ${k} health: stop, and do nothing. Otherwise hit with SHOCK. The power is 80 minus 10 for every tile of distance, but never less than 30.`,
        start: sp('spell mercy: bolt {', '  ', '}'),
        solution: sp('spell mercy: bolt {', `  if hp(target) < ${k} { stop }`, '  hit(SHOCK, max(30, 80 - dist(self, target) * 10))', '}'),
        cases: [one(`a monster with ${k - 5} health`, { hp: k - 5 }), one('a monster 2 tiles away', { dist: 2 }), one('a monster 6 tiles away', { dist: 6 }), one(`a monster with exactly ${k} health, 5 tiles away`, { hp: k, dist: 5 })],
        name: 'mercy', type: 'bolt', must: ['stop'], mustAny: ['max', 'min'] };
    },
    hint2: 'stop on its own line, inside an if block, ends the spell. max(30, …) keeps a number from dropping under 30.',
    hint3: { text: 'A different problem: never spend more than the monster has left.', example: sp('spell thrift: bolt {', '  if hp(target) > 60 { stop }', '  hit(FIRE, min(hp(target) + 5, 60))', '}') },
  },
  // 7 ------------------------------------------------------------------------------------------
  {
    id: 'staff', title: 'Your staff is a program', idea: 'The staff never runs out, but it has a small budget and is paid in mana.',
    teaches: ['staff'], unlocks: [], marks: [], special: 'staff',
    text: [
      'Your staff runs a spell of type staff. It never runs out — but the first staff has only 40 compute, where a rune has 200.',
      'Each cast costs mana: half the compute it used. Mana refills by 1 every tick, so a cheap staff program can fire almost without pause.',
      'Every instruction counts in so small a budget. A plain hit can pay for power 19; add a test and there is less left for power.',
      'Better staffs from the shop bring bigger budgets. Save a staff spell, then press "Load into staff" in the spellbook.',
    ],
    example: sp('spell first_staff: staff {', '  hit(FIRE, 19)', '}'),
    demos: [one('a grey training dummy')],
    repair: (v) => pick(v, [
      { goal: 'The first staff has 40 compute. This program asks for power 30 and fizzles. Lower the power to the most it can pay for: 19.',
        start: sp('spell pilot: staff {', '  hit(FROST, 30)', '}'), solution: sp('spell pilot: staff {', '  hit(FROST, 19)', '}'), cases: [one('a training dummy')] },
      { goal: 'The first staff has 40 compute. Two hits cost two effects, and this fizzles. Make it one hit with SHOCK at 19.',
        start: sp('spell pilot: staff {', '  hit(SHOCK, 10)', '  hit(SHOCK, 9)', '}'), solution: sp('spell pilot: staff {', '  hit(SHOCK, 19)', '}'), cases: [one('a training dummy')] },
      { goal: 'The first staff has 40 compute. The variable costs instructions this program cannot afford. Hit with VENOM at 19 directly.',
        start: sp('spell pilot: staff {', '  let p = 9', '  p = p + 10', '  hit(VENOM, p)', '}'), solution: sp('spell pilot: staff {', '  hit(VENOM, 19)', '}'), cases: [one('a training dummy')] },
    ]),
    write: (v) => {
      const [c, cn, weak] = pick<[number, string, string]>(v, [[RED, 'RED', 'FROST'], [BLUE, 'BLUE', 'SHOCK'], [GREEN, 'GREEN', 'FIRE']]);
      const other = weak === 'FIRE' ? 'SHOCK' : 'FIRE';
      return { goal: `Write a staff program called pilot. On ${cn} monsters it hits with ${weak}; on all others with ${other}. Both at power 15 — with the test, that is all 40 compute can pay for.`,
        start: sp('spell pilot: staff {', '  ', '}'),
        solution: sp('spell pilot: staff {', `  if color(target) == ${cn} { hit(${weak}, 15) }`, `  else { hit(${other}, 15) }`, '}'),
        cases: [one(`a ${cn} monster`, { color: c }), one('a YELLOW monster', { color: YELLOW }), one('a grey dummy')], name: 'pilot', type: 'staff', must: ['if'] };
    },
    hint2: 'The first line says staff where a rune spell says bolt. Inside, an if with an else: one hit in each block.',
    hint3: { text: 'A different problem: a staff that finishes weak monsters.', example: sp('spell tap: staff {', '  if hp(target) < 20 { hit(FIRE, 16) }', '  else { hit(FROST, 14) }', '}') },
  },
  // 8 ------------------------------------------------------------------------------------------
  {
    id: 'charm', title: 'Charms', idea: 'A charm takes numbers in and gives one number back; magic equipment asks for one.',
    teaches: ['charm', 'give', 'input'], unlocks: [], marks: [], special: 'charm',
    text: [
      'A charm is a program for equipment, not for fights. It reads up to four numbers, input(1) to input(4), and answers with give.',
      'give ends the charm at once with that number. So an if with a give inside, followed by another give, means "this answer, or else that one".',
      'Magic equipment shows a table: inputs, and what the charm must give. Your job is to find the rule behind the table.',
      'Some rows are hidden and tested too. Copying the table row by row will not pass; the rule will.',
    ],
    example: sp('spell doubler: charm {', '  give input(1) * 2', '}'),
    demos: [charmCase([3]), charmCase([10])],
    repair: (v) => pick(v, [
      { goal: 'This charm should give the bigger of its two inputs. It gives the smaller.',
        start: sp('spell bigger: charm {', '  if input(1) > input(2) { give input(2) }', '  give input(1)', '}'), solution: sp('spell bigger: charm {', '  if input(1) > input(2) { give input(1) }', '  give input(2)', '}'),
        cases: [charmCase([3, 9]), charmCase([9, 3]), charmCase([5, 5]), charmCase([0, 7])] },
      { goal: 'This charm should give double the sum of its two inputs: (input(1) + input(2)) × 2. It only doubles one of them.',
        start: sp('spell twice: charm {', '  give input(1) + input(2) * 2', '}'), solution: sp('spell twice: charm {', '  give (input(1) + input(2)) * 2', '}'),
        cases: [charmCase([1, 2]), charmCase([5, 0]), charmCase([0, 4]), charmCase([7, 7])] },
      { goal: 'This charm should give input(1) minus input(2), but never less than 0. It goes negative.',
        start: sp('spell gap: charm {', '  give input(1) - input(2)', '}'), solution: sp('spell gap: charm {', '  give max(input(1) - input(2), 0)', '}'),
        cases: [charmCase([9, 4]), charmCase([4, 9]), charmCase([6, 6]), charmCase([0, 1])] },
    ]),
    write: (v) => {
      const a = pick(v, [3, 4, 2]);
      return { goal: `Write a charm called toll. It gives input(1) times ${a}, plus input(2). But when input(1) is 0 it gives 0.`,
        start: sp('spell toll: charm {', '  ', '}'), solution: sp('spell toll: charm {', '  if input(1) == 0 { give 0 }', `  give input(1) * ${a} + input(2)`, '}'),
        cases: [charmCase([2, 5]), charmCase([0, 9]), charmCase([7, 0]), charmCase([1, 1]), charmCase([0, 0])], name: 'toll', type: 'charm', must: ['give'] };
    },
    hint2: 'give value answers. Put the special case first — if input(1) == 0 { give 0 } — and the normal answer on the next line.',
    hint3: { text: 'A different problem: give the first input, but at most 10.', example: sp('spell cap: charm {', '  if input(1) > 10 { give 10 }', '  give input(1)', '}') },
  },
  // 9 ------------------------------------------------------------------------------------------
  {
    id: 'fractions', title: 'Fractions of health', idea: 'hp × 100 ÷ maxhp is the percentage of health a monster has left.',
    teaches: ['maxhp', 'abs', 'POISONED'], unlocks: ['maxhp', 'abs', 'POISONED'], marks: ['maxhp', 'abs', 'POISONED'],
    text: [
      'maxhp(target) is a monster\'s full health; hp(target) is what is left.',
      'hp * 100 / maxhp is the percentage left. Multiply first: with whole numbers 30 / 120 * 100 is 0, but 30 * 100 / 120 is 25.',
      'POISONED hurts at the start of each of the monster\'s turns — best on a healthy monster that will live to feel it.',
      'abs(x) drops a minus sign: abs(3 - 8) is 5. Handy for "how far apart are these two numbers?".',
    ],
    example: sp('spell rot: bolt {', '  let pct = hp(target) * 100 / maxhp(target)', '  if pct > 50 {', '    afflict(POISONED, 3)', '    hit(VENOM, 20)', '  }', '  else {', '    hit(VENOM, 55)', '  }', '}'),
    demos: [one('a monster at 90 of 100 health', { hp: 90 }), one('a monster at 30 of 120 health', { hp: 30, maxhp: 120 })],
    repair: (v) => {
      const cases = [one('a monster at 90 of 100 health', { hp: 90 }), one('a monster at 30 of 120 health', { hp: 30, maxhp: 120 }), one('a monster at 60 of 120 health', { hp: 60, maxhp: 120 }), one('a monster at 30 of 40 health', { hp: 30, maxhp: 40 })];
      const solution = sp('spell rot: bolt {', '  let pct = hp(target) * 100 / maxhp(target)', '  if pct > 50 {', '    afflict(POISONED, 3)', '    hit(VENOM, 20)', '  }', '  else {', '    hit(VENOM, 55)', '  }', '}');
      const goal = 'Above half health: poison for 3 turns and hit with VENOM at 20. At half or below: hit with VENOM at 55.';
      return pick(v, [
        { goal: goal + ' The percentage comes out as 0 almost every time.', start: solution.replace('hp(target) * 100 / maxhp(target)', 'hp(target) / maxhp(target) * 100'), solution, cases },
        { goal: goal + ' The test points the wrong way.', start: solution.replace('pct > 50', 'pct < 50'), solution, cases },
        { goal: goal + ' It looks at the health number itself, not at the percentage.', start: solution.replace('hp(target) * 100 / maxhp(target)', 'hp(target)'), solution, cases },
      ]);
    },
    write: (v) => {
      const [h, b] = pick(v, [[50, 20], [60, 15], [40, 25]]);
      return { goal: `Write a bolt called leveller. Work out how far the target's health is from ${h}, as a positive number. Hit with VENOM at that number plus ${b}, but never more than 70.`,
        start: sp('spell leveller: bolt {', '  ', '}'), solution: sp('spell leveller: bolt {', `  hit(VENOM, min(abs(hp(target) - ${h}) + ${b}, 70))`, '}'),
        cases: [one('a monster with 80 health', { hp: 80 }), one('a monster with 20 health', { hp: 20 }), one(`a monster with ${h} health`, { hp: h }), one('a monster with 200 health', { hp: 200, maxhp: 200 })], name: 'leveller', type: 'bolt', must: ['abs'] };
    },
    hint2: 'abs(hp(target) - N) is the distance from N and never negative. min(…, 70) caps it.',
    hint3: { text: 'A different problem: hit by the gap between your health and the monster\'s.', example: sp('spell balance: bolt {', '  let gap = abs(hp(self) - hp(target))', '  hit(VENOM, min(gap, 60))', '}') },
  },
  // 10 -----------------------------------------------------------------------------------------
  {
    id: 'logic', title: 'Curses and combined tests', idea: 'and, or and not join tests together; a curse is the cheap way to weaken.',
    teaches: ['curse', 'WEAKENED', 'resist', 'and', 'or', 'not'], unlocks: ['curse', 'WEAKENED', 'resist'], marks: ['curse', 'WEAKENED', 'resist', 'and', 'or', 'not'],
    text: [
      'and is true when both sides are true; or when at least one is; not flips true and false.',
      'A curse pays half the compute for statuses, and its hits land at half strength: a curse is for weakening, not for killing.',
      'WEAKENED makes a monster hit 30% softer for as many of its turns as you pay for.',
      'resist(target, FIRE) is 50 when the monster resists fire, -50 when it is weak to it, and 0 otherwise.',
    ],
    example: sp('spell hex: curse {', '  if not has(target, WEAKENED) and hp(target) > 40 {', '    afflict(WEAKENED, 3)', '  }', '  if resist(target, FIRE) > 0 { hit(FROST, 40) }', '  else { hit(FIRE, 40) }', '}'),
    demos: [one('a healthy RED monster (resists fire)', { color: RED }), one('a GREEN monster, weakened, 30 health', { color: GREEN, hp: 30, st: [WEAKENED] })],
    repair: (v) => {
      const cases = [one('a healthy monster, not weakened', {}), one('a healthy monster, already weakened', { st: [WEAKENED] }), one('a monster with 20 health, not weakened', { hp: 20 }), one('a RED monster (resists fire)', { color: RED }), one('a GREEN monster (weak to fire)', { color: GREEN })];
      const solution = sp('spell hex: curse {', '  if not has(target, WEAKENED) and hp(target) > 40 {', '    afflict(WEAKENED, 3)', '  }', '  if resist(target, FIRE) > 0 { hit(FROST, 40) }', '  else { hit(FIRE, 40) }', '}');
      const goal = 'Weaken for 3 turns only when the target is NOT already weakened AND has more than 40 health. Then hit: FROST at 40 if it resists FIRE, otherwise FIRE at 40.';
      return pick(v, [
        { goal: goal + ' It weakens when only one of the two things is true.', start: solution.replace(' and ', ' or '), solution, cases },
        { goal: goal + ' It weakens exactly the monsters that already are.', start: solution.replace('if not has', 'if has'), solution, cases },
        { goal: goal + ' The resist test points the wrong way.', start: solution.replace('resist(target, FIRE) > 0', 'resist(target, FIRE) < 0'), solution, cases },
      ]);
    },
    write: (v) => {
      const [t, a] = pick(v, [[4, 40], [3, 36], [4, 44]]);
      return { goal: `Write a curse called dread. If the target is not POISONED and not FROZEN: poison it for ${t} turns. Then hit: with FIRE at ${a} if the target resists VENOM (resist above 0), otherwise with VENOM at ${a}.`,
        start: sp('spell dread: curse {', '  ', '}'),
        solution: sp('spell dread: curse {', '  if not has(target, POISONED) and not has(target, FROZEN) {', `    afflict(POISONED, ${t})`, '  }', `  if resist(target, VENOM) > 0 { hit(FIRE, ${a}) }`, `  else { hit(VENOM, ${a}) }`, '}'),
        cases: [one('a grey dummy'), one('a GREEN monster (resists venom)', { color: GREEN }), one('a YELLOW monster (weak to venom)', { color: YELLOW }), one('a POISONED monster', { st: [POISONED] }), one('a FROZEN monster', { st: [FROZEN] })],
        name: 'dread', type: 'curse', must: ['not'], mustAny: ['and', 'or'] };
    },
    hint2: 'not has(target, POISONED) and not has(target, FROZEN) — both must be true. resist(target, VENOM) > 0 means "it resists".',
    hint3: { text: 'A different problem: weaken a monster that is burning or frozen.', example: sp('spell sap: curse {', '  if has(target, BURNING) or has(target, FROZEN) {', '    afflict(WEAKENED, 2)', '  }', '  hit(SHOCK, 30)', '}') },
  },
  // 11 -----------------------------------------------------------------------------------------
  {
    id: 'loops', title: 'Loops', idea: 'repeat and while run a block again and again.',
    teaches: ['repeat', 'while', 'turn', 'true', 'false'], unlocks: ['repeat', 'while', 'turn'], marks: ['repeat', 'while', 'turn'],
    text: [
      'repeat 3 { … } runs its block three times: here, hits of 10, 15 and 20.',
      'while test { … } repeats as long as the test stays true. Something inside must change, or it never ends — and a spell that never ends burns its whole budget and fizzles. while true { } is the shortest way to waste a rune.',
      'Loops are not free: every pass costs instructions, and power is charged on the running total. Three hits of 20 cost more than one hit of 60, never less.',
      'turn() says which of your turns this is, starting at 1. turn() % 3 == 1 is true on turns 1, 4, 7…',
    ],
    example: sp('spell volley: bolt {', '  let p = 10', '  repeat 3 {', '    hit(SHOCK, p)', '    p = p + 5', '  }', '}'),
    demos: [one('a grey training dummy')],
    repair: (v) => {
      const cases = [one('a training dummy')];
      const solution = sp('spell climb: bolt {', '  let p = 10', '  while p <= 20 {', '    hit(SHOCK, p)', '    p = p + 5', '  }', '}');
      const goal = 'This spell should hit with SHOCK three times: at 10, then 15, then 20.';
      return pick(v, [
        { goal: goal + ' It never stops, so it fizzles.', start: sp('spell climb: bolt {', '  let p = 10', '  while p <= 20 {', '    hit(SHOCK, p)', '  }', '}'), solution, cases },
        { goal: goal + ' It stops one hit early.', start: solution.replace('p <= 20', 'p < 20'), solution, cases },
        { goal: goal + ' It raises the power before the first hit.', start: sp('spell climb: bolt {', '  let p = 10', '  while p <= 20 {', '    p = p + 5', '    hit(SHOCK, p)', '  }', '}'), solution, cases },
      ]);
    },
    write: (v) => {
      const a = pick(v, [8, 7, 9]);
      return { goal: `Write a bolt called pepper. It hits with FROST at power ${a}, once for every tile between you and the target — but at most 4 times.`,
        start: sp('spell pepper: bolt {', '  ', '}'), solution: sp('spell pepper: bolt {', '  repeat min(dist(self, target), 4) {', `    hit(FROST, ${a})`, '  }', '}'),
        cases: [one('a monster 1 tile away', { dist: 1 }), one('a monster 3 tiles away', { dist: 3 }), one('a monster 6 tiles away', { dist: 6 })], name: 'pepper', type: 'bolt', mustAny: ['repeat', 'while'] };
    },
    hint2: 'repeat N { … } takes any number for N — even one you calculate, like min(dist(self, target), 4).',
    hint3: { text: 'A different problem: one hit per turn you have had, up to 3.', example: sp('spell drumroll: bolt {', '  let n = turn()', '  if n > 3 { n = 3 }', '  repeat n { hit(FIRE, 12) }', '}') },
  },
  // 12 -----------------------------------------------------------------------------------------
  {
    id: 'burst', title: 'Many at once', idea: 'A burst hits every monster in a square; each runs a block once per monster.',
    teaches: ['burst', 'each', 'count'], unlocks: ['burst', 'each', 'count'], marks: ['burst', 'each', 'count'],
    text: [
      'A burst hits everything in a 3×3 square, up to 5 tiles away.',
      'each { … } runs its block once per monster in the blast. Inside it, target is that monster, nearest first.',
      'The most expensive monster is paid in full and every other one at half price — still, the same power on more monsters costs more. count() says how many the blast will reach, so the spell can spread its power.',
      'Plan for 2, catch 3 without checking, and the rune fizzles.',
    ],
    example: sp('spell storm: burst {', '  let p = 60', '  if count() == 2 { p = 42 }', '  if count() > 2 { p = 26 }', '  if count() > 4 { p = 14 }', '  each {', '    hit(SHOCK, p)', '  }', '}'),
    demos: [many('1 monster in the blast', crowd(1)), many('3 monsters in the blast', crowd(3))],
    repair: (v) => {
      const cases = counts([1, 2, 3, 4, 5, 6]);
      const solution = sp('spell storm: burst {', '  let p = 60', '  if count() == 2 { p = 42 }', '  if count() > 2 { p = 26 }', '  if count() > 4 { p = 14 }', '  each {', '    hit(SHOCK, p)', '  }', '}');
      const goal = 'This burst must never fizzle: SHOCK at 60 for one monster, 42 each for two, 26 each for three or four, 14 each for five or six.';
      return pick(v, [
        { goal: goal + ' It has no plan for big groups.', start: sp('spell storm: burst {', '  let p = 60', '  if count() == 2 { p = 42 }', '  each {', '    hit(SHOCK, p)', '  }', '}'), solution, cases },
        { goal: goal + ' Only the nearest monster is being hit.', start: sp('spell storm: burst {', '  let p = 60', '  if count() == 2 { p = 42 }', '  if count() > 2 { p = 26 }', '  if count() > 4 { p = 14 }', '  hit(SHOCK, p)', '}'), solution, cases },
        { goal: goal + ' One of the group sizes is tested wrongly.', start: solution.replace('count() > 2 { p = 26 }', 'count() > 3 { p = 26 }'), solution, cases },
      ]);
    },
    write: (v) => {
      const [a, b] = pick(v, [[30, 18], [28, 16], [32, 20]]);
      return { goal: `Write a burst called wildfire. For every monster in the blast: GREEN ones are hit with FIRE at ${a}, all others with FIRE at ${b}. (It is tested on up to 3 monsters.)`,
        start: sp('spell wildfire: burst {', '  ', '}'),
        solution: sp('spell wildfire: burst {', '  each {', `    if color(target) == GREEN { hit(FIRE, ${a}) }`, `    else { hit(FIRE, ${b}) }`, '  }', '}'),
        cases: [many('one GREEN monster', [{ color: GREEN }]), many('a RED and a GREEN monster', [{ color: RED }, { color: GREEN }]), many('two GREEN monsters and a BLUE one', [{ color: GREEN }, { color: GREEN }, { color: BLUE }])],
        name: 'wildfire', type: 'burst', must: ['each'] };
    },
    hint2: 'Inside each { … }, target is the monster being hit — so the if color(target) == GREEN … else … goes inside the each block.',
    hint3: { text: 'A different problem: finish the weak ones, tap the rest.', example: sp('spell cull: burst {', '  each {', '    if hp(target) < 30 { hit(SHOCK, 40) }', '    else { hit(SHOCK, 15) }', '  }', '}') },
  },
  // 13 -----------------------------------------------------------------------------------------
  {
    id: 'bind', title: 'Capture', idea: 'A bind spell captures a monster that is at a quarter of its health or less.',
    teaches: ['bind', 'capture'], unlocks: ['bind', 'capture'], marks: ['bind', 'capture'],
    text: [
      'A bind spell cannot hit. It captures and afflicts, from up to 3 tiles away.',
      'capture() only works on a monster at a quarter of its health or less: hp × 4 <= maxhp. Above that it fails and the rune is wasted — so test first.',
      'A captured monster counts as beaten and gives three hides instead of one. Your first capture of each kind also gives an empty rune.',
      'capture() costs 60 compute, so there is room to do something useful on the other road.',
    ],
    example: sp('spell snare: bind {', '  if hp(target) * 4 <= maxhp(target) {', '    capture()', '  }', '  else {', '    afflict(FROZEN, 2)', '  }', '}'),
    demos: [one('a monster at 20 of 100 health', { hp: 20 }), one('a monster at 80 of 100 health', { hp: 80 })],
    repair: (v) => {
      const cases = [one('a monster at 20 of 100 health', { hp: 20 }), one('a monster at 80 of 100 health', { hp: 80 }), one('a monster at 30 of 120 health', { hp: 30, maxhp: 120 })];
      const solution = sp('spell snare: bind {', '  if hp(target) * 4 <= maxhp(target) {', '    capture()', '  }', '  else {', '    afflict(FROZEN, 2)', '  }', '}');
      const goal = 'At a quarter of its health or less: capture the target. Otherwise: freeze it for 2 turns.';
      return pick(v, [
        { goal: goal + ' The test points the wrong way.', start: solution.replace('<= maxhp', '> maxhp'), solution, cases },
        { goal: goal + ' It freezes even the monsters it captures.', start: sp('spell snare: bind {', '  if hp(target) * 4 <= maxhp(target) {', '    capture()', '  }', '  afflict(FROZEN, 2)', '}'), solution, cases },
        { goal: goal + ' It compares the health with itself.', start: solution.replace('<= maxhp(target)', '<= hp(target)'), solution, cases },
      ]);
    },
    write: (v) => {
      const t = pick(v, [2, 3, 2]);
      return { goal: `Write a bind called net. If the target is at a quarter of its health or less: capture it. Otherwise, if it is not FROZEN: freeze it for ${t} turns. Otherwise: weaken it for 2 turns.`,
        start: sp('spell net: bind {', '  ', '}'),
        solution: sp('spell net: bind {', '  if hp(target) * 4 <= maxhp(target) {', '    capture()', '    stop', '  }', `  if not has(target, FROZEN) { afflict(FROZEN, ${t}) }`, '  else { afflict(WEAKENED, 2) }', '}'),
        cases: [one('a monster at 25 of 100 health', { hp: 25 }), one('a healthy monster', {}), one('a healthy FROZEN monster', { st: [FROZEN] }), one('a FROZEN monster at 10 of 100 health', { hp: 10, st: [FROZEN] })],
        name: 'net', type: 'bind', must: ['capture'] };
    },
    hint2: 'capture() has empty brackets. After it, stop ends the spell so the other roads are not taken; or chain them: else if … { … } else { … }.',
    hint3: { text: 'A different problem: weaken first, capture later.', example: sp('spell leash: bind {', '  if hp(target) * 4 > maxhp(target) {', '    afflict(WEAKENED, 2)', '    stop', '  }', '  capture()', '}') },
  },
  // 14 -----------------------------------------------------------------------------------------
  {
    id: 'beam', title: 'Lines', idea: 'A beam hits every monster on a straight line of 6 tiles.',
    teaches: ['beam', 'LIGHT'], unlocks: ['beam', 'LIGHT'], marks: ['beam', 'LIGHT'],
    text: [
      'A beam is a straight line of 6 tiles from you through the tile you click. It hits every monster on the line.',
      'Like a burst it uses each and count(): the more monsters on the line, the thinner the power must be spread.',
      'LIGHT is a new element: black monsters are weak to it, white ones resist it.',
      'Where you stand decides how many monsters line up. Moving first is often worth more than power.',
    ],
    example: sp('spell sunlance: beam {', '  let p = 58', '  if count() > 1 { p = 40 }', '  if count() > 2 { p = 26 }', '  if count() > 4 { p = 16 }', '  each { hit(LIGHT, p) }', '}'),
    demos: [many('1 monster on the line', crowd(1)), many('3 monsters on the line', crowd(3))],
    repair: (v) => {
      const cases = counts([1, 2, 3, 4, 5, 6]);
      const solution = sp('spell sunlance: beam {', '  let p = 58', '  if count() > 1 { p = 40 }', '  if count() > 2 { p = 26 }', '  if count() > 4 { p = 16 }', '  each { hit(LIGHT, p) }', '}');
      const goal = 'This beam must never fizzle: LIGHT at 58 for one monster, 40 each for two, 26 each for three or four, 16 each for five or six.';
      return pick(v, [
        { goal: goal + ' Only the nearest monster is being hit.', start: solution.replace('each { hit(LIGHT, p) }', 'hit(LIGHT, p)'), solution, cases },
        { goal: goal + ' It never looks at how many monsters are on the line.', start: sp('spell sunlance: beam {', '  let p = 58', '  each { hit(LIGHT, p) }', '}'), solution, cases },
        { goal: goal + ' One of the group sizes is tested wrongly.', start: solution.replace('count() > 1 { p = 40 }', 'count() > 2 { p = 40 }').replace('count() > 2 { p = 26 }', 'count() > 3 { p = 26 }'), solution, cases },
      ]);
    },
    write: (v) => {
      const [a, b, c] = pick(v, [[60, 30, 20], [56, 28, 18], [62, 32, 22]]);
      return { goal: `Write a beam called prism. If only one monster is on the line: hit it with LIGHT at ${a}. Otherwise hit each monster: BLACK ones with LIGHT at ${b}, all others with LIGHT at ${c}. (It is tested on up to 3 monsters.)`,
        start: sp('spell prism: beam {', '  ', '}'),
        solution: sp('spell prism: beam {', '  if count() == 1 {', `    hit(LIGHT, ${a})`, '    stop', '  }', '  each {', `    if color(target) == BLACK { hit(LIGHT, ${b}) }`, `    else { hit(LIGHT, ${c}) }`, '  }', '}'),
        cases: [many('one grey monster', [{}]), many('one BLACK monster', [{ color: BLACK }]), many('a BLACK and a RED monster', [{ color: BLACK }, { color: RED }]), many('a RED monster and two BLACK ones', [{ color: RED }, { color: BLACK }, { color: BLACK }])],
        name: 'prism', type: 'beam', must: ['each', 'count'] };
    },
    hint2: 'Handle the single monster first: if count() == 1 { … stop }. After that, an each block with the colour test inside.',
    hint3: { text: 'A different problem: a beam that burns the first monster hardest.', example: sp('spell spear: beam {', '  let p = 44', '  each {', '    hit(LIGHT, p)', '    p = 12', '  }', '}') },
  },
  // 15 -----------------------------------------------------------------------------------------
  {
    id: 'field', title: 'Zones', idea: 'A field stays on the ground and burns whoever stands in it, up to three times.',
    teaches: ['field', 'SHADOW'], unlocks: ['field', 'SHADOW'], marks: ['field', 'SHADOW'],
    text: [
      'A field is a 3×3 zone that stays on the ground. It burns each monster when you cast it, and again at the start of that monster\'s next turns while it stands there — at most 3 times in all, each at half strength.',
      'So on a monster that stays put, one field rune does one and a half times a bolt. On a monster that walks out, half.',
      'Fields suit slow monsters and tight groups. Yellow monsters are weak to fields.',
      'SHADOW is the last element: white monsters are weak to it, black ones resist it.',
    ],
    example: sp('spell ash_garden: field {', '  let p = 58', '  if count() > 1 { p = 38 }', '  if count() > 2 { p = 24 }', '  if count() > 4 { p = 14 }', '  each { hit(FIRE, p) }', '}'),
    demos: [many('1 monster in the zone', crowd(1)), many('4 monsters in the zone', crowd(4))],
    repair: (v) => {
      const cases = counts([1, 2, 3, 4, 5, 6]);
      const solution = sp('spell ash_garden: field {', '  let p = 58', '  if count() > 1 { p = 38 }', '  if count() > 2 { p = 24 }', '  if count() > 4 { p = 14 }', '  each { hit(FIRE, p) }', '}');
      const goal = 'This field must never fizzle: FIRE at 58 for one monster, 38 each for two, 24 each for three or four, 14 each for five or six.';
      return pick(v, [
        { goal: goal + ' It has no plan for more than two.', start: sp('spell ash_garden: field {', '  let p = 58', '  if count() > 1 { p = 38 }', '  each { hit(FIRE, p) }', '}'), solution, cases },
        { goal: goal + ' Only the nearest monster is being hit.', start: solution.replace('each { hit(FIRE, p) }', 'hit(FIRE, p)'), solution, cases },
        { goal: goal + ' The tests come in an order that undoes the earlier ones.', start: sp('spell ash_garden: field {', '  let p = 58', '  if count() > 4 { p = 14 }', '  if count() > 2 { p = 24 }', '  if count() > 1 { p = 38 }', '  each { hit(FIRE, p) }', '}'), solution, cases },
      ]);
    },
    write: (v) => {
      const [a, b, c, d] = pick(v, [[50, 34, 20, 8], [48, 32, 18, 8], [52, 36, 20, 6]]);
      return { goal: `Write a field called gloom. The power is ${a} for one monster, ${b} for two, ${c} for three. Hit each monster with SHADOW at that power — WHITE monsters take ${d} more. (It is tested on up to 3 monsters.)`,
        start: sp('spell gloom: field {', '  ', '}'),
        solution: sp('spell gloom: field {', `  let p = ${a}`, `  if count() == 2 { p = ${b} }`, `  if count() > 2 { p = ${c} }`, '  each {', `    if color(target) == WHITE { hit(SHADOW, p + ${d}) }`, '    else { hit(SHADOW, p) }', '  }', '}'),
        cases: [many('one grey monster', [{}]), many('one WHITE monster', [{ color: WHITE }]), many('a WHITE and a BLACK monster', [{ color: WHITE }, { color: BLACK }]), many('three WHITE monsters', [{ color: WHITE }, { color: WHITE }, { color: WHITE }])],
        name: 'gloom', type: 'field', must: ['each', 'count'] };
    },
    hint2: 'Set p from count() first. Then each { … } with if color(target) == WHITE inside; p + N is a perfectly good power.',
    hint3: { text: 'A different problem: a field that is harder on healthy monsters.', example: sp('spell mire: field {', '  each {', '    if hp(target) * 2 > maxhp(target) { hit(VENOM, 30) }', '    else { hit(VENOM, 16) }', '  }', '}') },
  },
  // 16 -----------------------------------------------------------------------------------------
  {
    id: 'chance', title: 'Push and chance', idea: 'shove moves a monster away; rand rolls a seeded die.',
    teaches: ['shove', 'rand'], unlocks: ['shove', 'rand'], marks: ['shove', 'rand'],
    text: [
      'shove(n) pushes the target 1 to 3 tiles straight away from you. A monster that must walk back loses time; a strike monster that cannot reach you cannot hurt you.',
      'rand(n) gives a number from 0 to n-1. rand(3) == 0 is true one time in three.',
      'The roll comes from the fight\'s seed, so replaying a fight gives the same rolls. You cannot know them in advance: make sure the spell can pay for its lucky case too.',
      'rand(0) is not a number at all: the spell fizzles.',
    ],
    example: sp('spell gambit: bolt {', '  hit(SHOCK, 30)', '  if rand(3) == 0 { hit(SHOCK, 25) }', '  if dist(self, target) <= 2 { shove(2) }', '}'),
    demos: [one('a lucky roll, monster 1 tile away', { dist: 1 }, { rand: [0] }), one('an unlucky roll, monster 5 tiles away', { dist: 5 }, { rand: [2] })],
    repair: (v) => {
      const cases = [one('a lucky roll (0), monster 1 tile away', { dist: 1 }, { rand: [0] }), one('a roll of 1, monster 2 tiles away', { dist: 2 }, { rand: [1] }), one('a roll of 2, monster 5 tiles away', { dist: 5 }, { rand: [2] }), one('a lucky roll (0), monster 4 tiles away', { dist: 4 }, { rand: [0] })];
      const solution = sp('spell gambit: bolt {', '  hit(SHOCK, 30)', '  if rand(3) == 0 { hit(SHOCK, 25) }', '  if dist(self, target) <= 2 { shove(2) }', '}');
      const goal = 'Hit with SHOCK at 30. One time in three, hit with SHOCK at 25 as well. If the target is 2 tiles away or closer, shove it 2 tiles.';
      return pick(v, [
        { goal: goal + ' The die it rolls has no sides.', start: solution.replace('rand(3) == 0', 'rand(0) == 0'), solution, cases },
        { goal: goal + ' The lucky case can never happen.', start: solution.replace('rand(3) == 0', 'rand(3) == 3'), solution, cases },
        { goal: goal + ' It shoves the far monsters instead of the near ones.', start: solution.replace('<= 2', '> 2'), solution, cases },
      ]);
    },
    write: (v) => {
      const [a, b] = pick(v, [[30, 20], [28, 22], [32, 18]]);
      return { goal: `Write a bolt called coin_flip. Hit with FIRE at ${a}. One time in two — when rand(2) is 0 — hit with FIRE at ${b} as well. If the target stands right next to you (1 tile), shove it 3 tiles.`,
        start: sp('spell coin_flip: bolt {', '  ', '}'),
        solution: sp('spell coin_flip: bolt {', `  hit(FIRE, ${a})`, `  if rand(2) == 0 { hit(FIRE, ${b}) }`, '  if dist(self, target) == 1 { shove(3) }', '}'),
        cases: [one('a roll of 0, monster 1 tile away', { dist: 1 }, { rand: [0] }), one('a roll of 1, monster 1 tile away', { dist: 1 }, { rand: [1] }), one('a roll of 0, monster 4 tiles away', { dist: 4 }, { rand: [0] }), one('a roll of 1, monster 3 tiles away', { dist: 3 }, { rand: [1] })],
        name: 'coin_flip', type: 'bolt', must: ['rand', 'shove'] };
    },
    hint2: 'rand(2) == 0 is the coin. shove(3) pushes 3 tiles; the test for "right next to you" is dist(self, target) == 1.',
    hint3: { text: 'A different problem: a one-in-four freeze, and a push for anything close.', example: sp('spell jolt: bolt {', '  hit(SHOCK, 34)', '  if rand(4) == 0 { afflict(FROZEN, 1) }', '  if dist(self, target) < 3 { shove(1) }', '}') },
  },
  // 17 -----------------------------------------------------------------------------------------
  {
    id: 'reading', title: 'Reading the fight', idea: 'speed and mana let a spell react to who is fast and what you have left.',
    teaches: ['BLINDED', 'mana', 'speed'], unlocks: ['BLINDED', 'mana', 'speed'], marks: ['BLINDED', 'mana', 'speed'],
    text: [
      'speed(unit) is how fast a unit\'s bar drains: yours is 100, a bat\'s 140, a slug\'s 70. FROZEN doubles a monster\'s wait — worth most on fast monsters.',
      'BLINDED makes a monster miss half its attacks.',
      'mana(self) is the mana your staff runs on. A rune can check it: when the staff is nearly dry, the rune can do the hitting instead.',
      'A curse pays half for statuses: two turns of BLINDED cost 12 here instead of 24.',
    ],
    example: sp('spell eclipse: curse {', '  if speed(target) > speed(self) {', '    afflict(FROZEN, 2)', '  }', '  else {', '    afflict(BLINDED, 2)', '  }', '  if mana(self) < 50 { hit(LIGHT, 20) }', '}'),
    demos: [one('a fast monster (speed 140), your mana full', { speed: 140 }), one('a slow monster (speed 70), your mana at 30', { speed: 70 }, { self: { mana: 30 } })],
    repair: (v) => {
      const cases = [one('a fast monster (speed 140), mana full', { speed: 140 }), one('a slow monster (speed 70), mana full', { speed: 70 }), one('a slow monster, your mana at 30', { speed: 70 }, { self: { mana: 30 } }), one('a monster as fast as you, mana at 49', { speed: 100 }, { self: { mana: 49 } })];
      const solution = sp('spell eclipse: curse {', '  if speed(target) > speed(self) {', '    afflict(FROZEN, 2)', '  }', '  else {', '    afflict(BLINDED, 2)', '  }', '  if mana(self) < 50 { hit(LIGHT, 20) }', '}');
      const goal = 'If the target is faster than you: freeze it for 2 turns. Otherwise: blind it for 2 turns. If your mana is under 50, also hit with LIGHT at 20.';
      return pick(v, [
        { goal: goal + ' It freezes the slow ones.', start: solution.replace('speed(target) > speed(self)', 'speed(target) < speed(self)'), solution, cases },
        { goal: goal + ' It asks the monster for its mana instead of you.', start: solution.replace('mana(self)', 'mana(target)'), solution, cases },
        { goal: goal + ' The two statuses are swapped.', start: solution.replace('afflict(FROZEN, 2)', 'afflict(XX, 2)').replace('afflict(BLINDED, 2)', 'afflict(FROZEN, 2)').replace('afflict(XX, 2)', 'afflict(BLINDED, 2)'), solution, cases },
      ]);
    },
    write: (v) => {
      const [t, m, a] = pick(v, [[2, 50, 20], [2, 40, 24], [3, 60, 18]]);
      return { goal: `Write a curse called blackout. If the target is faster than you: blind it for ${t} turns. Otherwise: weaken it for ${t} turns. If your mana is under ${m}, also hit with LIGHT at ${a}.`,
        start: sp('spell blackout: curse {', '  ', '}'),
        solution: sp('spell blackout: curse {', `  if speed(target) > speed(self) { afflict(BLINDED, ${t}) }`, `  else { afflict(WEAKENED, ${t}) }`, `  if mana(self) < ${m} { hit(LIGHT, ${a}) }`, '}'),
        cases: [one('a fast monster (speed 140), mana full', { speed: 140 }), one('a slow monster (speed 70), mana full', { speed: 70 }), one(`a fast monster, your mana at ${m - 1}`, { speed: 150 }, { self: { mana: m - 1 } }), one(`a monster as fast as you, your mana at ${m}`, { speed: 100 }, { self: { mana: m } })],
        name: 'blackout', type: 'curse', must: ['speed', 'mana'] };
    },
    hint2: 'speed(target) > speed(self) asks "is it faster than me?". mana(self) < N asks about your own mana.',
    hint3: { text: 'A different problem: only spend a big hit when the staff cannot help.', example: sp('spell reserve: bolt {', '  if mana(self) > 60 { hit(LIGHT, 20) }', '  else { hit(LIGHT, 60) }', '}') },
  },
  // 18 -----------------------------------------------------------------------------------------
  {
    id: 'stun', title: 'The stun', idea: 'STUNNED costs a monster its next turn — at most one turn in three.',
    teaches: ['STUNNED'], unlocks: ['STUNNED'], marks: ['STUNNED'],
    text: [
      'A STUNNED monster loses its next turn. It is the dearest status: 40 compute a turn.',
      'After losing a turn, a monster cannot be stunned again for its next 2 turns — so it never loses more than one turn in three. Stunning it sooner is wasted compute.',
      'turn() % 3 == 1 is true on your turns 1, 4, 7…: one way to stun only when it can work.',
      'Slow, hard-hitting monsters lose the most from a stun.',
    ],
    example: sp('spell gavel: bolt {', '  if turn() % 3 == 1 and not has(target, STUNNED) {', '    afflict(STUNNED, 1)', '    hit(SHOCK, 20)', '  }', '  else {', '    hit(SHOCK, 50)', '  }', '}'),
    demos: [one('your turn 1', {}, { turn: 1 }), one('your turn 2', {}, { turn: 2 })],
    repair: (v) => {
      const cases = [one('your turn 1', {}, { turn: 1 }), one('your turn 2', {}, { turn: 2 }), one('your turn 3', {}, { turn: 3 }), one('your turn 4', {}, { turn: 4 }), one('your turn 4, target already stunned', { st: [STUNNED] }, { turn: 4 })];
      const solution = sp('spell gavel: bolt {', '  if turn() % 3 == 1 and not has(target, STUNNED) {', '    afflict(STUNNED, 1)', '    hit(SHOCK, 20)', '  }', '  else {', '    hit(SHOCK, 50)', '  }', '}');
      const goal = 'On your turns 1, 4, 7… and only if the target is not stunned already: stun it for 1 turn and hit with SHOCK at 20. Every other time: hit with SHOCK at 50.';
      return pick(v, [
        { goal: goal + ' It stuns on turns 3, 6, 9 instead.', start: solution.replace('turn() % 3 == 1', 'turn() % 3 == 0'), solution, cases },
        { goal: goal + ' It divides where it should take the remainder.', start: solution.replace('turn() % 3 == 1', 'turn() / 3 == 1'), solution, cases },
        { goal: goal + ' It stuns monsters that are stunned already.', start: solution.replace(' and not has(target, STUNNED)', ''), solution, cases },
      ]);
    },
    write: (v) => {
      const [a, b, c] = pick(v, [[20, 40, 15], [18, 42, 12], [22, 38, 16]]);
      return { goal: `Write a bolt called verdict. On your turns 1, 4, 7… (turn() % 3 == 1): stun the target for 1 turn and hit with SHOCK at ${a}. On every other turn: hit with SHOCK at ${b}, and at ${c} more if the target is STUNNED right now.`,
        start: sp('spell verdict: bolt {', '  ', '}'),
        solution: sp('spell verdict: bolt {', '  if turn() % 3 == 1 {', '    afflict(STUNNED, 1)', `    hit(SHOCK, ${a})`, '    stop', '  }', `  let p = ${b}`, `  if has(target, STUNNED) { p = p + ${c} }`, '  hit(SHOCK, p)', '}'),
        cases: [one('your turn 1', {}, { turn: 1 }), one('your turn 2, target stunned', { st: [STUNNED] }, { turn: 2 }), one('your turn 3, target not stunned', {}, { turn: 3 }), one('your turn 4', {}, { turn: 4 })],
        name: 'verdict', type: 'bolt', must: ['STUNNED', 'turn'] };
    },
    hint2: 'afflict(STUNNED, 1) on the turns where turn() % 3 == 1. On the other turns, has(target, STUNNED) tells you whether to add the extra power.',
    hint3: { text: 'A different problem: stun the slow ones on your first turn only.', example: sp('spell opener: bolt {', '  if turn() == 1 and speed(target) < 100 {', '    afflict(STUNNED, 1)', '  }', '  hit(SHOCK, 30)', '}') },
  },
  // 19 -----------------------------------------------------------------------------------------
  {
    id: 'shield', title: 'Shields', idea: 'shield(power, turns) makes every hit on you smaller; def and level tell you how tough a unit is.',
    teaches: ['shield', 'def', 'level'], unlocks: ['shield', 'def', 'level'], marks: ['shield', 'def', 'level'],
    text: [
      'shield(power, turns) goes on you, whoever the spell is aimed at. Until the start of your turn that many turns from now, every hit on you is power smaller — never below 1.',
      'It is paid like a hit of twice its power, once for every turn, because it takes something off every hit from every monster: shield(10, 2) costs what power 20 costs (28), twice — 56 compute, plus 10 for the effect. Only runes shield, never the staff. A stronger shield replaces a weaker one; two never add up.',
      'def(unit) is a unit\'s flat defence: its armour plus any shield. Every hit on it is that much smaller, so a big hit loses less of itself to armour than many small ones.',
      'level(unit) is a unit\'s level. Your level already makes your hits stronger on its own — you never write it into power — but a spell can still ask about it.',
    ],
    example: sp('spell bulwark: bolt {', '  if hp(self) < 40 { shield(8, 2) }', '  let p = 20 + def(target)', '  if level(target) > level(self) { p = p + 10 }', '  hit(FROST, p)', '}'),
    demos: [
      one('a level 3 monster with defence 5, your health 30', { def: 5, level: 3 }, { self: { hp: 30 } }),
      one('a level 1 monster with no defence, your health full', { def: 0, level: 1 }),
    ],
    repair: (v) => {
      const cases = [
        one('your health 30, monster defence 5, level 3', { def: 5, level: 3 }, { self: { hp: 30 } }),
        one('your health full, monster defence 0, level 1', { def: 0, level: 1 }),
        one('your health 40, monster defence 2, level 1', { def: 2, level: 1 }, { self: { hp: 40 } }),
        one('your health 39, you level 4, monster level 4', { def: 0, level: 4 }, { self: { hp: 39, level: 4 } }),
      ];
      const solution = sp('spell bulwark: bolt {', '  if hp(self) < 40 { shield(8, 2) }', '  let p = 20 + def(target)', '  if level(target) > level(self) { p = p + 10 }', '  hit(FROST, p)', '}');
      const goal = 'If your health is under 40: shield yourself, 8 for 2 turns. Hit with FROST at 20 plus the target\'s defence, and 10 more if the target\'s level is higher than yours.';
      return pick(v, [
        { goal: goal + ' It shields when you are healthy instead.', start: solution.replace('hp(self) < 40', 'hp(self) > 40'), solution, cases },
        { goal: goal + ' It adds your own defence instead of the target\'s.', start: solution.replace('def(target)', 'def(self)'), solution, cases },
        { goal: goal + ' The shield holds for 1 turn instead of 2.', start: solution.replace('shield(8, 2)', 'shield(8, 1)'), solution, cases },
      ]);
    },
    write: (v) => {
      const [h, s, a] = pick(v, [[50, 10, 25], [40, 12, 20], [60, 8, 30]]);
      return { goal: `Write a bolt called rampart. If your health is under ${h}: shield yourself, ${s} for 2 turns. Then hit with FIRE at ${a} plus the target's defence.`,
        start: sp('spell rampart: bolt {', '  ', '}'),
        solution: sp('spell rampart: bolt {', `  if hp(self) < ${h} { shield(${s}, 2) }`, `  hit(FIRE, ${a} + def(target))`, '}'),
        cases: [
          one(`your health ${h - 1}, monster defence 4`, { def: 4 }, { self: { hp: h - 1 } }),
          one(`your health ${h}, monster defence 4`, { def: 4 }, { self: { hp: h } }),
          one('your health full, monster defence 0', { def: 0 }),
          one('your health 10, monster defence 9', { def: 9 }, { self: { hp: 10 } }),
        ],
        name: 'rampart', type: 'bolt', must: ['shield', 'def'] };
    },
    hint2: 'shield(power, turns) inside an if that asks hp(self) < N. def(target) is a number: add it to the power.',
    hint3: { text: 'A different problem: only shield when the monster is close enough to bite.', example: sp('spell brace: bolt {', '  if dist(self, target) <= 1 { shield(6, 1) }', '  hit(SHOCK, 30)', '}') },
  },
  // 20 -----------------------------------------------------------------------------------------
  {
    id: 'summon', title: 'Familiars', idea: 'summon(ELEMENT, power) calls a familiar that fights beside you for 3 turns.',
    teaches: ['summon', 'familiar'], unlocks: ['summon', 'familiar'], marks: ['summon'],
    text: [
      'summon(ELEMENT, power) calls a familiar onto a free tile beside you, whoever the spell is aimed at. On each of its own turns it walks towards the nearest monster and bolts it with that element and power. After 3 bolts it fades.',
      'It costs 20, plus the power\'s price once for each of the 3 bolts: summon(FIRE, 10) costs 20 + 12 × 3 = 56, plus 10 for the effect. Nothing comes back early — you pay now for damage later.',
      'Monsters go for the nearest one of you, and that can be the familiar: it has 10 + 2 × power health. Calling a new familiar sends your old one away; only runes can summon, never the staff.',
      'Give it a mind of its own: write spell imp: familiar { … } and load it in the spellbook. Your familiars then run it on each turn instead of the plain bolt, aimed at the monster they walked to, with the compute of one bolt of the summon\'s power, plus 20.',
    ],
    example: sp('spell sprite: bolt {', '  if hp(target) > 60 { summon(SHOCK, 12) }', '  hit(SHOCK, 30)', '}'),
    demos: [one('a monster with 90 health', { hp: 90 }), one('a monster with 40 health', { hp: 40 })],
    repair: (v) => {
      const cases = [one('a monster with 90 health', { hp: 90 }), one('a monster with 61 health', { hp: 61 }), one('a monster with 60 health', { hp: 60 }), one('a monster with 20 health', { hp: 20 })];
      const solution = sp('spell sprite: bolt {', '  if hp(target) > 60 { summon(SHOCK, 12) }', '  hit(SHOCK, 30)', '}');
      const goal = 'If the target has more than 60 health: summon a SHOCK familiar of power 12. Always hit with SHOCK at 30.';
      return pick(v, [
        { goal: goal + ' It summons for the weak ones instead.', start: solution.replace('hp(target) > 60', 'hp(target) < 60'), solution, cases },
        { goal: goal + ' The familiar is the wrong element.', start: solution.replace('summon(SHOCK, 12)', 'summon(FROST, 12)'), solution, cases },
        { goal: goal + ' The familiar is too strong to pay for.', start: solution.replace('summon(SHOCK, 12)', 'summon(SHOCK, 40)'), solution, cases },
      ]);
    },
    write: (v) => {
      const [hh, p, a] = pick(v, [[70, 10, 30], [80, 12, 25], [50, 8, 35]]);
      return { goal: `Write a bolt called kindle. If the target has more than ${hh} health: summon a FIRE familiar of power ${p}. Always hit with FIRE at ${a}.`,
        start: sp('spell kindle: bolt {', '  ', '}'),
        solution: sp('spell kindle: bolt {', `  if hp(target) > ${hh} { summon(FIRE, ${p}) }`, `  hit(FIRE, ${a})`, '}'),
        cases: [one(`a monster with ${hh + 1} health`, { hp: hh + 1 }), one(`a monster with ${hh} health`, { hp: hh }), one('a monster with 150 health', { hp: 150 }), one('a monster with 10 health', { hp: 10 })],
        name: 'kindle', type: 'bolt', must: ['summon'] };
    },
    hint2: 'summon(FIRE, power) inside an if that asks hp(target) > N; the hit comes after the if, so it always happens.',
    hint3: { text: 'A different problem: call a familiar only on your first turn.', example: sp('spell herald: bolt {', '  if turn() == 1 { summon(LIGHT, 10) }', '  hit(LIGHT, 25)', '}') },
  },
];

export function lessonById(id: string): Lesson | undefined { return LESSONS.find((l) => l.id === id); }
export const LESSON_IDS: string[] = LESSONS.map((l) => l.id);
