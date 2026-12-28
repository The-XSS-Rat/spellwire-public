// Magic equipment you can only wear by writing its charm program.
// Every puzzle is generated from a hidden working program, so it can always be solved.
import { Rng } from '../rng.ts';
import { build } from '../lang/compiler.ts';
import { run, NULL_HOST } from '../lang/vm.ts';
import type { Problem } from '../lang/checker.ts';
import { CHARM_BUDGET, idiv } from '../lang/costs.ts';
import { ELEMENTS } from '../lang/words.ts';
import type { Mod, DefMod } from '../combat/damage.ts';

export interface CharmRow { inp: number[]; out: number }
export interface CharmPuzzle {
  tier: number;
  nin: number;          // how many inputs the table shows
  rows: CharmRow[];     // shown to the player
  hidden: CharmRow[];   // also checked, never shown: copying the table does not work
  par: number;          // compute target for the bonus
}

export interface Item {
  id: number;
  slot: number;
  name: string;
  desc: string;
  mods: Mod[];
  defs: DefMod[];
  puzzle: CharmPuzzle | null; // null = wearable as it is (chest rewards)
  solved: boolean;
  bonus: boolean;
  worn: boolean;
}

export const SLOT_NAMES = ['Visor', 'Jacket', 'Ring', 'Amulet'];
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
const AMULET_TYPES = ['strike', 'bolt', 'curse', 'burst', 'beam', 'field'];
const cap = (s: string) => s[0] + s.slice(1).toLowerCase();

interface Template { tier: number; nin: number; hi: number; make: (k: number) => string; kLo: number; kHi: number }
const T = (tier: number, nin: number, hi: number, kLo: number, kHi: number, make: (k: number) => string): Template => ({ tier, nin, hi, kLo, kHi, make });

export const TEMPLATES: Template[] = [
  T(1, 1, 12, 2, 9, (k) => `give input(1) + ${k}`),
  T(1, 1, 12, 2, 5, (k) => `give input(1) * ${k}`),
  T(1, 2, 12, 0, 0, () => 'give input(1) + input(2)'),
  T(1, 2, 12, 0, 0, () => 'give input(1) * 2 + input(2)'),
  T(1, 2, 12, 0, 0, () => 'give input(1) - input(2)'),
  T(2, 2, 12, 0, 0, () => 'give max(input(1), input(2))'),
  T(2, 2, 12, 1, 6, (k) => `give min(input(1), input(2)) + ${k}`),
  T(2, 1, 20, 5, 12, (k) => `if input(1) > ${k} { give input(1) - ${k} }\n  give 0`),
  T(2, 2, 12, 0, 0, () => 'if input(1) > input(2) { give input(1) * 2 }\n  give input(2)'),
  T(2, 2, 9, 0, 0, () => 'if input(1) == input(2) { give 1 }\n  give 0'),
  T(3, 1, 30, 3, 7, (k) => `give input(1) % ${k}`),
  T(3, 1, 10, 0, 0, () => 'let s = 0\n  let i = input(1)\n  while i > 0 {\n    s = s + i\n    i = i - 1\n  }\n  give s'),
  T(3, 2, 9, 0, 0, () => 'give input(1) * input(1) + input(2)'),
  T(3, 1, 20, 0, 0, () => 'if input(1) % 2 == 0 { give input(1) / 2 }\n  give input(1) * 3 + 1'),
  T(3, 3, 12, 0, 0, () => 'give max(max(input(1), input(2)), input(3))'),
  T(3, 2, 12, 0, 0, () => 'let d = input(1) - input(2)\n  if d < 0 { d = 0 - d }\n  give d'),
];

function runCharm(src: string, inp: number[]): { give: number | null; used: number; fizzle: string | null } {
  const b = build(`spell hidden: charm {\n  ${src}\n}`);
  if (!b.ok || !b.program) throw new Error('charm template is broken: ' + src);
  const r = run(b.program, { budget: CHARM_BUDGET, self: 0, targets: [], host: NULL_HOST, inputs: inp });
  return { give: r.give, used: r.used, fizzle: r.fizzle };
}

export function makePuzzle(rng: Rng, maxTier: number): CharmPuzzle { return makePuzzleEx(rng, maxTier).puzzle; }

