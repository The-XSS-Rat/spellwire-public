# Spellwire network simulator — specification

The simulator is a pure, deterministic, frame-level model of a small LAN:
hosts, VLAN-aware learning switches with spanning tree, and routers.
It lives in `src/core/net/sim.ts` (helper files in the same folder are fine).

Hard rules for all code under `src/core/`:

- No clock, no `Math.random`, no `Date`, no I/O, no floats in results. Time is an integer tick counter.
- Erasable TypeScript only (no `enum`, no parameter properties, no namespaces). Imports use the `.ts` extension.
- Same input, same output, always: iteration order must never depend on object insertion accidents. Sort explicitly.

The tests in `tests/net-traces.test.ts` and `tests/net-stp.test.ts` are the acceptance criteria.
The expected traces in them were written by hand from this document **before** any simulator code existed.
Never edit the expected traces to make a test pass; fix the simulator.

## 1. Topology

```ts
export interface HostSpec   { id: string; mac: string; ip: string /* "10.0.0.1/24" */; gw?: string /* "10.0.0.254" */ }
export type PortSpec =
  | { mode: 'access'; vlan: number }
  | { mode: 'trunk'; allowed: number[]; native: number };
export interface StaticEntry { mac: string; vlan: number; port: number }
export interface SwitchSpec { id: string; num: number; stp: boolean; priority: number;
                              ports: Record<number, PortSpec>; statics?: StaticEntry[] }
export interface IfaceSpec  { port: number; vlan: number | null /* null = untagged */; ip: string /* "10.0.10.254/24" */ }
export interface RouteSpec  { net: string /* "10.0.30.0/24" */; via: string /* next-hop ip */ }
export interface RouterSpec { id: string; mac: string; ifaces: IfaceSpec[]; routes?: RouteSpec[] }
export interface LinkSpec   { a: string; ap: number; b: string; bp: number }
export interface NetSpec    { hosts: HostSpec[]; switches: SwitchSpec[]; routers: RouterSpec[]; links: LinkSpec[] }
```

- A host has exactly one port, number `0`.
- Switch and router ports are numbered from 1.
- The broadcast MAC is `FF:FF`.
- A link joins two (device, port) ends. A frame transmitted at tick `t` arrives at the other end at tick `t + 1`.
- A transmission on a port with no link is silently discarded and **not** logged.

## 2. Frames

```ts
export interface Frame {
  src: string; dst: string;
  tag: number | null;                 // 802.1Q tag on the wire, null = untagged
  kind: 'arp-req' | 'arp-rep' | 'ping' | 'pong' | 'data' | 'bpdu';
  sip?: string; dip?: string;         // IP source / destination (arp-req: sip = asker, dip = wanted ip)
  ttl?: number;                       // ping, pong, data
  id?: number;                        // ping / data id, echoed in the pong
  payload?: number[];                 // data only
  hops: number;                       // number of switches that forwarded this copy (storm detection)
  // bpdu only:
  root?: [number, number]; cost?: number; bridge?: [number, number]; bport?: number;
}
```

### Frame text (used in traces)

`<src>><dst> <tag> <body>` where `<tag>` is `v<N>` when tagged and `--` when untagged, and `<body>` is

| kind    | body                                        |
|---------|---------------------------------------------|
| arp-req | `arp? <dip>`                                |
| arp-rep | `arp! <sip>`                                |
| ping    | `ping <sip>><dip> ttl=<ttl>`                |
| pong    | `pong <sip>><dip> ttl=<ttl>`                |
| data    | `data <sip>><dip> ttl=<ttl> len=<payload.length>` |
| bpdu    | `bpdu root=<prio>.<num> cost=<cost> from=<prio>.<num>` |

BPDUs use `src` = switch id and `dst` = `STP`, and are always untagged.

## 3. Trace

`sim.trace` is an array of strings, one per event, in the order the events happen:

```
<tick> <device> tx p<port> <frame text>
<tick> <device> rx p<port> <frame text>
<tick> <device> drop p<port> <frame text> : <reason>
<tick> <switch> learn <mac> v<vlan> p<port>
<tick> <switch> age <mac> v<vlan>
<tick> <host> ok pong from <ip>
<tick> <host> fail <reason>
```

- `tx` shows the frame as it leaves the port (after egress tagging). `rx` shows it as it arrived on the wire.
- Drop reasons are exactly: `vlan`, `blocked`, `same-port`, `not-mine`, `ttl`, `no-route`.
- BPDU frames are **not** traced (no `tx`/`rx`/`drop` lines) unless the sim was built with `traceBpdu: true`.

## 4. Order of work inside one tick

