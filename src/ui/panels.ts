// Panels: title, spellbook, rune forge, shop, character, help. Plain HTML over the canvas.
import { app, S, persist } from './app.ts';
import { h, $, clear, toast, openPanel, closePanel, button, more } from './dom.ts';
import type { Child } from './dom.ts';
import { sigilCanvas, EL_COLORS, NEUTRAL, C } from './gfx.ts';
import { check } from '../core/lang/checker.ts';
import type { Problem } from '../core/lang/checker.ts';
import { build, disassemble, OP_NAMES } from '../core/lang/compiler.ts';
import {
  SPELL_TYPES, ELEMENTS, STATUSES, COLORS, FUNCTIONS, UNLOCK_LEVEL, WORD_HELP, RUNE_TYPES, MULTI_TYPES, wordsUnlockedExactlyAt, MAX_UNLOCK_LEVEL,
} from '../core/lang/words.ts';
import { RUNE_BUDGET, CHARM_BUDGET, familiarBudget } from '../core/lang/costs.ts';
import { run } from '../core/lang/vm.ts';
import type { TraceStep } from '../core/lang/vm.ts';
import { editKey } from '../core/lang/editkeys.ts';

/** The power the training dummy calls a familiar with, to try a familiar spell. */
const DUMMY_FAMILIAR = 20;
import { FIZZLE_TEXT } from '../core/lang/vm.ts';
import type { Fizzle } from '../core/lang/vm.ts';
import { createFight, act, staffBudget, staffBonus, targetsFrom, makeHost, TYPE_RANGE, ARENA_W, ARENA_H, RULES_VERSION } from '../core/combat/engine.ts';
import { COLOR_RULES, ZONES } from '../core/combat/monsters.ts';
import {
  unlocked, enchant, setStaff, setFamiliar, toggleBelt, skillOf, skillLevel, playerSetup, xpForLevel, freeCapped, maxHp, sellHides, buyRune, buyStaff, beltStacks,
  HIDE_PRICE, RUNE_PRICE, STAFF_PRICES, SKILL_L2, SKILL_L3, MAX_LEVEL, BELT_SIZE,
} from '../core/game/progress.ts';
import { verifyCharm, applyBonus, SLOT_NAMES } from '../core/game/items.ts';
import type { Item } from '../core/game/items.ts';
import { newGame, testingGame, STARTER_SPELLS, STARTER_STAFF, EXAMPLE_SPELLS } from '../core/game/save.ts';
import { loadSave, storeSave } from './store.ts';
import { ws, enterWorld, refreshGem } from './worldscene.ts';
import { LESSONS } from '../core/learn/lessons.ts';
import { nextStep, dueReviews, markSpecial, unlockedByLessons } from '../core/learn/state.ts';
import { GUIDE, guideState, FIRST_STEPS } from '../core/learn/guide.ts';
import { remote, signOut, tiered } from './remote.ts';
import { openMembers, openHiscores } from './online.ts';
import { SKILLS, SKILL_NAMES, SKILL_HOW, SKILL_MAX, TIER2_LEVEL, TIER3_LEVEL, skillProgress, skillLevels, skillUpsSince, totalLevel } from '../core/game/skills.ts';

const SKILL_ICON: Record<string, string> = { runecrafting: '⬢', spellwriting: '✎', warding: '◈', summoning: '✦', tinkering: '⚙' };

/** A toast for every skill that rose since `before` (skillLevels): for what trains a skill outside a fight. */
export function skillToasts(before: Record<string, number>) {
  for (const su of skillUpsSince(before, S()).slice(0, 3)) toast(`${SKILL_NAMES[su.skill]} level ${su.level}`, 'good');
}

/** Points a "not unlocked yet" message at the lesson that teaches the word. */
function explain(p: Problem): Problem {
  const m = /^'(\w+)' is not unlocked yet$/.exec(p.msg);
  if (!m) return p;
  const i = LESSONS.findIndex((l) => l.unlocks.includes(m[1]));
  return i < 0 ? p : { ...p, msg: `${p.msg} — the Academy teaches it in lesson ${i + 1}: ${LESSONS[i].title}` };
}

const inHub = () => ws.zone === 0;
const sig = (type: string, el: number, size: number, dim = false) => sigilCanvas(type, el, size, dim);

// --- a code editor with line numbers and clickable problems -----------------------------

export interface Editor { el: HTMLElement; area: HTMLTextAreaElement; problems: HTMLElement; get: () => string; set: (t: string) => void; show: (p: Problem[]) => void; insert: (t: string) => void; mark: (lines: number[]) => void }

export function makeEditor(initial: string, onChange: (text: string) => void, rows = 14): Editor {
  const gutter = h('div', { class: 'gutter' });
  const area = h('textarea', { class: 'code', spellcheck: 'false', rows, wrap: 'off', autocomplete: 'off', autocapitalize: 'off' }) as HTMLTextAreaElement;
  const problems = h('div', { class: 'problems' });
  let bad = new Set<number>();
  let ran = new Set<number>();
  const renumber = () => {
    const n = area.value.split('\n').length;
    clear(gutter);
    for (let i = 1; i <= n; i++) gutter.appendChild(h('div', { class: bad.has(i) ? 'ln bad' : ran.has(i) ? 'ln ran' : 'ln', text: i }));
    gutter.scrollTop = area.scrollTop;
  };
  area.value = initial;
  area.addEventListener('input', () => { ran = new Set(); renumber(); onChange(area.value); });
  area.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const edited = editKey(area.value, area.selectionStart, area.selectionEnd, e.key, e.shiftKey);
    if (!edited) return;
    e.preventDefault();
    area.value = edited.text;
    area.setSelectionRange(edited.caret, edited.caret);
    ran = new Set(); renumber(); onChange(area.value);
  });
  area.addEventListener('scroll', () => { gutter.scrollTop = area.scrollTop; });
  area.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Tab') { e.preventDefault(); ed.insert('  '); }
    if (e.key === 'Escape') area.blur();
  });
  const ed: Editor = {
    el: h('div', { class: 'editor-wrap' }, h('div', { class: 'editor' }, gutter, area), problems),
    area, problems,
    get: () => area.value,
    set: (t) => { area.value = t; ran = new Set(); renumber(); onChange(t); },
    mark: (lines) => { ran = new Set(lines); renumber(); },
    insert: (t) => {
      const a = area.selectionStart, b = area.selectionEnd;
      area.value = area.value.slice(0, a) + t + area.value.slice(b);
      area.selectionStart = area.selectionEnd = a + t.length;
      area.focus();
      renumber(); onChange(area.value);
    },
    show: (raw) => {
      const list = raw.map(explain);
      bad = new Set(list.map((p) => p.line));
      renumber();
      clear(problems);
      const lines = area.value.split('\n');
      for (const p of list) {
        problems.appendChild(h('button', {
          class: 'problem', title: 'Jump to the mistake',
          onclick: () => {
            let idx = 0;
            for (let i = 0; i < p.line - 1 && i < lines.length; i++) idx += lines[i].length + 1;
            idx += p.col - 1;
            let end = idx;
            while (end < area.value.length && /[A-Za-z0-9_]/.test(area.value[end])) end++;
            area.focus();
            area.setSelectionRange(idx, Math.max(end, idx + 1));
          },
        }, h('b', { text: `${p.line}:${p.col}` }), ' ' + p.msg, h('code', { text: (lines[p.line - 1] ?? '').trim() })));
      }
    },
  };
  renumber();
  return ed;
}

