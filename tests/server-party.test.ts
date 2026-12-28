// The hosted server, part three: parties and party fights.
// Invitations are numbers, a party fight is run and paid out by the server, and nothing a browser sends can change what it pays.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server/app.ts';
import type { Running } from '../src/server/app.ts';
import { configFromEnv } from '../src/server/config.ts';
import { TUNING, parseAction } from '../src/server/party.ts';
import { makeWorld, isWalkable } from '../src/core/game/world.ts';
import { newGame } from '../src/core/game/save.ts';
import type { Save } from '../src/core/game/save.ts';
import { lessonState } from '../src/core/learn/state.ts';
import { applyFight, maxHp } from '../src/core/game/progress.ts';
import { botAction } from '../src/core/game/bot.ts';
import { cheb, outcomeOf, seatsOf, RULES_VERSION } from '../src/core/combat/engine.ts';
import { INV, NO, OFF, BY } from '../src/core/game/party.ts';
import { uidOf } from '../src/server/cookies.ts';
import { startFakeIdp, Jar } from './helpers/fake-idp.ts';
import type { FakeIdp } from './helpers/fake-idp.ts';
import { Sock, Mirror, connect, waitFor, sleep } from './helpers/live.ts';
import type { Msg } from './helpers/live.ts';

const SECRET = 'test-secret-test-secret-test-secret-0123';
let idp: FakeIdp, app: Running, base: string, dir: string;
const world = makeWorld();
const BAT = world.spawns[0];     // one level-1 ember bat, the first pack east of Haven
const SLUG = world.spawns[1];    // one level-1 frost slug

