// The ten chests: broken networks to repair. Every chest runs on the real simulator.
// "Solved" means: from empty tables, on a fixed schedule, every required ping arrives and no forbidden frame is heard.
import { NetSim } from '../net/sim.ts';
import type { NetSpec, PortSpec, SwitchSpec, RouterSpec, HostSpec } from '../net/sim.ts';

export interface Change {
  id: string;
  label: string;
  /** Changes with the same group cannot be picked together (two settings for one port, say). */
  group: string;
  apply: (s: NetSpec) => void;
}
export interface Flow { a: string; b: string; want: 'ping' | 'apart' }

export interface ChestPuzzle {
  n: number;
  name: string;
  lesson: string;
  story: string;
  rules: string[];
  /** How many changes the lock accepts: the size of the shortest repair. */
  locks: number;
  spec: () => NetSpec;
  changes: Change[];
  flows: Flow[];
  /** Must keep working after any one switch-to-switch cable is cut. */
  survive: boolean;
  /** One intended answer (ids of changes), used by tests. */
  answer: string[];
  /** Where to draw each device, in tenths of a grid unit (whole numbers only in the core). */
  layout: Record<string, [number, number]>;
}

const acc = (vlan: number): PortSpec => ({ mode: 'access', vlan });
const trunk = (allowed: number[], native = 1): PortSpec => ({ mode: 'trunk', allowed, native });
const host = (id: string, mac: string, ip: string, gw?: string): HostSpec => (gw ? { id, mac, ip, gw } : { id, mac, ip });
const sw = (id: string, num: number, stp: boolean, ports: Record<number, PortSpec>, statics?: SwitchSpec['statics']): SwitchSpec =>
  ({ id, num, stp, priority: 32768, ports, ...(statics ? { statics } : {}) });
const link = (a: string, ap: number, b: string, bp: number) => ({ a, ap, b, bp });

const S = (s: NetSpec, id: string): SwitchSpec => { const x = s.switches.find((q) => q.id === id); if (!x) throw new Error('no switch ' + id); return x; };
const H = (s: NetSpec, id: string): HostSpec => { const x = s.hosts.find((q) => q.id === id); if (!x) throw new Error('no host ' + id); return x; };
const R = (s: NetSpec, id: string): RouterSpec => { const x = s.routers.find((q) => q.id === id); if (!x) throw new Error('no router ' + id); return x; };

// --- the kinds of change a lock may offer ---------------------------------------------------
const setVlan = (swId: string, port: number, vlan: number): Change => ({
  id: `${swId}.p${port}.v${vlan}`, label: `${swId} port ${port} → access VLAN ${vlan}`, group: `${swId}.p${port}.mode`,
  apply: (s) => { S(s, swId).ports[port] = acc(vlan); },
});
const allow = (swId: string, port: number, vlan: number): Change => ({
  id: `${swId}.p${port}.allow${vlan}`, label: `${swId} port ${port} trunk: also carry VLAN ${vlan}`, group: `${swId}.p${port}.allow${vlan}`,
  apply: (s) => { const p = S(s, swId).ports[port]; if (p.mode === 'trunk' && !p.allowed.includes(vlan)) p.allowed = [...p.allowed, vlan].sort((x, y) => x - y); },
});
const native = (swId: string, port: number, vlan: number): Change => ({
  id: `${swId}.p${port}.native${vlan}`, label: `${swId} port ${port} trunk: native VLAN → ${vlan}`, group: `${swId}.p${port}.native`,
  apply: (s) => { const p = S(s, swId).ports[port]; if (p.mode === 'trunk') p.native = vlan; },
});
const stp = (swId: string, on: boolean): Change => ({
  id: `${swId}.stp${on ? 'on' : 'off'}`, label: `turn spanning tree ${on ? 'ON' : 'OFF'} at ${swId}`, group: `${swId}.stp`,
  apply: (s) => { S(s, swId).stp = on; },
});
const prio = (swId: string, value: number): Change => ({
  id: `${swId}.prio${value}`, label: `${swId} priority → ${value}`, group: `${swId}.prio`,
  apply: (s) => { S(s, swId).priority = value; },
});
const unplug = (a: string, b: string, ap?: number): Change => ({
  id: `cut.${a}-${b}${ap ? '.p' + ap : ''}`, label: `unplug the ${a}–${b} cable${ap ? ` on port ${ap}` : ''}`, group: `cut.${a}-${b}${ap ?? ''}`,
  apply: (s) => { s.links = s.links.filter((l) => !(((l.a === a && l.b === b) || (l.a === b && l.b === a)) && (ap === undefined || (l.a === a ? l.ap : l.bp) === ap))); },
});
const newMac = (hostId: string, mac: string): Change => ({
  id: `${hostId}.mac`, label: `give ${hostId} the unused MAC ${mac}`, group: `${hostId}.mac`,
  apply: (s) => { H(s, hostId).mac = mac; },
});
const delStatic = (swId: string, mac: string): Change => ({
  id: `${swId}.del.${mac}`, label: `${swId}: delete the static entry for ${mac}`, group: `${swId}.static.${mac}`,
  apply: (s) => { const x = S(s, swId); x.statics = (x.statics ?? []).filter((e) => e.mac !== mac); },
});
const pointStatic = (swId: string, mac: string, port: number): Change => ({
  id: `${swId}.static.${mac}.p${port}`, label: `${swId}: point the static entry for ${mac} at port ${port}`, group: `${swId}.static.${mac}`,
  apply: (s) => { for (const e of S(s, swId).statics ?? []) if (e.mac === mac) e.port = port; },
});
const gateway = (hostId: string, gw: string): Change => ({
  id: `${hostId}.gw.${gw}`, label: `${hostId}: gateway → ${gw}`, group: `${hostId}.gw`,
  apply: (s) => { H(s, hostId).gw = gw; },
});
const route = (rId: string, net: string, via: string, replace = false): Change => ({
  id: `${rId}.route.${net}.${via}`, label: `${rId}: ${replace ? 'change the' : 'add a'} route to ${net} via ${via}`, group: `${rId}.route.${net}`,
  apply: (s) => { const r = R(s, rId); r.routes = [...(r.routes ?? []).filter((q) => q.net !== net), { net, via }]; },
});

