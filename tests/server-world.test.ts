// The hosted server, part two: callsigns, the live world over WebSocket, and the spell library.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../src/server/app.ts';
import type { Running } from '../src/server/app.ts';
import { configFromEnv } from '../src/server/config.ts';
import { PHRASES } from '../src/server/names.ts';
import { makeWorld, isWalkable } from '../src/core/game/world.ts';
import { newGame } from '../src/core/game/save.ts';
import { startFakeIdp, Jar } from './helpers/fake-idp.ts';
import type { FakeIdp } from './helpers/fake-idp.ts';

const SECRET = 'test-secret-test-secret-test-secret-0123';
let idp: FakeIdp, app: Running, base: string, dir: string;

before(async () => {
  idp = await startFakeIdp();
  dir = mkdtempSync(join(tmpdir(), 'spellwire-test-'));
  const probe = await startServer({ ...configFromEnv({ SW_BASE_URL: 'http://127.0.0.1:1', SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port: 0 });
  const port = probe.port;
  await probe.close();
  app = await startServer({ ...configFromEnv({ SW_BASE_URL: `http://127.0.0.1:${port}`, SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port });
  base = `http://127.0.0.1:${port}`;
});
after(async () => { await app.close(); await idp.close(); rmSync(dir, { recursive: true, force: true }); });

const as = async (sub: string, roles: string[]): Promise<Jar> => { idp.user = { sub, roles }; idp.tamper = null; const j = new Jar(base); const r = await j.signIn(); assert.equal(r.status, 200, `sign-in as ${sub} ended with ${r.status}`); return j; };

// --- helpers -----------------------------------------------------------------------------------

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Polls until the predicate holds, or fails after `ms`. */
async function waitFor(pred: () => boolean | Promise<boolean>, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms`);
    await sleep(10);
  }
}
/** Fails if the promise does not settle within `ms`. */
async function within<T>(p: Promise<T>, ms = 2000): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`no answer in ${ms} ms`)), ms); })]);
  } finally { clearTimeout(t); }
}

type Msg = Record<string, any>;
/** One WebSocket client. Every message the server sends is kept, in order. */
class Sock {
  msgs: Msg[] = [];
  closed: Promise<number>;
  ws: WebSocket;
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (d) => { try { this.msgs.push(JSON.parse(String(d))); } catch { this.msgs.push({ t: '?raw' }); } });
    ws.on('error', () => { /* a refused or closed socket: the tests look at close and messages */ });
    this.closed = new Promise((r) => ws.once('close', (code: number) => r(code)));
  }
  get id(): number { return this.find('you')?.id ?? -1; }
  find(t: string): Msg | undefined { return this.msgs.find((m) => m.t === t); }
  findAll(t: string): Msg[] { return this.msgs.filter((m) => m.t === t); }
  send(v: unknown) { this.ws.send(JSON.stringify(v)); }
}

const opened: Sock[] = [];
const wsUrl = () => `${base.replace('http', 'ws')}/ws`;

/** Tries to open the live world with these headers. Resolves with the socket, or with the HTTP status it was refused with. */
function open(headers: Record<string, string>): Promise<{ sock?: Sock; status: number | null }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl(), { headers });
    const sock = new Sock(ws);
    ws.once('open', () => { opened.push(sock); resolve({ sock, status: 101 }); });
    ws.once('unexpected-response', (_req, res) => { resolve({ status: res.statusCode ?? null }); ws.terminate(); });
    ws.once('error', () => resolve({ status: null }));
  });
}

/** Opens the live world as this member and waits until the server has let them in. */
async function connect(j: Jar): Promise<Sock> {
  const r = await open({ cookie: `sw_session=${j.cookies.get('sw_session')}`, origin: base });
  assert.ok(r.sock, `the live world refused the member with ${r.status}`);
  await waitFor(() => r.sock!.find('you') !== undefined);
  return r.sock;
}

/** Everything of a given mover that the sockets have been told about, as [id, x, y]. */
const mvOf = (s: Sock, id: number): number[][] => s.findAll('mv').flatMap((m) => m.list as number[][]).filter((e) => e[0] === id);

let who = 0;
let seq = 0;
/** A new member with a fresh Keycloak subject, so the per-member limits start empty. */
const member = (roles: string[] = ['member']) => as(`m-${++who}`, roles);
/** A new member with a callsign already chosen. */
async function named(callsign?: string): Promise<{ j: Jar; name: string }> {
  const j = await member();
  const name = callsign ?? `Rook${++seq}`;
  const r = await j.post('/api/callsign', { callsign: name });
  assert.equal(r.status, 200, `callsign ${name}`);
  return { j, name };
}

afterEach(async () => {
  for (const s of opened.splice(0)) s.ws.terminate();
  await waitFor(() => app.hub.online() === 0, 3000);
});

type Entry = { id: number; by: string; name: string; type: string; element: number; src: string; words: string[]; stars: number; starred: boolean; mine: boolean };
const library = async (j: Jar): Promise<Entry[]> => ((await (await j.go('/api/library')).json()) as { list: Entry[] }).list;
const publish = (j: Jar, src: string) => j.post('/api/library', { do: 'publish', src });
const spellOf = (list: Entry[], id: number) => list.find((e) => e.id === id);

// --- callsigns -----------------------------------------------------------------------------------

test('callsigns: bad ones are refused with a reason, whatever the shape, reserved or rude', async () => {
  // each attempt is a new member, so the callsign limit never gets in the way
  for (const bad of ['ab', 'a'.repeat(17), '1abc', 'my name', 'Nova!', 'admin', 'Staff', 'Uncle_Rat', 'xssrat99', 'Spellwire', 'sh1t_wizard', 'F-U-C-K', 42]) {
    const j = await member();
    const r = await j.post('/api/callsign', { callsign: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(typeof ((await r.json()) as { why?: unknown }).why, 'string', JSON.stringify(bad));
    assert.equal(((await (await j.go('/api/me')).json()) as { callsign: unknown }).callsign, null, JSON.stringify(bad));
  }
});

test('callsigns: a good one is kept and shows in /api/me; a taken one is 409 without case; the old name is then free', async () => {
  const x = await member(), y = await member();
  const set = (j: Jar, callsign: string) => j.post('/api/callsign', { callsign });
  const ok = await set(x, 'Nova');
  assert.deepEqual([ok.status, await ok.json()], [200, { callsign: 'Nova' }]);
  assert.equal(((await (await x.go('/api/me')).json()) as { callsign: string }).callsign, 'Nova');
  assert.equal((await set(x, 'Nova')).status, 200);                    // the same member may keep it
  const taken = await set(y, 'nova');
  assert.equal(taken.status, 409);
  assert.equal(typeof ((await taken.json()) as { why?: unknown }).why, 'string');
  assert.equal((await set(x, 'Comet')).status, 200);                   // change it
  assert.equal((await set(y, 'nova')).status, 200);                    // the old name is free for someone else now
  assert.equal(((await (await y.go('/api/me')).json()) as { callsign: string }).callsign, 'nova');
});

test('callsigns: without the token or with a wrong Origin it is 403 and nothing changes', async () => {
  const c = await member();
  const token = await c.csrf();
  const body = JSON.stringify({ callsign: 'Vesper' });
  const json = { 'content-type': 'application/json' };
  assert.equal((await c.go('/api/callsign', { method: 'POST', body, headers: { ...json, origin: base } })).status, 403);
  assert.equal((await c.go('/api/callsign', { method: 'POST', body, headers: { ...json, origin: 'https://evil.example', 'x-csrf-token': token } })).status, 403);
  assert.equal((await c.go('/api/callsign', { method: 'POST', body, headers: { ...json, 'x-csrf-token': token } })).status, 403);
  assert.equal(((await (await c.go('/api/me')).json()) as { callsign: unknown }).callsign, null);
});

// --- the live world ----------------------------------------------------------------------------

test('the live world only opens for a signed-in member with a callsign, and only from our own page', async () => {
  const a = await named();
  const cookie = `sw_session=${a.j.cookies.get('sw_session')}`;
  assert.equal((await open({ origin: base })).status, 401);                           // no session
  assert.equal((await open({ cookie, origin: 'https://evil.example' })).status, 403); // wrong origin
  assert.equal((await open({ cookie })).status, 403);                                 // no origin at all
  const nameless = await member();                                                    // signed in, no callsign yet
  assert.equal((await open({ cookie: `sw_session=${nameless.cookies.get('sw_session')}`, origin: base })).status, 409);
  const ok = await open({ cookie, origin: base });
  assert.ok(ok.sock, 'the member with a callsign gets in');
  opened.push(ok.sock);
});

test('on connect a member gets the phrases and the others; everyone already online hears about the newcomer', async () => {
  const a = await named(), b = await named();
  const sa = await connect(a.j);
  const you = sa.find('you')!;
  assert.equal(you.phrases.length, 12);
  assert.deepEqual(you.phrases, PHRASES);
  assert.deepEqual(you.list, []);
  const sb = await connect(b.j);
  await waitFor(() => sa.findAll('in').some((m) => m.p.id === sb.id));
  const inB = sa.findAll('in').find((m) => m.p.id === sb.id)!;
  assert.deepEqual(inB.p, { id: sb.id, n: b.name, l: 1, x: 7, y: 17, g: -1, b: 0 });
  assert.deepEqual(sb.find('you')!.list, [{ id: sa.id, n: a.name, l: 1, x: 7, y: 17, g: -1, b: 0 }]);
  assert.equal(sa.findAll('in').some((m) => m.p.id === sa.id), false);  // nobody is told about themselves
});

test('positions: a walkable tile is shared with everyone; a wall, a tile off the map or a bad number is ignored', async () => {
  const a = await named(), b = await named();
  const sa = await connect(a.j), sb = await connect(b.j);
  const ida = sa.id;
  sa.send({ t: 'pos', x: 8, y: 17 });
  await waitFor(() => mvOf(sb, ida).some((e) => e[1] === 8 && e[2] === 17));
  await waitFor(() => mvOf(sa, ida).some((e) => e[1] === 8 && e[2] === 17));  // the sender hears it too

  const w = makeWorld();
  const wall = w.tiles.findIndex((t) => !isWalkable(t));
  assert.ok(wall >= 0, 'the map has a wall');
  const bad = [{ x: 0, y: 0 }, { x: -1, y: 5 }, { x: 9999, y: 1 }, { x: 1.5, y: 2 }, { x: '8', y: 17 }, { x: wall % w.w, y: Math.floor(wall / w.w) }];
  for (const p of bad) sa.send({ t: 'pos', ...p });
  sa.send({ t: 'pos', x: 8, y: 16 });                                           // a good one after them, as a marker
  await waitFor(() => mvOf(sb, ida).some((e) => e[1] === 8 && e[2] === 16));
  assert.deepEqual(mvOf(sb, ida), [[ida, 8, 17], [ida, 8, 16]]);
  assert.deepEqual(mvOf(sa, ida), [[ida, 8, 17], [ida, 8, 16]]);
});

test('phrases: a number in the list goes to everyone; a number outside it is ignored; a second one within 1.5 s is ignored', async () => {
  const a = await named(), b = await named();
  const sa = await connect(a.j), sb = await connect(b.j);
  const ida = sa.id;
  for (const k of [12, -1, 1.5, '3']) sa.send({ t: 'say', k });
  await sleep(200);
  assert.equal(sb.findAll('say').length, 0);
  const t0 = Date.now();
  sa.send({ t: 'say', k: 0 });
  await waitFor(() => sb.findAll('say').length === 1);
  assert.deepEqual(sb.findAll('say')[0], { t: 'say', id: ida, k: 0 });
  await waitFor(() => sa.findAll('say').length === 1);                          // the sender hears it too
  sa.send({ t: 'say', k: 5 });                                                  // inside the gap: ignored
  await sleep(300);
  assert.equal(sb.findAll('say').length, 1);
  await sleep(Math.max(0, 1600 - (Date.now() - t0)));
  sa.send({ t: 'say', k: 11 });
  await waitFor(() => sb.findAll('say').length === 2);
  assert.deepEqual(sb.findAll('say').map((m) => m.k), [0, 11]);
  assert.deepEqual(sa.findAll('say').map((m) => m.k), [0, 11]);
});

test('busy and gem are relayed to the others, never back to the sender; bad values are ignored', async () => {
  const a = await named(), b = await named();
  const sa = await connect(a.j), sb = await connect(b.j);
  const ida = sa.id;
  sa.send({ t: 'busy', v: 2 });
  await waitFor(() => sb.findAll('busy').length === 1);
  assert.deepEqual(sb.findAll('busy'), [{ t: 'busy', id: ida, v: 2 }]);
  for (const v of [3, -1, 1.5, '1']) sa.send({ t: 'busy', v });
  sa.send({ t: 'busy', v: 0 });
  await waitFor(() => sb.findAll('busy').length === 2);
  assert.deepEqual(sb.findAll('busy').map((m) => m.v), [2, 0]);

  sa.send({ t: 'gem', g: 5 });
  await waitFor(() => sb.findAll('gem').length === 1);
  for (const g of [6, -2, 2.5, 'x']) sa.send({ t: 'gem', g });
  sa.send({ t: 'gem', g: -1 });
  await waitFor(() => sb.findAll('gem').length === 2);
  assert.deepEqual(sb.findAll('gem'), [{ t: 'gem', id: ida, g: 5 }, { t: 'gem', id: ida, g: -1 }]);

  assert.equal(sa.findAll('busy').length, 0);
  assert.equal(sa.findAll('gem').length, 0);
  assert.equal(sb.findAll('busy').length, 2);
});

test('garbage never crashes the server: not JSON, a JSON array, a 2 kB message', async () => {
  const a = await named();
  const sa = await connect(a.j);
  sa.ws.send('not json');
  sa.ws.send('[1,2,3]');
  sa.ws.send('x'.repeat(2048));
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  const b = await named();
  const sb = await connect(b.j);                                                 // a new connection still works
  assert.ok(sb.find('you'));
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
});

test('when a member disconnects the others get out', async () => {
  const a = await named(), b = await named();
  const sa = await connect(a.j), sb = await connect(b.j);
  const ida = sa.id;
  sa.ws.close();
  await waitFor(() => sb.findAll('out').some((m) => m.id === ida));
  assert.deepEqual(sb.findAll('out'), [{ t: 'out', id: ida }]);
});

test('one live connection per member: a second one takes over and the others never see two of them', async () => {
  const a = await named(), b = await named();
  const s1 = await connect(a.j);
  const sb = await connect(b.j);
  const old = s1.id;
  const s2 = await connect(a.j);
  await waitFor(() => s1.find('bye') !== undefined);
  const bye = s1.find('bye');
  assert.ok(bye, 'the first socket is told it was replaced');
  assert.equal(typeof bye.why, 'string');
  assert.ok(bye.why.length > 0);
  await within(s1.closed);
  await waitFor(() => sb.findAll('out').some((m) => m.id === old));
  const roster = new Map<number, string>();
  for (const m of sb.msgs) {
    if (m.t === 'you') for (const p of m.list) roster.set(p.id, p.n);
    if (m.t === 'in') roster.set(m.p.id, m.p.n);
    if (m.t === 'out') roster.delete(m.id);
  }
  assert.equal([...roster.values()].filter((n) => n === a.name).length, 1);
  assert.equal(roster.get(s2.id), a.name);
  assert.equal(roster.has(old), false);
  const me = (await (await a.j.go('/api/me')).json()) as { online: number };
  assert.equal(me.online, 2);
});

test('more than 20 messages in one second gets the socket closed', async () => {
  const a = await named();
  const sa = await connect(a.j);
  for (let i = 0; i < 25; i++) sa.send({ t: 'busy', v: 1 + (i % 2) });
  await within(sa.closed);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
});

test('GET /api/me counts open connections', async () => {
  const a = await named(), b = await named();
  const online = async () => ((await (await a.j.go('/api/me')).json()) as { online: number }).online;
  assert.equal(await online(), 0);
  const sa = await connect(a.j);
  const sb = await connect(b.j);
  assert.equal(await online(), 2);
  sb.ws.terminate();
  await waitFor(async () => (await online()) === 1);
  assert.ok(sa.find('you'));
});

// --- the spell library ---------------------------------------------------------------------------

test('publishing needs a callsign first', async () => {
  const j = await member();
  const r = await publish(j, 'spell ember: bolt {\n  hit(FIRE, 40)\n}');
  assert.equal(r.status, 400);
  const body = (await r.json()) as { ok: boolean; why: string };
  assert.equal(body.ok, false);
  assert.equal(typeof body.why, 'string');
});

test('a valid spell is published without its comments; the list shows who wrote it and its type and name', async () => {
  const a = await named('Spell_Smith'), other = await named();
  const src = "spell ember: bolt {\n  # my secret note\n  hit(FIRE, 40)\n}";
  const r = await publish(a.j, src);
  assert.equal(r.status, 200);
  const { ok, id } = (await r.json()) as { ok: boolean; id: number };
  assert.equal(ok, true);
  const mine = spellOf(await library(a.j), id)!;
  assert.equal(mine.src, "spell ember: bolt {\n  hit(FIRE, 40)\n}");
  assert.equal(mine.by, 'Spell_Smith');
  assert.equal(mine.type, 'bolt');
  assert.equal(mine.name, 'ember');
  assert.equal(mine.mine, true);
  const theirs = spellOf(await library(other.j), id)!;
  assert.equal(theirs.mine, false);
});

test('refused with 400 and ok:false: a mistake, not a spell, too long, a rude name, the same spell twice', async () => {
  const a = await named('Strict_Smith');
  const refused = async (src: string, why?: RegExp) => {
    const r = await publish(a.j, src);
    assert.equal(r.status, 400, src.slice(0, 40));
    const body = (await r.json()) as { ok: boolean; why: string };
    assert.equal(body.ok, false);
    if (why) assert.match(body.why, why);
  };
  const good = "spell glimmer: bolt {\n  hit(FIRE, 12)\n}";
  assert.equal((await publish(a.j, good)).status, 200);
  await refused(good, /already/);                                                  // the exact same spell again
  await refused('spell ember: bolt {\n  hit(FROTS, 40)\n}');                      // a mistake
  await refused('hello there, this is not a spell');                              // not a spell at all
  await refused(`spell big: bolt {\n  hit(FIRE,${' '.repeat(2100)} 1)\n}`, /2000/); // longer than 2000 characters
  await refused('spell shit_storm: bolt {\n  hit(FIRE, 1)\n}');                  // a rude name
});

test('advanced words can be published, and the entry lists them', async () => {
  const a = await named('Storm_Smith');
  const r = await publish(a.j, 'spell storm: burst {\n  each { hit(SHOCK, 20) }\n}');
  assert.equal(r.status, 200);
  const { id } = (await r.json()) as { id: number };
  const e = spellOf(await library(a.j), id)!;
  assert.ok(e.words.includes('burst'));
  assert.ok(e.words.includes('each'));
});

test('a member may have at most 20 spells in the library; the 21st is refused', async () => {
  const a = await named('Cap_Smith');
  for (let n = 1; n <= 20; n++) {
    const r = await publish(a.j, `spell ember: bolt {\n  hit(FIRE, ${n})\n}`);
    assert.equal(r.status, 200, `spell ${n}`);
  }
  const r = await publish(a.j, 'spell ember: bolt {\n  hit(FIRE, 21)\n}');
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { ok: boolean }).ok, false);
});

test('stars: one per member, starring again takes it back, your own star changes nothing, a missing spell is 404, most stars first', async () => {
  const author = await named('Star_Maker'), fan = await named(), critic = await named();
  const s1 = ((await (await publish(author.j, 'spell glow: bolt {\n  hit(FIRE, 5)\n}')).json()) as { id: number }).id;
  const s2 = ((await (await publish(author.j, 'spell flare: bolt {\n  hit(FIRE, 6)\n}')).json()) as { id: number }).id;
  const s3 = ((await (await publish(author.j, 'spell spark: bolt {\n  hit(FIRE, 7)\n}')).json()) as { id: number }).id;
  const star = (j: Jar, id: number) => j.post('/api/library', { do: 'star', id });

  assert.equal((await star(fan.j, s1)).status, 200);
  let e = spellOf(await library(fan.j), s1)!;
  assert.deepEqual([e.stars, e.starred], [1, true]);
  assert.equal(spellOf(await library(author.j), s1)!.starred, false);
  await star(critic.j, s1);
  await star(fan.j, s2);
  await star(critic.j, s2);
  assert.equal(spellOf(await library(fan.j), s1)!.stars, 2);

  const again = await star(fan.j, s1);                                           // starring again takes the star back
  assert.equal(again.status, 200);
  e = spellOf(await library(fan.j), s1)!;
  assert.deepEqual([e.stars, e.starred], [1, false]);

  assert.equal((await star(author.j, s3)).status, 200);                          // the author's own star changes nothing
  assert.equal(spellOf(await library(author.j), s3)!.stars, 0);

  assert.equal((await star(fan.j, 999999)).status, 404);

  const list = await library(fan.j);
  const stars = list.map((x) => x.stars);
  assert.deepEqual(stars, [...stars].sort((p, q) => q - p));                    // highest first
  assert.ok(list.findIndex((x) => x.id === s2) < list.findIndex((x) => x.id === s1));
});

test('remove: the author can remove their own, another member cannot, a coach can remove anyone\'s', async () => {
  const author = await named('Rem_Maker'), other = await named(), coach = { j: await member(['coach']) };
  const r1 = ((await (await publish(author.j, 'spell rust: bolt {\n  hit(FIRE, 7)\n}')).json()) as { id: number }).id;
  const r2 = ((await (await publish(author.j, 'spell rust: bolt {\n  hit(FIRE, 8)\n}')).json()) as { id: number }).id;
  const remove = (j: Jar, id: number) => j.post('/api/library', { do: 'remove', id });

  assert.equal((await remove(other.j, r1)).status, 404);
  assert.ok(spellOf(await library(other.j), r1), 'still there after the refusal');
  const own = await remove(author.j, r1);
  assert.deepEqual([own.status, await own.json()], [200, { ok: true }]);
  assert.equal(spellOf(await library(other.j), r1), undefined);

  assert.equal((await remove(coach.j, r2)).status, 200);
  assert.equal(spellOf(await library(other.j), r2), undefined);
});

test('a changed callsign changes "by" on the spells already published', async () => {
  const a = await named('Rename_Start');
  const r = await publish(a.j, 'spell ash: bolt {\n  hit(FIRE, 3)\n}');
  const { id } = (await r.json()) as { id: number };
  assert.equal((await a.j.post('/api/callsign', { callsign: 'Rename_End' })).status, 200);
  assert.equal(spellOf(await library(a.j), id)!.by, 'Rename_End');
});

test('publish, star and remove without the token are 403', async () => {
  const a = await named('Token_Smith');
  const r = await publish(a.j, 'spell ember: bolt {\n  hit(FIRE, 40)\n}');
  const { id } = (await r.json()) as { id: number };
  const noToken = { 'content-type': 'application/json', origin: base };
  const send = (body: unknown) => a.j.go('/api/library', { method: 'POST', body: JSON.stringify(body), headers: noToken });
  assert.equal((await send({ do: 'publish', src: 'spell ash: bolt {\n  hit(FIRE, 4)\n}' })).status, 403);
  assert.equal((await send({ do: 'star', id })).status, 403);
  assert.equal((await send({ do: 'remove', id })).status, 403);
  const list = await library(a.j);
  assert.equal(list.some((x) => x.src === 'spell ash: bolt {\n  hit(FIRE, 4)\n}'), false);
  assert.equal(spellOf(list, id)!.stars, 0);
  assert.ok(spellOf(list, id), 'the spell was not removed');
});

// --- restart: this one last, it restarts the shared server --------------------------------------

test('after a restart the callsign, the save and the library entry are still there', async () => {
  const j = await as('persist-member', ['member']);
  assert.equal((await j.post('/api/callsign', { callsign: 'Keeper_Ash' })).status, 200);
  const save = newGame(7);
  save.level = 3;
  assert.equal((await j.post('/api/save?slot=main', { rev: 0, save }, 'PUT')).status, 200);
  const pub = await publish(j, 'spell keep: bolt {\n  hit(FIRE, 9)\n}');
  assert.equal(pub.status, 200);
  const { id } = (await pub.json()) as { id: number };

  await app.close();
  app = await startServer({ ...configFromEnv({ SW_BASE_URL: base, SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port: Number(new URL(base).port) });

  const again = await as('persist-member', ['member']);
  assert.equal(((await (await again.go('/api/me')).json()) as { callsign: string }).callsign, 'Keeper_Ash');
  const got = (await (await again.go('/api/save')).json()) as { rev: number; save: { level: number } };
  assert.deepEqual([got.rev, got.save.level], [1, 3]);
  const e = spellOf(await library(again), id)!;
  assert.deepEqual([e.by, e.name, e.mine], ['Keeper_Ash', 'keep', true]);
});
