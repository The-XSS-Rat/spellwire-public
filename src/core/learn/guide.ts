// The beginner's guide: the first things a new player does, in order, each one ticked off by what the save
// already shows. Nothing is stored for it, so it works for every save there has ever been.
import type { Save } from '../game/save.ts';
import { STARTER_SPELLS, STARTER_STAFF } from '../game/save.ts';
import { LESSONS } from './lessons.ts';

export interface GuideStep {
  id: string;
  /** 1: first steps, for someone brand new. 2: next goals, for the weeks after. */
  stage: 1 | 2;
  title: string;
  /** What to do, with the key to press. */
  how: string;
  /** Why it matters: one sentence. */
  why: string;
  done: (s: Save) => boolean;
}

const own = (src: string) => !STARTER_SPELLS.includes(src) && src !== STARTER_STAFF;

export const GUIDE: GuideStep[] = [
  {
    stage: 1, id: 'lesson1', title: 'Write your first spell',
    how: 'Press L and finish lesson 1: see it, repair it, write it.',
    why: 'Every spell is a small program. Lesson 1 takes two minutes and pays your first empty rune.',
    done: (s) => !!s.lessons.hit?.write,
  },
  {
    stage: 1, id: 'forge', title: 'Forge runes',
    how: 'In Haven, press R and turn a spell into runes.',
    why: 'A rune is one cast of a spell in a fight. No runes, only the staff.',
    done: (s) => s.enchants > 0,
  },
  {
    stage: 1, id: 'fight', title: 'Win a fight',
    how: 'Walk east and bump a monster. In the fight: 1–6, then click it.',
    why: 'Fights pay xp, coins and now and then an empty rune or equipment.',
    done: (s) => s.wins > 0,
  },
  {
    stage: 1, id: 'chest', title: 'Open a chest',
    how: 'Walk into the amber box outside Haven: a small network to fix.',
    why: 'Chests hold the best loot, and teach how real networks move data.',
    done: (s) => Object.values(s.chests).some((c) => c.solved),
  },
  {
    stage: 1, id: 'spellbook', title: 'Write a spell of your own',
    how: 'Press B, write a spell, try it with “Cast at the dummy”.',
    why: 'Your own spells are the whole game: a better program is a stronger character.',
    done: (s) => s.spells.some((sp) => own(sp.src)),
  },
  {
    stage: 1, id: 'lesson2', title: 'Learn a second idea',
    how: 'Press L again: each lesson adds one idea and new words.',
    why: 'Loops, bursts, captures and shields all come from the Academy.',
    done: (s) => !!s.lessons.let?.write,
  },
  {
    stage: 1, id: 'level2', title: 'Reach level 2',
    how: 'Keep fighting east of Haven. C shows your character.',
    why: 'Each level makes every hit 5% stronger and opens tougher zones.',
    done: (s) => s.level >= 2,
  },
  {
    stage: 2, id: 'staff', title: 'Program your staff',
    how: 'Write lesson 7, then load your own staff spell (B).',
    why: 'The staff never runs out: a smart staff wins the fights where runes would be wasted.',
    done: (s) => s.staffSrc !== STARTER_STAFF,
  },
  {
    stage: 2, id: 'chests3', title: 'Open three chests',
    how: 'Chests show their number on the map. Fix their network.',
    why: 'Every chest pays xp, coins and an empty rune.',
    done: (s) => Object.values(s.chests).filter((c) => c.solved).length >= 3,
  },
  {
    stage: 2, id: 'level5', title: 'Reach level 5',
    how: 'Fight monsters close to your level: much weaker ones pay little xp.',
    why: 'East pays more: the Static Fields are levels 3–6.',
    done: (s) => s.level >= 5,
  },
  {
    stage: 2, id: 'charm', title: 'Earn magic equipment',
    how: 'Write lesson 8, Charms. Then fights drop coded gear (C).',
    why: 'Equipment adds power, defence and resistance to everything you cast.',
    done: (s) => !!s.lessons.charm?.write,
  },
  {
    stage: 2, id: 'capture', title: 'Capture a monster',
    how: 'Lesson 13: weaken a monster to a quarter, then capture it.',
    why: 'Every new kind you capture pays an extra empty rune.',
    done: (s) => s.captured.length > 0,
  },
  {
    stage: 2, id: 'level10', title: 'Reach level 10',
    how: 'The zones east get tougher: bursts, beams and fields deal with packs.',
    why: 'Halo Reach and the Null Sector start at level 10 — half the game lies past it.',
    done: (s) => s.level >= 10,
  },
  {
    stage: 2, id: 'academy', title: 'Write all 20 lessons',
    how: 'One idea at a time — the last ones are shields and familiars.',
    why: 'Every word of the language, yours to use.',
    done: (s) => LESSONS.every((l) => !!s.lessons[l.id]?.write),
  },
];
export const FIRST_STEPS = GUIDE.filter((g) => g.stage === 1).length;

export interface GuideState {
  done: boolean[];
  /** Index of the first step not done, or -1 when the guide is finished. */
  next: number;
  count: number;
}

export function guideState(s: Save): GuideState {
  const done = GUIDE.map((g) => g.done(s));
  const next = done.indexOf(false);
  return { done, next, count: done.filter(Boolean).length };
}
