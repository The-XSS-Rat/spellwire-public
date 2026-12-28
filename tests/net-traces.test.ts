// Hand-written expected frame traces. Written from docs/NET-SPEC.md BEFORE the simulator existed.
// Do not edit an expected trace to make a test pass: fix the simulator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NetSim } from '../src/core/net/sim.ts';
import type { NetSpec } from '../src/core/net/sim.ts';

const acc = (vlan: number) => ({ mode: 'access' as const, vlan });
const trunk = (allowed: number[], native: number) => ({ mode: 'trunk' as const, allowed, native });

function oneSwitch(): NetSpec {
  return {
    hosts: [
      { id: 'A', mac: 'AA:01', ip: '10.0.0.1/24' },
      { id: 'B', mac: 'BB:02', ip: '10.0.0.2/24' },
      { id: 'C', mac: 'CC:03', ip: '10.0.0.3/24' },
    ],
    switches: [{ id: 'S1', num: 1, stp: false, priority: 32768, ports: { 1: acc(1), 2: acc(1), 3: acc(1) } }],
    routers: [],
    links: [
      { a: 'A', ap: 0, b: 'S1', bp: 1 },
      { a: 'B', ap: 0, b: 'S1', bp: 2 },
      { a: 'C', ap: 0, b: 'S1', bp: 3 },
    ],
  };
}

const TRACE_LEARN = [
  '0 A tx p0 AA:01>FF:FF -- arp? 10.0.0.2',
  '1 S1 rx p1 AA:01>FF:FF -- arp? 10.0.0.2',
  '1 S1 learn AA:01 v1 p1',
  '1 S1 tx p2 AA:01>FF:FF -- arp? 10.0.0.2',
  '1 S1 tx p3 AA:01>FF:FF -- arp? 10.0.0.2',
  '2 B rx p0 AA:01>FF:FF -- arp? 10.0.0.2',
  '2 B tx p0 BB:02>AA:01 -- arp! 10.0.0.2',
  '2 C rx p0 AA:01>FF:FF -- arp? 10.0.0.2',
  '3 S1 rx p2 BB:02>AA:01 -- arp! 10.0.0.2',
  '3 S1 learn BB:02 v1 p2',
  '3 S1 tx p1 BB:02>AA:01 -- arp! 10.0.0.2',
  '4 A rx p0 BB:02>AA:01 -- arp! 10.0.0.2',
  '4 A tx p0 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
  '5 S1 rx p1 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
  '5 S1 tx p2 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
  '6 B rx p0 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
  '6 B tx p0 BB:02>AA:01 -- pong 10.0.0.2>10.0.0.1 ttl=8',
  '7 S1 rx p2 BB:02>AA:01 -- pong 10.0.0.2>10.0.0.1 ttl=8',
  '7 S1 tx p1 BB:02>AA:01 -- pong 10.0.0.2>10.0.0.1 ttl=8',
  '8 A rx p0 BB:02>AA:01 -- pong 10.0.0.2>10.0.0.1 ttl=8',
  '8 A ok pong from 10.0.0.2',
];

test('MAC learning: flood the unknown, then unicast only where the MAC lives', () => {
  const sim = new NetSim(oneSwitch());
  const id = sim.ping('A', '10.0.0.2');
  sim.run(10);
  assert.deepEqual(sim.trace, TRACE_LEARN);
  assert.equal(sim.pingOk(id), true);
  // C heard the broadcast and nothing else: the ping itself never reached it.
  assert.deepEqual(sim.heard('C'), ['AA:01>FF:FF -- arp? 10.0.0.2']);
  assert.deepEqual(sim.macTable('S1'), [
    { mac: 'AA:01', vlan: 1, port: 1, static: false },
    { mac: 'BB:02', vlan: 1, port: 2, static: false },
  ]);
});

