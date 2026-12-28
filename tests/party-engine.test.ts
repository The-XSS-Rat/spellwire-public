// The fight engine with several players: a fight alone is unchanged, a party fight replays bit-identically,
// turns belong to one player at a time, nobody can hurt a party member, and a difference is caught on its tick.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Rng } from '../src/core/rng.ts';
import { createFight, act, replay, verifyReplay, stateHash, legalMoves, targetsFrom, firstHashDiff, outcomeOf, seatsOf, RULES_VERSION, MAX_PARTY, PACK_HP_PCT } from '../src/core/combat/engine.ts';
import type { FightSetup, Action, Fight, PlayerSetup } from '../src/core/combat/engine.ts';
import { MONSTERS, monsterHp } from '../src/core/combat/monsters.ts';
import { botAction, caretakerAction, botPlay } from '../src/core/game/bot.ts';
import { randomPartySetup, playOut, fixedFight, fixedPartyFight, digest, TEST_STAFF } from './helpers/gen.ts';

const BOLT = 'spell a: bolt {\n  hit(FROST, 40)\n}';
const BURST = 'spell b: burst {\n  each { hit(FIRE, 30) }\n}';
const FIELD = 'spell c: field {\n  each { hit(FIRE, 30) }\n}';
const player = (over: Partial<PlayerSetup> = {}): PlayerSetup => ({ level: 1, maxhp: 100, speed: 100, staffSrc: TEST_STAFF, staffTier: 1, runes: [BOLT, BURST, FIELD].map((src, i) => ({ name: 'r' + i, src, count: 20, skill: 1 })), mods: [], defs: [], ...over });
function party(monsters: FightSetup['monsters'], allies: { x: number; y: number; over?: Partial<PlayerSetup> }[], seed = 7, over: Partial<PlayerSetup> = {}): FightSetup {
  return { rules: RULES_VERSION, seed, px: 1, py: 3, player: player(over), allies: allies.map((a) => ({ player: player(a.over), x: a.x, y: a.y })), monsters };
}
const dummy = (x: number, y: number) => ({ kind: 'dummy', level: 1, x, y, color: -1 });
const must = (f: Fight, a: Action, who?: number) => { assert.equal(act(f, a, who), null); };

// The digests of twelve fixed fights alone, taken from the engine before it knew about parties.
const SOLO_BEFORE = '1=109:1acaf111/lose 2=122:902784db/lose 3=76:a10b4b97/lose 4=58:c8adf682/lose 5=109:2d8607cc/lose 6=178:ca4aa9fd/win 7=157:15c623dd/win 8=79:94132eb1/lose 9=58:c63abdc/win 10=58:79219963/win 11=80:85b2133/lose 12=76:c5236331/lose';

test('a fight alone is a party of one: every hash is what it was before parties existed', () => {
  const now = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((s) => { const f = fixedFight(s); return `${s}=${digest(f.hashes)}/${f.over}`; }).join(' ');
  assert.equal(now, SOLO_BEFORE);
  const f = fixedFight(6);
  assert.equal(f.seats.length, 1);
  assert.equal(f.runes, f.seats[0].runes);
  assert.equal(f.stats, f.seats[0].stats);
  assert.deepEqual(seatsOf(f.setup).map((s) => [s.x, s.y]), [[1, 3]]);
});

test('300 random party fights of 2 to 4 players replay bit-identically: every per-tick hash matches', () => {
  const rng = new Rng(4242);
  let ticks = 0, wins = 0, losses = 0;
  const sizes = [0, 0, 0, 0, 0];
  for (let i = 0; i < 300; i++) {
    const size = 2 + rng.int(3);
    const f = playOut(randomPartySetup(rng, size), new Rng(i));
    sizes[size]++;
    assert.equal(f.seats.length, size);
    assert.equal(f.hashes.length, f.tick);
    const v = verifyReplay(f);
    assert.deepEqual([v.ok, v.firstDiff], [true, -1], `fight ${i}`);
    // the list of actions alone rebuilds it: nothing says who acted, the engine knows whose turn it was
    const g = replay(f.setup, f.actions);
    assert.deepEqual(g.hashes, f.hashes);
    assert.deepEqual(g.seats.map((s) => s.stats), f.seats.map((s) => s.stats));
    ticks += f.tick;
    if (f.over === 'win') wins++; else if (f.over === 'lose') losses++;
  }
  assert.ok(sizes[2] > 50 && sizes[3] > 50 && sizes[4] > 50, `sizes ${sizes}`);
  assert.ok(ticks > 20000 && wins > 40 && losses > 40, `ticks=${ticks} wins=${wins} losses=${losses}`);
});

