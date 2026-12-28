// Which lessons a save proves. The browser marks a lesson as written; that mark alone is only its word for it.
// The Academy keeps the spell that passed in the spellbook, so the server can judge that spell again, with the same judge.
import { LESSONS } from './lessons.ts';
import { judge } from './judge.ts';

const VARIANTS = 3;       // every write task comes in three versions (variantOf)
const SRC_MAX = 4000;      // characters: an Academy answer is a few lines, and judging must stay cheap
const TRIES_MAX = 4;      // spells of one name looked at per lesson: a spellbook normally holds one

interface Claim { spells: { src: string }[]; lessons: Record<string, { write: boolean }> }

/** The lessons marked as written whose spell is in the spellbook and passes. `known`: lessons that need no second look. */
export function provenLessons(save: Claim, known: ReadonlySet<string> = new Set()): string[] {
  const byName = new Map<string, string[]>();
  for (const { src } of save.spells) {
    if (src.length > SRC_MAX) continue;
    const name = /^\s*(?:#[^\n]*\n\s*)*spell\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(src)?.[1];
    if (name) byName.set(name, [...(byName.get(name) ?? []), src]);
  }
  const passes = (l: (typeof LESSONS)[number]): boolean => {
    for (let v = 0; v < VARIANTS; v++) {
      const task = l.write(v);
      if ((byName.get(task.name ?? '') ?? []).slice(0, TRIES_MAX).some((src) => judge(task, src, null).ok)) return true;
    }
    return false;
  };
  return LESSONS.filter((l) => !known.has(l.id) && save.lessons[l.id]?.write === true && passes(l)).map((l) => l.id);
}
