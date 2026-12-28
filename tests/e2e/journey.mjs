// The whole game, the way a new player would learn it: real mouse clicks and key presses for every action.
// Reading window.__sw is allowed for assertions and for finding things on the canvas. Shortcuts are listed in the report.
// Run: node build.mjs && node tests/e2e/journey.mjs      Output: report/journey/
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { CHESTS } from '../../src/core/puzzles/chests.ts';
import { build } from '../../src/core/lang/compiler.ts';
import { run, NULL_HOST } from '../../src/core/lang/vm.ts';
import { TEMPLATES } from '../../src/core/game/items.ts';
import { replay, legalMoves, targetsFrom, staffManaNeed, cheb } from '../../src/core/combat/engine.ts';
import { botAction } from '../../src/core/game/bot.ts';
import { LESSONS } from '../../src/core/learn/lessons.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = join(ROOT, 'report/journey');
const PORT = 4795;
const URL_ = `http://localhost:${PORT}/`;
const CHARM_BUDGET = 300;

rmSync(join(OUT, 'video'), { recursive: true, force: true });   // one run, one film: old videos would fill the disk
mkdirSync(join(OUT, 'video'), { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.png')) rmSync(join(OUT, f));

const server = spawn(process.execPath, [join(ROOT, 'serve.mjs'), String(PORT)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 500));

// ---------------------------------------------------------------- bookkeeping
const chapters = [];
let chapter = null;
let current = null;          // the step being run (for shortcut notes)
let seq = 0;
const pageErrors = [];
const shortcutLog = [];
const T0 = Date.now();

function startChapter(title) { chapter = { title, steps: [] }; chapters.push(chapter); }

async function step(name, fn) {
  seq++;
  const n = String(seq).padStart(2, '0');
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  const rec = { n, name, ok: false, ms: 0, reason: '', shot: `${n}-${slug}.png`, shortcuts: [] };
  chapter.steps.push(rec);
  current = rec;
  const t0 = Date.now();
  try {
    await fn();
    rec.ok = true;
  } catch (e) {
    rec.reason = String(e && e.message || e).split('\n')[0];
    rec.error = String(e && e.stack || e);
  }
  rec.ms = Date.now() - t0;
  await page.screenshot({ path: join(OUT, rec.shot) }).catch(() => { rec.shot = null; });
  console.log(rec.ok ? `ok   ${chapter.title.split(' ')[0]} ${name} (${rec.ms} ms)` : `FAIL ${chapter.title.split(' ')[0]} ${name}: ${rec.reason}`);
  if (!rec.ok) {
    console.log('     ' + rec.error.split('\n').slice(1, 3).join(' | '));
    // the Academy chapters keep their panel open so the following lesson steps can still run
    if (!/^(2|3|7b) /.test(chapter.title)) await recover().catch(() => {});
  }
  current = null;
  return rec;
}

/** Records a shortcut use in the report. Every use of app.go.* or giveItem goes through here. */
async function shortcut(text, expr, arg) {
  const note = `shortcut: ${text}`;
  shortcutLog.push(note);
  if (current) current.shortcuts.push(note);
  return page.evaluate(expr, arg);
}

// ---------------------------------------------------------------- browser
const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1,
  recordVideo: { dir: join(OUT, 'video'), size: { width: 1280, height: 800 } },
});
const page = await ctx.newPage();
await page.route('**/favicon.ico', (r) => r.fulfill({ status: 204, body: '' }));
page.on('pageerror', (e) => pageErrors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

const sw = (fn, arg) => page.evaluate(fn, arg);
const mode = () => sw(() => window.__sw.app.mode);
const overlayOpen = () => sw(() => !document.querySelector('#overlay').hidden);
const panelId = () => sw(() => document.querySelector('#overlay .panel')?.id ?? null);
const save = () => sw(() => JSON.parse(JSON.stringify(window.__sw.app.save)));
const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true });
const sleep = (ms) => page.waitForTimeout(ms);

/** Closes whatever panel is open with Escape (as a player would). */
async function closeAll() {
  for (let i = 0; i < 6 && (await overlayOpen()); i++) {
    await page.keyboard.press('Escape');
    await sleep(120);
  }
}

/** Gets the player out of a fight or a panel after a failed step. */
async function recover() {
  for (let i = 0; i < 400; i++) {
    const m = await mode().catch(() => 'title');
    if (m === 'title') return;
    if (m === 'fight') {
      if (await page.$('#report')) { await page.keyboard.press('Escape'); await sleep(200); continue; }
      if (await sw(() => window.__sw.inputReady())) {
        const flee = btn('Flee');
        if (await flee.count()) await flee.click().catch(() => {});
        const really = btn('Really flee?');
        if (await really.count()) await really.click().catch(() => {});
      }
      await sleep(250);
      continue;
    }
    if (!(await overlayOpen())) return;
    await page.keyboard.press('Escape');
    await sleep(150);
  }
}

/** Chooses a value in a <select> with the keyboard (focus, then arrow keys), checking the result. */
async function chooseOption(selector, value) {
  const sel = page.locator(selector);
  await sel.focus();
  const values = await sel.evaluate((el) => [...el.options].map((o) => o.value));
  const want = values.indexOf(String(value));
  for (let i = 0; i < 12; i++) {
    if ((await sel.evaluate((el) => el.value)) === String(value)) return;
    const pos = await sel.evaluate((el) => el.selectedIndex);
    await page.keyboard.press(want > pos ? 'ArrowDown' : 'ArrowUp');
    await sleep(30);
  }
  // fallback when the arrow keys do not change a dropdown here: recorded in the report
  await sel.selectOption(String(value));
  shortcutLog.push('note: a dropdown needed selectOption (keyboard arrows did not change it)');
}

// Walking by clicking: a click on a tile on screen walks there (bumping a monster, building or chest uses it).
const planClick = ([tx, ty]) => {
  const { ws, worldXY, app } = window.__sw;
  const W = app.world;
  const on = (p) => p.x > 60 && p.x < ws.w - 60 && p.y > 110 && p.y < ws.h - 90;
  const busy = ws.moving || ws.path.length > 0;
  const direct = worldXY(tx, ty);
  if (on(direct)) return { x: direct.x, y: direct.y, busy };
  for (let k = 9; k >= 2; k--) {
    const gx = Math.round(ws.px + ((tx - ws.px) * k) / 10), gy = Math.round(ws.py + ((ty - ws.py) * k) / 10);
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      const x = gx + dx, y = gy + dy;
      if (x < 0 || y < 0 || x >= W.w || y >= W.h) continue;
      const t = W.tiles[y * W.w + x];
      const q = worldXY(x, y);
      if (on(q) && (t === 0 || t === 3 || t === 7)) return { x: q.x, y: q.y, busy };
    }
  }
  return null;
};

/** Walks towards a tile (or a moving monster) by clicking, until done() is true. */
async function walkTo(target, done, label) {
  for (let i = 0; i < 220; i++) {
    if (await done()) return;
    const m = await mode();
    // done() and mode() are two reads: the bump that ends the walk can land between them, so ask done() once more
    if (m !== 'world') { if (await done()) return; throw new Error(`left the world while walking to ${label} (mode ${m})`); }
    const t = typeof target === 'function' ? await target() : target;
    if (!t) throw new Error(`lost sight of ${label}`);
    const plan = await sw(planClick, [t.x, t.y]);
    if (!plan) throw new Error(`no way on screen towards ${label}`);
    if (plan.busy) { await sleep(120); continue; }
    await page.mouse.click(plan.x, plan.y);
    await sleep(260);
  }
  throw new Error(`never reached ${label}`);
}
const tileTarget = (x, y) => ({ x, y });
const roamerTarget = (id) => () => sw((rid) => {
  const r = window.__sw.ws.roamers.find((q) => q.spawn.id === rid);
  return r ? { x: r.x, y: r.y } : null;
}, id);

async function walkToForge() {
  await walkTo(tileTarget(10, 13), () => overlayOpen(), 'the Rune Forge (10,13)');
}

/** Plays a fight to the end with the bot's choices, entered by keys and mouse. */
async function playFight() {
  for (let turn = 0; turn < 150; turn++) {
    await page.waitForFunction(() => window.__sw.inputReady() || !!document.querySelector('#report'), null, { timeout: 90000 });
    if (await page.$('#report')) return;
    const a = await sw(() => {
      const { fs, bot, fightXY } = window.__sw;
      const act = bot(fs.f);
      const xy = (x, y) => (x === undefined ? null : fightXY(x, y));
      return { act, move: xy(act.mx, act.my), target: xy(act.tx, act.ty) };
    });
    if (a.move) await page.mouse.click(a.move.x, a.move.y);
    if (a.act.k === 'rune') await page.keyboard.press(String(a.act.slot + 1));
    else if (a.act.k === 'staff') await page.keyboard.press('0');
    if (a.act.k === 'wait') await page.keyboard.press('Space');
    else { await page.mouse.move(a.target.x, a.target.y); await page.mouse.click(a.target.x, a.target.y); }
    await sleep(60);
  }
  throw new Error('fight did not end in 150 turns');
}

