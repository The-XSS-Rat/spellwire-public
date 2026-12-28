// The ten chests: every one starts broken, the solver proves the shortest repair, and the intended answer opens it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHESTS, chest, solve, evaluate, conflicts, difficulty, applied } from '../src/core/puzzles/chests.ts';
import { newGame } from '../src/core/game/save.ts';
import { openChestReward } from '../src/core/game/progress.ts';

test('there are ten chests, each within the solver limits: 20 options and 4 locks at most', () => {
  assert.deepEqual(CHESTS.map((c) => c.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const c of CHESTS) {
    assert.ok(c.changes.length >= 6 && c.changes.length <= 20, `chest ${c.n} has ${c.changes.length} options`);
    assert.ok(c.locks >= 1 && c.locks <= 4);
    assert.equal(new Set(c.changes.map((x) => x.id)).size, c.changes.length, `chest ${c.n} has duplicate option ids`);
    for (const id of c.answer) assert.ok(c.changes.some((x) => x.id === id), `chest ${c.n}: answer uses unknown option ${id}`);
    for (const dev of [...c.spec().hosts, ...c.spec().switches, ...c.spec().routers]) assert.ok(c.layout[dev.id], `chest ${c.n}: ${dev.id} has no place in the drawing`);
  }
});

for (const c of CHESTS) {
  test(`chest ${c.n} "${c.name}": starts broken, shortest repair is ${c.locks} change${c.locks > 1 ? 's' : ''}, the answer opens it`, () => {
    const base = evaluate(c, []);
    assert.equal(base.ok, false, 'must start broken');
    assert.ok(base.fails.length > 0);
    const s = solve(c, 4);
    assert.equal(s.startsBroken, true);
    assert.equal(s.min, c.locks, `solver found a ${s.min}-change repair: ${JSON.stringify(s.solutions[0])}`);
    const key = (ids: string[]) => ids.slice().sort().join('+');
    assert.ok(s.solutions.map(key).includes(key(c.answer)), 'the intended answer is among the shortest repairs');
    assert.equal(evaluate(c, c.answer).ok, true);
    // every strictly smaller pick fails, so no shorter answer exists (the solver tried them all)
    for (const id of c.answer) if (c.answer.length > 1) assert.equal(evaluate(c, c.answer.filter((x) => x !== id)).ok, false, `works without ${id}`);
    const d = difficulty(c, s);
    assert.ok(d >= 1 && d <= 5);
  });
}

test('answers worked out by hand before running the solver', () => {
  const sols = (n: number) => solve(chest(n)).solutions.map((s) => s.join(' + ')).sort();
  assert.deepEqual(sols(1), ['S1.p2.v10']);                             // only moving B into VLAN 10 joins A–B and keeps A from C
  assert.deepEqual(sols(2), ['S2.stpon + S3.stpon']);                   // every switch on the loop needs spanning tree
  assert.deepEqual(sols(3), ['S1.prio61440', 'S3.prio4096']);           // crown S3, or dethrone S1: both block the S1–S4 cable instead
  assert.deepEqual(sols(5), ['S2.p3.allow20']);
  assert.deepEqual(sols(7), ['S1.p3.allow20 + B.gw.10.0.20.254']);
  assert.deepEqual(sols(8), ['R1.route.10.0.2.0/24.10.0.12.2 + R2.route.10.0.1.0/24.10.0.12.1']);   // the wide /8 route loses to the wrong /24
  assert.deepEqual(sols(10), ['S2.stpon + S2.p4.allow20 + S2.p1.v20 + B.gw.10.0.20.254']);
});

test('what goes wrong is named', () => {
  assert.deepEqual(evaluate(chest(1), []).fails, ['A cannot ping B']);
  assert.deepEqual(evaluate(chest(1), ['S1.p1.v20']).fails, ['C can hear A — they must stay separate']);
  assert.deepEqual(evaluate(chest(2), []).fails, ['broadcast storm: frames circle the loop forever']);
  assert.equal(evaluate(chest(2), []).runs[0].storm, true);
  // unplugging a cable stops the storm but leaves no spare path
  const cut = evaluate(chest(2), ['cut.S2-S3']);
  assert.equal(cut.runs[0].fails.length, 0);
  assert.ok(cut.fails.some((f) => /^with the S1–S2 cable cut: /.test(f)));
  assert.deepEqual(evaluate(chest(9), ['S1.p2.allow10', 'S3.p1.allow10']).fails, ['broadcast storm: frames circle the loop forever']);
});

test('the frames of a failed try can be watched: the trace shows the VLAN tag being dropped', () => {
  const v = evaluate(chest(5), []);
  const drop = v.runs[0].trace.find((l) => l.includes('drop') && l.includes('v20'));
  assert.ok(drop && /S2 drop p3 BB:02>FF:FF v20 arp\? 10\.0\.0\.4 : vlan$/.test(drop), String(drop));
  // spanning tree view after the Wrong King: the cable VLAN 20 needs is the one that is blocked
  const king = evaluate(chest(3), []).runs[0];
  assert.deepEqual(king.ports.filter((p) => p.role === 'blocked').map((p) => `${p.sw}.p${p.port}`), ['S3.p2']);
  assert.deepEqual(Object.values(king.roots), ['S1', 'S1', 'S1', 'S1']);
  const fixed = evaluate(chest(3), ['S3.prio4096']).runs[0];
  assert.deepEqual(fixed.ports.filter((p) => p.role === 'blocked').map((p) => `${p.sw}.p${p.port}`), ['S1.p3']);
});

test('two settings for the same port cannot be picked together, and a try is deterministic', () => {
  assert.equal(conflicts(chest(1), ['S1.p2.v10', 'S1.p2.v30']), true);
  assert.equal(conflicts(chest(1), ['S1.p2.v10', 'S1.p3.v30']), false);
  const a = evaluate(chest(10), chest(10).answer), b = evaluate(chest(10), chest(10).answer);
  assert.deepEqual(a.runs.map((r) => r.trace), b.runs.map((r) => r.trace));
  assert.equal(a.runs.length, 3);   // all cables, and one run per switch-to-switch cable cut
  assert.equal(applied(chest(1), ['S1.p2.v10']).switches[0].ports[2].mode, 'access');
});

test('opening a chest pays once: xp, coins, an empty rune, and gear from even chests', () => {
  const s = newGame(9);
  const r = openChestReward(s, 2, 95, 3);
  assert.ok(r && r.xp === 100 && r.coins === 60 && r.empties === 1 && r.item && r.item.puzzle === null && r.item.solved);
  assert.deepEqual([s.coins, s.empties, s.items.length, s.level], [60, 1, 1, 2]);
  assert.deepEqual(s.chests['2'], { solved: true, tries: 3, seconds: 95, diff: 0, fun: 0 });
  assert.equal(openChestReward(s, 2, 10, 1), null);
  assert.equal(s.coins, 60);
  const odd = openChestReward(s, 1, 30, 1);
  assert.ok(odd && odd.item === null);
});
