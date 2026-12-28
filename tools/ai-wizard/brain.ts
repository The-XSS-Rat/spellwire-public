// What the AI wizard knows and how it asks: the cheat sheet a local model gets, the question for each round,
// how a spell is cut out of its answer, and the textbook spell used when the model is off or gives up.
// No browser and no network in here, so all of it is tested (tests/ai-wizard.test.ts).
import { ELEMENTS, STATUSES, COLORS, WORD_HELP, FUNCTIONS, MULTI_TYPES } from '../../src/core/lang/words.ts';
import { RUNE_BUDGET, STATUS_COST, powerCost, maxPowerFor } from '../../src/core/lang/costs.ts';
import { MONSTERS, COLOR_RULES, monsterHp } from '../../src/core/combat/monsters.ts';
import { EXAMPLE_SPELLS } from '../../src/core/game/save.ts';
import { build } from '../../src/core/lang/compiler.ts';

/** The rune types the wizard writes. A bind captures and does no damage, so a wizard that hunts alone leaves it out. */
export const WIZARD_TYPES = ['strike', 'bolt', 'beam', 'burst', 'field', 'curse'] as const;

export interface Foe { kind: string; level: number }

/** What one round came to: the model reads the last few before it writes again. */
export interface Round {
  n: number;
  name: string;
  type: string;
  by: 'model' | 'textbook' | 'kept';
  foes: Foe[];
  dummy: string;          // what the training dummy said, in one line
  won: boolean | null;    // null: no fight came of it
  ticks: number;
  dealt: number;
  taken: number;
  fizzles: number;
}

const article = (n: number, name: string) => (n === 1 ? name : `${n} × ${name}`);

/** The pack in words: "2 × Spark Wisp and Volt Golem". */
export function packName(foes: readonly Foe[]): string {
  const counts = new Map<string, number>();
  for (const f of foes) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, n]) => article(n, MONSTERS[kind]?.name ?? kind));
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The colour that holds most of the pack's health: the one worth writing for. */
export function mainColor(foes: readonly Foe[]): number {
  const hp = new Map<number, number>();
  for (const f of foes) {
    const k = MONSTERS[f.kind];
    if (!k || k.color < 0) continue;
    hp.set(k.color, (hp.get(k.color) ?? 0) + monsterHp(k, f.level));
  }
  let best = 0, most = -1;
  for (const [c, v] of hp) if (v > most || (v === most && c < best)) { best = c; most = v; }
  return best;
}

/** One line per kind of monster in the pack: colour, health, what it is weak to, what it casts. */
export function describeFoes(foes: readonly Foe[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const f of foes) {
    if (seen.has(f.kind)) continue;
    seen.add(f.kind);
    const k = MONSTERS[f.kind];
    if (!k) continue;
    const n = foes.filter((x) => x.kind === f.kind).length;
    const rule = COLOR_RULES[k.color];
    const weak = rule ? `${COLORS[k.color]}: weak to ${ELEMENTS[rule.weakEl]} and to ${rule.weakType} spells, resists ${ELEMENTS[rule.resistEl]}` : 'no colour';
    lines.push(`- ${article(n, k.name)} (level ${f.level}, ${monsterHp(k, f.level)} health each, defence ${k.def}, moves ${k.move}). ${weak}.`);
  }
  return lines.join('\n');
}

/** The pack for a narrow panel: one short line per kind. */
export function foeLines(foes: readonly Foe[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const f of foes) {
    if (seen.has(f.kind)) continue;
    seen.add(f.kind);
    const k = MONSTERS[f.kind];
    if (!k) continue;
    const rule = COLOR_RULES[k.color];
    lines.push(`${k.name} L${f.level} · ${monsterHp(k, f.level)} hp${rule ? ` · weak: ${ELEMENTS[rule.weakEl]}, ${rule.weakType}` : ''}`);
  }
  return lines.join('\n');
}