/** Flees a fight: the Flee button twice, as a player does. */
async function fleeFight() {
  await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 60000 });
  await btn('Flee').click();
  await btn('Really flee?').click({ timeout: 5000 });
  await page.waitForSelector('#report', { state: 'visible', timeout: 20000 });
}

async function reportText() { return page.textContent('#report'); }

async function setEditor(text, scope = '#spellbook') {
  const ta = page.locator(`${scope} textarea.code`).first();
  await ta.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  // as a paste: the editor's own Enter / } / Tab handling is tested on its own (it would indent the typed spaces again)
  await page.keyboard.insertText(text);
}

async function fightCastTypes() {
  return sw(() => window.__sw.fs.f.events.filter((e) => e.t === 'cast' && e.id === 0).map((e) => e.s));
}

// ---------------------------------------------------------------- Academy helpers
const dummyExpect = {};
async function tab(name) { await page.click(`#academy .tab[data-tab="${name}"]`); }
async function submitAcademy() { await btn('Check it', page.locator('#academy')).click(); await sleep(150); }
/** The lesson variant the page is showing: its goal text contains the variant's goal. */
function variantFor(id, kind, goal) {
  const l = LESSONS.find((x) => x.id === id);
  for (let v = 0; v < 3; v++) { const t = l[kind](v); if (goal.includes(t.goal)) return t; }
  throw new Error(`no ${kind} variant of ${id} matches the goal: ${goal.slice(0, 80)}`);
}

// ---------------------------------------------------------------- the journey
let fps = 0, bMs = 0, typeMs = 0;
const ember = 'spell ember: bolt {\n  # a plain fire bolt: change the element or the power and see what happens\n  hit(FIRE, 60)\n}';

