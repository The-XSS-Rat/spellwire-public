// Levels, skills, enchanting, loot and the shop. Pure functions over a Save; all randomness comes from the save's seed.
import { Rng, mix } from '../rng.ts';
import { build } from '../lang/compiler.ts';
import { RUNE_TYPES } from '../lang/words.ts';
import { RULES_VERSION, MAX_PARTY, outcomeOf } from '../combat/engine.ts';
import type { Fight, FightSetup, PlayerSetup } from '../combat/engine.ts';
import { sortMods } from '../combat/damage.ts';
import type { Mod, DefMod } from '../combat/damage.ts';
import { makeItem } from './items.ts';
import type { Item } from './items.ts';
import type { Save, Stack } from './save.ts';
import { STARTER_STAFF, BEST_MAX } from './save.ts';
import { idiv } from '../lang/costs.ts';
import { FREE_LEVEL } from './tier.ts';
import { skillLevels, skillUpsSince, trainInFight } from './skills.ts';
import { LESSONS } from '../learn/lessons.ts';
import { lessonState, passWrite, passReview, unlockedByLessons, markUsed, markSpecial, dueReviews } from '../learn/state.ts';
import { build as buildSpell } from '../lang/compiler.ts';

export const MAX_LEVEL = 20;
export const BELT_SIZE = 6;
export const HIDE_PRICE = 5;
export const RUNE_PRICE = 16 * HIDE_PRICE; // an empty rune costs 16 hides' worth
export const STAFF_PRICES = [0, 150, 400, 900, 1800]; // price of tier 2, 3, 4, 5
export const SKILL_L2 = 25, SKILL_L3 = 100;   // casts: levels 10 and 20 of that rune type's skill (skills.ts lays its curve on these)

/** Total xp needed to reach a level. */
export function xpForLevel(level: number): number { return 20 * (level - 1) * level; }
export function maxHp(level: number): number { return 120 + 18 * (level - 1); }
export function skillLevel(uses: number): number { return uses >= SKILL_L3 ? 3 : uses >= SKILL_L2 ? 2 : 1; }
export function skillOf(save: Save, type: string): number { return skillLevel(save.skillUses[type] ?? 0); }

/** The lockable words this player may use: the ones their Academy lessons have unlocked. null = every word (the testing game). */
export function unlocked(save: Save): Set<string> | null { return save.testing ? null : unlockedByLessons(save); }

export function wornMods(save: Save): { mods: Mod[]; defs: DefMod[] } {
  const mods: Mod[] = [], defs: DefMod[] = [];
  for (const it of save.items) if (it.worn) { mods.push(...it.mods); defs.push(...it.defs); }
  return { mods: sortMods(mods), defs: sortMods(defs) };
}

export function beltStacks(save: Save): Stack[] {
  const out: Stack[] = [];
  for (const id of save.belt) { const s = save.stacks.find((x) => x.id === id); if (s) out.push(s); }
  return out;
}

export function playerSetup(save: Save): PlayerSetup {
  const w = wornMods(save);
  return {
    level: save.level, maxhp: maxHp(save.level), speed: 100,
    staffSrc: save.staffSrc, staffTier: save.staffTier, familiarSrc: save.familiarSrc ?? '',
    runes: beltStacks(save).map((s) => ({ name: s.name, src: s.src, count: s.count, skill: skillOf(save, s.type) })),
    mods: w.mods, defs: w.defs,
  };
}

const START_SPOTS = [[8, 3], [8, 1], [8, 5], [9, 2], [9, 4], [10, 3]];
/** Where the players of a party stand at the start: seat 0 where a player alone always stood. */
export const PARTY_SPOTS = [[1, 3], [1, 1], [1, 5], [0, 3]];

type Group = { kind: string; level: number }[];
const pack = (group: Group) => group.slice(0, 6).map((g, i) => ({ kind: g.kind, level: g.level, x: START_SPOTS[i][0], y: START_SPOTS[i][1] }));

export function fightSetup(save: Save, group: Group): FightSetup {
  return {
    rules: RULES_VERSION,
    seed: mix(save.seed, save.fights + 1),
    player: playerSetup(save),
    px: 1, py: 3,
    monsters: pack(group),
  };
}

/** A fight for a party: the first save is seat 0. The seed is the caller's (the server picks it), never a member's. */
export function partySetup(saves: Save[], group: Group, seed: number): FightSetup {
  if (saves.length < 1 || saves.length > MAX_PARTY) throw new Error(`a party is 1 to ${MAX_PARTY} players`);
  const setup: FightSetup = {
    rules: RULES_VERSION, seed,
    player: playerSetup(saves[0]),
    px: PARTY_SPOTS[0][0], py: PARTY_SPOTS[0][1],
    monsters: pack(group),
  };
  if (saves.length > 1) setup.allies = saves.slice(1).map((s, i) => ({ player: playerSetup(s), x: PARTY_SPOTS[i + 1][0], y: PARTY_SPOTS[i + 1][1] }));
  return setup;
}

