// The public pages of the server edition: the front page and the wiki. Built once (build.mjs) into plain HTML files.
// Everything factual here is read from the game's own data, so the wiki cannot drift away from the game.
// Nothing on these pages needs a sign-in, and nothing on them is an answer to a lesson or a chest.
import { FREE_LEVEL, FREE_LESSONS } from '../core/game/tier.ts';
import { SPELL_TYPES, RUNE_TYPES, MULTI_TYPES, ELEMENTS, STATUSES, COLORS, KEYWORDS, FUNCTIONS, WORD_HELP } from '../core/lang/words.ts';
import { RUNE_BUDGET, CHARM_BUDGET, STAFF_BUDGETS, EFFECT_COST, STATUS_COST, SHOVE_COST, CAPTURE_COST, maxPowerFor } from '../core/lang/costs.ts';
import { DAMAGE_CAP } from '../core/combat/damage.ts';
import { MONSTERS, MONSTER_IDS, COLOR_RULES, ZONES } from '../core/combat/monsters.ts';
import { TYPE_RANGE, MAX_PARTY, PACK_HP_PCT, MAX_MANA, FIELD_PULSES } from '../core/combat/engine.ts';
import { LESSONS } from '../core/learn/lessons.ts';
import { REVIEW_GAPS } from '../core/learn/state.ts';
import { CHESTS } from '../core/puzzles/chests.ts';
import { STARTER_SPELLS, EXAMPLE_SPELLS } from '../core/game/save.ts';
import { MAX_LEVEL, BELT_SIZE, HIDE_PRICE, RUNE_PRICE, STAFF_PRICES, SKILL_L2, SKILL_L3, xpForLevel, maxHp } from '../core/game/progress.ts';
import { SLOT_NAMES } from '../core/game/items.ts';
import { PARTY_NEAR } from '../core/game/party.ts';
import { PHRASES } from '../server/names.ts';
import { AUTH_SLOT, CTA_SLOT } from './slots.ts';


/** The member hub every site of The XSS Rat leads back to, and the two places to practise after this game. */
export const HUB = 'https://me.thexssrat.com';
export const LABS = 'https://labs.thexssrat.com';
export const RATCTF = 'https://ratctf.com';

const esc = (s: string | number): string => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

// --- showing spells ------------------------------------------------------------------------------------

const WORDS_KEY = new Set<string>(KEYWORDS);
const WORDS_TYPE = new Set<string>(SPELL_TYPES);
const WORDS_CONST = new Set<string>([...ELEMENTS, ...STATUSES, ...COLORS]);
const WORDS_FN = new Set<string>(Object.keys(FUNCTIONS));

/** A spell as coloured HTML. The colours are classes: the page allows no inline styles. */
export function code(src: string): string {
  const lines = src.split('\n').map((line) => {
    const hash = line.indexOf('#');
    const body = hash >= 0 ? line.slice(0, hash) : line, note = hash >= 0 ? line.slice(hash) : '';
    const html = body.replace(/[A-Za-z_][A-Za-z0-9_]*|\d+|[^A-Za-z0-9_]+/g, (tok) => {
      const cls = WORDS_KEY.has(tok) ? 'k' : WORDS_TYPE.has(tok) ? 't' : WORDS_CONST.has(tok) ? 'c' : WORDS_FN.has(tok) ? 'f' : /^\d+$/.test(tok) ? 'n' : tok === 'self' || tok === 'target' ? 'u' : '';
      return cls ? `<span class="${cls}">${esc(tok)}</span>` : esc(tok);
    });
    return `<span class="ln">${html}${note ? `<span class="m">${esc(note)}</span>` : ''}</span>`;
  });
  return `<pre class="code"><code>${lines.join('')}</code></pre>`;   // each line is its own block: no line breaks between them
}