try {
  // ============================================================ 1
  startChapter('1 First steps');
  await step('title shows SPELLWIRE', async () => {
    await page.goto(URL_);
    await page.waitForSelector('#title .logo', { state: 'visible' });
    assert.equal((await page.textContent('#title .logo')).trim(), 'SPELLWIRE');
  });
  await step('New game opens the Academy with no runes and one spell', async () => {
    await btn('New game').click();
    await page.waitForSelector('#academy', { state: 'visible', timeout: 10000 });
    assert.match(await page.textContent('#ac-summary'), /Welcome, runewright/);
    assert.equal(await page.locator('.ac-item.locked').count(), LESSONS.length - 1);
    const s = await save();
    assert.equal(s.empties, 0);
    assert.equal(s.spells.length, 1);
  });
  await step('Escape walks away; the hint points at lesson 1', async () => {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('#hint').textContent.includes('Press L for the Academy: lesson 1'), null, { timeout: 5000 });
  });
  await step('Help (H) lists the colour table', async () => {
    await page.keyboard.press('h');
    await page.waitForSelector('#help', { state: 'visible' });
    assert.match(await page.textContent('#help'), /weak to/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  });

  // ============================================================ 2
  startChapter('2 Academy lesson 1 as a student');
  let hitRepairStart = null, hitWrite = null;
  await step('open the Academy with L on lesson 1', async () => {
    await page.keyboard.press('l');
    await page.waitForSelector('#academy', { state: 'visible' });
    await page.click('#academy .ac-item[data-id="hit"]');
  });
  await step('SEE: run the example on the dummy', async () => {
    await tab('see');
    await page.click('#ac-pane .btn.small >> nth=0');
    assert.match(await page.textContent('#ac-demo'), /It does: hit FIRE 40/);
    assert.equal(await page.locator('.codeblock .cl.ran').count(), 1);
  });
  await step('REPAIR: Check it on the broken spell is stopped by the checker', async () => {
    await tab('repair');
    hitRepairStart = await sw(() => document.querySelector('#academy textarea.code').value);
    await submitAcademy();
    assert.match(await page.textContent('#ac-feedback'), /The checker stopped it/);
  });
  await step('REPAIR: the fixed spell is repaired (+10 xp)', async () => {
    const t = variantFor('hit', 'repair', await page.textContent('#ac-goal'));
    assert.equal(t.start, hitRepairStart, 'the repair variant is not the one on the page');
    await setEditor(t.solution, '#academy');
    await submitAcademy();
    assert.match(await page.textContent('#ac-feedback'), /Repaired\. \+10 xp/);
  });
  await step('WRITE: a wrong first try (power 30) shows what was wanted', async () => {
    await page.click('#academy >> text=Next: write your own');
    await tab('write');
    hitWrite = variantFor('hit', 'write', await page.textContent('#ac-goal'));
    const p = /hit\(FROST, (\d+)\)/.exec(hitWrite.solution)[1];
    await setEditor('spell chill: bolt {\n  hit(FROST, 30)\n}', '#academy');
    await submitAcademy();
    const fb = await page.textContent('#ac-feedback');
    assert.match(fb, new RegExp(`Wanted: hit FROST ${p}`));
    assert.match(fb, /Your spell: hit FROST 30/);
  });
  await step('WRITE: the hint names the words needed', async () => {
    await btn('Hint: word', page.locator('#academy')).click();
    assert.match(await page.textContent('.hintbox'), /hit\(ELEMENT, power\)/);
  });
  await step('WRITE: the right spell earns lesson 1 and the first rune', async () => {
    await setEditor(hitWrite.solution, '#academy');
    await submitAcademy();
    assert.match(await page.textContent('#ac-feedback'), /Lesson 1 written\. \+20 xp/);
    const s = await save();
    assert.equal(s.empties, 1);
    assert.equal(s.spells.length, 2);
    assert.equal(s.lessons.hit.write, true);
    assert.equal(s.lessons.hit.hard, true, 'a hint should mark the lesson hard');
  });

  // ============================================================ 3
  startChapter('3 Lessons 2 and 3');
  await step('lesson 2 (let): a right total without let is caught', async () => {
    await page.click('#academy >> text=/Next lesson: Names for numbers/');
    await tab('write');
    const t = variantFor('let', 'write', await page.textContent('#ac-goal'));
    const a = /let p = (\d+)/.exec(t.solution)[1], b = /p = p \+ (\d+)/.exec(t.solution)[1];
    await setEditor(`spell charge: bolt {\n  hit(SHOCK, ${Number(a) + Number(b)})\n}`, '#academy');
    await submitAcademy();
    assert.match(await page.textContent('#ac-feedback'), /Use let here/);
    await setEditor(t.solution, '#academy');
    await submitAcademy();
    assert.match(await page.textContent('#ac-feedback'), /Lesson 2 written/);
    assert.equal((await save()).empties, 2);
  });
  await step('lesson 3 (if) SEE: RED runs lines 2, 3, 4, 6; BLUE skips line 4', async () => {
    await page.click('#academy .ac-item[data-id="if"]');
    await tab('see');
    const litLines = () => page.$$eval('.codeblock .cl', (els) => els.map((e, i) => (e.classList.contains('ran') ? i + 1 : 0)).filter((n) => n > 0));
    await page.click('#ac-pane .btn.small >> text=a RED monster');
    const red = await litLines();
    assert.match(await page.textContent('#ac-demo'), /hit FROST 60/);
    assert.deepEqual(red, [2, 3, 4, 6], `RED lit lines ${red}`);
    await page.click('#ac-pane .btn.small >> text=a BLUE monster');
    const blue = await litLines();
    assert.match(await page.textContent('#ac-demo'), /hit FROST 40/);
    assert.deepEqual(blue, [2, 3, 6], `BLUE lit lines ${blue}`);
    assert.ok(!blue.includes(4) && red.includes(4));
  });
  await step('lesson 3 REPAIR: the solution is accepted', async () => {
    await tab('repair');
    const t = variantFor('if', 'repair', await page.textContent('#ac-goal'));
    await setEditor(t.solution, '#academy');
    await submitAcademy();
    assert.match(await page.textContent('#ac-feedback'), /Repaired/);
  });
  await step('lesson 3 WRITE: forgetting the BLUE case is caught; then written', async () => {
    await tab('write');
    const t = variantFor('if', 'write', await page.textContent('#ac-goal'));
    const wrong = t.solution.split('\n').filter((l) => !/\bif\b/.test(l)).join('\n');
    await setEditor(wrong, '#academy');
    await submitAcademy();
    assert.match(await page.textContent('#ac-feedback'), /Tested on: a BLUE monster/);
    await setEditor(t.solution, '#academy');
    await submitAcademy();
    assert.match(await page.textContent('#ac-feedback'), /Lesson 3 written/);
  });
  await step('close the Academy', async () => {
    await closeAll();
  });

  // ============================================================ 4
  startChapter('4 Spellbook and training dummy');
  await step('spellbook (B): the ember spell is fine', async () => {
    await page.keyboard.press('b');
    await page.waitForSelector('#spellbook textarea.code', { state: 'visible' });
    await page.click('#spellbook .sb-item >> nth=0');
    assert.match(await page.textContent('#spell-status'), /This spell is fine/);
  });
  await step('a typo is caught with line and column; clicking the problem selects the word', async () => {
    await setEditor('spell ember: bolt {\n  hit(FROTS, 60)\n}');
    assert.match(await page.textContent('.problem'), /2:7 unknown word 'FROTS', did you mean 'FROST'\?/);
    assert.equal(await btn('Save changes').isDisabled(), true);
    await page.locator('.problem').first().click();
    const sel = await sw(() => { const a = document.querySelector('#spellbook textarea.code'); return { s: a.selectionStart, e: a.selectionEnd, text: a.value.slice(a.selectionStart, a.selectionEnd) }; });
    assert.equal(sel.text, 'FROTS', `selection covers "${sel.text}" at ${sel.s}..${sel.e}`);
    shortcutLog.push(`note: problem click selection was ${sel.s}..${sel.e} (brief said 23..28; the word FROTS itself is selected)`);
    await page.keyboard.type('FROST');
    assert.match(await page.textContent('#spell-status'), /This spell is fine/);
  });
  await step('grey dummy, 3 tiles: damage from the level, compute 146 / 200', async () => {
    await setEditor('spell ember: bolt {\n  hit(FROST, 60)\n}');
    await chooseOption('.sb-side select >> nth=0', -1);
    await chooseOption('.sb-side select >> nth=1', 3);
    await btn('Cast at the dummy').click();
    const res = await page.textContent('.test-result');
    const lv = (await save()).level;
    const pct = 100 + 5 * (lv - 1);
    dummyExpect.grey = Math.floor((62 * pct) / 100);
    assert.match(res, new RegExp(`Total damage ${dummyExpect.grey}(?!\\d)`));
    assert.match(res, /Compute: 146 \/ 200/);
  });
  await step('red dummy: weak, damage from the level', async () => {
    await chooseOption('.sb-side select >> nth=0', 0);
    await btn('Cast at the dummy').click();
    const res = await page.textContent('.test-result');
    const b = dummyExpect.grey;
    const red = Math.floor((Math.floor((b * 150) / 100) * 125) / 100);
    assert.match(res, new RegExp(`Total damage ${red}(?!\\d)`));
    assert.match(res, /\(weak!\)/);
  });
  await step('blue dummy: resisted, damage from the level', async () => {
    await chooseOption('.sb-side select >> nth=0', 1);
    await btn('Cast at the dummy').click();
    const res = await page.textContent('.test-result');
    const blue = Math.floor((dummyExpect.grey * 50) / 100);
    assert.match(res, new RegExp(`Total damage ${blue}(?!\\d)`));
    assert.match(res, /\(resisted\)/);
  });
  await step('a spell that cannot pay fizzles (power 999)', async () => {
    await setEditor('spell ember: bolt {\n  hit(FROST, 999)\n}');
    await btn('Cast at the dummy').click();
    assert.match(await page.textContent('.test-result'), /FIZZLE/);
  });
  await step('locked words: refused, and the message names the lesson; nothing unlocked yet', async () => {
    await setEditor('spell storm: burst {\n  each { hit(FIRE, 20) }\n}');
    const problems = await page.$$eval('.problem', (els) => els.map((e) => e.textContent));
    assert.ok(problems.some((t) => /'burst' is not unlocked yet — the Academy teaches it in lesson 12: Many at once/.test(t)), problems.join(' | '));
    assert.ok(problems.some((t) => /'each' is not unlocked yet/.test(t)), problems.join(' | '));
    assert.equal(await page.locator('#spellbook .word.locked').count(), 29); // 24, and since 0.4.0 shield, def, level, summon, familiar
  });
  await step('restore ember and close without saving', async () => {
    await setEditor(ember);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
    assert.equal((await save()).spells[0].src, ember, 'the saved ember was changed');
  });

  // ============================================================ 5
  startChapter('5 Rune forge');
  await step('walk into the Rune Forge', async () => {
    await walkToForge();
    await page.waitForSelector('#runes', { state: 'visible', timeout: 10000 });
  });
  await step('enchant chill, charge and zap: three stacks of 50, belt holds 3', async () => {
    for (const name of ['chill', 'charge', 'zap']) {
      await page.locator('#runes .cards >> nth=0 >> .card', { hasText: name }).getByRole('button', { name: 'Enchant', exact: true }).click();
    }
    const s = await save();
    assert.equal(s.empties, 0);
    assert.deepEqual(s.stacks.map((x) => x.count), [50, 50, 50]);
    assert.equal(s.belt.length, 3);
  });
  await step('close the forge and walk out', async () => {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  });

  // ============================================================ 6
  startChapter('6 First fight');
  await step('+ and − zoom the world, the control shows it, and a click still lands on its tile', async () => {
    await page.waitForSelector('#zoom-ctl', { state: 'visible' });
    const home = await sw(() => ({ tx: window.__sw.ws.px, ty: window.__sw.ws.py }));
    const before = await sw(() => window.__sw.ws.zoom);
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await page.waitForFunction(() => document.querySelector('#zoom-level').textContent === '132%', null, { timeout: 3000 });
    await sleep(100);
    const after = await sw(() => window.__sw.ws.zoom);
    assert.ok(Math.abs(after / before - 1.3225) < 0.01, `zoom ${before} → ${after}`);
    // a free tile two steps away, clicked where the zoomed view draws it
    const t = await sw(() => {
      const { ws, app } = window.__sw; const W = app.world;
      for (const [dx, dy] of [[2, 0], [0, 2], [-2, 0], [0, -2], [2, 2], [-2, -2]]) {
        const x = ws.px + dx, y = ws.py + dy, k = W.tiles[y * W.w + x];
        if ((k === 0 || k === 3) && !ws.roamers.some((r) => Math.abs(r.x - x) <= 1 && Math.abs(r.y - y) <= 1)) { const p = window.__sw.worldXY(x, y); return { tx: x, ty: y, sx: p.x, sy: p.y }; }
      }
      return null;
    });
    assert.ok(t, 'no free tile near the player');
    await page.mouse.click(t.sx, t.sy);
    await page.waitForFunction((g) => window.__sw.ws.px === g.tx && window.__sw.ws.py === g.ty, t, { timeout: 5000 });
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await page.waitForFunction(() => document.querySelector('#zoom-level').textContent === '100%', null, { timeout: 3000 });
    // touch: two fingers pinch and are not a tap; one finger is a tap when it lifts
    const pinch = await sw(async () => {
      const c = document.querySelector('#view'), { ws } = window.__sw;
      const ev = (type, id, x, y) => c.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y, bubbles: true }));
      const r = c.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height * 0.7;
      const at = [ws.px, ws.py];
      ev('pointerdown', 11, cx - 30, cy); ev('pointerdown', 12, cx + 30, cy);
      ev('pointermove', 11, cx - 60, cy); ev('pointermove', 12, cx + 60, cy);
      ev('pointerup', 11, cx - 60, cy); ev('pointerup', 12, cx + 60, cy);
      await new Promise((done) => setTimeout(done, 400));
      return { zoom: document.querySelector('#zoom-level').textContent, walked: ws.px !== at[0] || ws.py !== at[1] || ws.path.length > 0 };
    });
    assert.deepEqual(pinch, { zoom: '200%', walked: false });
    await page.click('#zoom-level');
    await page.waitForFunction(() => document.querySelector('#zoom-level').textContent === '100%', null, { timeout: 3000 });
    const tapped = await sw(async () => {
      const c = document.querySelector('#view'), { ws, app } = window.__sw, W = app.world;
      for (const [dx, dy] of [[2, 0], [0, 2], [-2, 0], [0, -2], [2, 2], [-2, -2]]) {
        const x = ws.px + dx, y = ws.py + dy, k = W.tiles[y * W.w + x];
        if (!((k === 0 || k === 3) && !ws.roamers.some((q) => Math.abs(q.x - x) <= 1 && Math.abs(q.y - y) <= 1))) continue;
        const p = window.__sw.worldXY(x, y), r = c.getBoundingClientRect();
        const ev = (type) => c.dispatchEvent(new PointerEvent(type, { pointerId: 21, pointerType: 'touch', button: 0, clientX: p.x + r.left, clientY: p.y + r.top, bubbles: true }));
        ev('pointerdown');
        const before = ws.path.length;   // nothing yet: a finger acts when it lifts
        ev('pointerup');
        return { tx: x, ty: y, before };
      }
      return null;
    });
    assert.ok(tapped && tapped.before === 0, JSON.stringify(tapped));
    // px is the tile being walked to: wait until the player stands on it, or the view still slides under the next click
    await page.waitForFunction((g) => window.__sw.ws.px === g.tx && window.__sw.ws.py === g.ty && !window.__sw.ws.moving && window.__sw.ws.path.length === 0, tapped, { timeout: 5000 });
    // and back where the next step expects the player, clicked at the normal zoom
    const back = await sw((g) => { const p = window.__sw.worldXY(g.tx, g.ty); return { ...g, sx: p.x, sy: p.y }; }, home);
    await page.mouse.click(back.sx, back.sy);
    await page.waitForFunction((g) => window.__sw.ws.px === g.tx && window.__sw.ws.py === g.ty && window.__sw.ws.path.length === 0, back, { timeout: 5000 });
    await sleep(300);
  });
  await step('keyboard only: ten steps, each press moves one tile', async () => {
    const dirs = { ArrowRight: [1, -1], ArrowDown: [1, 1], ArrowUp: [-1, -1], ArrowLeft: [-1, 1] };
    const order = ['ArrowRight', 'ArrowDown', 'ArrowUp', 'ArrowLeft'];
    for (let i = 0; i < 10; i++) {
      const pick = await sw((o) => {
        const { ws, app } = window.__sw; const W = app.world;
        const dd = { ArrowRight: [1, -1], ArrowDown: [1, 1], ArrowUp: [-1, -1], ArrowLeft: [-1, 1] };
        for (const k of o) {
          const [dx, dy] = dd[k];
          const x = ws.px + dx, y = ws.py + dy;
          const t = W.tiles[y * W.w + x];
          if ((t === 0 || t === 3) && !ws.roamers.some((r) => r.x === x && r.y === y)) return k;
        }
        return null;
      }, order);
      assert.ok(pick, 'no free tile to step onto');
      const before = await sw(() => ({ x: window.__sw.ws.px, y: window.__sw.ws.py }));
      await page.keyboard.press(pick);
      await page.waitForFunction(() => !window.__sw.ws.moving, null, { timeout: 3000 });
      await sleep(40);
      const after = await sw(() => ({ x: window.__sw.ws.px, y: window.__sw.ws.py }));
      assert.deepEqual([after.x - before.x, after.y - before.y], dirs[pick], `press ${i + 1} (${pick}) did not move one tile`);
    }
  });
  let target;
  await step('the nearest level-1 lone monster; it alerts you within 2 tiles', async () => {
    target = await sw(() => {
      const { ws } = window.__sw;
      const r = ws.roamers.filter((q) => q.spawn.group.length === 1 && q.spawn.group[0].level === 1)
        .sort((a, b) => Math.abs(a.x - ws.px) + Math.abs(a.y - ws.py) - Math.abs(b.x - ws.px) - Math.abs(b.y - ws.py))[0];
      return r ? { id: r.spawn.id, kind: r.spawn.group[0].kind } : null;
    });
    assert.ok(target, 'no level-1 monster');
    await sw((id) => {
      window.__probe = { near: 0, falseAlert: 0, prevNear: false, stop: false };
      const f = () => {
        const { ws, app } = window.__sw;
        const r = ws.roamers.find((q) => q.spawn.id === id);
        if (r && app.mode === 'world') {
          const near = Math.max(Math.abs(r.x - ws.px), Math.abs(r.y - ws.py)) <= 2;
          if (near) { window.__probe.near++; if (window.__probe.prevNear && !r.alert) window.__probe.falseAlert++; }
          window.__probe.prevNear = near;
        }
        if (!window.__probe.stop) requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    }, target.id);
  });
  await step('clicking walks to the monster and the fight starts', async () => {
    await walkTo(roamerTarget(target.id), () => mode().then((m) => m !== 'world'), `monster ${target.id}`);
    assert.equal(await mode(), 'fight');
    const probe = await sw(() => { window.__probe.stop = true; return window.__probe; });
    assert.ok(probe.near > 0, 'the walk never came within 2 tiles of the monster');
    assert.equal(probe.falseAlert, 0, `monster within 2 tiles without alert in ${probe.falseAlert} frames`);
  });

  // ============================================================ 7
  startChapter('7 Learning the fight');
  await step('your turn: one row per unit, your row says attack', async () => {
    await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 30000 });
    const rows = await page.$$eval('#order .sb-row[data-id]', (els) => els.length);
    const units = await sw(() => window.__sw.fs.f.units.length);
    assert.equal(rows, units);
    assert.equal(await page.getAttribute('#order .sb-row.me', 'data-st'), 'attack');
  });
  await step('hovering a monster explains its weakness', async () => {
    const m = await sw(() => window.__sw.fs.f.units.find((u) => u.side === 1 && u.alive));
    const p = await sw(([x, y]) => window.__sw.fightXY(x, y), [m.x, m.y]);
    await page.mouse.move(p.x, p.y);
    await page.waitForFunction(() => /weak to/.test(document.querySelector('#finfo').textContent), null, { timeout: 5000 });
  });
  await step('F changes the animation speed (twice), then back to fast', async () => {
    const before = (await save()).animSpeed;
    await page.keyboard.press('f');
    await page.keyboard.press('f');
    assert.notEqual((await save()).animSpeed, before, 'F did not change the speed');
    for (let i = 0; i < 3 && (await save()).animSpeed !== 1; i++) await page.keyboard.press('f');
    assert.equal((await save()).animSpeed, 1);
  });
  await step('Space waits: one turn passes', async () => {
    await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 30000 });
    const before = await sw(() => window.__sw.fs.f.actions.length);
    await page.keyboard.press('Space');
    await page.waitForFunction((n) => window.__sw.fs.f.actions.length > n, before, { timeout: 5000 });
  });
  await step('the fight is finished; VICTORY, replay check, and the lesson is used in a real fight', async () => {
    await playFight();
    const text = await reportText();
    assert.match(text, /VICTORY/);
    assert.match(text, /Replay check ✓/);
    assert.match(text, /★ Used in a real fight:/);
  });
  await step('continue: one win; lesson 1 used; hard lesson shows a review', async () => {
    await page.locator('#report').getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForFunction(() => window.__sw.app.mode === 'world', null, { timeout: 10000 });
    const s = await save();
    assert.equal(s.wins, 1);
    assert.equal(s.lessons.hit.used, true);
    await page.waitForFunction(() => document.querySelector('#hint').textContent.includes('A short review is ready'), null, { timeout: 5000 });
    assert.match(await page.textContent('#btn-lessons'), /●/);
  });

  // ============================================================ 7b (review)
  startChapter('7b Review and the words');
  await step('review: L shows a different broken spell for lesson 1; the fix passes', async () => {
    await page.keyboard.press('l');
    await page.waitForSelector('#academy', { state: 'visible' });
    await page.click('#academy .ac-item[data-id="hit"]');
    await tab('review');
    const text = await sw(() => document.querySelector('#academy textarea.code').value);
    assert.notEqual(text, hitRepairStart, 'the review repeats the repair');
    const rv = [0, 1, 2].map((v) => LESSONS.find((l) => l.id === 'hit').repair(v)).find((t) => t.start === text);
    assert.ok(rv, 'the review text is not one of the lesson 1 variants');
    await setEditor(rv.solution, '#academy');
    await submitAcademy();
    assert.match(await page.textContent('#ac-feedback'), /Review passed\. \+15 xp/);
    const s = await save();
    assert.equal(s.lessons.hit.stage, 1);
    assert.equal(s.lessons.hit.reviewAt, s.fights + 3);
  });
  await step('close the Academy', async () => { await closeAll(); });

  for (const [id, n] of [['else', 4], ['sums', 5], ['budget', 6], ['staff', 7], ['charm', 8], ['fractions', 9]]) {
    await step(`write lesson ${n} (${id}) from its WRITE tab`, async () => {
      await page.keyboard.press('l');
      await page.waitForSelector('#academy', { state: 'visible' });
      await page.click(`#academy .ac-item[data-id="${id}"]`);
      await tab('write');
      const t = variantFor(id, 'write', await page.textContent('#ac-goal'));
      await setEditor(t.solution, '#academy');
      await submitAcademy();
      assert.match(await page.textContent('#ac-feedback'), new RegExp(`Lesson ${n} written`));
      if (id === 'fractions') assert.match(await page.textContent('#ac-feedback'), /New spell words unlocked: maxhp, abs, POISONED/);
      if (id === 'staff') {
        await btn('Load it into my staff', page.locator('#academy')).click();
        assert.ok((await save()).staffSrc.includes('spell pilot: staff'), 'staff not loaded');
      }
      await closeAll();
    });
  }
  await step('the spellbook has 26 locked words after lesson 9', async () => {
    await page.keyboard.press('b');
    await page.waitForSelector('#spellbook', { state: 'visible' });
    assert.equal(await page.locator('#spellbook .word.locked').count(), 26); // 21, and since 0.4.0 shield, def, level, summon, familiar
    await closeAll();
  });
  await step('lesson 12 cannot be opened before lesson 10 is written', async () => {
    await page.keyboard.press('l');
    await page.waitForSelector('#academy', { state: 'visible' });
    await page.click('#academy .ac-item[data-id="burst"]');
    await page.waitForSelector('#toasts .toast.bad', { timeout: 5000 });
    const sel = await sw(() => document.querySelector('#academy .ac-item.sel')?.getAttribute('data-id') ?? null);
    assert.notEqual(sel, 'burst');
    await closeAll();
  });

  // ============================================================ 8
  startChapter('8 Shop');
  await step('walk into the shop', async () => {
    await walkTo(tileTarget(5, 13), () => overlayOpen(), 'the shop (5,13)');
    await page.waitForSelector('#shop', { state: 'visible' });
  });
  await step('sell one hide: +5 coins, one hide less', async () => {
    const before = await save();
    await btn('Sell 1').click();
    const after = await save();
    assert.equal(after.coins - before.coins, 5);
    assert.equal(after.hides, before.hides - 1);
  });
  await step('an empty rune costs 80: Buy is disabled', async () => {
    assert.equal(await btn('Buy').isDisabled(), true);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  });

  // ============================================================ 9
  startChapter('9 Chest 1 for real');
  let xpBeforeChest = 0, coinsBeforeChest = 0;
  await step('walk to chest #1 and open it', async () => {
    const s = await save();
    xpBeforeChest = s.xp; coinsBeforeChest = s.coins;
    await walkTo(tileTarget(15, 17), () => overlayOpen(), 'chest #1 (15,17)');
    await page.waitForSelector('#chest', { state: 'visible' });
    assert.match(await page.textContent('#chest .banner'), /The Sorting Room/);
  });
  await step('a wrong answer keeps the lock shut and explains why', async () => {
    await page.locator('#chest .chg[data-id="S1.p1.v20"]').click();
    await page.locator('#try-lock').click();
    const res = await page.textContent('#chest-result');
    assert.match(res, /The lock stays shut/);
    assert.match(res, /C can hear A/);
    await page.waitForFunction(() => document.querySelectorAll('.netlog .logline').length > 0, null, { timeout: 10000 });
  });
  await step('the playback steps through frames', async () => {
    await btn('Step').click();
    await btn('Step').click();
  });
  await step('the right answer opens the chest', async () => {
    await btn('Clear').click();
    await page.locator('#chest .chg[data-id="S1.p2.v10"]').click();
    await page.locator('#try-lock').click();
    const res = await page.textContent('#chest-result');
    assert.match(res, /THE CHEST OPENS/);
    assert.match(await page.textContent('#solver-proof'), /12 picks tried/);
  });
  await step('rate it (4 difficulty, 5 fun) and close', async () => {
    await page.locator('#chest .rate >> nth=0 >> .star >> nth=3').click();
    await page.locator('#chest .rate >> nth=1 >> .star >> nth=4').click();
    await btn('Done').click();
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
    const s = await save();
    const c = s.chests['1'];
    assert.equal(c.solved, true);
    assert.equal(c.tries, 2);
    assert.equal(c.diff, 4);
    assert.equal(c.fun, 5);
    assert.ok(c.seconds >= 0);
    assert.equal(s.xp - xpBeforeChest, 50);
    assert.equal(s.coins - coinsBeforeChest, 30);
  });

  // ============================================================ 10
  startChapter('10 Fleeing and losing');
  await step('flee a zone-2 pack of three', async () => {
    await shortcut('app.go.startFight(spawn) on a zone-2 pack of 3', () => {
      const { app } = window.__sw;
      const sp = app.world.spawns.find((s) => s.zone === 2 && s.group.length === 3);
      app.go.startFight(sp);
    });
    await page.waitForFunction(() => window.__sw.app.mode === 'fight', null, { timeout: 5000 });
    await fleeFight();
    assert.match(await reportText(), /ESCAPED/);
    await page.locator('#report').getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForFunction(() => window.__sw.app.mode === 'world', null, { timeout: 10000 });
  });
  await step('the boss: at faster speed, wait every turn until DEFEATED', async () => {
    await shortcut('app.go.startFight(spawn) on the boss', () => {
      const { app } = window.__sw;
      app.go.startFight(app.world.spawns.find((s) => s.boss));
    });
    await page.waitForFunction(() => window.__sw.app.mode === 'fight', null, { timeout: 5000 });
    await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 30000 });
    for (let i = 0; i < 3 && (await save()).animSpeed !== 2; i++) await page.keyboard.press('f');
    assert.equal((await save()).animSpeed, 2, 'speed did not reach faster');
    for (let turn = 0; turn < 200; turn++) {
      await page.waitForFunction(() => window.__sw.inputReady() || !!document.querySelector('#report'), null, { timeout: 90000 });
      if (await page.$('#report')) break;
      await page.keyboard.press('Space');
      await sleep(40);
    }
    await page.waitForSelector('#report', { state: 'visible', timeout: 20000 });
    assert.match(await reportText(), /DEFEATED/);
  });
  await step('after defeat: back at the start tile, in Haven', async () => {
    await page.locator('#report').getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForFunction(() => window.__sw.app.mode === 'world', null, { timeout: 10000 });
    const r = await sw(() => ({ x: window.__sw.ws.px, y: window.__sw.ws.py, zone: window.__sw.ws.zone }));
    assert.deepEqual(r, { x: 7, y: 17, zone: 0 });
  });

  // ============================================================ 11
  startChapter('11 Reload');
  await step('reload and continue: wins and chest 1 are kept', async () => {
    await page.reload();
    await page.waitForSelector('#title', { state: 'visible' });
    await page.getByRole('button', { name: /Continue — level/ }).click();
    await page.waitForFunction(() => window.__sw.app.mode === 'world', null, { timeout: 10000 });
    const s = await save();
    assert.equal(s.wins, 1);
    assert.equal(s.chests['1'].solved, true);
  });

  // ============================================================ 12
  startChapter('12 Testing game and coded equipment');
  await step('menu: save and go to the title, then the testing game', async () => {
    await closeAll();
    await btn('Menu').click();
    await btn('Save and go to the title screen').click();
    await page.waitForSelector('#title', { state: 'visible' });
    await page.getByRole('button', { name: /^Testing game/ }).click();
    await page.waitForFunction(() => window.__sw.app.mode === 'world' && window.__sw.app.save.testing, null, { timeout: 10000 });
    assert.equal((await save()).level, 12);
  });
  await step('every word unlocked in the spellbook', async () => {
    await page.keyboard.press('b');
    await page.waitForSelector('#spellbook', { state: 'visible' });
    assert.equal(await page.locator('#spellbook .word.locked').count(), 0);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  });
  await step('enchant every rune spell in the forge (8)', async () => {
    await walkToForge();
    await page.waitForSelector('#runes', { state: 'visible' });
    const offered = await page.locator('#runes .cards >> nth=0 >> .card').count();
    assert.equal(offered, 8, `forge offers ${offered} spells`);
    for (let i = 0; i < 8; i++) {
      await page.locator(`#runes .cards >> nth=0 >> .card >> nth=${i}`).getByRole('button', { name: 'Enchant', exact: true }).click();
    }
    assert.equal((await save()).stacks.length, 8);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  });
  await step('coded equipment from the pack; wrong charm is refused', async () => {
    await shortcut('giveItem(4242) puts one locked piece of equipment in the pack', () => window.__sw.giveItem(4242));
    await page.keyboard.press('c');
    await page.waitForSelector('#character', { state: 'visible' });
    await page.getByRole('button', { name: 'Write its charm', exact: true }).click();
    await page.waitForSelector('#charm', { state: 'visible' });
    const ta = page.locator('#charm textarea.code');
    await ta.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('spell c: charm {\n  give 12345\n}');
    await btn('Check the charm', page.locator('#charm')).click();
    assert.match(await page.textContent('#charm .test-result'), /Wrong for/);
  });
  let visibleRows = [];
  let nin = 1;
  await step('read the charm table from the panel', async () => {
    const t = await sw(() => {
      const trs = [...document.querySelectorAll('#charm .charm-table tr')];
      const heads = [...trs[0].querySelectorAll('th')].map((x) => x.textContent);
      const rows = trs.slice(1).map((tr) => {
        const tds = [...tr.querySelectorAll('td')];
        return { inp: tds.slice(0, -1).map((td) => Number(td.textContent)), out: Number(tds[tds.length - 1].textContent) };
      });
      return { heads, rows };
    });
    nin = t.heads.filter((h) => h.startsWith('input(')).length;
    visibleRows = t.rows.map((r) => ({ inp: r.inp.slice(0, nin), out: r.out }));
    assert.ok(visibleRows.length >= 3, 'table has ' + visibleRows.length + ' rows');
  });
  await step('copying the table is refused (hidden rows)', async () => {
    const lines = visibleRows.map((r) => `  if ${r.inp.map((v, i) => `input(${i + 1}) == ${v}`).join(' and ')} { give ${r.out} }`);
    const src = `spell c: charm {\n${lines.join('\n')}\n  give 0\n}`;
    const ta = page.locator('#charm textarea.code');
    await ta.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(src);
    await btn('Check the charm', page.locator('#charm')).click();
    const bad = await page.textContent('#charm .test-result .res.bad');
    assert.ok(/hidden row|Wrong for/.test(bad), bad);
    assert.equal((await save()).items.some((i) => i.worn), false);
  });
  let candidates = [];
  await step('work out the rule from the visible rows, then type it', async () => {
    candidates = [];
    for (const t of TEMPLATES) for (let k = t.kLo; k <= t.kHi; k++) {
      const src = `spell c: charm {\n  ${t.make(k)}\n}`;
      const b = build(src);
      if (!b.ok || !b.program || b.program.type !== 'charm') continue;
      const good = visibleRows.every((r) => {
        const res = run(b.program, { budget: CHARM_BUDGET, self: 0, targets: [], host: NULL_HOST, inputs: r.inp });
        return res.ok && res.give === r.out;
      });
      if (good) candidates.push(src);
    }
    assert.ok(candidates.length > 0, 'no template fits the visible rows');
    let solved = false;
    let tries = 0;
    for (const src of candidates.slice(0, 25)) {
      tries++;
      const ta = page.locator('#charm textarea.code');
      await ta.click();
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.type(src);
      await btn('Check the charm', page.locator('#charm')).click();
      await sleep(120);
      if (await page.locator('#charm .test-result .res.good').count()) { solved = true; break; }
    }
    shortcutLog.push(`note: charm candidates fitting the visible rows: ${candidates.length}; typed ${tries}`);
    assert.ok(solved, 'no candidate was accepted');
    assert.match(await page.textContent('#charm .test-result .res.good'), /Solved/);
  });
  await step('the item is worn', async () => {
    assert.ok((await save()).items.some((i) => i.worn === true));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
    await page.keyboard.press('c');
    await page.waitForSelector('#character', { state: 'visible' });
    assert.ok(await page.locator('#character .card.on').count() > 0);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  });

  // ============================================================ 13
  startChapter('13 Every rune type');
  const TYPES7 = ['strike', 'bolt', 'beam', 'burst', 'field', 'curse', 'bind'];
  const BELT6 = ['strike', 'bolt', 'beam', 'burst', 'field', 'curse'];
  const ORDER8 = ['field', 'burst', 'beam', 'curse', 'bolt', 'strike', 'bind', 'staff'];
  const castSeen = new Set();
  await step('belt: one stack of each of six types (bind waits for a swap)', async () => {
    await page.keyboard.press('r');
    await page.waitForSelector('#runes', { state: 'visible' });
    const s = await save();
    const want = new Set(BELT6.map((t) => s.stacks.find((x) => x.type === t)?.id).filter((x) => x !== undefined));
    assert.equal(want.size, 6, 'missing stacks for some type');
    const stacksCards = () => page.locator('#runes .cards >> nth=1 >> .card');
    for (let i = 0; i < s.stacks.length; i++) {
      const now = await save();
      if (now.belt.includes(now.stacks[i].id) && !want.has(now.stacks[i].id)) await stacksCards().nth(i).getByRole('button', { name: 'Take off belt', exact: true }).click();
    }
    for (let i = 0; i < s.stacks.length; i++) {
      const now = await save();
      if (want.has(now.stacks[i].id) && !now.belt.includes(now.stacks[i].id)) await stacksCards().nth(i).getByRole('button', { name: 'Put on belt', exact: true }).click();
    }
    const after = await save();
    assert.deepEqual(after.belt.map((id) => after.stacks.find((x) => x.id === id)?.type).sort(), [...BELT6].sort());
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  });

  /** The cast the player makes this turn: the first type still needed that reaches something (moving first if needed). */
  function chooseCast(f, need) {
    const pl = f.units[0];
    const foes = f.units.filter((u) => u.side === 1 && u.alive);
    if (!pl.alive || foes.length === 0) return null;
    const spots = [{ x: pl.x, y: pl.y }, ...legalMoves(f)];
    for (const type of need) {
      let slot = -1;
      if (type === 'staff') {
        if (!f.staff || pl.mana < staffManaNeed(f.setup.player.staffTier)) continue;
      } else {
        slot = f.runes.findIndex((r) => r.type === type && r.prog && r.count > 0);
        if (slot < 0) continue;
      }
      for (const sp of spots) {
        const cand = foes.filter((foe) => targetsFrom(f, pl, sp.x, sp.y, type, foe.x, foe.y).length > 0)
          .sort((a, b) => (a.hp * 4 <= a.maxhp ? 0 : 1) - (b.hp * 4 <= b.maxhp ? 0 : 1));
        if (cand.length === 0) continue;
        const foe = cand[0];
        const moved = sp.x !== pl.x || sp.y !== pl.y;
        const a = type === 'staff' ? { k: 'staff', tx: foe.x, ty: foe.y } : { k: 'rune', slot, tx: foe.x, ty: foe.y };
        if (moved) { a.mx = sp.x; a.my = sp.y; }
        return a;
      }
    }
    return null;
  }

  /** Nothing reaches yet: step one tile closer to the nearest monster and wait. */
  function approach(f) {
    const pl = f.units[0];
    const foes = f.units.filter((u) => u.side === 1 && u.alive);
    if (foes.length === 0) return { k: 'wait' };
    const near = (x, y) => Math.min(...foes.map((u) => cheb(x, y, u.x, u.y)));
    const best = legalMoves(f).sort((a, b) => near(a.x, a.y) - near(b.x, b.y))[0];
    if (best && near(best.x, best.y) < near(pl.x, pl.y)) return { k: 'wait', mx: best.x, my: best.y };
    return { k: 'wait' };
  }

  async function performAction(a) {
    const xy = (x, y) => sw(([px, py]) => window.__sw.fightXY(px, py), [x, y]);
    if (a.mx !== undefined) {
      const p = await xy(a.mx, a.my);
      await page.mouse.click(p.x, p.y);
      await sleep(80);
    }
    if (a.k === 'rune') await page.keyboard.press(String(a.slot + 1));
    else if (a.k === 'staff') await page.keyboard.press('0');
    if (a.k === 'wait') { await page.keyboard.press('Space'); return; }
    const p = await xy(a.tx, a.ty);
    await page.mouse.move(p.x, p.y);
    await page.mouse.click(p.x, p.y);
  }

  /** One fight on a zone-4 pack. Each turn: the next type not yet cast; when all are cast, the bot finishes. */
  async function runFight(label) {
    await closeAll();
    await shortcut('app.go.startFight(spawn) on a zone-4 pack of 3+', () => {
      const { app } = window.__sw;
      app.go.startFight(app.world.spawns.find((s) => s.zone === 4 && s.group.length >= 3 && !s.boss));
    });
    await page.waitForFunction(() => window.__sw.app.mode === 'fight', null, { timeout: 5000 });
    await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 30000 });
    for (let i = 0; i < 3 && (await save()).animSpeed !== 1; i++) await page.keyboard.press('f');
    let stuck = 0, lastLen = -1, turns = 0;
    for (let turn = 0; turn < 200; turn++) {
      await page.waitForFunction(() => window.__sw.inputReady() || !!document.querySelector('#report'), null, { timeout: 90000 });
      if (await page.$('#report')) break;
      // a stalemate (no reachable target, nothing moves): flee with the real button after 60 turns
      if (turn === 60) { await fleeFight(); shortcutLog.push(label + ': fled after 60 turns (stalemate)'); break; }
      turns++;
      const st = await sw(() => ({
        setup: JSON.parse(JSON.stringify(window.__sw.fs.f.setup)),
        actions: JSON.parse(JSON.stringify(window.__sw.fs.f.actions)),
      }));
      if (st.actions.length === lastLen) stuck++; else stuck = 0;
      lastLen = st.actions.length;
      const f = replay(st.setup, st.actions);
      const need = ORDER8.filter((t) => !castSeen.has(t));
      let a;
      // after 40 turns the bot finishes the fight (a fight that stalls is not what this chapter tests)
      if (stuck >= 2 || turn >= 40 || need.length === 0) a = botAction(f);
      else a = chooseCast(f, need) ?? approach(f);
      await performAction(a);
      await sleep(80);
      const seen = await fightCastTypes();
      for (const c of seen) castSeen.add(c);
    }
    await page.waitForSelector('#report', { state: 'visible', timeout: 60000 });
    for (const c of await fightCastTypes()) castSeen.add(c);
    const text = await reportText();
    assert.match(text, /Replay check ✓/, label + ': replay check');
    shortcutLog.push(`note: ${label} lasted ${turns} player turns; report ${/VICTORY/.test(text) ? 'VICTORY' : /DEFEATED/.test(text) ? 'DEFEATED' : 'ESCAPED'}; cast types so far: ${[...castSeen].join(', ')}`);
    await page.locator('#report').getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForFunction(() => window.__sw.app.mode === 'world', null, { timeout: 10000 });
  }

  /** Puts a stack of a type not yet cast on the belt, in place of one already cast. */
  async function swapForMissing() {
    await page.keyboard.press('r');
    await page.waitForSelector('#runes', { state: 'visible' });
    const s = await save();
    const onBelt = (t) => s.belt.some((id) => s.stacks.find((x) => x.id === id)?.type === t);
    // a type not cast yet whose stack is not on the belt (strike may still be on it: then no swap is needed)
    const missing = TYPES7.find((t) => !castSeen.has(t) && !onBelt(t) && s.stacks.some((x) => x.type === t));
    if (!missing) { await page.keyboard.press('Escape'); await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 }); return false; }
    const incoming = s.stacks.findIndex((x) => x.type === missing);
    const outgoing = s.stacks.findIndex((x) => s.belt.includes(x.id) && castSeen.has(x.type));
    assert.ok(incoming >= 0 && outgoing >= 0, 'no stack to swap for ' + missing);
    await page.locator('#runes .cards >> nth=1 >> .card').nth(outgoing).getByRole('button', { name: 'Take off belt', exact: true }).click();
    await page.locator('#runes .cards >> nth=1 >> .card').nth(incoming).getByRole('button', { name: 'Put on belt', exact: true }).click();
    const after = await save();
    assert.ok(after.belt.some((id) => after.stacks.find((x) => x.id === id)?.type === missing), missing + ' is not on the belt');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
    shortcutLog.push('note: belt swap before this fight: ' + missing + ' on, a cast type off');
    return true;
  }

  await step('fight 1 (zone 4 pack of 3+): types cast in order, Replay check', async () => {
    await runFight('fight 1');
  });
  for (let k = 2; k <= 4; k++) {
    await step(`fight ${k}: swap a stack for a missing type, then fight (skipped if all cast)`, async () => {
      if (TYPES7.every((t) => castSeen.has(t))) return;
      await swapForMissing();
      await runFight(`fight ${k}`);
    });
  }
  await step('every rune type and the staff were cast across the fights', async () => {
    const missing = [...TYPES7, 'staff'].filter((t) => !castSeen.has(t));
    assert.deepEqual(missing, [], 'never cast: ' + missing.join(', '));
  });

  // ============================================================ 14
  startChapter('14 All ten chests');
  await step('chest 1 in the testing save (same save as the others, so the count is ten)', async () => {
    await closeAll();
    await shortcut('app.go.chest(1)', () => window.__sw.app.go.chest(1));
    await page.waitForSelector('#chest', { state: 'visible' });
    for (const id of CHESTS.find((c) => c.n === 1).answer) await page.locator(`#chest .chg[data-id="${id}"]`).click();
    await page.locator('#try-lock').click();
    await page.waitForFunction(() => document.querySelector('#chest-result')?.textContent.includes('THE CHEST OPENS'), null, { timeout: 30000 });
    await btn('Done').click();
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  });
  await step('chest 2: a lone stp on does not stop the storm', async () => {
    await closeAll();
    await shortcut('app.go.chest(2)', () => window.__sw.app.go.chest(2));
    await page.waitForSelector('#chest', { state: 'visible' });
    await page.locator('#chest .chg[data-id="S2.stpon"]').click();
    await page.locator('#try-lock').click();
    assert.match(await page.textContent('#chest-result'), /broadcast storm/);
    await btn('Clear').click();
  });
  for (let n = 2; n <= 10; n++) {
    await step(`chest ${n} opens with its answer`, async () => {
      const p = CHESTS.find((c) => c.n === n);
      if (n !== 2) {
        await closeAll();
        await shortcut(`app.go.chest(${n})`, (k) => window.__sw.app.go.chest(k), n);
        await page.waitForSelector('#chest', { state: 'visible' });
      }
      for (const id of p.answer) await page.locator(`#chest .chg[data-id="${id}"]`).click();
      await page.locator('#try-lock').click();
      await page.waitForFunction(() => document.querySelector('#chest-result')?.textContent.includes('THE CHEST OPENS'), null, { timeout: 30000 });
      await btn('Done').click();
      await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
    });
  }
  await step('all ten chests are solved in the save', async () => {
    const s = await save();
    // the testing game has its own save; the real game only has chests 1 to 10 when it is played
    const solved = Object.values(s.chests).filter((c) => c.solved).length;
    assert.equal(solved, 10, `solved chests in the testing save: ${solved}`);
  });

  // ============================================================ 15
  startChapter('15 Window sizes');
  const SIZES = [[390, 780], [768, 1024], [1024, 640], [1280, 800], [1920, 1080], [2560, 1300]];
  const boxCheck = (sel) => sw((s) => {
    const els = [...document.querySelectorAll(s)];
    const bad = els.map((e) => ({ r: e.getBoundingClientRect(), id: e.textContent?.slice(0, 20) }))
      .filter(({ r }) => r.width === 0 || r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1);
    return { n: els.length, bad: bad.map((b) => `${b.id} ${Math.round(b.r.left)},${Math.round(b.r.top)}–${Math.round(b.r.right)},${Math.round(b.r.bottom)}`) };
  }, sel);
  const noOverflow = () => sw(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  for (const [w, h] of SIZES) {
    await step(`${w}x${h}: the world HUD buttons fit`, async () => {
      await closeAll();
      await page.setViewportSize({ width: w, height: h });
      await sleep(300);
      assert.equal(await noOverflow(), true, 'page scrolls sideways');
      const r = await boxCheck('#hud-buttons .btn');
      assert.ok(r.n > 0 && r.bad.length === 0, `buttons outside: ${r.bad.join('; ')}`);
    });
    await step(`${w}x${h}: a fight fits (belt and vitals), then flee`, async () => {
      await shortcut('app.go.startFight(spawn) on a zone-1 monster', () => {
        const { app } = window.__sw;
        app.go.startFight(app.world.spawns.find((s) => s.zone === 1));
      });
      await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 30000 });
      assert.equal(await noOverflow(), true, 'page scrolls sideways');
      const belt = await boxCheck('#belt .slot');
      assert.ok(belt.bad.length === 0, `belt slots outside: ${belt.bad.join('; ')}`);
      const vit = await boxCheck('#vitals');
      assert.ok(vit.bad.length === 0, `vitals outside: ${vit.bad.join('; ')}`);
      await fleeFight();
      await page.locator('#report').getByRole('button', { name: 'Continue', exact: true }).click();
      await page.waitForFunction(() => window.__sw.app.mode === 'world', null, { timeout: 10000 });
    });
    await step(`${w}x${h}: the spellbook fits`, async () => {
      await page.keyboard.press('b');
      await page.waitForSelector('#spellbook', { state: 'visible' });
      assert.equal(await noOverflow(), true, 'page scrolls sideways');
      const r = await boxCheck('#spellbook');
      assert.ok(r.bad.length === 0, `spellbook box outside: ${r.bad.join('; ')}`);
      await closeAll();
    });
    await step(`${w}x${h}: chest 1 is open and Try the lock can be reached`, async () => {
      await shortcut('app.go.chest(1)', () => window.__sw.app.go.chest(1));
      await page.waitForSelector('#chest', { state: 'visible' });
      assert.equal(await noOverflow(), true, 'page scrolls sideways');
      await page.locator('#try-lock').scrollIntoViewIfNeeded();
      const r = await boxCheck('#try-lock');
      assert.ok(r.n === 1 && r.bad.length === 0, `try-lock outside: ${r.bad.join('; ')}`);
      await closeAll();
    });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await sleep(300);

  // ============================================================ 16
  startChapter('16 Speed and smoothness (1280x800)');
  await step('walking: at least 30 frames a second', async () => {
    await closeAll();
    // Walk inside Haven, where monsters never go: on the free diagonal x + y = 24 through the start tile, (3,21)…(12,12),
    // turning round before either end. Holding ArrowRight from wherever chapter 15 left you could walk into a roaming
    // monster: the frames counted were then a fight's, and the spellbook steps after this one failed (SP-02).
    await walkTo(tileTarget(7, 17), () => sw(() => { const { ws } = window.__sw; return ws.px === 7 && ws.py === 17 && !ws.moving && ws.path.length === 0; }), 'the start tile (7,17)');
    let key = 'ArrowRight', over = false;
    await page.keyboard.down(key);
    const measured = page.evaluate(() => new Promise((res) => {
      const { app, ws } = window.__sw;
      const overlay = document.querySelector('#overlay');
      let n = 0, away = 0; const steps0 = ws.steps; const t0 = performance.now();
      const f = () => {
        n++;
        if (app.mode !== 'world' || !overlay.hidden) away++;
        if (performance.now() - t0 < 2000) requestAnimationFrame(f);
        else res({ fps: n / ((performance.now() - t0) / 1000), away, steps: ws.steps - steps0 });
      };
      requestAnimationFrame(f);
    })).finally(() => { over = true; });
    measured.catch(() => {});   // awaited below
    while (!over) {
      const x = await sw(() => window.__sw.ws.px);
      const want = x >= 10 ? 'ArrowLeft' : x <= 5 ? 'ArrowRight' : key;
      if (want !== key) { await page.keyboard.up(key); key = want; await page.keyboard.down(key); }
      await sleep(50);
    }
    await page.keyboard.up(key);
    const r = await measured;
    fps = r.fps;
    shortcutLog.push(`note: walking frames counted over ${r.steps} tiles in Haven`);
    await sleep(300);
    assert.equal(r.away, 0, `${r.away} of the frames counted were not the world (a fight or a panel)`);
    assert.ok(r.steps >= 4, `only ${r.steps} tiles walked while the frames were counted`);
    // a hosted CI runner draws in software and is slower than a real machine: it may set SW_MIN_FPS lower
    const minFps = Number(process.env.SW_MIN_FPS ?? 30);
    assert.ok(fps >= minFps, `${fps.toFixed(1)} fps (need ${minFps})`);
  });
  await step('B opens the spellbook in under 300 ms', async () => {
    // two seconds of walking may have ended in a monster or a doorway: this step times the spellbook, so it starts from the open world
    if ((await mode()) !== 'world' || (await overlayOpen())) await recover();
    const t0 = Date.now();
    await page.keyboard.press('b');
    await page.waitForSelector('#spellbook', { state: 'visible', timeout: 5000 });
    bMs = Date.now() - t0;
    assert.ok(bMs < 300, `${bMs} ms`);
  });
  await step('typing 30 characters updates the status in under 1.5 s', async () => {
    await btn('+ New spell').click();
    const text = 'spell q: bolt {\n  hit(FIRE, 4)\n}';
    const ta = page.locator('#spellbook textarea.code');
    await ta.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');
    const t0 = Date.now();
    await page.keyboard.type(text);
    await page.waitForFunction(() => /This spell is fine/.test(document.querySelector('#spell-status')?.textContent ?? ''), null, { timeout: 5000 });
    typeMs = Date.now() - t0;
    shortcutLog.push(`note: typed ${text.length} characters`);
    assert.ok(typeMs < 1500, `${typeMs} ms`);
  });
  await step('the editor indents what you type, the compute shows live, and the spell can be stepped through', async () => {
    const ta = page.locator('#spellbook textarea.code');
    await ta.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');
    // typed with no spaces at all: Enter after { indents, } on its own line steps back out
    await page.keyboard.type('spell r: bolt {\nlet p = 4\nhit(FIRE, p)\n}');
    assert.equal(await ta.inputValue(), 'spell r: bolt {\n  let p = 4\n  hit(FIRE, p)\n}');
    await page.waitForFunction(() => /Compute on the dummy: \d+ \/ 200/.test(document.querySelector('#compute-preview')?.textContent ?? ''), null, { timeout: 5000 });
    await btn('Step through').click();
    await page.waitForSelector('.dbg');
    assert.match(await page.textContent('.dbg'), /Step 1 of \d+ · line 2/);
    await btn('line ▶').click();
    assert.match(await page.textContent('.dbg'), /line 3/);
    assert.match(await page.textContent('.dbg-vars'), /p\s*4/);
    await btn('⏭').click();
    assert.match(await page.textContent('.dbg'), /Done: 1 effect/);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  });

  // ============================================================ 17
  startChapter('17 A damaged save');
  await step('a broken save shows the title and no page error', async () => {
    const before = pageErrors.length;
    await page.evaluate(() => localStorage.setItem('spellwire.save.v1', '{broken'));
    await page.reload();
    await page.waitForSelector('#title', { state: 'visible' });
    assert.ok(await btn('New game').isVisible(), 'New game is not shown');
    await sleep(300);
    assert.equal(pageErrors.length, before, 'page errors: ' + pageErrors.slice(before).join(' | '));
  });
} catch (e) {
  console.error('journey stopped:', e);
}

