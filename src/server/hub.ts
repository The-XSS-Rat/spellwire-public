// The live world: who is online, where they stand, the preset phrases they say, and their parties (party.ts).
// Nothing here is trusted from a client beyond "I stand on this walkable tile" and "I say phrase number k".
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { makeWorld, isWalkable } from '../core/game/world.ts';
import { PHRASES } from './names.ts';
import { Parties } from './party.ts';
import type { Store } from './store.ts';

interface Conn { ws: WebSocket; id: number; uid: string; callsign: string; level: number; free: boolean; role: boolean; x: number; y: number; gem: number; busy: number; moved: boolean; msgs: number; lastSay: number; alive: boolean }
export interface Who { uid: string; callsign: string; level: number; free?: boolean; role?: boolean }

const TICK_MS = 200;
const MAX_MSGS_PER_SECOND = 20;
const SAY_GAP_MS = 1500;

export class Hub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 512 });
  private conns = new Map<number, Conn>();
  private byUid = new Map<string, Conn>();
  private nextId = 1;
  private world = makeWorld();
  private timers: ReturnType<typeof setInterval>[] = [];
  private max: number;
  readonly parties: Parties;

  constructor(maxPlayers: number, store: Store) {
    this.max = maxPlayers;
    this.parties = new Parties({
      peer: (uid) => this.byUid.get(uid),
      peerById: (id) => this.conns.get(id),
      send: (uid, msg) => { const c = this.byUid.get(uid); if (c) this.send(c, msg); },
      levelChanged: (uid, level) => { const c = this.byUid.get(uid); if (c) this.refresh(uid, c.callsign, level); },
    }, store);
    this.timers.push(setInterval(() => this.tick(), TICK_MS));
    this.timers.push(setInterval(() => { for (const c of this.conns.values()) c.msgs = 0; }, 1000));
    this.timers.push(setInterval(() => this.heartbeat(), 30_000));
    for (const t of this.timers) t.unref();
  }

  online(): number { return this.conns.size; }

  /** Completes a WebSocket upgrade for a signed-in member. The caller has already checked the session and the Origin. */
  accept(req: IncomingMessage, socket: Duplex, head: Buffer, who: Who) {
    if (this.conns.size >= this.max && !this.byUid.has(who.uid)) { socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n'); socket.destroy(); return; }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.join(ws, who));
  }

  private send(c: Conn, msg: unknown) { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(msg)); }
  private all(msg: unknown, except?: Conn) {
    const text = JSON.stringify(msg);
    for (const c of this.conns.values()) if (c !== except && c.ws.readyState === 1) c.ws.send(text);
  }
  private view(c: Conn) { return { id: c.id, n: c.callsign, l: c.level, x: c.x, y: c.y, g: c.gem, b: c.busy }; }

  private join(ws: WebSocket, who: Who) {
    // one live connection per member: a second tab or device takes over
    const old = this.byUid.get(who.uid);
    if (old) { this.send(old, { t: 'bye', why: 'You signed in somewhere else.' }); old.ws.close(4001, 'replaced'); this.drop(old); }
    const c: Conn = { ws, id: this.nextId++, uid: who.uid, callsign: who.callsign, level: who.level, free: !!who.free, role: !!who.role, x: this.world.start.x, y: this.world.start.y, gem: -1, busy: 0, moved: false, msgs: 0, lastSay: 0, alive: true };
    this.conns.set(c.id, c);
    this.byUid.set(c.uid, c);
    this.send(c, { t: 'you', id: c.id, phrases: PHRASES, fight: this.parties.fightId(c.uid), list: [...this.conns.values()].filter((o) => o !== c).map((o) => this.view(o)) });
    this.all({ t: 'in', p: this.view(c) }, c);
    this.parties.joined(c);
    ws.on('message', (data, isBinary) => { if (!isBinary) this.onMessage(c, String(data)); });
    ws.on('pong', () => { c.alive = true; });
    ws.on('close', () => this.drop(c));
    ws.on('error', () => this.drop(c));
  }

  private drop(c: Conn) {
    if (this.conns.get(c.id) !== c) return;
    this.conns.delete(c.id);
    const live = this.byUid.get(c.uid) === c;
    if (live) this.byUid.delete(c.uid);
    this.all({ t: 'out', id: c.id });
    if (live) this.parties.dropped(c.uid);
  }

  private onMessage(c: Conn, text: string) {
    if (++c.msgs > MAX_MSGS_PER_SECOND) { c.ws.close(4008, 'too many messages'); return; }
    let m: { t?: unknown; x?: unknown; y?: unknown; k?: unknown; v?: unknown; g?: unknown } & Record<string, unknown>;
    try { m = JSON.parse(text); } catch { return; }
    if (typeof m !== 'object' || m === null || Array.isArray(m)) return;
    const int = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
    if (m.t === 'pos' && int(m.x) && int(m.y)) {
      const w = this.world;
      if (m.x < 0 || m.y < 0 || m.x >= w.w || m.y >= w.h || !isWalkable(w.tiles[m.y * w.w + m.x])) return;
      if (m.x !== c.x || m.y !== c.y) { c.x = m.x; c.y = m.y; c.moved = true; }
    } else if (m.t === 'say' && int(m.k) && m.k >= 0 && m.k < PHRASES.length) {
      const now = Date.now();
      if (now - c.lastSay < SAY_GAP_MS) return;
      c.lastSay = now;
      this.all({ t: 'say', id: c.id, k: m.k });
    } else if (m.t === 'busy' && int(m.v) && m.v >= 0 && m.v <= 2) {
      if (m.v !== c.busy) { c.busy = m.v; this.all({ t: 'busy', id: c.id, v: c.busy }, c); }
    } else if (m.t === 'gem' && int(m.g) && m.g >= -1 && m.g <= 5) {
      if (m.g !== c.gem) { c.gem = m.g; this.all({ t: 'gem', id: c.id, g: c.gem }, c); }
    } else this.parties.onMessage(c, m);
  }

  /** Five times a second: everyone hears where everyone who moved now stands. One message, built once. */
  private tick() {
    const moved: number[][] = [];
    for (const c of this.conns.values()) if (c.moved) { moved.push([c.id, c.x, c.y]); c.moved = false; }
    if (moved.length) this.all({ t: 'mv', list: moved });
  }

  private heartbeat() {
    for (const c of this.conns.values()) {
      if (!c.alive) { c.ws.terminate(); this.drop(c); continue; }
      c.alive = false;
      try { c.ws.ping(); } catch { /* closing */ }
    }
  }

  /** A member's level or callsign changed: tell the others. */
  /** An account's tier changed while it is online (premium was paid for, or ended): its connection and its page are told. */
  tierChanged(uid: string, premium: boolean) {
    const c = this.byUid.get(uid);
    if (!c) return;
    c.free = !(c.role || premium);
    this.send(c, { t: 'tier', free: c.free });
  }

  refresh(uid: string, callsign: string, level: number) {
    const c = this.byUid.get(uid);
    if (!c || (c.callsign === callsign && c.level === level)) return;
    c.callsign = callsign; c.level = level;
    this.all({ t: 'in', p: this.view(c) }, c);
    this.parties.changed(uid);
  }

  close() {
    for (const t of this.timers) clearInterval(t);
    this.parties.close();
    for (const c of this.conns.values()) c.ws.terminate();
    this.wss.close();
  }
}