// --- enchanting ----------------------------------------------------------------

export type EnchantResult = { ok: true; stack: Stack; made: number } | { ok: false; why: string };

/** How many runes one empty rune becomes: 50, then 100–150, then 200–300 by skill level. */
export function stackSize(save: Save, skill: number): number {
  const rng = new Rng(mix(save.seed, 7000 + save.enchants));
  return skill >= 3 ? rng.range(200, 300) : skill === 2 ? rng.range(100, 150) : 50;
}

export function enchant(save: Save, spellId: number): EnchantResult {
  const sp = save.spells.find((s) => s.id === spellId);
  if (!sp) return { ok: false, why: 'that spell is not in your spellbook' };
  if (save.empties < 1) return { ok: false, why: 'you have no empty rune — win fights or buy one in the shop' };
  const b = build(sp.src, unlocked(save));
  if (!b.ok || !b.info) return { ok: false, why: 'the spell has a mistake — fix it in the spellbook first' };
  if (!(RUNE_TYPES as readonly string[]).includes(b.info.type)) return { ok: false, why: `${b.info.type} spells are not made into runes` };
  const made = stackSize(save, skillOf(save, b.info.type));
  save.enchants++;
  save.empties--;
  let stack = save.stacks.find((s) => s.src === sp.src);
  if (stack) stack.count += made;
  else {
    stack = { id: save.nextId++, name: b.info.name, type: b.info.type, element: b.info.element, src: sp.src, count: made };
    save.stacks.push(stack);
    if (save.belt.length < BELT_SIZE) save.belt.push(stack.id);
  }
  return { ok: true, stack, made };
}

export function setStaff(save: Save, spellId: number): string | null {
  const sp = save.spells.find((s) => s.id === spellId);
  if (!sp) return 'that spell is not in your spellbook';
  const b = build(sp.src, unlocked(save));
  if (!b.ok || !b.info) return 'the spell has a mistake';
  if (b.info.type !== 'staff') return 'only a staff spell can be loaded into the staff';
  save.staffSrc = sp.src;
  return null;
}

export function setFamiliar(save: Save, spellId: number): string | null {
  const sp = save.spells.find((s) => s.id === spellId);
  if (!sp) return 'that spell is not in your spellbook';
  const b = build(sp.src, unlocked(save));
  if (!b.ok || !b.info) return 'the spell has a mistake';
  if (b.info.type !== 'familiar') return 'only a familiar spell can be given to your familiars';
  save.familiarSrc = sp.src;
  return null;
}

export function toggleBelt(save: Save, stackId: number): string | null {
  const i = save.belt.indexOf(stackId);
  if (i >= 0) { save.belt.splice(i, 1); return null; }
  if (save.belt.length >= BELT_SIZE) return `you can carry ${BELT_SIZE} stacks — take one off first`;
  save.belt.push(stackId);
  return null;
}

// --- after a fight ---------------------------------------------------------------

export interface FightReport {
  result: 'win' | 'lose' | 'flee';
  xp: number;
  hides: number;
  empties: number;
  item: Item | null;
  levels: number[];     // levels reached
  limit?: boolean;      // a free account at its level limit with a level's worth of xp waiting
  mastered: string[];   // titles of lessons whose idea was used in this won fight
  reviewsDue: number;   // Academy reviews waiting
  skillUps: { skill: string; level: number }[];   // skills that rose a level in this fight (skills.ts)
  runesUsed: number;
  firsts: string[];     // monster kinds beaten for the first time
  /** xp from kills as a share of what equal-level monsters would pay, when it is not 100. */
  xpPct?: number;
  /** A win's time against this kind of pack, and the best before it. */
  best?: { key: string; kind: string; count: number; same: boolean; ticks: number; prev: number | null };
}

/** How much of a kill's xp a player gets for a monster `gap` levels above them (negative: below). */
export function gapPct(gap: number): number {
  const p = 100 + 20 * gap;
  return p < 25 ? 25 : p > 200 ? 200 : p;
}

/**
 * Books a finished fight into one player's save: runes used up, skills, and for a win the xp, drops and lesson marks.
 * In a party every player is booked separately with their own seat: their own runes and casts, the party's kills.
 */
