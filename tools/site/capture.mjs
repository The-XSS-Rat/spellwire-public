// Takes the screenshots for the front page and records the clips the teaser film is cut from, by playing the real game.
// Run: node build.mjs && node tools/site/capture.mjs
//   site/media/shot-*.jpg        the screenshots (kept in the repository)
//   report/teaser/clips/*.webm   one silent clip per scene, with marks.json saying which seconds of each are the good ones
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, renameSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeIdp } from '../../tests/helpers/fake-idp.ts';
import { startServer } from '../../src/server/app.ts';
import { configFromEnv } from '../../src/server/config.ts';
import { uidOf } from '../../src/server/cookies.ts';
import { testingGame, EXAMPLE_SPELLS, STARTER_SPELLS } from '../../src/core/game/save.ts';
import { enchant } from '../../src/core/game/progress.ts';
import { lessonState } from '../../src/core/learn/state.ts';
import { LESSONS } from '../../src/core/learn/lessons.ts';
import { makeWorld, isWalkable } from '../../src/core/game/world.ts';

const W = 1280, H = 720;
const MEDIA = 'site/media', CLIPS = 'report/teaser/clips';
const only = process.argv.slice(2);   // scene names: only those are taken again
const want = (name) => only.length === 0 || only.includes(name);
mkdirSync(MEDIA, { recursive: true });
if (only.length === 0) rmSync(CLIPS, { recursive: true, force: true });
mkdirSync(CLIPS, { recursive: true });
const marks = existsSync(join(CLIPS, 'marks.json')) ? JSON.parse(readFileSync(join(CLIPS, 'marks.json'), 'utf8')) : {};
const browser = await chromium.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name) => page.screenshot({ path: `${MEDIA}/${name}.jpg`, type: 'jpeg', quality: 86 });

/** A browser that films itself. `mark` notes which seconds of the film are worth showing. */
async function scene(name, extra = {}) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, recordVideo: { dir: CLIPS, size: { width: W, height: H } }, ...extra });
  const page = await ctx.newPage();
  const t0 = Date.now();
  page.on('pageerror', (e) => console.log(`${name} pageerror: ${e.message}`));
  const now = () => (Date.now() - t0) / 1000;
  return {
    ctx, page, now,
    mark: (from, to) => { marks[name] = { from: Math.max(0, from), to }; },
    close: async () => { const v = page.video(); await ctx.close(); if (v) renameSync(await v.path(), join(CLIPS, `${name}.webm`)); },
  };
}

/** One fight turn, chosen by the bot, entered with keyboard and mouse. */
async function takeTurn(page) {
  const a = await page.evaluate(() => {
    const { fs, bot, fightXY } = window.__sw;
    const act = bot(fs.f, fs.me);
    const xy = (x, y) => (x === undefined ? null : fightXY(x, y));
    return { act, move: xy(act.mx, act.my), target: xy(act.tx, act.ty) };
  });
  if (a.move) await page.mouse.click(a.move.x, a.move.y);
  if (a.act.k === 'rune') await page.keyboard.press(String(a.act.slot + 1));
  else if (a.act.k === 'staff') await page.keyboard.press('0');
  if (a.act.k === 'wait') await page.keyboard.press('Space');
  else { await page.mouse.move(a.target.x, a.target.y); await sleep(180); await page.mouse.click(a.target.x, a.target.y); }
}
const ready = (page) => page.evaluate(() => window.__sw.inputReady());
const report = async (page) => (await page.$('#report')) !== null;

// --- the game alone (the offline file) ---------------------------------------------------------------
const PORT = 4793;
const offline = spawn(process.execPath, ['serve.mjs', String(PORT)], { stdio: 'ignore' });
await sleep(500);
const GAME = `http://localhost:${PORT}/`;

