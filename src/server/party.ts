// Parties and party fights.
// A party is up to four members who agreed to it through an invitation: a number in, yes or no back, never text.
// A party fight belongs to the server: it builds the fight from the members' stored saves, is the only one who
// accepts actions, gives each one a number, and books the result into every member's save itself.
// Members replay the accepted actions on their own copy of the engine and compare state hashes (lockstep).
import { randomInt } from 'node:crypto';
import type { Store } from './store.ts';
import { stripComments } from './store.ts';
import { makeWorld } from '../core/game/world.ts';
import type { Spawn } from '../core/game/world.ts';
import { createFight, act, outcomeOf, cheb, RULES_VERSION, MAX_PARTY, ARENA_W, ARENA_H } from '../core/combat/engine.ts';
import type { Fight, Action, FightSetup, PlayerSetup } from '../core/combat/engine.ts';
import { partySetup, applyFight, BELT_SIZE } from '../core/game/progress.ts';
import type { FightReport } from '../core/game/progress.ts';
import { caretakerAction } from '../core/game/bot.ts';
import { checkSave } from '../core/game/save.ts';
import { stampTier } from '../core/game/tier.ts';
import type { Save } from '../core/game/save.ts';
import { INV, NO, OFF, BY, PARTY_NEAR, SPAWN_REACH } from '../core/game/party.ts';

/** A member's live connection, as the hub knows it. */
export interface Peer { id: number; uid: string; callsign: string; level: number; x: number; y: number; busy: number; free?: boolean }
/** What parties need from the hub. */
export interface Link {
  peer(uid: string): Peer | undefined;
  peerById(id: number): Peer | undefined;
  send(uid: string, msg: unknown): void;
  levelChanged(uid: string, level: number): void;
}

export interface Tuning {
  inviteMs: number;     // an invitation waits this long for an answer
  inviteGapMs: number;  // one member can invite this often
  declineMs: number;    // after a "no", the same member cannot be asked again by the same inviter for this long
  joinMs: number;       // "Fight starting — join?" stays open this long
  turnMs: number;       // a member silent for this long on their turn waits automatically…
  awayMs: number;       // …and from then on the caretaker takes their turns after this long, until they act again
  goneMs: number;       // a member without a connection: the caretaker takes their turns after this long
  graceMs: number;      // a member who lost their connection keeps their place in the party this long
  gatherGapMs: number;  // one leader can ask for a party fight this often
  maxActions: number;   // a fight that somehow takes this many actions is called off: nothing gained, nothing used up
}
export const TUNING: Tuning = { inviteMs: 20_000, inviteGapMs: 2_000, declineMs: 30_000, joinMs: 3_000, turnMs: 45_000, awayMs: 4_000, goneMs: 1_000, graceMs: 30_000, gatherGapMs: 1_500, maxActions: 3_000 };

type Timer = ReturnType<typeof setTimeout>;
interface Party { id: number; leader: string; members: string[] }
interface Invite { from: string; to: string; timer: Timer }
interface Gather { id: number; leader: string; spawn: Spawn; answers: Map<string, 0 | 1 | 2>; timer: Timer | null; done: boolean }   // 0 asked, 1 yes, 2 no
interface FightSeat { uid: string; callsign: string; save: Save; away: boolean; gone: boolean; settled: boolean; syncs: number }
interface PartyFight { id: number; spawn: number; f: Fight; seats: FightSeat[]; n: number; log: { seat: number; a: Action; by: number }[]; timer: Timer | null; closed: boolean }

