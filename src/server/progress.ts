// GET /api/internal/progress?sub=<Keycloak subject>: what Rat Pack (me.thexssrat.com) may know of one account's progress.
// Server to server, with a token of its own; no browser ever calls it. The contract is in docs/HUB-PROGRESS.md.
import { LESSONS } from '../core/learn/lessons.ts';

export const SUB = /^[A-Za-z0-9_-]{1,64}$/;
export type Written = Record<string, string | null>;   // lesson id → when the server first saw it proven; null: before it kept count

export function progressBody(written: Written) {
  return {
    lessons_done: LESSONS.filter((l) => l.id in written).map((l) => ({ lesson: l.id, title: l.title, completed_at: written[l.id] })),
    totals: { lessons: LESSONS.length },
  };
}
