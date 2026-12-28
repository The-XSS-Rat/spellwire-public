// Compiler: a checked syntax tree → bytecode for the metered VM.
import { LangError } from './lexer.ts';
import type { Expr, Stmt, Spell } from './parser.ts';
import { check } from './checker.ts';
import type { Problem, SpellInfo } from './checker.ts';
import { FUNCTIONS } from './words.ts';
import type { SpellType } from './words.ts';
import { MAX_INSTRUCTIONS } from './costs.ts';

export const OP = {
  HALT: 0, PUSH: 1, LOAD: 2, STORE: 3,
  ADD: 4, SUB: 5, MUL: 6, DIV: 7, MOD: 8, NEG: 9,
  EQ: 10, NE: 11, LT: 12, LE: 13, GT: 14, GE: 15, NOT: 16,
  JMP: 17, JZ: 18, CALL: 19,
  HIT: 20, AFFLICT: 21, SHOVE: 22, CAPTURE: 23, GIVE: 24,
  SELF: 25, TARGET: 26, EACH_INIT: 27, EACH_NEXT: 28, SHIELD: 29, SUMMON: 30,
} as const;

export const OP_NAMES: string[] = Object.keys(OP);

export interface Program {
  name: string;
  type: SpellType;
  /** Flat pairs: code[2i] is the opcode, code[2i+1] its operand (0 when unused). */
  code: number[];
  /** Source line of each instruction, for showing which lines ran. */
  lines: number[];
  nslots: number;
  /** Variable name of each slot, for the debugger; a repeat's hidden counter is '#repeat'. */
  names?: string[];
}

const BIN: Record<string, number> = {
  '+': OP.ADD, '-': OP.SUB, '*': OP.MUL, '/': OP.DIV, '%': OP.MOD,
  '==': OP.EQ, '!=': OP.NE, '<': OP.LT, '<=': OP.LE, '>': OP.GT, '>=': OP.GE,
};

