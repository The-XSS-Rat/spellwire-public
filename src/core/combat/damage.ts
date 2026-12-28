// Damage maths with a strict evaluation order. Integers only; every division rounds down.
//
//   base → flat → summed % → multipliers → cap → enemy flat defence → enemy resist % → minimum
//
// Modifiers of the same step are applied in order of equipment slot, then item id.
import { idiv } from '../lang/costs.ts';

/** An attack modifier from equipment. element -1 and stype '' mean "any". */
export interface Mod {
  slot: number;
  item: number;
  kind: 'flat' | 'pct' | 'mult'; // mult is in 1/10,000ths: 11000 = ×1.1
  value: number;
  element: number;
  stype: string;
}

/** A defence modifier from equipment. element -1 means "any". */
export interface DefMod {
  slot: number;
  item: number;
  kind: 'def' | 'res'; // res is a percentage
  value: number;
  element: number;
}

export function sortMods<T extends { slot: number; item: number }>(mods: readonly T[]): T[] {
  return mods.slice().sort((a, b) => a.slot - b.slot || a.item - b.item);
}

export interface DamageInput {
  base: number;
  flats: number[];
  pcts: number[];
  mults: number[];   // 1/10,000ths, applied one after another
  cap: number;
  def: number;
  resists: number[]; // signed percentages, applied one after another: 50 halves, -50 adds half
  min: number;
}

export const DAMAGE_CAP = 9999;

export function damage(i: DamageInput): number {
  let v = i.base;
  for (const f of i.flats) v += f;
  if (v < 0) v = 0;
  let pct = 100;
  for (const p of i.pcts) pct += p;
  if (pct < 0) pct = 0;
  v = idiv(v * pct, 100);
  for (const m of i.mults) v = idiv(v * (m < 0 ? 0 : m), 10000);
  if (v > i.cap) v = i.cap;
  v -= i.def;
  if (v < 0) v = 0;
  for (const r of i.resists) {
    let keep = 100 - r;
    if (keep < 0) keep = 0;
    if (keep > 400) keep = 400;
    v = idiv(v * keep, 100);
  }
  if (v < i.min) v = i.min;
  return v;
}