test('the same party fights give the same hashes in a separate Node process', () => {
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
  const here = seeds.map((s) => { const f = fixedPartyFight(s); return `${s}=${digest(f.hashes)}/${f.over}`; }).join(' ');
  const child = spawnSync(process.execPath, [new URL('./helpers/digest-cli.ts', import.meta.url).pathname, 'party', ...seeds.map(String)], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), here);
});

test('same seed and same actions give the same hashes; another seed or one other action does not', () => {
  const base = randomPartySetup(new Rng(99), 3);
  const a = playOut(base);
  const again = playOut(base);
  assert.deepEqual(again.hashes, a.hashes);
  assert.deepEqual(again.actions, a.actions);
  assert.notDeepEqual(playOut({ ...base, seed: base.seed + 1 }).hashes, a.hashes);
  // the second player waits instead of what they did: the fights part ways
  const b = createFight(base);
  must(b, a.actions[0]);
  must(b, { k: 'wait' });
  for (const x of a.actions.slice(2)) { if (b.over || act(b, x) !== null) break; }
  assert.notEqual(firstHashDiff(a.hashes, b.hashes), -1);
});

test('a turn belongs to one player: a choice from anyone else is refused and changes nothing', () => {
  const f = createFight(party([dummy(5, 3)], [{ x: 1, y: 1 }, { x: 1, y: 5 }]));
  assert.deepEqual([f.awaiting, f.turn], [true, 0]);                    // equal speed: seats take their turns in order
  const h = stateHash(f), ev = f.events.length;
  for (const who of [1, 2, 3, -1, 99]) assert.equal(act(f, { k: 'rune', slot: 0, tx: 5, ty: 3 }, who), 'it is not your turn');
  assert.equal(act(f, { k: 'flee' }, 1), 'it is not your turn');
  assert.deepEqual([stateHash(f), f.events.length, f.actions.length, f.seats[1].runes[0].count], [h, ev, 0, 20]);
  must(f, { k: 'rune', slot: 0, tx: 5, ty: 3 }, 0);
  assert.equal(f.turn, 1);
  assert.equal(act(f, { k: 'wait' }, 0), 'it is not your turn');          // seat 0 has had its turn
  must(f, { k: 'wait' }, 1);
  assert.equal(f.turn, 2);
  must(f, { k: 'staff', tx: 5, ty: 3 }, 2);
  // each player spent their own runes and mana, nobody else's
  assert.deepEqual(f.seats.map((s) => s.runes[0].count), [19, 20, 20]);
  assert.deepEqual(f.seats.map((s) => s.stats.used[0]), [1, 0, 0]);
  assert.deepEqual(f.seats.map((s) => s.stats.staffCasts), [0, 0, 1]);
  assert.ok(f.units[2].mana < f.units[0].mana);
  assert.ok(f.seats[0].stats.dealt > 0 && f.seats[2].stats.dealt > 0 && f.seats[1].stats.dealt === 0);
});

test('nobody can hurt a party member: spells reach monsters only, and a field leaves allies alone', () => {
  const f = createFight(party([dummy(4, 3)], [{ x: 3, y: 3 }, { x: 3, y: 2 }], 3, { maxhp: 500 }));
  const me = f.units[0];
  // aimed straight at an ally: nothing; a burst centred on an ally reaches only the monster beside them
  assert.deepEqual(targetsFrom(f, me, me.x, me.y, 'bolt', 3, 3), []);
  assert.deepEqual(targetsFrom(f, me, me.x, me.y, 'burst', 3, 3), [3]);
  assert.deepEqual(targetsFrom(f, me, me.x, me.y, 'beam', 2, 3), [3]);    // the beam passes through the ally on (3,3)
  assert.equal(act(f, { k: 'rune', slot: 0, tx: 3, ty: 3 }, 0), 'that rune reaches nothing there');
  // a field under both allies burns the monster that stands in it, turn after turn, and never the allies
  const g = createFight(party([{ kind: 'frost_slug', level: 20, x: 4, y: 3 }], [{ x: 3, y: 3, over: { maxhp: 100000 } }, { x: 3, y: 2, over: { maxhp: 100000 } }], 3, { maxhp: 100000 }));
  must(g, { k: 'rune', slot: 2, tx: 4, ty: 3 }, 0);
  for (let i = 0; i < 40 && !g.over; i++) must(g, { k: 'wait' });
  const fieldHits = g.events.filter((e) => e.t === 'hit' && e.s === 'field');
  assert.ok(fieldHits.length >= 2);
  assert.deepEqual([...new Set(fieldHits.map((e) => e.id))], [3]);
  assert.equal(g.events.some((e) => e.t === 'hit' && (e.id ?? 9) < 3 && e.s !== 'spell'), false);
  assert.ok(g.seats[0].stats.dealt > 0);                                    // the field's burns count for the one who laid it
  assert.deepEqual([g.seats[1].stats.dealt, g.seats[2].stats.dealt], [0, 0]);
  // an ally stands in the way like any unit: nobody can step onto their tile
  assert.equal(legalMoves(f, 0).some((m) => (m.x === 3 && m.y === 3) || (m.x === 3 && m.y === 2)), false);
});