try {
  if (want('academy')) {
    const s = await scene('academy');
    await s.page.goto(GAME);
    await s.page.click('text=New game');
    await s.page.waitForSelector('#academy');
    await sleep(900);
    const from = s.now();
    const demos = s.page.locator('#academy .lesson-text ~ .row .btn.small');
    const n = await demos.count();
    for (let i = 0; i < Math.min(n, 2); i++) { await demos.nth(i).hover(); await sleep(350); await demos.nth(i).click(); await sleep(1300); if (i === 0) await shot(s.page, 'shot-academy'); }
    // then the lesson is written, in front of the camera
    await s.page.click('#academy .tab[data-tab="write"]');
    await sleep(700);
    const power = /power (\d+)/.exec(await s.page.textContent('#ac-goal'))?.[1] ?? '50';
    const ta = s.page.locator('#academy textarea.code');
    await ta.click();
    await s.page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await s.page.keyboard.press('Delete');
    await s.page.keyboard.type(`spell chill: bolt {\n  hit(FROST, ${power})\n}`, { delay: 45 });
    await sleep(500);
    await s.page.click('#academy >> text=Check it');
    await sleep(2200);
    s.mark(from, s.now());
    await s.close();
    console.log('academy ok');
  }

  if (want('spellbook') || want('fight') || want('chest')) {
    const s = await scene('spellbook');
    const page = s.page;
    await page.goto(GAME);
    await page.click('text=/Testing game/');
    await page.waitForFunction(() => window.__sw.app.mode === 'world' && window.__sw.app.save.testing);
    await page.keyboard.press('b');
    await page.waitForSelector('#spellbook');
    await sleep(500);
    const from = s.now();
    const ta = page.locator('#spellbook textarea.code');
    await ta.click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await page.keyboard.press('Delete');
    // a spell written in front of the camera, with one slip the checker catches, then mended
    await page.keyboard.type('spell overload: burst {\n  let p = 44\n  if count() > 2 { p = 26 }\n  each {\n    if color(target) == RED { hit(FORST, p) }', { delay: 26 });
    await sleep(1200);
    for (let i = 0; i < 10; i++) await page.keyboard.press('Backspace');
    await page.keyboard.type('ROST, p) }\n    else { hit(SHOCK, p) }\n  }\n}', { delay: 26 });
    await sleep(500);
    await page.click('#spellbook >> text=Cast at the dummy');
    await sleep(1400);
    await shot(page, 'shot-spellbook');
    s.mark(from, s.now());
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await s.close();
    console.log('spellbook ok');
  }

  if (want('fight')) {
    const s = await scene('fight');
    const page = s.page;
    await page.goto(GAME);
    await page.click('text=/Testing game/');
    await page.waitForFunction(() => window.__sw.app.mode === 'world' && window.__sw.app.save.testing);
    await page.keyboard.press('r');
    await page.waitForSelector('#runes');
    const n = await page.$$eval('#runes .card .btn.primary', (b) => b.filter((x) => x.textContent === 'Enchant' && !x.disabled).length);
    for (let i = 0; i < n; i++) await page.click(`#runes .cards >> nth=0 >> .card >> nth=${i} >> text=Enchant`).catch(() => undefined);
    await sleep(400);
    await shot(page, 'shot-forge');
    await page.keyboard.press('Escape');
    // a pack of four in the third zone: bursts, beams and fields all have something to hit
    await page.evaluate(() => {
      const { app, ws, S } = window.__sw;
      const s = S();
      // carry the area spells first, so the bot casts them
      const order = ['storm', 'sunlance', 'ash_garden', 'two_tongues', 'hex', 'snare'];
      s.belt = order.map((name) => s.stacks.find((x) => x.name === name)?.id).filter((id) => id !== undefined).slice(0, 6);
      const r = ws.roamers.filter((q) => q.spawn.zone === 3 && q.spawn.group.length >= 3).sort((a, b) => a.spawn.group.length - b.spawn.group.length)[0] ?? ws.roamers.find((q) => q.spawn.group.length === 3);
      app.go.startFight(r.spawn);
    });
    await page.waitForFunction(() => window.__sw.inputReady(), null, { timeout: 20000 });
    const from = s.now();
    let shotDone = false;
    for (let turn = 0; turn < 200 && !(await report(page)); turn++) {
      await page.waitForFunction(() => window.__sw.inputReady() || !!document.querySelector('#report'), null, { timeout: 90000 });
      if (await report(page)) break;
      await takeTurn(page);
      if (!shotDone) {
        // the picture: the moment a burst or a beam is on screen
        const lit = await page.waitForFunction(() => window.__sw.fs.fx.some((x) => x.k === 'burst' || x.k === 'beam' || x.k === 'field'), null, { timeout: 2500 }).then(() => true, () => false);
        if (lit) { await sleep(140); await shot(page, 'shot-fight'); shotDone = true; }
      }
      if (s.now() - from > 26 && shotDone) { await page.keyboard.press('f'); await page.keyboard.press('f'); break; }
    }
    s.mark(from, Math.min(s.now(), from + 26));
    for (let turn = 0; turn < 300 && !(await report(page)); turn++) {
      await page.waitForFunction(() => window.__sw.inputReady() || !!document.querySelector('#report'), null, { timeout: 90000 });
      if (!(await report(page))) await takeTurn(page);
    }
    await page.waitForSelector('#report');
    await sleep(300);
    await shot(page, 'shot-report');
    await s.close();
    console.log('fight ok');
  }

  if (want('chest')) {
    const s = await scene('chest');
    const page = s.page;
    await page.goto(GAME);
    await page.click('text=/Testing game/');
    await page.waitForFunction(() => window.__sw.app.mode === 'world' && window.__sw.app.save.testing);
    await page.evaluate(() => window.__sw.app.go.chest(2));
    await page.waitForSelector('#chest', { state: 'visible' });
    await sleep(900);
    const from = s.now();
    // the wrong repair on purpose: the broadcast storm it causes is the thing to watch
    await page.locator('#chest .chg[data-id="S2.stpon"]').click();
    await sleep(500);
    await page.click('#chest >> text=Try the lock');
    await sleep(2600);
    await shot(page, 'shot-chest');
    await sleep(3200);
    s.mark(from, s.now());
    await s.close();
    console.log('chest ok');
  }
} finally {
  offline.kill();
}