export function compile(spell: Spell, type: SpellType): Program {
  const code: number[] = [];
  const lines: number[] = [];
  let line = spell.namePos.line;
  let nslots = spell.nslots;
  const names: string[] = [];
  const emit = (op: number, arg = 0): number => { code.push(op, arg); lines.push(line); return code.length - 2; };
  const here = () => code.length;
  const patch = (at: number) => { code[at + 1] = code.length; };

  function expr(e: Expr) {
    switch (e.k) {
      case 'num': emit(OP.PUSH, e.v); return;
      case 'bool': emit(OP.PUSH, e.v ? 1 : 0); return;
      case 'name': {
        const r = e.ref;
        if (!r) throw new Error('compile: unresolved name ' + e.name);
        if (r.k === 'var') emit(OP.LOAD, r.slot);
        else if (r.k === 'const') emit(OP.PUSH, r.value);
        else if (r.k === 'self') emit(OP.SELF);
        else emit(OP.TARGET);
        return;
      }
      case 'call': {
        for (const a of e.args) expr(a);
        emit(OP.CALL, FUNCTIONS[e.name].id);
        return;
      }
      case 'un':
        expr(e.e);
        emit(e.op === '-' ? OP.NEG : OP.NOT);
        return;
      case 'bin': {
        if (e.op === 'and') {
          expr(e.l);
          const j1 = emit(OP.JZ);
          expr(e.r);
          const j2 = emit(OP.JMP);
          patch(j1);
          emit(OP.PUSH, 0);
          patch(j2);
          return;
        }
        if (e.op === 'or') {
          expr(e.l);
          const j1 = emit(OP.JZ);
          emit(OP.PUSH, 1);
          const j2 = emit(OP.JMP);
          patch(j1);
          expr(e.r);
          patch(j2);
          return;
        }
        expr(e.l);
        expr(e.r);
        emit(BIN[e.op]);
        return;
      }
    }
  }

  function block(stmts: Stmt[]) { for (const s of stmts) stmt(s); }

  function stmt(s: Stmt) {
    line = s.line;
    switch (s.k) {
      case 'let':
      case 'set':
        if (s.k === 'let' && s.slot !== undefined) names[s.slot] = s.name;
        expr(s.e);
        emit(OP.STORE, s.slot ?? 0);
        return;
      case 'if': {
        expr(s.c);
        const j1 = emit(OP.JZ);
        block(s.then);
        if (s.els) {
          const j2 = emit(OP.JMP);
          patch(j1);
          block(s.els);
          patch(j2);
        } else patch(j1);
        return;
      }
      case 'while': {
        const top = here();
        expr(s.c);
        const j = emit(OP.JZ);
        block(s.body);
        emit(OP.JMP, top);
        patch(j);
        return;
      }
      case 'repeat': {
        const c = nslots++;
        names[c] = '#repeat';
        expr(s.n);
        emit(OP.STORE, c);
        const top = here();
        emit(OP.LOAD, c);
        emit(OP.PUSH, 0);
        emit(OP.GT);
        const j = emit(OP.JZ);
        block(s.body);
        emit(OP.LOAD, c);
        emit(OP.PUSH, 1);
        emit(OP.SUB);
        emit(OP.STORE, c);
        emit(OP.JMP, top);
        patch(j);
        return;
      }
      case 'each': {
        emit(OP.EACH_INIT);
        const top = here();
        const j = emit(OP.EACH_NEXT);
        block(s.body);
        emit(OP.JMP, top);
        patch(j);
        return;
      }
      case 'stop': emit(OP.HALT); return;
      case 'give': expr(s.e); emit(OP.GIVE); return;
      case 'call': {
        for (const a of s.args) expr(a);
        const op = s.name === 'hit' ? OP.HIT : s.name === 'afflict' ? OP.AFFLICT : s.name === 'shove' ? OP.SHOVE : s.name === 'shield' ? OP.SHIELD : s.name === 'summon' ? OP.SUMMON : OP.CAPTURE;
        emit(op);
        return;
      }
    }
  }

  block(spell.body);
  emit(OP.HALT);
  const count = code.length / 2;
  if (count > MAX_INSTRUCTIONS) {
    throw new LangError(spell.namePos.line, spell.namePos.col, `this spell is too big (${count} instructions, the limit is ${MAX_INSTRUCTIONS})`);
  }
  return { name: spell.name, type, code, lines, nslots, names };
}

export interface Built {
  ok: boolean;
  errors: Problem[];
  program: Program | null;
  info: SpellInfo | null;
}

/** Check and compile in one go. This is the only way a spell gets into the spellbook. */
export function build(src: string, unlocked: ReadonlySet<string> | null = null): Built {
  const r = check(src, unlocked);
  if (!r.ok || !r.spell || !r.info) return { ok: false, errors: r.errors, program: null, info: r.info };
  try {
    return { ok: true, errors: [], program: compile(r.spell, r.info.type), info: r.info };
  } catch (e) {
    if (e instanceof LangError) return { ok: false, errors: [{ line: e.line, col: e.col, msg: e.msg }], program: null, info: r.info };
    throw e;
  }
}

/** Human-readable listing, for the spellbook's "show bytecode" view and for tests. */
export function disassemble(p: Program): string[] {
  const out: string[] = [];
  const withArg: number[] = [OP.PUSH, OP.LOAD, OP.STORE, OP.JMP, OP.JZ, OP.CALL, OP.EACH_NEXT];
  for (let i = 0; i < p.code.length; i += 2) {
    const op = p.code[i];
    const arg = p.code[i + 1];
    const jump = op === OP.JMP || op === OP.JZ || op === OP.EACH_NEXT;
    out.push(`${String(i / 2).padStart(3, '0')} ${OP_NAMES[op]}${withArg.includes(op) ? ' ' + (jump ? arg / 2 : arg) : ''}`);
  }
  return out;
}