const flows = (pings: string[], apart: string[] = []): Flow[] => [
  ...pings.map((p) => ({ a: p[0], b: p[1], want: 'ping' as const })),
  ...apart.map((p) => ({ a: p[0], b: p[1], want: 'apart' as const })),
];

// --- the chests ---------------------------------------------------------------------------------

export const CHESTS: ChestPuzzle[] = [
  {
    n: 1, name: 'The Sorting Room', lesson: 'access VLANs', locks: 1, survive: false,
    story: 'One switch, four hosts, one subnet. Someone sorted the ports into the wrong VLANs.',
    rules: ['A port in an access VLAN only talks to ports in the same VLAN.', 'A broadcast never leaves its VLAN.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.0.1/24'), host('B', 'BB:02', '10.0.0.2/24'), host('C', 'CC:03', '10.0.0.3/24'), host('D', 'DD:04', '10.0.0.4/24')],
      switches: [sw('S1', 1, false, { 1: acc(10), 2: acc(20), 3: acc(20), 4: acc(20) })],
      routers: [],
      links: [link('A', 0, 'S1', 1), link('B', 0, 'S1', 2), link('C', 0, 'S1', 3), link('D', 0, 'S1', 4)],
    }),
    changes: [1, 2, 3, 4].flatMap((p) => [10, 20, 30].map((v) => setVlan('S1', p, v))),
    flows: flows(['AB', 'CD'], ['AC']),
    answer: ['S1.p2.v10'],
    layout: { S1: [20, 10], A: [0, 0], B: [0, 20], C: [40, 0], D: [40, 20] },
  },
  {
    n: 2, name: 'The Storm Crypt', lesson: 'spanning tree', locks: 2, survive: true,
    story: 'Three switches in a triangle. Only S1 runs spanning tree, and the first broadcast never stops circling.',
    rules: ['A loop without spanning tree is a broadcast storm.', 'A switch with STP off never blocks a port and does not pass STP messages on.', 'The network must still work after any one switch-to-switch cable is cut.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.0.1/24'), host('B', 'BB:02', '10.0.0.2/24'), host('C', 'CC:03', '10.0.0.3/24')],
      switches: [sw('S1', 1, true, { 1: acc(1), 2: acc(1), 3: acc(1) }), sw('S2', 2, false, { 1: acc(1), 2: acc(1), 3: acc(1) }), sw('S3', 3, false, { 1: acc(1), 2: acc(1), 3: acc(1) })],
      routers: [],
      links: [link('S1', 1, 'S2', 1), link('S1', 2, 'S3', 1), link('S2', 2, 'S3', 2), link('A', 0, 'S1', 3), link('B', 0, 'S2', 3), link('C', 0, 'S3', 3)],
    }),
    changes: [stp('S2', true), stp('S3', true), unplug('S1', 'S2'), unplug('S2', 'S3'), unplug('S1', 'S3'), prio('S1', 4096), prio('S2', 4096), prio('S3', 4096)],
    flows: flows(['AB', 'BC', 'AC']),
    answer: ['S2.stpon', 'S3.stpon'],
    layout: { S1: [20, 0], S2: [10, 20], S3: [30, 20], A: [20, -12], B: [-4, 20], C: [44, 20] },
  },
  {
    n: 3, name: 'The Wrong King', lesson: 'root election', locks: 1, survive: false,
    story: 'Four switches in a ring. Each cable carries only some VLANs, and spanning tree has blocked the one cable VLAN 20 needs.',
    rules: ['There is one tree for all VLANs. The root is the lowest priority, then the lowest switch number.', 'Each switch keeps its best path to the root; on a tie it prefers the neighbour with the lower priority, then the lower number.', 'On the leftover cable, the end farther from the root blocks.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.40.1/24'), host('B', 'BB:02', '10.0.40.2/24'), host('C', 'CC:03', '10.0.30.1/24'), host('D', 'DD:04', '10.0.30.2/24'), host('E', 'EE:05', '10.0.20.1/24'), host('F', 'FF:06', '10.0.20.2/24')],
      switches: [
        sw('S1', 1, true, { 1: acc(40), 2: trunk([40]), 3: trunk([20, 30, 40]) }),
        sw('S2', 2, true, { 1: trunk([40]), 2: trunk([30]), 3: acc(40), 4: acc(30) }),
        sw('S3', 3, true, { 1: trunk([30]), 2: trunk([20]), 3: acc(30), 4: acc(20) }),
        sw('S4', 4, true, { 1: trunk([20, 30, 40]), 2: trunk([20]), 3: acc(20) }),
      ],
      routers: [],
      links: [link('S1', 2, 'S2', 1), link('S1', 3, 'S4', 1), link('S2', 2, 'S3', 1), link('S3', 2, 'S4', 2),
        link('A', 0, 'S1', 1), link('B', 0, 'S2', 3), link('C', 0, 'S2', 4), link('D', 0, 'S3', 3), link('E', 0, 'S3', 4), link('F', 0, 'S4', 3)],
    }),
    changes: ['S1', 'S2', 'S3', 'S4'].flatMap((s) => [prio(s, 4096), prio(s, 61440)]),
    flows: flows(['AB', 'CD', 'EF']),
    answer: ['S3.prio4096'],
    layout: { S1: [10, 0], S2: [30, 0], S3: [30, 20], S4: [10, 20], A: [-4, 0], B: [44, -5], C: [44, 5], D: [44, 15], E: [44, 25], F: [-4, 20] },
  },
  {
    n: 4, name: 'The Twins', lesson: 'MAC tables', locks: 2, survive: false,
    story: 'D wears A\'s MAC address, and somebody typed static entries into both switches. One of them is a lie.',
    rules: ['A static entry beats anything the switch learns.', 'A frame whose destination lives on the port it came in by is dropped.', 'Two hosts with one MAC confuse every table between them.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.0.1/24'), host('B', 'BB:02', '10.0.0.2/24'), host('C', 'CC:03', '10.0.0.3/24'), host('D', 'AA:01', '10.0.0.4/24')],
      switches: [
        sw('S1', 1, false, { 1: acc(1), 2: acc(1), 3: acc(1) }, [{ mac: 'CC:03', vlan: 1, port: 2 }]),
        sw('S2', 2, false, { 1: acc(1), 2: acc(1), 3: acc(1) }, [{ mac: 'BB:02', vlan: 1, port: 3 }]),
      ],
      routers: [],
      links: [link('A', 0, 'S1', 1), link('B', 0, 'S1', 2), link('C', 0, 'S2', 1), link('D', 0, 'S2', 2), link('S1', 3, 'S2', 3)],
    }),
    changes: [newMac('A', 'A1:11'), newMac('B', 'B1:12'), newMac('C', 'C1:13'), newMac('D', 'D1:14'),
      delStatic('S1', 'CC:03'), delStatic('S2', 'BB:02'), pointStatic('S1', 'CC:03', 1), pointStatic('S1', 'CC:03', 3), pointStatic('S2', 'BB:02', 1), pointStatic('S2', 'BB:02', 2)],
    flows: flows(['AD', 'AC', 'BC']),
    answer: ['D.mac', 'S1.del.CC:03'],
    layout: { S1: [10, 10], S2: [30, 10], A: [-4, 0], B: [-4, 20], C: [44, 0], D: [44, 20] },
  },
  {
    n: 5, name: 'The Narrow Bridge', lesson: 'trunks', locks: 1, survive: false,
    story: 'Two switches joined by one trunk. VLAN 10 crosses it. VLAN 20 falls off the far end.',
    rules: ['A trunk carries several VLANs by tagging frames.', 'A tagged frame for a VLAN the port does not carry is dropped on arrival.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.0.1/24'), host('B', 'BB:02', '10.0.0.2/24'), host('C', 'CC:03', '10.0.0.3/24'), host('D', 'DD:04', '10.0.0.4/24')],
      switches: [sw('S1', 1, false, { 1: acc(10), 2: acc(20), 3: trunk([10, 20]) }), sw('S2', 2, false, { 1: acc(10), 2: acc(20), 3: trunk([10]) })],
      routers: [],
      links: [link('A', 0, 'S1', 1), link('B', 0, 'S1', 2), link('C', 0, 'S2', 1), link('D', 0, 'S2', 2), link('S1', 3, 'S2', 3)],
    }),
    changes: [allow('S1', 3, 30), allow('S2', 3, 20), allow('S2', 3, 30), setVlan('S1', 2, 10), setVlan('S2', 2, 10), native('S1', 3, 20), native('S2', 3, 20)],
    flows: flows(['AC', 'BD'], ['AB']),
    answer: ['S2.p3.allow20'],
    layout: { S1: [10, 10], S2: [30, 10], A: [-4, 0], B: [-4, 20], C: [44, 0], D: [44, 20] },
  },
  {
    n: 6, name: 'Native Tongue', lesson: 'native VLANs', locks: 2, survive: false,
    story: 'Untagged frames change VLAN as they cross this trunk: the two ends disagree about the native VLAN. And one port was patched into the wrong room.',
    rules: ['The native VLAN travels a trunk untagged.', 'An untagged frame arriving on a trunk joins that end\'s native VLAN — whatever the sender meant.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.0.1/24'), host('B', 'BB:02', '10.0.0.2/24'), host('C', 'CC:03', '10.0.0.3/24'), host('D', 'DD:04', '10.0.0.4/24')],
      switches: [sw('S1', 1, false, { 1: acc(10), 2: acc(20), 3: trunk([10, 20], 10) }), sw('S2', 2, false, { 1: acc(30), 2: acc(20), 3: trunk([10, 20], 20) })],
      routers: [],
      links: [link('A', 0, 'S1', 1), link('B', 0, 'S1', 2), link('C', 0, 'S2', 1), link('D', 0, 'S2', 2), link('S1', 3, 'S2', 3)],
    }),
    changes: [native('S1', 3, 20), native('S1', 3, 99), native('S2', 3, 10), native('S2', 3, 99), setVlan('S2', 1, 10), setVlan('S2', 1, 20), setVlan('S1', 1, 20), setVlan('S1', 1, 30), allow('S1', 3, 30), allow('S2', 3, 30)],
    flows: flows(['AC', 'BD'], ['AD', 'BC']),
    answer: ['S2.p3.native10', 'S2.p1.v10'],
    layout: { S1: [10, 10], S2: [30, 10], A: [-4, 0], B: [-4, 20], C: [44, 0], D: [44, 20] },
  },
  {
    n: 7, name: 'The Gatekeeper', lesson: 'routing between VLANs', locks: 2, survive: false,
    story: 'A router on a stick should carry packets between VLAN 10 and VLAN 20. Half its trunk is missing, and B is asking the wrong door.',
    rules: ['Hosts in different subnets talk through their gateway.', 'A host first asks "who has my gateway?" (ARP) inside its own VLAN.', 'The router answers on one sub-interface per VLAN, tagged over a trunk.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.10.1/24', '10.0.10.254'), host('B', 'BB:02', '10.0.20.1/24', '10.0.20.250')],
      switches: [sw('S1', 1, false, { 1: acc(10), 2: acc(20), 3: trunk([10]) })],
      routers: [{ id: 'R1', mac: 'R1:00', ifaces: [{ port: 1, vlan: 10, ip: '10.0.10.254/24' }, { port: 1, vlan: 20, ip: '10.0.20.254/24' }] }],
      links: [link('A', 0, 'S1', 1), link('B', 0, 'S1', 2), link('S1', 3, 'R1', 1)],
    }),
    changes: [allow('S1', 3, 20), allow('S1', 3, 30), gateway('B', '10.0.20.254'), gateway('B', '10.0.10.254'), gateway('A', '10.0.20.254'), setVlan('S1', 2, 10), native('S1', 3, 20), setVlan('S1', 1, 20)],
    flows: flows(['AB']),
    answer: ['S1.p3.allow20', 'B.gw.10.0.20.254'],
    layout: { S1: [20, 12], R1: [20, -4], A: [2, 22], B: [38, 22] },
  },
  {
    n: 8, name: 'The Lost Route', lesson: 'static routes', locks: 2, survive: false,
    story: 'Two routers, three subnets. Packets leave A and are never seen again; the answers that do come back are sent to a neighbour who does not exist.',
    rules: ['A router only knows the subnets it touches, plus the routes it was told.', 'A reply needs a route back, too.', 'The most specific route wins.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.1.1/24', '10.0.1.254'), host('B', 'BB:02', '10.0.2.1/24', '10.0.2.254')],
      switches: [],
      routers: [
        { id: 'R1', mac: 'R1:00', ifaces: [{ port: 1, vlan: null, ip: '10.0.1.254/24' }, { port: 2, vlan: null, ip: '10.0.12.1/24' }] },
        { id: 'R2', mac: 'R2:00', ifaces: [{ port: 1, vlan: null, ip: '10.0.12.2/24' }, { port: 2, vlan: null, ip: '10.0.2.254/24' }], routes: [{ net: '10.0.1.0/24', via: '10.0.12.9' }] },
      ],
      links: [link('A', 0, 'R1', 1), link('R1', 2, 'R2', 1), link('R2', 2, 'B', 0)],
    }),
    changes: [route('R1', '10.0.2.0/24', '10.0.12.2'), route('R1', '10.0.2.0/24', '10.0.12.9'), route('R1', '10.0.2.0/24', '10.0.1.1'),
      route('R2', '10.0.1.0/24', '10.0.12.1', true), route('R2', '10.0.1.0/24', '10.0.2.1', true), route('R2', '10.0.0.0/8', '10.0.12.1'),
      gateway('A', '10.0.12.1'), gateway('B', '10.0.12.2')],
    flows: flows(['AB']),
    answer: ['R1.route.10.0.2.0/24.10.0.12.2', 'R2.route.10.0.1.0/24.10.0.12.1'],
    layout: { A: [0, 10], R1: [15, 10], R2: [30, 10], B: [45, 10] },
  },
  {
    n: 9, name: 'The Hall of Mirrors', lesson: 'redundancy', locks: 3, survive: true,
    story: 'It works — until one cable fails. The spare cable does not carry VLAN 10, and the moment it does, the switch without spanning tree will melt the ring.',
    rules: ['A spare path only helps if it carries the VLAN.', 'Both ends of a trunk must carry it.', 'Every switch on a loop needs spanning tree.', 'The network must still work after any one switch-to-switch cable is cut.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.0.1/24'), host('B', 'BB:02', '10.0.0.2/24'), host('C', 'CC:03', '10.0.0.3/24')],
      switches: [
        sw('S1', 1, false, { 1: trunk([10]), 2: trunk([20]), 3: acc(10) }),
        sw('S2', 2, true, { 1: trunk([10]), 2: trunk([10]), 3: acc(10) }),
        sw('S3', 3, true, { 1: trunk([20]), 2: trunk([10]), 3: acc(10) }),
      ],
      routers: [],
      links: [link('S1', 1, 'S2', 1), link('S1', 2, 'S3', 1), link('S2', 2, 'S3', 2), link('A', 0, 'S1', 3), link('B', 0, 'S2', 3), link('C', 0, 'S3', 3)],
    }),
    changes: [allow('S1', 2, 10), allow('S3', 1, 10), stp('S1', true), stp('S2', false), stp('S3', false), prio('S3', 4096), unplug('S1', 'S3'), allow('S1', 1, 20), allow('S2', 1, 20), setVlan('S1', 3, 20)],
    flows: flows(['AB', 'BC', 'AC']),
    answer: ['S1.p2.allow10', 'S3.p1.allow10', 'S1.stpon'],
    layout: { S1: [20, 0], S2: [10, 20], S3: [30, 20], A: [20, -12], B: [-4, 20], C: [44, 20] },
  },
  {
    n: 10, name: 'The Last Lock', lesson: 'everything at once', locks: 4, survive: true,
    story: 'Two switches joined by two cables, a router on a stick, and four separate faults. Every lesson so far is in here.',
    rules: ['Two cables between the same switches are a loop.', 'With spanning tree, one of them waits as a spare — so it must carry every VLAN too.', 'A host needs the right VLAN and the right gateway.', 'The network must still work after any one switch-to-switch cable is cut.'],
    spec: () => ({
      hosts: [host('A', 'AA:01', '10.0.10.1/24', '10.0.10.254'), host('B', 'BB:02', '10.0.20.1/24', '10.0.20.1')],
      switches: [
        sw('S1', 1, true, { 1: acc(10), 2: trunk([10, 20]), 3: trunk([10, 20]), 4: trunk([10, 20]) }),
        sw('S2', 2, false, { 1: acc(30), 3: trunk([10, 20]), 4: trunk([10]) }),
      ],
      routers: [{ id: 'R1', mac: 'R1:00', ifaces: [{ port: 1, vlan: 10, ip: '10.0.10.254/24' }, { port: 1, vlan: 20, ip: '10.0.20.254/24' }] }],
      links: [link('A', 0, 'S1', 1), link('S1', 2, 'R1', 1), link('S1', 3, 'S2', 3), link('S1', 4, 'S2', 4), link('B', 0, 'S2', 1)],
    }),
    changes: [stp('S2', true), stp('S1', false), unplug('S1', 'S2', 3), unplug('S1', 'S2', 4), allow('S2', 4, 20), allow('S2', 4, 30), native('S2', 3, 20),
      setVlan('S2', 1, 10), setVlan('S2', 1, 20), setVlan('S1', 1, 20), gateway('B', '10.0.20.254'), gateway('B', '10.0.10.254'), gateway('A', '10.0.20.254'), allow('S1', 2, 30), prio('S2', 4096)],
    flows: flows(['AB']),
    answer: ['S2.stpon', 'S2.p4.allow20', 'S2.p1.v20', 'B.gw.10.0.20.254'],
    layout: { R1: [10, -6], S1: [10, 10], S2: [34, 10], A: [-6, 18], B: [50, 10] },
  },
];

