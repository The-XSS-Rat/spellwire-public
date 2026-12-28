// Checker: finds every wrong name, wrong value and locked word, with line:column, before a spell is saved.
import { LangError } from './lexer.ts';
import { parse } from './parser.ts';
import type { Expr, Stmt, Spell, Pos, Ref } from './parser.ts';
import {
  SPELL_TYPES, ELEMENTS, STATUSES, COLORS, KEYWORDS, FUNCTIONS, UNLOCK_LEVEL, ALL_WORDS, TYPE_NAMES, MULTI_TYPES,
} from './words.ts';
import type { VType, SpellType } from './words.ts';

export interface Problem { line: number; col: number; msg: string }

export interface SpellInfo {
  name: string;
  type: SpellType;
  element: number; // index into ELEMENTS of the first hit (or the status' element), -1 when none
  words: string[]; // lockable words this spell uses
}

export interface CheckResult {
  ok: boolean;
  errors: Problem[];
  spell: Spell | null;
  info: SpellInfo | null;
}

const STATUS_ELEMENT = [0, 1, 2, 3, 4, 5]; // BURNING→FIRE, FROZEN→FROST, STUNNED→SHOCK, POISONED→VENOM, BLINDED→LIGHT, WEAKENED→SHADOW
// Words added after players had already written spells are not reserved: a spell called 'shield', or
// a variable called 'level', written before those words existed must keep compiling. They are only
// ever used with brackets, and a variable of the same name is looked up first, so nothing is ambiguous.
export const UNRESERVED_WORDS: readonly string[] = ['level', 'def', 'shield', 'summon', 'familiar'];
const RESERVED = new Set<string>(ALL_WORDS.filter((w) => !UNRESERVED_WORDS.includes(w)));
const CHARM_FNS = new Set(['min', 'max', 'abs', 'input']);

function distance(a: string, b: string): number {
  const m = a.length, n = b.length;
  let p2: number[] = [];
  let p1: number[] = [];
  for (let j = 0; j <= n; j++) p1.push(j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      let v = p1[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      if (p1[j] + 1 < v) v = p1[j] + 1;
      if (cur[j - 1] + 1 < v) v = cur[j - 1] + 1;
      // swapping two neighbouring letters counts as one mistake
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] && p2[j - 2] + 1 < v) v = p2[j - 2] + 1;
      cur.push(v);
    }
    p2 = p1;
    p1 = cur;
  }
  return p1[n];
}

export function suggest(word: string, candidates: string[]): string | null {
  const w = word.toLowerCase();
  let best: string | null = null;
  let bestD = 3;
  for (const c of candidates) {
    if (c === word) continue;
    const d = distance(w, c.toLowerCase());
    if (d < bestD && d < w.length && d < c.length) { best = c; bestD = d; }
  }
  return best;
}