/** The puzzle together with the hidden program it was built from (used by tests and the solver check). */
export function makePuzzleEx(rng: Rng, maxTier: number): { puzzle: CharmPuzzle; solution: string } {
  const pool = TEMPLATES.filter((t) => t.tier <= maxTier && t.tier >= maxTier - 1);
  const t = rng.pick(pool);
  const src = t.make(rng.range(t.kLo, t.kHi));
  // candidate rows with distinct inputs; a third of them repeat the first input, to cover ties
  const cands: CharmRow[] = [];
  const seen = new Set<string>();
  let par = 0;
  for (let tries = 0; tries < 400 && cands.length < 40; tries++) {
    const inp: number[] = [];
    for (let i = 0; i < t.nin; i++) inp.push(i > 0 && rng.int(3) === 0 ? inp[0] : rng.int(t.hi + 1));
    const key = inp.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    const r = runCharm(src, inp);
    if (r.give === null) continue;
    if (r.used > par) par = r.used;
    cands.push({ inp, out: r.give });
  }
  // shown rows: prefer outputs not shown yet, so every branch of the rule is visible
  const rows: CharmRow[] = [];
  const outs = new Set<number>();
  for (const c of cands) if (rows.length < 5 && !outs.has(c.out)) { rows.push(c); outs.add(c.out); }
  for (const c of cands) if (rows.length < 5 && !rows.includes(c)) rows.push(c);
  const hidden = cands.filter((c) => !rows.includes(c)).slice(0, 8);
  return { puzzle: { tier: t.tier, nin: t.nin, rows, hidden, par: par + 6 }, solution: `spell hidden: charm {\n  ${src}\n}` };
}

export interface CharmVerdict {
  ok: boolean;
  errors: Problem[];
  /** First row the program got wrong. Hidden rows are reported without their values. */
  fail: { hidden: boolean; inp: number[]; want: number; got: number | null; fizzle: string | null } | null;
  used: number;
  bonus: boolean;
}

export function verifyCharm(p: CharmPuzzle, src: string, unlocked: ReadonlySet<string> | null): CharmVerdict {
  const b = build(src, unlocked);
  if (!b.ok || !b.program) return { ok: false, errors: b.errors, fail: null, used: 0, bonus: false };
  if (b.program.type !== 'charm') {
    return { ok: false, errors: [{ line: 1, col: 1, msg: `this is a ${b.program.type} spell — equipment needs a charm: spell name: charm { … }` }], fail: null, used: 0, bonus: false };
  }
  let used = 0;
  const all = [...p.rows.map((r) => ({ r, hidden: false })), ...p.hidden.map((r) => ({ r, hidden: true }))];
  for (const { r, hidden } of all) {
    const res = run(b.program, { budget: CHARM_BUDGET, self: 0, targets: [], host: NULL_HOST, inputs: r.inp });
    if (res.used > used) used = res.used;
    if (!res.ok || res.give !== r.out) {
      return { ok: false, errors: [], fail: { hidden, inp: r.inp, want: r.out, got: res.give, fizzle: res.fizzle }, used, bonus: false };
    }
  }
  return { ok: true, errors: [], fail: null, used, bonus: used <= p.par };
}

/** Rolls a piece of coded equipment for a player of this level. */
export function makeItem(id: number, level: number, rng: Rng, tierCap = 3): Item {
  const slot = rng.int(4);
  const s = 1 + idiv(level, 4);
  const el = rng.int(level >= 8 ? 6 : level >= 7 ? 5 : 4);
  const mods: Mod[] = [];
  const defs: DefMod[] = [];
  let name: string, desc: string;
  if (slot === 0) {
    const v = 1 + s;
    defs.push({ slot, item: id, kind: 'def', value: v, element: -1 });
    name = 'Guard Visor'; desc = `-${v} damage from every hit you take`;
  } else if (slot === 1) {
    const v = 15 + 5 * s > 50 ? 50 : 15 + 5 * s;
    defs.push({ slot, item: id, kind: 'res', value: v, element: el });
    name = `${cap(ELEMENTS[el])} Jacket`; desc = `-${v}% ${ELEMENTS[el]} damage taken`;
  } else if (slot === 2) {
    const v = 8 + 4 * s;
    mods.push({ slot, item: id, kind: 'pct', value: v, element: el, stype: '' });
    name = `${cap(ELEMENTS[el])} Ring`; desc = `+${v}% ${ELEMENTS[el]} damage`;
  } else {
    const ty = AMULET_TYPES[rng.int(level >= 8 ? 6 : level >= 5 ? 4 : 2)];
    const v = 2 + 2 * s;
    mods.push({ slot, item: id, kind: 'flat', value: v, element: -1, stype: ty });
    name = `${cap(ty)} Amulet`; desc = `+${v} power to ${ty} spells`;
  }
  const byLevel = level < 4 ? 1 : level < 9 ? 2 : 3;
  const maxTier = byLevel < tierCap ? byLevel : tierCap;
  return {
    id, slot, name: `${name} Mk ${ROMAN[s - 1] ?? 'VII'}`, desc, mods, defs,
    puzzle: makePuzzle(rng, maxTier), solved: false, bonus: false, worn: false,
  };
}

/** Solving under the compute target makes the item one fifth stronger. */
export function applyBonus(item: Item) {
  if (item.bonus) return;
  item.bonus = true;
  for (const m of item.mods) m.value += idiv(m.value + 4, 5);
  for (const d of item.defs) d.value += idiv(d.value + 4, 5);
  item.desc = item.desc.replace(/\d+/, (n) => String(Number(n) + idiv(Number(n) + 4, 5))) + ' (lean-code bonus)';
}