export function chest(n: number): ChestPuzzle {
  const c = CHESTS.find((q) => q.n === n);
  if (!c) throw new Error('no chest ' + n);
  return c;
}

// --- judging an attempt ---------------------------------------------------------------------

const WARM = 30;  // ticks for spanning tree to settle before the first ping
const WAIT = 26;  // ticks each ping gets

export interface PortView { sw: string; port: number; state: string; role: string }
export interface Run {
  label: string; fails: string[]; storm: boolean; trace: string[]; spec: NetSpec; error: string | null;
  /** Spanning tree as it stood when the run ended: for drawing blocked ports and the root. */
  ports: PortView[];
  roots: Record<string, string>;
  firstTick: number;
}
export interface Verdict { ok: boolean; fails: string[]; runs: Run[]; spec: NetSpec; picked: string[] }

const clone = (s: NetSpec): NetSpec => JSON.parse(JSON.stringify(s)) as NetSpec;
const ipOf = (s: NetSpec, id: string): string => H(s, id).ip.split('/')[0];

function runScenario(p: ChestPuzzle, spec: NetSpec, label: string): Run {
  let sim: NetSim;
  try { sim = new NetSim(spec); } catch (e) {
    return { label, fails: [`this wiring is not valid: ${e instanceof Error ? e.message : String(e)}`], storm: false, trace: [], spec, error: String(e), ports: [], roots: {}, firstTick: WARM };
  }
  const view = (): { ports: PortView[]; roots: Record<string, string> } => {
    const ports: PortView[] = [];
    const roots: Record<string, string> = {};
    for (const x of spec.switches) {
      roots[x.id] = x.stp ? sim.rootOf(x.id) : '';
      for (const k of Object.keys(x.ports)) ports.push({ sw: x.id, port: Number(k), state: sim.portState(x.id, Number(k)), role: x.stp ? sim.portRole(x.id, Number(k)) : 'designated' });
    }
    return { ports, roots };
  };
  const fails: string[] = [];
  sim.run(WARM);
  for (const f of p.flows) {
    if (sim.storm) break;
    const there = sim.ping(f.a, ipOf(spec, f.b));
    sim.run(WAIT);
    const back = sim.ping(f.b, ipOf(spec, f.a));
    sim.run(WAIT);
    if (sim.storm) break;
    if (f.want === 'ping') {
      if (!sim.pingOk(there)) fails.push(`${f.a} cannot ping ${f.b}`);
      else if (!sim.pingOk(back)) fails.push(`${f.b} cannot ping ${f.a}`);
    } else {
      const macA = H(spec, f.a).mac, macB = H(spec, f.b).mac;
      if (sim.heard(f.b).some((x) => x.startsWith(macA + '>'))) fails.push(`${f.b} can hear ${f.a} — they must stay separate`);
      else if (sim.heard(f.a).some((x) => x.startsWith(macB + '>'))) fails.push(`${f.a} can hear ${f.b} — they must stay separate`);
    }
  }
  if (sim.storm) return { label, fails: ['broadcast storm: frames circle the loop forever'], storm: true, trace: sim.trace, spec, error: null, ...view(), firstTick: WARM };
  return { label, fails, storm: false, trace: sim.trace, spec, error: null, ...view(), firstTick: WARM };
}