`run(n)` processes ticks `tick, tick+1, … tick+n-1`, then leaves `tick` advanced by `n`.
Inside tick `t`, in this order:

1. **Arrivals.** Every frame that arrives at `t`, in the order the frames were transmitted (a global transmit sequence number).
   The receiving device handles each frame completely — including any frames it transmits in reaction, which are logged at tick `t`
   and arrive at `t + 1` — before the next arrival is looked at.
2. **Scheduled host actions** for tick `t` (pings and sends), in the order they were requested.
3. **Spanning tree timers** for tick `t`, switch by switch in the order of `spec.switches`:
   expire old info, recompute roles, advance port states, then send hellos when `t % HELLO == 0`.

`ping()` and `send()` called at tick `t` (before `run`) are scheduled for tick `t`.
Once `storm` is true the simulation is frozen: `run` does nothing.

## 5. Hosts

State: an ARP cache (ip → mac, never ages), a queue of packets waiting for ARP, and a list of everything received.

Sending an IP packet (ping, pong, data) to `dip`:

1. Next hop = `dip` when it is in the host's own subnet, else the gateway. No gateway → log `<t> <host> fail no-route` and give up.
2. Next hop in ARP cache → transmit the frame, `dst` = cached MAC, `ttl` = 8, untagged.
3. Otherwise queue the packet and transmit an ARP request: `dst` = `FF:FF`, `sip` = own ip, `dip` = next hop.
   There are no retries. If a request for that next hop is already outstanding, just queue.

Receiving a frame on port 0 (always log `rx` first):

1. Tagged frame → `drop … : vlan`.
2. `dst` is neither the host's MAC nor `FF:FF` → `drop … : not-mine`.
3. `arp-req` whose `dip` is the host's ip → cache `sip → src`, then reply `arp-rep` (`dst` = asker's MAC, `sip` = own ip, `dip` = asker's ip).
   An `arp-req` for another ip is ignored without any further log line.
4. `arp-rep` → cache `sip → src`, then transmit every queued packet waiting for that ip, in queue order.
5. `ping` whose `dip` is the host's ip → send a `pong` (same `id`, fresh `ttl` 8) back to the ping's `sip` using the normal sending steps.
6. `pong` whose `dip` is the host's ip → mark that ping id as answered and log `<t> <host> ok pong from <sip>`.
7. `data` whose `dip` is the host's ip → append `{ from: sip, payload }` to the host's inbox (no log line).

## 6. Switches

Each port is `access` (one VLAN, frames untagged) or `trunk` (a list of allowed VLANs and a native VLAN that travels untagged;
the native VLAN is always carried, even if missing from `allowed`).

A non-BPDU frame arriving on port `p` at tick `t`:

1. Log `rx`.
2. **Ingress VLAN.** Access port: a tagged frame is dropped (`vlan`); otherwise VLAN = the port's VLAN.
   Trunk port: untagged → the native VLAN; tagged `N` → dropped (`vlan`) unless `N` is allowed or native; VLAN = `N`.
3. **Spanning tree gate** (only when the switch runs STP): port state `blocking` or `listening` → drop (`blocked`).
   State `learning` → do step 4, then drop (`blocked`).
4. **Learn** (when `src` is not `FF:FF`): look the entry (VLAN, src) up *with aging* (see below).
   A static entry for (VLAN, src) is never changed. Otherwise, if there is no live entry or it points at another port,
   store port `p` and log `learn <src> v<vlan> p<p>`; if it already points at `p`, only refresh its last-seen tick.
5. **Forward.** `dst` = `FF:FF`, or no live entry for (VLAN, dst) → flood: every other port, ascending port number,
   that carries the VLAN and (under STP) is `forwarding`. Ports that fail that test are skipped silently.
   A live entry on port `q`: `q == p` → drop (`same-port`); `q` does not carry the VLAN → drop (`vlan`);
   `q` not `forwarding` under STP → drop (`blocked`); else transmit on `q`.
6. **Egress tag.** Access port → untagged. Trunk port → untagged when VLAN = native, else tagged with the VLAN.
   Every forwarded copy has `hops + 1`. A copy whose `hops` would exceed `maxHops` (default 32) sets `sim.storm = true` and stops the simulation.

**Aging.** `macAge` (default 300 ticks). Looking (VLAN, mac) up at tick `t`: if a learned entry exists and `t - lastSeen >= macAge`,
delete it, log `age <mac> v<vlan>` and treat it as missing. Static entries never age. Both step 4 and step 5 use this lookup.

## 7. Routers

A router has one MAC for all interfaces, an ARP cache and a queue, exactly like a host.
An interface is (port, vlan-or-null, ip/prefix); several interfaces may share a port with different VLAN tags (router on a stick).