// --- training dummy: runs the real engine on a spell and reports what happened ---------------

interface DummyResult { lines: Child[]; ok: boolean; used?: number; budget?: number; fizzled?: boolean }

function dummyTest(src: string, color: number, dist: number, count: number): DummyResult {
  const s = S();
  const b = build(src, unlocked(s));
  if (!b.ok || !b.info) return { lines: ['Fix the mistakes first.'], ok: false };
  const type = b.info.type;
  if (type === 'charm') return { lines: ['Charms are tested on their item, under Character.'], ok: false };
  const fami = type === 'familiar';
  const bx = 1 + dist, by = 3;
  const offs = type === 'beam' ? [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]] : [[0, 0], [1, 0], [0, 1], [0, -1], [1, 1], [1, -1]];
  const monsters = offs.slice(0, count).map(([dx, dy]) => ({ kind: 'dummy', level: 1, x: bx + dx, y: by + dy, color }))
    .filter((m) => m.x < ARENA_W && m.y >= 0 && m.y < ARENA_H);
  const base = playerSetup(s);
  // a familiar spell is tried the way a fight runs it: a rune calls a familiar of power DUMMY_FAMILIAR, and it takes its first turn
  const runes = type === 'staff' ? [] : fami ? [{ name: 'call', src: `spell call: bolt { summon(FIRE, ${DUMMY_FAMILIAR}) }`, count: 1, skill: 1 }] : [{ name: b.info.name, src, count: 1, skill: skillOf(s, type) }];
  const f = createFight({
    rules: RULES_VERSION, seed: 12345, px: 1, py: 3, monsters,
    player: { ...base, staffSrc: type === 'staff' ? src : base.staffSrc, familiarSrc: fami ? src : base.familiarSrc, runes },
  });
  const from = f.events.length;
  const err = act(f, type === 'staff' ? { k: 'staff', tx: bx, ty: by } : { k: 'rune', slot: 0, tx: bx, ty: by });
  if (err) return { lines: [`${err[0].toUpperCase()}${err.slice(1)} — a ${type} reaches ${TYPE_RANGE[type]} tile${TYPE_RANGE[type] === 1 ? '' : 's'}.`], ok: false };
  const isFam = (id: number | undefined) => id !== undefined && f.units[id]?.kind === 'familiar';
  if (fami) for (let i = 0; i < 4 && !f.over && !f.events.slice(from).some((e) => (e.t === 'cast' || e.t === 'fizzle') && isFam(e.id)); i++) act(f, { k: 'wait' });
  const ev = f.events.slice(from);
  const budget = type === 'staff' ? staffBudget(s.staffTier) : fami ? familiarBudget(DUMMY_FAMILIAR) : RUNE_BUDGET;
  const lines: Child[] = [];
  const fz = ev.find((e) => e.t === 'fizzle' && (fami ? isFam(e.id) : e.id === 0));
  const bar = f.units[0].barMax;
  if (fz) {
    lines.push(h('div', { class: 'res bad', text: `FIZZLE — ${FIZZLE_TEXT[(fz.s ?? 'budget') as Fizzle]}. Nothing happens${fami ? ' on that turn of the familiar' : ' and the rune is still used up'}.` }));
    lines.push(h('div', { class: 'res', text: `Compute: ${budget} / ${budget} (all of it)${fami ? '' : ` · speed bar ${bar} ticks`}` }));
    return { lines, ok: false, used: budget, budget, fizzled: true };
  }
  if (fami) lines.push(h('div', { class: 'res', text: `Tried as a familiar of power ${DUMMY_FAMILIAR}: ${budget} compute on each of its turns. Its first turn:` }));
  const cast = ev.find((e) => e.t === 'cast' && (fami ? isFam(e.id) : e.id === 0));
  const used = cast?.used ?? 0;
  // who did what: every hit, status and shove belongs to whoever cast last before it
  let total = 0, famTotal = 0;
  const per = new Map<number, string[]>();
  const famPer = new Map<number, string[]>();
  const shield = ev.find((e) => e.t === 'shield' && e.id === 0 && (e.n ?? 0) > 0);
  const fam = fami ? undefined : ev.find((e) => e.t === 'summon');
  let actor = 0;
  for (const e of ev) {
    if (e.t === 'cast' || e.t === 'miss') { actor = e.id ?? 0; continue; }
    if (e.id === undefined || e.id === 0 || isFam(e.id)) continue;
    const mine = !isFam(actor) || fami;
    const map = mine ? per : famPer;
    const list = map.get(e.id) ?? [];
    if (e.t === 'hit') {
      if (mine) total += e.dmg ?? 0; else famTotal += e.dmg ?? 0;
      list.push(`${e.dmg} ${ELEMENTS[e.el ?? 0]}${(e.tag ?? 0) > 0 ? ' (weak!)' : (e.tag ?? 0) < 0 ? ' (resisted)' : ''}`);
    }
    else if (e.t === 'status' && (e.turns ?? 0) > 0) list.push(`${STATUSES[e.st ?? 0]} ${e.turns} turn${e.turns === 1 ? '' : 's'}`);
    else if (e.t === 'shove') list.push('shoved');
    else if (e.t === 'capture') list.push(e.ok ? 'captured' : 'capture fails above 25% health');
    map.set(e.id, list);
  }
  lines.push(h('div', { class: 'res good', text: `${fami ? 'Damage' : 'Total damage'} ${total}` }));
  for (const [id, list] of per) if (list.length) lines.push(h('div', { class: 'res', text: `dummy ${id}: ${list.join(', ')}` }));
  if (shield) lines.push(h('div', { class: 'res good', text: `You: shield ${shield.n} for ${shield.turns} turn${shield.turns === 1 ? '' : 's'} — every hit on you is ${shield.n} smaller` }));
  if (fam) {
    const prog = s.familiarSrc ? 'runs your familiar spell' : 'bolts the nearest monster';
    lines.push(h('div', { class: 'res good', text: fam.ok ? `A ${ELEMENTS[fam.el ?? 0]} familiar with ${fam.n} health appears beside you: it ${prog} on 3 of its turns` : 'No free tile beside you: the familiar cannot appear' }));
    for (const [id, list] of famPer) if (list.length) lines.push(h('div', { class: 'res mini', text: `…already, before your next turn — familiar on dummy ${id}: ${list.join(', ')}${famTotal ? ` (not counted above)` : ''}` }));
  }
  if (per.size === 0 && !shield && !fam) lines.push(h('div', { class: 'res', text: fami ? 'The familiar ran your spell but did nothing to the dummy.' : 'The spell ran but did nothing to the dummy.' }));
  lines.push(h('div', { class: 'res', text: `Compute: ${used} / ${budget}` }, h('span', { class: 'meter' }, h('i', { style: `width:${Math.min(100, (used * 100) / budget)}%` }))));
  if (!fami) lines.push(h('div', { class: 'res', text: `Speed bar after casting: ${bar} ticks${type === 'staff' ? ` · mana ${Math.ceil(used / 2)}` : ''}` }));
  return { lines, ok: true, used, budget, fizzled: false };
}

