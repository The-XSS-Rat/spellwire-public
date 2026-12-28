// The metered VM. Every instruction costs compute; a spell that cannot pay fizzles and does nothing.
import { OP } from './compiler.ts';
import type { Program } from './compiler.ts';
import {
  FN_DIST, FN_HP, FN_MAXHP, FN_MANA, FN_SPEED, FN_HAS, FN_RESIST, FN_COLOR, FN_MIN, FN_MAX, FN_ABS, FN_TURN, FN_RAND, FN_COUNT, FN_INPUT, FN_LEVEL, FN_DEF,
  FUNCTIONS,
} from './words.ts';
import { EFFECT_COST, STATUS_COST, SHOVE_COST, CAPTURE_COST, MAX_POWER, totalPowerCost, shieldCost, summonCost, idiv } from './costs.ts';

/** What a spell may ask about the fight. Units are plain integer ids. */
export interface VmHost {
  dist(a: number, b: number): number;
  hp(u: number): number;
  maxhp(u: number): number;
  mana(u: number): number;
  speed(u: number): number;
  has(u: number, status: number): boolean;
  resist(u: number, element: number): number;
  color(u: number): number;
  level(u: number): number;
  /** Flat defence: armour and any shield. */
  def(u: number): number;
  turn(): number;
  rand(n: number): number;
}

export interface Effect {
  k: 'hit' | 'afflict' | 'shove' | 'capture' | 'shield' | 'summon';
  target: number; // shield, summon: always the caster
  a: number; // hit: element, afflict: status, shove: tiles, shield: power, summon: element
  b: number; // hit: power,   afflict: turns,                shield: turns, summon: power
}

export type Fizzle = 'budget' | 'overflow' | 'divzero' | 'badarg';

export interface VmResult {
  ok: boolean;
  /** Compute spent. Always exactly the budget when the spell fizzled. */
  used: number;
  fizzle: Fizzle | null;
  effects: Effect[];
  give: number | null;
  steps: number;
}

/** One instruction as it ran, for the step-through debugger. */
export interface TraceStep {
  pc: number;         // instruction index
  line: number;       // source line
  op: number;
  arg: number;
  used: number;       // compute spent so far, this instruction included
  stack: number[];
  slots: number[];
  effects: number;    // effects queued so far
  fizzle: Fizzle | null;
}

export interface VmCtx {
  budget: number;
  self: number;
  /** Units the spell reaches, nearest first. The first one is `target` outside an `each`. */
  targets: number[];
  host: VmHost;
  inputs?: number[];
  /** Curse spells pay half for statuses. */
  halfStatus?: boolean;
  /** When given, the source lines that ran are appended here in order (for lessons). */
  ran?: number[];
  /** When given, called after every instruction with the state it left (the debugger). Costs nothing when absent. */
  trace?: (s: TraceStep) => void;
}

const MAX = 2147483647, MIN = -2147483648;
const EXTRA: number[] = [];
for (const f of Object.values(FUNCTIONS)) if (f.ret !== null) EXTRA[f.id] = f.extra;

export const NULL_HOST: VmHost = {
  dist: () => 0, hp: () => 0, maxhp: () => 0, mana: () => 0, speed: () => 0,
  has: () => false, resist: () => 0, color: () => -1, level: () => 1, def: () => 0, turn: () => 1, rand: () => 0,
};

