// The AI wizard: a wizard that plays Spellwire on its own, made to be streamed. Unless --show-ai is given, nothing on
// the stage or the prompter says that a model is playing: that is the streamer's to tell or not.
// A local model (Ollama) writes the spells. This script is only its hands: real clicks and key presses in the real game,
// the way tests/e2e/journey.mjs plays it. Nothing leaves this computer, and no cloud model is asked anything.
// With no model running (or --no-llm) the wizard reads its spells from the textbook, so the show still goes on.
//
// Run: npm run ai -- --minutes 60        More in tools/ai-wizard/README.md
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cheatSheet, question, repairQuestion, extractSpell, uniqueName, textbookSpell, plainSpell, looksFine, packName, describeFoes, foeLines, mainColor } from './brain.ts';
import { makeLlm, hasModel } from './ollama.mjs';
import { openCompanion } from './companion.mjs';
import { MULTI_TYPES, COLORS } from '../../src/core/lang/words.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// ---------------------------------------------------------------- settings
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback; };
if (flag('help')) {
  console.log('npm run ai -- [--minutes 60] [--model qwen2.5-coder:14b] [--ollama http://127.0.0.1:11434] [--no-llm]\n'
    + '               [--size 1600x900] [--panel 420] [--pace 1] [--speed normal|fast|faster] [--tier 2] [--port 4790]\n'
    + '               [--chat <link to your live stream>] [--voice <how-I-talk.md>] [--voice-model <model>] [--streamer "Uncle Rat"]\n'
    + '               [--notes <your-points.md>] [--twitch-token-file <file>] [--show-ai] [--premium] [--think-seconds 150]\n'
    + '               [--prompter-at 1700,40] [--prompter-size 940x680] [--no-prompter] [--rehearse]\n'
    + '               [--close-at-end] [--headless [--prompter]] [--shots <folder>]');
  process.exit(0);
}
const MINUTES = Number(opt('minutes', '60'));
const MODEL = opt('model', 'qwen2.5-coder:14b');
const OLLAMA = String(opt('ollama', process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434')).replace(/\/$/, '');
const [W, H] = String(opt('size', '1600x900')).split('x').map(Number);
const PANEL = Number(opt('panel', '420'));
const PACE = Number(opt('pace', '1'));                       // 1: made to be watched; smaller: faster, for trying it out
const SPEED = Math.max(0, ['normal', 'fast', 'faster'].indexOf(opt('speed', 'normal')));
const PORT = Number(opt('port', '4790'));
const HEADLESS = flag('headless');
const SHOTS = opt('shots', '');
const VOICE_MODEL = opt('voice-model', MODEL);
const THINK_MS = Math.max(20, Number(opt('think-seconds', '150'))) * 1000;   // an answer that takes longer is not waited for: textbook this round
const SHOW_AI = flag('show-ai');                             // off: nothing on the stage or the prompter says a model is playing
const ADDRESS = opt('cta', 'spellwire.hackxpert.com');
const WHO = SHOW_AI ? 'The AI wizard' : 'The wizard';
const PROMPTER = !flag('no-prompter') && (!HEADLESS || flag('prompter'));
const PROMPTER_AT = String(opt('prompter-at', `${60 + W},40`)).split(',').map(Number);
const PROMPTER_SIZE = String(opt('prompter-size', '940x680')).split('x').map(Number);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const STAGE = `${ORIGIN}/tools/ai-wizard/stage.html?panel=${PANEL}`;
if (!(MINUTES > 0) || !(W >= 900) || !(H >= 600) || !(PACE > 0)) { console.error('Check --minutes, --size (at least 900x600) and --pace.'); process.exit(2); }
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const T0 = Date.now();
const END = T0 + MINUTES * 60000;
const stamp = () => { const s = Math.floor((Date.now() - T0) / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const say = (text) => console.log(`[${stamp()}] ${text}`);

// ---------------------------------------------------------------- the local model
let useModel = !flag('no-llm');

const llm = makeLlm(OLLAMA);

// ---------------------------------------------------------------- the game in a browser
const server = spawn(process.execPath, [join(ROOT, 'serve.mjs'), String(PORT)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 600));

let browser = null, ctx, page, profile = '';
if (HEADLESS) {
  browser = await chromium.launch();
  ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page = await ctx.newPage();
  await page.goto(STAGE);
} else {
  // an app window: no address bar and no tabs, so the window itself is the scene to capture
  profile = mkdtempSync(join(tmpdir(), 'spellwire-ai-wizard-'));
  ctx = await chromium.launchPersistentContext(profile, { headless: false, viewport: null, args: [`--app=${STAGE}`, `--window-size=${W},${H}`, '--window-position=40,40'] });
  page = ctx.pages()[0] ?? await ctx.newPage();
  if (!page.url().startsWith(ORIGIN)) await page.goto(STAGE);
}
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));

let closing = false;
let prompter = { happened() {}, spell() {}, pretendChat() {}, close: async () => {}, page: null };   // the real one opens when the show starts
async function shutdown(code) {
  if (closing) return;
  closing = true;
  await prompter.close().catch(() => {});
  await ctx.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  server.kill();
  if (profile) rmSync(profile, { recursive: true, force: true });
  process.exit(code);
}
process.on('SIGINT', () => { say('stopped'); void shutdown(0); });
page.on('close', () => { if (!closing) { say('window closed'); void shutdown(0); } });

await page.waitForSelector('#game');
const game = page.frame({ name: 'game' });
await game.waitForFunction(() => !!window.__sw && !!document.querySelector('#title'), null, { timeout: 30000 });

const sleep = (ms) => page.waitForTimeout(Math.max(10, Math.round(ms * PACE)));
const sw = (fn, arg) => game.evaluate(fn, arg);
const mode = () => sw(() => window.__sw.app.mode);
const overlayOpen = () => sw(() => !document.querySelector('#overlay').hidden);
const panelId = () => sw(() => document.querySelector('#overlay .panel')?.id ?? null);
const save = () => sw(() => JSON.parse(JSON.stringify(window.__sw.app.save)));
const gbtn = (name, scope = game) => scope.getByRole('button', { name, exact: true });
/** A key press that lands in the game: the game sits in a frame, so the frame has to hold the focus first. */
async function key(k) {
  await page.evaluate(() => { const f = document.getElementById('game'); if (document.activeElement !== f) f.focus(); });
  await page.keyboard.press(k);
}
let shotNo = 0;
async function shot(name) {
  if (!SHOTS) return;
  const n = String(++shotNo).padStart(3, '0');
  await page.screenshot({ path: join(SHOTS, `${n}-${name}.png`) }).catch(() => {});
  if (prompter.page) await prompter.page.screenshot({ path: join(SHOTS, `${n}-${name}-prompter.png`) }).catch(() => {});
}

// the panel beside the game
const stage = {
  set: (id, text) => page.evaluate(([i, t]) => window.stage.set(i, t), [id, text]).catch(() => {}),
  status: (text, live = false) => { say(text); return page.evaluate(([t, l]) => window.stage.status(t, l), [text, live]).catch(() => {}); },
  thought: (text) => page.evaluate((t) => window.stage.thought(t), text).catch(() => {}),
  log: (text, kind = '') => page.evaluate(([t, k]) => window.stage.log(t, k), [text, kind]).catch(() => {}),
};

async function closeAll() {
  for (let i = 0; i < 6 && (await overlayOpen()); i++) { await key('Escape'); await page.waitForTimeout(150); }
}

/** Gets the wizard out of whatever it is stuck in: flees a fight, closes panels. */
async function recover() {
  for (let i = 0; i < 300; i++) {
    const m = await mode().catch(() => 'title');
    if (m === 'title') return;
    if (m === 'fight') {
      if (await game.$('#report')) { await key('Escape'); await page.waitForTimeout(250); continue; }
      if (await sw(() => window.__sw.inputReady())) {
        if (await gbtn('Flee').count()) await gbtn('Flee').click().catch(() => {});
        if (await gbtn('Really flee?').count()) await gbtn('Really flee?').click().catch(() => {});
      }
      await page.waitForTimeout(250);
      continue;
    }
    if (!(await overlayOpen())) return;
    await key('Escape');
    await page.waitForTimeout(150);
  }
}

// ---------------------------------------------------------------- walking and fighting, as journey.mjs does them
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

/**
 * Walks towards a tile (or a roaming pack) by clicking. Returns 'there' when done() is true, 'fight' when a fight
 * started on the way, 'lost' when the target is gone or cannot be reached. A panel opened by bumping a building is closed.
 */
async function walkTo(target, done, wanted = null) {
  let still = 0, lastAt = '';
  for (let i = 0; i < 700; i++) {
    const m = await mode();
    if (m === 'fight') return 'fight';
    if (m !== 'world') return 'lost';
    if (await done()) return 'there';
    if (await overlayOpen()) { if (wanted && (await panelId()) === wanted) return 'there'; await closeAll(); continue; }
    const t = typeof target === 'function' ? await target() : target;
    if (!t) return 'lost';
    const plan = await sw(planClick, [t.x, t.y]);
    if (!plan) return 'lost';
    if (plan.busy) { await page.waitForTimeout(120); continue; }
    const at = await sw(() => `${window.__sw.ws.px},${window.__sw.ws.py}`);
    still = at === lastAt ? still + 1 : 0;
    lastAt = at;
    if (still > 25) return 'lost';
    await page.mouse.click(plan.x, plan.y);
    await page.waitForTimeout(260);
  }
  return 'lost';
}
const roamerTarget = (id) => () => sw((rid) => {
  const r = window.__sw.ws.roamers.find((q) => q.spawn.id === rid);
  return r ? { x: r.x, y: r.y } : null;
}, id);

/**
 * Walks to within `stop` tiles of a roaming pack and waits there, until `ready()` says so (or a minute and a half
 * has gone by). Returns 'fight' when a fight started on the way, else 'ready'. Stopping short matters: a click on
 * the pack's own tile would walk into it.
 */
async function approach(id, stop, ready) {
  const until = Date.now() + 90000;
  let still = 0, lastAt = '';
  while (Date.now() < until && !ready()) {
    const m = await mode();
    if (m === 'fight') return 'fight';
    if (m !== 'world') return 'ready';
    if (await overlayOpen()) { await closeAll(); continue; }
    const spot = await sw(([rid, d]) => {
      const { ws, app } = window.__sw;
      const r = ws.roamers.find((q) => q.spawn.id === rid);
      if (!r) return null;
      const dx = r.x - ws.px, dy = r.y - ws.py, dist = Math.max(Math.abs(dx), Math.abs(dy));
      if (dist <= d) return { near: true };
      // a walkable tile `d` tiles short of the pack, on the line towards it
      const k = (dist - d) / dist, W = app.world;
      const gx = Math.round(ws.px + dx * k), gy = Math.round(ws.py + dy * k);
      for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const x = gx + ox, y = gy + oy;
        if (x < 0 || y < 0 || x >= W.w || y >= W.h) continue;
        const t = W.tiles[y * W.w + x];
        if (t === 0 || t === 3 || t === 7) return { x, y };
      }
      return { near: true };
    }, [id, stop]);
    if (!spot) return 'ready';
    if (spot.near) { await page.waitForTimeout(400); continue; }
    const plan = await sw(planClick, [spot.x, spot.y]);
    if (!plan) return 'ready';
    if (plan.busy) { await page.waitForTimeout(120); continue; }
    const at = await sw(() => `${window.__sw.ws.px},${window.__sw.ws.py}`);
    still = at === lastAt ? still + 1 : 0;
    lastAt = at;
    if (still > 20) return 'ready';
    await page.mouse.click(plan.x, plan.y);
    await page.waitForTimeout(260);
  }
  return (await mode()) === 'fight' ? 'fight' : 'ready';
}

/**
 * Walks to and fro on the village square until `ready()` says so (or a minute and a half has gone by): something
 * to look at, and no monster comes there. Away from the square it just waits.
 */
async function pace(ready) {
  const until = Date.now() + 90000;
  while (Date.now() < until && !ready()) {
    if ((await mode()) !== 'world') return;
    if (await overlayOpen()) { await closeAll(); continue; }
    const spot = await sw(() => {
      const { ws, app, worldXY } = window.__sw;
      const W = app.world, spots = [];
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const x = ws.px + dx, y = ws.py + dy;
        if ((dx === 0 && dy === 0) || x < 0 || y < 0 || x >= W.w || y >= W.h || W.tiles[y * W.w + x] !== 3) continue;   // 3: the square's own paving
        const p = worldXY(x, y);
        if (p.x > 60 && p.x < ws.w - 60 && p.y > 110 && p.y < ws.h - 90) spots.push(p);
      }
      return ws.moving || ws.path.length > 0 ? { busy: true } : spots.length ? spots[Math.floor(Math.random() * spots.length)] : null;
    });
    if (spot && !spot.busy) await page.mouse.click(spot.x, spot.y);
    await page.waitForTimeout(spot ? 900 : 500);
  }
}