test('MAC aging: a forgotten address is flooded again and re-learned', () => {
  const sim = new NetSim(oneSwitch(), { macAge: 20 });
  sim.ping('A', '10.0.0.2');
  sim.run(40);
  const id = sim.ping('A', '10.0.0.2');
  sim.run(10);
  assert.deepEqual(sim.trace, [
    ...TRACE_LEARN,
    '40 A tx p0 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
    '41 S1 rx p1 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
    '41 S1 age AA:01 v1',
    '41 S1 learn AA:01 v1 p1',
    '41 S1 age BB:02 v1',
    '41 S1 tx p2 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
    '41 S1 tx p3 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
    '42 B rx p0 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
    '42 B tx p0 BB:02>AA:01 -- pong 10.0.0.2>10.0.0.1 ttl=8',
    '42 C rx p0 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8',
    '42 C drop p0 AA:01>BB:02 -- ping 10.0.0.1>10.0.0.2 ttl=8 : not-mine',
    '43 S1 rx p2 BB:02>AA:01 -- pong 10.0.0.2>10.0.0.1 ttl=8',
    '43 S1 learn BB:02 v1 p2',
    '43 S1 tx p1 BB:02>AA:01 -- pong 10.0.0.2>10.0.0.1 ttl=8',
    '44 A rx p0 BB:02>AA:01 -- pong 10.0.0.2>10.0.0.1 ttl=8',
    '44 A ok pong from 10.0.0.2',
  ]);
  assert.equal(sim.pingOk(id), true);
});

test('VLAN isolation: a broadcast never leaves its VLAN', () => {
  const spec: NetSpec = {
    hosts: [
      { id: 'A', mac: 'AA:01', ip: '10.0.0.1/24' },
      { id: 'B', mac: 'BB:02', ip: '10.0.0.2/24' },
      { id: 'C', mac: 'CC:03', ip: '10.0.0.3/24' },
      { id: 'D', mac: 'DD:04', ip: '10.0.0.4/24' },
    ],
    switches: [{ id: 'S1', num: 1, stp: false, priority: 32768, ports: { 1: acc(10), 2: acc(20), 3: acc(10), 4: acc(20) } }],
    routers: [],
    links: [
      { a: 'A', ap: 0, b: 'S1', bp: 1 },
      { a: 'B', ap: 0, b: 'S1', bp: 2 },
      { a: 'C', ap: 0, b: 'S1', bp: 3 },
      { a: 'D', ap: 0, b: 'S1', bp: 4 },
    ],
  };
  const sim = new NetSim(spec);
  const id = sim.ping('A', '10.0.0.2');
  sim.run(20);
  assert.deepEqual(sim.trace, [
    '0 A tx p0 AA:01>FF:FF -- arp? 10.0.0.2',
    '1 S1 rx p1 AA:01>FF:FF -- arp? 10.0.0.2',
    '1 S1 learn AA:01 v10 p1',
    '1 S1 tx p3 AA:01>FF:FF -- arp? 10.0.0.2',
    '2 C rx p0 AA:01>FF:FF -- arp? 10.0.0.2',
  ]);
  assert.equal(sim.pingOk(id), false);
  assert.deepEqual(sim.heard('B'), []);
  assert.deepEqual(sim.heard('D'), []);
});

function twoSwitches(s2Allowed: number[]): NetSpec {
  return {
    hosts: [
      { id: 'A', mac: 'AA:01', ip: '10.0.0.1/24' },
      { id: 'B', mac: 'BB:02', ip: '10.0.0.2/24' },
      { id: 'C', mac: 'CC:03', ip: '10.0.0.3/24' },
      { id: 'D', mac: 'DD:04', ip: '10.0.0.4/24' },
    ],
    switches: [
      { id: 'S1', num: 1, stp: false, priority: 32768, ports: { 1: acc(10), 2: acc(20), 3: trunk([10, 20], 1) } },
      { id: 'S2', num: 2, stp: false, priority: 32768, ports: { 1: acc(10), 2: acc(20), 3: trunk(s2Allowed, 1) } },
    ],
    routers: [],
    links: [
      { a: 'A', ap: 0, b: 'S1', bp: 1 },
      { a: 'B', ap: 0, b: 'S1', bp: 2 },
      { a: 'C', ap: 0, b: 'S2', bp: 1 },
      { a: 'D', ap: 0, b: 'S2', bp: 2 },
      { a: 'S1', ap: 3, b: 'S2', bp: 3 },
    ],
  };
}