// ---------------------------------------------------------------- finish
const errorsAtEnd = [...pageErrors];
const allSteps = chapters.flatMap((c) => c.steps);
const failed = allSteps.filter((s) => !s.ok);
const total = Date.now() - T0;
let finalFail = null;
if (errorsAtEnd.length) finalFail = `${errorsAtEnd.length} page/console error(s)`;
if (finalFail) console.log(`FAIL final: ${finalFail}`);
else console.log('ok   final: no page or console errors');

await page.screenshot({ path: join(OUT, 'zz-final.png') }).catch(() => {});
const videoFile = await page.video()?.path().catch(() => null);
await ctx.close();
await browser.close();
server.kill();

const videoName = videoFile ? basename(videoFile) : null;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Spellwire journey</title>
<style>
body{background:#0b0e16;color:#e8eefc;font-family:ui-sans-serif,system-ui,sans-serif;margin:24px}
h1{color:#ffd65a}h2{color:#ffd65a;margin-top:32px;border-bottom:1px solid #2a3350;padding-bottom:4px}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #1d2438;padding:6px 8px;vertical-align:top;text-align:left}
.ok{color:#8dff7a}.fail{color:#ff6b8a;font-weight:700}.mute{color:#8a94b3;font-size:12px}
img{width:320px;border:1px solid #2a3350;border-radius:4px}
</style></head><body>
<h1>Spellwire journey</h1>
<p>${allSteps.length} steps · ${allSteps.length - failed.length} ok · ${failed.length} failed · ${(total / 1000).toFixed(1)} s · ${finalFail ? 'page errors: ' + esc(finalFail) : 'no page or console errors'}</p>
${videoName ? `<p>Video: <a href="video/${esc(videoName)}">video/${esc(videoName)}</a></p>` : '<p>No video file was written.</p>'}
${chapters.map((c) => `<h2>${esc(c.title)}</h2><table><tr><th>step</th><th>result</th><th>time</th><th>details</th><th>screenshot</th></tr>
${c.steps.map((s) => `<tr><td>${s.n} ${esc(s.name)}</td><td class="${s.ok ? 'ok' : 'fail'}">${s.ok ? 'PASS' : 'FAIL'}</td><td>${s.ms} ms</td>
<td>${s.ok ? '' : esc(s.reason)}${s.shortcuts.length ? `<div class="mute">${s.shortcuts.map(esc).join('<br>')}</div>` : ''}</td>
<td>${s.shot ? `<a href="${esc(s.shot)}"><img src="${esc(s.shot)}" alt="${esc(s.name)}"></a>` : ''}</td></tr>`).join('\n')}
</table>`).join('\n')}
<h2>Shortcuts and notes</h2><div class="mute">${shortcutLog.map(esc).join('<br>') || 'none'}</div>
</body></html>`;
writeFileSync(join(OUT, 'index.html'), html);

console.log(`\n${allSteps.length - failed.length}/${allSteps.length} steps ok, ${(total / 1000).toFixed(1)} s total`);
console.log(`numbers: walking ${fps.toFixed(1)} fps · B to spellbook ${bMs} ms · typing 30 chars ${typeMs} ms`);
console.log(`report: ${join(OUT, 'index.html')}`);
if (shortcutLog.length) console.log('shortcuts and notes:\n  ' + shortcutLog.join('\n  '));
process.exitCode = failed.length || finalFail ? 1 : 0;