/** Plays the fight on screen to its end: the game's own bot chooses, this presses the keys and clicks. */
async function playFight() {
  for (let turn = 0; turn < 260; turn++) {
    await game.waitForFunction(() => window.__sw.inputReady() || !!document.querySelector('#report'), null, { timeout: 120000 });
    if (await game.$('#report')) return;
    const a = await sw(() => {
      const { fs, bot, fightXY } = window.__sw;
      const act = bot(fs.f);
      const xy = (x, y) => (x === undefined ? null : fightXY(x, y));
      return { act, move: xy(act.mx, act.my), target: xy(act.tx, act.ty) };
    });
    await sleep(380);
    if (a.move) { await page.mouse.click(a.move.x, a.move.y); await sleep(160); }
    if (a.act.k === 'rune') await key(String(a.act.slot + 1));
    else if (a.act.k === 'staff') await key('0');
    if (a.act.k === 'wait') await key('Space');
    else { await page.mouse.move(a.target.x, a.target.y); await sleep(220); await page.mouse.click(a.target.x, a.target.y); }
    await page.waitForTimeout(60);
  }
  throw new Error('the fight did not end in 260 turns');
}

/** Fights whatever fight is on screen, holds the report for the viewers, and says how it went. */
async function fightOut() {
  await game.waitForFunction(() => window.__sw.app.mode === 'fight' && !!window.__sw.fs.f, null, { timeout: 20000 });
  const foes = await sw(() => window.__sw.fs.f.setup.monsters.map((m) => ({ kind: m.kind, level: m.level })));
  await stage.status(`Fighting ${packName(foes)}`, true);
  prompter.happened('fight', `The fight starts: ${WHO.toLowerCase()} against ${packName(foes)}.`, `Its newest spell: ${names[names.length - 1] ?? 'none yet'}. ${describeFoes(foes)}`);
  await shot('fight');
  await playFight();
  const r = await sw(() => {
    const f = window.__sw.fs.f;
    return { over: f.over, ticks: f.tick, dealt: f.stats.dealt, taken: f.stats.taken, fizzles: f.stats.fizzles };
  });
  await shot('report');
  await sleep(6500);
  const go = gbtn('Continue', game.locator('#report'));
  if (await go.count()) await go.click().catch(() => {}); else await key('Escape');
  await game.waitForFunction(() => window.__sw.app.mode === 'world', null, { timeout: 15000 }).catch(() => {});
  await closeAll();
  return { foes, won: r.over === 'win', ticks: r.ticks, dealt: r.dealt, taken: r.taken, fizzles: r.fizzles };
}

