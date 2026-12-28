// The Academy: one idea at a time. SEE it run, REPAIR a broken one, WRITE your own, USE it in a fight.
import { app, S, persist } from './app.ts';
import { h, clear, toast, openPanel, closePanel, button, more } from './dom.ts';
import type { Child } from './dom.ts';
import { makeEditor, skillToasts } from './panels.ts';
import { skillLevels } from '../core/game/skills.ts';
import { LESSONS } from '../core/learn/lessons.ts';
import type { Lesson } from '../core/learn/lessons.ts';
import { judge, runScenario, describe, budgetFor } from '../core/learn/judge.ts';
import type { Task, Scenario } from '../core/learn/judge.ts';
import { lessonState, isOpen, membersOnly, allowedIn, variantOf, nextStep, dueReviews, progressCount, REVIEW_GAPS } from '../core/learn/state.ts';
import { openMembers } from './online.ts';
import { completeRepair, completeWrite, completeReview, keepSpell, setStaff } from '../core/game/progress.ts';
import { build } from '../core/lang/compiler.ts';
import { check } from '../core/lang/checker.ts';
import { refreshGem } from './worldscene.ts';

type Tab = 'see' | 'repair' | 'write' | 'use' | 'review';
const TAB_NAMES: Record<Tab, string> = { see: '1 · See it', repair: '2 · Repair it', write: '3 · Write it', use: '4 · Use it', review: 'Review' };
const drafts = new Map<string, string>();

/** Which Academy lesson teaches a word, for "not unlocked yet" messages. */
export function lessonFor(word: string): { n: number; title: string } | null {
  const i = LESSONS.findIndex((l) => l.unlocks.includes(word));
  return i < 0 ? null : { n: i + 1, title: LESSONS[i].title };
}

function codeBlock(src: string, ran: number[]): HTMLElement {
  const set = new Set(ran);
  return h('div', { class: 'codeblock' }, src.split('\n').map((line, i) => h('div', { class: 'cl' + (set.has(i + 1) ? ' ran' : '') }, h('span', { class: 'cn', text: i + 1 }), h('span', { class: 'ct', text: line || ' ' }))));
}

