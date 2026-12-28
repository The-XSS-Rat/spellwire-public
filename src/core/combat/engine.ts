// The fight engine: a deterministic fixed-tick simulation. Integer maths, one seeded RNG, no clock.
// A fight is fully described by its FightSetup plus the list of player actions, and replays bit-identically.
// One to four players fight on the same side. A fight alone is a party of one: same code, same hashes.
import { Rng, hashInt, HASH_SEED } from '../rng.ts';
import { build } from '../lang/compiler.ts';
import type { Program } from '../lang/compiler.ts';
import { run } from '../lang/vm.ts';
import type { VmHost, Effect, VmResult } from '../lang/vm.ts';
import { RUNE_BUDGET, STAFF_BUDGETS, SUMMON_TURNS, delayTicks, familiarBudget, idiv } from '../lang/costs.ts';
import { ST_BURNING, ST_FROZEN, ST_STUNNED, ST_POISONED, ST_BLINDED, ST_WEAKENED, MULTI_TYPES } from '../lang/words.ts';
import { MONSTERS, COLOR_RULES, monsterHp } from './monsters.ts';
import { damage, sortMods, DAMAGE_CAP } from './damage.ts';
import type { Mod, DefMod } from './damage.ts';

export const RULES_VERSION = 2; // 2: familiars and familiar spells (0.3.0–0.4.0); a page on 1 is told to reload before a party fight
export const ARENA_W = 11;
export const ARENA_H = 7;
export const MAX_MANA = 100;
export const FIELD_PULSES = 3;
export const FAMILIAR_RANGE = 3;  // a familiar bolts monsters this close
export const FAMILIAR_MOVE = 2;   // and walks this far towards them first
export const FAMILIAR_WAIT = 20;  // the compute its turn counts as: how long its bar is
/** Health of a familiar called with this power. */
export function familiarHp(power: number): number { return 10 + 2 * power; }
export const FIELD_TICKS = 150; // how long a field stays on the ground
export const MAX_PARTY = 4;
export const PACK_HP_PCT = 60;   // every party member after the first gives each monster this much more health
export const TYPE_RANGE: Record<string, number> = { strike: 1, bolt: 6, beam: 6, burst: 5, field: 5, curse: 6, bind: 3, staff: 5, familiar: 3 };
const TYPE_MULT: Record<string, number> = { strike: 12500, curse: 5000, field: 5000 };
const PLAYER_LEVEL_PCT = 5;
const MONSTER_LEVEL_PCT = 3;
const SKILL_PCT = [0, 0, 25, 50];
const DOT_BASE = [7, 0, 0, 6, 0, 0]; // BURNING and POISONED damage per turn at level 1
const DOT_ELEMENT = [0, 0, 0, 3, 0, 0];
const WEAK_ELEMENT_PCT = -50, WEAK_TYPE_PCT = -25, RESIST_PCT = 50;

export interface RuneLoad { name: string; src: string; count: number; skill: number }
export interface PlayerSetup {
  level: number;
  maxhp: number;
  speed: number;
  staffSrc: string;
  staffTier: number;
  /** The familiar spell summoned familiars run; empty or missing: they bolt. */
  familiarSrc?: string;
  runes: RuneLoad[];
  mods: Mod[];
  defs: DefMod[];
}
export interface MonsterSetup { kind: string; level: number; x: number; y: number; color?: number }
/** A further player in the same fight. Nobody on the players' side can hurt anybody else on it. */
export interface AllySetup { player: PlayerSetup; x: number; y: number }
export interface FightSetup {
  rules: number;
  seed: number;
  player: PlayerSetup;   // seat 0
  px: number;
  py: number;
  allies?: AllySetup[];  // seats 1, 2, 3 of a party fight
  monsters: MonsterSetup[];
}

export type Action =
  | { k: 'rune'; slot: number; tx: number; ty: number; mx?: number; my?: number }
  | { k: 'staff'; tx: number; ty: number; mx?: number; my?: number }
  | { k: 'wait'; mx?: number; my?: number }
  | { k: 'flee' };

/** Something that happened, for the screen to animate. Never read back by the engine. */
export interface Ev {
  t: 'ticks' | 'ready' | 'move' | 'cast' | 'fizzle' | 'hit' | 'status' | 'immune' | 'shove' | 'die' | 'capture' | 'skip' | 'miss' | 'field' | 'end' | 'bar' | 'mana' | 'flee' | 'shield' | 'summon';
  id?: number;
  n?: number;
  x?: number; y?: number; fx?: number; fy?: number;
  el?: number;
  dmg?: number; hp?: number; tag?: number;
  st?: number; turns?: number;
  s?: string;
  used?: number;
  list?: number[];
  ok?: boolean;
}

export interface Unit {
  id: number;   // players come first: a player's id is their seat number
  side: number; // 0 players, 1 monsters
  kind: string;
  name: string;
  level: number;
  color: number;
  x: number; y: number;
  hp: number; maxhp: number;
  speed: number;
  bar: number; barMax: number;
  mana: number;
  st: number[];  // turns left per status
  pot: number[]; // damage per turn for BURNING / POISONED
  by: number[];  // who put each status there (a unit id, -1 nobody): only for the damage count
  stunImmune: number;
  turns: number;
  alive: boolean;
  captured: boolean;
  fled: boolean; // a player who left the fight
  prog: Program | null;
  ptype: string;
  def: number;
  ward: number;      // flat defence from shield(); 0 when there is none
  wardTurns: number; // own turns it still holds: it drops at the start of the last one
  // familiars only (kind 'familiar'): on the players' side, but nobody's seat
  owner?: number;    // the seat that called it: its damage is counted for them
  famEl?: number;
  famPower?: number;
  life?: number;     // turns of fighting it has left
  famProg?: Program | null; // its owner's familiar spell, or null: a plain bolt
}