test('Trunk tagging: VLAN 10 crosses the trunk tagged and comes out untagged', () => {
  const sim = new NetSim(twoSwitches([10]));
  const id = sim.ping('A', '10.0.0.3');
  sim.run(14);
  assert.deepEqual(sim.trace, [
    '0 A tx p0 AA:01>FF:FF -- arp? 10.0.0.3',
    '1 S1 rx p1 AA:01>FF:FF -- arp? 10.0.0.3',
    '1 S1 learn AA:01 v10 p1',
    '1 S1 tx p3 AA:01>FF:FF v10 arp? 10.0.0.3',
    '2 S2 rx p3 AA:01>FF:FF v10 arp? 10.0.0.3',
    '2 S2 learn AA:01 v10 p3',
    '2 S2 tx p1 AA:01>FF:FF -- arp? 10.0.0.3',
    '3 C rx p0 AA:01>FF:FF -- arp? 10.0.0.3',
    '3 C tx p0 CC:03>AA:01 -- arp! 10.0.0.3',
    '4 S2 rx p1 CC:03>AA:01 -- arp! 10.0.0.3',
    '4 S2 learn CC:03 v10 p1',
    '4 S2 tx p3 CC:03>AA:01 v10 arp! 10.0.0.3',
    '5 S1 rx p3 CC:03>AA:01 v10 arp! 10.0.0.3',
    '5 S1 learn CC:03 v10 p3',
    '5 S1 tx p1 CC:03>AA:01 -- arp! 10.0.0.3',
    '6 A rx p0 CC:03>AA:01 -- arp! 10.0.0.3',
    '6 A tx p0 AA:01>CC:03 -- ping 10.0.0.1>10.0.0.3 ttl=8',
    '7 S1 rx p1 AA:01>CC:03 -- ping 10.0.0.1>10.0.0.3 ttl=8',
    '7 S1 tx p3 AA:01>CC:03 v10 ping 10.0.0.1>10.0.0.3 ttl=8',
    '8 S2 rx p3 AA:01>CC:03 v10 ping 10.0.0.1>10.0.0.3 ttl=8',
    '8 S2 tx p1 AA:01>CC:03 -- ping 10.0.0.1>10.0.0.3 ttl=8',
    '9 C rx p0 AA:01>CC:03 -- ping 10.0.0.1>10.0.0.3 ttl=8',
    '9 C tx p0 CC:03>AA:01 -- pong 10.0.0.3>10.0.0.1 ttl=8',
    '10 S2 rx p1 CC:03>AA:01 -- pong 10.0.0.3>10.0.0.1 ttl=8',
    '10 S2 tx p3 CC:03>AA:01 v10 pong 10.0.0.3>10.0.0.1 ttl=8',
    '11 S1 rx p3 CC:03>AA:01 v10 pong 10.0.0.3>10.0.0.1 ttl=8',
    '11 S1 tx p1 CC:03>AA:01 -- pong 10.0.0.3>10.0.0.1 ttl=8',
    '12 A rx p0 CC:03>AA:01 -- pong 10.0.0.3>10.0.0.1 ttl=8',
    '12 A ok pong from 10.0.0.3',
  ]);
  assert.equal(sim.pingOk(id), true);
  assert.deepEqual(sim.heard('B'), []);
  assert.deepEqual(sim.heard('D'), []);
});

test('Trunk pruning: a VLAN the far side does not allow is dropped at ingress', () => {
  const sim = new NetSim(twoSwitches([10]));
  const id = sim.ping('B', '10.0.0.4');
  sim.run(14);
  assert.deepEqual(sim.trace, [
    '0 B tx p0 BB:02>FF:FF -- arp? 10.0.0.4',
    '1 S1 rx p2 BB:02>FF:FF -- arp? 10.0.0.4',
    '1 S1 learn BB:02 v20 p2',
    '1 S1 tx p3 BB:02>FF:FF v20 arp? 10.0.0.4',
    '2 S2 rx p3 BB:02>FF:FF v20 arp? 10.0.0.4',
    '2 S2 drop p3 BB:02>FF:FF v20 arp? 10.0.0.4 : vlan',
  ]);
  assert.equal(sim.pingOk(id), false);
  // Allowing VLAN 20 on S2's trunk repairs it.
  const fixed = new NetSim(twoSwitches([10, 20]));
  const id2 = fixed.ping('B', '10.0.0.4');
  fixed.run(14);
  assert.equal(fixed.pingOk(id2), true);
});

