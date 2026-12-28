// Spellwire network simulator. Specification: docs/NET-SPEC.md.
// Pure and deterministic: integer ticks, no clock, no randomness, no I/O, no floats.

export interface HostSpec { id: string; mac: string; ip: string; gw?: string }
export type PortSpec =
  | { mode: 'access'; vlan: number }
  | { mode: 'trunk'; allowed: number[]; native: number };
export interface StaticEntry { mac: string; vlan: number; port: number }
export interface SwitchSpec {
  id: string; num: number; stp: boolean; priority: number;
  ports: Record<number, PortSpec>; statics?: StaticEntry[];
}
export interface IfaceSpec { port: number; vlan: number | null; ip: string }
export interface RouteSpec { net: string; via: string }
export interface RouterSpec { id: string; mac: string; ifaces: IfaceSpec[]; routes?: RouteSpec[] }
export interface LinkSpec { a: string; ap: number; b: string; bp: number }
export interface NetSpec { hosts: HostSpec[]; switches: SwitchSpec[]; routers: RouterSpec[]; links: LinkSpec[] }

export interface Frame {
  src: string; dst: string;
  tag: number | null;
  kind: 'arp-req' | 'arp-rep' | 'ping' | 'pong' | 'data' | 'bpdu';
  sip?: string; dip?: string;
  ttl?: number;
  id?: number;
  payload?: number[];
  hops: number;
  // bpdu only:
  root?: [number, number]; cost?: number; bridge?: [number, number]; bport?: number;
}

export interface SimOptions { macAge?: number; traceBpdu?: boolean; maxHops?: number }

const HELLO = 2;
const MAXAGE = 6;
const FWD = 4;
const BROADCAST = 'FF:FF';
const STP_MAC = 'STP';
const TTL = 8;

type Id = [number, number];
type PortState = 'blocking' | 'listening' | 'learning' | 'forwarding';
type Role = 'root' | 'designated' | 'blocked';

interface Vec { root: Id; cost: number; bridge: Id; bport: number }
interface Info extends Vec { heard: number }
interface Cand extends Vec { port: number }
interface End { dev: string; port: number }
interface Link { alive: boolean; a: End; b: End }
interface InFlight { seq: number; to: End; frame: Frame; link: Link }
interface QEntry { nh: string; port: number; frame: Frame }
interface L3 {
  id: string; mac: string;
  arp: Map<string, string>; pending: Set<string>; queue: QEntry[];
}
interface HostRt extends L3 {
  ipStr: string; ipInt: number; mask: number; net: number; gw: string | null;
  heard: string[]; inbox: { from: string; payload: number[] }[];
}
interface IfaceRt { port: number; vlan: number | null; ipStr: string; mask: number; net: number }
interface RouteRt { via: string; netInt: number; mask: number; prefix: number }
interface RouterRt extends L3 { ifaces: IfaceRt[]; routes: RouteRt[] }
interface SwPort { spec: PortSpec; state: PortState; since: number; role: Role; info: Info | null }
interface MacEntry { mac: string; vlan: number; port: number; lastSeen: number; static: boolean }
interface SwRt {
  id: string; num: number; prio: number; stp: boolean;
  ports: Map<number, SwPort>; portOrder: number[];
  table: Map<string, MacEntry>;
  myRoot: Id; myCost: number;
}
interface Sched { tick: number; host: string; kind: 'ping' | 'data'; dip: string; id: number; payload: number[] }

function toInt(s: string): number {
  const p = s.split('.');
  return ((Number(p[0]) << 24) | (Number(p[1]) << 16) | (Number(p[2]) << 8) | Number(p[3])) >>> 0;
}

function parseCidr(s: string): { ip: string; ipInt: number; mask: number; net: number; prefix: number } {
  const slash = s.indexOf('/');
  const ip = slash < 0 ? s : s.slice(0, slash);
  const prefix = slash < 0 ? 32 : Number(s.slice(slash + 1));
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const ipInt = toInt(ip);
  return { ip, ipInt, mask, net: (ipInt & mask) >>> 0, prefix };
}

function cmpId(a: Id, b: Id): number {
  return a[0] - b[0] || a[1] - b[1];
}

function cmpVec(a: Vec, b: Vec): number {
  return cmpId(a.root, b.root) || a.cost - b.cost || cmpId(a.bridge, b.bridge) || a.bport - b.bport;
}

