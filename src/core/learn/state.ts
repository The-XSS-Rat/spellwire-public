// What a save remembers about each lesson, and the rules for opening lessons, unlocking words and scheduling reviews.
import { LESSONS, lessonById } from './lessons.ts';
import { FREE_LESSONS } from '../game/tier.ts';
import type { Lesson } from './lessons.ts';
import { tokens } from './judge.ts';

export interface LessonState {
  see: boolean;
  repair: boolean;
  write: boolean;
  used: boolean;      // the idea was used in a won fight (or, for charms, on real equipment)
  tries: number;      // failed checks on the write step
  hints: number;      // biggest hint asked for: 0 none, 2 "which word", 3 "worked example"
  hard: boolean;      // the student struggled: bring it back later
  reviewAt: number;   // fight count at which the next review is due, 0 = none
  stage: number;      // reviews passed so far (0–4)
}
export type Lessons = Record<string, LessonState>;
export interface Learner { lessons: Lessons; fights: number; testing: boolean; seed: number; free?: boolean }

/** A review comes back after 1, 3, 8 and 20 more fights. */
export const REVIEW_GAPS = [1, 3, 8, 20];

export function lessonState(s: Learner, id: string): LessonState {
  let st = s.lessons[id];
  if (!st) { st = { see: false, repair: false, write: false, used: false, tries: 0, hints: 0, hard: false, reviewAt: 0, stage: 0 }; s.lessons[id] = st; }
  return st;
}

/** True for a lesson a free account cannot take: everything after the free ones. */
export function membersOnly(s: Learner, index: number): boolean { return !!s.free && !s.testing && index >= FREE_LESSONS; }

/** A lesson opens when the one before it has been written. The testing game opens them all. A free account stops at its last free lesson. */
export function isOpen(s: Learner, index: number): boolean {
  if (membersOnly(s, index)) return false;
  if (s.testing || index <= 0) return true;
  return !!s.lessons[LESSONS[index - 1].id]?.write;
}

/** The lockable words this learner has earned by writing their lessons. */
export function unlockedByLessons(s: Learner): Set<string> {
  const out = new Set<string>();
  for (const l of LESSONS) if (s.lessons[l.id]?.write) for (const w of l.unlocks) out.add(w);
  return out;
}

/** While working on a lesson its own new words may be used. null = everything (testing game). */
export function allowedIn(s: Learner, lesson: Lesson): Set<string> | null {
  if (s.testing) return null;
  const out = unlockedByLessons(s);
  for (const w of lesson.unlocks) out.add(w);
  return out;
}

/** Which version of a task this learner gets. Reviews get a different version each time. */
export function variantOf(s: Learner, lesson: Lesson, review: boolean): number {
  const base = Math.abs((s.seed >> 3) + LESSONS.indexOf(lesson) * 7) % 3;
  return review ? (base + 1 + lessonState(s, lesson.id).stage) % 3 : base;
}

export interface Next { lesson: Lesson; index: number; step: 'see' | 'repair' | 'write' | 'use' }

/** What the learner should do next: the first unfinished step in curriculum order. */
export function nextStep(s: Learner): Next | null {
  const n = s.free && !s.testing ? FREE_LESSONS : LESSONS.length;
  for (let i = 0; i < n; i++) {
    const l = LESSONS[i], st = s.lessons[l.id];
    if (!st || !st.write) return { lesson: l, index: i, step: !st || !st.see ? 'see' : !st.repair ? 'repair' : 'write' };
  }
  for (let i = 0; i < n; i++) if (!s.lessons[LESSONS[i].id].used) return { lesson: LESSONS[i], index: i, step: 'use' };
  return null;
}

/** Lessons whose review is due now. */
export function dueReviews(s: Learner): Lesson[] {
  return LESSONS.filter((l) => { const st = s.lessons[l.id]; return !!st && st.write && st.hard && st.reviewAt > 0 && s.fights >= st.reviewAt; });
}

/** Records a passed write step. Returns true the first time. Struggling schedules a review after the next fight. */
export function passWrite(s: Learner, id: string): boolean {
  const st = lessonState(s, id);
  if (st.write) return false;
  st.write = true; st.see = true;
  if (st.tries >= 3 || st.hints >= 2) { st.hard = true; st.stage = 0; st.reviewAt = s.fights + REVIEW_GAPS[0]; }
  return true;
}

/** Records a review. A clean pass moves it further away; a pass that needed help brings it back after the next fight. */
export function passReview(s: Learner, id: string, clean: boolean) {
  const st = lessonState(s, id);
  if (!clean) { st.reviewAt = s.fights + REVIEW_GAPS[0]; return; }
  st.stage++;
  if (st.stage >= REVIEW_GAPS.length) { st.hard = false; st.reviewAt = 0; } else st.reviewAt = s.fights + REVIEW_GAPS[st.stage];
}

/** Marks every written lesson whose idea appears in one of these spells as used. Returns the ids newly marked. */
export function markUsed(s: Learner, sources: string[]): string[] {
  const out: string[] = [];
  const sets = sources.map((src) => new Set(tokens(src)));
  for (const l of LESSONS) {
    const st = s.lessons[l.id];
    if (!st || !st.write || st.used || l.special) continue;
    if (sets.some((set) => l.marks.some((m) => set.has(m)))) { st.used = true; out.push(l.id); }
  }
  return out;
}

export function markSpecial(s: Learner, kind: 'staff' | 'charm'): string | null {
  const l = LESSONS.find((x) => x.special === kind);
  if (!l) return null;
  const st = s.lessons[l.id];
  if (!st || !st.write || st.used) return null;
  st.used = true;
  return l.id;
}

export function progressCount(s: Learner): { written: number; used: number; total: number } {
  let written = 0, used = 0;
  for (const l of LESSONS) { const st = s.lessons[l.id]; if (st?.write) written++; if (st?.used) used++; }
  return { written, used, total: LESSONS.length };
}

export { lessonById };