const table = (head: string[], rows: (string | number)[][], cls = ''): string =>
  `<div class="tablewrap"><table${cls ? ` class="${cls}"` : ''}><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${typeof c === 'string' && c.startsWith('<') ? c : esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const chip = (text: string, cls = '') => `<span class="chip ${cls}">${esc(text)}</span>`;
const colourChip = (i: number) => (i < 0 ? chip('none') : chip(COLORS[i], 'col-' + COLORS[i].toLowerCase()));
const elementChip = (i: number) => chip(ELEMENTS[i], 'el-' + ELEMENTS[i].toLowerCase());
const help = (w: string) => (WORD_HELP[w] ?? '').replace(/^.*? — /, '');

// --- the frame every page shares --------------------------------------------------------------------

interface Page { path: string; title: string; blurb: string; body: string }

const WIKI: { slug: string; name: string; blurb: string }[] = [
  { slug: 'language', name: 'The spell language', blurb: 'Every word a spell can use, and what it does.' },
  { slug: 'compute', name: 'Compute', blurb: 'What a spell costs, and why an expensive one makes you wait.' },
  { slug: 'fights', name: 'Fights', blurb: 'Speed bars, moving, damage, colours and statuses.' },
  { slug: 'monsters', name: 'Monsters', blurb: 'All twelve, with the spell each one fights with.' },
  { slug: 'academy', name: 'The Academy', blurb: `${LESSONS.length} lessons, one idea at a time.` },
  { slug: 'runes', name: 'Runes, staff and gear', blurb: 'Enchanting, skills, the shop and coded equipment.' },
  { slug: 'chests', name: 'Chests', blurb: 'Ten broken networks to repair.' },
  { slug: 'online', name: 'Playing together', blurb: 'The shared world, phrases, the spell library and parties.' },
  { slug: 'controls', name: 'Controls', blurb: 'Keys and clicks.' },
];

function frame(p: Page, kind: 'front' | 'wiki', current = ''): string {
  const nav = kind === 'front'
    ? '<a href="#game">The game</a><a href="#code">Spells</a><a href="#shots">Screenshots</a><a href="/wiki">Wiki</a>'
    : '<a href="/">Front page</a><a href="/wiki">Wiki</a>';
  const hub = `<a href="${HUB}">Rat Pack</a>`;
  const side = kind === 'wiki' ? `<nav class="wiki-nav" aria-label="Wiki pages"><a href="/wiki"${current === '' ? ' class="on"' : ''}>Start</a>${WIKI.map((w) => `<a href="/wiki/${w.slug}"${current === w.slug ? ' class="on"' : ''}>${esc(w.name)}</a>`).join('')}</nav>` : '';
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.blurb)}">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.blurb)}">
<meta property="og:image" content="/site/media/poster.jpg">
<meta name="theme-color" content="#05070d">
<link rel="icon" type="image/png" href="/site/media/xssrat-mark.png">
<link rel="stylesheet" href="/site/site.css">
<script src="/site/site.js" defer></script>
</head>
<body class="${kind}">
<a class="skip" href="#main">Skip to the page</a>
<header class="top">
  <a class="lockup" href="/" aria-label="Spellwire by The XSS Rat, front page"><img src="/site/media/xssrat-mark.png" alt="" width="32" height="32"><span><span class="logo">SPELL<b>WIRE</b></span><small>The XSS Rat</small></span></a>
  <nav class="top-nav" aria-label="Site">${nav}${hub}</nav>
  <div class="auth">${AUTH_SLOT}</div>
</header>
${kind === 'wiki' ? `<div class="wiki">${side}<main id="main" class="wiki-main"><h1>${esc(p.title.replace(/ — Spellwire wiki$/, ''))}</h1>${p.body}</main></div>` : `<main id="main">${p.body}</main>`}
<footer class="foot">
  <div><span class="logo small">SPELL<b>WIRE</b></span> A game by The XSS Rat: free to start, all of it for members. Your instructor is Wesley, The XSS Rat (Uncle Rat).</div>
  <nav aria-label="Wiki">${WIKI.map((w) => `<a href="/wiki/${w.slug}">${esc(w.name)}</a>`).join('')}</nav>
  <p class="family"><img src="/site/media/xssrat-mark.png" alt="" width="24" height="24"><b>Part of The XSS Rat family.</b> <a href="${HUB}">Meet the Rat Pack</a></p>
</footer>
<div id="lightbox" hidden><button type="button" id="lightbox-close" aria-label="Close">×</button><img alt=""><p></p></div>
</body>
</html>
`;
}

// --- the front page ----------------------------------------------------------------------------------

export const SHOTS: { file: string; title: string; text: string }[] = [
  { file: 'shot-fight', title: 'Fights', text: 'Turn-based on an 11 × 7 arena. Every monster has a colour: it is weak to one element and one kind of spell, and shrugs off another.' },
  { file: 'shot-spellbook', title: 'The spellbook', text: 'Write a spell and the checker answers as you type, with the line, the column and a suggestion. Then cast it at the training dummy for free.' },
  { file: 'shot-academy', title: 'The Academy', text: `${LESSONS.length} lessons. See an idea run, repair a broken spell, write your own, then win a fight with it.` },
  { file: 'shot-world', title: 'The world', text: 'Haven in the west, five zones that get harder towards the east, and other members walking around in it.' },
  { file: 'shot-chest', title: 'Chests', text: 'Every chest is a broken network on a real simulator. Watch the frames travel, find the fault, repair it.' },
  { file: 'shot-party', title: 'Parties', text: `Up to ${MAX_PARTY} members fight one pack together. Everyone brings their own spells and gets their own loot.` },
  { file: 'shot-forge', title: 'The Rune Forge', text: 'One empty rune becomes a stack of fifty copies of your spell. The better you get with a spell type, the bigger the stack.' },
  { file: 'shot-report', title: 'Replay check', text: 'After every fight the game replays it from its seed and your inputs, and compares the state of every single tick.' },
];