/** Applies the picked changes to a fresh copy of the chest's network. */
export function applied(p: ChestPuzzle, picked: readonly string[]): NetSpec {
  const spec = p.spec();
  for (const c of p.changes) if (picked.includes(c.id)) c.apply(spec);
  return spec;
}

export function conflicts(p: ChestPuzzle, picked: readonly string[]): boolean {
  const groups = new Set<string>();
  for (const c of p.changes) {
    if (!picked.includes(c.id)) continue;
    if (groups.has(c.group)) return true;
    groups.add(c.group);
  }
  return false;
}

export function evaluate(p: ChestPuzzle, picked: readonly string[]): Verdict {
  const spec = applied(p, picked);
  const runs: Run[] = [runScenario(p, spec, 'all cables in place')];
  if (p.survive && runs[0].fails.length === 0) {
    const isSwitch = (id: string) => spec.switches.some((s) => s.id === id);
    spec.links.forEach((l, i) => {
      if (!isSwitch(l.a) || !isSwitch(l.b)) return;
      const cut = clone(spec);
      cut.links.splice(i, 1);
      const same = spec.links.filter((q) => (q.a === l.a && q.b === l.b) || (q.a === l.b && q.b === l.a)).length > 1;
      runs.push(runScenario(p, cut, `with the ${l.a}–${l.b} cable${same ? ` on port ${l.ap}` : ''} cut`));
    });
  }
  const fails: string[] = [];
  for (const r of runs) for (const f of r.fails) fails.push(r === runs[0] ? f : `${r.label}: ${f}`);
  return { ok: fails.length === 0, fails, runs, spec, picked: [...picked] };
}

