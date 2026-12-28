// Plays the real game in headless Chromium with mouse and keyboard, like a player would.
// Run: node tests/e2e/play.mjs      Screenshots land in report/.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { LESSONS } from '../../src/core/learn/lessons.ts';

const PORT = 4791;
const URL = `http://localhost:${PORT}/`;
mkdirSync('report', { recursive: true });
const server = spawn(process.execPath, ['serve.mjs', String(PORT)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 400));

const results = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try { await fn(); results.push(`ok   ${name} (${Date.now() - t0} ms)`); }
  catch (e) { results.push(`FAIL ${name}: ${String(e && e.message || e).split('\n')[0]}`); throw e; }
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
const sw = (fn, arg) => page.evaluate(fn, arg);
const shot = (name) => page.screenshot({ path: `report/${name}.png` });
const mode = () => sw(() => window.__sw.app.mode);

/** Walks by clicking towards a monster (wherever it wanders) until the fight starts. */
async function walkIntoMonster(spawnId) {
  for (let i = 0; i < 120; i++) {
    if ((await mode()) !== 'world') return;
    const info = await sw((id) => {
      const { ws, worldXY } = window.__sw;
      const r = ws.roamers.find((q) => q.spawn.id === id);
      const on = (p) => p.x > 60 && p.x < ws.w - 60 && p.y > 110 && p.y < ws.h - 90;
      const p = worldXY(r.x, r.y);
      if (on(p)) return { ...p, direct: true, busy: ws.moving || ws.path.length > 0 };
      // not on screen yet: head for a walkable tile part of the way there
      for (let k = 9; k >= 2; k--) {
        const gx = Math.round(ws.px + ((r.x - ws.px) * k) / 10), gy = Math.round(ws.py + ((r.y - ws.py) * k) / 10);
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]]) {
          const q = worldXY(gx + dx, gy + dy);
          const t = window.__sw.app.world.tiles[(gy + dy) * window.__sw.app.world.w + gx + dx];
          if (on(q) && (t === 0 || t === 3 || t === 7)) return { ...q, direct: false, busy: ws.moving || ws.path.length > 0 };
        }
      }
      return null;
    }, spawnId);
    if (!info) throw new Error('no way towards the monster on screen');
    if (info.direct || !info.busy) await page.mouse.click(info.x, info.y);
    await page.waitForTimeout(300);
  }
  throw new Error('never reached the monster');
}

/** Plays a fight to the end with the bot's choices, entered by keyboard and mouse. */
async function playFight() {
  for (let turn = 0; turn < 120; turn++) {
    await page.waitForFunction(() => window.__sw.inputReady() || !!document.querySelector('#report'), null, { timeout: 60000 });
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
    await page.waitForTimeout(60);
  }
  throw new Error('fight did not end in 120 turns');
}