function cmpCand(a: Cand, b: Cand): number {
  return cmpVec(a, b) || a.port - b.port;
}

function endKey(e: End): string {
  return `${e.dev}/${e.port}`;
}

function carries(ps: PortSpec, vlan: number): boolean {
  return ps.mode === 'access' ? ps.vlan === vlan : vlan === ps.native || ps.allowed.includes(vlan);
}

function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function frameText(f: Frame): string {
  const tag = f.tag === null ? '--' : `v${f.tag}`;
  let body: string;
  switch (f.kind) {
    case 'arp-req': body = `arp? ${f.dip ?? ''}`; break;
    case 'arp-rep': body = `arp! ${f.sip ?? ''}`; break;
    case 'ping':
    case 'pong': body = `${f.kind} ${f.sip ?? ''}>${f.dip ?? ''} ttl=${f.ttl ?? 0}`; break;
    case 'data': body = `data ${f.sip ?? ''}>${f.dip ?? ''} ttl=${f.ttl ?? 0} len=${(f.payload ?? []).length}`; break;
    case 'bpdu': {
      const r = f.root ?? [0, 0];
      const b = f.bridge ?? [0, 0];
      body = `bpdu root=${r[0]}.${r[1]} cost=${f.cost ?? 0} from=${b[0]}.${b[1]}`;
      break;
    }
  }
  return `${f.src}>${f.dst} ${tag} ${body}`;
}

export class NetSim {
  tick: number;
  trace: string[];
  storm: boolean;

  private readonly macAge: number;
  private readonly traceBpdu: boolean;
  private readonly maxHops: number;
  private readonly hosts = new Map<string, HostRt>();
  private readonly switches = new Map<string, SwRt>();
  private readonly routers = new Map<string, RouterRt>();
  private readonly hostOrder: string[] = [];
  private readonly switchOrder: string[] = [];
  private readonly routerOrder: string[] = [];
  private readonly idToSw = new Map<string, string>();
  private readonly ends = new Map<string, Link>();
  private readonly inflight = new Map<number, InFlight[]>();
  private scheduled: Sched[] = [];
  private readonly answered = new Set<number>();
  private seq = 0;
  private nextId = 1;

  constructor(spec: NetSpec, opts: SimOptions = {}) {
    this.tick = 0;
    this.trace = [];
    this.storm = false;
    this.macAge = opts.macAge ?? 300;
    this.traceBpdu = opts.traceBpdu ?? false;
    this.maxHops = opts.maxHops ?? 32;

    const ids = new Set<string>();
    const addId = (id: string): void => {
      if (ids.has(id)) throw new Error(`duplicate device id ${id}`);
      ids.add(id);
    };
    for (const h of spec.hosts) addId(h.id);
    for (const s of spec.switches) addId(s.id);
    for (const r of spec.routers) addId(r.id);

    for (const h of spec.hosts) {
      const ip = parseCidr(h.ip);
      this.hosts.set(h.id, {
        id: h.id, mac: h.mac, arp: new Map(), pending: new Set(), queue: [],
        ipStr: ip.ip, ipInt: ip.ipInt, mask: ip.mask, net: ip.net,
        gw: h.gw === undefined ? null : h.gw, heard: [], inbox: [],
      });
      this.hostOrder.push(h.id);
    }

    for (const s of spec.switches) {
      const nums = Object.keys(s.ports).map(Number).sort((a, b) => a - b);
      const ports = new Map<number, SwPort>();
      for (const p of nums) {
        if (!Number.isInteger(p) || p < 1) throw new Error(`bad port ${p} on ${s.id}`);
        ports.set(p, {
          spec: s.ports[p], state: s.stp ? 'listening' : 'forwarding', since: 0,
          role: 'designated', info: null,
        });
      }
      const table = new Map<string, MacEntry>();
      for (const st of s.statics ?? []) {
        if (!ports.has(st.port)) throw new Error(`static entry on unknown port ${st.port} of ${s.id}`);
        table.set(`${st.vlan}|${st.mac}`, { mac: st.mac, vlan: st.vlan, port: st.port, lastSeen: 0, static: true });
      }
      this.switches.set(s.id, {
        id: s.id, num: s.num, prio: s.priority, stp: s.stp, ports, portOrder: nums, table,
        myRoot: [s.priority, s.num], myCost: 0,
      });
      this.switchOrder.push(s.id);
      this.idToSw.set(`${s.priority}.${s.num}`, s.id);
    }

    for (const r of spec.routers) {
      const ifaces: IfaceRt[] = r.ifaces.map((i) => {
        const c = parseCidr(i.ip);
        return { port: i.port, vlan: i.vlan, ipStr: c.ip, mask: c.mask, net: c.net };
      });
      const routes: RouteRt[] = (r.routes ?? []).map((rt) => {
        const c = parseCidr(rt.net);
        return { via: rt.via, netInt: c.net, mask: c.mask, prefix: c.prefix };
      });
      this.routers.set(r.id, { id: r.id, mac: r.mac, arp: new Map(), pending: new Set(), queue: [], ifaces, routes });
      this.routerOrder.push(r.id);
    }

    for (const l of spec.links) {
      const link: Link = { alive: true, a: { dev: l.a, port: l.ap }, b: { dev: l.b, port: l.bp } };
      for (const e of [link.a, link.b]) {
        this.checkEnd(e);
        const k = endKey(e);
        if (this.ends.has(k)) throw new Error(`port ${k} has two links`);
        this.ends.set(k, link);
      }
    }
  }

