// Progress for Rat Pack: only lessons whose spell the server judged itself, only with the hub's token, nothing personal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server/app.ts';
import type { Running } from '../src/server/app.ts';
import { configFromEnv } from '../src/server/config.ts';
import { Store } from '../src/server/store.ts';
import { uidOf } from '../src/server/cookies.ts';
import { newGame } from '../src/core/game/save.ts';
import type { Save } from '../src/core/game/save.ts';
import { completeWrite, keepSpell } from '../src/core/game/progress.ts';
import { LESSONS } from '../src/core/learn/lessons.ts';
import { variantOf } from '../src/core/learn/state.ts';
import { provenLessons } from '../src/core/learn/verify.ts';
import { startFakeIdp, Jar } from './helpers/fake-idp.ts';
import type { FakeIdp } from './helpers/fake-idp.ts';

const TOKEN = 'hub-token-hub-token-hub-token-0123456789';
const env = (issuer: string, dir: string, more: Record<string, string> = {}) => ({ SW_BASE_URL: 'http://127.0.0.1:1', SW_OIDC_ISSUER: issuer, SW_SESSION_SECRET: 'test-secret-test-secret-test-secret-0123', SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client', ...more });
let idp: FakeIdp, app: Running, base: string, dir: string;

before(async () => {
  idp = await startFakeIdp();
  dir = mkdtempSync(join(tmpdir(), 'spellwire-hub-'));
  const probe = await startServer({ ...configFromEnv(env(idp.issuer, dir)), port: 0 });
  const port = probe.port;
  await probe.close();
  base = `http://127.0.0.1:${port}`;
  app = await startServer({ ...configFromEnv(env(idp.issuer, dir, { SW_BASE_URL: base, SW_HUB_TOKEN: TOKEN })), port });
});
after(async () => { await app.close(); await idp.close(); rmSync(dir, { recursive: true, force: true }); });

const ask = (sub: string, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }, method = 'GET') =>
  fetch(`${base}/api/internal/progress${sub === '' ? '' : `?sub=${encodeURIComponent(sub)}`}`, { headers, method });
/** Writes lesson i the way the Academy does: the student's version of the task, passed and kept in the spellbook. */
const write = (s: Save, i: number) => { const l = LESSONS[i]; completeWrite(s, l.id); keepSpell(s, l.write(variantOf(s, l, false)).solution); };

test('every lesson written in the Academy is proven by the save it leaves, in every version of its task', () => {
  for (const seed of [0, 8, 16]) {
    const s = newGame(seed);
    LESSONS.forEach((_, i) => write(s, i));
    assert.deepEqual(provenLessons(s), LESSONS.map((l) => l.id), `seed ${seed}`);
  }
});

test('a mark without the spell proves nothing, nor does a spell that does something else, nor a spell without the mark', () => {
  const s = newGame(1);
  LESSONS.forEach((l) => completeWrite(s, l.id));
  assert.deepEqual(provenLessons(s), []);
  s.spells.push({ id: 90, src: 'spell chill: bolt {\n  hit(FROST, 1)\n}' });
  assert.deepEqual(provenLessons(s), []);
  const t = newGame(1);
  keepSpell(t, LESSONS[0].write(0).solution);
  assert.deepEqual(provenLessons(t), []);
});

test('a save full of heavy spells is judged quickly', () => {
  const s = newGame(1);
  LESSONS.forEach((l) => completeWrite(s, l.id));
  for (const l of LESSONS) for (let n = 0; n < 24; n++) {
    const t = l.write(0);
    s.spells.push({ id: 100 + s.spells.length, src: `spell ${t.name}: ${t.type ?? 'bolt'} {\n${'  let a = 1\n'.repeat(1)}  while true { a = a + ${n} }\n${'# x\n'.repeat(900)}}` });
  }
  const t0 = performance.now();
  assert.deepEqual(provenLessons(s), []);
  assert.ok(performance.now() - t0 < 1000, `${Math.round(performance.now() - t0)} ms`);
});

test('the hub reads what the server has proven, with a date, and it stays when the spell is gone', async () => {
  idp.user = { sub: 'hub-student', roles: ['member'] }; idp.tamper = null;
  const j = new Jar(base);
  assert.equal((await j.signIn()).status, 200);
  assert.equal((await ask('hub-student')).status, 404);                          // signed in, never saved
  const s = newGame(5);
  const put = async (rev: number) => assert.equal((await j.post('/api/save?slot=main', { rev, save: s }, 'PUT')).status, 200);
  await put(0);
  assert.deepEqual(await (await ask('hub-student')).json(), { lessons_done: [], totals: { lessons: LESSONS.length } });
  write(s, 0);
  completeWrite(s, LESSONS[1].id);                                               // marked, but no such spell
  await put(1);
  const r = await ask('hub-student');
  const body = (await r.json()) as { lessons_done: { lesson: string; title: string; completed_at: string }[] };
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(body.lessons_done.map((l) => [l.lesson, l.title]), [['hit', 'Your first spell']]);
  assert.ok(Math.abs(Date.parse(body.lessons_done[0].completed_at) - Date.now()) < 60_000);
  s.spells = [];
  await put(2);
  assert.deepEqual(await (await ask('hub-student')).json(), body);
});

test('a save from before the server kept count is read too, without a made-up date', async () => {
  const uid = uidOf('hub-old');
  const old = new Store(dir);
  const s = newGame(3);
  write(s, 0); write(s, 1);
  await old.replaceSave(uid, 'main', s);
  rmSync(join(dir, 'saves', uid, 'lessons.json'));
  const dates = async () => ((await (await ask('hub-old')).json()) as { lessons_done: { lesson: string; completed_at: string | null }[] }).lessons_done.map((l) => [l.lesson, l.completed_at]);
  assert.deepEqual(await dates(), [['hit', null], ['let', null]]);
  // the same when a new save comes in before the hub asks: only the new lesson gets a date
  rmSync(join(dir, 'saves', uid, 'lessons.json'));
  write(s, 2);
  await old.replaceSave(uid, 'main', s);
  const after = await dates();
  assert.deepEqual(after.slice(0, 2), [['hit', null], ['let', null]]);
  assert.equal(after[2][0], 'if');
  assert.equal(typeof after[2][1], 'string');
});

test('only the hub gets in: no token, a wrong one, a browser session, a bad question', async () => {
  for (const h of [{}, { authorization: 'Bearer ' }, { authorization: `Bearer ${TOKEN}x` }, { authorization: TOKEN }] as Record<string, string>[]) assert.equal((await ask('hub-student', h)).status, 401);
  for (const bad of ['', '../x', 'a b', 'a'.repeat(65)]) assert.equal((await ask(bad)).status, 400, bad);
  assert.equal((await ask('nobody')).status, 404);
  assert.equal((await ask('hub-student', { authorization: `Bearer ${TOKEN}` }, 'POST')).status, 405);
  assert.throws(() => configFromEnv(env(idp.issuer, dir, { SW_HUB_TOKEN: 'short' })), /SW_HUB_TOKEN/);
  const off = await startServer({ ...configFromEnv(env(idp.issuer, dir)), port: 0 });
  try { assert.equal((await fetch(`http://127.0.0.1:${off.port}/api/internal/progress?sub=x`, { headers: { authorization: 'Bearer ' } })).status, 503); } finally { await off.close(); }
});