export function applyFight(save: Save, f: Fight, seat = 0): FightReport {
  const stats = f.seats[seat].stats;
  const result = outcomeOf(f, seat) ?? 'flee';
  const rep: FightReport = { result, xp: 0, hides: 0, empties: 0, item: null, levels: [], mastered: [], reviewsDue: 0, skillUps: [], runesUsed: 0, firsts: [] };
  const skillsBefore = skillLevels(save);
  const done = () => { rep.skillUps = skillUpsSince(skillsBefore, save); return rep; };
  save.fights++;
  // runes are used up, win or lose
  const belt = beltStacks(save);
  const castSources = belt.filter((_, i) => (stats.used[i] ?? 0) > 0).map((b) => b.src);
  stats.used.forEach((n, i) => {
    const s = belt[i];
    if (!s || n <= 0) return;
    rep.runesUsed += n;
    s.count -= n;
    if (s.count <= 0) {
      save.stacks = save.stacks.filter((x) => x.id !== s.id);
      save.belt = save.belt.filter((id) => id !== s.id);
    }
  });
  // skills grow with use
  for (const type of Object.keys(stats.uses).sort()) save.skillUses[type] = (save.skillUses[type] ?? 0) + stats.uses[type];
  trainInFight(save, f, seat, castSources, result === 'win');
  rep.reviewsDue = dueReviews(save).length;
  if (result !== 'win') return done();

  save.wins++;
  const rng = new Rng(mix(save.seed, 9000 + save.fights));
  const levelOf = (kind: string): number => {
    let best = 1;
    for (const u of f.units) if (u.side === 1 && u.kind === kind && u.level > best) best = u.level;
    return best;
  };
  // kills pay by level, scaled by how far the monster stands above or below the player
  // The share is worked out over the whole pack and rounded once, so the report can name the rule's own number.
  let raw = 0, scaled = 0, kills = 0;
  for (const u of f.units) {
    if (u.side !== 1 || u.alive) continue;
    const xp = 8 * u.level;
    raw += xp; scaled += xp * gapPct(u.level - save.level); kills++;
    rep.hides += u.captured ? 3 : 1;
  }
  if (raw > 0) {
    const got = idiv(scaled, 100);
    rep.xp += got < kills ? kills : got; // never less than 1 a kill
    const pct = idiv(scaled + idiv(raw, 2), raw);
    if (pct !== 100) rep.xpPct = pct;
  }
  // a personal best for this kind of pack: the leading monster and how many there were
  const pack = f.units.filter((u) => u.side === 1);
  if (pack.length > 0) {
    const kind = pack[0].kind, key = `${kind}x${pack.length}`;
    save.best = save.best ?? {};
    const prev = save.best[key] ?? null;
    if ((prev === null && Object.keys(save.best).length < BEST_MAX) || (prev !== null && f.tick < prev)) save.best[key] = f.tick;
    rep.best = { key, kind, count: pack.length, same: pack.every((u) => u.kind === kind), ticks: f.tick, prev };
  }
  for (const kind of [...stats.kills, ...stats.captures]) {
    if (save.seen.includes(kind)) continue;
    save.seen.push(kind);
    rep.firsts.push(kind);
    rep.xp += 30 + 10 * levelOf(kind);
    rep.empties++;
  }
  for (const kind of stats.captures) {
    if (save.captured.includes(kind)) continue;
    save.captured.push(kind);
    rep.empties++;
  }
  // pity timers: about 1 win in 10, always by the 15th
  save.sinceRune++;
  if (save.sinceRune >= 15 || rng.int(10) === 0) { rep.empties++; save.sinceRune = 0; }
  // coded equipment only starts dropping once the Academy has taught charms, and never asks for more than was taught
  const charmsTaught = save.testing || !!save.lessons.charm?.write;
  if (charmsTaught) save.sinceItem++;
  if (charmsTaught && (save.sinceItem >= 15 || rng.int(10) === 0)) {
    rep.item = makeItem(save.nextId++, save.level, rng, save.testing || save.lessons.loops?.write ? 3 : 2);
    save.items.push(rep.item);
    save.sinceItem = 0;
  }
  // "use it in a fight": the fourth step of every lesson finishes here
  const usedNow = markUsed(save, castSources);
  if (stats.staffCasts > 0 && save.staffSrc !== STARTER_STAFF) { const m = markSpecial(save, 'staff'); if (m) usedNow.push(m); }
  rep.mastered = usedNow.map((id) => LESSONS.find((l) => l.id === id)?.title ?? id);
  rep.xp += 30 * usedNow.length;
  save.hides += rep.hides;
  save.empties += rep.empties;
  rep.levels = gainXp(save, rep.xp).levels;
  if (freeCapped(save)) rep.limit = true;
  return done();
}