  ping(host: string, dstIp: string): number {
    return this.schedule(host, 'ping', dstIp, []);
  }

  send(host: string, dstIp: string, payload: number[]): number {
    return this.schedule(host, 'data', dstIp, payload.slice());
  }

  run(ticks: number): void {
    const end = this.tick + ticks;
    while (this.tick < end) {
      if (this.storm) return;
      this.step();
      if (this.storm) return;
      this.tick += 1;
    }
  }

  pingOk(id: number): boolean {
    return this.answered.has(id);
  }

  heard(host: string): string[] {
    return this.getHost(host).heard.slice();
  }

  inbox(host: string): { from: string; payload: number[] }[] {
    return this.getHost(host).inbox.map((x) => ({ from: x.from, payload: x.payload.slice() }));
  }

  cut(device: string, port: number): void {
    const link = this.ends.get(endKey({ dev: device, port }));
    if (!link) return;
    link.alive = false;
    this.ends.delete(endKey(link.a));
    this.ends.delete(endKey(link.b));
  }

  portState(sw: string, port: number): 'blocking' | 'listening' | 'learning' | 'forwarding' {
    return this.getPort(sw, port).state;
  }

  portRole(sw: string, port: number): 'root' | 'designated' | 'blocked' {
    return this.getPort(sw, port).role;
  }

  rootOf(sw: string): string {
    const s = this.getSw(sw);
    if (!s.stp) return s.id;
    return this.idToSw.get(`${s.myRoot[0]}.${s.myRoot[1]}`) ?? s.id;
  }

  macTable(sw: string): { mac: string; vlan: number; port: number; static: boolean }[] {
    return this.sortedEntries(this.getSw(sw)).map((e) => ({ mac: e.mac, vlan: e.vlan, port: e.port, static: e.static }));
  }

  stateHash(): number {
    const parts: string[] = [`t${this.tick}`];
    for (const id of this.switchOrder) {
      const sw = this.switches.get(id)!;
      for (const e of this.sortedEntries(sw)) {
        parts.push(`m${e.vlan}|${e.mac}|${e.port}|${e.lastSeen}|${e.static ? 1 : 0}`);
      }
      for (const p of sw.portOrder) {
        const pt = sw.ports.get(p)!;
        parts.push(`p${p}:${pt.state}:${pt.role}`);
      }
    }
    for (const id of this.hostOrder) {
      const h = this.hosts.get(id)!;
      for (const ip of [...h.arp.keys()].sort()) parts.push(`a${id}|${ip}=${h.arp.get(ip)}`);
      for (const x of h.inbox) parts.push(`i${id}|${x.from}|${x.payload.join(',')}`);
    }
    for (const id of this.routerOrder) {
      const r = this.routers.get(id)!;
      for (const ip of [...r.arp.keys()].sort()) parts.push(`r${id}|${ip}=${r.arp.get(ip)}`);
    }
    parts.push(`ans${[...this.answered].sort((a, b) => a - b).join(',')}`);
    return fnv(parts.join(';'));
  }