// --- step through: the debugger -----------------------------------------------------------

/**
 * Runs the spell in the editor once against the dummy, recording every instruction, then lets the player walk
 * through them: the line lights up in the editor, and the variables, the stack and the compute are shown.
 */
function stepThrough(ed: Editor, color: number, dist: number, count: number): HTMLElement {
  const s = S();
  const src = ed.get();
  const b = build(src, unlocked(s));
  if (!b.ok || !b.program || !b.info) return h('div', { class: 'res', text: 'Fix the mistakes first.' });
  const prog = b.program;
  const type = b.info.type;
  const bx = 1 + dist, by = 3;
  const offs = type === 'beam' ? [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]] : [[0, 0], [1, 0], [0, 1], [0, -1], [1, 1], [1, -1]];
  const monsters = offs.slice(0, count).map(([dx, dy]) => ({ kind: 'dummy', level: 1, x: bx + dx, y: by + dy, color }))
    .filter((m) => m.x < ARENA_W && m.y >= 0 && m.y < ARENA_H);
  const f = createFight({ rules: RULES_VERSION, seed: 12345, px: 1, py: 3, monsters, player: { ...playerSetup(s), runes: [] } });
  const me = f.units[0];
  const targets = targetsFrom(f, me, me.x, me.y, type === 'familiar' ? 'bolt' : type, bx, by);
  if (targets.length === 0) return h('div', { class: 'res', text: `Out of reach: a ${type} reaches ${TYPE_RANGE[type]} tile${TYPE_RANGE[type] === 1 ? '' : 's'}. Change the distance.` });
  const budget = type === 'staff' ? staffBudget(s.staffTier) : type === 'familiar' ? familiarBudget(DUMMY_FAMILIAR) : RUNE_BUDGET;
  const steps: TraceStep[] = [];
  const res = run(prog, { budget, self: me.id, targets, host: makeHost(f, me), halfStatus: type === 'curse', trace: (t) => { if (steps.length < 5000) steps.push(t); } });
  const names = prog.names ?? [];
  const srcLines = src.split('\n');
  let i = 0;
  const view = h('div', { class: 'dbg' });
  const show = () => {
    const t = steps[i];
    clear(view);
    if (!t) { view.appendChild(h('div', { class: 'res', text: 'Nothing ran.' })); return; }
    ed.mark([t.line]);
    const vars = names.map((n, k) => (n && !n.startsWith('#') ? [n, t.slots[k]] : null)).filter((x): x is [string, number] => x !== null);
    view.append(
      h('div', { class: 'dbg-head' }, h('b', { text: `Step ${i + 1} of ${steps.length}` }), ` · line ${t.line}`),
      h('pre', { class: 'dbg-line', text: (srcLines[t.line - 1] ?? '').trim() || ' ' }),
      h('div', { class: 'mini', text: `instruction ${String(t.pc).padStart(3, '0')} ${OP_NAMES[t.op]}` }),
      h('div', { class: 'res' + (t.fizzle ? ' bad' : ''), text: t.fizzle ? `FIZZLE here — ${FIZZLE_TEXT[t.fizzle]}` : `Compute ${t.used} / ${budget}` },
        h('span', { class: 'meter' }, h('i', { style: `width:${Math.min(100, (t.used * 100) / budget)}%` }))),
      h('table', { class: 'help-table dbg-vars' },
        h('tr', null, h('th', { text: 'variable' }), h('th', { text: 'value' })),
        vars.length ? vars.map(([n, v]) => h('tr', null, h('td', { text: n }), h('td', { text: String(v) }))) : h('tr', null, h('td', { text: '(none yet)' }), h('td', { text: '' }))),
      h('div', { class: 'mini', text: `stack: [${t.stack.join(', ')}] · effects so far: ${t.effects}` }));
    const nextLine = () => { let j = i + 1; while (j < steps.length - 1 && steps[j].line === t.line) j++; return Math.min(j, steps.length - 1); };
    const prevLine = () => { let j = i - 1; while (j > 0 && steps[j].line === t.line) j--; return Math.max(j, 0); };
    view.appendChild(h('div', { class: 'dbg-ctl' },
      button('⏮', () => { i = 0; show(); }, 'small', i === 0, 'First step'),
      button('◀ line', () => { i = prevLine(); show(); }, 'small', i === 0, 'Back to the line before'),
      button('◀', () => { i--; show(); }, 'small', i === 0, 'One instruction back'),
      button('▶', () => { i++; show(); }, 'small', i >= steps.length - 1, 'One instruction on'),
      button('line ▶', () => { i = nextLine(); show(); }, 'small primary', i >= steps.length - 1, 'On to the next line'),
      button('⏭', () => { i = steps.length - 1; show(); }, 'small', i >= steps.length - 1, 'Last step')));
    if (i === steps.length - 1) view.appendChild(h('div', { class: 'res ' + (res.ok ? 'good' : 'bad'), text: res.ok ? `Done: ${res.effects.length} effect${res.effects.length === 1 ? '' : 's'}, ${res.used} compute.` : `The spell fizzled — ${FIZZLE_TEXT[res.fizzle ?? 'budget']}.` }));
  };
  show();
  return view;
}

// --- spellbook ------------------------------------------------------------------------------

const NEW_SPELL = 'spell new_spell: bolt {\n  hit(FIRE, 40)\n}';
const WORD_GROUPS: [string, string[]][] = [
  ['spell types', [...SPELL_TYPES]],
  ['instructions', ['let', 'if', 'else', 'while', 'repeat', 'each', 'stop', 'give', 'and', 'or', 'not']],
  ['effects', ['hit', 'afflict', 'shove', 'capture', 'shield', 'summon']],
  ['questions', Object.keys(FUNCTIONS).filter((k) => FUNCTIONS[k].ret !== null)],
  ['units', ['self', 'target']],
  ['elements', [...ELEMENTS]],
  ['statuses', [...STATUSES]],
  ['colours', [...COLORS]],
];

