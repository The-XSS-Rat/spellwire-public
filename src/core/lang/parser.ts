// Parser: tokens → syntax tree. Stops at the first typing mistake with a line:column message.
import { lex, LangError } from './lexer.ts';
import type { Tok } from './lexer.ts';
import { KEYWORDS } from './words.ts';
import type { VType } from './words.ts';

export interface Pos { line: number; col: number }

export type Ref =
  | { k: 'var'; slot: number; type: VType }
  | { k: 'const'; type: VType; value: number }
  | { k: 'self' }
  | { k: 'target' };

export type Expr =
  | (Pos & { k: 'num'; v: number })
  | (Pos & { k: 'bool'; v: boolean })
  | (Pos & { k: 'name'; name: string; ref?: Ref })
  | (Pos & { k: 'call'; name: string; args: Expr[] })
  | (Pos & { k: 'un'; op: '-' | 'not'; e: Expr })
  | (Pos & { k: 'bin'; op: string; l: Expr; r: Expr });

export type Stmt =
  | (Pos & { k: 'let'; name: string; e: Expr; slot?: number })
  | (Pos & { k: 'set'; name: string; e: Expr; slot?: number })
  | (Pos & { k: 'if'; c: Expr; then: Stmt[]; els: Stmt[] | null })
  | (Pos & { k: 'while'; c: Expr; body: Stmt[] })
  | (Pos & { k: 'repeat'; n: Expr; body: Stmt[] })
  | (Pos & { k: 'each'; body: Stmt[] })
  | (Pos & { k: 'stop' })
  | (Pos & { k: 'give'; e: Expr })
  | (Pos & { k: 'call'; name: string; args: Expr[] });

export interface Spell {
  name: string;
  namePos: Pos;
  type: string;
  typePos: Pos;
  body: Stmt[];
  nslots: number; // filled in by the checker
}

const MAX_DEPTH = 40;
const KW = new Set<string>(KEYWORDS);
const CMP = ['==', '!=', '<', '<=', '>', '>='];