const int = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Reads an action a member sent: only the known shapes, only whole numbers inside the arena. Anything else is no action. */
export function parseAction(raw: unknown): Action | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.k === 'flee') return { k: 'flee' };
  const tile = (x: unknown, y: unknown): boolean => int(x) && int(y) && x >= 0 && y >= 0 && x < ARENA_W && y < ARENA_H;
  let move: { mx?: number; my?: number } = {};
  if (r.mx !== undefined || r.my !== undefined) {
    if (!tile(r.mx, r.my)) return null;
    move = { mx: r.mx as number, my: r.my as number };
  }
  if (r.k === 'wait') return { k: 'wait', ...move };
  if (!tile(r.tx, r.ty)) return null;
  const at = { tx: r.tx as number, ty: r.ty as number };
  if (r.k === 'staff') return { k: 'staff', ...at, ...move };
  if (r.k === 'rune' && int(r.slot) && r.slot >= 0 && r.slot < BELT_SIZE) return { k: 'rune', slot: r.slot, ...at, ...move };
  return null;
}

/** The setup every member of the fight receives: spells without their notes, because notes are free text. */
function withoutNotes(setup: FightSetup): FightSetup {
  const clean = (p: PlayerSetup): PlayerSetup => ({ ...p, staffSrc: stripComments(p.staffSrc), familiarSrc: stripComments(p.familiarSrc ?? ''), runes: p.runes.map((r) => ({ ...r, src: stripComments(r.src) })) });
  const out: FightSetup = { ...setup, player: clean(setup.player) };
  if (setup.allies) out.allies = setup.allies.map((a) => ({ ...a, player: clean(a.player) }));
  return out;
}

export class Parties {
  readonly tuning: Tuning = { ...TUNING };
  /** The last differences members reported between their copy of a fight and the server's: which fight, whose copy, which tick. */
  readonly desyncs: { fid: number; seat: number; tick: number }[] = [];
  private link: Link;
  private store: Store;
  private world = makeWorld();
  private partyOf = new Map<string, Party>();
  private invites = new Map<string, Invite>();        // by the invited member
  private lastInvite = new Map<string, number>();
  private lastGather = new Map<string, number>();
  private declined = new Map<string, number>();       // "inviter>invited" → until when
  private gatherOf = new Map<string, Gather>();
  private fightOf = new Map<string, PartyFight>();
  private grace = new Map<string, Timer>();
  private fights = new Set<PartyFight>();
  private nextId = 1;

  constructor(link: Link, store: Store) { this.link = link; this.store = store; }

  /** While true the server is keeping this member's main save: a save from the browser is refused. */
  locked(uid: string): boolean { return this.fightOf.has(uid) || this.gatherOf.get(uid)?.answers.get(uid) === 1; }
  /** The party fight this member can still return to, or 0. A fight that is over is not one, even while its payout is being booked. */
  fightId(uid: string): number { const f = this.fightOf.get(uid); return f && !f.closed ? f.id : 0; }
  partySize(uid: string): number { return this.partyOf.get(uid)?.members.length ?? 0; }
  running(): number { return this.fights.size; }

  // --- what a member can ask for -------------------------------------------------------------------

  /** Returns true when the message was one of ours. */
  onMessage(p: Peer, m: Record<string, unknown>): boolean {
    switch (m.t) {
      case 'inv': this.invite(p, m.id); return true;
      case 'inv-ans': this.answer(p, m.from, m.ok === 1); return true;
      case 'leave': if (!this.locked(p.uid)) this.leave(p.uid); return true;
      case 'pf-start': this.gather(p, m.spawn); return true;
      case 'pf-join': this.joinAnswer(p, m.gid, m.ok === 1); return true;
      case 'pf-act': this.memberAct(p, m.fid, m.a); return true;
      case 'pf-desync': case 'pf-sync': this.resync(p, m.fid, m.t === 'pf-desync' ? m.tick : undefined); return true;
      default: return false;
    }
  }