export function openSpellbook(focusId?: number) {
  const s = S();
  const u = unlocked(s);
  let currentId: number | null = focusId ?? s.spells[0]?.id ?? null;
  let dirty = false;

  const list = h('div', { class: 'sb-list' });
  const side = h('div', { class: 'sb-side' });
  const result = h('div', { class: 'test-result' });
  const selColor = h('select', { title: 'Dummy colour' }, h('option', { value: '-1', text: 'grey dummy' }), COLORS.map((c, i) => h('option', { value: i, text: `${c} dummy` }))) as HTMLSelectElement;
  const selDist = h('select', { title: 'Distance' }, [1, 2, 3, 4, 5, 6].map((d) => h('option', { value: d, text: `${d} tile${d > 1 ? 's' : ''} away`, selected: d === 3 }))) as HTMLSelectElement;
  const selCount = h('select', { title: 'How many dummies' }, [1, 2, 3, 4, 5, 6].map((d) => h('option', { value: d, text: `${d} dumm${d > 1 ? 'ies' : 'y'}` }))) as HTMLSelectElement;

  let previewTimer = 0;
  const refreshSide = (text: string) => {
    const r = check(text, u);
    const b = r.ok ? build(text, u) : null;
    const errors = b && !b.ok ? b.errors : r.errors;
    ed.show(errors);
    clear(side);
    const info = r.info;
    const ok = !!b && b.ok;
    const type = info?.type ?? 'bolt';
    side.appendChild(h('div', { class: 'rune-preview' }, sig(type, info?.element ?? -1, 132, !ok)));
    side.appendChild(h('div', { class: 'spell-id' }, h('b', { text: info?.name ?? '—' }), ` · ${info ? type : 'no type yet'}`));
    side.appendChild(h('div', { class: ok ? 'status ok' : 'status bad', id: 'spell-status', text: ok ? '✓ This spell is fine' : `${errors.length} thing${errors.length === 1 ? '' : 's'} to fix` }));
    if (ok && b && b.program) {
      const n = b.program.code.length / 2;
      side.appendChild(h('div', { class: 'mini', title: disassemble(b.program).join('\n'), text: `${n} instruction${n === 1 ? '' : 's'} of bytecode · ${WORD_HELP[type] ?? ''}` }));
      if (type !== 'charm') {
        // live compute: the same dummy cast as the button below, a moment after typing stops
        const pv = h('div', { class: 'res preview', id: 'compute-preview', text: 'Compute on the dummy: …' });
        side.appendChild(pv);
        if (previewTimer) window.clearTimeout(previewTimer);
        previewTimer = window.setTimeout(() => {
          const r = dummyTest(text, Number(selColor.value), Number(selDist.value), Number(selCount.value));
          clear(pv);
          if (r.budget === undefined) { pv.textContent = 'Compute on the dummy: out of reach — change the distance below'; return; }
          pv.className = 'res preview' + (r.fizzled ? ' bad' : '');
          pv.append(r.fizzled ? `Compute on the dummy: more than ${r.budget} — it would FIZZLE` : `Compute on the dummy: ${r.used} / ${r.budget}`,
            h('span', { class: 'meter' }, h('i', { style: `width:${Math.min(100, ((r.used ?? 0) * 100) / r.budget)}%` })));
        }, 200);
      }
    }
    const saved = currentId !== null ? s.spells.find((x) => x.id === currentId) : undefined;
    const row = h('div', { class: 'row wrap' });
    row.appendChild(button(saved ? (dirty ? 'Save changes' : 'Saved') : 'Save to spellbook', () => {
      if (!ok) return;
      if (saved) saved.src = text; else { const id = s.nextId++; s.spells.push({ id, src: text }); currentId = id; }
      dirty = false;
      persist();
      toast(`Saved ${info?.name}.`, 'good');
      refreshList(); refreshSide(text);
    }, 'primary', !ok || (!!saved && !dirty), ok ? '' : 'A spell with mistakes cannot be saved'));
    if (ok && type === 'staff') row.appendChild(button(s.staffSrc === text ? 'In your staff' : 'Load into staff', () => {
      if (!saved || dirty) { toast('Save the spell first.', 'bad'); return; }
      const e = setStaff(s, saved.id);
      if (e) toast(e, 'bad'); else { persist(); refreshGem(); toast('Your staff now runs this program.', 'good'); refreshSide(text); }
    }, '', s.staffSrc === text));
    if (ok && type === 'familiar') row.appendChild(button(s.familiarSrc === text ? 'Your familiars run this' : 'Load as familiar', () => {
      if (!saved || dirty) { toast('Save the spell first.', 'bad'); return; }
      const e = setFamiliar(s, saved.id);
      if (e) toast(e, 'bad'); else { persist(); toast('Your familiars now run this program.', 'good'); refreshSide(text); }
    }, '', s.familiarSrc === text));
    if (ok && (RUNE_TYPES as readonly string[]).includes(type)) row.appendChild(button('Make runes…', () => { if (!saved || dirty) toast('Save the spell first.', 'bad'); else openRunes(); }));
    if (saved) row.appendChild(button('Delete', () => {
      s.spells = s.spells.filter((x) => x.id !== saved.id);
      currentId = s.spells[0]?.id ?? null;
      persist();
      dirty = false;
      ed.set(currentId !== null ? s.spells.find((x) => x.id === currentId)?.src ?? NEW_SPELL : NEW_SPELL);
      dirty = false;
      refreshList();
    }, 'danger'));
    side.appendChild(row);
    side.appendChild(h('div', { class: 'cap', text: 'TRAINING DUMMY — free, uses no rune' }));
    side.appendChild(h('div', { class: 'row wrap' }, selColor, selDist, selCount));
    side.appendChild(h('div', { class: 'row wrap' },
      button('Cast at the dummy', () => {
        clear(result);
        ed.mark([]);
        const out = dummyTest(ed.get(), Number(selColor.value), Number(selDist.value), Number(selCount.value));
        for (const l of out.lines) result.appendChild(l instanceof Node ? l : h('div', { class: 'res', text: String(l) }));
      }, '', !ok || type === 'charm'),
      button('Step through', () => {
        clear(result);
        const out = stepThrough(ed, Number(selColor.value), Number(selDist.value), Number(selCount.value));
        result.appendChild(out);
        // on a short window the side column runs below the fold: bring the debugger up
        out.scrollIntoView({ block: 'nearest' });
      }, '', !ok || type === 'charm', 'Run the spell one instruction at a time against the dummy, watching variables and compute')));
    if (ok && type === 'charm') side.appendChild(h('div', { class: 'mini', text: 'Charms are tried on their item, under Character (C).' }));
    side.appendChild(result);
  };

  const ed = makeEditor('', (text) => { dirty = true; refreshSide(text); }, 15);

  const load = (id: number | null, text?: string) => {
    currentId = id;
    clear(result);
    ed.set(text ?? (id !== null ? s.spells.find((x) => x.id === id)?.src ?? NEW_SPELL : NEW_SPELL));
    dirty = id === null;
    refreshList();
    refreshSide(ed.get());
  };

  function refreshList() {
    clear(list);
    for (const sp of s.spells) {
      const r = check(sp.src, u);
      list.appendChild(h('button', { class: 'sb-item' + (sp.id === currentId ? ' sel' : ''), onclick: () => load(sp.id) },
        sig(r.info?.type ?? 'bolt', r.info?.element ?? -1, 30, !r.ok), h('span', { text: r.info?.name ?? '(broken)' }), h('small', { text: r.info?.type ?? '' })));
    }
    list.appendChild(button('+ New spell', () => load(null, NEW_SPELL), 'small'));
    const ex = h('select', { class: 'examples', onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value;
      if (v !== '') load(null, [...STARTER_SPELLS, STARTER_STAFF, ...EXAMPLE_SPELLS, CHARM_EXAMPLE][Number(v)]);
      (e.target as HTMLSelectElement).value = '';
    } }, h('option', { value: '', text: 'Open an example…' }),
      ['ember (bolt)', 'ice_pick (strike)', 'first_staff (staff)', 'two_tongues (bolt)', 'storm (burst)', 'sunlance (beam)', 'ash_garden (field)', 'hex (curse)', 'snare (bind)', 'third_blow (charm)']
        .map((n, i) => h('option', { value: i, text: n })));
    list.appendChild(ex);
  }

  const words = h('div', { class: 'words' });
  for (const [group, ws2] of WORD_GROUPS) {
    const row = h('div', { class: 'word-row' }, h('span', { class: 'cap', text: group }));
    for (const w of ws2) {
      const locked = UNLOCK_LEVEL[w] !== undefined && u !== null && !u.has(w);
      const li = LESSONS.findIndex((l) => l.unlocks.includes(w));
      row.appendChild(h('button', {
        class: 'word' + (locked ? ' locked' : ''), title: (WORD_HELP[w] ?? w) + (locked ? ` — the Academy teaches it in lesson ${li + 1}: ${LESSONS[li]?.title}` : ''),
        onclick: () => ed.insert(FUNCTIONS[w] ? `${w}(` : w),
      }, w, locked ? h('sup', { text: `§${li + 1}` }) : null));
    }
    words.appendChild(row);
  }

  openPanel('SPELLBOOK', h('div', { class: 'spellbook' }, list, h('div', { class: 'sb-main' }, ed.el, words), side), {
    wide: true, id: 'spellbook',
    onClose: () => { if (dirty && currentId !== null) toast('Unsaved changes were dropped.'); },
  });
  load(currentId);
  dirty = currentId === null;
}