export function gainXp(save: Save, xp: number): { levels: number[] } {
  const levels: number[] = [];
  save.xp += xp;
  // a free account keeps every xp it earns but stops rising at the free level (or where it already was, if higher)
  const top = save.free ? (save.level > FREE_LEVEL ? save.level : FREE_LEVEL) : MAX_LEVEL;
  while (save.level < top && save.xp >= xpForLevel(save.level + 1)) {
    save.level++;
    levels.push(save.level);
  }
  return { levels };
}

/** A free account that has earned its next level and may not take it: the moment to say what members get. */
export function freeCapped(save: Save): boolean {
  return !!save.free && save.level >= FREE_LEVEL && save.level < MAX_LEVEL && save.xp >= xpForLevel(save.level + 1);
}

// --- chests ------------------------------------------------------------------------

export interface ChestReward { xp: number; coins: number; empties: number; item: Item | null; levels: number[] }

/** Opening a chest is worth several wins. Even-numbered chests also hold equipment that needs no charm. */
export function openChestReward(save: Save, n: number, seconds: number, tries: number): ChestReward | null {
  const key = String(n);
  const st = save.chests[key] ?? { solved: false, tries: 0, seconds: 0, diff: 0, fun: 0 };
  save.chests[key] = st;
  st.tries = tries;
  st.seconds = seconds;
  if (st.solved) return null;
  st.solved = true;
  const rew: ChestReward = { xp: 50 * n, coins: 30 * n, empties: 1, item: null, levels: [] };
  if (n % 2 === 0) {
    const it = makeItem(save.nextId++, save.level + 2, new Rng(mix(save.seed, 5000 + n)));
    it.puzzle = null;
    it.solved = true;
    it.name = it.name.replace(/ Mk /, ' (chest) Mk ');
    save.items.push(it);
    rew.item = it;
  }
  save.coins += rew.coins;
  save.empties += rew.empties;
  rew.levels = gainXp(save, rew.xp).levels;
  return rew;
}

// --- shop ------------------------------------------------------------------------

export function sellHides(save: Save, n: number): number {
  const k = n > save.hides ? save.hides : n < 0 ? 0 : n;
  save.hides -= k;
  save.coins += k * HIDE_PRICE;
  return k;
}
export function buyRune(save: Save): string | null {
  if (save.coins < RUNE_PRICE) return `an empty rune costs ${RUNE_PRICE} coins`;
  save.coins -= RUNE_PRICE;
  save.empties++;
  return null;
}
export function buyStaff(save: Save): string | null {
  if (save.staffTier >= 5) return 'your staff is already the best there is';
  const price = STAFF_PRICES[save.staffTier];
  if (save.coins < price) return `the next staff costs ${price} coins`;
  save.coins -= price;
  save.staffTier++;
  return null;
}

// --- the Academy -------------------------------------------------------------------

export interface LessonReward { first: boolean; xp: number; empties: number; words: string[]; levels: number[]; hard: boolean }

/** Repairing a broken spell: a little xp the first time. */
export function completeRepair(save: Save, id: string): LessonReward {
  const st = lessonState(save, id);
  const first = !st.repair;
  st.repair = true; st.see = true;
  const xp = first ? 10 : 0;
  return { first, xp, empties: 0, words: [], levels: gainXp(save, xp).levels, hard: false };
}

/** Writing your own: unlocks the lesson's words and pays an empty rune to try the idea with. */
export function completeWrite(save: Save, id: string): LessonReward {
  const idx = LESSONS.findIndex((l) => l.id === id);
  const first = passWrite(save, id);
  if (!first) return { first, xp: 0, empties: 0, words: [], levels: [], hard: false };
  const xp = 20 + 5 * idx;
  save.empties += 1;
  return { first, xp, empties: 1, words: [...LESSONS[idx].unlocks], levels: gainXp(save, xp).levels, hard: lessonState(save, id).hard };
}

export function completeReview(save: Save, id: string, clean: boolean): LessonReward {
  passReview(save, id, clean);
  const xp = clean ? 15 : 5;
  return { first: true, xp, empties: 0, words: [], levels: gainXp(save, xp).levels, hard: !clean };
}

/** Keeps what the student wrote: adds it to the spellbook unless that exact spell is already there. */
export function keepSpell(save: Save, src: string): number {
  const same = save.spells.find((x) => x.src === src);
  if (same) return same.id;
  const name = buildSpell(src).info?.name;
  const named = name ? save.spells.find((x) => buildSpell(x.src).info?.name === name) : undefined;
  if (named) { named.src = src; return named.id; }
  const id = save.nextId++;
  save.spells.push({ id, src });
  return id;
}