  // ---- scheduling and the tick loop -------------------------------------

  private schedule(host: string, kind: 'ping' | 'data', dip: string, payload: number[]): number {
    this.getHost(host);
    const id = this.nextId++;
    this.scheduled.push({ tick: this.tick, host, kind, dip, id, payload });
    return id;
  }

  private step(): void {
    const t = this.tick;
    const batch = this.inflight.get(t);
    this.inflight.delete(t);
    if (batch) {
      batch.sort((a, b) => a.seq - b.seq);
      for (const e of batch) {
        if (this.storm) return;
        if (!e.link.alive) continue;
        this.deliver(e.to, e.frame);
      }
    }
    const due = this.scheduled.filter((s) => s.tick === t);
    this.scheduled = this.scheduled.filter((s) => s.tick !== t);
    for (const s of due) {
      if (this.storm) return;
      this.hostAction(s);
    }
    for (const id of this.switchOrder) {
      if (this.storm) return;
      const sw = this.switches.get(id)!;
      if (sw.stp) this.stpTick(sw);
    }
  }

  private deliver(to: End, f: Frame): void {
    const h = this.hosts.get(to.dev);
    if (h) { this.hostRx(h, f); return; }
    const sw = this.switches.get(to.dev);
    if (sw) { this.switchRx(sw, to.port, f); return; }
    const r = this.routers.get(to.dev);
    if (r) this.routerRx(r, to.port, f);
  }

  private emit(dev: string, port: number, frame: Frame): void {
    if (this.storm) return;
    const link = this.ends.get(endKey({ dev, port }));
    if (!link) return;
    const quiet = frame.kind === 'bpdu' && !this.traceBpdu;
    if (!quiet) this.trace.push(`${this.tick} ${dev} tx p${port} ${frameText(frame)}`);
    const to = link.a.dev === dev && link.a.port === port ? link.b : link.a;
    const at = this.tick + 1;
    const list = this.inflight.get(at) ?? [];
    list.push({ seq: this.seq++, to, frame, link });
    this.inflight.set(at, list);
  }

  private drop(dev: string, port: number, f: Frame, reason: string): void {
    this.trace.push(`${this.tick} ${dev} drop p${port} ${frameText(f)} : ${reason}`);
  }

  // ---- hosts ------------------------------------------------------------

  private hostAction(s: Sched): void {
    const h = this.getHost(s.host);
    const f: Frame = {
      src: h.mac, dst: '', tag: null, kind: s.kind, sip: h.ipStr, dip: s.dip,
      ttl: TTL, id: s.id, hops: 0,
    };
    if (s.kind === 'data') f.payload = s.payload;
    this.sendIp(h, f);
  }

  private sendIp(h: HostRt, f: Frame): void {
    const nh = this.nextHop(h, f.dip ?? '');
    if (nh === null) {
      this.trace.push(`${this.tick} ${h.id} fail no-route`);
      return;
    }
    this.resolveSend(h, 0, f, nh, h.ipStr);
  }

  private nextHop(h: HostRt, dip: string): string | null {
    const d = toInt(dip);
    if (((d & h.mask) >>> 0) === h.net) return dip;
    return h.gw;
  }

  private hostRx(h: HostRt, f: Frame): void {
    if (f.kind === 'bpdu') return;
    const t = this.tick;
    h.heard.push(frameText(f));
    this.trace.push(`${t} ${h.id} rx p0 ${frameText(f)}`);
    if (f.tag !== null) { this.drop(h.id, 0, f, 'vlan'); return; }
    if (f.dst !== h.mac && f.dst !== BROADCAST) { this.drop(h.id, 0, f, 'not-mine'); return; }
    const sip = f.sip ?? '';
    const dip = f.dip ?? '';
    switch (f.kind) {
      case 'arp-req':
        if (dip === h.ipStr) {
          h.arp.set(sip, f.src);
          this.emit(h.id, 0, { src: h.mac, dst: f.src, tag: null, kind: 'arp-rep', sip: h.ipStr, dip: sip, hops: 0 });
        }
        return;
      case 'arp-rep':
        h.arp.set(sip, f.src);
        h.pending.delete(sip);
        this.flush(h, sip, f.src);
        return;
      case 'ping':
        if (dip === h.ipStr) {
          this.sendIp(h, { src: h.mac, dst: '', tag: null, kind: 'pong', sip: h.ipStr, dip: sip, ttl: TTL, id: f.id, hops: 0 });
        }
        return;
      case 'pong':
        if (dip === h.ipStr) {
          this.answered.add(f.id ?? 0);
          this.trace.push(`${t} ${h.id} ok pong from ${sip}`);
        }
        return;
      case 'data':
        if (dip === h.ipStr) h.inbox.push({ from: sip, payload: (f.payload ?? []).slice() });
        return;
      default:
        return;
    }
  }