export function openAcademy(focus?: string) {
  const s = S();
  const due = dueReviews(s);
  const nx = nextStep(s);
  let index = focus ? Math.max(0, LESSONS.findIndex((l) => l.id === focus)) : due.length ? LESSONS.indexOf(due[0]) : nx ? nx.index : 0;
  let tab: Tab = due.length && !focus ? 'review' : nx && nx.index === index ? nx.step : 'see';

  const list = h('div', { class: 'ac-list' });
  const main = h('div', { class: 'ac-main' });
  const head = h('div', { class: 'banner', id: 'ac-summary' });

  const renderHead = () => {
    clear(head);
    const pc = progressCount(s);
    const n2 = nextStep(s);
    const started = pc.written > 0 || Object.keys(s.lessons).length > 0;
    head.appendChild(h('b', { text: started ? `${pc.written} of ${pc.total} lessons written · ${pc.used} used in a fight` : 'Welcome, runewright.' }));
    head.appendChild(h('div', { text: started
      ? (n2 ? (n2.step === 'use' ? `Next: use "${n2.lesson.title}" in a fight.` : `Next: lesson ${n2.index + 1}, ${n2.lesson.title} — ${TAB_NAMES[n2.step].replace(/^\d · /, '').toLowerCase()}.`) : 'Every lesson is written and used. You know the whole language.')
      : 'One idea at a time: SEE it, REPAIR one, WRITE one, USE it. Lesson 1 takes two minutes.' }));
    const d = dueReviews(s);
    if (d.length) head.appendChild(h('div', { class: 'due', text: `Review ready: ${d.map((l) => l.title).join(', ')}` }));
  };

  const renderList = () => {
    clear(list);
    const dueNow = dueReviews(s);
    LESSONS.forEach((l, i) => {
      const st = s.lessons[l.id];
      const open = isOpen(s, i), mem = membersOnly(s, i);
      const marks = [st?.see, st?.repair, st?.write, st?.used].map((x) => (x ? '●' : '○')).join('');
      list.appendChild(h('button', {
        class: 'ac-item' + (i === index ? ' sel' : '') + (open ? '' : ' locked') + (mem ? ' members' : '') + (st?.write ? ' done' : ''), 'data-id': l.id,
        title: mem ? 'A members\' lesson' : open ? l.idea : `Opens when lesson ${i} is written`,
        onclick: () => { if (mem) { openMembers(); return; } if (!open) { toast(`Lesson ${i + 1} opens when you have written lesson ${i}: ${LESSONS[i - 1].title}.`, 'bad'); return; } index = i; tab = dueNow.includes(l) ? 'review' : !st?.write ? (!st?.see ? 'see' : !st.repair ? 'repair' : 'write') : 'see'; render(); },
      }, h('span', { class: 'ac-n', text: open ? String(i + 1) : '🔒' }), h('span', { class: 'ac-t', text: l.title }),
        h('span', { class: 'ac-m', text: mem ? 'members' : st?.used ? '★' : marks }), dueNow.includes(l) ? h('span', { class: 'ac-due', text: 'review' }) : null));
    });
  };

  /** One task with an editor, a check button, feedback and hints. */
  const taskPane = (l: Lesson, task: Task, kind: 'repair' | 'write' | 'review'): Child => {
    const st = lessonState(s, l.id);
    const allowed = allowedIn(s, l);
    const key = `${l.id}:${kind}:${task.start}`;
    const fb = h('div', { class: 'fb', id: 'ac-feedback' });
    const hintBox = h('div', { class: 'hints' });
    let hintsThisTime = 0;
    const ed = makeEditor(drafts.get(key) ?? task.start, (text) => { drafts.set(key, text); ed.show(check(text, allowed).errors); }, Math.max(7, task.solution.split('\n').length + 3));
    ed.show(check(ed.get(), allowed).errors);
    const say = (cls: string, text: string) => fb.appendChild(h('div', { class: 'res ' + cls, text }));

    const onCheck = () => {
      clear(fb);
      const text = ed.get();
      const j = judge(task, text, allowed);
      if (j.errors.length) {
        ed.show(j.errors);
        say('bad', 'The checker stopped it. Click the red message to jump to the spot.');
        return;
      }
      ed.show([]);
      if (!j.ok) {
        if (kind === 'write') { st.tries++; persist(); }
        say('bad', `Not yet — ${j.passed} of ${j.cases.length} situation${j.cases.length === 1 ? '' : 's'} right.`);
        for (const n of j.notes) say('', n);
        if (j.firstFail) {
          say('', `Tested on: ${j.firstFail.scenario.name}`);
          say('want', `Wanted: ${j.firstFail.want}`);
          say('got', `Your spell: ${j.firstFail.got}`);
          ed.mark(j.firstFail.lines);
          say('dim', 'Lit lines: what ran.');
        }
        return;
      }
      drafts.delete(key);
      if (kind === 'repair') {
        const r = completeRepair(s, l.id);
        persist(); app.go.hud();
        say('good', `Repaired.${r.xp ? ` +${r.xp} xp` : ''} It now does the right thing in all ${j.cases.length} situation${j.cases.length === 1 ? '' : 's'}.`);
        fb.appendChild(button('Next: write your own', () => { tab = 'write'; render(); }, 'primary'));
      } else if (kind === 'write') {
        const skillsBefore = skillLevels(s);
        const r = completeWrite(s, l.id);
        skillToasts(skillsBefore);   // writing a lesson trains spellwriting
        const id = keepSpell(s, text);
        persist(); app.go.hud();
        const name = build(text).info?.name ?? 'your spell';
        say('good', r.first ? `Lesson ${index + 1} written. +${r.xp} xp` : 'Right again.');
        if (r.first) {
          say('', `+1 empty rune. "${name}" is saved in your spellbook${l.special ? '' : ' — enchant it at the Rune Forge (R) and try it in a fight'}.`);
          if (r.words.length) say('gold', `New spell words unlocked: ${r.words.join(', ')}`);
          for (const lv of r.levels) say('gold', `LEVEL ${lv}`);
          if (r.hard) say('', 'That one took some doing — good. It comes back as a short review after your next fight, so it sticks.');
        }
        const row = h('div', { class: 'row wrap' });
        if (l.special === 'staff') row.appendChild(button('Load it into my staff', () => { const e = setStaff(s, id); if (e) toast(e, 'bad'); else { persist(); refreshGem(); toast('Your staff now runs your own program.', 'good'); } }, 'primary'));
        if (index + 1 < LESSONS.length) row.appendChild(button(`Next lesson: ${LESSONS[index + 1].title}`, () => { index++; tab = 'see'; render(); }, l.special === 'staff' ? '' : 'primary'));
        row.appendChild(button('How to use it in a fight', () => { tab = 'use'; render(); }));
        fb.appendChild(row);
      } else {
        const clean = hintsThisTime < 2;
        const r = completeReview(s, l.id, clean);
        persist(); app.go.hud();
        const st2 = lessonState(s, l.id);
        say('good', `Review passed. +${r.xp} xp`);
        say('', !clean ? 'You needed a hint, so it comes back after your next fight.' : st2.reviewAt ? `Next review of this idea after ${REVIEW_GAPS[st2.stage]} more fights.` : 'You have this one for good: no more reviews.');
        fb.appendChild(button('Done', () => { tab = 'see'; render(); }, 'primary'));
      }
      renderList(); renderHead();
    };

    const hint = (level: number) => {
      hintsThisTime = Math.max(hintsThisTime, level);
      if (kind === 'write' && st.hints < level) { st.hints = level; persist(); }
      clear(hintBox);
      hintBox.appendChild(h('div', { class: 'hintbox' }, h('b', { text: level === 2 ? 'Which word you need' : 'A worked example of a different problem' }),
        h('div', { text: level === 2 ? l.hint2 : l.hint3.text }), level === 3 ? codeBlock(l.hint3.example, []) : null));
    };

    return [
      h('div', { class: 'goal', id: 'ac-goal' }, h('span', { class: 'cap', text: kind === 'repair' ? 'REPAIR THIS SPELL' : kind === 'write' ? 'WRITE YOUR OWN' : 'REVIEW — REPAIR THIS SPELL' }), h('div', { text: task.goal })),
      ed.el,
      h('div', { class: 'row wrap' }, button('Check it', onCheck, 'primary', false, 'Runs your spell in test situations and compares what it does'),
        button('Start over', () => { ed.set(task.start); clear(fb); }, 'small'),
        button('Hint: word', () => hint(2), 'small', false, 'Which word do I need?'), button('Hint: example', () => hint(3), 'small', false, 'A worked example of a different problem')),
      fb, hintBox,
    ];
  };

  const seePane = (l: Lesson): Child => {
    const st = lessonState(s, l.id);
    const out = h('div', { class: 'fb', id: 'ac-demo' });
    const codeHost = h('div');
    const draw = (ran: number[]) => { clear(codeHost); codeHost.appendChild(codeBlock(l.example, ran)); };
    draw([]);
    const runDemo = (sc: Scenario) => {
      const b = build(l.example);
      if (!b.program) return;
      const o = runScenario(b.program, sc);
      draw(o.lines);
      clear(out);
      out.appendChild(h('div', { class: 'res', text: `Run on: ${sc.name}` }));
      out.appendChild(h('div', { class: 'res good', text: `It does: ${describe(o, b.program.type === 'charm', (sc.targets?.length ?? 1) > 1)}` }));
      out.appendChild(h('div', { class: 'res dim', text: `Compute: ${o.used} of ${budgetFor(b.program.type)} · lit lines ran` }));
      if (!st.see) { st.see = true; persist(); renderList(); renderTabs(); }
    };
    // the example first: it is run, not read. The explanation waits behind one line for whoever wants the why.
    return [
      codeHost,
      h('div', { class: 'row wrap' }, h('span', { class: 'mini', text: 'Run it on:' }), l.demos.map((d) => button(d.name, () => runDemo(d), 'small'))),
      out,
      more('How it works', h('div', { class: 'lesson-text' }, l.text.map((t) => h('p', { text: t })))),
      h('div', { class: 'row wrap' }, button('Next: repair a broken one', () => { if (!st.see) { st.see = true; persist(); } tab = 'repair'; render(); }, 'primary')),
    ];
  };

  const usePane = (l: Lesson): Child => {
    const st = lessonState(s, l.id);
    const how = l.special === 'staff' ? 'Load a staff spell of your own (spellbook, B) and win a fight firing it (key 0).'
      : l.special === 'charm' ? 'Find magic gear (about 1 win in 10), open Character (C) and write its charm.'
        : `Win a fight casting a rune that uses ${l.marks.length > 1 ? 'one of: ' : ''}${l.marks.join(', ')}. Your step 3 spell will do: enchant it (R).`;
    return [
      h('div', { class: 'goal' }, h('span', { class: 'cap', text: 'USE IT IN A FIGHT' }), h('div', { text: st.write ? how : 'First write the lesson (step 3). Then: ' + how })),
      h('div', { class: 'res ' + (st.used ? 'good' : ''), id: 'ac-use', text: st.used ? '★ Done. You have used this idea for real.' : 'Not yet. It ticks itself off after that fight.' }),
    ];
  };

  let tabsEl = h('div', { class: 'tabs' });
  const renderTabs = () => {
    const l = LESSONS[index];
    const st = lessonState(s, l.id);
    clear(tabsEl);
    const tabs: Tab[] = ['see', 'repair', 'write', 'use'];
    if (dueReviews(s).includes(l)) tabs.push('review');
    for (const t of tabs) {
      const done = t === 'see' ? st.see : t === 'repair' ? st.repair : t === 'write' ? st.write : t === 'use' ? st.used : false;
      tabsEl.appendChild(h('button', { class: 'tab' + (t === tab ? ' sel' : '') + (done ? ' done' : ''), 'data-tab': t, onclick: () => { tab = t; render(); } }, TAB_NAMES[t] + (done ? ' ✓' : '')));
    }
  };

  function render() {
    const l = LESSONS[index];
    renderHead(); renderList();
    clear(main);
    tabsEl = h('div', { class: 'tabs' });
    renderTabs();
    main.appendChild(h('div', { class: 'lesson-head' }, h('b', { id: 'ac-title', text: `Lesson ${index + 1} · ${l.title}` }), h('div', { class: 'mini', text: l.idea }),
      l.unlocks.length ? h('div', { class: 'mini gold', text: `Writing this lesson unlocks: ${l.unlocks.join(', ')}` }) : null));
    main.appendChild(tabsEl);
    const pane = h('div', { class: 'pane', id: 'ac-pane' });
    if (tab === 'see') pane.append(...flat(seePane(l)));
    else if (tab === 'repair') pane.append(...flat(taskPane(l, l.repair(variantOf(s, l, false)), 'repair')));
    else if (tab === 'write') pane.append(...flat(taskPane(l, l.write(variantOf(s, l, false)), 'write')));
    else if (tab === 'review') pane.append(...flat(taskPane(l, l.repair(variantOf(s, l, true)), 'review')));
    else pane.append(...flat(usePane(l)));
    main.appendChild(pane);
  }
  const flat = (c: Child): Node[] => {
    const out: Node[] = [];
    const walk = (x: Child) => { if (x === null || x === undefined || x === false) return; if (Array.isArray(x)) x.forEach(walk); else out.push(x instanceof Node ? x : document.createTextNode(String(x))); };
    walk(c);
    return out;
  };

  render();
  openPanel('ACADEMY', h('div', { class: 'academy' }, h('div', { class: 'ac-left' }, list), h('div', { class: 'ac-right' }, head, main)), { wide: true, id: 'academy', onClose: () => { persist(); app.go.hud(); } });
  void closePanel;
}