function frontPage(): Page {
  const demo = EXAMPLE_SPELLS[0];
  const pillars: [string, string, string][] = [
    ['01', 'Spells are programs', `You do not pick fireball from a menu. You write it: ${SPELL_TYPES.length} kinds of spell, ${ELEMENTS.length} elements, variables, decisions and loops. A spell that reads the monster in front of it beats one that does not.`],
    ['02', 'Nobody has to know how already', `The Academy teaches ${LESSONS.length} ideas in a fixed order. Each one is seen, repaired, written and then used in a real fight. Help comes in three sizes, and never as the answer.`],
    ['03', 'Compute is your budget', `Every rune has ${RUNE_BUDGET} compute. Each instruction costs 1, each effect ${EFFECT_COST}, and power costs more the more you ask for. A spell that cannot pay fizzles. A cheap spell lets you act again sooner.`],
    ['04', 'Chests are networks', `${CHESTS.length} chests, each a broken network: VLANs, trunks, spanning tree, routers. The lock opens when the right hosts can reach each other again.`],
    ['05', 'A world with other members', `See who else is out there, talk in preset phrases, read and copy each other's spells in the library, and fight packs together as a party. There is no fighting each other.`],
    ['06', 'Fair by construction', 'Fights use whole numbers and one seeded dice roll, so the same fight always goes the same way. The game proves it to you after every fight.'],
  ];
  const body = `
<section class="hero-wrap"><div class="hero">
  <div class="hero-film">
    <video id="teaser" poster="/site/media/poster.jpg" playsinline muted loop autoplay preload="metadata">
      <source src="/site/media/teaser.webm" type="video/webm">
    </video>
    <button type="button" id="sound" class="btn sound" aria-pressed="false">♪ Play the teaser with sound</button>
    <div class="scan" aria-hidden="true"></div>
  </div>
  <div class="hero-copy">
    <p class="kicker">Free to start · all of it for members of The XSS Rat</p>
    <h1>Spells are <em>programs</em>.<br>Chests are <em>networks</em>.</h1>
    <p class="lede">Spellwire is a neon monster-battler where you write every spell yourself, in a small language you learn one idea at a time. Uncle Rat is your instructor. You bring the curiosity.</p>
    <div class="cta">${CTA_SLOT}<a class="btn ghost" href="/wiki">Read the wiki</a></div>
    <ul class="facts">
      <li><b>${LESSONS.length}</b> lessons</li><li><b>${MONSTER_IDS.length}</b> monsters</li><li><b>${CHESTS.length}</b> chests</li><li><b>${RUNE_TYPES.length}</b> rune types</li><li><b>${MAX_PARTY}</b> to a party</li>
    </ul>
  </div>
</div></section>

<section id="game" class="band">
  <h2><span>//</span> What kind of game is this?</h2>
  <div class="pillars">
    ${pillars.map(([n, t, d]) => `<article class="card"><span class="num">${n}</span><h3>${esc(t)}</h3><p>${esc(d)}</p></article>`).join('\n    ')}
  </div>
</section>

<section id="code" class="band split">
  <div>
    <h2><span>//</span> This is a spell</h2>
    <p>It looks at the monster it is aimed at and picks the element that monster is weak to. Four lines of decisions turn a plain bolt into one that hits half again as hard on four colours out of six.</p>
    <p>You will be able to write this after lesson ${LESSONS.findIndex((l) => l.id === 'else') + 1} of ${LESSONS.length}. The first lesson is a single line: <code>hit(FIRE, 60)</code>.</p>
    <p><a href="/wiki/language">Every word of the language</a> · <a href="/wiki/compute">What a spell costs</a></p>
  </div>
  <div class="codebox">
    <div class="codebox-head"><span>two_tongues</span><span>bolt · ${RUNE_BUDGET} compute</span></div>
    ${code(demo)}
  </div>
</section>

<section id="shots" class="band">
  <h2><span>//</span> Screenshots</h2>
  <div class="shots">
    ${SHOTS.map((s) => `<figure class="shot"><button type="button" class="shot-btn" data-full="/site/media/${s.file}.jpg" data-caption="${esc(s.title + ' — ' + s.text)}"><img src="/site/media/${s.file}.jpg" alt="${esc(s.title)}: a screenshot of the game" loading="lazy" width="1280" height="720"></button><figcaption><b>${esc(s.title)}</b> ${esc(s.text)}</figcaption></figure>`).join('\n    ')}
  </div>
</section>

<section class="band split together">
  <div>
    <h2><span>//</span> Together, never against</h2>
    <p>Other members walk the same world. Click one to invite them to a party, then walk into a pack together: the pack gets ${PACK_HP_PCT}% more health for each extra member, everyone takes turns with their own runes, and everyone gets their own xp and loot.</p>
    <p>Talking is ${PHRASES.length} preset phrases, so there is nothing to moderate and nobody to be rude to. Publish a spell to the library and others can read it, star it and copy it into their own spellbook.</p>
    <p><a href="/wiki/online">How playing together works</a></p>
  </div>
  <ul class="phrases" aria-label="The phrases members can say">${PHRASES.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
</section>

<section id="next" class="band">
  <h2><span>//</span> Where Spellwire fits</h2>
  <p>The path of The XSS Rat is learn, practise, prove, get hired. Spellwire is an optional extra beside the Practise step: no course, lab or certificate needs it. It gets you used to reading and writing small programs, and to finding the fault in a network.</p>
  <p><b>What to do next:</b> take the programs further with web app hacking on <a href="${LABS}">Labs</a>, or the networks further on <a href="${RATCTF}">RatCTF</a>. Not sure which? <a href="${HUB}">Rat Pack</a> shows your access, your progress and one next step.</p>
</section>

<section class="band final">
  <h2>Ready to write your first spell?</h2>
  <p>The game runs in your browser. Your progress is saved to your account.</p>
  <div class="cta">${CTA_SLOT}<a class="btn ghost" href="/wiki/academy">See all ${LESSONS.length} lessons</a></div>
</section>`;
  return { path: 'index.html', title: 'Spellwire — spells are programs, chests are networks', blurb: 'A neon monster-battler from The XSS Rat, free to start: write your own spells in a small programming language, repair networks to open chests, and fight packs together.', body };
}