before(async () => {
  idp = await startFakeIdp();
  dir = mkdtempSync(join(tmpdir(), 'spellwire-party-'));
  const probe = await startServer({ ...configFromEnv({ SW_BASE_URL: 'http://127.0.0.1:1', SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port: 0 });
  const port = probe.port;
  await probe.close();
  app = await startServer({ ...configFromEnv({ SW_BASE_URL: `http://127.0.0.1:${port}`, SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port });
  base = `http://127.0.0.1:${port}`;
});
after(async () => { await app.close(); await idp.close(); rmSync(dir, { recursive: true, force: true }); });

const opened: Sock[] = [];
const tune = () => app.hub.parties.tuning;
// quick by default: no waiting between invitations, a short join window; a turn still has all the time it needs
beforeEach(() => { Object.assign(tune(), TUNING, { inviteGapMs: 0, declineMs: 0, gatherGapMs: 0, joinMs: 400, graceMs: 60_000 }); });
afterEach(async () => {
  for (const s of opened.splice(0)) s.ws.terminate();
  await waitFor(() => app.hub.online() === 0, 3000);
});

// --- members -------------------------------------------------------------------------------------

const CHILL = 'spell chill: bolt {\n  # a note only I should ever read\n  hit(FROST, 40)\n}';
const SPARK = 'spell spark: bolt {\n  hit(SHOCK, 6)\n}';
interface M { j: Jar; name: string; sock: Sock; save: Save; sub: string }
let who = 0;

/** A member with a callsign, a game saved on the server, and a place in the live world. `runes` is what their belt holds. */
async function member(runes: 'strong' | 'weak' | 'none' = 'strong', tweak?: (s: Save) => void): Promise<M> {
  const sub = `p-${++who}`;
  idp.user = { sub, roles: ['member'] }; idp.tamper = null;
  const j = new Jar(base);
  assert.equal((await j.signIn()).status, 200);
  const name = `Ally${who}`;
  assert.equal((await j.post('/api/callsign', { callsign: name })).status, 200);
  const save = newGame(1000 + who);
  if (runes !== 'none') {
    save.stacks.push({ id: 50, name: runes === 'strong' ? 'chill' : 'spark', type: 'bolt', element: runes === 'strong' ? 1 : 2, src: runes === 'strong' ? CHILL : SPARK, count: 40 });
    save.belt = [50];
    save.nextId = 60;
  }
  const hit = lessonState(save, 'hit');
  hit.see = true; hit.write = true;                 // lesson 1 is written, not yet used in a fight
  tweak?.(save);
  assert.equal((await j.post('/api/save?slot=main', { rev: 0, save }, 'PUT')).status, 200);
  const sock = await connect(base, j, opened);
  return { j, name, sock, save, sub };
}
const stored = async (m: M): Promise<{ rev: number; save: Save }> => (await (await m.j.go('/api/save?slot=main')).json()) as { rev: number; save: Save };
const put = (m: M, rev: number, save: unknown) => m.j.post('/api/save?slot=main', { rev, save }, 'PUT');
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Walkable tiles within `d` of a spot, nearest first. */
function tilesNear(x: number, y: number, d: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let ty = y - d; ty <= y + d; ty++) for (let tx = x - d; tx <= x + d; tx++) {
    if (tx < 0 || ty < 0 || tx >= world.w || ty >= world.h || !isWalkable(world.tiles[ty * world.w + tx])) continue;
    out.push({ x: tx, y: ty });
  }
  return out.sort((a, b) => cheb(a.x, a.y, x, y) - cheb(b.x, b.y, x, y));
}
/** The member walks to a tile; resolves when the server has told the world. */
async function stand(m: M, x: number, y: number) {
  m.sock.send({ t: 'pos', x, y });
  await waitFor(() => m.sock.all('mv').some((v) => (v.list as number[][]).some((e) => e[0] === m.sock.id && e[1] === x && e[2] === y)), 2000, 'the move was not told');
}
/** Everyone stands at the pack (the leader on its home tile, the others on the tiles around). */
async function gatherAt(spawn: { x: number; y: number }, ...ms: M[]) {
  const spots = tilesNear(spawn.x, spawn.y, 2);
  for (let i = 0; i < ms.length; i++) await stand(ms[i], spots[i].x, spots[i].y);
}

const partyNames = (m: M): string[] => (m.sock.last('party')?.list ?? []).map((e: Msg) => e.n);
async function invite(from: M, to: M): Promise<Msg> {
  const n = to.sock.all('inv').length;
  from.sock.send({ t: 'inv', id: to.sock.id });
  await waitFor(() => to.sock.all('inv').length > n, 2000, 'no invitation arrived');
  return to.sock.last('inv') as Msg;
}
async function party(leader: M, ...others: M[]) {
  for (const o of others) {
    await invite(leader, o);
    o.sock.send({ t: 'inv-ans', from: leader.sock.id, ok: 1 });
    await waitFor(() => (o.sock.last('party')?.list.length ?? 0) >= 2, 2000, 'the party was not told');
  }
  const all = [leader, ...others];
  await waitFor(() => all.every((m) => all.every((o) => partyNames(m).includes(o.name))), 2000, 'not everyone heard the whole party');
}
const resultsFor = (m: M, target: M): number[] => m.sock.all('inv-res').filter((r) => r.id === target.sock.id).map((r) => r.r);

/** The leader bumps the pack; the listed members say yes. Returns everyone's own copy of the fight, leader first. */
async function startFight(spawn: { id: number }, leader: M, ...joiners: M[]): Promise<Mirror[]> {
  const asks = joiners.map((jn) => jn.sock.all('pf-ask').length);
  leader.sock.send({ t: 'pf-start', spawn: spawn.id });
  for (let i = 0; i < joiners.length; i++) {
    const jn = joiners[i];
    await waitFor(() => jn.sock.all('pf-ask').length > asks[i], 2000, 'nobody asked the member to join');
    jn.sock.send({ t: 'pf-join', gid: jn.sock.last('pf-ask')?.gid, ok: 1 });
  }
  const all = [leader, ...joiners];
  await waitFor(() => all.every((m) => m.sock.find('pf') !== undefined), 3000, 'the fight did not start');
  return all.map((m) => new Mirror(m.sock));
}

/** Members play with the bot, each from their own copy, until the fight is over for all of them (or `until` says stop). */
const PACE_MS = 65;   // at most 15 actions a second from one player, well under the hub's 20 messages
async function play(mirrors: Mirror[], opts: { silent?: number[]; until?: () => boolean; ms?: number } = {}) {
  const sent = new Map<Mirror, number>();
  const sentAt = new Map<Mirror, number>();
  const end = Date.now() + (opts.ms ?? 20000);
  for (;;) {
    for (const m of mirrors) m.pump();
    if (opts.until ? opts.until() : mirrors.every((m) => m.ended)) return;
    for (const m of mirrors) {
      if (!m.myTurn || m.ended || opts.silent?.includes(m.seat) || sent.get(m) === m.n) continue;
      // no faster than a hurried player: the hub closes a connection that sends more than 20 messages in a second, and a
      // bot that answers within 2 ms does exactly that in a long fight on a fast machine (the socket closed, and the
      // next step of the test waited for an answer that could not come)
      if (Date.now() - (sentAt.get(m) ?? 0) < PACE_MS) continue;
      sent.set(m, m.n);
      sentAt.set(m, Date.now());
      m.sendAct(botAction(m.f, m.seat));
    }
    if (Date.now() > end) throw new Error('the fight did not end in time');
    await sleep(2);
  }
}

// --- invitations and parties ---------------------------------------------------------------------

test('an invitation is a number in and yes or no back: accepting makes a party, the inviter leads', async () => {
  const a = await member(), b = await member();
  const inv = await invite(a, b);
  assert.deepEqual(Object.keys(inv).sort(), ['from', 'l', 'ms', 'n', 't']);
  assert.deepEqual([inv.from, inv.n, inv.l], [a.sock.id, a.name, 1]);
  assert.deepEqual(resultsFor(a, b), [INV.sent]);
  assert.equal(app.hub.parties.partySize(uidOf(a.sub)), 0);                           // nobody is in a party before the answer
  b.sock.send({ t: 'inv-ans', from: a.sock.id, ok: 1 });
  await waitFor(() => partyNames(a).length === 2 && partyNames(b).length === 2);
  assert.deepEqual(resultsFor(a, b), [INV.sent, INV.accepted]);
  assert.deepEqual([app.hub.parties.partySize(uidOf(a.sub)), app.hub.parties.partySize(uidOf(b.sub))], [2, 2]);
  const pa = a.sock.last('party') as Msg, pb = b.sock.last('party') as Msg;
  assert.deepEqual([pa.lead, pa.me, pb.lead, pb.me], [0, 0, 0, 1]);
  assert.deepEqual(pa.list, [{ id: a.sock.id, n: a.name, l: 1, on: 1, f: 0 }, { id: b.sock.id, n: b.name, l: 1, on: 1, f: 0 }]);
});

test('declined, unanswered, busy, full, not the leader, gone: each ends with its own number and no party', async () => {
  const a = await member(), b = await member(), c = await member();
  // declined
  await invite(a, b);
  b.sock.send({ t: 'inv-ans', from: a.sock.id, ok: 0 });
  await waitFor(() => resultsFor(a, b).includes(INV.declined));
  assert.deepEqual([partyNames(a), partyNames(b)], [[], []]);
  // right after a "no" the same member cannot be asked again by the same inviter
  tune().declineMs = 60_000;
  await invite(a, b);
  b.sock.send({ t: 'inv-ans', from: a.sock.id, ok: 0 });
  await waitFor(() => resultsFor(a, b).filter((r) => r === INV.declined).length === 2);
  a.sock.send({ t: 'inv', id: b.sock.id });
  await waitFor(() => resultsFor(a, b).includes(INV.wait));
  assert.equal(b.sock.all('inv').length, 2);
  // unanswered: it expires for both
  tune().inviteMs = 60;
  await invite(a, c);
  await waitFor(() => resultsFor(a, c).includes(INV.expired) && c.sock.all('inv-end').some((e) => e.r === INV.expired));
  c.sock.send({ t: 'inv-ans', from: a.sock.id, ok: 1 });                             // too late
  await sleep(40);
  assert.deepEqual(partyNames(c), []);
  tune().inviteMs = 20_000;
  // yourself, nobody, nonsense
  a.sock.send({ t: 'inv', id: a.sock.id });
  a.sock.send({ t: 'inv', id: 999999 });
  a.sock.send({ t: 'inv', id: 'everyone' });
  a.sock.send({ t: 'inv', id: 1.5 });
  await waitFor(() => a.sock.all('inv-res').filter((r) => r.r === INV.gone).length === 2);
  // a member who is being asked by someone else is busy; so is a member of a party
  await invite(a, c);
  b.sock.send({ t: 'inv', id: c.sock.id });
  await waitFor(() => resultsFor(b, c).includes(INV.busy));
  c.sock.send({ t: 'inv-ans', from: a.sock.id, ok: 1 });
  await waitFor(() => partyNames(c).length === 2);
  b.sock.send({ t: 'inv', id: a.sock.id });
  await waitFor(() => resultsFor(b, a).includes(INV.busy));
  // only the leader invites
  c.sock.send({ t: 'inv', id: b.sock.id });
  await waitFor(() => resultsFor(c, b).includes(INV.notLeader));
  // a party is at most four: with two more it is full, and a fifth is refused before they are even asked
  const d = await member(), e = await member(), f = await member();
  await party(a, d, e);
  assert.deepEqual(partyNames(a), [a.name, c.name, d.name, e.name]);
  a.sock.send({ t: 'inv', id: f.sock.id });
  await waitFor(() => resultsFor(a, f).includes(INV.full));
  assert.equal(f.sock.all('inv').length, 0);
});

test('open invitations count towards the four, and one member invites only so often', async () => {
  const a = await member(), b = await member(), c = await member(), d = await member(), e = await member();
  await invite(a, b); await invite(a, c); await invite(a, d);                       // three open invitations: with the inviter that is four
  a.sock.send({ t: 'inv', id: e.sock.id });
  await waitFor(() => resultsFor(a, e).includes(INV.full));
  for (const m of [b, c, d]) m.sock.send({ t: 'inv-ans', from: a.sock.id, ok: 1 });
  await waitFor(() => partyNames(a).length === 4);
  const x = await member(), y = await member(), z = await member();
  tune().inviteGapMs = 60_000;
  await invite(x, y);
  x.sock.send({ t: 'inv', id: z.sock.id });
  await waitFor(() => resultsFor(x, z).includes(INV.wait));
  assert.equal(z.sock.all('inv').length, 0);
});

test('nothing but numbers travels: text in a party message is never passed on', async () => {
  const a = await member('strong'), b = await member('weak');
  a.sock.send({ t: 'inv', id: b.sock.id, n: 'READ THIS', note: 'hello from a', l: 99 });
  await waitFor(() => b.sock.all('inv').length === 1);
  b.sock.send({ t: 'inv-ans', from: a.sock.id, ok: 1, say: 'free text' });
  await waitFor(() => partyNames(a).length === 2);
  await gatherAt(BAT, a, b);
  a.sock.send({ t: 'pf-start', spawn: BAT.id, msg: 'come quickly', seed: 1 });
  await waitFor(() => b.sock.find('pf-ask') !== undefined);
  b.sock.send({ t: 'pf-join', gid: b.sock.last('pf-ask')?.gid, ok: 1, shout: 'coming!' });
  await waitFor(() => a.sock.find('pf') !== undefined && b.sock.find('pf') !== undefined);
  const mirrors = [new Mirror(a.sock), new Mirror(b.sock)];
  await play(mirrors);
  const everything = JSON.stringify([...a.sock.msgs, ...b.sock.msgs]);
  for (const text of ['READ THIS', 'hello from a', 'free text', 'come quickly', 'coming!']) assert.equal(everything.includes(text), false, text);
  // a's spell reaches b without its note: a note is free text too. (a's own save, sent back to a alone, still has it.)
  assert.match(JSON.stringify(b.sock.find('pf')?.setup), /hit\(FROST, 40\)/);
  assert.equal(JSON.stringify(b.sock.msgs).includes('a note only I should ever read'), false);
  assert.equal(JSON.stringify(a.sock.find('pf')).includes('a note only I should ever read'), false);
  assert.equal(JSON.stringify(a.sock.find('pf-end')?.save).includes('a note only I should ever read'), true);
  // the only words in what a member hears about a party are callsigns and the engine's own
  const inv = b.sock.find('inv') as Msg;
  assert.deepEqual([inv.n, inv.l], [a.name, 1]);
});

test('leaving: the next member leads; a party of one is no party; a lost connection keeps the place for a while', async () => {
  const a = await member(), b = await member(), c = await member();
  await party(a, b, c);
  a.sock.send({ t: 'leave' });
  await waitFor(() => partyNames(a).length === 0 && partyNames(b).length === 2);
  assert.deepEqual([(b.sock.last('party') as Msg).lead, partyNames(b)], [0, [b.name, c.name]]);
  assert.deepEqual(a.sock.last('party'), { t: 'party', lead: -1, me: -1, list: [] });
  // c's connection drops: b sees them offline but still in the party; c comes back and has their place
  c.sock.ws.terminate();
  await waitFor(() => (b.sock.last('party') as Msg).list[1].on === 0);
  assert.deepEqual((b.sock.last('party') as Msg).list[1], { id: -1, n: c.name, l: 1, on: 0, f: 0 });
  const c2 = await connect(base, c.j, opened);
  await waitFor(() => c2.find('party') !== undefined && (b.sock.last('party') as Msg).list[1].on === 1);
  assert.deepEqual([(c2.last('party') as Msg).me, (b.sock.last('party') as Msg).list[1].id], [1, c2.id]);
  // gone for longer than the grace: out of the party, and one member alone is no party
  tune().graceMs = 50;
  c2.ws.terminate();
  await waitFor(() => partyNames(b).length === 0);
  assert.deepEqual(b.sock.last('party'), { t: 'party', lead: -1, me: -1, list: [] });
});

// --- a party fight -----------------------------------------------------------------------------------

test('two members fight one pack together: every copy has the server\'s hashes, and the server pays both', async () => {
  const a = await member('strong'), b = await member('weak');
  await party(a, b);
  await gatherAt(BAT, a, b);
  const before = [await stored(a), await stored(b)];
  const mirrors = await startFight(BAT, a, b);
  const start = [a.sock.find('pf') as Msg, b.sock.find('pf') as Msg];
  assert.deepEqual([start[0].seat, start[1].seat, start[0].rules, start[0].spawn], [0, 1, RULES_VERSION, BAT.id]);
  assert.deepEqual(start[0].setup, start[1].setup);                                  // one fight, the same for both
  assert.deepEqual(start[0].names, [a.name, b.name]);
  assert.deepEqual(seatsOf(start[0].setup).map((s) => [s.player.level, s.player.maxhp, s.player.runes.map((r) => r.count)]), [[1, maxHp(1), [40]], [1, maxHp(1), [40]]]);
  assert.equal(mirrors[0].f.units[2].maxhp, Math.floor(58 * 1.6));                   // the pack grew with the party
  await waitFor(() => (a.sock.last('party') as Msg).list.every((e: Msg) => e.f === 1));
  await play(mirrors);
  // lockstep: both copies ran the same ticks and no hash ever differed from the server's
  for (const m of mirrors) assert.deepEqual([m.firstDiff, m.f.over, m.f.hashes.length], [-1, 'win', mirrors[0].f.hashes.length]);
  assert.deepEqual(mirrors[0].f.hashes, mirrors[1].f.hashes);
  assert.deepEqual(a.sock.all('pa'), b.sock.all('pa'));
  assert.deepEqual(a.sock.all('pa').map((m) => m.n), a.sock.all('pa').map((_, i) => i + 1));
  assert.ok(mirrors[0].bys.every((by) => by === BY.member));
  // the server booked the fight into each save: exactly what the rules give for that save and that fight, and nothing else
  const members = [a, b];
  for (let i = 0; i < 2; i++) {
    const end = mirrors[i].ended as Msg;
    const expect = structuredClone(before[i].save);
    const rep = applyFight(expect, mirrors[i].f, i);
    assert.deepEqual([end.result, end.ticks, end.h, end.rev], ['win', mirrors[i].f.hashes.length, mirrors[i].f.hashes.at(-1), before[i].rev + 1]);
    assert.deepEqual(end.rep, plain(rep));
    assert.deepEqual(end.save, plain(expect));
    assert.deepEqual(await stored(members[i]), { rev: before[i].rev + 1, save: plain(expect) });
    assert.ok(rep.xp >= 8 + 40 + 30, `xp ${rep.xp}`);                                // the kill, the first win over a bat, and lesson 1 used
    assert.deepEqual([expect.fights, expect.wins, expect.seen, expect.lessons.hit.used, rep.mastered], [1, 1, ['ember_bat'], true, ['Your first spell']]);
    assert.equal(expect.stacks[0].count, 40 - mirrors[i].f.seats[i].stats.used[0]);  // each paid with their own runes
  }
  assert.ok(mirrors[0].f.seats[0].stats.used[0] > 0 && mirrors[0].f.seats[1].stats.used[0] > 0);
  // level 2 now: the world hears it, and the party list says nobody is fighting any more
  await waitFor(() => (a.sock.last('party') as Msg).list.every((e: Msg) => e.f === 0 && e.l === 2));
  assert.deepEqual([app.hub.parties.fightId(uidOf(a.sub)), app.hub.parties.locked(uidOf(a.sub)), app.hub.parties.locked(uidOf(b.sub))], [0, false, false]);
});

test('four members play one fight end to end from four copies', async () => {
  const ms = [await member('weak'), await member('weak'), await member('none'), await member('strong')];
  await party(ms[0], ms[1], ms[2], ms[3]);
  await gatherAt(SLUG, ...ms);
  const mirrors = await startFight(SLUG, ms[0], ms[1], ms[2], ms[3]);
  assert.deepEqual(mirrors.map((m) => m.seat), [0, 1, 2, 3]);
  assert.equal(mirrors[0].f.units[4].maxhp, Math.floor(105 * 2.8));
  await play(mirrors);
  for (const m of mirrors) assert.deepEqual([m.firstDiff, m.f.hashes, (m.ended as Msg).result], [-1, mirrors[0].f.hashes, 'win']);
  for (const m of ms) assert.deepEqual([(await stored(m)).save.wins, (await stored(m)).save.seen], [1, ['frost_slug']]);
  assert.ok(mirrors[0].n >= 4);
});

test('an action from the wrong member, out of turn or out of shape is refused and changes nothing', async () => {
  const a = await member('weak'), b = await member('weak'), outsider = await member();
  await party(a, b);
  await gatherAt(BAT, a, b);
  const mirrors = await startFight(BAT, a, b);
  const [ma, mb] = mirrors;
  const fid = ma.fid;
  assert.equal(ma.f.turn, 0);                                                        // seat 0 chooses first
  const refusals = async (m: M, n: number) => { await waitFor(() => m.sock.all('pf-no').length >= n, 2000, `refusal ${n}`); return m.sock.all('pf-no').map((x) => x.r); };
  // b, whose turn it is not
  mb.sendAct({ k: 'wait' });
  mb.sendAct({ k: 'flee' });
  assert.deepEqual(await refusals(b, 2), [NO.notTurn, NO.notTurn]);
  // a member who is not in the fight at all, naming it
  outsider.sock.send({ t: 'pf-act', fid, a: { k: 'wait' } });
  assert.deepEqual(await refusals(outsider, 1), [NO.noFight]);
  // a, whose turn it is: the wrong fight, shapes that are no action, and a move the rules do not allow
  await sleep(1100);                                                                 // (a member may send 20 messages a second: start a fresh second)
  a.sock.send({ t: 'pf-act', fid: fid + 1000, a: { k: 'wait' } });
  for (const bad of [null, 'wait', 7, [], {}, { k: 'win' }, { k: 'rune', slot: 0 }, { k: 'rune', slot: 0.5, tx: 8, ty: 3 }, { k: 'rune', slot: 6, tx: 8, ty: 3 }, { k: 'staff', tx: -1, ty: 3 }, { k: 'staff', tx: 8, ty: 99 }, { k: 'wait', mx: 2 }, { k: 'wait', mx: 2, my: '3' }]) ma.sendAct(bad);
  ma.sendAct({ k: 'rune', slot: 3, tx: 8, ty: 3 });                                  // an empty slot
  ma.sendAct({ k: 'wait', mx: 9, my: 3 });                                           // eight tiles in one step
  const got = await refusals(a, 16);
  assert.deepEqual(got, [NO.noFight, ...new Array(13).fill(NO.badAction), NO.refused, NO.refused]);
  assert.deepEqual(a.sock.all('pf-no').slice(-2).map((x) => x.why), ['there is no rune in that slot', 'you cannot move there']);
  await sleep(1100);
  // none of it was accepted: no action has a number, nobody heard anything, and it is still seat 0's turn
  assert.deepEqual([a.sock.all('pa').length, b.sock.all('pa').length], [0, 0]);
  await play(mirrors);
  assert.deepEqual([ma.firstDiff, mb.firstDiff, ma.f.hashes], [-1, -1, mb.f.hashes]);   // and the fight is exactly what the accepted actions make it
  assert.deepEqual(parseAction({ k: 'rune', slot: 2, tx: 3, ty: 4, mx: 1, my: 2, xp: 9999, give: 'everything' }), { k: 'rune', slot: 2, tx: 3, ty: 4, mx: 1, my: 2 });
  assert.deepEqual(parseAction({ k: 'flee', mx: 'x' }), { k: 'flee' });
});

test('a browser cannot give itself anything from a party fight', async () => {
  const a = await member('weak'), b = await member('weak');
  await party(a, b);
  await gatherAt(BAT, a, b);
  const before = [await stored(a), await stored(b)];
  const mirrors = await startFight(BAT, a, b);
  // 1. while the fight runs the server keeps the save: a richer one from the browser is refused and nothing is written
  const rich = structuredClone(before[0].save);
  rich.xp = 99999; rich.level = 20; rich.empties = 500; rich.hides = 9000;
  for (const rev of [before[0].rev, before[0].rev + 1, 0]) {
    const r = await put(a, rev, rich);
    assert.equal(r.status, 423);
    assert.match(((await r.json()) as { why: string }).why, /party fight/);
  }
  assert.deepEqual(await stored(a), before[0]);
  // 2. what rides along with an action is dropped: everyone hears the move and nothing else
  mirrors[0].sendAct({ ...botAction(mirrors[0].f, 0), xp: 99999, rep: { xp: 99999, empties: 50 }, save: { level: 20 }, result: 'win' });
  await waitFor(() => a.sock.all('pa').length === 1);
  assert.deepEqual(Object.keys(a.sock.all('pa')[0].a).filter((k) => !['k', 'slot', 'tx', 'ty', 'mx', 'my'].includes(k)), []);
  // 3. messages only the server sends, sent by a member, do nothing
  for (const fake of [{ t: 'pf-end', fid: mirrors[0].fid, result: 'win', rep: { xp: 99999 }, save: { xp: 99999 } }, { t: 'pa', fid: mirrors[0].fid, n: 99, seat: 1, a: { k: 'flee' } }, { t: 'pf', fid: mirrors[0].fid, setup: {} }, { t: 'pf-claim', xp: 99999 }, { t: 'party', lead: 1, me: 0, list: [] }]) a.sock.send(fake);
  // 4. the fight is the server's own: it took the member's level and runes from its stored copy, and picked the dice itself
  const setup = (a.sock.find('pf') as Msg).setup;
  assert.deepEqual([setup.player.level, setup.player.runes[0].count], [1, 40]);
  await play(mirrors);
  for (let i = 0; i < 2; i++) {
    const expect = structuredClone(before[i].save);
    applyFight(expect, mirrors[i].f, i);
    assert.deepEqual((await stored([a, b][i])).save, plain(expect));                 // exactly the rules' result, whatever was sent
  }
  const after = await stored(a);
  assert.ok(after.save.xp < 200 && after.save.level <= 3 && after.save.empties <= 3 && after.save.hides <= 3);
  // 5. the save the browser still holds is older than the server's now: it cannot overwrite the result
  const stale = await put(a, before[0].rev, rich);
  assert.deepEqual([stale.status, await stale.json()], [409, { rev: after.rev }]);
  assert.deepEqual(await stored(a), after);
  // 6. and outside a fight the fight messages are nobody's to send
  a.sock.send({ t: 'pf-act', fid: mirrors[0].fid, a: { k: 'wait' } });
  await waitFor(() => a.sock.all('pf-no').some((x) => x.r === NO.noFight));
  assert.deepEqual(await stored(a), after);
});

test('a stored save the engine cannot trust never starts a fight, and never hurts the server', async () => {
  // the save endpoint only looks at the outline of a save; a party fight reads it properly first
  const a = await member('weak'), b = await member('weak', (s) => { (s as unknown as Record<string, unknown>).belt = [50, 'x', {}]; });
  const c = await member('weak', (s) => { s.stacks[0].count = 2.5; }), d = await member('weak', (s) => { (s.items as unknown[]).push({ id: 1, worn: true, mods: 'lots' }); });
  await party(a, b, c, d);
  await gatherAt(BAT, a, b, c, d);
  a.sock.send({ t: 'pf-start', spawn: BAT.id });
  for (const m of [b, c, d]) { await waitFor(() => m.sock.find('pf-ask') !== undefined); m.sock.send({ t: 'pf-join', gid: m.sock.last('pf-ask')?.gid, ok: 1 }); }
  await waitFor(() => a.sock.find('pf') !== undefined && [b, c, d].every((m) => m.sock.find('pf-off') !== undefined));
  assert.deepEqual([b, c, d].map((m) => m.sock.find('pf-off')?.r), [OFF.save, OFF.save, OFF.save]);
  assert.deepEqual([b, c, d].map((m) => m.sock.find('pf')), [undefined, undefined, undefined]);
  const solo = new Mirror(a.sock);
  assert.equal(solo.f.seats.length, 1);                                              // the leader fights with whoever could come: here alone
  assert.equal((await put(b, 1, b.save)).status, 200);                               // the others' saves are theirs again
  await play([solo]);
  assert.equal((await (await a.j.go('/healthz')).text()), 'ok');
  // the leader's own save is the broken one: nobody fights
  const x = await member('weak', (s) => { s.level = 3; (s as unknown as Record<string, unknown>).skillUses = []; }), y = await member('weak');
  await party(x, y);
  await gatherAt(BAT, x, y);
  x.sock.send({ t: 'pf-start', spawn: BAT.id });
  await waitFor(() => y.sock.find('pf-ask') !== undefined);
  y.sock.send({ t: 'pf-join', gid: y.sock.last('pf-ask')?.gid, ok: 1 });
  await waitFor(() => x.sock.find('pf-off') !== undefined && y.sock.find('pf-off') !== undefined);
  assert.deepEqual([x.sock.find('pf-off')?.r, y.sock.find('pf-off')?.r], [OFF.save, OFF.leader]);
  assert.deepEqual([app.hub.parties.locked(uidOf(x.sub)), app.hub.parties.locked(uidOf(y.sub))], [false, false]);
});

test('gathering: only the leader starts, only at the pack, and only members close by who say yes come along', async () => {
  const a = await member('weak'), b = await member('weak'), c = await member('weak'), d = await member('weak'), loner = await member();
  await party(a, b, c, d);
  const no = async (m: M, n: number) => { await waitFor(() => m.sock.all('pf-no').length >= n); return m.sock.all('pf-no').at(-1)?.r; };
  // not in a party; not the leader; the leader, but far from the pack; a pack that does not exist
  loner.sock.send({ t: 'pf-start', spawn: BAT.id });
  assert.equal(await no(loner, 1), NO.notLeader);
  await gatherAt(BAT, a, b, c);                                                       // d stays in Haven, 11 tiles away
  b.sock.send({ t: 'pf-start', spawn: BAT.id });
  assert.equal(await no(b, 1), NO.notLeader);
  a.sock.send({ t: 'pf-start', spawn: world.spawns.at(-1)?.id });
  assert.equal(await no(a, 1), NO.far);
  a.sock.send({ t: 'pf-start', spawn: 4242 });
  assert.equal(await no(a, 2), NO.far);
  // the real one: b says yes, c says nothing, d is too far to be asked
  tune().joinMs = 250;
  const t0 = Date.now();
  a.sock.send({ t: 'pf-start', spawn: BAT.id });
  await waitFor(() => b.sock.find('pf-ask') !== undefined && c.sock.find('pf-ask') !== undefined && a.sock.find('pf-wait') !== undefined);
  assert.deepEqual([(a.sock.find('pf-wait') as Msg).n, (b.sock.find('pf-ask') as Msg).from, (b.sock.find('pf-ask') as Msg).spawn, (b.sock.find('pf-ask') as Msg).ms], [2, a.sock.id, BAT.id, 250]);
  // the leader's save is the server's from the moment they start; a member's from the moment they say yes
  assert.equal((await put(a, 1, a.save)).status, 423);
  assert.equal((await put(b, 1, b.save)).status, 200);
  b.sock.send({ t: 'pf-join', gid: (b.sock.find('pf-ask') as Msg).gid, ok: 1 });
  a.sock.send({ t: 'pf-start', spawn: BAT.id });                                     // a second bump while gathering
  assert.equal(await no(a, 3), NO.busy);
  await waitFor(() => a.sock.find('pf') !== undefined && b.sock.find('pf') !== undefined);
  assert.ok(Date.now() - t0 >= 240, 'the window stayed open for the member who had not answered');
  await waitFor(() => c.sock.find('pf-off') !== undefined);
  assert.deepEqual([c.sock.find('pf-off')?.r, c.sock.find('pf'), d.sock.find('pf-ask'), d.sock.find('pf')], [OFF.late, undefined, undefined, undefined]);
  const mirrors = [new Mirror(a.sock), new Mirror(b.sock)];
  assert.deepEqual((a.sock.find('pf') as Msg).names, [a.name, b.name]);
  // c and d keep playing their own game meanwhile; c answering late changes nothing
  c.sock.send({ t: 'pf-join', gid: (c.sock.find('pf-ask') as Msg).gid, ok: 1 });
  assert.equal((await put(c, 1, c.save)).status, 200);
  assert.equal((await put(b, 2, b.save)).status, 423);
  await play(mirrors);
  assert.deepEqual([(await stored(c)).save.fights, (await stored(d)).save.fights, (await stored(b)).save.fights], [0, 0, 1]);
  // everyone says no, or nobody is near: the leader's fight starts at once, alone
  tune().joinMs = 5000;
  const t1 = Date.now();
  a.sock.send({ t: 'pf-start', spawn: BAT.id });
  for (const m of [b, c]) { await waitFor(() => m.sock.all('pf-ask').length === (m === b ? 2 : 2)); m.sock.send({ t: 'pf-join', gid: m.sock.last('pf-ask')?.gid, ok: 0 }); }
  await waitFor(() => a.sock.all('pf').length === 2);
  assert.ok(Date.now() - t1 < 2000);
  const alone = new Mirror(a.sock);
  assert.equal(alone.f.seats.length, 1);
  await play([alone]);
  // and a leader cannot ask for fight after fight in the same breath
  tune().gatherGapMs = 60_000;
  a.sock.send({ t: 'pf-start', spawn: BAT.id });
  assert.equal(await no(a, 4), NO.wait);
  assert.equal(a.sock.all('pf').length, 2);
});

test('a member who loses their connection mid-fight does not stall the others, and is still paid', async () => {
  const a = await member('weak'), b = await member('weak');
  await party(a, b);
  await gatherAt(SLUG, a, b);
  const before = await stored(b);
  const [ma, mb] = await startFight(SLUG, a, b);
  tune().goneMs = 15;
  await play([ma, mb], { until: () => ma.bys.length >= 4 });                         // both have chosen a couple of times
  const byB = () => a.sock.all('pa').filter((m) => m.seat === 1);
  const own = byB().length;
  b.sock.ws.terminate();
  await play([ma]);                                                                   // a plays on alone: nobody waits for b
  assert.deepEqual([ma.firstDiff, ma.f.over, (ma.ended as Msg).result], [-1, 'win', 'win']);
  const later = byB().slice(own);
  assert.ok(later.length >= 2, `the caretaker took ${later.length} turns`);
  assert.ok(later.every((m) => m.by === BY.caretaker && (m.a.k === 'staff' || m.a.k === 'wait') && m.a.mx === undefined));
  assert.ok(later.some((m) => m.away[1] === 2));
  // b's runes: only the ones b cast themselves are gone; and b shares the win although they were not there for it
  const cast = byB().slice(0, own).filter((m) => m.a.k === 'rune').length;
  await waitFor(async () => (await stored(b)).rev === before.rev + 1);
  const after = (await stored(b)).save;
  assert.deepEqual([after.stacks[0].count, after.fights, after.wins, after.seen], [40 - cast, 1, 1, ['frost_slug']]);
  assert.ok(after.xp > 0);
  // back online: there is no fight to return to, and the save is theirs again
  const b2 = await connect(base, b.j, opened);
  assert.equal((b2.find('you') as Msg).fight, 0);
  assert.equal(b2.find('pf'), undefined);
  assert.equal((await put(b, before.rev + 1, after)).status, 200);
});

test('a member who comes back just after the fight ended is told there is no fight, even while their payout is still being booked', async () => {
  const a = await member('weak'), b = await member('weak');
  await party(a, b);
  await gatherAt(SLUG, a, b);
  const [ma, mb] = await startFight(SLUG, a, b);
  tune().goneMs = 15;
  await play([ma, mb], { until: () => ma.bys.length >= 4 });
  // hold b's booking open after it reached the disk, as a slow store does between the write and the end of the call
  const store = (app.hub.parties as unknown as { store: { replaceSave: (uid: string, slot: string, save: unknown) => Promise<{ rev: number }> } }).store;
  const real = store.replaceSave.bind(store);
  let release = () => {}; const held = new Promise<void>((r) => { release = r; });
  let wrote = false;
  store.replaceSave = async (uid, slot, save) => { const out = await real(uid, slot, save); if (uid === uidOf(b.sub)) { wrote = true; await held; } return out; };
  try {
    b.sock.ws.terminate();
    await play([ma]);
    await waitFor(() => wrote);
    const b2 = await connect(base, b.j, opened);
    assert.equal((b2.find('you') as Msg).fight, 0);
    assert.equal(b2.find('pf'), undefined);
  } finally { store.replaceSave = real; release(); }
});

test('a member who comes back mid-fight gets the whole fight again and plays on', async () => {
  const a = await member('weak'), b = await member('weak');
  await party(a, b);
  await gatherAt(SLUG, a, b);
  const [ma, mb] = await startFight(SLUG, a, b);
  tune().goneMs = 60_000;                                                             // the caretaker would step in, but not this soon
  await play([ma, mb], { until: () => ma.bys.length >= 3 });
  b.sock.ws.terminate();
  await waitFor(() => (a.sock.last('party') as Msg).list[1].on === 0);
  const b2 = await connect(base, b.j, opened);
  assert.equal((b2.find('you') as Msg).fight, ma.fid);
  await waitFor(() => b2.find('pf') !== undefined);
  const again = b2.find('pf') as Msg;
  ma.pump();
  assert.deepEqual([again.seat, again.acts.length, again.n, again.hs.length >= ma.f.hashes.length - 400], [1, again.n, again.n, true]);
  const mb2 = new Mirror(b2);
  assert.deepEqual([mb2.firstDiff, mb2.n >= 3], [-1, true]);
  await play([ma, mb2]);
  assert.deepEqual([ma.firstDiff, mb2.firstDiff, mb2.f.hashes, (mb2.ended as Msg).result], [-1, -1, ma.f.hashes, 'win']);
  assert.ok(ma.bys.every((by) => by === BY.member));                                  // nobody else ever chose for them
  void mb;
});

test('a member who is silent for their whole turn waits automatically; then the caretaker stands in until they act again', async () => {
  const a = await member('weak'), b = await member('weak');
  await party(a, b);
  await gatherAt(SLUG, a, b);
  const [ma, mb] = await startFight(SLUG, a, b);
  Object.assign(tune(), { turnMs: 70, awayMs: 15 });
  const seat1 = () => a.sock.all('pa').filter((m) => m.seat === 1);
  await play([ma, mb], { silent: [1], until: () => seat1().filter((m) => m.by === BY.caretaker).length >= 2 });
  const quiet = seat1();
  assert.deepEqual([quiet[0].by, quiet[0].a, quiet[0].away], [BY.timeout, { k: 'wait' }, [0, 1]]);   // the first silent turn is simply waited
  assert.ok(quiet.slice(1).every((m) => m.by === BY.caretaker && m.a.k !== 'rune' && m.a.k !== 'flee'));
  assert.ok(ma.f.seats[1].stats.used.every((n) => n === 0));                          // no rune of theirs was spent for them
  assert.equal(ma.firstDiff, -1);
  // b is back: their own choice counts again and the caretaker steps aside
  Object.assign(tune(), { turnMs: 45_000, awayMs: 5_000 });
  await play([ma, mb]);
  const all = seat1();
  const firstOwn = all.findIndex((m) => m.by === BY.member);
  assert.ok(firstOwn > 0, 'the member chose for themselves again');
  assert.ok(all.slice(firstOwn).every((m) => m.by === BY.member));
  assert.deepEqual(all[firstOwn].away, [0, 0]);
  assert.deepEqual([ma.firstDiff, mb.firstDiff, mb.f.hashes], [-1, -1, ma.f.hashes]);
});

test('a difference a member reports is recorded with its tick, and they are sent the whole fight again', async () => {
  const a = await member('weak'), b = await member('weak');
  await party(a, b);
  await gatherAt(SLUG, a, b);
  const [ma, mb] = await startFight(SLUG, a, b);
  await play([ma, mb], { until: () => ma.bys.length >= 3 });
  // b's copy goes wrong: the next accepted action shows it, on one exact tick
  const victim = mb.f.units[2];
  victim.hp -= 3;
  const tamperedAt = mb.f.hashes.length;
  await play([ma, mb], { until: () => mb.firstDiff !== -1 || !!mb.ended });
  assert.equal(mb.firstDiff, tamperedAt);
  assert.equal(ma.firstDiff, -1);
  const pfs = b.sock.all('pf').length;
  b.sock.send({ t: 'pf-desync', fid: mb.fid, tick: mb.firstDiff });
  await waitFor(() => b.sock.all('pf').length === pfs + 1);
  assert.deepEqual(app.hub.parties.desyncs.at(-1), { fid: mb.fid, seat: 1, tick: tamperedAt });
  const fresh = new Mirror(b.sock);                                                   // rebuilt from the server's own log: right again
  ma.pump();
  assert.equal(fresh.firstDiff, -1);
  await play([ma, fresh]);
  assert.deepEqual([fresh.firstDiff, fresh.f.hashes, (fresh.ended as Msg).result], [-1, ma.f.hashes, 'win']);
});

test('a fight that will not end is called off: nothing gained, nothing used up', async () => {
  const a = await member('weak'), b = await member('weak');
  await party(a, b);
  await gatherAt(SLUG, a, b);
  const before = [await stored(a), await stored(b)];
  tune().maxActions = 5;
  const mirrors = await startFight(SLUG, a, b);
  await play(mirrors);
  for (const m of mirrors) assert.deepEqual([(m.ended as Msg).result, (m.ended as Msg).save, (m.ended as Msg).rep, m.n, m.f.over], ['void', undefined, undefined, 5, null]);
  assert.ok(mirrors[0].f.seats.some((s) => s.stats.used[0] > 0));                     // runes were cast in it…
  assert.deepEqual([await stored(a), await stored(b)], before);                      // …and are still there: the fight never counted
  assert.equal((await put(a, before[0].rev, a.save)).status, 200);
});

test('leaving a party fight: that member is settled at once with no reward, the others fight on', async () => {
  const a = await member('weak'), b = await member('strong');
  await party(a, b);
  await gatherAt(BAT, a, b);
  const before = await stored(a);
  const [ma, mb] = await startFight(BAT, a, b);
  ma.sendAct({ k: 'flee' });                                                          // seat 0 leaves on the first turn
  await waitFor(() => a.sock.find('pf-end') !== undefined);
  const end = a.sock.find('pf-end') as Msg;
  assert.deepEqual([end.result, end.rep.xp, end.rep.hides, end.save.fights, end.save.wins, end.rev], ['flee', 0, 0, 1, 0, before.rev + 1]);
  assert.deepEqual((await stored(a)).save, end.save);
  assert.equal((await put(a, end.rev, end.save)).status, 200);                        // their save is theirs again while the fight goes on
  assert.deepEqual([app.hub.parties.fightId(uidOf(a.sub)), app.hub.parties.fightId(uidOf(b.sub))], [0, mb.fid]);
  await play([mb]);
  assert.deepEqual([mb.firstDiff, mb.f.over, outcomeOf(mb.f, 0), (mb.ended as Msg).result, (await stored(b)).save.wins], [-1, 'win', 'flee', 'win', 1]);
  assert.equal(a.sock.all('pf-end').length, 1);
  assert.equal((await stored(a)).save.wins, 0);
  // a party member cannot walk out of the party while they are in the fight, but can afterwards
  b.sock.send({ t: 'leave' });
  await waitFor(() => partyNames(b).length === 0);
  void ma;
});