test('Native VLAN mismatch: untagged frames change VLAN across the trunk', () => {
  const spec: NetSpec = {
    hosts: [
      { id: 'A', mac: 'AA:01', ip: '10.0.0.1/24' },
      { id: 'D', mac: 'DD:04', ip: '10.0.0.4/24' },
    ],
    switches: [
      { id: 'S1', num: 1, stp: false, priority: 32768, ports: { 1: acc(10), 3: trunk([10, 20], 10) } },
      { id: 'S2', num: 2, stp: false, priority: 32768, ports: { 2: acc(20), 3: trunk([10, 20], 20) } },
    ],
    routers: [],
    links: [
      { a: 'A', ap: 0, b: 'S1', bp: 1 },
      { a: 'D', ap: 0, b: 'S2', bp: 2 },
      { a: 'S1', ap: 3, b: 'S2', bp: 3 },
    ],
  };
  const sim = new NetSim(spec);
  const id = sim.ping('A', '10.0.0.4');
  sim.run(14);
  assert.deepEqual(sim.trace.slice(0, 17), [
    '0 A tx p0 AA:01>FF:FF -- arp? 10.0.0.4',
    '1 S1 rx p1 AA:01>FF:FF -- arp? 10.0.0.4',
    '1 S1 learn AA:01 v10 p1',
    '1 S1 tx p3 AA:01>FF:FF -- arp? 10.0.0.4',
    '2 S2 rx p3 AA:01>FF:FF -- arp? 10.0.0.4',
    '2 S2 learn AA:01 v20 p3',
    '2 S2 tx p2 AA:01>FF:FF -- arp? 10.0.0.4',
    '3 D rx p0 AA:01>FF:FF -- arp? 10.0.0.4',
    '3 D tx p0 DD:04>AA:01 -- arp! 10.0.0.4',
    '4 S2 rx p2 DD:04>AA:01 -- arp! 10.0.0.4',
    '4 S2 learn DD:04 v20 p2',
    '4 S2 tx p3 DD:04>AA:01 -- arp! 10.0.0.4',
    '5 S1 rx p3 DD:04>AA:01 -- arp! 10.0.0.4',
    '5 S1 learn DD:04 v10 p3',
    '5 S1 tx p1 DD:04>AA:01 -- arp! 10.0.0.4',
    '6 A rx p0 DD:04>AA:01 -- arp! 10.0.0.4',
    '6 A tx p0 AA:01>DD:04 -- ping 10.0.0.1>10.0.0.4 ttl=8',
  ]);
  assert.equal(sim.pingOk(id), true);
});

function stick(): NetSpec {
  return {
    hosts: [
      { id: 'A', mac: 'AA:01', ip: '10.0.10.1/24', gw: '10.0.10.254' },
      { id: 'B', mac: 'BB:02', ip: '10.0.20.1/24', gw: '10.0.20.254' },
    ],
    switches: [{ id: 'S1', num: 1, stp: false, priority: 32768, ports: { 1: acc(10), 2: acc(20), 3: trunk([10, 20], 1) } }],
    routers: [{ id: 'R1', mac: 'R1:00', ifaces: [{ port: 1, vlan: 10, ip: '10.0.10.254/24' }, { port: 1, vlan: 20, ip: '10.0.20.254/24' }] }],
    links: [
      { a: 'A', ap: 0, b: 'S1', bp: 1 },
      { a: 'B', ap: 0, b: 'S1', bp: 2 },
      { a: 'S1', ap: 3, b: 'R1', bp: 1 },
    ],
  };
}