// --- the wiki ------------------------------------------------------------------------------------------

function wikiIndex(): Page {
  const body = `
<p class="lede">Everything about how Spellwire works, taken from the game's own numbers. No lesson answers and no chest solutions: those are yours to find.</p>
<div class="wiki-cards">${WIKI.map((w) => `<a class="card" href="/wiki/${w.slug}"><h3>${esc(w.name)}</h3><p>${esc(w.blurb)}</p></a>`).join('')}</div>
<h2>In one minute</h2>
<ol>
  <li>A new game opens in the <a href="/wiki/academy">Academy</a>. Lesson 1 teaches a one-line spell.</li>
  <li>Writing a lesson pays an empty rune. At the Rune Forge an empty rune becomes a stack of fifty copies of one spell.</li>
  <li>Walk east out of Haven and bump into a monster. On your turn: step, pick a rune, click a target.</li>
  <li>Monsters have colours. A spell that reads the colour and picks the right element hits much harder.</li>
  <li>The amber boxes are <a href="/wiki/chests">chests</a>: broken networks. Repairing one is worth several wins.</li>
</ol>`;
  return { path: 'wiki/index.html', title: 'Wiki — Spellwire wiki', blurb: 'How Spellwire works: the spell language, compute, fights, monsters, lessons, chests and playing together.', body };
}

function wikiLanguage(): Page {
  const fnRow = (name: string) => { const f = FUNCTIONS[name]; return [`<code>${esc(name)}(${f.labels.map(esc).join(', ')})</code>`, f.ret === null ? 'does something' : `gives ${f.ret === 'int' ? 'a number' : f.ret === 'bool' ? 'true or false' : 'a ' + (f.ret === 'color' ? 'colour' : f.ret)}`, help(name)]; };
  const fns = Object.keys(FUNCTIONS);
  const body = `
<p class="lede">A spell is a named program. This is the smallest one:</p>
${code(STARTER_SPELLS[0])}
<p>The first line names the spell and says what kind it is. Between the braces are the instructions, run from top to bottom. Text after <code>#</code> is a note for people; the game skips it.</p>

<h2>Kinds of spell</h2>
${table(['kind', 'reach', 'what it does'], SPELL_TYPES.map((t) => [`<code>${t}</code>`, TYPE_RANGE[t] ? `${TYPE_RANGE[t]} tile${TYPE_RANGE[t] === 1 ? '' : 's'}` : '—', help(t)]))}
<p>${RUNE_TYPES.map((t) => `<code>${t}</code>`).join(', ')} are made into runes. <code>staff</code> is the program in your staff, paid with mana. <code>charm</code> unlocks equipment. In ${MULTI_TYPES.map((t) => `<code>${t}</code>`).join(', ')} spells, <code>each { … }</code> runs once for every monster reached.</p>

<h2>Words that do something</h2>
${table(['word', '', 'meaning'], fns.filter((n) => FUNCTIONS[n].ret === null).map(fnRow))}

<h2>Words that tell you something</h2>
${table(['word', 'gives', 'meaning'], fns.filter((n) => FUNCTIONS[n].ret !== null).map(fnRow))}

<h2>Structure</h2>
${table(['word', 'meaning'], KEYWORDS.filter((k) => k !== 'spell' && k !== 'true' && k !== 'false').map((k) => [`<code>${k}</code>`, WORD_HELP[k] ?? '']))}
<p>Numbers are whole numbers. Division rounds down. The signs are <code>+ - * / %</code> and <code>== != &lt; &lt;= &gt; &gt;=</code>.</p>

<h2>Elements, statuses and colours</h2>
<p>Elements: ${ELEMENTS.map((_, i) => elementChip(i)).join(' ')}</p>
<p>Statuses: ${STATUSES.map((s) => chip(s)).join(' ')}</p>
<p>Colours: ${COLORS.map((_, i) => colourChip(i)).join(' ')}</p>

<h2>Spells to read</h2>
<p>These come with the testing game. Each one shows an idea a lesson teaches.</p>
${EXAMPLE_SPELLS.map(code).join('\n')}
<p>Not every word is open from the start: a word unlocks when you write the <a href="/wiki/academy">lesson</a> that teaches it.</p>`;
  return { path: 'wiki/language.html', title: 'The spell language — Spellwire wiki', blurb: 'Every word a Spellwire spell can use: kinds of spell, effects, questions, structure, elements, statuses and colours.', body };
}