  /** A member's connection is up (again): they hear their party and, if one is running, their fight. */
  joined(p: Peer) {
    const t = this.grace.get(p.uid);
    if (t) { clearTimeout(t); this.grace.delete(p.uid); }
    const party = this.partyOf.get(p.uid);
    if (party) this.tell(party);
    const fight = this.fightOf.get(p.uid);
    if (!fight || fight.closed) return;
    const seat = fight.seats.findIndex((s) => s.uid === p.uid);
    fight.seats[seat].gone = false;
    this.link.send(p.uid, this.startMsg(fight, seat));
    if (fight.f.turn === seat) this.arm(fight);   // it is their turn: they get their time again
  }

  /** A member's connection is gone. */
  dropped(uid: string) {
    const mine = this.invites.get(uid);
    if (mine) { this.endInvite(mine); this.link.send(mine.from, { t: 'inv-res', id: -1, r: INV.gone }); }
    for (const inv of [...this.invites.values()]) if (inv.from === uid) { this.endInvite(inv); this.link.send(inv.to, { t: 'inv-end', r: INV.gone }); }
    const g = this.gatherOf.get(uid);
    if (g && !g.done) {
      if (g.leader === uid) this.cancelGather(g, OFF.leader);
      else { g.answers.set(uid, 2); this.gatherOf.delete(uid); if (![...g.answers.values()].includes(0)) void this.begin(g); }
    }
    const fight = this.fightOf.get(uid);
    if (fight && !fight.closed) {
      const seat = fight.seats.findIndex((s) => s.uid === uid);
      fight.seats[seat].gone = true;
      if (fight.f.turn === seat) this.arm(fight);   // nobody is kept waiting for someone who is not there
    }
    const party = this.partyOf.get(uid);
    if (!party) return;
    this.tell(party);
    this.grace.set(uid, setTimeout(() => { this.grace.delete(uid); if (!this.link.peer(uid)) this.leave(uid); }, this.tuning.graceMs));
  }

  /** A member's callsign or level changed. */
  changed(uid: string) { const party = this.partyOf.get(uid); if (party) this.tell(party); }

  close() {
    for (const inv of this.invites.values()) clearTimeout(inv.timer);
    for (const g of this.gatherOf.values()) if (g.timer) clearTimeout(g.timer);
    for (const t of this.grace.values()) clearTimeout(t);
    for (const f of this.fights) { f.closed = true; if (f.timer) clearTimeout(f.timer); }
  }

  // --- parties ---------------------------------------------------------------------------------------

  private tell(party: Party) {
    const list = party.members.map((uid) => {
      const p = this.link.peer(uid), rec = this.store.player(uid);
      return { id: p?.id ?? -1, n: p?.callsign ?? rec?.callsign ?? '?', l: p?.level ?? rec?.level ?? 1, on: p ? 1 : 0, f: this.fightId(uid) ? 1 : 0 };
    });
    const lead = party.members.indexOf(party.leader);
    party.members.forEach((uid, me) => this.link.send(uid, { t: 'party', lead, me, list }));
  }

  private endInvite(inv: Invite) { clearTimeout(inv.timer); if (this.invites.get(inv.to) === inv) this.invites.delete(inv.to); }

  private invite(p: Peer, targetId: unknown) {
    if (!int(targetId)) return;
    const res = (r: number) => this.link.send(p.uid, { t: 'inv-res', id: targetId, r });
    const target = this.link.peerById(targetId);
    if (!target || target.uid === p.uid) return res(INV.gone);
    const party = this.partyOf.get(p.uid);
    if (party && party.leader !== p.uid) return res(INV.notLeader);
    let open = 0;
    for (const inv of this.invites.values()) if (inv.from === p.uid) open++;
    if ((party ? party.members.length : 1) + open >= MAX_PARTY) return res(INV.full);
    if (this.partyOf.has(target.uid) || this.invites.has(target.uid)) return res(INV.busy);
    const now = Date.now(), pair = `${p.uid}>${target.uid}`;
    if ((this.lastInvite.get(p.uid) ?? 0) + this.tuning.inviteGapMs > now || (this.declined.get(pair) ?? 0) > now) return res(INV.wait);
    if (this.declined.size > 5000) for (const [k, until] of this.declined) if (until <= now) this.declined.delete(k);
    if (this.lastInvite.size > 5000) this.lastInvite.clear();
    this.lastInvite.set(p.uid, now);
    const inv: Invite = {
      from: p.uid, to: target.uid,
      timer: setTimeout(() => { this.endInvite(inv); this.link.send(inv.from, { t: 'inv-res', id: this.link.peer(inv.to)?.id ?? -1, r: INV.expired }); this.link.send(inv.to, { t: 'inv-end', r: INV.expired }); }, this.tuning.inviteMs),
    };
    this.invites.set(target.uid, inv);
    this.link.send(target.uid, { t: 'inv', from: p.id, n: p.callsign, l: p.level, ms: this.tuning.inviteMs });
    res(INV.sent);
  }