// --- the solver: tries every combination, smallest first ----------------------------------------

export interface Solved { min: number; solutions: string[][]; tried: number; startsBroken: boolean }

export function solve(p: ChestPuzzle, maxK = 4): Solved {
  const ids = p.changes.map((c) => c.id);
  let tried = 0;
  const startsBroken = !evaluate(p, []).ok;
  for (let k = startsBroken ? 1 : 0; k <= maxK; k++) {
    const solutions: string[][] = [];
    const pick: string[] = [];
    const rec = (from: number) => {
      if (pick.length === k) {
        if (conflicts(p, pick)) return;
        tried++;
        if (evaluate(p, pick).ok) solutions.push([...pick]);
        return;
      }
      for (let i = from; i < ids.length; i++) { pick.push(ids[i]); rec(i + 1); pick.pop(); }
    };
    rec(0);
    if (solutions.length > 0) return { min: k, solutions, tried, startsBroken };
  }
  return { min: -1, solutions: [], tried, startsBroken };
}

/** 1–5: more locks and more wrong options make a chest harder; several right answers make it easier. */
export function difficulty(p: ChestPuzzle, s: Solved): number {
  let d = p.locks + (p.changes.length >= 12 ? 1 : 0) + (p.survive ? 1 : 0) - (s.solutions.length > 2 ? 1 : 0);
  if (d < 1) d = 1;
  if (d > 5) d = 5;
  return d;
}