/** A player in a seat. A familiar is on the players' side too, but is not one. */
export function isSeat(u: Unit): boolean { return u.side === 0 && u.kind === 'player'; }

/** The seat a unit's damage and statuses are counted for: a familiar's go to the player who called it. */
function creditOf(u: Unit): number { return u.kind === 'familiar' ? u.owner ?? -1 : u.id; }

function familiarProgram(src: string | undefined): Program | null {
  if (!src) return null;
  const b = build(src);
  return b.ok && b.info && b.info.type === 'familiar' ? b.program : null;
}

interface FieldZone {
  x: number; y: number;
  owner: number;
  el: number;
  until: number;   // the tick it fades at
  skill: number;   // skill level of the rune that made it
  rune: boolean;
  hits: { unit: number; list: number[][] }[];
  def: number[][];
  count: { unit: number; n: number }[];
}

export interface FightRune { name: string; type: string; element: number; prog: Program | null; count: number; skill: number }

export interface FightStats {
  used: number[];                 // runes spent per belt slot
  uses: Record<string, number>;   // rune casts per spell type
  kills: string[];                // the whole party's: every seat shares one list
  captures: string[];
  dealt: number;
  taken: number;
  fizzles: number;
  staffCasts: number;
}

/** What one player brought and did. */
export interface Seat {
  setup: PlayerSetup;
  runes: FightRune[];
  staff: Program | null;
  staffBudget: number;
  familiar: Program | null;
  stats: FightStats;
}

export type Outcome = 'win' | 'lose' | 'flee';

export interface Fight {
  setup: FightSetup;
  rng: Rng;
  tick: number;
  units: Unit[];
  fields: FieldZone[];
  awaiting: boolean;   // a player must choose now
  turn: number;        // which player: their unit id, -1 while nobody is asked
  over: null | Outcome;
  hashes: number[];
  actions: Action[];
  events: Ev[];
  seats: Seat[];       // one per player, in unit order
  // seat 0's, so a fight alone reads as it always did
  runes: FightRune[];
  staff: Program | null;
  staffBudget: number;
  stats: FightStats;
}

export const cheb = (ax: number, ay: number, bx: number, by: number): number => {
  const dx = ax > bx ? ax - bx : bx - ax, dy = ay > by ? ay - by : by - ay;
  return dx > dy ? dx : dy;
};
const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
const inArena = (x: number, y: number) => x >= 0 && y >= 0 && x < ARENA_W && y < ARENA_H;
/** a / n rounded to the nearest integer, halves away from zero. */
const rdiv = (a: number, n: number) => (a < 0 ? -idiv(-2 * a + n, 2 * n) : idiv(2 * a + n, 2 * n));

export function staffBonus(tier: number): number { return 2 * tier; }
export function staffBudget(tier: number): number { return STAFF_BUDGETS[(tier < 1 ? 1 : tier > STAFF_BUDGETS.length ? STAFF_BUDGETS.length : tier) - 1]; }
export function staffManaNeed(tier: number): number { return idiv(staffBudget(tier) + 1, 2); }

/** Every player of a fight with where they start: seat 0 first. */
export function seatsOf(setup: FightSetup): AllySetup[] {
  return [{ player: setup.player, x: setup.px, y: setup.py }, ...(setup.allies ?? [])];
}

/** How a fight ended for one player: someone who left gets 'flee' whatever the others did. null while it runs. */
export function outcomeOf(f: Fight, seat: number): Outcome | null {
  const u = f.units[seat];
  if (!u || u.side !== 0) return null;
  return u.fled ? 'flee' : f.over;
}

