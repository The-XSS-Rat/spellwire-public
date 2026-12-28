// The server edition, played by two members in two browsers: sign-in through (a stand-in for) Keycloak,
// callsigns, seeing each other walk, preset phrases, account saves across devices, the spell library,
// a party of two winning a fight together with the server paying both, and an account without membership in the free game.
// It starts where a visitor starts: on the public front page, with its teaser film, screenshots and wiki.
// Run: node build.mjs && node tests/e2e/hosted.mjs      Screenshots land in report/hosted/.
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { startFakeIdp } from '../helpers/fake-idp.ts';
import { startServer } from '../../src/server/app.ts';
import { configFromEnv } from '../../src/server/config.ts';
import { LESSONS } from '../../src/core/learn/lessons.ts';
import { sign } from '../../src/server/stripe.ts';

const OUT = 'report/hosted';
mkdirSync(OUT, { recursive: true });
const idp = await startFakeIdp();
const dir = mkdtempSync(join(tmpdir(), 'spellwire-hosted-'));
const PORT = 4797;
const HOOK_SECRET = 'whsec_hostedtesthostedtest01';   // the stand-in for Stripe's signing secret
const base = `http://127.0.0.1:${PORT}`;
const app = await startServer({ ...configFromEnv({ SW_BASE_URL: base, SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: 'hosted-e2e-secret-hosted-e2e-secret-01', SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client', SW_JOIN_URL: 'https://buy.example.com/premium', SW_STRIPE_WEBHOOK_SECRET: HOOK_SECRET }), port: PORT });

const results = [];
const errors = [];
const step = async (name, fn) => { const t0 = Date.now(); try { await fn(); results.push(`ok   ${name} (${Date.now() - t0} ms)`); } catch (e) { results.push(`FAIL ${name}: ${String(e && e.message || e).split('\n')[0]}`); throw e; } };
const browser = await chromium.launch();
const idpHost = new URL(idp.issuer).hostname, idpPort = new URL(idp.issuer).port;

/** A browser that the stand-in Keycloak will sign in as this account. */
async function member(sub, roles, tag) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 760 } });
  await ctx.addCookies([{ name: 'as', value: encodeURIComponent(`${sub}|${roles.join(',')}`), url: `http://${idpHost}:${idpPort}/` }]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
  // a refused callsign is a 400 or 409 by design; the browser logs those as failed resources
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 40[039] /.test(m.text())) errors.push(`${tag} console: ${m.text()}`); });
  return { ctx, page, tag };
}
const sw = (p, fn, arg) => p.page.evaluate(fn, arg);
const shot = (p, name) => p.page.screenshot({ path: `${OUT}/${name}.png` });
// the join question stays open 3 seconds for members; a busy CI machine gets a little longer to click it
app.hub.parties.tuning.joinMs = 8000;

/** Walks by clicking, in stages when the goal is off screen, until the member stands on the tile (or `done` says stop). */
async function walkTo(p, x, y, done = () => false) {
  for (let i = 0; i < 150; i++) {
    const info = await sw(p, ([gx, gy]) => {
      const { ws, worldXY, app: a } = window.__sw;
      if (a.mode !== 'world') return { stop: true };
      if (ws.px === gx && ws.py === gy && !ws.moving) return { arrived: true };
      const on = (q) => q.x > 60 && q.x < ws.w - 60 && q.y > 110 && q.y < ws.h - 90;
      const busy = ws.moving || ws.path.length > 0;
      const goal = worldXY(gx, gy);
      if (on(goal)) return { ...goal, direct: true, busy };
      for (let k = 9; k >= 2; k--) {
        const tx = Math.round(ws.px + ((gx - ws.px) * k) / 10), ty = Math.round(ws.py + ((gy - ws.py) * k) / 10);
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]]) {
          const q = worldXY(tx + dx, ty + dy);
          const t = a.world.tiles[(ty + dy) * a.world.w + tx + dx];
          if (on(q) && (t === 0 || t === 3 || t === 7)) return { ...q, direct: false, busy };
        }
      }
      return null;
    }, [x, y]);
    if (!info) throw new Error(`${p.tag}: no way towards ${x},${y} on screen`);
    if (info.stop || info.arrived || (await done())) return;
    if (!info.busy) await p.page.mouse.click(info.x, info.y);
    await p.page.waitForTimeout(250);
  }
  throw new Error(`${p.tag}: never reached ${x},${y}`);
}