A frame arriving on port `p` with tag `g`:

1. Log `rx`. No interface with (port `p`, vlan `g`) → drop (`vlan`). `dst` neither the router MAC nor `FF:FF` → drop (`not-mine`).
2. `arp-req` for the interface's ip → cache the asker, reply out the same interface. For another ip → ignore.
3. `arp-rep` → cache, then transmit queued packets waiting for that ip.
4. IP packet (`ping`, `pong`, `data`) for one of the router's own ips: a `ping` gets a `pong`; anything else is ignored.
5. Any other IP packet is routed: `ttl - 1`; when that is 0 → drop (`ttl`).
   Pick the connected interface whose subnet contains `dip`; otherwise the static route with the longest prefix containing `dip`,
   whose `via` must sit on a connected subnet. Nothing matches → drop (`no-route`).
   Next hop = `dip` (connected) or `via`. Cached → transmit out that interface (`src` = router MAC, tag = interface VLAN);
   otherwise queue it and send an ARP request (`sip` = the interface ip) out that interface.

Drops in steps 5 are logged against the arriving port and the frame as it arrived.

## 8. Spanning tree (simplified 802.1D)

One tree for all VLANs. Constants: `HELLO = 2`, `MAXAGE = 6`, `FWD = 4` ticks. Every link costs 1.
Bridge id = `[priority, num]`; compare priority first, then num; lower wins.

A switch with `stp: false` drops every BPDU it receives, never sends one, and all its ports always forward.

A switch with `stp: true` keeps, per port: the best BPDU heard (`root`, `cost`, `bridge`, `bport`, tick heard), a role and a state.

- **Receiving a BPDU** on port `p`: replace the stored info when there is none, when the new vector `(root, cost, bridge, bport)`
  is better than the stored one, or when it comes from the same `(bridge, bport)` as the stored one. Then recompute.
  BPDUs are processed in every port state.
- **Expiry** (timer step): stored info with `t - heard >= MAXAGE` is cleared.
- **Recompute.** Candidates: the switch itself `(own id, 0)`, and for each port with info `(info.root, info.cost + 1, info.bridge, info.bport, p)`.
  The best candidate (compare the tuple left to right) wins. If the switch itself wins it is root and every port is `designated`.
  Otherwise the winning port is the `root` port. Any other port is `designated` when it has no info or when the switch's own vector
  `(myRoot, myCost, own id, port number)` is better than the stored `(info.root, info.cost, info.bridge, info.bport)`; else it is `blocked`.
- **States.** At tick 0 every port of an STP switch is `listening`. A `blocked` role puts the port in `blocking` at once.
  A port that turns `root` or `designated` while `blocking` starts `listening`; after `FWD` ticks it becomes `learning`, after `FWD` more `forwarding`.
  A change between `root` and `designated` does not restart that timer.
- **Hellos.** In the timer step of every tick with `t % HELLO == 0`, the switch sends on each `designated` port a BPDU
  `(root = myRoot, cost = myCost, bridge = own id, bport = port number)`.

`sim.cut(device, port)` removes the link at that end immediately (frames already in flight on it are lost).

## 9. API

```ts
export interface SimOptions { macAge?: number; traceBpdu?: boolean; maxHops?: number }
export class NetSim {
  constructor(spec: NetSpec, opts?: SimOptions);
  tick: number;                       // next tick to process
  trace: string[];
  storm: boolean;
  ping(host: string, dstIp: string): number;                 // returns the ping id (1, 2, 3 …)
  send(host: string, dstIp: string, payload: number[]): number;
  run(ticks: number): void;
  pingOk(id: number): boolean;
  heard(host: string): string[];      // frame text of every frame the host received (rx), in order
  inbox(host: string): { from: string; payload: number[] }[];
  cut(device: string, port: number): void;
  portState(sw: string, port: number): 'blocking' | 'listening' | 'learning' | 'forwarding';   // 'forwarding' for STP-off switches
  portRole(sw: string, port: number): 'root' | 'designated' | 'blocked';                      // 'designated' for STP-off switches
  rootOf(sw: string): string;         // id of the switch this switch believes is root (its own id when STP is off)
  macTable(sw: string): { mac: string; vlan: number; port: number; static: boolean }[];        // sorted by vlan, then mac
  stateHash(): number;                // 32-bit hash of tick, MAC tables (with last-seen ticks), port states and roles, ARP caches, answered ping ids, inboxes
}
```

A bad `NetSpec` (unknown device in a link, two links on one port, duplicate ids) throws an `Error` from the constructor.