  // Shared ARP-and-queue sending used by hosts and routers.
  private resolveSend(dev: L3, port: number, frame: Frame, nh: string, srcIp: string): void {
    const mac = dev.arp.get(nh);
    if (mac !== undefined) {
      this.emit(dev.id, port, { ...frame, dst: mac });
      return;
    }
    dev.queue.push({ nh, port, frame });
    if (!dev.pending.has(nh)) {
      dev.pending.add(nh);
      this.emit(dev.id, port, { src: dev.mac, dst: BROADCAST, tag: frame.tag, kind: 'arp-req', sip: srcIp, dip: nh, hops: 0 });
    }
  }

  private flush(dev: L3, ip: string, mac: string): void {
    const ready = dev.queue.filter((q) => q.nh === ip);
    dev.queue = dev.queue.filter((q) => q.nh !== ip);
    for (const q of ready) this.emit(dev.id, q.port, { ...q.frame, dst: mac });
  }

  // ---- routers ----------------------------------------------------------

  private routerRx(r: RouterRt, port: number, f: Frame): void {
    if (f.kind === 'bpdu') return;
    this.trace.push(`${this.tick} ${r.id} rx p${port} ${frameText(f)}`);
    const iface = r.ifaces.find((i) => i.port === port && i.vlan === f.tag);
    if (!iface) { this.drop(r.id, port, f, 'vlan'); return; }
    if (f.dst !== r.mac && f.dst !== BROADCAST) { this.drop(r.id, port, f, 'not-mine'); return; }
    const sip = f.sip ?? '';
    const dip = f.dip ?? '';
    if (f.kind === 'arp-req') {
      if (dip === iface.ipStr) {
        r.arp.set(sip, f.src);
        this.emit(r.id, port, { src: r.mac, dst: f.src, tag: iface.vlan, kind: 'arp-rep', sip: iface.ipStr, dip: sip, hops: 0 });
      }
      return;
    }
    if (f.kind === 'arp-rep') {
      r.arp.set(sip, f.src);
      r.pending.delete(sip);
      this.flush(r, sip, f.src);
      return;
    }
    if (r.ifaces.some((i) => i.ipStr === dip)) {
      if (f.kind === 'ping') {
        this.routeFrame(r, { src: r.mac, dst: '', tag: null, kind: 'pong', sip: dip, dip: sip, ttl: TTL, id: f.id, hops: 0 });
      }
      return;
    }
    const ttl = (f.ttl ?? 0) - 1;
    if (ttl <= 0) { this.drop(r.id, port, f, 'ttl'); return; }
    if (!this.routeFrame(r, { ...f, ttl })) this.drop(r.id, port, f, 'no-route');
  }

  // Returns false when no route matches. The caller logs the drop if it wants one.
  private routeFrame(r: RouterRt, f: Frame): boolean {
    const dipInt = toInt(f.dip ?? '');
    let out: IfaceRt | undefined;
    let nh = '';
    for (const i of r.ifaces) {
      if (((dipInt & i.mask) >>> 0) === i.net) { out = i; nh = f.dip ?? ''; break; }
    }
    if (!out) {
      let best: RouteRt | undefined;
      let bestIface: IfaceRt | undefined;
      for (const rt of r.routes) {
        const viaInt = toInt(rt.via);
        const vi = r.ifaces.find((i) => ((viaInt & i.mask) >>> 0) === i.net);
        if (!vi) continue;
        if (((dipInt & rt.mask) >>> 0) !== rt.netInt) continue;
        if (!best || rt.prefix > best.prefix) { best = rt; bestIface = vi; }
      }
      if (!best || !bestIface) return false;
      out = bestIface;
      nh = best.via;
    }
    const frame: Frame = { ...f, src: r.mac, tag: out.vlan };
    this.resolveSend(r, out.port, frame, nh, out.ipStr);
    return true;
  }