// ---------------------------------------------------------------- the wizard's own steps
const history = [];        // Round[], see brain.ts
const names = [];          // every spell name used, so no two are alike at the forge
const belt = [];           // what the wizard wears: this round's runes and nothing else
const skip = new Set();    // packs that could not be reached
const score = { wins: 0, losses: 0, spells: 0 };
let tier = Math.min(5, Math.max(1, Number(opt('tier', '2'))));
let round = 0;

async function showScore() {
  const s = await save();
  await stage.set('wins', score.wins);
  await stage.set('losses', score.losses);
  await stage.set('level', s.level);
  await stage.set('spells', score.spells);
  const left = Math.max(0, END - Date.now());
  await stage.set('clock', `${Math.floor(left / 60000)} min left · round ${round}`);
}

/** The nearest pack of the zone the wizard is ready for; an easier one when that zone is empty. */
function pickTarget() {
  return sw(([want, skipped]) => {
    const { ws } = window.__sw;
    const far = (r) => Math.abs(r.x - ws.px) + Math.abs(r.y - ws.py);
    const all = ws.roamers.filter((r) => !r.spawn.boss && !skipped.includes(r.spawn.id));
    for (let z = want; z >= 1; z--) {
      const pool = all.filter((r) => r.spawn.zone === z).sort((a, b) => far(a) - far(b));
      if (pool.length) return { id: pool[0].spawn.id, zone: z, foes: pool[0].spawn.group.map((g) => ({ kind: g.kind, level: g.level })) };
    }
    const any = all.sort((a, b) => far(a) - far(b))[0];
    return any ? { id: any.spawn.id, zone: any.spawn.zone, foes: any.spawn.group.map((g) => ({ kind: g.kind, level: g.level })) } : null;
  }, [tier, [...skip]]);
}