test('Router on a stick: ARP for the gateway, route between VLANs, TTL drops by one', () => {
  const sim = new NetSim(stick());
  const id = sim.ping('A', '10.0.20.1');
  sim.run(18);
  assert.deepEqual(sim.trace, [
    '0 A tx p0 AA:01>FF:FF -- arp? 10.0.10.254',
    '1 S1 rx p1 AA:01>FF:FF -- arp? 10.0.10.254',
    '1 S1 learn AA:01 v10 p1',
    '1 S1 tx p3 AA:01>FF:FF v10 arp? 10.0.10.254',
    '2 R1 rx p1 AA:01>FF:FF v10 arp? 10.0.10.254',
    '2 R1 tx p1 R1:00>AA:01 v10 arp! 10.0.10.254',
    '3 S1 rx p3 R1:00>AA:01 v10 arp! 10.0.10.254',
    '3 S1 learn R1:00 v10 p3',
    '3 S1 tx p1 R1:00>AA:01 -- arp! 10.0.10.254',
    '4 A rx p0 R1:00>AA:01 -- arp! 10.0.10.254',
    '4 A tx p0 AA:01>R1:00 -- ping 10.0.10.1>10.0.20.1 ttl=8',
    '5 S1 rx p1 AA:01>R1:00 -- ping 10.0.10.1>10.0.20.1 ttl=8',
    '5 S1 tx p3 AA:01>R1:00 v10 ping 10.0.10.1>10.0.20.1 ttl=8',
    '6 R1 rx p1 AA:01>R1:00 v10 ping 10.0.10.1>10.0.20.1 ttl=8',
    '6 R1 tx p1 R1:00>FF:FF v20 arp? 10.0.20.1',
    '7 S1 rx p3 R1:00>FF:FF v20 arp? 10.0.20.1',
    '7 S1 learn R1:00 v20 p3',
    '7 S1 tx p2 R1:00>FF:FF -- arp? 10.0.20.1',
    '8 B rx p0 R1:00>FF:FF -- arp? 10.0.20.1',
    '8 B tx p0 BB:02>R1:00 -- arp! 10.0.20.1',
    '9 S1 rx p2 BB:02>R1:00 -- arp! 10.0.20.1',
    '9 S1 learn BB:02 v20 p2',
    '9 S1 tx p3 BB:02>R1:00 v20 arp! 10.0.20.1',
    '10 R1 rx p1 BB:02>R1:00 v20 arp! 10.0.20.1',
    '10 R1 tx p1 R1:00>BB:02 v20 ping 10.0.10.1>10.0.20.1 ttl=7',
    '11 S1 rx p3 R1:00>BB:02 v20 ping 10.0.10.1>10.0.20.1 ttl=7',
    '11 S1 tx p2 R1:00>BB:02 -- ping 10.0.10.1>10.0.20.1 ttl=7',
    '12 B rx p0 R1:00>BB:02 -- ping 10.0.10.1>10.0.20.1 ttl=7',
    '12 B tx p0 BB:02>R1:00 -- pong 10.0.20.1>10.0.10.1 ttl=8',
    '13 S1 rx p2 BB:02>R1:00 -- pong 10.0.20.1>10.0.10.1 ttl=8',
    '13 S1 tx p3 BB:02>R1:00 v20 pong 10.0.20.1>10.0.10.1 ttl=8',
    '14 R1 rx p1 BB:02>R1:00 v20 pong 10.0.20.1>10.0.10.1 ttl=8',
    '14 R1 tx p1 R1:00>AA:01 v10 pong 10.0.20.1>10.0.10.1 ttl=7',
    '15 S1 rx p3 R1:00>AA:01 v10 pong 10.0.20.1>10.0.10.1 ttl=7',
    '15 S1 tx p1 R1:00>AA:01 -- pong 10.0.20.1>10.0.10.1 ttl=7',
    '16 A rx p0 R1:00>AA:01 -- pong 10.0.20.1>10.0.10.1 ttl=7',
    '16 A ok pong from 10.0.20.1',
  ]);
  assert.equal(sim.pingOk(id), true);
});