/** Everything a model needs to write a spell for a rune, made from the game's own tables so it cannot go stale. */
export function cheatSheet(): string {
  const help = (w: string) => `- ${WORD_HELP[w] ?? w}`;
  const fns = Object.keys(FUNCTIONS).filter((w) => !['input', 'capture', 'mana', 'speed'].includes(w));
  const colours = COLOR_RULES.map((r, i) => `- ${COLORS[i]}: weak to ${ELEMENTS[r.weakEl]} and to ${r.weakType} spells, resists ${ELEMENTS[r.resistEl]}`);
  const p = maxPowerFor(RUNE_BUDGET, 4);
  return [
    'You are a wizard in the game Spellwire. In Spellwire a spell is a small program, and you write your own.',
    '',
    'A spell looks like this:',
    'spell NAME: TYPE {',
    '  statements, one per line',
    '}',
    'NAME is lower case letters and underscores. Numbers are whole numbers. A line that starts with # is a note.',
    'Operators: + - * / %   == != < <= > >=   and or not. Change a variable with: p = p + 5',
    '',
    `TYPE is one of: ${WIZARD_TYPES.join(', ')}. Nothing else is a type: not rune, not spell, not summon.`,
    ...WIZARD_TYPES.map(help),
    `In ${MULTI_TYPES.join(', ')} spells every hit goes inside each { }, and target is the monster of that pass.`,
    '',
    `ELEMENTS: ${ELEMENTS.join(', ')}. STATUSES: ${STATUSES.join(', ')}.`,
    'Monster colours decide what hurts. A weak element hits 50% harder, a weak spell type 25% harder, a resisted element only half:',
    ...colours,
    '',
    'Words you can use:',
    ...['let', 'if', 'else', 'repeat', 'while', 'each', 'stop', 'self', 'target'].map(help),
    ...fns.map(help),
    '',
    `COMPUTE: one cast may spend ${RUNE_BUDGET} compute. Every instruction costs 1.`,
    `hit(ELEMENT, p) costs p + p*p/50: power 40 costs ${powerCost(40)}, power 60 costs ${powerCost(60)}, and ${p} is the most one hit can be.`,
    'Power adds up per monster: two hits of 40 on the same monster cost what one hit of 80 costs, which is too much. Hit each monster once.',
    'When a spell hits several monsters, the dearest one is paid in full and every other at half price.',
    'Powers that fit the budget: 60 on one monster, 42 each on two, 26 each on three or four, 14 each on five or more. Pick with count(), as the examples do.',
    `A status costs compute per turn: ${STATUSES.map((s, i) => `${s} ${STATUS_COST[i]}`).join(', ')}.`,
    'A spell that tries to spend more than it has FIZZLES: nothing happens and the turn is lost. Cheaper spells also come round faster.',
    '',
    'Three spells that work:',
    EXAMPLE_SPELLS[0], EXAMPLE_SPELLS[1], EXAMPLE_SPELLS[4],
  ].join('\n');
}

const outcome = (r: Round): string => {
  const fight = r.won === null ? 'no fight came of it'
    : `${r.won ? 'WON' : 'LOST'} against ${packName(r.foes)} in ${r.ticks} ticks, dealt ${r.dealt}, took ${r.taken}${r.fizzles ? `, fizzled ${r.fizzles} times` : ''}`;
  return `- round ${r.n}: ${r.name} (${r.type}${r.by === 'textbook' ? ', from the textbook' : ''}). Dummy: ${r.dummy}. Fight: ${fight}.`;
};

/** The question for a round: who is next, how the last rounds went, and the exact shape of the answer. */
export function question(foes: readonly Foe[], history: readonly Round[], level: number, taken: readonly string[]): string {
  const last = history.slice(-3);
  return [
    `You are level ${level}. Your next fight is against ${packName(foes)}:`,
    describeFoes(foes),
    foes.length > 1 ? `That is ${foes.length} monsters: a beam, burst or field may reach all ${foes.length} at once, so budget for ${foes.length}.` : 'That is one monster: a strike or a bolt puts all its power on it.',
    '',
    last.length ? 'Your last rounds:' : 'This is your first round.',
    ...last.map(outcome),
    '',
    `Write ONE new spell for this fight. Its TYPE is one of: ${WIZARD_TYPES.join(', ')}. You fight alone, so it has to do damage to every monster in the pack, whatever its colour.`,
    taken.length ? `Give it a name you have not used yet (used: ${taken.slice(-12).join(', ')}).` : 'Give it a name of your own.',
    'Answer in exactly this shape and nothing else:',
    'IDEA: one short sentence about your plan',
    '```',
    'spell NAME: TYPE {',
    '  ...',
    '}',
    '```',
  ].join('\n');
}

/** What to say when the game refused the spell: its own words, and the same shape again. */
export function repairQuestion(problems: readonly string[]): string {
  return [
    'The game refused that spell:',
    ...problems.slice(0, 6).map((p) => `- ${p}`),
    'Fix it. Use only the words from the list. Answer in the same shape: an IDEA line, then the whole spell in a code block.',
  ].join('\n');
}