test('the pack grows with the party: the same monsters with 60% more health per extra member', () => {
  const bat = { kind: 'ember_bat', level: 3, x: 8, y: 3 };
  const base = monsterHp(MONSTERS.ember_bat, 3);
  const sizes = [0, 1, 2, 3].map((n) => createFight(party([bat], [{ x: 1, y: 1 }, { x: 1, y: 5 }, { x: 0, y: 3 }].slice(0, n))));
  assert.equal(PACK_HP_PCT, 60);
  assert.deepEqual(sizes.map((f) => f.units[f.seats.length].maxhp), [base, Math.floor(base * 1.6), Math.floor(base * 2.2), Math.floor(base * 2.8)]);
  assert.deepEqual(sizes.map((f) => f.units.filter((u) => u.side === 1).length), [1, 1, 1, 1]);
  assert.throws(() => createFight(party([bat], [{ x: 1, y: 1 }, { x: 1, y: 5 }, { x: 0, y: 3 }, { x: 0, y: 1 }])), /at most 4/);
  assert.throws(() => createFight(party([bat], [{ x: 1, y: 3 }])), /same tile/);
  assert.equal(MAX_PARTY, 4);
});

test('monsters go for the nearest player', () => {
  // a slug that shoots: the ally on (6,3) is nearer than seat 0 on (1,3)
  const f = createFight(party([{ kind: 'frost_slug', level: 1, x: 9, y: 3 }], [{ x: 6, y: 3 }], 5));
  while (!f.over && f.seats[0].stats.taken + f.seats[1].stats.taken === 0) must(f, { k: 'wait' });
  assert.deepEqual([f.seats[0].stats.taken, f.seats[1].stats.taken > 0], [0, true]);
});

test('a member who goes down watches; the fight is lost only when everyone is down', () => {
  const reaper = [{ kind: 'night_reaper', level: 19, x: 8, y: 3 }, { kind: 'void_stalker', level: 19, x: 8, y: 2 }];
  const f = createFight(party(reaper, [{ x: 1, y: 1, over: { maxhp: 100000 } }], 11, { maxhp: 30 }));
  let asked0 = 0;
  while (!f.over && f.units[0].alive) must(f, { k: 'wait' });
  assert.equal(f.units[0].alive, false);
  assert.equal(f.over, null);                                               // one of two is down: the fight goes on
  assert.equal(outcomeOf(f, 0), null);
  for (let i = 0; i < 40 && !f.over; i++) { if (f.turn === 0) asked0++; must(f, { k: 'wait' }); }
  assert.equal(asked0, 0);                                                  // a player who is down is never asked again
  assert.equal(f.turn, 1);
  assert.equal(act(f, { k: 'wait' }, 0), 'it is not your turn');
  // and when the last one falls, it is lost for both
  const g = createFight(party(reaper, [{ x: 1, y: 1, over: { maxhp: 40 } }], 11, { maxhp: 30 }));
  while (!g.over) must(g, { k: 'wait' });
  assert.deepEqual([g.over, outcomeOf(g, 0), outcomeOf(g, 1)], ['lose', 'lose', 'lose']);
  assert.equal(verifyReplay(g).ok, true);
});