test('Router: no gateway on the host, and no route on the router', () => {
  const spec = stick();
  delete spec.hosts[0].gw;
  const sim = new NetSim(spec);
  const id = sim.ping('A', '10.0.20.1');
  sim.run(6);
  assert.deepEqual(sim.trace, ['0 A fail no-route']);
  assert.equal(sim.pingOk(id), false);

  const sim2 = new NetSim(stick());
  const id2 = sim2.ping('A', '10.0.99.1');
  sim2.run(10);
  assert.equal(sim2.pingOk(id2), false);
  assert.equal(sim2.trace[sim2.trace.length - 1], '6 R1 drop p1 AA:01>R1:00 v10 ping 10.0.10.1>10.0.99.1 ttl=8 : no-route');
});

test('Static entries beat learning, and a frame is never sent back out of its own port', () => {
  // Chest "The Twins": D wears A's MAC, and a static entry on S1 points CC:03 the wrong way.
  const spec: NetSpec = {
    hosts: [
      { id: 'A', mac: 'AA:01', ip: '10.0.0.1/24' },
      { id: 'B', mac: 'BB:02', ip: '10.0.0.2/24' },
      { id: 'C', mac: 'CC:03', ip: '10.0.0.3/24' },
    ],
    switches: [
      { id: 'S1', num: 1, stp: false, priority: 32768, ports: { 1: acc(1), 2: acc(1), 3: acc(1) }, statics: [{ mac: 'CC:03', vlan: 1, port: 2 }] },
      { id: 'S2', num: 2, stp: false, priority: 32768, ports: { 1: acc(1), 3: acc(1) } },
    ],
    routers: [],
    links: [
      { a: 'A', ap: 0, b: 'S1', bp: 1 },
      { a: 'B', ap: 0, b: 'S1', bp: 2 },
      { a: 'C', ap: 0, b: 'S2', bp: 1 },
      { a: 'S1', ap: 3, b: 'S2', bp: 3 },
    ],
  };
  const sim = new NetSim(spec);
  const id = sim.ping('A', '10.0.0.3');
  sim.run(12);
  // The ARP reply from C reaches S1 on port 3; the static entry stays on port 2, so nothing is learned for CC:03.
  assert.equal(sim.pingOk(id), false);
  assert.deepEqual(sim.macTable('S1').find((e) => e.mac === 'CC:03'), { mac: 'CC:03', vlan: 1, port: 2, static: true });
  // A's ping to CC:03 is sent out of port 2 (towards B), who drops it.
  assert.ok(sim.trace.includes('7 S1 tx p2 AA:01>CC:03 -- ping 10.0.0.1>10.0.0.3 ttl=8'));
  assert.ok(sim.trace.includes('8 B drop p0 AA:01>CC:03 -- ping 10.0.0.1>10.0.0.3 ttl=8 : not-mine'));

  // B pinging C: the frame for CC:03 arrives on port 2 and the static entry also says port 2.
  const sim2 = new NetSim(spec);
  sim2.ping('B', '10.0.0.3');
  sim2.run(12);
  assert.ok(sim2.trace.includes('7 S1 drop p2 BB:02>CC:03 -- ping 10.0.0.2>10.0.0.3 ttl=8 : same-port'));
});

test('Determinism: the same history gives the same trace and the same state hash', () => {
  const a = new NetSim(stick());
  const b = new NetSim(stick());
  for (const s of [a, b]) { s.ping('A', '10.0.20.1'); s.run(9); s.ping('B', '10.0.10.1'); s.run(20); }
  assert.deepEqual(a.trace, b.trace);
  assert.equal(a.stateHash(), b.stateHash());
  const c = new NetSim(stick());
  c.ping('A', '10.0.20.1'); c.run(29);
  assert.notEqual(a.stateHash(), c.stateHash());
});

test('Payloads: data frames are carried end to end, across the router', () => {
  const sim = new NetSim(stick());
  sim.send('A', '10.0.20.1', [1, 2, 3, 250]);
  sim.run(18);
  assert.deepEqual(sim.inbox('B'), [{ from: '10.0.10.1', payload: [1, 2, 3, 250] }]);
  assert.ok(sim.trace.includes('10 R1 tx p1 R1:00>BB:02 v20 data 10.0.10.1>10.0.20.1 ttl=7 len=4'));
});