  private answer(p: Peer, fromId: unknown, yes: boolean) {
    const inv = this.invites.get(p.uid);
    if (!inv) return;
    const from = this.link.peer(inv.from);
    if (!from || (int(fromId) && fromId !== from.id)) return;   // an answer to an invitation that is no longer the open one
    this.endInvite(inv);
    const res = (r: number) => this.link.send(inv.from, { t: 'inv-res', id: p.id, r });
    if (!yes) { this.declined.set(`${inv.from}>${p.uid}`, Date.now() + this.tuning.declineMs); return res(INV.declined); }
    const refuse = (r: number) => { res(r); this.link.send(p.uid, { t: 'inv-end', r }); };
    if (this.partyOf.has(p.uid)) return refuse(INV.busy);
    let party = this.partyOf.get(inv.from);
    if (party && party.leader !== inv.from) return refuse(INV.notLeader);
    if (party && party.members.length >= MAX_PARTY) return refuse(INV.full);
    if (!party) { party = { id: this.nextId++, leader: inv.from, members: [inv.from] }; this.partyOf.set(inv.from, party); }
    party.members.push(p.uid);
    this.partyOf.set(p.uid, party);
    res(INV.accepted);
    this.tell(party);
  }

  private leave(uid: string) {
    const party = this.partyOf.get(uid);
    if (!party) return;
    const t = this.grace.get(uid);
    if (t) { clearTimeout(t); this.grace.delete(uid); }
    this.partyOf.delete(uid);
    party.members = party.members.filter((u) => u !== uid);
    const none = { t: 'party', lead: -1, me: -1, list: [] };
    this.link.send(uid, none);
    if (party.members.length < 2) {
      // a party of one is no party
      for (const u of party.members) { this.partyOf.delete(u); this.link.send(u, none); const g = this.grace.get(u); if (g) { clearTimeout(g); this.grace.delete(u); } }
      return;
    }
    if (party.leader === uid) party.leader = party.members[0];
    this.tell(party);
  }

  // --- gathering a fight ---------------------------------------------------------------------------