test('a member who is down still shares the win', () => {
  // a slow slug: seat 0 is down early, the ally finishes the fight alone
  const f = createFight(party([{ kind: 'frost_slug', level: 1, x: 3, y: 3 }], [{ x: 9, y: 6, over: { maxhp: 100000, level: 20 } }], 2, { maxhp: 10 }));
  while (!f.over && f.units[0].alive) must(f, { k: 'wait' });
  assert.equal(f.units[0].alive, false);
  let turns = 0;
  while (!f.over && turns++ < 300) must(f, botAction(f));
  assert.deepEqual([f.over, outcomeOf(f, 0), outcomeOf(f, 1)], ['win', 'win', 'win']);
});

test('leaving a party fight takes one player out; the others fight on', () => {
  const f = createFight(party([{ kind: 'ember_bat', level: 1, x: 8, y: 3 }], [{ x: 1, y: 1 }, { x: 1, y: 5 }], 9));
  must(f, { k: 'flee' }, 0);
  assert.deepEqual([f.over, f.units[0].alive, f.units[0].fled, outcomeOf(f, 0)], [null, false, true, 'flee']);
  assert.ok(f.events.some((e) => e.t === 'flee' && e.id === 0));
  assert.equal(f.turn, 1);
  let turns = 0;
  while (!f.over && turns++ < 300) { assert.notEqual(f.turn, 0); must(f, botAction(f)); }
  assert.deepEqual([f.over, outcomeOf(f, 0), outcomeOf(f, 1), outcomeOf(f, 2)], ['win', 'flee', 'win', 'win']);
  assert.equal(verifyReplay(f).ok, true);
  // everyone leaves: the fight ends as an escape
  const g = createFight(party([dummy(8, 3)], [{ x: 1, y: 1 }], 9));
  must(g, { k: 'flee' }); must(g, { k: 'flee' });
  assert.deepEqual([g.over, outcomeOf(g, 0), outcomeOf(g, 1)], ['flee', 'flee', 'flee']);
  // one is down and the other leaves: lost for the one who fell, an escape for the one who left
  const h = createFight(party([{ kind: 'night_reaper', level: 19, x: 8, y: 3 }], [{ x: 1, y: 1, over: { maxhp: 100000 } }], 11, { maxhp: 20 }));
  while (!h.over && h.units[0].alive) must(h, { k: 'wait' });
  must(h, { k: 'flee' }, 1);
  assert.deepEqual([h.over, outcomeOf(h, 0), outcomeOf(h, 1)], ['lose', 'lose', 'flee']);
});

test('an injected difference is caught on the tick it happens', () => {
  const setup = randomPartySetup(new Rng(31), 3);
  const server = playOut(setup);
  assert.ok(server.actions.length > 6);
  // a client replays the accepted actions; just before action 4 its copy is tampered with (a monster loses 1 health)
  const client = createFight(setup);
  const upTo = 4;
  for (const a of server.actions.slice(0, upTo)) must(client, a);
  const tamperedAt = client.hashes.length;                                  // ticks run so far: the next tick is the first that can differ
  assert.equal(firstHashDiff(client.hashes, server.hashes.slice(0, client.hashes.length)), -1);
  const victim = client.units.find((u) => u.side === 1 && u.alive);
  assert.ok(victim);
  victim.hp -= 1;
  for (const a of server.actions.slice(upTo)) { if (client.over || act(client, a) !== null) break; }
  assert.equal(firstHashDiff(client.hashes, server.hashes), tamperedAt);
});

test('the caretaker for an absent member spends none of their runes and never leaves', () => {
  const setup = randomPartySetup(new Rng(77), 2);
  const f = createFight(setup);
  const before = f.seats[1].runes.map((r) => r.count);
  let turns = 0, staff = 0;
  while (!f.over && turns++ < 400) {
    const a = f.turn === 1 ? caretakerAction(f, 1) : botAction(f);
    if (f.turn === 1) { assert.ok(a.k === 'wait' || a.k === 'staff'); assert.equal(a.mx, undefined); if (a.k === 'staff') staff++; }
    must(f, a);
  }
  assert.deepEqual(f.seats[1].runes.map((r) => r.count), before);
  assert.deepEqual(f.seats[1].stats.used.reduce((x, y) => x + y, 0), 0);
  assert.ok(turns > 3);
  void staff;
  // botPlay plays every seat to the end
  const g = createFight(randomPartySetup(new Rng(78), 4));
  botPlay(g, act);
  assert.ok(g.over);
});