export function createFight(setup: FightSetup): Fight {
  const players = seatsOf(setup);
  if (players.length > MAX_PARTY) throw new Error(`a party is at most ${MAX_PARTY} players`);
  const units: Unit[] = [];
  const blank = (): number[] => [0, 0, 0, 0, 0, 0];
  const nobody = (): number[] => [-1, -1, -1, -1, -1, -1];
  players.forEach((s, i) => {
    const p = s.player;
    if (players.some((o, j) => j < i && o.x === s.x && o.y === s.y)) throw new Error('two players start on the same tile');
    const d0 = delayTicks(0, p.speed);
    units.push({
      id: i, side: 0, kind: 'player', name: 'You', level: p.level, color: -1, x: s.x, y: s.y,
      hp: p.maxhp, maxhp: p.maxhp, speed: p.speed, bar: d0, barMax: d0, mana: MAX_MANA,
      st: blank(), pot: blank(), by: nobody(), stunImmune: 0, turns: 0, alive: true, captured: false, fled: false, prog: null, ptype: '', def: 0, ward: 0, wardTurns: 0,
    });
  });
  // the pack grows with the party: the same monsters, with more health
  const packPct = 100 + PACK_HP_PCT * (players.length - 1);
  setup.monsters.forEach((m, i) => {
    const kind = MONSTERS[m.kind];
    if (!kind) throw new Error('unknown monster ' + m.kind);
    const b = kind.spell ? build(kind.spell) : null;
    if (b && !b.ok) throw new Error(`monster spell of ${kind.id} is broken: ${b.errors[0].msg}`);
    const hp = idiv(monsterHp(kind, m.level) * packPct, 100);
    const d = kind.spell ? delayTicks(0, kind.speed) : 1 << 28;
    units.push({
      id: players.length + i, side: 1, kind: kind.id, name: kind.name, level: m.level, color: m.color ?? kind.color, x: m.x, y: m.y,
      hp, maxhp: hp, speed: kind.speed, bar: d, barMax: d, mana: 0,
      st: blank(), pot: blank(), by: nobody(), stunImmune: 0, turns: 0, alive: true, captured: false, fled: false,
      prog: b ? b.program : null, ptype: b && b.info ? b.info.type : '', def: kind.def, ward: 0, wardTurns: 0,
    });
  });
  const kills: string[] = [], captures: string[] = [];
  const seats: Seat[] = players.map((s) => {
    const p = s.player;
    const runes: FightRune[] = p.runes.map((r) => {
      const b = build(r.src);
      return { name: r.name, type: b.info ? b.info.type : '', element: b.info ? b.info.element : -1, prog: b.program, count: b.ok ? r.count : 0, skill: r.skill };
    });
    const sb = p.staffSrc ? build(p.staffSrc) : null;
    return {
      setup: p, runes,
      staff: sb && sb.ok && sb.info && sb.info.type === 'staff' ? sb.program : null,
      staffBudget: staffBudget(p.staffTier),
      familiar: familiarProgram(p.familiarSrc),
      stats: { used: runes.map(() => 0), uses: {}, kills, captures, dealt: 0, taken: 0, fizzles: 0, staffCasts: 0 },
    };
  });
  const f: Fight = {
    setup, rng: new Rng(setup.seed), tick: 0, units, fields: [], awaiting: false, turn: -1, over: null,
    hashes: [], actions: [], events: [], seats,
    runes: seats[0].runes, staff: seats[0].staff, staffBudget: seats[0].staffBudget, stats: seats[0].stats,
  };
  for (const u of units) f.events.push({ t: 'bar', id: u.id, n: u.bar });
  advance(f);
  return f;
}

export function stateHash(f: Fight): number {
  let h = hashInt(HASH_SEED, f.tick);
  h = hashInt(h, f.rng.s);
  for (const u of f.units) {
    h = hashInt(h, u.id); h = hashInt(h, u.x); h = hashInt(h, u.y); h = hashInt(h, u.hp);
    h = hashInt(h, u.bar); h = hashInt(h, u.mana); h = hashInt(h, (u.alive ? 1 : 0) | (u.captured ? 2 : 0) | (u.fled ? 4 : 0));
    for (let i = 0; i < 6; i++) { h = hashInt(h, u.st[i]); h = hashInt(h, u.pot[i]); }
    h = hashInt(h, u.stunImmune); h = hashInt(h, u.turns);
    if (u.ward > 0 || u.wardTurns > 0) { h = hashInt(h, u.ward); h = hashInt(h, u.wardTurns); } // only when shielded: older fights keep their hashes
    if (u.kind === 'familiar') { h = hashInt(h, u.owner ?? -1); h = hashInt(h, u.life ?? 0); }
  }
  for (const z of f.fields) {
    h = hashInt(h, z.x); h = hashInt(h, z.y); h = hashInt(h, z.until); h = hashInt(h, z.owner);
    for (const c of z.count) { h = hashInt(h, c.unit); h = hashInt(h, c.n); }
  }
  for (const s of f.seats) for (const r of s.runes) h = hashInt(h, r.count);
  return h;
}

// --- geometry ----------------------------------------------------------------

function unitAt(f: Fight, x: number, y: number): Unit | null {
  for (const u of f.units) if (u.alive && u.x === x && u.y === y) return u;
  return null;
}

/** Tiles a player can step to this turn: up to 2 steps in any of 8 directions through free tiles. */
export function legalMoves(f: Fight, who = 0): { x: number; y: number }[] {
  const pl = f.units[who];
  const out: { x: number; y: number }[] = [];
  const seen = new Set<number>([pl.y * ARENA_W + pl.x]);
  let frontier = [{ x: pl.x, y: pl.y }];
  for (let step = 0; step < 2; step++) {
    const next: { x: number; y: number }[] = [];
    for (const c of frontier) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const x = c.x + dx, y = c.y + dy;
        if (!inArena(x, y) || seen.has(y * ARENA_W + x) || unitAt(f, x, y)) continue;
        seen.add(y * ARENA_W + x);
        out.push({ x, y });
        next.push({ x, y });
      }
    }
    frontier = next;
  }
  return out;
}

export function rangeOf(f: Fight, caster: Unit, stype: string): number {
  const r = TYPE_RANGE[stype] ?? 0;
  return isSeat(caster) && caster.st[ST_BLINDED] > 0 && r > 2 ? 2 : r;
}