function wikiCompute(): Page {
  const p = (n: number) => n + Math.floor((n * n) / 50);
  const body = `
<p class="lede">Compute is what a spell pays to run. A rune has ${RUNE_BUDGET}. A spell that cannot pay <b>fizzles</b>: nothing happens, the rune is still used up, and you wait the longest bar.</p>
${table(['thing', 'compute'], [
    ['each instruction the spell runs', '1'],
    ['dist, has, resist, rand', '1 extra'],
    ['each effect: hit, afflict, shove, capture, shield', String(EFFECT_COST)],
    ['power P on one monster (counted on the running total)', 'P + P² ÷ 50'],
    ['the same power on a second, third … monster', 'half price'],
    ['shove, per tile', String(SHOVE_COST)],
    ['capture', String(CAPTURE_COST)],
    ['shield P for T turns (on you, whoever the spell aims at; runes only)', 'power 2P, × T'],
    ['summon a familiar of power P (it bolts 3 times; runes only)', '20 + (P + P² ÷ 50) × 3'],
    ...STATUSES.map((s, i) => [`afflict ${s}, per turn`, String(STATUS_COST[i])]),
  ])}
<h2>Power gets expensive</h2>
${table(['power', 'costs', 'what is left of a rune for everything else'], [20, 40, 60, 80, 100].map((n) => [n, p(n), RUNE_BUDGET - p(n) - EFFECT_COST]))}
<p>Two hits of 40 cost ${p(80)} for the power, exactly like one hit of 80: the price is for the total. Spreading power over several monsters is where bursts, beams and fields pay off.</p>
<h2>Damage has a ceiling</h2>
<p>There is no way around the price of power. <code>hit(FIRE, 50000)</code> does not do 50000 damage: it cannot pay and fizzles. The most one rune can buy is power ${maxPowerFor(RUNE_BUDGET, EFFECT_COST + 4)}, in a spell that is nothing but that hit (4 instructions). Your level, staff, skill and equipment then make every hit stronger on their own: you never have to write them into the spell, and you cannot leave them out. Whatever a hit adds up to, it never goes above ${DAMAGE_CAP}.</p>
<h2>Defence</h2>
<p><code>shield(power, turns)</code> puts a shield on you: every hit on you is <i>power</i> smaller (never below 1) until the start of your turn <i>turns</i> turns from now. It costs what a hit of twice its power costs, once for every turn, because it takes something off every hit from every monster. Only runes can shield: the staff never runs out, so it may not. A stronger shield replaces a weaker one; two never add up. <code>def(u)</code> tells you any unit's flat defence, armour and shield together, and <code>level(u)</code> its level.</p>
<h2>Familiars</h2>
<p><code>summon(ELEMENT, power)</code> calls a familiar onto a free tile beside you. On each of its turns it walks up to 2 tiles towards the nearest monster and, from 3 tiles or closer, bolts it with that element and power — 3 bolts, then it fades. It has 10 + 2 × power health, and monsters may go for it instead of you. You pay for all 3 bolts when you call it; a new familiar sends your old one away.</p>
<p>A <code>familiar</code> spell, loaded in the spellbook, replaces the plain bolt: your familiars run it on each turn, aimed at the monster they walked to, with the compute one bolt of their power would cost plus 20. They hit, afflict and shove; they cannot shield, summon or capture.</p>
<h2>Compute is also time</h2>
<p>After you act, your speed bar is <code>(10 + compute ÷ 10) × 100 ÷ speed</code> ticks long. A lean spell lets you act again sooner. A loop that never ends burns the whole budget and fizzles: the game stops it exactly at the limit.</p>
<h2>Other budgets</h2>
${table(['program', 'budget'], [['a rune', RUNE_BUDGET], ...STAFF_BUDGETS.map((b, i): [string, number | string] => [`staff, tier ${i + 1}`, b]), ['a charm', CHARM_BUDGET], ['a familiar spell, each turn', 'P + P² ÷ 50 + 30, for summon power P']])}
<p>The staff never runs out. It spends mana, half of the compute it used; mana refills by 1 each tick, up to ${MAX_MANA}.</p>`;
  return { path: 'wiki/compute.html', title: 'Compute — Spellwire wiki', blurb: 'What every part of a spell costs in Spellwire, why power gets expensive, and how compute becomes waiting time.', body };
}