  // ---- switches ---------------------------------------------------------

  private switchRx(sw: SwRt, port: number, f: Frame): void {
    const t = this.tick;
    if (f.kind === 'bpdu') {
      if (this.traceBpdu) this.trace.push(`${t} ${sw.id} rx p${port} ${frameText(f)}`);
      if (sw.stp) this.bpduRx(sw, port, f);
      return;
    }
    this.trace.push(`${t} ${sw.id} rx p${port} ${frameText(f)}`);
    const pt = sw.ports.get(port)!;
    const ps = pt.spec;
    let vlan: number;
    if (ps.mode === 'access') {
      if (f.tag !== null) { this.drop(sw.id, port, f, 'vlan'); return; }
      vlan = ps.vlan;
    } else if (f.tag === null) {
      vlan = ps.native;
    } else {
      if (!carries(ps, f.tag)) { this.drop(sw.id, port, f, 'vlan'); return; }
      vlan = f.tag;
    }

    if (sw.stp && (pt.state === 'blocking' || pt.state === 'listening')) {
      this.drop(sw.id, port, f, 'blocked');
      return;
    }
    if (f.src !== BROADCAST) this.learn(sw, vlan, f.src, port);
    if (sw.stp && pt.state === 'learning') {
      this.drop(sw.id, port, f, 'blocked');
      return;
    }

    const entry = f.dst === BROADCAST ? undefined : this.lookup(sw, vlan, f.dst);
    if (!entry) {
      for (const q of sw.portOrder) {
        if (q === port) continue;
        const qt = sw.ports.get(q)!;
        if (!carries(qt.spec, vlan)) continue;
        if (sw.stp && qt.state !== 'forwarding') continue;
        this.egress(sw, q, vlan, f);
        if (this.storm) return;
      }
      return;
    }
    if (entry.port === port) { this.drop(sw.id, port, f, 'same-port'); return; }
    const qt = sw.ports.get(entry.port)!;
    if (!carries(qt.spec, vlan)) { this.drop(sw.id, port, f, 'vlan'); return; }
    if (sw.stp && qt.state !== 'forwarding') { this.drop(sw.id, port, f, 'blocked'); return; }
    this.egress(sw, entry.port, vlan, f);
  }

  private egress(sw: SwRt, port: number, vlan: number, f: Frame): void {
    const ps = sw.ports.get(port)!.spec;
    const tag = ps.mode === 'access' ? null : vlan === ps.native ? null : vlan;
    const hops = f.hops + 1;
    if (hops > this.maxHops) {
      this.storm = true;
      return;
    }
    this.emit(sw.id, port, { ...f, tag, hops });
  }

  private lookup(sw: SwRt, vlan: number, mac: string): MacEntry | undefined {
    const k = `${vlan}|${mac}`;
    const e = sw.table.get(k);
    if (!e) return undefined;
    if (!e.static && this.tick - e.lastSeen >= this.macAge) {
      sw.table.delete(k);
      this.trace.push(`${this.tick} ${sw.id} age ${mac} v${vlan}`);
      return undefined;
    }
    return e;
  }

  private learn(sw: SwRt, vlan: number, mac: string, port: number): void {
    const e = this.lookup(sw, vlan, mac);
    if (e && e.static) return;
    if (!e || e.port !== port) {
      sw.table.set(`${vlan}|${mac}`, { mac, vlan, port, lastSeen: this.tick, static: false });
      this.trace.push(`${this.tick} ${sw.id} learn ${mac} v${vlan} p${port}`);
    } else {
      e.lastSeen = this.tick;
    }
  }

  private sortedEntries(sw: SwRt): MacEntry[] {
    return [...sw.table.values()].sort((a, b) => {
      if (a.vlan !== b.vlan) return a.vlan - b.vlan;
      return a.mac < b.mac ? -1 : a.mac > b.mac ? 1 : 0;
    });
  }

  // ---- spanning tree ----------------------------------------------------