/** One turn in a fight, chosen by the bot and entered with keyboard and mouse like a player would. */
async function takeTurn(p) {
  const a = await sw(p, () => {
    const { fs, bot, fightXY } = window.__sw;
    const act = bot(fs.f, fs.me);
    const xy = (x, y) => (x === undefined ? null : fightXY(x, y));
    return { act, move: xy(act.mx, act.my), target: xy(act.tx, act.ty) };
  });
  if (a.move) await p.page.mouse.click(a.move.x, a.move.y);
  if (a.act.k === 'rune') await p.page.keyboard.press(String(a.act.slot + 1));
  else if (a.act.k === 'staff') await p.page.keyboard.press('0');
  if (a.act.k === 'wait') await p.page.keyboard.press('Space');
  else { await p.page.mouse.move(a.target.x, a.target.y); await p.page.mouse.click(a.target.x, a.target.y); }
  return a.act;
}

try {
  const nova = await member('kc-user-nova', ['member'], 'nova');
  const rune = await member('kc-user-rune', ['member', 'free'], 'rune');

  await step('a visitor sees the front page: the teaser film, screenshots and, top right, the way to sign in', async () => {
    const r = await nova.page.goto(base + '/');
    assert.equal(r.status(), 200);
    const where = await nova.page.locator('.auth #sign-in').boundingBox();
    assert.ok(where.x > 1180 * 0.7 && where.y < 70, JSON.stringify(where));                       // top right
    assert.match(await nova.page.textContent('.auth'), /Sign in/);
    assert.equal(await nova.page.locator('#play-now').count(), 0);                              // nobody is signed in
    // the film loads, knows its length, and plays without sound until asked
    await nova.page.waitForFunction(() => { const v = document.querySelector('#teaser'); return v.readyState >= 2 && v.duration > 40 && v.duration < 50; }, null, { timeout: 20000 });
    assert.deepEqual(await sw(nova, () => { const v = document.querySelector('#teaser'); return [v.muted, v.videoWidth, v.videoHeight]; }), [true, 1280, 720]);
    await nova.page.click('#sound');
    await nova.page.waitForFunction(() => { const v = document.querySelector('#teaser'); return !v.muted && !v.paused && v.currentTime > 0.2 && v.currentTime < 5; });
    assert.equal(await nova.page.getAttribute('#sound', 'aria-pressed'), 'true');
    await nova.page.click('#sound');
    assert.equal(await sw(nova, () => document.querySelector('#teaser').muted), true);
    // eight screenshots; one opens large and Escape closes it
    const shots = nova.page.locator('.shot-btn img');
    assert.equal(await shots.count(), 8);
    for (let i = 0; i < 8; i++) await shots.nth(i).scrollIntoViewIfNeeded();
    await nova.page.waitForFunction(() => [...document.querySelectorAll('.shot-btn img')].every((i) => i.complete && i.naturalWidth === 1280), null, { timeout: 10000 });
    await nova.page.click('.shot-btn >> nth=0');
    await nova.page.waitForSelector('#lightbox:not([hidden]) img');
    await nova.page.keyboard.press('Escape');
    await nova.page.waitForSelector('#lightbox', { state: 'hidden' });
    assert.equal(await sw(nova, () => document.documentElement.scrollWidth > window.innerWidth + 1), false);   // nothing sticks out sideways
    await nova.page.evaluate(() => window.scrollTo(0, 0));
    await nova.page.waitForTimeout(300);
    await shot(nova, '00-front-page');
    await nova.page.screenshot({ path: `${OUT}/00-front-page-whole.png`, fullPage: true });
  });
  await step('the wiki is open to everyone: the language, the monsters, the lessons', async () => {
    await nova.page.click('.top-nav >> text=Wiki');
    await nova.page.waitForURL(/\/wiki$/);
    await nova.page.click('.wiki-cards >> text=The spell language');
    await nova.page.waitForURL(/\/wiki\/language$/);
    assert.ok((await nova.page.locator('pre.code').count()) >= 5);
    assert.match(await nova.page.textContent('.wiki-nav a.on'), /The spell language/);
    await shot(nova, '00-wiki-language');
    await nova.page.click('.wiki-nav >> text=Monsters');
    assert.equal(await nova.page.locator('.monster').count(), 12);
    await nova.page.click('.wiki-nav >> text=The Academy');
    assert.equal(await nova.page.locator('table.lessons tbody tr').count(), LESSONS.length);
    assert.match(await nova.page.textContent('.auth'), /Sign in/);
    // on a phone nothing sticks out sideways, on the front page or in the widest wiki page
    await nova.page.setViewportSize({ width: 390, height: 800 });
    for (const path of ['/', '/wiki/language', '/wiki/monsters']) {
      await nova.page.goto(base + path);
      assert.equal(await sw(nova, () => document.documentElement.scrollWidth > window.innerWidth + 1), false, path);
      assert.equal(await nova.page.locator('.auth #sign-in').isVisible(), true, path);
    }
    await nova.page.goto(base + '/');
    await shot(nova, '00-front-page-phone');
    await nova.page.setViewportSize({ width: 1180, height: 760 });
    await nova.page.goto(base + '/');
  });
  await step('"Sign in" takes a member through sign-in into the game, where they are asked for a callsign', async () => {
    await nova.page.click('#sign-in');
    await nova.page.waitForSelector('#callsign-input');
    assert.equal(new URL(nova.page.url()).pathname, '/play');
    await shot(nova, '01-callsign');
  });
  await step('a rude or reserved callsign is refused with a reason; a good one enters the world', async () => {
    await nova.page.fill('#callsign-input', 'admin');
    await nova.page.click('text=Enter the world');
    await nova.page.waitForSelector('#callsign-error:not([hidden])');
    assert.match(await nova.page.textContent('#callsign-error'), /reserved/);
    await nova.page.fill('#callsign-input', 'Nova');
    await nova.page.click('text=Enter the world');
    await nova.page.waitForSelector('#title-online');
    assert.match(await nova.page.textContent('#title-online'), /signed in as Nova/);
    assert.equal(await nova.page.locator('text=/Testing game/').count(), 0);     // members do not get the everything-unlocked game
    await shot(nova, '02-title');
  });
  await step('the game starts in the Academy; progress is saved to the account', async () => {
    await nova.page.click('text=New game');
    await nova.page.waitForSelector('#academy');
    await nova.page.keyboard.press('Escape');
    await nova.page.waitForFunction(() => window.__sw.remote.linked === true);
    await nova.page.waitForFunction(() => window.__sw.remote.sync === 'saved', null, { timeout: 8000 });
    await nova.page.waitForFunction(() => /1 online · saved/.test(document.querySelector('#hud-online')?.textContent ?? ''), null, { timeout: 4000 });
  });
  await step('the second member picks a callsign; a taken one (in any case) is refused', async () => {
    await rune.page.goto(base + '/play');
    await rune.page.waitForSelector('#callsign-input');
    await rune.page.fill('#callsign-input', 'nova');
    await rune.page.click('text=Enter the world');
    await rune.page.waitForSelector('#callsign-error:not([hidden])');
    assert.match(await rune.page.textContent('#callsign-error'), /already has that callsign/);
    await rune.page.fill('#callsign-input', 'Rune_7');
    await rune.page.click('text=Enter the world');
    await rune.page.waitForSelector('#title-online');
    await rune.page.click('text=New game');
    await rune.page.waitForSelector('#academy');
    await rune.page.keyboard.press('Escape');
    await rune.page.waitForFunction(() => window.__sw.remote.linked === true);
  });
  await step('they see each other in the world, with callsigns', async () => {
    await nova.page.waitForFunction(() => [...window.__sw.remote.others.values()].some((o) => o.name === 'Rune_7'));
    await rune.page.waitForFunction(() => [...window.__sw.remote.others.values()].some((o) => o.name === 'Nova'));
    await nova.page.waitForFunction(() => /2 online/.test(document.querySelector('#hud-online')?.textContent ?? ''), null, { timeout: 4000 });
  });
  await step('when one walks, the other sees them move', async () => {
    const before = await sw(rune, () => { const o = [...window.__sw.remote.others.values()].find((q) => q.name === 'Nova'); return { x: o.x, y: o.y }; });
    for (let i = 0; i < 3; i++) { await nova.page.keyboard.press('ArrowRight'); await nova.page.waitForTimeout(260); }
    const mine = await sw(nova, () => ({ x: window.__sw.ws.px, y: window.__sw.ws.py }));
    assert.deepEqual([mine.x - before.x, mine.y - before.y], [3, -3]);
    await rune.page.waitForFunction(([x, y]) => { const o = [...window.__sw.remote.others.values()].find((q) => q.name === 'Nova'); return o && o.x === x && o.y === y; }, [mine.x, mine.y], { timeout: 5000 });
    await rune.page.waitForTimeout(350);
    await shot(rune, '03-rune-sees-nova');
  });
  await step('a preset phrase is seen by the other member', async () => {
    await nova.page.keyboard.press('t');
    await nova.page.waitForSelector('#say');
    assert.equal(await nova.page.locator('#say .btn.phrase').count(), 12);
    await nova.page.click('#say >> text=Party up?');
    await rune.page.waitForFunction(() => { const o = [...window.__sw.remote.others.values()].find((q) => q.name === 'Nova'); return o && window.__sw.remote.me.phrases[o.say] === 'Party up?'; }, null, { timeout: 5000 });
    await rune.page.waitForTimeout(200);
    await shot(rune, '04-phrase-bubble');
  });
  await step('a lesson written on one device is there on another device', async () => {
    await nova.page.keyboard.press('l');
    await nova.page.waitForSelector('#academy');
    await nova.page.click('#academy .tab[data-tab="write"]');
    const power = /power (\d+)/.exec(await nova.page.textContent('#ac-goal'))[1];
    await nova.page.fill('#academy textarea.code', `spell chill: bolt {\n  hit(FROST, ${power})\n}`);
    await nova.page.click('#academy >> text=Check it');
    assert.match(await nova.page.textContent('#ac-feedback'), /Lesson 1 written/);
    await nova.page.keyboard.press('Escape');
    await nova.page.waitForFunction(() => window.__sw.remote.sync === 'saved', null, { timeout: 8000 });
    // "another device": a fresh browser signed in as the same account
    const phone = await member('kc-user-nova', ['member'], 'nova-phone');
    await phone.page.goto(base + '/play');
    await phone.page.waitForSelector('#title-online');
    assert.match(await phone.page.textContent('#title-online'), /signed in as Nova/);      // no second callsign prompt
    await phone.page.click('text=/Continue — level/');
    await phone.page.waitForFunction(() => window.__sw.app.mode === 'world');
    const s = await sw(phone, () => ({ w: window.__sw.app.save.lessons.hit?.write, spells: window.__sw.app.save.spells.length, e: window.__sw.app.save.empties }));
    assert.deepEqual(s, { w: true, spells: 2, e: 1 });
    // the phone took the seat in the world: the first browser is told so
    await nova.page.waitForSelector('#toasts .toast.bad');
    assert.match(await nova.page.textContent('#toasts'), /signed in somewhere else/);
    await phone.ctx.close();
  });
  await step('the spell library: publish, read, star, copy', async () => {
    await rune.page.keyboard.press('k');
    await rune.page.waitForSelector('#library #publish-pick');
    await rune.page.click('#library .btn.primary');
    await rune.page.waitForSelector('#library .lib-item');
    assert.match(await rune.page.textContent('#library .lib-item'), /ember.*by Rune_7/s);
    await rune.page.keyboard.press('Escape');
    // Nova reloads (her first tab lost its seat to the phone) and reads it
    await nova.page.reload();
    await nova.page.waitForSelector('#title-online');
    await nova.page.click('text=/Continue — level/');
    await nova.page.keyboard.press('k');
    await nova.page.waitForSelector('#library .lib-item');
    await nova.page.click('#library .lib-item >> text=Read');
    const code = await nova.page.textContent('#library .lib-item .codeblock');
    assert.match(code, /hit\(FIRE, 60\)/);
    assert.equal(code.includes('#'), false);                                             // comments are not published
    await nova.page.click('#library .lib-item >> text=/☆ 0/');
    await nova.page.waitForSelector('#library .lib-item >> text=/★ 1/');
    await shot(nova, '05-library');
    await nova.page.keyboard.press('Escape');
  });
  // --- a party fight ---------------------------------------------------------------------------------
  const PACK = 1;                                   // the first pack east of Haven: one level-1 Ember Bat, at home on (18, 21)
  const serverSave = (p) => sw(p, async () => (await (await fetch('/api/save?slot=main')).json()));
  const partyRows = (p) => p.page.$$eval('#party .pm', (els) => els.map((e) => e.textContent));

  await step('Nova makes runes from the spell she wrote in lesson 1', async () => {
    await nova.page.keyboard.press('r');
    await nova.page.waitForSelector('#runes');
    await nova.page.click('#runes .cards >> nth=0 >> .card >> nth=1 >> text=Enchant');
    assert.deepEqual(await sw(nova, () => ({ e: window.__sw.app.save.empties, stacks: window.__sw.app.save.stacks.map((x) => [x.name, x.count]), used: !!window.__sw.app.save.lessons.hit.used })), { e: 0, stacks: [['chill', 50]], used: false });
    await nova.page.keyboard.press('Escape');
    await nova.page.waitForFunction(() => window.__sw.remote.linked && [...window.__sw.remote.others.values()].some((o) => o.name === 'Rune_7'));
  });
  await step('the character sheet shows twelve skills as levels and bars, and the hiscores list every player', async () => {
    await nova.page.keyboard.press('c');
    await nova.page.waitForSelector('#character');
    assert.equal(await nova.page.locator('#character .skill[data-skill]').count(), 12);
    assert.match(await nova.page.textContent('#skills-cap'), /^SKILLS — total level \d+$/);
    const tile = nova.page.locator('#character .skill[data-skill="runecrafting"]');
    assert.match(await tile.textContent(), /^.Runecrafting\d+$/u);                               // an icon, a name and a level: the rest is in the tooltip
    assert.match(await tile.getAttribute('title'), /enchant runes · \d+ xp · \d+ to level \d+/);
    await nova.page.getByRole('button', { name: 'Hiscores', exact: true }).click();
    await nova.page.waitForSelector('#hiscores table');
    const board = await nova.page.textContent('#hiscores');
    assert.match(board, /Nova/);
    assert.match(board, /Rune/);
    assert.equal(await nova.page.locator('#hiscores tr.you').count(), 1);
    await shot(nova, '07b-hiscores');
    await nova.page.keyboard.press('Escape');
    await nova.page.waitForFunction(() => document.querySelector('#overlay').hidden);
  });
  await step('clicking another member offers "Invite to party"; they accept with a button, never with text', async () => {
    const at = await sw(nova, () => { const { remote, worldXY, ws } = window.__sw; const o = [...remote.others.values()].find((q) => q.name === 'Rune_7'); const s = worldXY(o.x, o.y); return { x: s.x, y: s.y - 26 * ws.zoom }; });
    await nova.page.mouse.click(at.x, at.y);
    await nova.page.waitForSelector('#member');
    assert.match(await nova.page.textContent('#member'), /Rune_7 · level 1/);
    assert.equal(await nova.page.locator('#member input, #member textarea').count(), 0);            // nothing to type anywhere
    await shot(nova, '06-member');
    await nova.page.click('#member >> text=Invite to party');
    await rune.page.waitForSelector('#ask-invite');
    assert.match(await rune.page.textContent('#ask-invite'), /Nova \(level 1\) invites you to a party\./);
    assert.equal(await rune.page.locator('#ask-invite input, #ask-invite textarea').count(), 0);
    await shot(rune, '07-invitation');
    await rune.page.click('#ask-invite >> text=Accept');
    await nova.page.waitForSelector('#party .pm >> nth=1');
    await rune.page.waitForSelector('#party .pm >> nth=1');
    assert.deepEqual(await partyRows(nova), ['★ NovaL1you', 'Rune_7L1']);
    assert.deepEqual(await partyRows(rune), ['★ NovaL1', 'Rune_7L1you']);
    assert.match(await nova.page.textContent('#toasts'), /Rune_7 joined your party/);
    await shot(nova, '08-party');
  });
  await step('the party walks out to a pack; the leader walks into it and the member is asked "Fight starting — join?"', async () => {
    // packs stroll at random in each browser: keep them at home so both members are where this script expects
    for (const p of [nova, rune]) await sw(p, () => { for (const r of window.__sw.ws.roamers) { r.x = r.fx = r.spawn.x; r.y = r.fy = r.spawn.y; r.next = 1e15; } });
    await walkTo(rune, 13, 20);                                                                     // 5 tiles from the pack: close to the leader, clear of the monster
    await nova.page.waitForFunction(() => { const o = [...window.__sw.remote.others.values()].find((q) => q.name === 'Rune_7'); return o && o.x === 13 && o.y === 20; }, null, { timeout: 6000 });
    await walkTo(nova, 18, 21, async () => (await rune.page.$('#ask-join')) !== null);            // the tile the bat stands on: she bumps into it
    await rune.page.waitForSelector('#ask-join');
    assert.match(await rune.page.textContent('#ask-join'), /Fight starting — join\? Nova walked into Ember Bat L1\./);
    await nova.page.waitForSelector('#ask-gather');
    assert.match(await nova.page.textContent('#ask-gather'), /Gathering your party… 1 member is close enough to join\./);
    assert.equal(await sw(nova, () => window.__sw.app.mode), 'world');                              // nothing starts before the party has answered
    await shot(rune, '09-join-question');
    await rune.page.click('#ask-join >> text=Join the fight');
    for (const p of [nova, rune]) await p.page.waitForFunction(() => window.__sw.app.mode === 'fight' && !!window.__sw.fs.net, null, { timeout: 12000 });
    const seen = await Promise.all([nova, rune].map((p) => sw(p, () => ({ me: window.__sw.fs.me, names: window.__sw.fs.names, units: window.__sw.fs.f.units.map((u) => [u.side, u.maxhp]), rows: [...document.querySelectorAll('#order .sb-row')].map((r) => r.className) }))));
    assert.deepEqual(seen.map((v) => v.me), [0, 1]);
    assert.deepEqual(seen[0].names, ['Nova', 'Rune_7']);
    assert.deepEqual(seen[0].units, [[0, 120], [0, 120], [1, 92]]);                                 // the bat's 58 health grew by 60% for the second member
    assert.deepEqual(seen[0].units, seen[1].units);
    assert.deepEqual([seen[0].rows, seen[1].rows], [['sb-row me', 'sb-row ally', 'sb-row'], ['sb-row ally', 'sb-row me', 'sb-row']]);
  });
  await step('they win it together, each from their own screen; whoever is not choosing sees who everyone is waiting for', async () => {
    for (const p of [nova, rune]) { await p.page.keyboard.press('f'); await p.page.keyboard.press('f'); }   // fastest animation
    const waits = { nova: '', rune: '' };
    const turns = { nova: 0, rune: 0 };
    const banner = (p) => sw(p, () => (document.querySelector('#fwait').hidden ? '' : document.querySelector('#fwait').textContent));
    for (let i = 0; i < 900; i++) {
      let done = 0;
      for (const p of [nova, rune]) {
        if (await p.page.$('#report')) { done++; continue; }
        if (!(await sw(p, () => window.__sw.inputReady()))) continue;
        // it is this member's turn. A person takes a moment to choose: meanwhile the other screen says who everyone waits for
        const other = p === nova ? rune : nova;
        if (!waits[other.tag]) {
          // the other screen may still say "Sending your move…" for a moment, until the server's answer to their own move arrives
          await other.page.waitForFunction(() => { const w = document.querySelector('#fwait'); return !w.hidden && /^Waiting for your ally/.test(w.textContent); }, null, { timeout: 20000 });
          waits[other.tag] = await banner(other);
          assert.equal(await sw(other, () => window.__sw.inputReady()), false);                      // and cannot choose themselves
          if (other === nova) await shot(other, '10-waiting-for-ally');
        }
        // Nova's frost bolt can fell this bat in one cast. She waits on her first turn, so that her ally gets to act too
        if (p === nova && turns.nova === 0) await p.page.keyboard.press('Space'); else await takeTurn(p);
        turns[p.tag]++;
      }
      if (done === 2) break;
      await nova.page.waitForTimeout(70);
    }
    assert.match(waits.nova, /Waiting for your ally: Rune_7 is choosing…/);
    assert.match(waits.rune, /Waiting for your ally: Nova is choosing…/);
    assert.ok(turns.nova >= 1 && turns.rune >= 1, JSON.stringify(turns));
    for (const p of [nova, rune]) {
      await p.page.waitForSelector('#report');
      const text = await p.page.textContent('#report');
      assert.match(text, /VICTORY/, p.tag);
      assert.match(text, p === nova ? /Party fight with Rune_7\. The server ran it and saved your result/ : /Party fight with Nova\./);
      assert.match(text, /\+\d+ xp/);
      assert.match(text, /First win over an Ember Bat/);
      assert.match(text, /Replay check ✓ .*every state hash matched the server's/);
    }
    // the fourth step of lesson 1 ("use it in a fight") was finished by the server, for the member who cast the rune
    assert.match(await nova.page.textContent('#report'), /★ Used in a real fight: Your first spell\. \+30 xp/);
    assert.doesNotMatch(await rune.page.textContent('#report'), /Used in a real fight/);
    await shot(nova, '11-party-victory');
    await shot(rune, '12-party-victory-ally');
  });
  await step('both received their own rewards, and the server holds exactly what each browser shows', async () => {
    for (const p of [nova, rune]) {
      await p.page.click('#report >> text=Continue');
      await p.page.waitForFunction(() => window.__sw.app.mode === 'world' && window.__sw.remote.sync === 'saved', null, { timeout: 8000 });
    }
    const pick = (s) => ({ xp: s.xp, level: s.level, wins: s.wins, fights: s.fights, hides: s.hides, seen: s.seen, used: !!s.lessons.hit?.used, runes: s.stacks.map((x) => x.count), defeated: s.defeated });
    const local = await Promise.all([nova, rune].map((p) => sw(p, () => window.__sw.app.save)));
    const server = await Promise.all([nova, rune].map((p) => serverSave(p)));
    assert.deepEqual(server.map((r) => pick(r.save)), local.map(pick));
    const [n, r] = local.map(pick);
    assert.deepEqual([n.wins, n.fights, n.seen, n.defeated, n.used], [1, 1, ['ember_bat'], [PACK], true]);
    assert.deepEqual([r.wins, r.fights, r.seen, r.defeated, r.used], [1, 1, ['ember_bat'], [PACK], false]);
    // the kill (8) and the first win over a bat (40) for both; for Nova also lesson 1 used (30), on top of the 20 her lesson paid
    assert.deepEqual([n.xp, r.xp], [20 + 8 + 40 + 30, 8 + 40]);
    assert.ok(n.runes[0] < 50 && n.runes[0] >= 40, `Nova's runes ${n.runes}`);                        // she paid with her own runes
    assert.deepEqual(r.runes, []);                                                                   // he had none: the staff only
    assert.ok(n.hides >= 1 && r.hides >= 1 && n.level >= 2 && r.level >= 2);
    // the world shows the new levels, and the party is still together
    await nova.page.waitForFunction(() => [...window.__sw.remote.others.values()].some((o) => o.name === 'Rune_7' && o.level >= 2));
    assert.deepEqual((await partyRows(rune)).map((t) => t.replace(/L\d+/, 'L')), ['★ NovaL', 'Rune_7Lyou']);
  });
  await step('leaving the party ends it for both', async () => {
    await rune.page.click('#party >> text=Leave party');
    await rune.page.waitForSelector('#party', { state: 'hidden' });
    await nova.page.waitForSelector('#party', { state: 'hidden' });
  });

  await step('an account without membership plays the free game: its chip, members\' lessons, the members panel, the server\'s limit', async () => {
    const guest = await member('kc-user-guest', ['free'], 'guest');
    await guest.page.goto(base + '/play');
    await guest.page.waitForSelector('#callsign-input');
    await guest.page.fill('#callsign-input', 'Guest');
    await guest.page.click('text=Enter the world');
    await guest.page.waitForSelector('#title-online');
    assert.match(await guest.page.textContent('#title-online'), /Free game · to level 4 · signed in as Guest/);
    await guest.page.click('text=New game');
    await guest.page.waitForSelector('#academy');
    // the Academy: six lessons to take, the rest marked for members, and a click on one says what membership gives
    assert.equal(await guest.page.locator('#academy .ac-item.members').count(), LESSONS.length - 6);
    assert.equal(await guest.page.locator('#academy .ac-item:not(.members)').count(), 6);
    await guest.page.locator('#academy .ac-item.members').first().click();
    await guest.page.waitForSelector('#members');
    const pitch = await guest.page.textContent('#members');
    assert.match(pitch, /Free game: level 4, lessons 1–6\./);
    assert.match(pitch, new RegExp(`All ${LESSONS.length} lessons`));
    assert.match(pitch, /Coded gear/);
    assert.ok(pitch.length < 440, `the members panel is short: ${pitch.length} characters`);
    assert.equal(await guest.page.getAttribute('#join-link', 'href'), '/premium');               // through the server, so the payment finds this account again
    assert.match(pitch, /Premium switches on by itself once paid\./);
    await shot(guest, '13-free-members');
    await guest.page.keyboard.press('Escape');
    await guest.page.waitForFunction(() => document.querySelector('#overlay').hidden);
    // in the world: the chip in the HUD opens the same panel, and the save carries the tier
    await guest.page.waitForFunction(() => window.__sw.remote.sync === 'saved', null, { timeout: 8000 });
    assert.equal(await sw(guest, () => window.__sw.app.save.free), true);
    assert.equal((await guest.page.textContent('#free-chip')).trim(), 'FREE');
    await guest.page.click('#free-chip');
    await guest.page.waitForSelector('#members');
    await guest.page.keyboard.press('Escape');
    // xp past the limit: the level stays, the report says so, and the xp is kept
    const capped = await sw(guest, () => {
      const s = window.__sw.app.save;
      s.xp = 20 * 6 * 7; s.level = 4;                                                           // a level 7's xp on a free account
      return { level: s.level, xp: s.xp };
    });
    assert.deepEqual(capped, { level: 4, xp: 840 });
    await guest.page.keyboard.press('c');
    await guest.page.waitForSelector('#character');
    assert.match(await guest.page.textContent('#character .banner'), /Level 4 · free limit · \d+ xp kept/);
    assert.match(await guest.page.textContent('#character'), /EQUIPMENT — coded gear is for members/);
    await shot(guest, '13b-free-character');
    await guest.page.keyboard.press('Escape');
    // the server holds the same line, whatever a browser sends
    const refused = await sw(guest, async () => {
      const me = await (await fetch('/api/me')).json();
      const cur = await (await fetch('/api/save?slot=main')).json();
      const r = await fetch('/api/save?slot=main', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrf }, body: JSON.stringify({ rev: cur.rev, save: { ...cur.save, level: 5 } }) });
      return { status: r.status, body: await r.json(), free: me.free };
    });
    assert.deepEqual([refused.status, refused.body.limit, refused.free], [403, true, true]);
    assert.match(refused.body.why, /stops at level 4/);
    await guest.ctx.close();
  });
  await step('a free player pays for premium: the game unlocks on the open page, with no reload and no new sign-in', async () => {
    const buyer = await member('kc-user-buyer', [], 'buyer');
    await buyer.page.goto(base + '/play');
    await buyer.page.waitForSelector('#callsign-input');
    await buyer.page.fill('#callsign-input', 'Buyer');
    await buyer.page.click('text=Enter the world');
    await buyer.page.waitForSelector('#title-online');
    await buyer.page.click('text=New game');
    await buyer.page.waitForSelector('#academy');
    await buyer.page.keyboard.press('Escape');
    await buyer.page.waitForSelector('#free-chip');
    await buyer.page.waitForFunction(() => window.__sw.remote.linked === true);
    // "Get premium" leads to the payment page with a reference; the stand-in for Stripe then reports that payment
    const go = await buyer.ctx.request.get(base + '/premium', { maxRedirects: 0 });
    assert.equal(go.status(), 302);
    const ref = new URL(go.headers().location).searchParams.get('client_reference_id');
    assert.match(ref, /^[A-Za-z0-9_-]{32}$/);
    const raw = JSON.stringify({ id: 'evt_hosted_1', type: 'checkout.session.completed', data: { object: { id: 'cs_hosted_1', payment_status: 'paid', client_reference_id: ref, customer: 'cus_h', subscription: null, payment_intent: 'pi_h' } } });
    const r = await fetch(base + '/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sign(HOOK_SECRET, raw, Math.floor(Date.now() / 1000)) }, body: raw });
    assert.equal(r.status, 200);
    await buyer.page.waitForFunction(() => !document.querySelector('#free-chip'), null, { timeout: 5000 });
    await buyer.page.waitForFunction(() => /Premium is on/.test(document.querySelector('#toasts')?.textContent ?? ''), null, { timeout: 5000 });
    assert.equal(await sw(buyer, () => 'free' in window.__sw.app.save), false);
    await shot(buyer, '13c-premium-on');
    // the Academy has opened up, and the server takes a save past the free limit
    await buyer.page.keyboard.press('l');
    await buyer.page.waitForSelector('#academy');
    assert.equal(await buyer.page.locator('#academy .ac-item.members').count(), 0);
    await buyer.page.keyboard.press('Escape');
    await buyer.page.waitForFunction(() => window.__sw.remote.sync === 'saved', null, { timeout: 8000 });   // the game has stored its own save first
    const saved = await sw(buyer, async () => {
      const me = await (await fetch('/api/me')).json();
      const cur = await (await fetch('/api/save?slot=main')).json();
      const res = await fetch('/api/save?slot=main', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrf }, body: JSON.stringify({ rev: cur.rev, save: { ...cur.save, level: 6 } }) });
      return { status: res.status, free: me.free, premium: me.premium };
    });
    assert.deepEqual(saved, { status: 200, free: false, premium: true });
    await buyer.ctx.close();
  });
  await step('a coach sees the testing game', async () => {
    const coach = await member('kc-user-coach', ['coach'], 'coach');
    await coach.page.goto(base + '/play');
    await coach.page.waitForSelector('#callsign-input');
    await coach.page.fill('#callsign-input', 'Mentor');
    await coach.page.click('text=Enter the world');
    await coach.page.waitForSelector('#title-online');
    assert.equal(await coach.page.locator('text=/Testing game/').count(), 1);
    // signed in, the front page offers "Play now" at the top right, and it goes straight into the game
    await coach.page.goto(base + '/');
    const where = await coach.page.locator('.auth #play-now').boundingBox();
    assert.ok(where.x > 1180 * 0.7 && where.y < 70, JSON.stringify(where));
    assert.match(await coach.page.textContent('.auth'), /Play now/);
    assert.equal(await coach.page.locator('#sign-in').count(), 0);
    await shot(coach, '14-front-page-member');
    await coach.page.click('#play-now');
    await coach.page.waitForSelector('#title-online');
    assert.equal(new URL(coach.page.url()).pathname, '/play');
    assert.match(await coach.page.textContent('#title-online'), /signed in as Mentor/);
    await coach.ctx.close();
  });
  await step('signing out ends the session', async () => {
    await rune.page.click('text=Menu');
    await rune.page.click('#menu >> text=Sign out');
    await rune.page.waitForURL(/\/realms\/labs\/logout/);
    const r = await rune.page.goto(base + '/api/me');
    assert.equal(r.status(), 401);
  });
  // refusals are asked for on purpose (the non-member page is a 403, the signed-out check a 401): those are expected
  assert.deepEqual(errors.filter((e) => !/status of 40[13] /.test(e)), []);
} catch (e) {
  console.log(results.join('\n'));
  console.log('page errors:', errors);
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
  await app.close();
  await idp.close();
  rmSync(dir, { recursive: true, force: true });
}
if (!process.exitCode) { console.log(results.join('\n')); console.log(`\n${results.length} steps passed, no page errors.`); }