function wikiFights(): Page {
  const body = `
<p class="lede">Nothing moves until you choose. A fight is whole numbers and one seeded dice roll: the same fight with the same choices always goes the same way.</p>
<h2>Your turn</h2>
<ol>
  <li>Optionally click a lit tile to step up to 2 tiles, in any of 8 directions.</li>
  <li>Pick a rune with <kbd>1</kbd>–<kbd>${BELT_SIZE}</kbd> or the staff with <kbd>0</kbd>.</li>
  <li>Click a target. Or press <kbd>Space</kbd> to wait.</li>
</ol>
<p>Everyone has a speed bar that counts down. When it is empty, that unit acts. See <a href="/wiki/compute">compute</a> for how long yours is.</p>
<h2>Damage, in this order</h2>
<p><code>base → flat bonuses → percentages added up → multipliers → cap → enemy defence → enemy resist → at least 1</code></p>
<p>Your level adds 5% per level, your skill with the spell type 25% or 50%, a strike hits 25% harder, curses and fields land at half.</p>
<h2>Colours</h2>
${table(['monster', 'weak to (+50%)', 'weak to kind (+25%)', 'resists (−50%)'], COLORS.map((_, i) => [colourChip(i), elementChip(COLOR_RULES[i].weakEl), `<code>${COLOR_RULES[i].weakType}</code>`, elementChip(COLOR_RULES[i].resistEl)]))}
<p>Both weaknesses stack: the right element in the right kind of spell does almost double.</p>
<h2>Statuses</h2>
${table(['status', 'what it does'], [
    ['BURNING', 'fire damage at the start of each of its turns'],
    ['FROZEN', 'its speed bar takes twice as long'],
    ['STUNNED', 'it loses its next turn; afterwards it cannot be stunned for 2 turns'],
    ['POISONED', 'venom damage at the start of each of its turns'],
    ['BLINDED', 'a monster misses half the time; you reach only 2 tiles'],
    ['WEAKENED', 'its hits do 30% less'],
  ])}
<h2>Fields and captures</h2>
<p>A field stays on the ground and burns each monster in it at most ${FIELD_PULSES} times, at half strength. A <code>bind</code> spell captures a monster at a quarter of its health or less: a capture counts as a win over it and is worth 3 hides instead of 1.</p>
<h2>The replay check</h2>
<p>After every fight the game runs it again from its seed and your inputs and compares a hash of the whole state on every tick. In a <a href="/wiki/online">party fight</a> your browser does the same against the server, tick by tick, while you play.</p>`;
  return { path: 'wiki/fights.html', title: 'Fights — Spellwire wiki', blurb: 'How a Spellwire fight works: turns and speed bars, the order damage is worked out in, colours, statuses, fields and captures.', body };
}

function wikiMonsters(): Page {
  const body = `
<p class="lede">Twelve monsters. Each one fights with a spell written in the same language you use, so you can read exactly what it will do to you.</p>
${MONSTER_IDS.map((id) => {
    const m = MONSTERS[id];
    return `<article class="monster"><h2 id="${id}">${esc(m.name)} ${colourChip(m.color)}</h2>
<p>Health ${m.hp} at level 1, +${m.hpPer} per level · speed ${m.speed} · moves ${m.move} tile${m.move === 1 ? '' : 's'} a turn · defence ${m.def}</p>
${code(m.spell)}
<p class="mini">Weak to ${elementChip(COLOR_RULES[m.color].weakEl)} and to <code>${COLOR_RULES[m.color].weakType}</code> spells. Resists ${elementChip(COLOR_RULES[m.color].resistEl)}. Found in: ${ZONES.filter((z) => z.kinds.includes(id)).map((z) => esc(z.name)).join(', ')}.</p></article>`;
  }).join('\n')}
<h2>Zones</h2>
${table(['zone', 'monster levels', 'pack size', 'monsters'], ZONES.slice(1).map((z) => [z.name, `${z.lo}–${z.hi}`, `${z.groupLo}–${z.groupHi}`, z.kinds.map((k) => MONSTERS[k].name).join(', ')]))}
<p>The final trial waits at the far east of the last zone: a pack of six.</p>`;
  return { path: 'wiki/monsters.html', title: 'Monsters — Spellwire wiki', blurb: 'All twelve Spellwire monsters with their health, speed, weaknesses and the spell each one fights with.', body };
}