  private stpTick(sw: SwRt): void {
    const t = this.tick;
    for (const p of sw.portOrder) {
      const pt = sw.ports.get(p)!;
      if (pt.info && t - pt.info.heard >= MAXAGE) pt.info = null;
    }
    this.recompute(sw);
    for (const p of sw.portOrder) {
      const pt = sw.ports.get(p)!;
      if (pt.state === 'listening' && t - pt.since >= FWD) {
        pt.state = 'learning';
        pt.since = t;
      } else if (pt.state === 'learning' && t - pt.since >= FWD) {
        pt.state = 'forwarding';
        pt.since = t;
      }
    }
    if (t % HELLO === 0) {
      for (const p of sw.portOrder) {
        if (sw.ports.get(p)!.role !== 'designated') continue;
        this.emit(sw.id, p, {
          src: sw.id, dst: STP_MAC, tag: null, kind: 'bpdu',
          root: sw.myRoot, cost: sw.myCost, bridge: [sw.prio, sw.num], bport: p, hops: 0,
        });
      }
    }
  }

  private bpduRx(sw: SwRt, port: number, f: Frame): void {
    const pt = sw.ports.get(port);
    if (!pt) return;
    const nv: Vec = {
      root: f.root ?? [0, 0], cost: f.cost ?? 0, bridge: f.bridge ?? [0, 0], bport: f.bport ?? 0,
    };
    const cur = pt.info;
    if (!cur || cmpVec(nv, cur) < 0 || (cmpId(cur.bridge, nv.bridge) === 0 && cur.bport === nv.bport)) {
      pt.info = { ...nv, heard: this.tick };
    }
    this.recompute(sw);
  }

  // Roles, and the blocking/listening transitions they force at once.
  private recompute(sw: SwRt): void {
    const t = this.tick;
    const ownId: Id = [sw.prio, sw.num];
    let best: Cand = { root: ownId, cost: 0, bridge: ownId, bport: 0, port: 0 };
    for (const p of sw.portOrder) {
      const info = sw.ports.get(p)!.info;
      if (!info) continue;
      const c: Cand = { root: info.root, cost: info.cost + 1, bridge: info.bridge, bport: info.bport, port: p };
      if (cmpCand(c, best) < 0) best = c;
    }
    const isRoot = best.port === 0;
    if (isRoot) {
      sw.myRoot = ownId;
      sw.myCost = 0;
    } else {
      sw.myRoot = best.root;
      sw.myCost = best.cost;
    }
    for (const p of sw.portOrder) {
      const pt = sw.ports.get(p)!;
      let role: Role;
      if (isRoot) {
        role = 'designated';
      } else if (p === best.port) {
        role = 'root';
      } else {
        const own: Vec = { root: sw.myRoot, cost: sw.myCost, bridge: ownId, bport: p };
        role = !pt.info || cmpVec(own, pt.info) < 0 ? 'designated' : 'blocked';
      }
      pt.role = role;
      if (role === 'blocked') {
        if (pt.state !== 'blocking') { pt.state = 'blocking'; pt.since = t; }
      } else if (pt.state === 'blocking') {
        pt.state = 'listening';
        pt.since = t;
      }
    }
  }

  // ---- helpers ----------------------------------------------------------

  private checkEnd(e: End): void {
    const h = this.hosts.get(e.dev);
    if (h) {
      if (e.port !== 0) throw new Error(`host ${e.dev} has only port 0`);
      return;
    }
    const sw = this.switches.get(e.dev);
    if (sw) {
      if (!sw.ports.has(e.port)) throw new Error(`switch ${e.dev} has no port ${e.port}`);
      return;
    }
    if (this.routers.has(e.dev)) {
      if (!Number.isInteger(e.port) || e.port < 1) throw new Error(`bad router port ${e.port} on ${e.dev}`);
      return;
    }
    throw new Error(`link to unknown device ${e.dev}`);
  }

  private getHost(name: string): HostRt {
    const h = this.hosts.get(name);
    if (!h) throw new Error(`unknown host ${name}`);
    return h;
  }

  private getSw(name: string): SwRt {
    const s = this.switches.get(name);
    if (!s) throw new Error(`unknown switch ${name}`);
    return s;
  }

  private getPort(name: string, port: number): SwPort {
    const pt = this.getSw(name).ports.get(port);
    if (!pt) throw new Error(`switch ${name} has no port ${port}`);
    return pt;
  }
}