/**
 * Cuts the spell out of a model's answer: from the word "spell" to the brace that closes it.
 * The idea is the IDEA line, or else the first line of prose. No spell found: src is null.
 */
export function extractSpell(answer: string): { idea: string; src: string | null } {
  const text = answer.replace(/\r/g, '');
  const ideaLine = /^\s*IDEA\s*:\s*(.+)$/im.exec(text);
  const firstProse = text.split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('```') && !/^spell\s/.test(l));
  const idea = (ideaLine ? ideaLine[1] : firstProse ?? '').replace(/[`*]/g, '').trim().slice(0, 160);
  const head = /\bspell\s+[A-Za-z_][A-Za-z0-9_]*\s*:\s*[A-Za-z]+\s*\{/.exec(text);
  if (!head) return { idea, src: null };
  let depth = 0, end = -1, note = false;
  for (let i = head.index; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') note = false;
    else if (c === '#') note = true;
    if (note) continue;
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  // a spell cut short keeps what there is: the game's checker then says what is missing, and the model gets to fix it
  const raw = end < 0 ? text.slice(head.index).replace(/```[\s\S]*$/, '') : text.slice(head.index, end);
  const src = raw.split('\n').map((l) => l.replace(/\t/g, '  ').replace(/\s+$/, '')).join('\n').trim();
  return { idea, src: src.length > 1800 ? src.slice(0, 1800) : src };
}

export function spellName(src: string): string | null {
  const m = /^\s*spell\s+([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(src);
  return m ? m[1] : null;
}

/** The same spell under a name nobody has used: two spells of one name could not be told apart at the forge. */
export function uniqueName(src: string, taken: readonly string[], n: number): string {
  const name = spellName(src);
  if (!name || !taken.includes(name)) return src;
  let fresh = `${name}_${n}`;
  for (let k = 2; taken.includes(fresh); k++) fresh = `${name}_${n}_${k}`;
  return src.replace(/^(\s*spell\s+)[A-Za-z_][A-Za-z0-9_]*/, `$1${fresh}`);
}

const SPREAD: Record<string, number[]> = { beam: [58, 40, 26, 16], burst: [60, 42, 26, 14], field: [58, 38, 24, 14] };

/**
 * The spell a careful student would write for this pack: the element and the spell type its main colour is weak to,
 * with the powers the game's own examples use. Used when no model is running, and when the model gives up.
 */
export function textbookSpell(foes: readonly Foe[], n: number): string {
  const rule = COLOR_RULES[mainColor(foes)];
  const el = ELEMENTS[rule.weakEl], type = rule.weakType;
  const name = `${el.toLowerCase()}_${type}_${n}`;
  const note = `  # textbook: ${COLORS[mainColor(foes)]} is weak to ${el} and to ${type} spells`;
  if (SPREAD[type]) {
    const [a, b, c, d] = SPREAD[type];
    return `spell ${name}: ${type} {\n${note}\n  let p = ${a}\n  if count() > 1 { p = ${b} }\n  if count() > 2 { p = ${c} }\n  if count() > 4 { p = ${d} }\n  each { hit(${el}, p) }\n}`;
  }
  if (type === 'curse') return `spell ${name}: curse {\n${note}\n  afflict(WEAKENED, 2)\n  hit(${el}, 44)\n}`;
  return `spell ${name}: ${type} {\n${note}\n  hit(${el}, 60)\n}`;
}

/** The plainest spell there is, for the day even the textbook is refused. */
export function plainSpell(n: number): string { return `spell plain_bolt_${n}: bolt {\n  hit(FIRE, 50)\n}`; }

/** What the checker in this process says about a spell: the same checker the game runs, with every word unlocked. */
export function looksFine(src: string): { ok: boolean; type: string | null; name: string | null; problems: string[] } {
  const b = build(src, null);
  const type = b.info?.type ?? null;
  const problems = b.errors.map((e) => `${e.line}:${e.col} ${e.msg}`);
  if (b.ok && type && !(WIZARD_TYPES as readonly string[]).includes(type)) problems.push(`the type must be one of ${WIZARD_TYPES.join(', ')}, not ${type}`);
  return { ok: problems.length === 0 && b.ok, type, name: b.info?.name ?? null, problems };
}