// --- the shared world: two members, a party, a fight together -------------------------------------------
if (want('party')) {
  const world = makeWorld();
  // a pack of three in the second zone: tough enough that two members need several rounds
  const pack = world.spawns.filter((sp) => sp.zone === 2 && sp.group.length === 3).sort((a, b) => a.x - b.x)[0] ?? world.spawns[0];
  const near = (x, y, lo, hi) => {
    const out = [];
    for (let ty = y - hi; ty <= y + hi; ty++) for (let tx = x - hi; tx <= x; tx++) {
      const d = Math.max(Math.abs(tx - x), Math.abs(ty - y));
      if (d < lo || d > hi || tx < 1 || ty < 1 || ty >= world.h - 1 || world.tiles[ty * world.w + tx] !== 0) continue;
      out.push({ x: tx, y: ty, d });
    }
    return out.sort((a, b) => a.d - b.d || Math.abs(a.y - y) - Math.abs(b.y - y));
  };
  void isWalkable;
  // two tiles side by side, 4 to 5 from the pack and well clear of every other pack, so a click on the ally hits the ally
  const floor = (x, y) => x > 0 && y > 0 && x < world.w && y < world.h && world.tiles[y * world.w + x] === 0;
  const clear = (t) => world.spawns.every((sp) => Math.max(Math.abs(sp.x - t.x), Math.abs(sp.y - t.y)) >= 3);
  let spots = [];
  for (const a of near(pack.x, pack.y, 4, 5)) {
    const b = [{ x: a.x - 1, y: a.y + 1 }, { x: a.x - 1, y: a.y }, { x: a.x, y: a.y + 1 }, { x: a.x, y: a.y - 1 }].find((t) => floor(t.x, t.y) && clear(t) && Math.max(Math.abs(t.x - pack.x), Math.abs(t.y - pack.y)) <= 6);
    if (b && clear(a)) { spots = [a, b]; break; }
  }
  if (spots.length < 2) throw new Error('no place for two members beside the pack');
  const idp = await startFakeIdp();
  const dir = mkdtempSync(join(tmpdir(), 'spellwire-teaser-'));
  // two members who have played for a while: every lesson written, level 7, area spells on the belt
  const member = (sub, callsign, at, seed) => {
    const s = testingGame(seed);
    s.testing = false;
    s.level = 7; s.xp = 20 * 6 * 7; s.staffTier = 2;
    for (const l of LESSONS) { const st = lessonState(s, l.id); st.see = st.repair = st.write = st.used = true; }
    s.spells = [...STARTER_SPELLS, ...EXAMPLE_SPELLS].map((src, i) => ({ id: i + 1, src }));
    for (const id of [4, 5, 6, 3, 7, 8]) enchant(s, id);   // storm, sunlance and ash_garden first: the bot casts the first rune that reaches
    s.x = at.x; s.y = at.y;
    const uid = uidOf(sub);
    mkdirSync(join(dir, 'saves', uid), { recursive: true });
    writeFileSync(join(dir, 'saves', uid, 'main.json'), JSON.stringify({ rev: 1, save: s }));
    return [uid, { callsign, level: s.level }];
  };
  writeFileSync(join(dir, 'players.json'), JSON.stringify(Object.fromEntries([member('teaser-nova', 'Nova', spots[0], 71), member('teaser-rune', 'Rune_7', spots[1], 72)])));
  const PORT2 = 4794;
  const base = `http://127.0.0.1:${PORT2}`;
  const app = await startServer({ ...configFromEnv({ SW_BASE_URL: base, SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: 'teaser-secret-teaser-secret-teaser-01', SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port: PORT2 });
  app.hub.parties.tuning.joinMs = 8000;
  const who = (sub) => ({ url: `http://${new URL(idp.issuer).host}/`, name: 'as', value: encodeURIComponent(`${sub}|member`) });
  try {
    const nova = await scene('party');
    const runeCtx = await browser.newContext({ viewport: { width: W, height: H } });
    await nova.ctx.addCookies([who('teaser-nova')]);
    await runeCtx.addCookies([who('teaser-rune')]);
    const rune = await runeCtx.newPage();
    for (const page of [nova.page, rune]) {
      await page.goto(base + '/play');
      await page.click('text=/Continue — level/');
      await page.waitForFunction(() => window.__sw.app.mode === 'world' && window.__sw.remote.linked);
      await page.evaluate(() => { for (const r of window.__sw.ws.roamers) { r.x = r.fx = r.spawn.x; r.y = r.fy = r.spawn.y; r.next = 1e15; } });
    }
    await nova.page.waitForFunction(() => window.__sw.remote.others.size === 1);
    await sleep(700);
    const from = nova.now();
    await rune.keyboard.press('t');
    await rune.click('#say >> text=Party up?');
    await sleep(900);
    await shot(nova.page, 'shot-world');
    const at = await nova.page.evaluate(() => { const { remote, worldXY, ws } = window.__sw; const o = [...remote.others.values()][0]; const p = worldXY(o.x, o.y); return { x: p.x, y: p.y - 26 * ws.zoom }; });
    await nova.page.mouse.move(at.x, at.y);
    await sleep(300);
    await nova.page.mouse.click(at.x, at.y);
    await nova.page.waitForSelector('#member');
    await sleep(900);
    await nova.page.click('#member >> text=Invite to party');
    await rune.waitForSelector('#ask-invite');
    await sleep(500);
    await rune.click('#ask-invite >> text=Accept');
    await nova.page.waitForSelector('#party .pm >> nth=1');
    await sleep(1200);
    // the leader walks into the pack
    for (let i = 0; i < 60 && (await nova.page.evaluate(() => window.__sw.app.mode === 'world' && !window.__sw.remote.gather)); i++) {
      const p = await nova.page.evaluate(([x, y]) => { const { ws, worldXY } = window.__sw; return { ...worldXY(x, y), busy: ws.moving || ws.path.length > 0 }; }, [pack.x, pack.y]);
      if (!p.busy) await nova.page.mouse.click(p.x, p.y - 8);
      await sleep(250);
    }
    await rune.waitForSelector('#ask-join');
    await sleep(700);
    await rune.click('#ask-join >> text=Join the fight');
    for (const page of [nova.page, rune]) await page.waitForFunction(() => window.__sw.app.mode === 'fight' && !!window.__sw.fs.net, null, { timeout: 15000 });
    let shotDone = false;
    const fightFrom = nova.now();
    for (let i = 0; i < 2500; i++) {
      let done = 0;
      for (const page of [nova.page, rune]) {
        if (await report(page)) { done++; continue; }
        if (!(await ready(page))) continue;
        await takeTurn(page);
      }
      // the picture of a party fight: an area spell going off with both members in the arena
      if (!shotDone && nova.now() - fightFrom > 3 && (await nova.page.evaluate(() => window.__sw.fs.fx.some((x) => x.k === 'burst' || x.k === 'beam' || x.k === 'field')))) {
        await sleep(120);
        await shot(nova.page, 'shot-party');
        shotDone = true;
      }
      if (done === 2) break;
      if (nova.now() - fightFrom > 22 && shotDone) { for (const page of [nova.page, rune]) { await page.keyboard.press('f'); await page.keyboard.press('f'); } }
      await sleep(80);
    }
    if (!shotDone) console.log('party: no picture of the fight was taken');
    marks.party = { from, to: Math.min(nova.now(), fightFrom + 22), fight: fightFrom };
    await nova.close();
    await runeCtx.close();
    console.log('party ok');
  } finally {
    await app.close();
    await idp.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

await browser.close();
writeFileSync(join(CLIPS, 'marks.json'), JSON.stringify(marks, null, 2));
console.log(JSON.stringify(marks));
