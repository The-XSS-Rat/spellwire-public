// Judges a student's spell against a task: it must behave like the reference on every test case.
// Behaviour is compared, never text — any program that does the right thing passes.
import { build } from '../lang/compiler.ts';
import type { Program } from '../lang/compiler.ts';
import { run, FIZZLE_TEXT } from '../lang/vm.ts';
import type { VmHost, Effect } from '../lang/vm.ts';
import { lex } from '../lang/lexer.ts';
import type { Problem } from '../lang/checker.ts';
import { ELEMENTS, STATUSES } from '../lang/words.ts';
import { RUNE_BUDGET, CHARM_BUDGET, STAFF_BUDGETS } from '../lang/costs.ts';
import { COLOR_RULES } from '../combat/monsters.ts';

export interface TargetSpec { color?: number; hp?: number; maxhp?: number; dist?: number; st?: number[]; speed?: number; level?: number; def?: number }
export interface Scenario {
  name: string;                 // said to the student: "a RED monster 3 tiles away"
  targets?: TargetSpec[];
  self?: { hp?: number; maxhp?: number; mana?: number; speed?: number; level?: number; def?: number };
  turn?: number;
  rand?: number[];              // what rand() will roll, in order
  inputs?: number[];            // charms
}
export interface Task {
  goal: string;
  start: string;
  solution: string;
  cases: Scenario[];
  name?: string;                // the spell must have this name
  type?: string;                // … and this type
  must?: string[];              // words that must all appear: the idea being practised
  mustAny?: string[];           // at least one of these must appear
}

export interface Outcome { effects: Effect[]; give: number | null; fizzle: string | null; used: number; lines: number[] }
export interface CaseResult { scenario: Scenario; ok: boolean; want: string; got: string; lines: number[]; used: number }
export interface Judgement {
  ok: boolean;
  errors: Problem[];
  notes: string[];
  cases: CaseResult[];
  firstFail: CaseResult | null;
  passed: number;
}

/** The words and signs of a spell, in order. Empty when it cannot even be read. */
export function tokens(src: string): string[] {
  try { return lex(src).filter((t) => t.k === 'id' || t.k === 'op').map((t) => t.v); } catch { return []; }
}

function hostFor(sc: Scenario): VmHost {
  const ts = sc.targets ?? [];
  const T = (u: number): TargetSpec | undefined => (u >= 1 ? ts[u - 1] : undefined);
  let roll = 0;
  return {
    dist: (a, b) => {
      const da = a === 0 ? 0 : T(a)?.dist ?? 3, db = b === 0 ? 0 : T(b)?.dist ?? 3;
      return da > db ? da - db : db - da;
    },
    hp: (u) => (u === 0 ? sc.self?.hp ?? 100 : T(u)?.hp ?? 100),
    maxhp: (u) => (u === 0 ? sc.self?.maxhp ?? 100 : T(u)?.maxhp ?? 100),
    mana: (u) => (u === 0 ? sc.self?.mana ?? 100 : 0),
    speed: (u) => (u === 0 ? sc.self?.speed ?? 100 : T(u)?.speed ?? 100),
    has: (u, s) => !!T(u)?.st?.includes(s),
    resist: (u, e) => {
      const rule = COLOR_RULES[T(u)?.color ?? -1];
      return !rule ? 0 : rule.resistEl === e ? 50 : rule.weakEl === e ? -50 : 0;
    },
    color: (u) => T(u)?.color ?? -1,
    level: (u) => (u === 0 ? sc.self?.level ?? 1 : T(u)?.level ?? 1),
    def: (u) => (u === 0 ? sc.self?.def ?? 0 : T(u)?.def ?? 0),
    turn: () => sc.turn ?? 1,
    rand: (n) => { const list = sc.rand ?? [0]; const v = list[roll % list.length]; roll++; return ((v % n) + n) % n; },
  };
}

export function budgetFor(type: string): number {
  return type === 'charm' ? CHARM_BUDGET : type === 'staff' ? STAFF_BUDGETS[0] : RUNE_BUDGET;
}