function wikiAcademy(): Page {
  const body = `
<p class="lede">Nobody is expected to just know how to program. The Academy teaches ${LESSONS.length} ideas in a fixed order, and every idea goes through the same four steps.</p>
<ol class="steps">
  <li><b>See it.</b> A worked spell, explained in a few short paragraphs. Run it and the lines that ran light up.</li>
  <li><b>Repair it.</b> A broken spell with one fault. The checker names the line and column; test situations show what was wanted against what your spell did.</li>
  <li><b>Write it.</b> Your own spell from a goal in plain words. It is judged on what it does in hidden situations, never on its text.</li>
  <li><b>Use it.</b> Win a fight with a rune that uses the idea. This step finishes by itself.</li>
</ol>
<p>Help comes in three sizes: where it goes wrong (always), which word is needed, and a worked example of a <em>different</em> problem. Never the answer. If a lesson was hard, a short review of it comes back after ${REVIEW_GAPS.join(', ').replace(/, (\d+)$/, ' and $1')} more fights. If you already know the idea you can go straight to "Write it".</p>
<h2>The lessons</h2>
${table(['', 'lesson', 'the idea', 'opens'], LESSONS.map((l, i) => [i + 1, `<b>${esc(l.title)}</b>`, l.idea, l.unlocks.length ? l.unlocks.map((w) => `<code>${esc(w)}</code>`).join(' ') || '—' : '—']), 'lessons')}
<p>Writing a lesson pays xp and an empty rune, and opens its words for all your spells. Words unlock by writing lessons, not by level; levels make you stronger.</p>`;
  return { path: 'wiki/academy.html', title: 'The Academy — Spellwire wiki', blurb: `The ${LESSONS.length} lessons of the Spellwire Academy and how each idea is seen, repaired, written and used.`, body };
}

function wikiRunes(): Page {
  const body = `
<p class="lede">A spell in your spellbook costs nothing. To cast it in a fight it has to be made into runes, and runes are used up.</p>
<h2>Enchanting</h2>
<p>At the Rune Forge in Haven, one <b>empty rune</b> becomes a whole stack of copies of one spell. The spell is frozen into the stack as it was at that moment. You carry ${BELT_SIZE} stacks into a fight.</p>
${table(['skill with that kind of spell', 'casts needed', 'one empty rune makes', 'and they hit'], [['level 1', 'from the start', '50', 'as written'], ['level 2', `${SKILL_L2} casts`, '100–150', '25% harder'], ['level 3', `${SKILL_L3} casts`, '200–300', '50% harder']])}
<p>Empty runes come from writing lessons, the first win over each kind of monster, the first capture of each kind, opening chests, about one win in ten, and the shop.</p>
<h2>Levels</h2>
<p>Level ${MAX_LEVEL} is the top. Level 2 needs ${xpForLevel(2)} xp, level 5 ${xpForLevel(5)}, level 10 ${xpForLevel(10)}, level ${MAX_LEVEL} ${xpForLevel(MAX_LEVEL)}. Health goes from ${maxHp(1)} to ${maxHp(MAX_LEVEL)}, and every level adds 5% to your hits.</p>
<h2>The staff</h2>
<p>Your staff runs a <code>staff</code> spell of your own and never runs out: it spends mana instead. A better staff has a bigger budget and adds a little to every rune.</p>
${table(['tier', 'budget', 'adds to each rune hit', 'price'], STAFF_BUDGETS.map((b, i) => [i + 1, b, `+${2 * (i + 1)}`, i === 0 ? 'you start with it' : `${STAFF_PRICES[i]} coins`]))}
<h2>The shop</h2>
<p>A hide sells for ${HIDE_PRICE} coins. An empty rune costs ${RUNE_PRICE} coins.</p>
<h2>Coded equipment</h2>
<p>Once the charm lesson is written, wins sometimes drop equipment: ${SLOT_NAMES.join(', ')}. It is locked. Each piece shows a table of inputs and the output it wants; you wear it by writing a <code>charm</code> program that gives the right output for every row, including rows it does not show you. Solve it within its compute target and it is a little stronger.</p>`;
  return { path: 'wiki/runes.html', title: 'Runes, staff and gear — Spellwire wiki', blurb: 'Enchanting runes, skill levels, the staff, the shop and coded equipment in Spellwire.', body };
}