/** Asks the model for a spell (or a fix). Its words appear in the panel as they arrive. */
async function ask(messages) {
  let shown = 0;
  const answer = await llm.spell(MODEL, messages, (text) => { const now = Date.now(); if (SHOW_AI && now - shown > 140) { shown = now; void stage.thought(text); } }, { ms: THINK_MS });
  if (SHOW_AI) await stage.thought(answer);
  return answer;
}

/** Types into the spellbook's editor the way a person would: a few letters at a time. */
async function typeSpell(text) {
  const ta = game.locator('#spellbook textarea.code').first();
  await ta.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  if (PACE < 0.3) { await page.keyboard.insertText(text); return; }
  for (const piece of text.match(/[\s\S]{1,3}/g) ?? []) { await page.keyboard.insertText(piece); await page.waitForTimeout(Math.round(40 * PACE)); }
}

/** Casts the spell in the editor at the training dummy and reads what the game says. */
async function tryOnDummy(type, foes) {
  const selects = game.locator('#spellbook .sb-side select');
  await selects.nth(0).selectOption(String(mainColor(foes)));
  await selects.nth(1).selectOption(type === 'strike' ? '1' : '3');
  await selects.nth(2).selectOption(String(MULTI_TYPES.includes(type) ? Math.min(6, foes.length) : 1));
  await gbtn('Cast at the dummy').click();
  await page.waitForTimeout(200);
  const text = (await game.textContent('#spellbook .test-result')) ?? '';
  const dmg = /Total damage (\d+)/.exec(text);
  const used = /Compute: (\d+) \/ (\d+)/.exec(text);
  const fizzled = /FIZZLE/.test(text);
  const line = fizzled ? 'FIZZLED' : `${dmg ? dmg[1] : '?'} damage${used ? ` for ${used[1]} of ${used[2]} compute` : ''} on a ${COLORS[mainColor(foes)]} dummy`;
  return { fizzled, damage: dmg ? Number(dmg[1]) : 0, line };
}

