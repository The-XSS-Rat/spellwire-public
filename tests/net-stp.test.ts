// Spanning tree, storms and reconvergence. Expected results worked out by hand from docs/NET-SPEC.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NetSim } from '../src/core/net/sim.ts';
import type { NetSpec } from '../src/core/net/sim.ts';

const acc = (vlan: number) => ({ mode: 'access' as const, vlan });

// Triangle: S1.1—S2.1, S1.2—S3.1, S2.2—S3.2. Hosts A, B, C on port 3 of S1, S2, S3.
function triangle(stp: boolean[], prio: number[]): NetSpec {
  const sw = (i: number) => ({ id: `S${i}`, num: i, stp: stp[i - 1], priority: prio[i - 1], ports: { 1: acc(1), 2: acc(1), 3: acc(1) } });
  return {
    hosts: [
      { id: 'A', mac: 'AA:01', ip: '10.0.0.1/24' },
      { id: 'B', mac: 'BB:02', ip: '10.0.0.2/24' },
      { id: 'C', mac: 'CC:03', ip: '10.0.0.3/24' },
    ],
    switches: [sw(1), sw(2), sw(3)],
    routers: [],
    links: [
      { a: 'S1', ap: 1, b: 'S2', bp: 1 },
      { a: 'S1', ap: 2, b: 'S3', bp: 1 },
      { a: 'S2', ap: 2, b: 'S3', bp: 2 },
      { a: 'A', ap: 0, b: 'S1', bp: 3 },
      { a: 'B', ap: 0, b: 'S2', bp: 3 },
      { a: 'C', ap: 0, b: 'S3', bp: 3 },
    ],
  };
}
const ON = [true, true, true];
const EQ = [32768, 32768, 32768];

function pingAll(sim: NetSim): boolean[] {
  const out: boolean[] = [];
  for (const [h, ip] of [['A', '10.0.0.2'], ['B', '10.0.0.3'], ['A', '10.0.0.3']] as const) {
    const id = sim.ping(h, ip);
    sim.run(20);
    out.push(sim.pingOk(id));
  }
  return out;
}

test('STP: lowest switch number wins the election when priorities tie', () => {
  const sim = new NetSim(triangle(ON, EQ));
  sim.run(30);
  assert.deepEqual(['S1', 'S2', 'S3'].map((s) => sim.rootOf(s)), ['S1', 'S1', 'S1']);
  assert.equal(sim.portRole('S1', 1), 'designated');
  assert.equal(sim.portRole('S1', 2), 'designated');
  assert.equal(sim.portRole('S2', 1), 'root');
  assert.equal(sim.portRole('S2', 2), 'designated');
  assert.equal(sim.portRole('S3', 1), 'root');
  assert.equal(sim.portRole('S3', 2), 'blocked');   // the end farther from the root (worse bridge id) blocks
  assert.equal(sim.portState('S3', 2), 'blocking');
  assert.equal(sim.portState('S2', 2), 'forwarding');
  assert.equal(sim.portState('S3', 3), 'forwarding');
  assert.deepEqual(pingAll(sim), [true, true, true]);
  assert.equal(sim.storm, false);
});

test('STP: a lower priority takes the crown and moves the blocked port', () => {
  const sim = new NetSim(triangle(ON, [32768, 32768, 4096]));
  sim.run(30);
  assert.deepEqual(['S1', 'S2', 'S3'].map((s) => sim.rootOf(s)), ['S3', 'S3', 'S3']);
  assert.equal(sim.portRole('S1', 2), 'root');
  assert.equal(sim.portRole('S2', 2), 'root');
  assert.equal(sim.portRole('S1', 1), 'designated');
  assert.equal(sim.portRole('S2', 1), 'blocked');
  assert.deepEqual(pingAll(sim), [true, true, true]);
  assert.equal(sim.storm, false);
});

test('STP: ports listen, then learn, then forward', () => {
  const sim = new NetSim(triangle(ON, EQ));
  sim.ping('A', '10.0.0.2');
  sim.run(3);
  assert.equal(sim.portState('S1', 3), 'listening');
  assert.deepEqual(sim.trace.slice(0, 3), [
    '0 A tx p0 AA:01>FF:FF -- arp? 10.0.0.2',
    '1 S1 rx p3 AA:01>FF:FF -- arp? 10.0.0.2',
    '1 S1 drop p3 AA:01>FF:FF -- arp? 10.0.0.2 : blocked',
  ]);
  sim.run(3);
  assert.equal(sim.portState('S1', 3), 'learning');
  sim.run(6);
  assert.equal(sim.portState('S1', 3), 'forwarding');
});

