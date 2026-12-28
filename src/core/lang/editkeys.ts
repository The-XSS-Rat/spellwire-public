// What a few keys do in the spell editor: keep blocks indented without the player counting spaces.
// Pure, so it can be tested without a browser. Returns null when the key should do what it always does.

export const INDENT = '  ';

export interface Edited { text: string; caret: number }

/** Leading spaces of the line that holds position `at`. */
function lineStart(text: string, at: number): number { return text.lastIndexOf('\n', at - 1) + 1; }
function indentOf(text: string, start: number): string {
  let i = start;
  while (text[i] === ' ') i++;
  return text.slice(start, i);
}

export function editKey(text: string, selStart: number, selEnd: number, key: string, shift = false): Edited | null {
  if (key === 'Tab') {
    if (selStart !== selEnd || shift) return null; // leave selections and shift-tab to the browser (focus moves on)
    return { text: text.slice(0, selStart) + INDENT + text.slice(selEnd), caret: selStart + INDENT.length };
  }
  if (key === 'Enter') {
    const start = lineStart(text, selStart);
    const ind = indentOf(text, start);
    const before = text.slice(start, selStart).trimEnd();
    const after = text.slice(selEnd);
    const opens = before.endsWith('{');
    if (!opens) return { text: text.slice(0, selStart) + '\n' + ind + after.replace(/^ +/, ''), caret: selStart + 1 + ind.length };
    // after a {: one step further in. The } is left to the player: typing it on an empty line steps it back out.
    const inner = ind + INDENT;
    const restOfLine = after.slice(0, after.indexOf('\n') === -1 ? after.length : after.indexOf('\n'));
    if (restOfLine.trim() === '}') {
      // between { and } on one line: split them
      return { text: text.slice(0, selStart) + '\n' + inner + '\n' + ind + after.replace(/^ *}/, '}'), caret: selStart + 1 + inner.length };
    }
    return { text: text.slice(0, selStart) + '\n' + inner + after.replace(/^ +/, ''), caret: selStart + 1 + inner.length };
  }
  if (key === '}') {
    // a } typed on an otherwise empty, indented line goes one step left
    if (selStart !== selEnd) return null;
    const start = lineStart(text, selStart);
    const head = text.slice(start, selStart);
    if (head.length < INDENT.length || head.trim() !== '') return null;
    const ind = head.slice(INDENT.length);
    return { text: text.slice(0, start) + ind + '}' + text.slice(selEnd), caret: start + ind.length + 1 };
  }
  return null;
}
