// Lexer: text → tokens, with 1-based line and column on every token.

export class LangError extends Error {
  line: number;
  col: number;
  msg: string;
  constructor(line: number, col: number, msg: string) {
    super(`${line}:${col} ${msg}`);
    this.line = line;
    this.col = col;
    this.msg = msg;
  }
}

export interface Tok {
  k: 'id' | 'num' | 'op' | 'nl' | 'eof';
  v: string;
  n: number;
  line: number;
  col: number;
}

export const MAX_SOURCE = 8000;
const MAX_INT = 2147483647;
const TWO = ['==', '!=', '<=', '>='];
const ONE = '+-*/%<>=(){},:';

const isAlpha = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isDigit = (c: number) => c >= 48 && c <= 57;

export function lex(src: string): Tok[] {
  if (src.length > MAX_SOURCE) throw new LangError(1, 1, `this spell is too long (${src.length} characters, the limit is ${MAX_SOURCE})`);
  const out: Tok[] = [];
  let i = 0, line = 1, col = 1;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const c = src.charCodeAt(i);
    if (ch === '\n') { out.push({ k: 'nl', v: '\n', n: 0, line, col }); i++; line++; col = 1; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; col++; continue; }
    if (ch === '#') { while (i < n && src[i] !== '\n') { i++; col++; } continue; }
    if (isAlpha(c)) {
      let j = i + 1;
      while (j < n && (isAlpha(src.charCodeAt(j)) || isDigit(src.charCodeAt(j)))) j++;
      const v = src.slice(i, j);
      if (v.length > 32) throw new LangError(line, col, 'this name is too long (32 letters at most)');
      out.push({ k: 'id', v, n: 0, line, col });
      col += j - i; i = j; continue;
    }
    if (isDigit(c)) {
      let j = i + 1;
      while (j < n && isDigit(src.charCodeAt(j))) j++;
      const v = src.slice(i, j);
      if (j < n && isAlpha(src.charCodeAt(j))) throw new LangError(line, col, `'${v}${src[j]}…' is not a number or a name — names can't start with a digit`);
      if (j < n && src[j] === '.' && j + 1 < n && isDigit(src.charCodeAt(j + 1))) throw new LangError(line, col, 'spells use whole numbers only — no decimals');
      if (v.length > 10 || Number(v) > MAX_INT) throw new LangError(line, col, `the number ${v} is too big (the largest is ${MAX_INT})`);
      out.push({ k: 'num', v, n: Number(v), line, col });
      col += j - i; i = j; continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO.includes(two)) { out.push({ k: 'op', v: two, n: 0, line, col }); i += 2; col += 2; continue; }
    if (ONE.includes(ch)) { out.push({ k: 'op', v: ch, n: 0, line, col }); i++; col++; continue; }
    const shown = c < 32 || c > 126 ? `character code ${c}` : `'${ch}'`;
    throw new LangError(line, col, `the spell language has no ${shown}`);
  }
  out.push({ k: 'eof', v: 'the end of the spell', n: 0, line, col });
  return out;
}