  private gather(p: Peer, spawnId: unknown) {
    const no = (r: number) => this.link.send(p.uid, { t: 'pf-no', fid: 0, r });
    const party = this.partyOf.get(p.uid);
    if (!party || party.leader !== p.uid) return no(NO.notLeader);
    if (this.fightOf.has(p.uid) || this.gatherOf.has(p.uid)) return no(NO.busy);
    const spawn = int(spawnId) ? this.world.spawns.find((s) => s.id === spawnId) : undefined;
    if (!spawn || cheb(p.x, p.y, spawn.x, spawn.y) > SPAWN_REACH) return no(NO.far);
    // every gathering reads saves from disk and can end in a fight that writes them: not many times a second
    const now = Date.now();
    if ((this.lastGather.get(p.uid) ?? 0) + this.tuning.gatherGapMs > now) return no(NO.wait);
    if (this.lastGather.size > 5000) this.lastGather.clear();
    this.lastGather.set(p.uid, now);
    const g: Gather = { id: this.nextId++, leader: p.uid, spawn, answers: new Map(), timer: null, done: false };
    g.answers.set(p.uid, 1);
    this.gatherOf.set(p.uid, g);
    for (const uid of party.members) {
      const q = uid === p.uid ? undefined : this.link.peer(uid);
      // asked: online, not fighting already, and close enough to walk into the fight
      if (!q || q.busy === 1 || this.fightOf.has(uid) || this.gatherOf.has(uid) || cheb(q.x, q.y, p.x, p.y) > PARTY_NEAR) continue;
      g.answers.set(uid, 0);
      this.gatherOf.set(uid, g);
      this.link.send(uid, { t: 'pf-ask', gid: g.id, from: p.id, spawn: spawn.id, ms: this.tuning.joinMs });
    }
    this.link.send(p.uid, { t: 'pf-wait', gid: g.id, n: g.answers.size - 1, ms: this.tuning.joinMs });
    if (g.answers.size === 1) void this.begin(g);
    else g.timer = setTimeout(() => void this.begin(g), this.tuning.joinMs);
  }

  private joinAnswer(p: Peer, gid: unknown, yes: boolean) {
    const g = this.gatherOf.get(p.uid);
    if (!g || g.done || g.id !== gid || g.answers.get(p.uid) !== 0) return;
    g.answers.set(p.uid, yes ? 1 : 2);
    if (!yes) this.gatherOf.delete(p.uid);
    if (![...g.answers.values()].includes(0)) void this.begin(g);
  }

  private cancelGather(g: Gather, why: number) {
    g.done = true;
    if (g.timer) clearTimeout(g.timer);
    for (const uid of g.answers.keys()) { if (this.gatherOf.get(uid) === g) this.gatherOf.delete(uid); this.link.send(uid, { t: 'pf-off', gid: g.id, r: why }); }
  }

  /** The join window closed: build the fight from the stored saves of everyone who said yes. */
  private async begin(g: Gather) {
    if (g.done) return;
    g.done = true;
    if (g.timer) clearTimeout(g.timer);
    const off = (uid: string, r: number) => { if (this.gatherOf.get(uid) === g) this.gatherOf.delete(uid); this.link.send(uid, { t: 'pf-off', gid: g.id, r }); };
    const yes: string[] = [];
    for (const [uid, a] of g.answers) { if (a === 1) yes.push(uid); else if (a === 0) off(uid, OFF.late); }
    const seats: FightSeat[] = [];
    try {
      for (const uid of yes) {
        const rec = this.store.player(uid);
        const cur = await this.store.readSave(uid, 'main');
        const save = cur ? checkSave(cur.save) : null;
        if (save) stampTier(save, !!this.link.peer(uid)?.free);   // the fight's rewards follow the account's tier as it is now
        // someone who left while the saves were read is not put into a fight they cannot see
        if (!rec || !save || save.testing || !this.link.peer(uid) || this.gatherOf.get(uid) !== g) {
          if (uid === g.leader) { for (const u of yes) off(u, u === uid ? OFF.save : OFF.leader); return; }
          off(uid, OFF.save);
          continue;
        }
        seats.push({ uid, callsign: rec.callsign, save, away: false, gone: false, settled: false, syncs: 0 });
      }
      if (seats.length === 0 || seats[0].uid !== g.leader) { for (const u of yes) off(u, OFF.leader); return; }
      // the seed is the server's: no member can pick the dice
      const f = createFight(withoutNotes(partySetup(seats.map((s) => s.save), g.spawn.group, randomInt(0x7fffffff))));
      const fight: PartyFight = { id: this.nextId++, spawn: g.spawn.id, f, seats, n: 0, log: [], timer: null, closed: false };
      this.fights.add(fight);
      for (const s of seats) { this.gatherOf.delete(s.uid); this.fightOf.set(s.uid, fight); }
      console.log(JSON.stringify({ ev: 'party-fight', fid: fight.id, spawn: fight.spawn, seats: seats.length }));
      seats.forEach((s, i) => this.link.send(s.uid, this.startMsg(fight, i)));
      this.tellPartyOf(seats[0].uid);
      this.arm(fight);
    } catch (e) {
      console.log(JSON.stringify({ ev: 'party-fight-failed', why: e instanceof Error ? e.message : 'error' }));
      for (const u of yes) off(u, OFF.broke);
    }
  }