/** Puts the round's question to the model at once, so the answer is being written while the wizard walks. */
function startThinking(foes, level) {
  const messages = [{ role: 'system', content: cheatSheet() }, { role: 'user', content: question(foes, history, level, names) }];
  const started = { messages, done: false, answer: null };
  // the failure is kept, not thrown: nobody is waiting for this promise yet
  started.answer = ask(messages).then((text) => { started.done = true; return { text }; }, (error) => { started.done = true; return { error }; });
  return started;
}

let late = 0;   // answers in a row that did not come: after three the model is left alone

/**
 * Writes this round's spell in the spellbook: the model's, fixed by the model when the game refuses it (twice at most),
 * else the textbook's. `started` is the question when it was already put (startThinking). Returns what was saved.
 */
async function writeSpell(foes, started = null) {
  const level = (await save()).level;
  const thinking = started ?? (useModel ? startThinking(foes, level) : null);
  const messages = thinking ? thinking.messages : [];
  let by = 'model', idea = '', src = null;
  const textbook = () => { by = 'textbook'; idea = `Textbook: ${COLORS[mainColor(foes)]} monsters, so their weak element and weak spell type.`; src = textbookSpell(foes, round); };

  if (thinking) {
    if (!thinking.done) await stage.status(SHOW_AI ? `Round ${round} · ${MODEL} is thinking` : `Round ${round} · thinking up a spell`, true);
    try {
      const first = await thinking.answer;
      if (first.error) throw first.error;
      const answer = first.text;
      messages.push({ role: 'assistant', content: answer });
      ({ idea, src } = extractSpell(answer));
      if (!src && Date.now() < END) {
        // an answer without a spell in it: say so once, in the model's own conversation
        say(`  no spell in the answer: ${answer.replace(/\s+/g, ' ').slice(0, 110)}`);
        if (SHOW_AI) await stage.log('No spell in the model\'s answer: asked again');
        messages.push({ role: 'user', content: repairQuestion(['There was no spell in that answer. A spell starts with the line: spell name: type {   where name is one word in lower case and type is one of the types from the list.']) });
        const again = await ask(messages);
        messages.push({ role: 'assistant', content: again });
        ({ idea, src } = extractSpell(again));
      }
      late = 0;
    } catch (e) {
      // one answer that did not come costs this round its own spell, not the whole show its model
      late++;
      say(`the model did not answer in time (${String(e.message ?? e).split('\n')[0]}): a textbook spell this round${late >= 3 ? ', and from here on' : ''}`);
      if (late >= 3) { useModel = false; if (SHOW_AI) await stage.set('who', 'the model went quiet · the wizard reads from the textbook'); }
    }
  }
  if (!src) textbook();

  await key('b');
  await game.waitForSelector('#spellbook textarea.code', { state: 'visible', timeout: 10000 });
  await gbtn('+ New spell').click();
  let dummy = { fizzled: false, damage: 0, line: '' }, type = 'bolt', name = '';
  for (let attempt = 1; attempt <= 5; attempt++) {
    src = uniqueName(src, names, round);
    await stage.set('idea', idea || '—');
    await stage.status(`Round ${round} · writing ${by === 'model' ? (SHOW_AI ? 'its spell' : 'a spell') : 'a textbook spell'}`, true);
    if (!SHOW_AI) await stage.thought('');
    prompter.spell(src);
    prompter.happened('idea', by === 'model' ? `${SHOW_AI ? 'The AI\'s plan' : 'The plan'}: ${idea || 'not said'}. The spell is being typed now.` : `${WHO} takes a spell from the textbook: ${idea}`, src);
    await sleep(900);
    await typeSpell(src);
    await page.waitForTimeout(450);
    // the same checker runs here and in the game: its words are taken from here (clean text), the game's panel must agree
    const fine = looksFine(src);
    let trouble = fine.problems;
    if (!trouble.length) trouble = await game.$$eval('#spellbook .problem', (els) => els.map((e) => (e.textContent ?? '').trim()).filter(Boolean));
    if (!trouble.length) {
      type = fine.type; name = fine.name;
      await sleep(900);
      dummy = await tryOnDummy(type, foes);
      if (!SHOW_AI) await stage.thought(src);   // the finished spell stays up beside the game, to read during the fight
      prompter.happened('dummy', `${WHO} tried the spell ${name} (a ${type}) on the training dummy: ${dummy.line}.`, src);
      await shot('spell');
      await sleep(2200);
      if (dummy.fizzled) trouble = ['On the training dummy the spell FIZZLED: it tried to spend more than 200 compute. Use less power or fewer effects.'];
      else if (dummy.damage <= 0) trouble = ['On the training dummy the spell did no damage at all. It has to hit.'];
    }
    if (!trouble.length) break;
    say(`  refused: ${trouble[0]}`);
    prompter.happened('refused', `The game refused the spell: ${trouble[0]}`, src);
    await stage.log(`The game refused it: ${trouble[0]}`, 'bad');
    await sleep(1600);
    if (by === 'textbook') { src = plainSpell(round); idea = 'The plainest bolt there is.'; continue; }
    if (!useModel || attempt >= 3 || Date.now() > END) { textbook(); await stage.log(SHOW_AI ? 'The model gave up: textbook spell instead' : 'Third try: a textbook spell instead'); continue; }
    try {
      await stage.status(SHOW_AI ? `Round ${round} · ${MODEL} is fixing it` : `Round ${round} · fixing the spell`, true);
      messages.push({ role: 'user', content: repairQuestion(trouble) });
      const answer = await ask(messages);
      messages.push({ role: 'assistant', content: answer });
      const fixed = extractSpell(answer);
      if (fixed.src) { src = fixed.src; idea = fixed.idea || idea; } else textbook();
    } catch { textbook(); }
  }
  await gbtn('Save to spellbook').click();
  names.push(name);
  score.spells++;
  await sleep(900);
  await key('Escape');
  await game.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
  return { src, name, type, by, dummy: dummy.line };
}