export function check(src: string, unlocked: ReadonlySet<string> | null = null): CheckResult {
  let spell: Spell;
  try {
    spell = parse(src);
  } catch (e) {
    if (e instanceof LangError) return { ok: false, errors: [{ line: e.line, col: e.col, msg: e.msg }], spell: null, info: null };
    throw e;
  }

  const errors: Problem[] = [];
  const err = (p: Pos, msg: string) => { errors.push({ line: p.line, col: p.col, msg }); };
  const used = new Set<string>();

  /** Reports a locked word. Returns true when the word may be used. */
  const lock = (p: Pos, word: string): boolean => {
    if (!(word in UNLOCK_LEVEL)) return true;
    used.add(word);
    if (unlocked === null || unlocked.has(word)) return true;
    err(p, `'${word}' is not unlocked yet`);
    return false;
  };

  // --- the spell type -------------------------------------------------------
  let type: SpellType | null = null;
  if ((SPELL_TYPES as readonly string[]).includes(spell.type)) {
    type = spell.type as SpellType;
    lock(spell.typePos, spell.type);
  } else {
    const s = suggest(spell.type, [...SPELL_TYPES]);
    err(spell.typePos, `unknown spell type '${spell.type}'${s ? `, did you mean '${s}'?` : ' — use strike, bolt, beam, burst, field, curse, bind, staff or charm'}`);
  }
  if (RESERVED.has(spell.name)) err(spell.namePos, `'${spell.name}' is a spell word and can't be a spell's name`);
  const charm = type === 'charm';
  const multi = type !== null && MULTI_TYPES.includes(type);

  // --- names ----------------------------------------------------------------
  interface Var { type: VType; slot: number }
  const scopes: Map<string, Var>[] = [new Map()];
  let nslots = 0;
  const findVar = (name: string): Var | null => {
    for (let i = scopes.length - 1; i >= 0; i--) { const v = scopes[i].get(name); if (v) return v; }
    return null;
  };
  const visibleNames = (): string[] => { const out: string[] = []; for (const s of scopes) for (const k of s.keys()) out.push(k); return out; };
  const unknown = (p: Pos, name: string, pool: string[]) => {
    const s = suggest(name, pool);
    err(p, `unknown word '${name}'${s ? `, did you mean '${s}'?` : ''}`);
  };

  let effects = 0;
  let gives = 0;
  let element = -1;
  let inEach = 0;

  const T = (t: VType) => TYPE_NAMES[t];

  function constant(name: string): Ref | null {
    let i = (ELEMENTS as readonly string[]).indexOf(name);
    if (i >= 0) return { k: 'const', type: 'element', value: i };
    i = (STATUSES as readonly string[]).indexOf(name);
    if (i >= 0) return { k: 'const', type: 'status', value: i };
    i = (COLORS as readonly string[]).indexOf(name);
    if (i >= 0) return { k: 'const', type: 'color', value: i };
    return null;
  }

  function expr(e: Expr): VType | null {
    switch (e.k) {
      case 'num': return 'int';
      case 'bool': return 'bool';
      case 'name': {
        const v = findVar(e.name);
        if (v) { e.ref = { k: 'var', slot: v.slot, type: v.type }; return v.type; }
        if (e.name === 'self' || e.name === 'target') {
          if (charm) { err(e, `charms can't see '${e.name}' — use input(1) to input(4)`); return null; }
          e.ref = { k: e.name };
          return 'unit';
        }
        const c = constant(e.name);
        if (c && c.k === 'const') {
          lock(e, e.name);
          e.ref = c;
          return c.type;
        }
        if (e.name in FUNCTIONS) { err(e, `'${e.name}' needs brackets: ${e.name}(…)`); return null; }
        unknown(e, e.name, [...visibleNames(), 'self', 'target', ...ELEMENTS, ...STATUSES, ...COLORS, ...Object.keys(FUNCTIONS)]);
        return null;
      }
      case 'call': {
        const f = call(e, e.name, e.args);
        if (!f) return null;
        if (f.ret === null) { err(e, `'${e.name}' does not give a value — put it on its own line`); return null; }
        return f.ret;
      }
      case 'un': {
        const t = expr(e.e);
        if (t === null) return e.op === '-' ? 'int' : 'bool';
        if (e.op === '-') { if (t !== 'int') err(e.e, `'-' needs a number, got ${T(t)}`); return 'int'; }
        if (t !== 'bool') err(e.e, `'not' needs true/false, got ${T(t)}`);
        return 'bool';
      }
      case 'bin': {
        const l = expr(e.l), r = expr(e.r);
        const op = e.op;
        if (op === 'and' || op === 'or') {
          if (l !== null && l !== 'bool') err(e.l, `'${op}' needs true/false, got ${T(l)}`);
          if (r !== null && r !== 'bool') err(e.r, `'${op}' needs true/false, got ${T(r)}`);
          return 'bool';
        }
        if (op === '==' || op === '!=') {
          if (l !== null && r !== null && l !== r) err(e.r, `can't compare ${T(l)} with ${T(r)}`);
          return 'bool';
        }
        if (l !== null && l !== 'int') err(e.l, `'${op}' needs numbers, got ${T(l)}`);
        if (r !== null && r !== 'int') err(e.r, `'${op}' needs numbers, got ${T(r)}`);
        return op === '<' || op === '<=' || op === '>' || op === '>=' ? 'bool' : 'int';
      }
    }
  }

  function call(p: Pos, name: string, args: Expr[]) {
    const f = FUNCTIONS[name];
    if (!f) {
      for (const a of args) expr(a);
      if (findVar(name)) err(p, `'${name}' is a variable, not something you can call`);
      else unknown(p, name, Object.keys(FUNCTIONS));
      return null;
    }
    lock(p, name);
    const types = args.map((a) => expr(a));
    if (args.length !== f.params.length) {
      const want = f.params.length === 0 ? 'no values' : f.params.length === 1 ? `1 value (${f.labels[0]})` : `${f.params.length} values (${f.labels.join(', ')})`;
      err(p, `'${name}' needs ${want}, got ${args.length}`);
    } else {
      for (let i = 0; i < args.length; i++) {
        const t = types[i];
        if (t !== null && t !== f.params[i]) err(args[i], `${f.labels[i]} must be ${T(f.params[i])}, got ${T(t)}`);
      }
    }
    // rules that depend on the kind of spell
    if (charm) {
      if (f.ret === null) err(p, `charms can't use '${name}' — they only 'give' a number`);
      else if (!CHARM_FNS.has(name)) err(p, `'${name}' doesn't work in a charm`);
    } else if (name === 'input') err(p, "'input' only works in charms");
    if (name === 'input' && args.length === 1) {
      const a = args[0];
      if (a.k !== 'num' || a.v < 1 || a.v > 4) err(a, 'input needs a plain number from 1 to 4');
    }
    if (name === 'capture' && type !== null && type !== 'bind' && !charm) err(p, "'capture' only works in bind spells");
    if (name === 'hit' && type === 'bind') err(p, "bind spells can't hit — they capture and afflict");
    if (name === 'afflict' && args.length === 2 && args[1].k === 'num' && (args[1].v < 1 || args[1].v > 5)) err(args[1], 'turns must be from 1 to 5');
    if (name === 'shove' && args.length === 1 && args[0].k === 'num' && (args[0].v < 1 || args[0].v > 3)) err(args[0], 'tiles must be from 1 to 3');
    if ((name === 'summon' || name === 'shield' || name === 'capture') && type === 'familiar') err(p, `a familiar can't use '${name}' — it hits, afflicts and shoves`);
    if (name === 'summon' && type === 'staff') err(p, "the staff can't summon — it never runs out; put familiars on runes");
    if (name === 'summon' && args.length === 2 && args[1].k === 'num' && args[1].v < 1) err(args[1], 'power must be 1 or more');
    if (name === 'shield' && type === 'staff') err(p, "the staff can't shield — it never runs out; put shields on runes");
    if (name === 'shield' && args.length === 2 && args[0].k === 'num' && args[0].v < 1) err(args[0], 'power must be 1 or more');
    if (name === 'shield' && args.length === 2 && args[1].k === 'num' && (args[1].v < 1 || args[1].v > 5)) err(args[1], 'turns must be from 1 to 5');
    if (f.ret === null && !charm) {
      effects++;
      if (element < 0 && args.length > 0) {
        const a = args[0];
        if (a.k === 'name' && a.ref && a.ref.k === 'const') {
          if (name === 'hit' && a.ref.type === 'element') element = a.ref.value;
        }
      }
    }
    return f;
  }

  function block(stmts: Stmt[]) {
    scopes.push(new Map());
    for (const s of stmts) stmt(s);
    scopes.pop();
  }

  function stmt(s: Stmt) {
    switch (s.k) {
      case 'let': {
        const t = expr(s.e);
        if (RESERVED.has(s.name)) { err(s, `'${s.name}' is a spell word and can't be a variable name`); return; }
        if (findVar(s.name)) { err(s, `'${s.name}' already exists — write '${s.name} = …' to change it`); return; }
        const slot = nslots++;
        s.slot = slot;
        scopes[scopes.length - 1].set(s.name, { type: t ?? 'int', slot });
        return;
      }
      case 'set': {
        const t = expr(s.e);
        const v = findVar(s.name);
        if (!v) {
          if (RESERVED.has(s.name)) err(s, `'${s.name}' can't be changed`);
          else {
            const sug = suggest(s.name, visibleNames());
            err(s, `unknown variable '${s.name}'${sug ? `, did you mean '${sug}'?` : ` — make it first with 'let ${s.name} = …'`}`);
          }
          return;
        }
        s.slot = v.slot;
        if (t !== null && t !== v.type) err(s.e, `'${s.name}' holds ${T(v.type)}, it can't take ${T(t)}`);
        return;
      }
      case 'if': {
        const t = expr(s.c);
        if (t !== null && t !== 'bool') err(s.c, `'if' needs a true/false test, got ${T(t)}`);
        block(s.then);
        if (s.els) block(s.els);
        return;
      }
      case 'while': {
        lock(s, 'while');
        const t = expr(s.c);
        if (t !== null && t !== 'bool') err(s.c, `'while' needs a true/false test, got ${T(t)}`);
        block(s.body);
        return;
      }
      case 'repeat': {
        lock(s, 'repeat');
        const t = expr(s.n);
        if (t !== null && t !== 'int') err(s.n, `'repeat' needs a number, got ${T(t)}`);
        block(s.body);
        return;
      }
      case 'each': {
        lock(s, 'each');
        if (charm) err(s, "'each' doesn't work in a charm");
        else if (type !== null && !multi) err(s, "'each' only works in beam, burst and field spells");
        else if (inEach > 0) err(s, "'each' can't be inside another 'each'");
        inEach++;
        block(s.body);
        inEach--;
        return;
      }
      case 'stop': return;
      case 'give': {
        const t = expr(s.e);
        if (type !== null && !charm) { err(s, "'give' only works in charms"); return; }
        if (t !== null && t !== 'int') err(s.e, `a charm gives a number, got ${T(t)}`);
        gives++;
        return;
      }
      case 'call': {
        const f = call(s, s.name, s.args);
        if (f && f.ret !== null) err(s, `'${s.name}' gives a value — use it in a 'let' or a test`);
        return;
      }
    }
  }

  // The element used to tint the rune: the first hit, else the first status.
  function firstStatus(stmts: Stmt[]): number {
    for (const s of stmts) {
      if (s.k === 'call' && s.name === 'afflict' && s.args.length > 0) {
        const a = s.args[0];
        if (a.k === 'name' && a.ref && a.ref.k === 'const' && a.ref.type === 'status') return STATUS_ELEMENT[a.ref.value];
      }
      const inner = s.k === 'if' ? [...s.then, ...(s.els ?? [])] : s.k === 'while' || s.k === 'repeat' || s.k === 'each' ? s.body : [];
      const r = firstStatus(inner);
      if (r >= 0) return r;
    }
    return -1;
  }

  for (const s of spell.body) stmt(s);
  spell.nslots = nslots;

  if (type !== null) {
    if (charm) { if (gives === 0) err(spell.namePos, "this charm never gives a number — add 'give'"); }
    else if (effects === 0) {
      err(spell.namePos, type === 'bind' ? 'this spell does nothing yet — add capture or afflict' : 'this spell does nothing yet — add hit, afflict or shove');
    }
  }
  if (element < 0) element = firstStatus(spell.body);

  errors.sort((a, b) => a.line - b.line || a.col - b.col);
  const ok = errors.length === 0 && type !== null;
  return {
    ok, errors, spell: ok ? spell : null,
    info: type !== null ? { name: spell.name, type, element, words: [...used] } : null,
  };
}

export function formatProblem(p: Problem): string { return `${p.line}:${p.col} ${p.msg}`; }
export { KEYWORDS };