  private tellPartyOf(uid: string) { const party = this.partyOf.get(uid); if (party) this.tell(party); }

  // --- the fight -------------------------------------------------------------------------------------

  /** Everything a member needs to build the same fight: the setup, every accepted action so far, and the server's hash of every tick. */
  private startMsg(fight: PartyFight, seat: number) {
    return {
      t: 'pf', fid: fight.id, rules: RULES_VERSION, seat, spawn: fight.spawn, setup: fight.f.setup, names: fight.seats.map((s) => s.callsign),
      acts: fight.f.actions.slice(), hs: fight.f.hashes.slice(), n: fight.n, away: fight.seats.map((s) => (s.gone ? 2 : s.away ? 1 : 0)),
    };
  }

  /** Starts the clock for whoever's turn it is. */
  private arm(fight: PartyFight) {
    if (fight.timer) clearTimeout(fight.timer);
    fight.timer = null;
    if (fight.closed || fight.f.over) return;
    const seat = fight.f.turn, s = fight.seats[seat];
    if (!s) { this.abort(fight, 'nobody to ask'); return; }
    const n = fight.n;
    const ms = s.gone ? this.tuning.goneMs : s.away ? this.tuning.awayMs : this.tuning.turnMs;
    fight.timer = setTimeout(() => { if (!fight.closed && fight.n === n && fight.f.turn === seat) this.auto(fight, seat); }, ms);
  }

  /** The member whose turn it is did not choose in time. */
  private auto(fight: PartyFight, seat: number) {
    const s = fight.seats[seat];
    let a: Action = { k: 'wait' }, by: number = BY.timeout;
    if (s.gone || s.away) {
      by = BY.caretaker;
      try { a = caretakerAction(fight.f, seat); } catch { a = { k: 'wait' }; }
    } else s.away = true;   // silent for a whole turn: this turn is waited, and the caretaker stands in until they act again
    if (this.apply(fight, seat, a, by) !== null && !fight.closed && this.apply(fight, seat, { k: 'wait' }, by) !== null) this.abort(fight, 'a turn could not be passed');
  }

  /** Runs one action through the engine. Accepted: it gets the next number and everyone in the fight hears it. Refused: nothing changes. */
  private apply(fight: PartyFight, seat: number, a: Action, by: number): string | null {
    const f = fight.f, before = f.hashes.length;
    let err: string | null;
    try { err = act(f, a, seat); } catch (e) { this.abort(fight, e instanceof Error ? e.message : 'error'); return 'the fight broke'; }
    if (err) return err;
    fight.n++;
    fight.log.push({ seat, a, by });
    const msg = { t: 'pa', fid: fight.id, n: fight.n, seat, a, by, hs: f.hashes.slice(before), away: fight.seats.map((s) => (s.gone ? 2 : s.away ? 1 : 0)) };
    for (const s of fight.seats) if (!s.settled) this.link.send(s.uid, msg);
    if (f.over) void this.finish(fight);
    else if (fight.n >= this.tuning.maxActions) this.abort(fight, 'too long');
    else {
      if (a.k === 'flee') void this.settle(fight, seat);   // they left; the others fight on
      this.arm(fight);
    }
    return null;
  }