/** The tiles a beam from (fx,fy) through (tx,ty) crosses, nearest first. */
export function beamTiles(fx: number, fy: number, tx: number, ty: number, range: number): { x: number; y: number }[] {
  const dx = tx - fx, dy = ty - fy;
  const adx = dx < 0 ? -dx : dx, ady = dy < 0 ? -dy : dy;
  const n = adx > ady ? adx : ady;
  const out: { x: number; y: number }[] = [];
  if (n === 0) return out;
  for (let i = 1; i <= range; i++) {
    const x = fx + rdiv(i * dx, n), y = fy + rdiv(i * dy, n);
    if (!inArena(x, y)) break;
    out.push({ x, y });
  }
  return out;
}

/** Ids of the units a spell of this type would reach, nearest first. Empty = the cast is not allowed. */
export function targetsFrom(f: Fight, caster: Unit, fx: number, fy: number, stype: string, tx: number, ty: number): number[] {
  if (!inArena(tx, ty)) return [];
  const range = rangeOf(f, caster, stype);
  const foes = f.units.filter((u) => u.alive && u.side !== caster.side);
  if (stype === 'beam') {
    const out: number[] = [];
    for (const t of beamTiles(fx, fy, tx, ty, range)) for (const u of foes) if (u.x === t.x && u.y === t.y) out.push(u.id);
    return out;
  }
  if (cheb(fx, fy, tx, ty) > range) return [];
  if (MULTI_TYPES.includes(stype)) {
    return foes.filter((u) => cheb(u.x, u.y, tx, ty) <= 1)
      .sort((a, b) => cheb(fx, fy, a.x, a.y) - cheb(fx, fy, b.x, b.y) || a.id - b.id)
      .map((u) => u.id);
  }
  for (const u of foes) if (u.x === tx && u.y === ty) return [u.id];
  return [];
}

// --- damage ------------------------------------------------------------------

function resistPct(f: Fight, target: Unit, el: number): number {
  if (target.kind === 'familiar') return 0;
  if (isSeat(target)) {
    let r = 0;
    for (const d of f.seats[target.id].setup.defs) if (d.kind === 'res' && (d.element === -1 || d.element === el)) r += d.value;
    return r > 75 ? 75 : r;
  }
  const rule = COLOR_RULES[target.color];
  if (!rule) return 0;
  return rule.resistEl === el ? RESIST_PCT : rule.weakEl === el ? WEAK_ELEMENT_PCT : 0;
}

/** Flat defence a hit on this unit is reduced by: its own, a player's armour, and any shield. */
function defenceOf(f: Fight, u: Unit): number {
  let d = u.def + u.ward;
  if (isSeat(u)) for (const m of f.seats[u.id].setup.defs) if (m.kind === 'def') d += m.value;
  return d;
}

function levelPct(caster: Unit): number {
  return (caster.side === 0 ? PLAYER_LEVEL_PCT : MONSTER_LEVEL_PCT) * (caster.level - 1);
}

/** Damage of one hit effect. skill is 0 for staff, monster and field-pulse hits that already carry it. */
function hitDamage(f: Fight, caster: Unit, target: Unit, stype: string, el: number, power: number, skill: number, fromRune: boolean): { dmg: number; tag: number } {
  const flats: number[] = [], pcts: number[] = [levelPct(caster)], mults: number[] = [TYPE_MULT[stype] ?? 10000];
  if (caster.st[ST_WEAKENED] > 0) mults.push(7000);
  let def = target.def + target.ward;
  const resists: number[] = [];
  const elRes = resistPct(f, target, el);
  resists.push(elRes);
  let tag = elRes < 0 ? 1 : elRes > 0 ? -1 : 0;
  if (isSeat(caster)) {
    const p = f.seats[caster.id].setup;
    if (fromRune) { flats.push(staffBonus(p.staffTier)); pcts.push(SKILL_PCT[skill] ?? 0); }
    for (const m of p.mods) {
      if ((m.element !== -1 && m.element !== el) || (m.stype !== '' && m.stype !== stype)) continue;
      if (m.kind === 'flat') flats.push(m.value); else if (m.kind === 'pct') pcts.push(m.value); else mults.push(m.value);
    }
    const rule = COLOR_RULES[target.color];
    if (rule && rule.weakType === stype) { resists.push(WEAK_TYPE_PCT); if (tag === 0) tag = 1; }
  } else if (isSeat(target)) {
    for (const d of f.seats[target.id].setup.defs) if (d.kind === 'def') def += d.value;
  }
  return { dmg: damage({ base: power, flats, pcts, mults, cap: DAMAGE_CAP, def, resists, min: 1 }), tag };
}

/** `by` is the unit that caused it (-1 when nobody did): damage is counted for the player who dealt it. */
function deal(f: Fight, target: Unit, dmg: number, el: number, tag: number, src: string, by: number) {
  if (!target.alive) return;
  target.hp -= dmg;
  if (target.hp < 0) target.hp = 0;
  if (isSeat(target)) f.seats[target.id].stats.taken += dmg;
  else if (by >= 0 && by < f.seats.length) f.seats[by].stats.dealt += dmg;
  f.events.push({ t: 'hit', id: target.id, dmg, el, tag, hp: target.hp, s: src });
  if (target.hp === 0) {
    target.alive = false;
    if (target.side === 1) f.stats.kills.push(target.kind);
    f.events.push({ t: 'die', id: target.id });
  }
}