try {
  await step('title screen shows', async () => {
    await page.goto(URL);
    await page.waitForSelector('#title .logo');
    await shot('01-title');
  });

  await step('new game starts in Haven, in the Academy, with no runes yet', async () => {
    await page.click('text=New game');
    await page.waitForFunction(() => window.__sw.app.mode === 'world');
    await page.waitForSelector('#academy');
    assert.match(await page.textContent('#ac-summary'), /Welcome, runewright/);
    const s = await sw(() => ({ e: window.__sw.app.save.empties, z: window.__sw.ws.zone, lv: window.__sw.app.save.level, spells: window.__sw.app.save.spells.length }));
    assert.deepEqual(s, { e: 0, z: 0, lv: 1, spells: 1 });
    await shot('02-academy-welcome');
  });

  await step('Academy lesson 1: see it run, repair a broken spell, write your own — and earn the first rune', async () => {
    await page.click('#ac-pane .btn.small >> nth=0');                       // run the example on the dummy
    assert.match(await page.textContent('#ac-demo'), /It does: hit FIRE 40/);
    assert.equal(await page.$$eval('.codeblock .cl.ran', (e) => e.length), 1);   // only line 3 ran
    await page.click('text=Next: repair a broken one');
    await page.click('#academy >> text=Check it');                          // unrepaired: the checker stops it
    assert.match(await page.textContent('#ac-feedback'), /The checker stopped it/);
    const broken = await page.inputValue('#academy textarea.code');
    await page.fill('#academy textarea.code', broken.replace('SHOCK 30', 'SHOCK, 30').replace('SHOK', 'SHOCK').replace('25\n', '25)\n'));
    await page.click('#academy >> text=Check it');
    assert.match(await page.textContent('#ac-feedback'), /Repaired\. \+10 xp/);
    await page.click('text=Next: write your own');
    const goal = await page.textContent('#ac-goal');
    const power = /power (\d+)/.exec(goal)[1];
    await page.fill('#academy textarea.code', 'spell chill: bolt {\n  hit(FROST, 30)\n}');   // a wrong first try
    await page.click('#academy >> text=Check it');
    const wrong = await page.textContent('#ac-feedback');
    assert.match(wrong, new RegExp(`Wanted: hit FROST ${power}`));
    assert.match(wrong, /Your spell: hit FROST 30/);
    await shot('02b-lesson-feedback');
    await page.fill('#academy textarea.code', `spell chill: bolt {\n  hit(FROST, ${power})\n}`);
    await page.click('#academy >> text=Check it');
    assert.match(await page.textContent('#ac-feedback'), /Lesson 1 written\. \+20 xp/);
    const s = await sw(() => ({ e: window.__sw.app.save.empties, spells: window.__sw.app.save.spells.length, w: window.__sw.app.save.lessons.hit.write }));
    assert.deepEqual(s, { e: 1, spells: 2, w: true });
  });

  await step('Academy lesson 2 opens only now; writing it pays the second rune', async () => {
    assert.equal(await page.$$eval('.ac-item.locked', (e) => e.length), LESSONS.length - 2); // all but lessons 1 and 2
    await page.click('text=/Next lesson: Names for numbers/');
    await page.click('#academy .tab[data-tab="write"]');
    const goal = await page.textContent('#ac-goal');
    const [, a, b] = /holding (\d+)\. On the next line add (\d+)/.exec(goal);
    await page.fill('#academy textarea.code', `spell charge: bolt {\n  hit(SHOCK, ${Number(a) + Number(b)})\n}`);   // right number, but no variable
    await page.click('#academy >> text=Check it');
    assert.match(await page.textContent('#ac-feedback'), /Use let here/);
    await page.fill('#academy textarea.code', `spell charge: bolt {\n  let p = ${a}\n  p = p + ${b}\n  hit(SHOCK, p)\n}`);
    await page.click('#academy >> text=Check it');
    assert.match(await page.textContent('#ac-feedback'), /Lesson 2 written/);
    assert.equal(await sw(() => window.__sw.app.save.empties), 2);
    await shot('02c-lesson2-written');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden);
    assert.match(await page.textContent('#hint'), /Press R: make runes/);
  });

  await step('spellbook: a typo is caught with line:column, and fixed again', async () => {
    await page.keyboard.press('b');
    await page.waitForSelector('#spellbook textarea.code');
    await page.click('#spellbook .sb-item >> nth=0');
    assert.match(await page.textContent('#spell-status'), /This spell is fine/);
    await page.fill('#spellbook textarea.code', 'spell ember: bolt {\n  hit(FROTS, 60)\n}');
    assert.match(await page.textContent('.problem'), /2:7 unknown word 'FROTS', did you mean 'FROST'\?/);
    assert.equal(await page.isDisabled('text=Save changes'), true);
    await shot('03-spellbook-error');
    await page.fill('#spellbook textarea.code', 'spell ember: bolt {\n  hit(FROST, 60)\n}');
    assert.match(await page.textContent('#spell-status'), /This spell is fine/);
    await page.click('text=Cast at the dummy');
    const res = await page.textContent('.test-result');
    // 60 + 2 from the first staff, then +5% per level above 1 (two lessons of xp have made the player level 2)
    const level = await sw(() => window.__sw.app.save.level);
    assert.equal(level, 2);
    assert.match(res, new RegExp(`Total damage ${Math.floor((62 * (100 + 5 * (level - 1))) / 100)}`));   // 65
    assert.match(res, /Compute: 146 \/ 200/);      // 4 instructions + 10 for the effect + power 60 → 60 + 3600/50 = 132
    await shot('04-spellbook-dummy');
    // a locked word is refused on day 1
    await page.fill('#spellbook textarea.code', 'spell storm: burst {\n  each { hit(FIRE, 20) }\n}');
    const locked = await page.$$eval('.problem', (els) => els.map((e) => e.textContent));
    assert.ok(locked.some((t) => /'burst' is not unlocked yet — the Academy teaches it in lesson 12: Many at once/.test(t)) && locked.some((t) => /'each' is not unlocked yet/.test(t)));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#overlay').hidden);
  });

  await step('rune forge: the two spells written in the lessons become stacks of 50', async () => {
    await page.keyboard.press('r');
    await page.waitForSelector('#runes');
    await page.click('#runes .cards >> nth=0 >> .card >> nth=1 >> text=Enchant');   // chill
    await page.click('#runes .cards >> nth=0 >> .card >> nth=2 >> text=Enchant');   // charge
    const s = await sw(() => ({ e: window.__sw.app.save.empties, stacks: window.__sw.app.save.stacks.map((x) => x.count), belt: window.__sw.app.save.belt.length }));
    assert.deepEqual(s, { e: 0, stacks: [50, 50], belt: 2 });
    await shot('05-forge');
    await page.keyboard.press('Escape');
  });

  await step('walking with the keyboard moves the player, and quick taps all count', async () => {
    const before = await sw(() => ({ x: window.__sw.ws.px, y: window.__sw.ws.py }));
    for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowRight', { delay: 25 }); await page.waitForTimeout(40); }
    await page.waitForFunction(() => !window.__sw.ws.moving, null, { timeout: 3000 });
    await page.waitForTimeout(260);
    const after = await sw(() => ({ x: window.__sw.ws.px, y: window.__sw.ws.py }));
    assert.deepEqual([after.x - before.x, after.y - before.y], [3, -3]);   // screen-right is tile (+1,-1), three taps = three steps
  });

  await step('bumping into a monster starts a fight; the bot wins it; the replay check passes', async () => {
    const target = await sw(() => {
      const { ws } = window.__sw;
      const r = ws.roamers.filter((q) => q.spawn.group.length === 1 && q.spawn.group[0].level === 1).sort((a, b) => Math.abs(a.x - ws.px) + Math.abs(a.y - ws.py) - Math.abs(b.x - ws.px) - Math.abs(b.y - ws.py))[0];
      return { id: r.spawn.id };
    });
    await walkIntoMonster(target.id);
    assert.equal(await mode(), 'fight');
    await page.waitForTimeout(700);
    await shot('06-fight-start');
    await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 20000 });
    await shot('07-fight-my-turn');
    await playFight();
    await page.waitForSelector('#report');
    const text = await page.textContent('#report');
    assert.match(text, /VICTORY/);
    assert.match(text, /Replay check ✓/);
    assert.match(text, /★ Used in a real fight: Your first spell\. \+30 xp/);   // step 4 of the lesson finishes by itself
    await shot('08-report');
    await page.click('#report >> text=Continue');
    await page.waitForFunction(() => window.__sw.app.mode === 'world');
    const s = await sw(() => ({ wins: window.__sw.app.save.wins, lv: window.__sw.app.save.level, hides: window.__sw.app.save.hides, def: window.__sw.app.save.defeated.length }));
    assert.equal(s.wins, 1); assert.equal(s.def, 1); assert.ok(s.hides >= 1 && s.lv >= 2);
  });

  await step('character and help panels open', async () => {
    await page.keyboard.press('c');
    await page.waitForSelector('#character');
    await shot('09-character');
    await page.keyboard.press('Escape');
    await page.keyboard.press('h');
    await page.waitForSelector('#help');
    await page.keyboard.press('Escape');
  });

  await step('the save survives a reload', async () => {
    await page.reload();
    await page.waitForSelector('#title');
    await page.click('text=/Continue — level/');
    await page.waitForFunction(() => window.__sw.app.mode === 'world');
    assert.equal(await sw(() => window.__sw.app.save.wins), 1);
  });

  await step('testing game: a pack fight with burst runes, every rune type animates', async () => {
    await page.keyboard.press('Escape');
    await page.click('text=Menu');
    await page.click('text=Save and go to the title screen');
    await page.click('text=/Testing game/');
    await page.waitForFunction(() => window.__sw.app.mode === 'world' && window.__sw.app.save.testing);
    await page.keyboard.press('r');
    await page.waitForSelector('#runes');
    const n = await page.$$eval('#runes .card .btn.primary', (b) => b.filter((x) => x.textContent === 'Enchant').length);
    for (let i = 0; i < n; i++) await page.click(`#runes .cards >> nth=0 >> .card >> nth=${i} >> text=Enchant`);
    await shot('10-forge-testing');
    await page.keyboard.press('Escape');
    // start a fight straight from a zone-2 pack
    await sw(() => { const { app, ws } = window.__sw; const r = ws.roamers.find((q) => q.spawn.zone === 2 && q.spawn.group.length === 3); app.go.startFight(r.spawn); });
    await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 20000 });
    await shot('11-pack-fight');
    await playFight();
    const text = await page.textContent('#report');
    assert.match(text, /Replay check ✓/);
    await shot('12-pack-report');
    await page.click('#report >> text=Continue');
  });

  await step('a narrow window still shows everything', async () => {
    await page.setViewportSize({ width: 430, height: 780 });
    await page.waitForTimeout(400);
    await shot('13-narrow-world');
    const overflow = await sw(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false);
    await sw(() => { const { app, ws } = window.__sw; app.go.startFight(ws.roamers[0].spawn); });
    await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 20000 });
    await shot('14-narrow-fight');
    const belt = await page.$eval('#belt', (el) => { const r = el.getBoundingClientRect(); return r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 && r.left >= -1; });
    assert.equal(belt, true);
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  assert.deepEqual(errors, []);
} catch (e) {
  await shot('zz-failure').catch(() => {});
  console.log(results.join('\n'));
  console.log('page errors:', errors);
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
}
if (!process.exitCode) { console.log(results.join('\n')); console.log(`\n${results.length} steps passed, no page errors.`); }