  private memberAct(p: Peer, fid: unknown, raw: unknown) {
    const no = (r: number, why?: string) => this.link.send(p.uid, { t: 'pf-no', fid: int(fid) ? fid : 0, r, why });
    const fight = this.fightOf.get(p.uid);
    if (!fight || fight.closed || fight.id !== fid) return no(NO.noFight);
    const seat = fight.seats.findIndex((s) => s.uid === p.uid);
    if (fight.seats[seat].settled) return no(NO.noFight);
    if (fight.f.over || fight.f.turn !== seat) return no(NO.notTurn);
    const a = parseAction(raw);
    if (!a) return no(NO.badAction);
    fight.seats[seat].away = false;   // they are here
    const err = this.apply(fight, seat, a, BY.member);
    if (err) no(NO.refused, err);
  }

  /** A member's copy differs from ours (they say on which tick), or they ask for the whole fight again: they get it. */
  private resync(p: Peer, fid: unknown, tick: unknown) {
    const fight = this.fightOf.get(p.uid);
    if (!fight || fight.closed || fight.id !== fid) return;
    const seat = fight.seats.findIndex((s) => s.uid === p.uid);
    if (++fight.seats[seat].syncs > 5) return;   // a handful per fight is plenty: more is noise
    if (tick !== undefined) {
      const at = int(tick) ? tick : -1;
      this.desyncs.push({ fid: fight.id, seat, tick: at });
      if (this.desyncs.length > 50) this.desyncs.shift();
      console.log(JSON.stringify({ ev: 'desync', fid: fight.id, seat, tick: at }));
    }
    this.link.send(p.uid, this.startMsg(fight, seat));
  }

  /** Books the fight into one member's save and tells them. This is the only place a party fight pays anything. */
  private async settle(fight: PartyFight, seat: number) {
    const s = fight.seats[seat];
    if (s.settled) return;
    s.settled = true;
    const f = fight.f;
    const end: Record<string, unknown> = { t: 'pf-end', fid: fight.id, result: 'void', n: fight.n, ticks: f.hashes.length, h: f.hashes[f.hashes.length - 1] ?? 0 };
    try {
      const rep: FightReport = applyFight(s.save, f, seat);
      const { rev } = await this.store.replaceSave(s.uid, 'main', s.save);
      this.link.levelChanged(s.uid, s.save.level);
      end.result = rep.result; end.rep = rep; end.save = s.save; end.rev = rev;
    } catch (e) {
      console.log(JSON.stringify({ ev: 'party-fight-unsaved', fid: fight.id, seat, why: e instanceof Error ? e.message : 'error' }));
    }
    if (this.fightOf.get(s.uid) === fight) this.fightOf.delete(s.uid);
    this.link.send(s.uid, end);
  }

  private async finish(fight: PartyFight) {
    if (fight.closed) return;
    fight.closed = true;
    if (fight.timer) clearTimeout(fight.timer);
    console.log(JSON.stringify({ ev: 'party-fight-over', fid: fight.id, over: fight.f.over, ticks: fight.f.tick, actions: fight.n }));
    for (let i = 0; i < fight.seats.length; i++) await this.settle(fight, i);
    this.fights.delete(fight);
    for (const s of fight.seats) this.tellPartyOf(s.uid);
  }

  /** Something went wrong inside a fight: it ends without paying or costing anyone anything. */
  private abort(fight: PartyFight, why: string) {
    if (fight.closed) return;
    fight.closed = true;
    if (fight.timer) clearTimeout(fight.timer);
    this.fights.delete(fight);
    console.log(JSON.stringify({ ev: 'party-fight-aborted', fid: fight.id, why }));
    for (const s of fight.seats) {
      if (s.settled) continue;
      s.settled = true;
      if (this.fightOf.get(s.uid) === fight) this.fightOf.delete(s.uid);
      this.link.send(s.uid, { t: 'pf-end', fid: fight.id, result: 'void', n: fight.n, ticks: 0, h: 0 });
    }
    for (const s of fight.seats) this.tellPartyOf(s.uid);
  }
}