function applyEffects(f: Fight, caster: Unit, stype: string, effects: Effect[], skill: number, fromRune: boolean) {
  for (const e of effects) {
    const target = f.units[e.target];
    if (!target || !target.alive) continue;
    if (e.k === 'hit') {
      const r = hitDamage(f, caster, target, stype, e.a, e.b, skill, fromRune);
      deal(f, target, r.dmg, e.a, r.tag, 'spell', creditOf(caster));
    } else if (e.k === 'afflict') {
      if (e.a === ST_STUNNED && target.stunImmune > 0) { f.events.push({ t: 'immune', id: target.id, st: e.a }); continue; }
      if (e.b > target.st[e.a]) target.st[e.a] = e.b;
      if (DOT_BASE[e.a] > 0) target.pot[e.a] = idiv(DOT_BASE[e.a] * (100 + levelPct(caster)), 100);
      target.by[e.a] = creditOf(caster);
      f.events.push({ t: 'status', id: target.id, st: e.a, turns: target.st[e.a] });
    } else if (e.k === 'summon') {
      if (isSeat(caster)) summon(f, caster, e.a, e.b);
    } else if (e.k === 'shield') {
      // A new shield replaces a weaker one; it never adds up with another.
      if (e.a >= target.ward) { target.ward = e.a; target.wardTurns = e.b; }
      else if (e.b > target.wardTurns) target.wardTurns = e.b;
      f.events.push({ t: 'shield', id: target.id, n: target.ward, turns: target.wardTurns });
    } else if (e.k === 'shove') {
      const dx = sign(target.x - caster.x), dy = sign(target.y - caster.y);
      if (dx === 0 && dy === 0) continue;
      const fx = target.x, fy = target.y;
      for (let i = 0; i < e.a; i++) {
        const x = target.x + dx, y = target.y + dy;
        if (!inArena(x, y) || unitAt(f, x, y)) break;
        target.x = x; target.y = y;
      }
      if (target.x !== fx || target.y !== fy) f.events.push({ t: 'shove', id: target.id, x: target.x, y: target.y, fx, fy });
    } else {
      const ok = target.side === 1 && !MONSTERS[target.kind]?.boss && target.kind !== 'dummy' && target.hp * 4 <= target.maxhp;
      if (ok) { target.alive = false; target.captured = true; f.stats.captures.push(target.kind); }
      f.events.push({ t: 'capture', id: target.id, ok });
    }
  }
}

/** What a spell cast by this unit may ask about the fight. Exported for the debugger, which runs a spell outside a turn. */
export function makeHost(f: Fight, caster: Unit): VmHost {
  const U = (id: number): Unit | undefined => f.units[id];
  return {
    dist: (a, b) => { const p = U(a), q = U(b); return p && q ? cheb(p.x, p.y, q.x, q.y) : 0; },
    hp: (u) => U(u)?.hp ?? 0,
    maxhp: (u) => U(u)?.maxhp ?? 0,
    mana: (u) => U(u)?.mana ?? 0,
    speed: (u) => U(u)?.speed ?? 0,
    has: (u, s) => { const p = U(u); return !!p && p.st[s] > 0; },
    resist: (u, e) => { const p = U(u); return p ? resistPct(f, p, e) : 0; },
    color: (u) => U(u)?.color ?? -1,
    level: (u) => U(u)?.level ?? 0,
    def: (u) => { const p = U(u); return p ? defenceOf(f, p) : 0; },
    turn: () => caster.turns,
    rand: (n) => f.rng.int(n),
  };
}

function cast(f: Fight, caster: Unit, prog: Program, stype: string, budget: number, targets: number[], tx: number, ty: number, skill: number, fromRune: boolean): VmResult {
  const res = run(prog, { budget, self: caster.id, targets, host: makeHost(f, caster), halfStatus: stype === 'curse' });
  if (!res.ok) {
    if (isSeat(caster)) f.seats[caster.id].stats.fizzles++;
    f.events.push({ t: 'fizzle', id: caster.id, s: res.fizzle ?? '', used: res.used });
    return res;
  }
  const el = res.effects.find((e) => e.k === 'hit')?.a ?? -1;
  f.events.push({ t: 'cast', id: caster.id, s: stype, el, x: tx, y: ty, fx: caster.x, fy: caster.y, list: targets.slice(), used: res.used });
  applyEffects(f, caster, stype, res.effects, skill, fromRune);
  if (stype === 'field') {
    const hits: { unit: number; list: number[][] }[] = [];
    for (const e of res.effects) {
      if (e.k !== 'hit') continue;
      let h = hits.find((x) => x.unit === e.target);
      if (!h) { h = { unit: e.target, list: [] }; hits.push(h); }
      h.list.push([e.a, e.b]);
    }
    if (hits.length > 0) {
      const first = hits.find((h) => h.unit === targets[0]) ?? hits[0];
      f.fields.push({
        x: tx, y: ty, owner: caster.id, el, until: f.tick + FIELD_TICKS, skill, rune: fromRune, hits, def: first.list,
        count: hits.map((h) => ({ unit: h.unit, n: 1 })),
      });
      f.events.push({ t: 'field', x: tx, y: ty, el, ok: true });
    }
  }
  return res;
}

// --- turns -------------------------------------------------------------------

function endTurn(f: Fight, u: Unit, compute: number, skipped: boolean) {
  let d = delayTicks(compute, u.speed);
  if (u.st[ST_FROZEN] > 0) d *= 2;
  u.bar = d;
  u.barMax = d;
  f.events.push({ t: 'bar', id: u.id, n: d });
  for (let s = 0; s < 6; s++) if (u.st[s] > 0) { u.st[s]--; if (u.st[s] === 0) f.events.push({ t: 'status', id: u.id, st: s, turns: 0 }); }
  if (!skipped && u.stunImmune > 0) u.stunImmune--;
}

