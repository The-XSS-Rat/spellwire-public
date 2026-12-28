// Skills: twelve things a wizard gets better at by doing them, each from level 1 to 99.
// Seven are the rune types: every rune cast trains its type. Five are crafts: runecrafting (enchanting),
// spellwriting (lessons, and winning with spells that use their ideas), warding (shields), summoning (familiars)
// and tinkering (chests and charms).
//
// Nothing in a fight reads a level. A fight reads a rune type's tier (1 to 3), as it always did, and the curve is laid
// so that the tiers are levels: 25 casts are level 10 (tier 2), 100 casts are level 20 (tier 3). Most of the xp is
// worked out from what a save already counts, so a wizard who played before skills existed has them from the start.
import { RUNE_TYPES } from '../lang/words.ts';
import { idiv } from '../lang/costs.ts';
import { LESSONS } from '../learn/lessons.ts';
import type { Fight } from '../combat/engine.ts';
import type { Save } from './save.ts';

export const SKILL_MAX = 99;
export const CRAFTS = ['runecrafting', 'spellwriting', 'warding', 'summoning', 'tinkering'] as const;
export const SKILLS: readonly string[] = [...RUNE_TYPES, ...CRAFTS];
export const SKILL_NAMES: Record<string, string> = {
  strike: 'Strike', bolt: 'Bolt', beam: 'Beam', burst: 'Burst', field: 'Field', curse: 'Curse', bind: 'Bind',
  runecrafting: 'Runecrafting', spellwriting: 'Spellwriting', warding: 'Warding', summoning: 'Summoning', tinkering: 'Tinkering',
};
/** How each craft is trained, in three words or so. A rune type is trained by casting it. */
export const SKILL_HOW: Record<string, string> = {
  runecrafting: 'enchant runes', spellwriting: 'write lessons, win with their ideas', warding: 'cast shields', summoning: 'call familiars', tinkering: 'open chests, solve charms',
};

export const XP_CAST = 10, XP_ENCHANT = 25, XP_LESSON_WRITTEN = 60, XP_LESSON_USED = 40, XP_IDEA = 4, XP_SHIELD = 15, XP_SUMMON = 20, XP_CHEST = 150, XP_CHARM = 60;
export const TIER2_LEVEL = 10, TIER3_LEVEL = 20;   // where a rune type's damage and rune count step up

/** Total xp a level needs. Whole numbers only. Level 99 is 24,500 xp. */
export function skillXpFor(level: number): number {
  const n = (level < 1 ? 1 : level > SKILL_MAX ? SKILL_MAX : level) - 1;
  return idiv(5 * n * n, 2) + 5 * n;
}
export function skillLevelOf(xp: number): number {
  let l = 1;
  while (l < SKILL_MAX && xp >= skillXpFor(l + 1)) l++;
  return l;
}

/** The xp of one skill: counted from what the save holds, plus what fights have added for the three that need it. */
export function skillXp(save: Save, skill: string): number {
  const kept = save.skillXp?.[skill] ?? 0;
  if ((RUNE_TYPES as readonly string[]).includes(skill)) return (save.skillUses[skill] ?? 0) * XP_CAST;
  if (skill === 'runecrafting') return save.enchants * XP_ENCHANT;
  if (skill === 'spellwriting') {
    let xp = kept;
    for (const l of LESSONS) { const st = save.lessons[l.id]; if (st?.write) xp += XP_LESSON_WRITTEN; if (st?.used) xp += XP_LESSON_USED; }
    return xp;
  }
  if (skill === 'tinkering') {
    let xp = 0;
    for (const k of Object.keys(save.chests)) if (save.chests[k].solved) xp += XP_CHEST;
    for (const it of save.items) if (it.puzzle && it.solved) xp += XP_CHARM;
    return xp;
  }
  return skill === 'warding' || skill === 'summoning' ? kept : 0;
}
export function skillLevel99(save: Save, skill: string): number { return skillLevelOf(skillXp(save, skill)); }
export function skillLevels(save: Save): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of SKILLS) out[s] = skillLevel99(save, s);
  return out;
}
/** The sum of all twelve levels: 12 for a new wizard, 1,188 at the very end. */
export function totalLevel(save: Save): number {
  let t = 0;
  for (const s of SKILLS) t += skillLevel99(save, s);
  return t;
}
/** How far along the current level a skill is, for a bar: xp into the level, and the level's length. */
export function skillProgress(save: Save, skill: string): { level: number; xp: number; into: number; span: number } {
  const xp = skillXp(save, skill), level = skillLevelOf(xp);
  if (level >= SKILL_MAX) return { level, xp, into: 1, span: 1 };
  const lo = skillXpFor(level);
  return { level, xp, into: xp - lo, span: skillXpFor(level + 1) - lo };
}
/** The skills that rose since `before` (from skillLevels), each with the level it reached. */
export function skillUpsSince(before: Record<string, number>, save: Save): { skill: string; level: number }[] {
  const out: { skill: string; level: number }[] = [];
  for (const s of SKILLS) { const now = skillLevel99(save, s); if (now > (before[s] ?? 1)) out.push({ skill: s, level: now }); }
  return out;
}

/** How many of the Academy's ideas a set of spells uses: the measure of how much program went into a fight. */
export function ideasIn(sources: readonly string[]): number {
  const words = new Set<string>();
  for (const src of sources) for (const w of src.replace(/#.*$/gm, '').match(/[A-Za-z_]+|[-+*/%]/g) ?? []) words.add(w);
  let n = 0;
  for (const l of LESSONS) if (l.marks.some((m) => words.has(m))) n++;
  return n;
}

/**
 * What one fight adds to the crafts that are trained in fights: shields cast, familiars called, and, for a win,
 * the ideas in the spells that were cast. (Rune types are counted with the runes used; that was always so.)
 */
export function trainInFight(save: Save, f: Fight, seat: number, castSources: readonly string[], won: boolean) {
  let shields = 0, summons = 0;
  for (const e of f.events) {
    if (e.t === 'shield' && e.id === seat && (e.n ?? 0) > 0) shields++;
    else if (e.t === 'summon' && e.ok === true && e.list?.[0] === seat) summons++;
  }
  const add = (skill: string, xp: number) => {
    if (xp <= 0) return;
    save.skillXp = save.skillXp ?? {};
    save.skillXp[skill] = (save.skillXp[skill] ?? 0) + xp;
  };
  add('warding', shields * XP_SHIELD);
  add('summoning', summons * XP_SUMMON);
  if (won) add('spellwriting', ideasIn(castSources) * XP_IDEA);
}