/** Buys empty runes in Haven's shop when there are none left to enchant. */
async function buyRunes() {
  await stage.status('Out of empty runes: walking back to Haven to buy more', true);
  prompter.happened('shop', `${WHO} is out of empty runes and walks back to the village shop to buy more.`);
  for (let tries = 0; tries < 6; tries++) {
    const how = await walkTo({ x: 5, y: 13 }, async () => (await panelId()) === 'shop', 'shop');
    if (how === 'fight') { const f = await fightOut(); await tally(f, null); continue; }
    if (how === 'there') break;
    await recover();
  }
  if ((await panelId()) !== 'shop') return;
  for (let i = 0; i < 6; i++) {
    if (await gbtn('Buy').isDisabled()) break;
    await gbtn('Buy').click();
    await sleep(350);
  }
  await key('Escape');
}

/** Turns the saved spell into runes and wears them, alone, on the belt. */
async function enchantAndWear(spell) {
  await stage.status(`Round ${round} · enchanting ${spell.name}`, true);
  await key('r');
  await game.waitForSelector('#runes', { state: 'visible', timeout: 10000 });
  await sleep(700);
  const card = game.locator('#runes .cards').nth(0).locator('.card').filter({ has: game.locator('b', { hasText: new RegExp(`^${spell.name}$`) }) });
  await gbtn('Enchant', card.first()).click();
  await sleep(700);
  const made = (await save()).stacks.filter((st) => st.name === spell.name).pop();
  // only the new spell: the bot casts the first rune that reaches, so an older rune with a longer reach would be cast
  // instead, round after round, and the new spell would never be tried
  if (made) { belt.length = 0; belt.push(made.id); }
  const cards = () => game.locator('#runes .cards').nth(1).locator('.card');
  for (let i = 0; i < 12; i++) {
    const s = await save();
    const on = s.stacks.findIndex((st) => s.belt.includes(st.id));
    if (on < 0) break;
    await gbtn('Take off belt', cards().nth(on)).click();
    await page.waitForTimeout(120);
  }
  for (const id of belt) {
    const s = await save();
    const at = s.stacks.findIndex((st) => st.id === id);
    if (at < 0) continue;
    await gbtn('Put on belt', cards().nth(at)).click();
    await sleep(300);
  }
  await shot('forge');
  await sleep(900);
  await key('Escape');
  await game.waitForFunction(() => document.querySelector('#overlay').hidden, null, { timeout: 5000 });
}