/** Start-of-turn upkeep. Returns false when the unit lost its turn (stunned) or died. */
function beginTurn(f: Fight, u: Unit): boolean {
  u.turns++;
  // shield(p, 1) holds until the start of your next turn: it is counted down here, not at the end of the turn it was cast in.
  if (u.wardTurns > 0) {
    u.wardTurns--;
    if (u.wardTurns === 0) { u.ward = 0; f.events.push({ t: 'shield', id: u.id, n: 0, turns: 0 }); }
  }
  for (const s of [ST_BURNING, ST_POISONED]) {
    if (u.alive && u.st[s] > 0) {
      const el = DOT_ELEMENT[s];
      const r = resistPct(f, u, el);
      deal(f, u, damage({ base: u.pot[s], flats: [], pcts: [], mults: [], cap: DAMAGE_CAP, def: 0, resists: [r], min: 1 }), el, r < 0 ? 1 : r > 0 ? -1 : 0, s === ST_BURNING ? 'burn' : 'poison', u.by[s]);
    }
  }
  for (const z of f.fields) {
    if (!u.alive) break;
    const owner = f.units[z.owner];
    if (!owner || owner.side === u.side || cheb(u.x, u.y, z.x, z.y) > 1) continue;
    let c = z.count.find((x) => x.unit === u.id);
    if (!c) { c = { unit: u.id, n: 0 }; z.count.push(c); }
    if (c.n >= FIELD_PULSES) continue;
    c.n++;
    const own = z.hits.find((h) => h.unit === u.id);
    for (const [el, power] of own ? own.list : z.def) {
      if (!u.alive) break;
      const r = hitDamage(f, owner, u, 'field', el, power, z.skill, z.rune);
      deal(f, u, r.dmg, el, r.tag, 'field', z.owner);
    }
  }
  if (!u.alive) { checkEnd(f); return false; }
  if (u.st[ST_STUNNED] > 0) {
    // A stunned unit loses this turn, then cannot be stunned again for its next 2 turns.
    u.st[ST_STUNNED] = 0;
    f.events.push({ t: 'skip', id: u.id });
    endTurn(f, u, 0, true);
    u.stunImmune = 2;
    return false;
  }
  return true;
}

/** The player a monster goes for: the nearest one standing; on a tie the one in the lower seat. */
function nearestPlayer(f: Fight, u: Unit): Unit | null {
  let best: Unit | null = null, score = 0;
  for (const p of f.units) {
    if (p.side !== 0 || !p.alive) continue;
    const d = cheb(u.x, u.y, p.x, p.y) * 100 + Math.abs(u.x - p.x) + Math.abs(u.y - p.y);
    if (!best || d < score) { best = p; score = d; }
  }
  return best;
}

function monsterTurn(f: Fight, u: Unit) {
  const kind = MONSTERS[u.kind];
  if (!u.prog) { endTurn(f, u, 0, false); u.bar = 1 << 28; u.barMax = u.bar; return; }
  const pl = nearestPlayer(f, u);
  if (!pl) { endTurn(f, u, kind.weight, false); return; }
  const range = TYPE_RANGE[u.ptype] ?? 1;
  for (let step = 0; step < kind.move && cheb(u.x, u.y, pl.x, pl.y) > range; step++) {
    let bx = u.x, by = u.y;
    let best = cheb(u.x, u.y, pl.x, pl.y) * 100 + Math.abs(u.x - pl.x) + Math.abs(u.y - pl.y);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const x = u.x + dx, y = u.y + dy;
      if (!inArena(x, y) || unitAt(f, x, y)) continue;
      const score = cheb(x, y, pl.x, pl.y) * 100 + Math.abs(x - pl.x) + Math.abs(y - pl.y);
      if (score < best) { best = score; bx = x; by = y; }
    }
    if (bx === u.x && by === u.y) break;
    f.events.push({ t: 'move', id: u.id, x: bx, y: by, fx: u.x, fy: u.y });
    u.x = bx; u.y = by;
  }
  if (cheb(u.x, u.y, pl.x, pl.y) <= range) {
    if (u.st[ST_BLINDED] > 0 && f.rng.int(2) === 0) f.events.push({ t: 'miss', id: u.id });
    else cast(f, u, u.prog, u.ptype, RUNE_BUDGET, [pl.id], pl.x, pl.y, 0, false);
  }
  endTurn(f, u, kind.weight, false);
}

