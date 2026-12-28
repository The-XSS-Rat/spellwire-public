// Less to read: no single piece of on-screen text may grow into a paragraph again. What needs more words goes behind
// a fold (dom.ts more()), where it waits for whoever wants it. Lesson explanations live folded already.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { GUIDE } from '../src/core/learn/guide.ts';

const LIMIT = 150;   // characters of fixed wording in one string: about two short lines of a panel

test(`no on-screen string has more than ${LIMIT} characters of wording`, () => {
  const files = readdirSync('src/ui').filter((f) => f.endsWith('.ts')).map((f) => `src/ui/${f}`);
  const over: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(['`])((?:\\.|(?!\1).)*)\1/g)) {
      // what the player reads of a template is its fixed wording: the ${…} parts are numbers and names
      let words = m[2], before = '';
      while (words !== before) { before = words; words = words.replace(/\$\{[^{}]*\}/g, '…'); }
      if (!words.includes(' ') || /class=|^[\w./-]+$/.test(words)) continue;
      if (words.length > LIMIT) over.push(`${f}:${src.slice(0, m.index).split('\n').length} (${words.length}) ${words.slice(0, 70)}…`);
    }
  }
  assert.deepEqual(over, [], 'shorten these, or put the detail behind more(…)');
});

test('every step of the guide fits on one line: what to do in 70 characters', () => {
  for (const g of GUIDE) assert.ok(g.how.length <= 70, `${g.id} (${g.how.length}): ${g.how}`);
  for (const g of GUIDE) assert.ok(g.why.length <= 90, `${g.id} why (${g.why.length}): ${g.why}`);
});