/** Books a fight: the score, the log line, and how hard the next pack may be. */
async function tally(f, spell) {
  if (f.won) { score.wins++; tier = Math.min(5, tier + 1); } else { score.losses++; tier = Math.max(1, tier - 1); }
  const line = `R${round} ${spell ? spell.name : 'ambush'}: ${f.won ? 'WON' : 'LOST'} vs ${packName(f.foes)} · ${f.ticks} ticks`;
  await stage.log(line, f.won ? 'good' : 'bad');
  say(`  ${line} (dealt ${f.dealt}, took ${f.taken}, fizzles ${f.fizzles})`);
  prompter.happened('result', `${WHO} ${f.won ? 'WON' : 'LOST'} against ${packName(f.foes)} in ${f.ticks} ticks. It dealt ${f.dealt} damage and took ${f.taken}.`, `Score so far: ${score.wins} won, ${score.losses} lost.${spell ? ` The spell: ${spell.name}.` : ' It was ambushed on the road.'}`);
  await showScore();
}

async function playRound() {
  round++;
  await closeAll();
  if ((await mode()) === 'fight') { await tally(await fightOut(), null); return; }
  if ((await save()).empties < 1) await buyRunes();

  const target = await pickTarget();
  if (!target) { skip.clear(); await stage.status('No pack in sight: walking home so they come back', true); await walkTo({ x: 8, y: 16 }, async () => false); return; }
  await stage.set('target', `${packName(target.foes)}  ·  zone ${target.zone}\n${foeLines(target.foes)}`);
  prompter.happened('target', `${WHO}'s next fight: ${packName(target.foes)}, in zone ${target.zone} of 5.`, describeFoes(target.foes));
  await showScore();

  // a new spell when the last fight was lost, when this pack is another colour, or every other round; else the belt as it is
  const last = history[history.length - 1];
  const fresh = !last || last.won !== true || mainColor(last.foes) !== mainColor(target.foes) || history.filter((h) => h.by !== 'kept').length * 2 <= history.length;
  let spell;
  if (fresh && (await save()).empties > 0) {
    // the question goes out first and the wizard sets off: the answer is written during the walk, not during a still picture
    const started = useModel ? startThinking(target.foes, (await save()).level) : null;
    // with nothing on its belt yet the wizard does not go out among the monsters: it paces the village until the spell is there
    const armed = (await save()).belt.length > 0;
    if (started && !armed) {
      await stage.status(SHOW_AI ? `Round ${round} · in the village, while ${MODEL} thinks` : `Round ${round} · in the village, thinking up a first spell`, true);
      await pace(() => started.done);
    } else if (started) {
      await stage.status(SHOW_AI ? `Round ${round} · walking, while ${MODEL} thinks` : `Round ${round} · on the way, thinking up a spell`, true);
      if ((await approach(target.id, 5, () => started.done)) === 'fight') {
        // caught on the road before the spell was ready: this fight is fought with what the belt holds
        const f = await fightOut();
        await tally(f, null);
        history.push({ n: round, name: last ? last.name : 'the staff', type: last ? last.type : 'staff', by: 'kept', foes: f.foes, dummy: last ? last.dummy : '', won: f.won, ticks: f.ticks, dealt: f.dealt, taken: f.taken, fizzles: f.fizzles });
        return;
      }
    }
    spell = await writeSpell(target.foes, started);
    await enchantAndWear(spell);
  } else {
    spell = { name: last.name, type: last.type, by: 'kept', dummy: last.dummy };
    await stage.set('idea', `${last.name} worked. Keeping it for a harder pack.`);
    prompter.happened('kept', `${WHO} keeps the spell ${last.name}, which just won, and goes for a harder pack: ${packName(target.foes)}.`);
  }

  await stage.status(`Round ${round} · hunting ${packName(target.foes)}`, true);
  const how = await walkTo(roamerTarget(target.id), async () => false);
  const rec = { n: round, name: spell.name, type: spell.type, by: spell.by, foes: target.foes, dummy: spell.dummy, won: null, ticks: 0, dealt: 0, taken: 0, fizzles: 0 };
  if (how === 'fight') {
    const f = await fightOut();
    Object.assign(rec, { foes: f.foes, won: f.won, ticks: f.ticks, dealt: f.dealt, taken: f.taken, fizzles: f.fizzles });
    await tally(f, spell);
  } else {
    skip.add(target.id);
    await stage.log(`R${round}: could not reach ${packName(target.foes)}`);
  }
  history.push(rec);
}

