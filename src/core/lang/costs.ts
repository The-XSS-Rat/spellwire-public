// Every number that decides what a spell costs. Integers only.

export const RUNE_BUDGET = 200;
export const CHARM_BUDGET = 300;
export const STAFF_BUDGETS = [40, 60, 80, 100, 120]; // by staff tier 1..5
export const MAX_INSTRUCTIONS = 1024;

export const EFFECT_COST = 10;
/** Compute per turn of each status, in STATUSES order: BURNING, FROZEN, STUNNED, POISONED, BLINDED, WEAKENED. */
export const STATUS_COST = [6, 10, 40, 5, 12, 10];
export const SHOVE_COST = 5;   // per tile
export const CAPTURE_COST = 50;
export const MAX_POWER = 100000; // anything above this cannot be paid for anyway

/**
 * Price of shield(power, turns): what a hit of twice that power costs, once for every turn it holds.
 * Defence is dearer than damage because it takes something off every hit, from every monster.
 */
export function shieldCost(power: number, turns: number): number { return powerCost(power * 2) * turns; }

/** How many times a familiar bolts before it fades, and what calling one costs on top of its power. */
export const SUMMON_TURNS = 3;
export const SUMMON_COST = 20;
/** Price of summon(ELEMENT, power): the call, plus the power once for every bolt the familiar will cast. */
export function summonCost(power: number): number { return SUMMON_COST + powerCost(power) * SUMMON_TURNS; }

/** Compute a familiar's own program gets on each of its turns: what one bolt of the summon's power costs, plus 20 to think with. */
export function familiarBudget(power: number): number { return powerCost(power) + EFFECT_COST + 20; }

/** Exact integer division for non-negative a and positive b. */
export function idiv(a: number, b: number): number { return (a - (a % b)) / b; }

/** Compute price of dealing `p` power to one unit: grows faster than the power itself. */
export function powerCost(p: number): number { return p + idiv(p * p, 50); }

/**
 * Price of the power dealt so far, given the running total per unit.
 * The most expensive unit is paid in full, every other unit at half price.
 */
export function totalPowerCost(totals: Iterable<number>): number {
  let max = 0, sum = 0;
  for (const p of totals) {
    const c = powerCost(p);
    if (c > max) { sum += idiv(max, 2); max = c; } else sum += idiv(c, 2);
  }
  return max + sum;
}

/** Ticks a unit's speed bar takes to empty after spending `compute`. */
export function delayTicks(compute: number, speed: number): number {
  const d = idiv((10 + idiv(compute, 10)) * 100, speed < 1 ? 1 : speed);
  return d < 1 ? 1 : d;
}

/** Largest single-target power a budget can buy with `overhead` compute spent on everything else. */
export function maxPowerFor(budget: number, overhead: number): number {
  let p = 0;
  while (powerCost(p + 1) + overhead <= budget) p++;
  return p;
}