export function runScenario(prog: Program, sc: Scenario): Outcome {
  const n = sc.targets ? sc.targets.length : prog.type === 'charm' ? 0 : 1;
  const targets: number[] = [];
  for (let i = 1; i <= n; i++) targets.push(i);
  const lines: number[] = [];
  const r = run(prog, { budget: budgetFor(prog.type), self: 0, targets, host: hostFor(sc.targets ? sc : { ...sc, targets: n ? [{}] : [] }), inputs: sc.inputs, halfStatus: prog.type === 'curse', ran: lines });
  return { effects: r.effects, give: r.give, fizzle: r.fizzle, used: r.used, lines };
}

const effectKey = (e: Effect) => `${e.k}:${e.target}:${e.a}:${e.b}`;
function outcomeKey(o: Outcome, charm: boolean): string {
  if (o.fizzle) return 'FIZZLE';
  if (charm) return `give:${o.give}`;
  return o.effects.map(effectKey).sort().join('|');
}

/** Says what a spell did, in the student's words. */
export function describe(o: Outcome, charm: boolean, many: boolean): string {
  if (o.fizzle) return `FIZZLE — ${FIZZLE_TEXT[o.fizzle as keyof typeof FIZZLE_TEXT] ?? o.fizzle}`;
  if (charm) return o.give === null ? 'gives nothing (no give was reached)' : `gives ${o.give}`;
  if (o.effects.length === 0) return 'nothing happens';
  const one = (e: Effect) => (e.k === 'hit' ? `hit ${ELEMENTS[e.a]} ${e.b}` : e.k === 'afflict' ? `${STATUSES[e.a]} for ${e.b} turn${e.b === 1 ? '' : 's'}` : e.k === 'shove' ? `shove ${e.a}` : e.k === 'shield' ? `shield ${e.a} for ${e.b} turn${e.b === 1 ? '' : 's'}` : e.k === 'summon' ? `summon a ${ELEMENTS[e.a]} familiar of power ${e.b}` : 'capture');
  if (!many) return o.effects.map(one).join(', ');
  const onYou = (e: Effect) => e.k === 'shield' || e.k === 'summon';
  const mine = o.effects.filter(onYou);
  const ids = [...new Set(o.effects.filter((e) => !onYou(e)).map((e) => e.target))].sort((a, b) => a - b);
  const parts = ids.map((id) => `monster ${id}: ${o.effects.filter((e) => !onYou(e) && e.target === id).map(one).join(', ')}`);
  if (mine.length) parts.push(`you: ${mine.map(one).join(', ')}`);
  return parts.join(' · ');
}

export function judge(task: Task, src: string, allowed: ReadonlySet<string> | null): Judgement {
  const empty: Judgement = { ok: false, errors: [], notes: [], cases: [], firstFail: null, passed: 0 };
  const b = build(src, allowed);
  if (!b.ok || !b.program || !b.info) return { ...empty, errors: b.errors };
  const ref = build(task.solution, null);
  if (!ref.ok || !ref.program) throw new Error('lesson solution is broken: ' + (ref.errors[0]?.msg ?? '?'));
  const notes: string[] = [];
  if (task.type && b.info.type !== task.type) notes.push(`This must be a ${task.type} — your first line says ${b.info.type}.`);
  if (task.name && b.info.name !== task.name) notes.push(`Call it ${task.name} — yours is called ${b.info.name}.`);
  const toks = tokens(src);
  for (const w of task.must ?? []) if (!toks.includes(w)) notes.push(`Use ${w} here — it is what this step practises.`);
  if (task.mustAny && !task.mustAny.some((w) => toks.includes(w))) notes.push(`Use ${task.mustAny.join(' or ')} here — it is what this step practises.`);
  const charm = b.program.type === 'charm';
  const cases: CaseResult[] = [];
  for (const sc of task.cases) {
    const mine = runScenario(b.program, sc), theirs = runScenario(ref.program, sc);
    const many = (sc.targets?.length ?? 1) > 1;
    cases.push({ scenario: sc, ok: outcomeKey(mine, charm) === outcomeKey(theirs, charm), want: describe(theirs, charm, many), got: describe(mine, charm, many), lines: mine.lines, used: mine.used });
  }
  const firstFail = cases.find((c) => !c.ok) ?? null;
  const passed = cases.filter((c) => c.ok).length;
  return { ok: notes.length === 0 && !firstFail, errors: [], notes, cases, firstFail, passed };
}