test('Storm: a loop with no spanning tree melts down', () => {
  const sim = new NetSim(triangle([false, false, false], EQ));
  const id = sim.ping('A', '10.0.0.2');
  sim.run(80);
  assert.equal(sim.storm, true);
  const frozenAt = sim.tick;
  sim.run(10);
  assert.equal(sim.tick, frozenAt);   // frozen after a storm
  void id;
});

test('Storm: a switch with STP off does not pass BPDUs on, so one STP switch cannot save a loop', () => {
  for (const stp of [[true, false, false], [true, true, false]]) {
    const sim = new NetSim(triangle(stp, EQ));
    sim.run(12);
    sim.ping('A', '10.0.0.2');
    sim.run(80);
    assert.equal(sim.storm, true, `stp=${stp}`);
  }
});

test('STP: the tree heals after a cable is cut', () => {
  const sim = new NetSim(triangle(ON, EQ));
  sim.run(30);
  sim.cut('S1', 1);
  sim.run(40);
  assert.equal(sim.rootOf('S2'), 'S1');
  assert.equal(sim.portRole('S2', 2), 'root');
  assert.equal(sim.portRole('S3', 2), 'designated');
  assert.equal(sim.portState('S3', 2), 'forwarding');
  assert.deepEqual(pingAll(sim), [true, true, true]);
  assert.equal(sim.storm, false);
});

test('STP: BPDUs stay out of the trace unless asked for', () => {
  const quiet = new NetSim(triangle(ON, EQ));
  quiet.run(10);
  assert.deepEqual(quiet.trace, []);
  const loud = new NetSim(triangle(ON, EQ), { traceBpdu: true });
  loud.run(1);
  assert.equal(loud.trace[0], '0 S1 tx p1 S1>STP -- bpdu root=32768.1 cost=0 from=32768.1');
});

test('300 random looped networks: any connected STP network settles with exactly one root and no storm', () => {
  // Small deterministic generator (no Math.random): rings and meshes of 3..6 switches.
  let s = 12345;
  const rnd = (n: number) => { s = (Math.imul(s, 1103515245) + 12345) | 0; return ((s >>> 8) % n + n) % n; };
  for (let round = 0; round < 300; round++) {
    const n = 3 + rnd(4);
    const ports: Record<number, ReturnType<typeof acc>>[] = [];
    const used: number[] = [];
    for (let i = 0; i < n; i++) { ports.push({}); used.push(0); }
    const links: NetSpec['links'] = [];
    const link = (a: number, b: number) => {
      const ap = ++used[a], bp = ++used[b];
      ports[a][ap] = acc(1); ports[b][bp] = acc(1);
      links.push({ a: `S${a + 1}`, ap, b: `S${b + 1}`, bp });
    };
    for (let i = 0; i < n; i++) link(i, (i + 1) % n);            // a ring, so there is always a loop
    const extra = rnd(3);
    for (let e = 0; e < extra; e++) { const a = rnd(n); const b = (a + 2 + rnd(n - 3 > 0 ? n - 3 : 1)) % n; if (a !== b) link(a, b); }
    const prios = [4096, 32768, 32768, 61440];
    const switches = ports.map((p, i) => ({ id: `S${i + 1}`, num: i + 1, stp: true, priority: prios[rnd(4)], ports: p }));
    const hosts = [0, n - 1].map((sw, k) => {
      const port = ++used[sw]; ports[sw][port] = acc(1);
      links.push({ a: `H${k}`, ap: 0, b: `S${sw + 1}`, bp: port });
      return { id: `H${k}`, mac: `0${k}:0${k}`, ip: `10.0.0.${k + 1}/24` };
    });
    const sim = new NetSim({ hosts, switches, routers: [], links });
    sim.run(60);
    const best = switches.slice().sort((a, b) => a.priority - b.priority || a.num - b.num)[0].id;
    for (const sw of switches) assert.equal(sim.rootOf(sw.id), best, `round ${round}`);
    const id = sim.ping('H0', '10.0.0.2');
    sim.run(40);
    assert.equal(sim.storm, false, `round ${round} stormed`);
    assert.equal(sim.pingOk(id), true, `round ${round} ping failed`);
  }
});

test('A bad spec is refused', () => {
  const spec = triangle(ON, EQ);
  spec.links.push({ a: 'S1', ap: 1, b: 'S3', bp: 3 });
  assert.throws(() => new NetSim(spec));
  const spec2 = triangle(ON, EQ);
  spec2.links.push({ a: 'S9', ap: 1, b: 'S3', bp: 4 });
  assert.throws(() => new NetSim(spec2));
});