function wikiChests(): Page {
  const body = `
<p class="lede">The amber boxes in the world are chests. Each one is a small broken network running on a real simulator: frames, MAC learning, VLANs, trunks, spanning tree, routers.</p>
<p>You see the diagram, the rules, and which hosts should reach each other. You pick a limited number of changes and press "Try the lock". The simulator then runs the network and plays back every frame, so you can watch where yours goes wrong. A chest is worth several wins; the even-numbered ones also hold equipment that needs no charm.</p>
${table(['', 'chest', 'about', 'the story', 'changes'], CHESTS.map((c) => [c.n, `<b>${esc(c.name)}</b>`, c.lesson, c.story, c.locks]), 'lessons')}
<p>There are no solutions on this page. Every chest can be opened with exactly the number of changes its lock accepts; a solver in the game's tests proves that for each one.</p>`;
  return { path: 'wiki/chests.html', title: 'Chests — Spellwire wiki', blurb: 'The ten Spellwire chests: broken networks about VLANs, trunks, spanning tree and routing, without the solutions.', body };
}

function wikiOnline(): Page {
  const body = `
<p class="lede">Spellwire is one shared world, and there is no fighting each other in it.</p>
<p>Lessons 1 to ${FREE_LESSONS} and levels 1 to ${FREE_LEVEL} are free with any XSS Rat account. Members play all of it: ${LESSONS.length} lessons, every spell type, coded gear.</p>
<h2>Who you are</h2>
<p>You sign in with your XSS Rat account and pick a <b>callsign</b>: 3 to 16 letters, digits, <code>_</code> or <code>-</code>. That is all other members ever see of you, with your level. The game stores no real names. Your progress is saved to your account and follows you to any device.</p>
<h2>Talking</h2>
<p>Press <kbd>T</kbd> and pick one of ${PHRASES.length} phrases. It shows over your head. There is no free text anywhere between members.</p>
<ul class="phrases">${PHRASES.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
<h2>The spell library</h2>
<p>Press <kbd>K</kbd>. Publish a spell of yours and others can read it, star it, and copy it into their own spellbook to change it. Notes after <code>#</code> are left out when you publish. A copied spell that uses words you have not unlocked can be studied, but not made into runes until you have written its lesson.</p>
<h2>Parties</h2>
<ul>
  <li>Click another member and choose "Invite to party". They answer yes or no. A party is at most ${MAX_PARTY}; the one who invited leads (★).</li>
  <li>When the leader walks into a pack, every party member within ${PARTY_NEAR} tiles is asked "Fight starting — join?" for 3 seconds.</li>
  <li>The pack has ${PACK_HP_PCT}% more health for each extra member. The monsters are the same.</li>
  <li>Everyone takes turns with their own runes, staff and mana. Monsters go for whoever is nearest. Nobody can hurt anybody on their own side.</li>
  <li>A member who goes down watches, and still shares the win. The fight is lost only when everyone is down.</li>
  <li>Everyone gets their own xp, hides and drops, and their own lessons count as used.</li>
</ul>
<p>A party fight runs on the server, which also saves the result. If you say nothing for 45 seconds on your turn, the turn is waited for you. After that, and whenever your connection drops, a caretaker takes your turns with the staff only, never your runes, until you choose again.</p>`;
  return { path: 'wiki/online.html', title: 'Playing together — Spellwire wiki', blurb: 'The shared Spellwire world: callsigns, preset phrases, the spell library and party fights.', body };
}

function wikiControls(): Page {
  const body = `
<h2>In the world</h2>
${table(['key', 'does'], [['Arrow keys or W A S D', 'walk'], ['click a tile', 'walk there'], ['walk into something', 'fight a monster, open a chest, enter a building'], ['L', 'the Academy'], ['B', 'spellbook'], ['R', 'runes'], ['C', 'character and equipment'], ['H', 'help'], ['T', 'say a phrase'], ['K', 'the spell library'], ['click a member', 'invite to a party'], ['Y / N', 'answer an invitation or "join the fight?"'], ['Esc', 'close a panel']])}
<h2>In a fight</h2>
${table(['key', 'does'], [['click a lit tile', 'step there (up to 2 tiles)'], [`1 – ${BELT_SIZE}`, 'pick a rune'], ['0', 'pick the staff'], ['click a monster', 'cast at it'], ['Space', 'wait'], ['F', 'animation speed'], ['Esc', 'take back a step you had picked']])}`;
  return { path: 'wiki/controls.html', title: 'Controls — Spellwire wiki', blurb: 'Every key and click in Spellwire, in the world and in a fight.', body };
}

/** Every public page as a file path under the site folder and its HTML. */
export function renderSite(): Record<string, string> {
  const out: Record<string, string> = {};
  out['index.html'] = frame(frontPage(), 'front');
  const wiki: [string, Page][] = [['', wikiIndex()], ['language', wikiLanguage()], ['compute', wikiCompute()], ['fights', wikiFights()], ['monsters', wikiMonsters()], ['academy', wikiAcademy()], ['runes', wikiRunes()], ['chests', wikiChests()], ['online', wikiOnline()], ['controls', wikiControls()]];
  for (const [slug, page] of wiki) out[page.path] = frame(page, 'wiki', slug);
  return out;
}

export const WIKI_SLUGS: string[] = WIKI.map((w) => w.slug);