const CHARM_EXAMPLE = `spell third_blow: charm {
  # a charm reads its item's inputs and gives one number back
  if input(1) % 3 == 0 { give input(1) * 2 }
  give input(1)
}`;

// --- rune forge -----------------------------------------------------------------------------

export function openRunes() {
  const s = S();
  const u = unlocked(s);
  const body = h('div', { class: 'runes' });
  const render = () => {
    clear(body);
    const can = inHub() || s.testing;
    body.appendChild(h('div', { class: 'banner' + (can ? '' : ' warn') },
      h('b', { text: `${s.empties} empty rune${s.empties === 1 ? '' : 's'}` }),
      can ? ' — each becomes a stack of runes. Casting uses them up.' : ' — enchant in Haven, at the Rune Forge.'));
    body.appendChild(h('div', { class: 'cap', text: 'ENCHANT A SPELL' }));
    const grid = h('div', { class: 'cards' });
    for (const sp of s.spells) {
      const b = build(sp.src, u);
      if (!b.info || !(RUNE_TYPES as readonly string[]).includes(b.info.type)) continue;
      const sk = skillOf(s, b.info.type);
      grid.appendChild(h('div', { class: 'card' }, sig(b.info.type, b.info.element, 54, !b.ok),
        h('div', { class: 'card-main' }, h('b', { text: b.info.name }), h('small', { text: `${b.info.type} · skill ${sk} → makes ${sk === 1 ? '50' : sk === 2 ? '100–150' : '200–300'}` })),
        button('Enchant', () => {
          const before = skillLevels(s);
          const r = enchant(s, sp.id);
          if (!r.ok) { toast(r.why, 'bad'); return; }
          skillToasts(before);
          persist();
          toast(`Enchanted ${r.made} ${r.stack.name} runes.`, 'good');
          render();
        }, 'primary', !can || s.empties < 1 || !b.ok, !b.ok ? 'This spell has a mistake' : '')));
    }
    if (!grid.children.length) grid.appendChild(h('div', { class: 'mini', text: 'No rune spells in your spellbook yet. Press B to write one.' }));
    body.appendChild(grid);
    body.appendChild(h('div', { class: 'cap', text: `YOUR RUNES — carry up to ${BELT_SIZE} stacks into a fight (${s.belt.length}/${BELT_SIZE})` }));
    const stacks = h('div', { class: 'cards' });
    for (const st of s.stacks) {
      const slot = s.belt.indexOf(st.id);
      stacks.appendChild(h('div', { class: 'card' + (slot >= 0 ? ' on' : '') }, sig(st.type, st.element, 54),
        h('div', { class: 'card-main', title: st.src }, h('b', { text: `${st.name} ×${st.count}` }), h('small', { text: `${st.type}${slot >= 0 ? ` · key ${slot + 1} in fights` : ' · left at home'}` })),
        button(slot >= 0 ? 'Take off belt' : 'Put on belt', () => { const e = toggleBelt(s, st.id); if (e) toast(e, 'bad'); persist(); render(); }, 'small')));
    }
    if (!s.stacks.length) stacks.appendChild(h('div', { class: 'mini', text: 'No runes yet. Enchant a spell above.' }));
    body.appendChild(stacks);
  };
  render();
  openPanel('RUNE FORGE', body, { wide: true, id: 'runes' });
}

// --- shop -----------------------------------------------------------------------------------

export function openShop() {
  const s = S();
  const body = h('div', { class: 'shop' });
  const render = () => {
    clear(body);
    body.appendChild(h('div', { class: 'banner' }, h('b', { text: `${s.coins} coins` }), ` · ${s.hides} hide${s.hides === 1 ? '' : 's'} · ${s.empties} empty rune${s.empties === 1 ? '' : 's'}`));
    const row = (title: string, sub: string, btns: Child) => body.appendChild(h('div', { class: 'card' }, h('div', { class: 'card-main' }, h('b', { text: title }), h('small', { text: sub })), btns));
    row('Sell hides', `${HIDE_PRICE} coins each. Every monster you beat drops one; a captured monster gives three.`,
      [button('Sell 1', () => { sellHides(s, 1); persist(); render(); }, 'small', s.hides < 1), button(`Sell all (${s.hides})`, () => { sellHides(s, s.hides); persist(); render(); }, 'small primary', s.hides < 1)]);
    row('Empty rune', `${RUNE_PRICE} coins — the price of 16 hides. Enchant it at the Rune Forge.`,
      button('Buy', () => { const e = buyRune(s); if (e) toast(e, 'bad'); else toast('Bought an empty rune.', 'good'); persist(); render(); }, 'small primary', s.coins < RUNE_PRICE));
    const next = s.staffTier < 5;
    row(`Staff Mk ${s.staffTier}`, next
      ? `Now ${staffBudget(s.staffTier)} compute, +${staffBonus(s.staffTier)} power. Next ${staffBudget(s.staffTier + 1)} compute, +${staffBonus(s.staffTier + 1)} power: ${STAFF_PRICES[s.staffTier]} coins.`
      : `${staffBudget(s.staffTier)} compute, +${staffBonus(s.staffTier)} power. The best there is.`,
      next ? button('Upgrade', () => { const e = buyStaff(s); if (e) toast(e, 'bad'); else toast('Staff upgraded.', 'good'); persist(); render(); }, 'small primary', s.coins < STAFF_PRICES[s.staffTier]) : null);
  };
  render();
  openPanel('SHOP', body, { id: 'shop' });
}