// ---------------------------------------------------------------- the show
try {
  await stage.set('cta', ADDRESS);
  const have = await llm.models();
  if (useModel && !hasModel(have, MODEL)) {
    useModel = false;
    say(`no model "${MODEL}" at ${OLLAMA}: the wizard reads from the textbook (ollama pull ${MODEL}, or --model)`);
  }
  const stageWho = () => (!SHOW_AI ? 'spells are programs · the game checks every line' : useModel ? `${MODEL} writes the spells · a local model, nothing leaves this computer` : 'no model running · the wizard reads from the textbook');
  await stage.set('who', stageWho());
  await stage.set('tag', SHOW_AI ? 'AI WIZARD' : 'LIVE');
  await stage.set('thought-cap', SHOW_AI ? 'THE MODEL, AS IT WRITES' : 'THE SPELL');
  if (PROMPTER) {
    prompter = await openCompanion({
      origin: ORIGIN, at: PROMPTER_AT, size: PROMPTER_SIZE, headless: HEADLESS, llm, model: VOICE_MODEL, modelOn: () => !flag('no-llm') && hasModel(have, VOICE_MODEL),
      show: { ai: SHOW_AI, model: useModel ? MODEL : '', address: ADDRESS, premium: flag('premium') }, rehearse: flag('rehearse'), bitEveryMs: Math.max(20000, 75000 * PACE),
      voiceFile: opt('voice', process.env.SPELLWIRE_VOICE ?? ''), notesFile: opt('notes', ''), twitchTokenFile: opt('twitch-token-file', ''),
      streamer: opt('streamer', 'Uncle Rat'), chat: opt('chat', ''), say,
    });
  }
  if (useModel) {
    await stage.status(SHOW_AI ? `Waking up ${MODEL} (the first time takes a while)` : 'Getting ready', true);
    try { await llm.spell(MODEL, [{ role: 'user', content: 'Say the one word: ready' }], () => {}, { ms: 1800000, predict: 8 }); }
    catch (e) { useModel = false; say(`the model did not wake up (${String(e.message ?? e)}): textbook`); await stage.set('who', stageWho()); }
  }
  prompter.happened('start', `The stream starts. For the next ${MINUTES} minutes ${SHOW_AI ? (useModel ? `an AI (${MODEL}, running on this computer)` : 'a wizard on autopilot') : 'a wizard'} plays Spellwire, writing its own spells as code and fighting with them.`);
  if (flag('rehearse')) {
    // a rehearsal without a stream: a few made-up viewers, so the prompter's chat side can be seen working
    const lines = [['pixel_rat', 'how do you know which element to use?'], ['n00b_hunter', 'lol'], ['byte_me', 'can I play this game too? where do I sign up'], ['zero_cool', 'why did that spell fizzle?'], ['sus_42', 'is this a bot playing or are you really playing?']];
    lines.forEach(([who, text], i) => setTimeout(() => prompter.pretendChat(who, text), 20000 + i * 45000 * Math.max(0.2, PACE)));
  }
  await stage.status('Starting a game with every word unlocked');
  await game.getByRole('button', { name: /^Testing game/ }).first().click();
  await game.waitForFunction(() => window.__sw.app.mode === 'world' && window.__sw.app.save.testing, null, { timeout: 15000 });
  await sw((v) => { window.__sw.app.save.animSpeed = v; }, SPEED);
  await showScore();
  await sleep(1500);

  let failures = 0;
  while (Date.now() < END && !closing) {
    try {
      await playRound();
      failures = 0;
    } catch (e) {
      if (closing) break;   // the window was closed: that is the end of the show, not a round gone wrong
      failures++;
      say(`round ${round} went wrong: ${String(e && e.message || e).split('\n')[0]}`);
      await shot('trouble');
      await stage.status('The wizard lost its thread. Shaking it off.');
      await recover().catch(() => {});
      if (failures >= 5) throw new Error('five rounds in a row went wrong');
    }
  }
  await showScore();
  await stage.status(`That was the show: ${score.wins} won, ${score.losses} lost, ${score.spells} spells written.`);
  await stage.set('clock', 'the end');
  prompter.happened('end', `The show is over: ${WHO.toLowerCase()} won ${score.wins} fights, lost ${score.losses} and wrote ${score.spells} spells.`, `Viewers can play free at ${ADDRESS}.`);
  say(`done: ${score.wins} wins, ${score.losses} losses, ${score.spells} spells, ${round} rounds${pageErrors.length ? `, ${pageErrors.length} page errors` : ''}`);
  for (const e of pageErrors.slice(0, 5)) say(`  page error: ${e}`);
  await shot('end');
  if (SHOTS && prompter.shown) writeFileSync(join(SHOTS, 'prompter-lines.txt'), prompter.shown.join('\n') + '\n');   // what the prompter put up, to read through after a trial run
  if (!HEADLESS && !flag('close-at-end')) await new Promise(() => {});   // the windows stay until one is closed or Ctrl+C
  await shutdown(pageErrors.length ? 1 : 0);
} catch (e) {
  if (!closing) { console.error(e); await shot('crash'); await shutdown(1); }
}