export function run(prog: Program, ctx: VmCtx): VmResult {
  const code = prog.code;
  const slots: number[] = [];
  for (let i = 0; i < prog.nslots; i++) slots.push(0);
  const stack: number[] = [];
  const effects: Effect[] = [];
  const targets = ctx.targets;
  const host = ctx.host;
  const budget = ctx.budget;
  const power = new Map<number, number>();
  let paidPower = 0;
  let used = 0, steps = 0, pc = 0;
  let cur = targets.length > 0 ? targets[0] : -1;
  let iter = -1;
  let give: number | null = null;
  let fizzle: Fizzle | null = null;

  // Returns false when the budget cannot cover n more compute.
  const charge = (n: number): boolean => {
    if (used + n > budget) { used = budget; return false; }
    used += n;
    return true;
  };

  const trace = ctx.trace;
  let at = 0;
  loop: while (pc < code.length) {
    const op = code[pc];
    const arg = code[pc + 1];
    at = pc >> 1;
    pc += 2;
    if (!charge(1)) { fizzle = 'budget'; break; }
    steps++;
    if (ctx.ran) { const ln = prog.lines[(pc >> 1) - 1]; if (ctx.ran[ctx.ran.length - 1] !== ln) ctx.ran.push(ln); }
    switch (op) {
      case OP.HALT: break loop;
      case OP.PUSH: stack.push(arg); break;
      case OP.LOAD: stack.push(slots[arg]); break;
      case OP.STORE: slots[arg] = stack.pop() as number; break;
      case OP.ADD: case OP.SUB: case OP.MUL: case OP.DIV: case OP.MOD: {
        const b = stack.pop() as number, a = stack.pop() as number;
        let r: number;
        if (op === OP.ADD) r = a + b;
        else if (op === OP.SUB) r = a - b;
        else if (op === OP.MUL) r = a * b;
        else {
          if (b === 0) { fizzle = 'divzero'; break loop; }
          const rem = a % b;              // sign follows a: division rounds toward zero
          r = op === OP.MOD ? rem : (a - rem) / b;
        }
        if (r > MAX || r < MIN) { fizzle = 'overflow'; break loop; }
        stack.push(r === 0 ? 0 : r); // never let a negative zero in
        break;
      }
      case OP.NEG: {
        const a = stack.pop() as number;
        if (a === MIN) { fizzle = 'overflow'; break loop; }
        stack.push(a === 0 ? 0 : -a);
        break;
      }
      case OP.EQ: { const b = stack.pop(), a = stack.pop(); stack.push(a === b ? 1 : 0); break; }
      case OP.NE: { const b = stack.pop(), a = stack.pop(); stack.push(a !== b ? 1 : 0); break; }
      case OP.LT: { const b = stack.pop() as number, a = stack.pop() as number; stack.push(a < b ? 1 : 0); break; }
      case OP.LE: { const b = stack.pop() as number, a = stack.pop() as number; stack.push(a <= b ? 1 : 0); break; }
      case OP.GT: { const b = stack.pop() as number, a = stack.pop() as number; stack.push(a > b ? 1 : 0); break; }
      case OP.GE: { const b = stack.pop() as number, a = stack.pop() as number; stack.push(a >= b ? 1 : 0); break; }
      case OP.NOT: stack.push(stack.pop() === 0 ? 1 : 0); break;
      case OP.JMP: pc = arg; break;
      case OP.JZ: if (stack.pop() === 0) pc = arg; break;
      case OP.SELF: stack.push(ctx.self); break;
      case OP.TARGET: stack.push(cur); break;
      case OP.EACH_INIT: iter = -1; break;
      case OP.EACH_NEXT:
        iter++;
        if (iter >= targets.length) { cur = targets.length > 0 ? targets[0] : -1; pc = arg; } else cur = targets[iter];
        break;
      case OP.CALL: {
        const extra = EXTRA[arg] ?? 0;
        if (extra > 0 && !charge(extra)) { fizzle = 'budget'; break loop; }
        switch (arg) {
          case FN_DIST: { const b = stack.pop() as number, a = stack.pop() as number; stack.push(host.dist(a, b)); break; }
          case FN_HP: stack.push(host.hp(stack.pop() as number)); break;
          case FN_MAXHP: stack.push(host.maxhp(stack.pop() as number)); break;
          case FN_MANA: stack.push(host.mana(stack.pop() as number)); break;
          case FN_SPEED: stack.push(host.speed(stack.pop() as number)); break;
          case FN_HAS: { const s = stack.pop() as number, u = stack.pop() as number; stack.push(host.has(u, s) ? 1 : 0); break; }
          case FN_RESIST: { const e = stack.pop() as number, u = stack.pop() as number; stack.push(host.resist(u, e)); break; }
          case FN_COLOR: stack.push(host.color(stack.pop() as number)); break;
          case FN_MIN: { const b = stack.pop() as number, a = stack.pop() as number; stack.push(a < b ? a : b); break; }
          case FN_MAX: { const b = stack.pop() as number, a = stack.pop() as number; stack.push(a > b ? a : b); break; }
          case FN_ABS: {
            const a = stack.pop() as number;
            if (a === MIN) { fizzle = 'overflow'; break loop; }
            stack.push(a < 0 ? -a : a);
            break;
          }
          case FN_TURN: stack.push(host.turn()); break;
          case FN_RAND: {
            const n = stack.pop() as number;
            if (n <= 0) { fizzle = 'badarg'; break loop; }
            stack.push(host.rand(n));
            break;
          }
          case FN_COUNT: stack.push(targets.length); break;
          case FN_LEVEL: stack.push(host.level(stack.pop() as number)); break;
          case FN_DEF: stack.push(host.def(stack.pop() as number)); break;
          case FN_INPUT: { const k = stack.pop() as number; stack.push(ctx.inputs?.[k - 1] ?? 0); break; }
          default: throw new Error('vm: unknown function ' + arg);
        }
        break;
      }
      case OP.HIT: {
        const p = stack.pop() as number, el = stack.pop() as number;
        if (p < 0) { fizzle = 'badarg'; break loop; }
        if (!charge(EFFECT_COST)) { fizzle = 'budget'; break loop; }
        if (p > MAX_POWER) { used = budget; fizzle = 'budget'; break loop; }
        const total = (power.get(cur) ?? 0) + p;
        if (total > MAX_POWER) { used = budget; fizzle = 'budget'; break loop; }
        power.set(cur, total);
        const price = totalPowerCost(power.values());
        if (!charge(price - paidPower)) { fizzle = 'budget'; break loop; }
        paidPower = price;
        if (cur >= 0 && p > 0) effects.push({ k: 'hit', target: cur, a: el, b: p });
        break;
      }
      case OP.AFFLICT: {
        const turns = stack.pop() as number, st = stack.pop() as number;
        if (turns < 1 || turns > 5) { fizzle = 'badarg'; break loop; }
        const price = STATUS_COST[st] * turns;
        if (!charge(EFFECT_COST + (ctx.halfStatus ? idiv(price, 2) : price))) { fizzle = 'budget'; break loop; }
        if (cur >= 0) effects.push({ k: 'afflict', target: cur, a: st, b: turns });
        break;
      }
      case OP.SHOVE: {
        const n = stack.pop() as number;
        if (n < 1 || n > 3) { fizzle = 'badarg'; break loop; }
        if (!charge(EFFECT_COST + SHOVE_COST * n)) { fizzle = 'budget'; break loop; }
        if (cur >= 0) effects.push({ k: 'shove', target: cur, a: n, b: 0 });
        break;
      }
      case OP.CAPTURE:
        if (!charge(EFFECT_COST + CAPTURE_COST)) { fizzle = 'budget'; break loop; }
        if (cur >= 0) effects.push({ k: 'capture', target: cur, a: 0, b: 0 });
        break;
      case OP.SHIELD: {
        // Always on the caster, whoever the spell is aimed at.
        const turns = stack.pop() as number, p = stack.pop() as number;
        if (p < 1 || turns < 1 || turns > 5) { fizzle = 'badarg'; break loop; }
        if (p > MAX_POWER / 2) { used = budget; fizzle = 'budget'; break loop; }
        if (!charge(EFFECT_COST + shieldCost(p, turns))) { fizzle = 'budget'; break loop; }
        effects.push({ k: 'shield', target: ctx.self, a: p, b: turns });
        break;
      }
      case OP.SUMMON: {
        // The familiar appears beside the caster, whoever the spell is aimed at.
        const p = stack.pop() as number, el = stack.pop() as number;
        if (p < 1) { fizzle = 'badarg'; break loop; }
        if (p > MAX_POWER) { used = budget; fizzle = 'budget'; break loop; }
        if (!charge(EFFECT_COST + summonCost(p))) { fizzle = 'budget'; break loop; }
        effects.push({ k: 'summon', target: ctx.self, a: el, b: p });
        break;
      }
      case OP.GIVE: give = stack.pop() as number; break loop;
      default: throw new Error('vm: unknown opcode ' + op);
    }
    if (trace) trace({ pc: at, line: prog.lines[at], op, arg, used, stack: stack.slice(), slots: slots.slice(), effects: effects.length, fizzle: null });
  }
  if (trace && fizzle !== null) trace({ pc: at, line: prog.lines[at], op: code[at * 2], arg: code[at * 2 + 1], used: budget, stack: stack.slice(), slots: slots.slice(), effects: 0, fizzle });
  if (trace && fizzle === null && (code[at * 2] === OP.HALT || code[at * 2] === OP.GIVE)) trace({ pc: at, line: prog.lines[at], op: code[at * 2], arg: code[at * 2 + 1], used, stack: stack.slice(), slots: slots.slice(), effects: effects.length, fizzle: null });

  if (fizzle !== null) return { ok: false, used: budget, fizzle, effects: [], give: null, steps };
  return { ok: true, used, fizzle: null, effects, give, steps };
}

export const FIZZLE_TEXT: Record<Fizzle, string> = {
  budget: 'ran out of compute',
  overflow: 'a number grew too big',
  divzero: 'divided by zero',
  badarg: 'a value was out of range',
};