// --- character ------------------------------------------------------------------------------

function openCharm(item: Item) {
  const s = S();
  const p = item.puzzle;
  if (!p) return;
  const verdict = h('div', { class: 'test-result' });
  const table = h('table', { class: 'charm-table' },
    h('tr', null, Array.from({ length: p.nin }, (_, i) => h('th', { text: `input(${i + 1})` })), h('th', { text: 'must give' })),
    p.rows.map((r) => h('tr', null, r.inp.slice(0, p.nin).map((v) => h('td', { text: v })), h('td', { class: 'want', text: r.out }))));
  const start = `spell ${item.name.split(' ')[0].toLowerCase()}_charm: charm {\n  give input(1)\n}`;
  const ed = makeEditor(start, (t) => ed.show(check(t, unlocked(s)).errors), 9);
  ed.show(check(start, unlocked(s)).errors);
  const body = h('div', { class: 'charm' },
    h('div', { class: 'banner' }, h('b', { text: item.name }), ` — ${item.desc}. Find the rule: hidden rows are checked too.`),
    h('div', { class: 'charm-grid' }, table, h('div', null, ed.el,
      h('div', { class: 'row wrap' }, button('Check the charm', () => {
        clear(verdict);
        const v = verifyCharm(p, ed.get(), unlocked(s));
        if (v.errors.length) { ed.show(v.errors); verdict.appendChild(h('div', { class: 'res bad', text: 'The charm has mistakes — see the list.' })); return; }
        if (!v.ok && v.fail) {
          const f = v.fail;
          verdict.appendChild(h('div', { class: 'res bad', text: f.hidden
            ? 'Right on every row you can see, but wrong on a hidden row. The rule is not quite it yet.'
            : `Wrong for ${f.inp.slice(0, p.nin).map((x, i) => `input(${i + 1}) = ${x}`).join(', ')}: wanted ${f.want}, got ${f.fizzle ? `a fizzle (${FIZZLE_TEXT[f.fizzle as Fizzle]})` : f.got === null ? 'nothing (no give was reached)' : f.got}.` }));
          return;
        }
        item.solved = true;
        if (markSpecial(s, 'charm')) toast('★ Charms used for real: lesson mastered.', 'good');
        if (v.bonus) applyBonus(item);
        for (const o of s.items) if (o.slot === item.slot) o.worn = false;
        item.worn = true;
        persist();
        toast(`${item.name} fits. You are wearing it.`, 'good');
        verdict.appendChild(h('div', { class: 'res good', text: `Solved: ${v.used} compute (target ${p.par}).${v.bonus ? ' Lean code: item +20%.' : ' Beat the target for +20%.'}` }));
        verdict.appendChild(button('Back to character', () => openCharacter(), 'primary'));
      }, 'primary'), button('Back', () => openCharacter())), verdict)));
  openPanel('CODED EQUIPMENT', body, { wide: true, id: 'charm' });
}

export function openCharacter() {
  const s = S();
  const body = h('div', { class: 'character' });
  const need = s.level < MAX_LEVEL ? xpForLevel(s.level + 1) : s.xp;
  const have = s.xp - xpForLevel(s.level), span = Math.max(1, need - xpForLevel(s.level));
  body.appendChild(h('div', { class: 'banner' }, h('b', { text: `Level ${s.level}` }),
    ` · ${freeCapped(s) ? `free limit · ${have} xp kept` : s.level < MAX_LEVEL ? `${have} / ${span} xp to level ${s.level + 1}` : 'max level'} · ${maxHp(s.level)} health · +${5 * (s.level - 1)}% damage · ${s.wins} wins in ${s.fights} fights`,
    h('span', { class: 'meter wide' }, h('i', { style: `width:${Math.min(100, (have * 100) / span)}%` }))));

  // twelve skills, each a level and a bar: what trains it and how far the next level is wait in the tooltip
  body.appendChild(h('div', { class: 'row wrap' }, h('span', { class: 'cap', id: 'skills-cap', text: `SKILLS — total level ${totalLevel(s)}` }),
    remote.hosted ? button('Hiscores', () => void openHiscores(), 'small') : null));
  const skills = h('div', { class: 'skills' });
  for (const k of SKILLS) {
    const p = skillProgress(s, k), isType = (RUNE_TYPES as readonly string[]).includes(k);
    const lockedType = isType && UNLOCK_LEVEL[k] !== undefined && !s.testing && !unlockedByLessons(s).has(k);
    const how = isType ? `cast ${k} runes · level ${TIER2_LEVEL}: +25% damage · level ${TIER3_LEVEL}: +50%` : SKILL_HOW[k];
    const tip = lockedType ? `taught in Academy lesson ${LESSONS.findIndex((l) => l.unlocks.includes(k)) + 1}` : `${how} · ${p.xp} xp${p.level < SKILL_MAX ? ` · ${p.span - p.into} to level ${p.level + 1}` : ''}`;
    skills.appendChild(h('div', { class: 'skill' + (lockedType ? ' locked' : ''), 'data-skill': k, title: tip },
      isType ? sig(k, -1, 34, lockedType) : h('span', { class: 'skill-ico', text: SKILL_ICON[k] ?? '◆' }),
      h('div', { class: 'skill-main' }, h('div', { class: 'skill-top' }, h('b', { text: SKILL_NAMES[k] }), h('span', { class: 'skill-lv', text: String(p.level) })),
        h('span', { class: 'meter' }, h('i', { style: `width:${Math.min(100, (p.into * 100) / p.span)}%` })))));
  }
  body.appendChild(skills);

  body.appendChild(h('div', { class: 'cap', text: s.free ? 'EQUIPMENT — coded gear is for members' : 'EQUIPMENT — magic gear is locked until you write its charm' }));
  const eq = h('div', { class: 'cards' });
  for (let slot = 0; slot < SLOT_NAMES.length; slot++) {
    const worn = s.items.find((i) => i.worn && i.slot === slot);
    eq.appendChild(h('div', { class: 'card' + (worn ? ' on' : '') }, h('div', { class: 'card-main' }, h('b', { text: SLOT_NAMES[slot] }), h('small', { text: worn ? `${worn.name} — ${worn.desc}` : 'nothing worn' }))));
  }
  body.appendChild(eq);
  const inv = h('div', { class: 'cards' });
  for (const it of s.items) {
    if (it.worn) continue;
    inv.appendChild(h('div', { class: 'card' }, h('div', { class: 'card-main' }, h('b', { text: it.name }), h('small', { text: `${SLOT_NAMES[it.slot]} · ${it.desc}${it.solved || !it.puzzle ? '' : ` · locked (tier ${it.puzzle.tier} charm)`}` })),
      it.solved || !it.puzzle
        ? button('Wear', () => { for (const o of s.items) if (o.slot === it.slot) o.worn = false; it.worn = true; persist(); openCharacter(); }, 'small primary')
        : s.free ? button('Members', () => openMembers(), 'small', false, 'Members write the charm that unlocks coded gear')
        : button('Write its charm', () => openCharm(it), 'small primary')));
  }
  if (inv.children.length) { body.appendChild(h('div', { class: 'cap', text: 'IN YOUR PACK' })); body.appendChild(inv); }
  else if (!s.items.length) body.appendChild(h('div', { class: 'mini', text: 'No magic equipment yet. It drops in about 1 win in 10, and always by the 15th.' }));

  body.appendChild(h('div', { class: 'cap', text: 'SPELL WORDS' }));
  const nx = nextStep(s);
  body.appendChild(h('div', { class: 'mini', text: s.testing ? 'Testing game: every word is unlocked.'
    : `${unlockedByLessons(s).size} of ${Object.keys(UNLOCK_LEVEL).length} advanced words unlocked. Lessons (L) open them.${nx && nx.step !== 'use' ? ` Next: lesson ${nx.index + 1}, ${nx.lesson.title}.` : ''}` }));

  const solved = Object.keys(s.chests).filter((k) => s.chests[k].solved);
  if (solved.length) {
    body.appendChild(h('div', { class: 'cap', text: 'CHESTS OPENED' }));
    body.appendChild(h('div', { class: 'mini', text: solved.map((k) => { const c = s.chests[k]; return `#${k}: ${c.tries} tr${c.tries === 1 ? 'y' : 'ies'}, ${Math.round(c.seconds / 60)} min${c.diff ? `, difficulty ${c.diff}/5, fun ${c.fun}/5` : ''}`; }).join(' · ') }));
  }
  openPanel('CHARACTER', body, { wide: true, id: 'character' });
}

