// The free game: what an account without membership may do on the server edition. A member has no limits, and the
// offline edition has no tiers at all. A free save carries `free: true` so the game can show its limits; the server
// writes that flag itself and checks every save a free account sends (freeTrouble), so the flag is nothing to keep secret.
import { LESSONS } from '../learn/lessons.ts';

export const FREE_LEVEL = 4;     // a free wizard stops levelling here; the xp earned beyond it is kept for later
export const FREE_LESSONS = 6;   // the Academy's first lessons are free

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag => (typeof v === 'object' && v !== null ? (v as Bag) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Why a free account may not store `after`, given the save it had `before` (null: none yet). Null when it may.
 * It may not rise past the free level, open a members' lesson, or unlock coded gear. What an account already had
 * stays: a member whose membership ended keeps their level and their gear, and only stops gaining more.
 */
export function freeTrouble(before: unknown, after: unknown): string | null {
  const was = bag(before), now = bag(after);
  const top = Math.max(FREE_LEVEL, typeof was.level === 'number' ? was.level : 1);
  if (typeof now.level !== 'number' || now.level > top) return `A free account stops at level ${FREE_LEVEL}.`;
  const lessonsWas = bag(was.lessons), lessonsNow = bag(now.lessons);
  for (let i = FREE_LESSONS; i < LESSONS.length; i++) {
    const a = bag(lessonsNow[LESSONS[i].id]), b = bag(lessonsWas[LESSONS[i].id]);
    if ((a.see && !b.see) || (a.repair && !b.repair) || (a.write && !b.write)) return `Lesson ${i + 1} is for members.`;
  }
  const had = new Set(list(was.items).map(bag).filter((it) => it.solved).map((it) => it.id));
  for (const it of list(now.items).map(bag)) if (it.puzzle && it.solved && !had.has(it.id)) return 'Coded gear is for members.';
  return null;
}

/** Writes the tier onto a save: the one place the flag comes from is the account's session. */
export function stampTier(save: { free?: boolean }, free: boolean) {
  if (free) save.free = true; else delete save.free;
}