/** Calls a seat's familiar onto a free tile beside them. A seat has one familiar at most: a new one sends the old one away. */
function summon(f: Fight, caster: Unit, el: number, power: number) {
  for (const u of f.units) {
    if (u.alive && u.kind === 'familiar' && u.owner === caster.id) { u.alive = false; f.events.push({ t: 'die', id: u.id, s: 'fade' }); }
  }
  let x = -1, y = -1;
  for (let dy = -1; dy <= 1 && x < 0; dy++) for (let dx = 1; dx >= -1; dx--) {
    if (dx === 0 && dy === 0) continue;
    const tx = caster.x + dx, ty = caster.y + dy;
    if (inArena(tx, ty) && !unitAt(f, tx, ty)) { x = tx; y = ty; break; }
  }
  if (x < 0) { f.events.push({ t: 'summon', id: caster.id, ok: false }); return; }
  const hp = familiarHp(power);
  const d = delayTicks(FAMILIAR_WAIT, 100);
  const id = f.units.length;
  f.units.push({
    id, side: 0, kind: 'familiar', name: 'Familiar', level: caster.level, color: -1, x, y,
    hp, maxhp: hp, speed: 100, bar: d, barMax: d, mana: 0,
    st: [0, 0, 0, 0, 0, 0], pot: [0, 0, 0, 0, 0, 0], by: [-1, -1, -1, -1, -1, -1], stunImmune: 0, turns: 0,
    alive: true, captured: false, fled: false, prog: null, ptype: 'bolt', def: 0, ward: 0, wardTurns: 0,
    owner: caster.id, famEl: el, famPower: power, life: SUMMON_TURNS, famProg: f.seats[caster.id]?.familiar ?? null,
  });
  f.events.push({ t: 'summon', id, ok: true, x, y, el, n: hp, list: [caster.id] });
}

/** A familiar's turn: walk towards the nearest monster, bolt it if it is close enough, and fade after its last bolt. */
function familiarTurn(f: Fight, u: Unit) {
  let foe: Unit | null = null, score = 0;
  for (const m of f.units) {
    if (m.side !== 1 || !m.alive) continue;
    const d = cheb(u.x, u.y, m.x, m.y) * 100 + Math.abs(u.x - m.x) + Math.abs(u.y - m.y);
    if (!foe || d < score) { foe = m; score = d; }
  }
  if (foe) {
    for (let step = 0; step < FAMILIAR_MOVE && cheb(u.x, u.y, foe.x, foe.y) > FAMILIAR_RANGE; step++) {
      let bx = u.x, by = u.y;
      let best = cheb(u.x, u.y, foe.x, foe.y) * 100 + Math.abs(u.x - foe.x) + Math.abs(u.y - foe.y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const x = u.x + dx, y = u.y + dy;
        if (!inArena(x, y) || unitAt(f, x, y)) continue;
        const s = cheb(x, y, foe.x, foe.y) * 100 + Math.abs(x - foe.x) + Math.abs(y - foe.y);
        if (s < best) { best = s; bx = x; by = y; }
      }
      if (bx === u.x && by === u.y) break;
      f.events.push({ t: 'move', id: u.id, x: bx, y: by, fx: u.x, fy: u.y });
      u.x = bx; u.y = by;
    }
    if (cheb(u.x, u.y, foe.x, foe.y) <= FAMILIAR_RANGE && u.famProg) {
      // its owner's program, aimed at the monster it walked to, with one bolt's worth of compute
      if (u.st[ST_BLINDED] > 0 && f.rng.int(2) === 0) f.events.push({ t: 'miss', id: u.id });
      else cast(f, u, u.famProg, 'familiar', familiarBudget(u.famPower ?? 0), [foe.id], foe.x, foe.y, 0, false);
      u.life = (u.life ?? 1) - 1;
    } else if (cheb(u.x, u.y, foe.x, foe.y) <= FAMILIAR_RANGE) {
      const el = u.famEl ?? 0;
      f.events.push({ t: 'cast', id: u.id, s: 'bolt', el, x: foe.x, y: foe.y, fx: u.x, fy: u.y, list: [foe.id], used: FAMILIAR_WAIT });
      if (u.st[ST_BLINDED] > 0 && f.rng.int(2) === 0) f.events.push({ t: 'miss', id: u.id });
      else {
        const r = hitDamage(f, u, foe, 'bolt', el, u.famPower ?? 0, 0, false);
        deal(f, foe, r.dmg, el, r.tag, 'spell', u.owner ?? -1);
      }
      u.life = (u.life ?? 1) - 1;
    }
  }
  endTurn(f, u, FAMILIAR_WAIT, false);
  if ((u.life ?? 0) <= 0 && u.alive) { u.alive = false; f.events.push({ t: 'die', id: u.id, s: 'fade' }); }
}

function checkEnd(f: Fight) {
  if (f.over) return;
  // lost only when every player is down; a player who is down still shares a win. Familiars do not hold a fight.
  if (!f.units.some((u) => isSeat(u) && u.alive)) {
    f.over = f.units.every((u) => !isSeat(u) || u.fled) ? 'flee' : 'lose';
    for (const u of f.units) if (u.kind === 'familiar' && u.alive) u.alive = false;
  }
  else if (!f.units.some((u) => u.side === 1 && u.alive)) f.over = 'win';
  if (f.over) { f.awaiting = false; f.turn = -1; f.events.push({ t: 'end', s: f.over }); }
}