// --- help -----------------------------------------------------------------------------------

/** The beginner's guide: the first seven things to do, ticked off from the save. */
export function openGuide() {
  const s = S();
  const g = guideState(s);
  const stepView = (i: number) => {
    const step = GUIDE[i];
    return h('div', { class: 'guide-step' + (g.done[i] ? ' done' : i === g.next ? ' next' : '') },
      h('div', { class: 'guide-head' }, h('span', { class: 'guide-tick', text: g.done[i] ? '✓' : String(i + 1) }), h('b', { text: step.title })),
      g.done[i] ? null : h('div', { class: 'guide-how', text: step.how }),
      g.done[i] ? null : h('div', { class: 'mini', text: step.why }));
  };
  const firstDone = g.done.slice(0, FIRST_STEPS).every(Boolean);
  const idx = GUIDE.map((_, i) => i);
  const body = h('div', { class: 'guide' },
    h('p', { text: g.next < 0
      ? 'Guide done. More: lessons (L), the zones east, chests.'
      : `${g.count} of ${GUIDE.length} done. This list ticks itself off as you play.` }),
    h('div', { class: 'cap', text: firstDone ? 'FIRST STEPS — DONE' : 'FIRST STEPS' }),
    ...(firstDone ? [h('div', { class: 'mini', text: GUIDE.slice(0, FIRST_STEPS).map((x) => '✓ ' + x.title).join(' · ') })] : idx.slice(0, FIRST_STEPS).map(stepView)),
    h('div', { class: 'cap', text: 'NEXT GOALS' }),
    ...idx.slice(FIRST_STEPS).map(stepView),
    h('div', { class: 'mini', text: 'G opens this guide again from anywhere in the world.' }));
  openPanel("Guide", body, { id: 'guide' });
}

export function openHelp() {
  const T = (rows: string[][]) => h('table', { class: 'help-table' }, rows.map((r, i) => h('tr', null, r.map((c) => h(i === 0 ? 'th' : 'td', { text: c })))));
  // what a player looks up mid-game is on top: keys and colours. Everything else is one click away, folded.
  const body = h('div', { class: 'help' },
    h('div', { class: 'cap', text: 'KEYS' }),
    T([['key', 'does'], ['arrows · WASD · click a tile', 'walk'], ['walk into something', 'fight it · open it · enter it'], ['L · B · R · C', 'lessons · spellbook · runes · character'],
      ['G · H · Esc', 'guide · this page · close'], ['wheel · + − · pinch', 'zoom'], ['in a fight: click a lit tile', 'step up to 2 tiles (optional)'], ['1–6 · 0, then click a target', 'cast a rune · the staff'], ['Space · F', 'wait · animation speed']]),
    h('div', { class: 'cap', text: 'COLOURS' }),
    T([['monster', 'weak to (+50%)', 'weak to type (+25%)', 'resists (−50%)'], ...COLORS.map((c, i) => [c, ELEMENTS[COLOR_RULES[i].weakEl], COLOR_RULES[i].weakType, ELEMENTS[COLOR_RULES[i].resistEl]])]),
    more('Speed bars', h('p', { text: 'Every unit has a bar that counts down; at zero it acts. Cheap spells refill a short bar: (10 + compute ÷ 10) × 100 ÷ speed ticks.' })),
    more('Compute: what a spell costs', [
      T([['thing', 'compute'], ['each bytecode instruction', '1'], ['dist, has, resist, rand', '1 extra'], ['each effect (hit, afflict, shove, capture, shield)', '10'], ['power P on one monster, running total', 'P + P² ÷ 50'], ['shield(P, turns), runes only', 'a hit of 2P, × turns'], ['summon(ELEMENT, P), runes only', '20 + (P + P² ÷ 50) × 3'], ['the same on further monsters', 'half price'], ['a rune\'s budget', String(RUNE_BUDGET)]]),
      h('p', { text: 'Too dear: it fizzles, the rune is gone and you wait the longest bar. The staff never runs out; it spends mana (half its compute), +1 a tick.' })]),
    more('Spell types', [
      T([['type', 'what it does'], ...SPELL_TYPES.map((t) => [t, (WORD_HELP[t] ?? '').replace(/^\w+ — /, '')])]),
      h('p', { class: 'mini', text: `In ${MULTI_TYPES.join(', ')}: inside each { … } target is the monster being hit, nearest first; count() says how many.` })]),
    more('Zones', T([['zone', 'monster levels', 'group size'], ...ZONES.slice(1).map((z) => [z.name, `${z.lo}–${z.hi}`, `${z.groupLo}–${z.groupHi}`])])),
    remote.hosted ? more('Parties', h('ul', { class: 'perks' }, ['Click a member to invite them. Up to 4; ★ leads.', 'The leader walks into a pack: members within 6 tiles get 3 seconds to join (Y).', 'The pack has 60% more health per extra member. Own runes, own xp, own loot. Nobody hurts anybody.',
      'Silent for 45 seconds, or offline: a caretaker plays your staff, never your runes.', 'T: phrases, the only way to talk.'].map((t) => h('li', { text: t })))) : null);
  openPanel('HELP', body, { wide: true, id: 'help' });
}