export function parse(src: string): Spell {
  const toks = lex(src);
  let p = 0;
  let depth = 0;

  const peek = () => toks[p];
  const prev = () => toks[p > 0 ? p - 1 : 0];
  const isOp = (v: string) => toks[p].k === 'op' && toks[p].v === v;
  const isId = (v: string) => toks[p].k === 'id' && toks[p].v === v;
  const skipNl = () => { while (toks[p].k === 'nl') p++; };
  const show = (t: Tok) => (t.k === 'nl' ? 'the end of the line' : t.k === 'eof' ? t.v : `'${t.v}'`);
  const fail = (t: Pos, msg: string): never => { throw new LangError(t.line, t.col, msg); };
  const deeper = (t: Pos) => { if (++depth > MAX_DEPTH) fail(t, 'this is nested too deeply — split it into simpler steps'); };

  /** A missing piece is reported at the token before it when the line simply ends. */
  const missing = (what: string): never => {
    const t = peek();
    const before = prev();
    if (t.k === 'nl' || t.k === 'eof' || (t.k === 'op' && t.v === '}')) return fail(before, `expected ${what} after '${before.v}'`);
    return fail(t, `expected ${what}, found ${show(t)}`);
  };
  const expectOp = (v: string, what: string) => { if (!isOp(v)) missing(what); return toks[p++]; };

  function primary(): Expr {
    const t = peek();
    if (t.k === 'num') { p++; return { k: 'num', v: t.n, line: t.line, col: t.col }; }
    if (t.k === 'id') {
      if (t.v === 'true' || t.v === 'false') { p++; return { k: 'bool', v: t.v === 'true', line: t.line, col: t.col }; }
      if (KW.has(t.v)) return missing('a value');
      p++;
      if (isOp('(')) {
        p++;
        deeper(t);
        const args: Expr[] = [];
        if (!isOp(')')) {
          for (;;) {
            args.push(expr());
            if (isOp(',')) { p++; continue; }
            break;
          }
        }
        depth--;
        if (!isOp(')')) missing(`')' to close '${t.v}('`);
        p++;
        return { k: 'call', name: t.v, args, line: t.line, col: t.col };
      }
      return { k: 'name', name: t.v, line: t.line, col: t.col };
    }
    if (isOp('(')) {
      p++;
      deeper(t);
      const e = expr();
      depth--;
      if (!isOp(')')) missing("')' to close '('");
      p++;
      return e;
    }
    return missing('a value');
  }

  function unary(): Expr {
    const t = peek();
    if (isOp('-')) {
      p++;
      deeper(t);
      const e = unary();
      depth--;
      return { k: 'un', op: '-', e, line: t.line, col: t.col };
    }
    return primary();
  }

  function binary(next: () => Expr, ops: string[], once = false): () => Expr {
    return () => {
      let l = next();
      while (toks[p].k === 'op' && ops.includes(toks[p].v)) {
        const o = toks[p++];
        const r = next();
        l = { k: 'bin', op: o.v, l, r, line: o.line, col: o.col };
        if (once) break;
      }
      return l;
    };
  }
  const mul = binary(unary, ['*', '/', '%']);
  const add = binary(mul, ['+', '-']);
  const cmp = binary(add, CMP, true);

  function not(): Expr {
    const t = peek();
    if (isId('not')) {
      p++;
      deeper(t);
      const e = not();
      depth--;
      return { k: 'un', op: 'not', e, line: t.line, col: t.col };
    }
    return cmp();
  }
  function and(): Expr {
    let l = not();
    while (isId('and')) { const o = toks[p++]; const r = not(); l = { k: 'bin', op: 'and', l, r, line: o.line, col: o.col }; }
    return l;
  }
  function expr(): Expr {
    let l = and();
    while (isId('or')) { const o = toks[p++]; const r = and(); l = { k: 'bin', op: 'or', l, r, line: o.line, col: o.col }; }
    return l;
  }

  function block(after: string): Stmt[] {
    const open = peek();
    void after;
    if (isOp('=')) fail(open, "use '==' to compare — a single '=' stores a value");
    if (!isOp('{')) missing("'{'");
    p++;
    deeper(open);
    const out: Stmt[] = [];
    for (;;) {
      skipNl();
      if (isOp('}')) { p++; break; }
      if (peek().k === 'eof') fail(open, "this '{' is never closed — add a '}'");
      out.push(stmt());
      const t = peek();
      if (t.k !== 'nl' && !(t.k === 'op' && t.v === '}') && t.k !== 'eof') fail(t, `expected a new line before ${show(t)} — one instruction per line`);
    }
    depth--;
    return out;
  }

  function stmt(): Stmt {
    const t = peek();
    const at = { line: t.line, col: t.col };
    if (t.k !== 'id') return fail(t, `expected an instruction, found ${show(t)}`);
    switch (t.v) {
      case 'let': {
        p++;
        const n = peek();
        if (n.k !== 'id') return missing('a name');
        p++;
        expectOp('=', "'='");
        return { k: 'let', name: n.v, e: expr(), line: n.line, col: n.col };
      }
      case 'if': {
        p++;
        const c = expr();
        const then = block('the test');
        let els: Stmt[] | null = null;
        const save = p;
        skipNl();
        if (isId('else')) {
          p++;
          if (isId('if')) els = [stmt()];
          else els = block("'else'");
        } else p = save;
        return { k: 'if', c, then, els, ...at };
      }
      case 'while': { p++; const c = expr(); return { k: 'while', c, body: block('the test'), ...at }; }
      case 'repeat': { p++; const n = expr(); return { k: 'repeat', n, body: block('the count'), ...at }; }
      case 'each': { p++; return { k: 'each', body: block("'each'"), ...at }; }
      case 'stop': p++; return { k: 'stop', ...at };
      case 'give': { p++; return { k: 'give', e: expr(), ...at }; }
      case 'else': return fail(t, "'else' has no 'if' before it");
      case 'spell': return fail(t, "a spell can't hold another spell");
      default: break;
    }
    if (KW.has(t.v)) return fail(t, `expected an instruction, found '${t.v}'`);
    p++;
    if (isOp('=')) { p++; return { k: 'set', name: t.v, e: expr(), ...at }; }
    if (isOp('(')) {
      p--;
      const e = primary();
      if (e.k !== 'call') return fail(t, 'expected an instruction');
      return { k: 'call', name: e.name, args: e.args, ...at };
    }
    return fail(t, `'${t.v}' can't stand alone — write '${t.v} = …' or '${t.v}(…)'`);
  }

  skipNl();
  const first = peek();
  if (!isId('spell')) fail(first, "a spell starts with: spell name: type {");
  p++;
  const nameTok = peek();
  if (nameTok.k !== 'id' || KW.has(nameTok.v)) missing("the spell's name");
  p++;
  expectOp(':', "':'");
  const typeTok = peek();
  if (typeTok.k !== 'id') missing('the spell type');
  p++;
  const body = block('the spell type');
  skipNl();
  if (peek().k !== 'eof') fail(peek(), `nothing may follow the spell's closing '}', found ${show(peek())}`);
  return {
    name: nameTok.v, namePos: { line: nameTok.line, col: nameTok.col },
    type: typeTok.v, typePos: { line: typeTok.line, col: typeTok.col },
    body, nslots: 0,
  };
}
