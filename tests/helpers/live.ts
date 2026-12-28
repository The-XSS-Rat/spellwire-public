// Helpers for tests that talk to a running server over its WebSocket: a socket that keeps every message,
// and a member's own copy of a party fight, replayed from what the server sends (lockstep).
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createFight, act, firstHashDiff } from '../../src/core/combat/engine.ts';
import type { Fight, FightSetup, Action } from '../../src/core/combat/engine.ts';
import type { Jar } from './fake-idp.ts';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Polls until the predicate holds, or fails after `ms`. */
export async function waitFor(pred: () => boolean | Promise<boolean>, ms = 3000, what = ''): Promise<void> {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms${what ? ': ' + what : ''}`);
    await sleep(5);
  }
}

export type Msg = Record<string, any>;
/** One WebSocket client. Every message the server sends is kept, in order. */
export class Sock {
  msgs: Msg[] = [];
  ws: WebSocket;
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (d) => { try { this.msgs.push(JSON.parse(String(d))); } catch { this.msgs.push({ t: '?raw' }); } });
    ws.on('error', () => { /* a closed socket: the tests look at the messages */ });
  }
  get id(): number { return this.find('you')?.id ?? -1; }
  find(t: string): Msg | undefined { return this.msgs.find((m) => m.t === t); }
  last(t: string): Msg | undefined { return this.all(t).at(-1); }
  all(t: string): Msg[] { return this.msgs.filter((m) => m.t === t); }
  send(v: unknown) { this.ws.send(JSON.stringify(v)); }
}

/** Opens the live world as this member and waits until the server has let them in. */
export function connect(base: string, j: Jar, opened: Sock[]): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie: `sw_session=${j.cookies.get('sw_session')}`, origin: base } });
    const sock = new Sock(ws);
    ws.once('unexpected-response', (_req, res) => reject(new Error(`the live world refused the member with ${res.statusCode}`)));
    ws.once('open', () => { opened.push(sock); waitFor(() => sock.find('you') !== undefined).then(() => resolve(sock), reject); });
  });
}

/**
 * A member's own copy of a party fight. It is built from the setup the server sent and moved on only by the actions
 * the server accepted; after each one its per-tick hashes are compared with the server's.
 */
export class Mirror {
  f: Fight;
  fid: number;
  seat: number;
  n = 0;                 // number of the last accepted action applied
  firstDiff = -1;        // the first tick on which this copy and the server disagreed
  ended: Msg | null = null;
  refused: Msg[] = [];
  bys: number[] = [];    // who chose each action, as the server said
  private sock: Sock;
  private read = 0;
  private serverHashes: number[] = [];

  /** From the newest fight the server started (or re-sent) on this socket. */
  constructor(sock: Sock) {
    const at = sock.msgs.map((m) => m.t).lastIndexOf('pf');
    assert.ok(at >= 0, 'the server has sent a fight');
    const start = sock.msgs[at];
    this.sock = sock;
    this.read = at + 1;
    this.fid = start.fid;
    this.seat = start.seat;
    this.f = createFight(start.setup as FightSetup);
    for (const a of start.acts as Action[]) assert.equal(act(this.f, a), null);
    this.n = start.n;
    this.serverHashes = (start.hs as number[]).slice();
    this.check();
  }
  private check() {
    const d = firstHashDiff(this.f.hashes, this.serverHashes);
    if (d !== -1 && this.firstDiff === -1) this.firstDiff = d;
  }
  /** Applies everything the server has said since the last call. */
  pump() {
    for (; this.read < this.sock.msgs.length; this.read++) {
      const m = this.sock.msgs[this.read];
      if (m.fid !== this.fid) continue;
      if (m.t === 'pa') {
        assert.equal(m.n, this.n + 1, 'accepted actions arrive in order, none missing');
        assert.equal(act(this.f, m.a as Action, m.seat), null, 'an action the server accepted is accepted here too');
        this.n = m.n;
        this.bys.push(m.by);
        this.serverHashes.push(...(m.hs as number[]));
        this.check();
      } else if (m.t === 'pf-end') this.ended = m;
      else if (m.t === 'pf-no') this.refused.push(m);
    }
  }
  get myTurn(): boolean { return !this.f.over && this.f.awaiting && this.f.turn === this.seat; }
  sendAct(a: unknown) { this.sock.send({ t: 'pf-act', fid: this.fid, a }); }
}