// --- title and HUD ---------------------------------------------------------------------------

export function openTitle() {
  app.mode = 'title';
  const real = loadSave(false), test = loadSave(true);
  const start = (save: ReturnType<typeof newGame>) => {
    app.save = tiered(save); storeSave(save); closePanel(true); enterWorld();
    // a brand-new student starts in the Academy: nobody is expected to just know how to program
    if (!save.testing && Object.keys(save.lessons).length === 0 && save.fights === 0) app.go.academy();
  };
  const seed = () => (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) | 0;
  let armed = 0;
  // the testing game skips the Academy, so on the server it is for coaches and admins only
  const staffOrOffline = !remote.hosted || !!remote.me?.staff;
  const body = h('div', { class: 'title' },
    h('div', { class: 'logo', text: 'SPELLWIRE' }),
    h('div', { class: 'tag', text: 'spells are programs · chests are networks · every fight replays bit for bit' }),
    remote.hosted ? h('div', { class: 'tag online', id: 'title-online', text: `${remote.me?.free ? `Free game · to level ${remote.me.freeLevel}` : 'Members\' edition'} · signed in as ${remote.me?.callsign ?? '…'} · ${remote.online} online` }) : null,
    h('div', { class: 'title-art' }, ['strike', 'bolt', 'beam', 'burst', 'field', 'curse', 'bind'].map((t, i) => sig(t, i % 6, 58))),
    h('div', { class: 'col' },
      real ? button(`Continue — level ${real.level}`, () => start(real), 'primary big') : null,
      button(real ? 'New game (replaces your save)' : 'New game', () => {
        if (real && armed < Date.now()) { armed = Date.now() + 3000; toast('Click again to replace your save with a new game.', 'bad'); return; }
        start(newGame(seed()));
      }, real ? 'big' : 'primary big'),
      staffOrOffline ? button(test ? `Testing game — continue (level ${test.level})` : 'Testing game — everything unlocked', () => start(test ?? testingGame(seed())), 'big') : null,
      staffOrOffline && test ? button('Testing game — start fresh', () => start(testingGame(seed())), 'small') : null,
      remote.hosted ? button('Sign out', () => void signOut(), 'small') : null),
    remote.hosted ? hubLink() : null,
    h('div', { class: 'mini', text: remote.hosted ? 'Your progress is saved to your account, so it follows you to any device.' : 'Saves live in this browser. No server, no internet.' }));
  openPanel('', body, { modal: true, id: 'title' });
}

/** The way back to the hub, and what this game is on the way there. Hosted edition only: the offline file links nowhere. */
export function hubLink(): HTMLElement {
  return h('div', { class: 'mini hub-link' }, 'Spellwire is an optional extra. For your next step, go ', h('a', { href: 'https://me.thexssrat.com', text: 'back to Rat Pack' }), '.');
}

export function refreshHud() {
  const hud = $('hud');
  document.body.dataset.mode = app.mode;
  if (!app.save || app.mode === 'title') { hud.hidden = true; return; }
  hud.hidden = false;
  const s = S();
  const need = s.level < MAX_LEVEL ? xpForLevel(s.level + 1) - xpForLevel(s.level) : 1;
  const have = s.level < MAX_LEVEL ? s.xp - xpForLevel(s.level) : 1;
  const card = $('hud-card');
  clear(card);
  const runes = beltStacks(s).reduce((a, b) => a + b.count, 0);
  card.appendChild(h('div', { class: 'lv' }, h('b', { text: `LV ${s.level}` }), h('span', { class: 'meter' }, h('i', { style: `width:${Math.min(100, (have * 100) / need)}%` })), s.testing ? h('span', { class: 'tagchip', text: 'TESTING' })
    : s.free ? h('button', { class: 'tagchip free', id: 'free-chip', title: 'Free game: see what members get', onclick: () => openMembers() }, 'FREE') : null));
  card.appendChild(h('div', { class: 'stats' },
    h('span', { title: 'Coins', class: 'st coin', text: `◈ ${s.coins}` }), h('span', { title: 'Hides — sell them in the shop', class: 'st', text: `▱ ${s.hides}` }),
    h('span', { title: 'Empty runes — enchant them at the Rune Forge', class: 'st', id: 'hud-empties', text: `⬡ ${s.empties}` }), h('span', { title: 'Enchanted runes on your belt', class: 'st rune', id: 'hud-runes', text: `⬢ ${runes}` })));
  card.appendChild(h('div', { id: 'hud-zone', text: app.mode === 'fight' ? 'FIGHT' : ws.zone === 0 ? 'HAVEN · the hub' : `${ZONES[ws.zone].name.toUpperCase()} · L${ZONES[ws.zone].lo}–${ZONES[ws.zone].hi}` }));
  if (remote.hosted) {
    const sync = remote.sync === 'saving' ? 'saving…' : remote.sync === 'error' ? 'not saved — retrying' : remote.sync === 'conflict' ? (remote.otherTab ? 'not saving — open in another tab' : 'not saving — reload') : remote.sync === 'signedout' ? 'signed out — reload' : 'saved';
    card.appendChild(h('div', { id: 'hud-online', class: 'mini' + (remote.sync === 'error' || remote.sync === 'conflict' || remote.sync === 'signedout' ? ' warn' : ''), text: `${remote.linked ? '●' : '○'} ${remote.online} online · ${sync}` }));
  }
  $('hud-buttons').hidden = app.mode !== 'world';
  const hint = $('hint');
  hint.hidden = app.mode !== 'world';
  const due = s.testing ? [] : dueReviews(s);
  const nx = s.testing ? null : nextStep(s);
  const lesson = nx && nx.step !== 'use' ? `lesson ${nx.index + 1}, ${nx.lesson.title}` : '';
  const guide = s.testing ? null : guideState(s);
  const gnote = guide && guide.next >= 0 ? `Guide (G) ${guide.count}/${GUIDE.length} · ` : '';
  hint.textContent = gnote + (due.length ? `A short review is ready in the Academy — press L: ${due[0].title}.`
    : s.stacks.length === 0 && s.empties === 0 && lesson ? `Press L for the Academy: ${lesson}. Writing it pays an empty rune.`
      : s.stacks.length === 0 && s.empties > 0 ? 'Press R: make runes from a spell at the Rune Forge (only works in Haven).'
        : s.fights === 0 ? 'Walk east out of Haven and bump into a monster. The amber box just outside is chest #1.'
          : guide && guide.next >= 0 ? `Next: ${GUIDE[guide.next].title} — click or press G for how`
            : 'L lessons · B spellbook · R runes · C character · G guide · H help');
  hint.title = guide && guide.next >= 0 ? GUIDE[guide.next].how : lesson ? `Next lesson: ${lesson}` : '';
  hint.classList.toggle('clickable', !!gnote);
  const lb = document.getElementById('btn-lessons');
  if (lb) lb.textContent = due.length ? 'Lessons  L  ●' : 'Lessons  L';
  void EL_COLORS; void NEUTRAL; void C;
}