/** Runs the simulation until a player must choose, or the fight ends. */
export function advance(f: Fight) {
  while (!f.over && !f.awaiting) {
    let ready: Unit | null = null;
    for (const u of f.units) if (u.alive && u.bar <= 0) { ready = u; break; }
    if (ready) {
      if (!beginTurn(f, ready)) continue;
      if (isSeat(ready)) { f.awaiting = true; f.turn = ready.id; f.events.push({ t: 'ready', id: ready.id }); return; }
      if (ready.kind === 'familiar') familiarTurn(f, ready); else monsterTurn(f, ready);
      checkEnd(f);
      continue;
    }
    f.tick++;
    for (const u of f.units) if (u.alive) u.bar--;
    for (let i = f.fields.length - 1; i >= 0; i--) {
      const z = f.fields[i];
      if (f.tick >= z.until) { f.fields.splice(i, 1); f.events.push({ t: 'field', x: z.x, y: z.y, el: z.el, ok: false }); }
    }
    for (const u of f.units) if (u.side === 0 && u.alive && u.mana < MAX_MANA) u.mana++;
    f.hashes.push(stateHash(f));
    const last = f.events[f.events.length - 1];
    if (last && last.t === 'ticks') last.n = (last.n ?? 0) + 1; else f.events.push({ t: 'ticks', n: 1 });
    if (f.tick > 500000) { f.over = 'lose'; f.turn = -1; f.events.push({ t: 'end', s: 'lose' }); }
  }
}

/**
 * Applies a player's choice. Returns null when accepted, or the reason it was refused (nothing changes then).
 * `who` is the player choosing; a choice from anyone but the player whose turn it is is refused.
 */
export function act(f: Fight, a: Action, who: number = f.turn): string | null {
  if (f.over) return 'the fight is over';
  if (!f.awaiting || who !== f.turn) return 'it is not your turn';
  const pl = f.units[who];
  const seat = f.seats[who];
  if (a.k === 'flee') {
    f.actions.push(a);
    f.awaiting = false;
    f.turn = -1;
    pl.fled = true;
    if (f.units.some((u) => isSeat(u) && u.alive && u.id !== who)) {
      // the rest of the party fights on without this player
      pl.alive = false;
      f.events.push({ t: 'flee', id: who });
      for (const u of f.units) if (u.alive && u.kind === 'familiar' && u.owner === who) { u.alive = false; f.events.push({ t: 'die', id: u.id, s: 'fade' }); }
      advance(f);
      return null;
    }
    f.over = f.units.every((u) => !isSeat(u) || u.fled) ? 'flee' : 'lose';
    f.events.push({ t: 'end', s: f.over });
    return null;
  }
  let fx = pl.x, fy = pl.y;
  const moving = a.mx !== undefined && a.my !== undefined && (a.mx !== pl.x || a.my !== pl.y);
  if (moving) {
    if (!legalMoves(f, who).some((m) => m.x === a.mx && m.y === a.my)) return 'you cannot move there';
    fx = a.mx as number; fy = a.my as number;
  }
  let targets: number[] = [];
  if (a.k === 'rune') {
    const r = seat.runes[a.slot];
    if (!r || !r.prog) return 'there is no rune in that slot';
    if (r.count <= 0) return 'that stack of runes is used up';
    targets = targetsFrom(f, pl, fx, fy, r.type, a.tx, a.ty);
    if (targets.length === 0) return 'that rune reaches nothing there';
  } else if (a.k === 'staff') {
    if (!seat.staff) return 'your staff has no program';
    if (pl.mana < staffManaNeed(seat.setup.staffTier)) return 'not enough mana';
    targets = targetsFrom(f, pl, fx, fy, 'staff', a.tx, a.ty);
    if (targets.length === 0) return 'the staff reaches nothing there';
  }
  // accepted: from here on the state changes
  f.actions.push(a);
  f.awaiting = false;
  f.turn = -1;
  if (moving) { f.events.push({ t: 'move', id: who, x: fx, y: fy, fx: pl.x, fy: pl.y }); pl.x = fx; pl.y = fy; }
  let compute = 0;
  if (a.k === 'rune') {
    const r = seat.runes[a.slot];
    r.count--;
    seat.stats.used[a.slot]++;
    seat.stats.uses[r.type] = (seat.stats.uses[r.type] ?? 0) + 1;
    compute = cast(f, pl, r.prog as Program, r.type, RUNE_BUDGET, targets, a.tx, a.ty, r.skill, true).used;
  } else if (a.k === 'staff') {
    const res = cast(f, pl, seat.staff as Program, 'staff', seat.staffBudget, targets, a.tx, a.ty, 0, false);
    compute = res.used;
    seat.stats.staffCasts++;
    pl.mana -= idiv(res.used + 1, 2);
    if (pl.mana < 0) pl.mana = 0;
    f.events.push({ t: 'mana', id: who, n: pl.mana });
  }
  endTurn(f, pl, compute, false);
  checkEnd(f);
  advance(f);
  return null;
}

/** Re-runs a fight from its setup and recorded actions. Each action belongs to whoever's turn it is: the list alone is enough. */
export function replay(setup: FightSetup, actions: readonly Action[]): Fight {
  const g = createFight(setup);
  for (const a of actions) {
    const err = act(g, a);
    if (err) throw new Error('replay refused an action: ' + err);
  }
  return g;
}

/** True when replaying the fight reproduces every per-tick hash and the same outcome. */
export function verifyReplay(f: Fight): { ok: boolean; ticks: number; firstDiff: number } {
  const g = replay(f.setup, f.actions);
  const firstDiff = firstHashDiff(f.hashes, g.hashes);
  return { ok: firstDiff === -1 && g.over === f.over, ticks: f.hashes.length, firstDiff };
}

/** Index of the first tick whose hash differs between two runs, or where one run stops short. -1 when they agree. */
export function firstHashDiff(a: readonly number[], b: readonly number[]): number {
  const n = a.length > b.length ? a.length : b.length;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return -1;
}

export { sortMods };
