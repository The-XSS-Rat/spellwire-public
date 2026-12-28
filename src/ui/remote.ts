// The hosted game's link to the server: who you are, your saves, the other members in the world, the spell library.
// In the offline single file none of this runs: `remote.hosted` is false and every function is a no-op.
import { stampTier } from '../core/game/tier.ts';
import type { Save } from '../core/game/save.ts';
import { INV, INV_TEXT, OFF_TEXT, NO_TEXT } from '../core/game/party.ts';

export interface Other { id: number; name: string; level: number; x: number; y: number; fx: number; fy: number; t0: number; gem: number; busy: number; say: number; sayAt: number }
export interface Me { id: string; callsign: string | null; staff: boolean; csrf: string; phrases: string[]; online: number; free: boolean; freeLevel: number; freeLessons: number; join: string | null; premium?: boolean }
export interface LibraryItem { id: number; by: string; name: string; type: string; element: number; src: string; words: string[]; stars: number; starred: boolean; mine: boolean }
export type SyncState = 'idle' | 'saving' | 'saved' | 'error' | 'conflict' | 'signedout';
export interface PartyMember { id: number; name: string; level: number; on: boolean; fight: boolean }
/** My party as the server tells it: who leads, which one I am, everyone in joining order. */
export interface PartyState { lead: number; me: number; list: PartyMember[] }
export type FightMsg = Record<string, unknown> & { t: string };

export const remote = {
  hosted: typeof document !== 'undefined' && !!document.querySelector('meta[name="spellwire-hosted"]'),
  me: null as Me | null,
  online: 0,
  myId: -1,
  others: new Map<number, Other>(),
  linked: false,
  sync: 'idle' as SyncState,
  mySay: -1,
  mySayAt: 0,
  party: null as PartyState | null,
  invite: null as { from: number; name: string; level: number; ms: number; at: number } | null,           // somebody invites me
  ask: null as { gid: number; from: number; spawn: number; ms: number; at: number } | null,              // my leader starts a fight: join?
  gather: null as { gid: number; n: number; ms: number; at: number } | null,                              // I lead and wait for the party
  joining: false,   // I said yes to a fight and wait for it to start
  hold: false,   // the server is keeping my main save (a party fight is being gathered or runs): nothing is sent until it ends
  fight: 0,      // the party fight the server says I am in
  onParty: () => {},
  onFight: (_m: FightMsg) => {},
  onChange: () => {},
  onNotice: (_text: string, _kind: 'info' | 'good' | 'bad') => {},
  /** The account's tier changed while the game is open: premium was paid for, or ended. */
  onTier: () => {},
  /** True once another Spellwire tab of this browser has said hello. */
  otherTab: false,
};

const revs: Record<string, number> = { main: 0, test: 0 };
const pending: Record<string, Save | null> = { main: null, test: null };
const timers: Record<string, number> = {};
let ws: WebSocket | null = null;
let retry = 1000;
let last = { x: -1, y: -1, busy: -1, gem: -2 };

const slotOf = (testing: boolean) => (testing ? 'test' : 'main');
/** Where this browser caches a save. On the server edition the key carries the member's id, so a shared computer never mixes people up. */
function setTier(free: boolean) {
  if (!remote.me || remote.me.free === free) return;
  remote.me.free = free;
  remote.onTier();
}

/** Asks the server again who this account is: coming back from the payment page, the answer may have changed. */
export async function refreshMe() {
  if (!remote.hosted || !remote.me) return;
  const me = await api('/api/me');
  if (me.status === 200) setTier(!!me.data.free);
}

/** Marks a save with this account's tier, wherever the game takes one up. Offline there are no tiers. */
export function tiered(save: Save): Save {
  if (remote.hosted && remote.me && !save.testing) stampTier(save, !!remote.me.free);
  return save;
}

export function cacheKey(testing: boolean): string {
  const base = testing ? 'spellwire.testsave.v1' : 'spellwire.save.v1';
  return remote.hosted && remote.me ? `${base}.${remote.me.id}` : base;
}

async function api(path: string, method = 'GET', body?: unknown, keepalive = false): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') { headers['content-type'] = 'application/json'; headers['x-csrf-token'] = remote.me?.csrf ?? ''; }
  try {
    const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', keepalive });
    let data: Record<string, unknown> = {};
    try { data = (await r.json()) as Record<string, unknown>; } catch { /* no body */ }
    if (r.status === 401 && remote.sync !== 'signedout') { remote.sync = 'signedout'; remote.onNotice('You are signed out. Reload the page to sign in again; nothing more is saved until then.', 'bad'); remote.onChange(); }
    return { status: r.status, data };
  } catch { return { status: 0, data: {} }; }
}

/**
 * Tabs of this browser say hello to each other. Two tabs on one account each save over the other, and the server then
 * stops the older one; saying so up front is kinder than a save that quietly stops. Nothing leaves the browser.
 */
export function watchOtherTabs() {
  if (!remote.hosted || typeof BroadcastChannel === 'undefined') return;
  const ch = new BroadcastChannel('spellwire-tabs');
  const id = Math.random().toString(36).slice(2);
  const warn = () => {
    if (remote.otherTab) return;
    remote.otherTab = true;
    remote.onNotice('Spellwire is also open in another tab or window. Only one of them can save your game — close the other one.', 'bad');
    remote.onChange();
  };
  ch.onmessage = (e: MessageEvent) => {
    const m = e.data as { t?: string; id?: string };
    if (!m || m.id === id) return;
    if (m.t === 'hello') { ch.postMessage({ t: 'here', id }); warn(); }
    else if (m.t === 'here') warn();
  };
  ch.postMessage({ t: 'hello', id });
}

/** Asks the server who we are and fetches our saves into this browser's cache. The server's copy always wins. */
export async function initRemote(): Promise<'ok' | 'signedout' | 'offline'> {
  if (!remote.hosted) return 'ok';
  const me = await api('/api/me');
  if (me.status === 401) return 'signedout';
  if (me.status !== 200) return 'offline';
  remote.me = me.data as unknown as Me;
  remote.online = remote.me.online;
  for (const slot of remote.me.staff ? ['main', 'test'] : ['main']) {
    const r = await api(`/api/save?slot=${slot}`);
    const key = cacheKey(slot === 'test');
    try {
      if (r.status === 200 && r.data.save) { revs[slot] = Number(r.data.rev) || 0; localStorage.setItem(key, JSON.stringify(r.data.save)); }
      else if (r.status === 200) { revs[slot] = 0; localStorage.removeItem(key); }
    } catch { /* storage blocked: the game still plays from memory */ }
  }
  return 'ok';
}

const busy: Record<string, Promise<void> | null> = { main: null, test: null };
/** Sends the waiting save of a slot. One at a time per slot: each builds on the revision the one before it got back. */
function push(slot: string, keepalive = false): Promise<void> {
  const p: Promise<void> = (busy[slot] ?? Promise.resolve()).then(() => pushNow(slot, keepalive));
  busy[slot] = p;
  void p.then(() => { if (busy[slot] === p) busy[slot] = null; });
  return p;
}

async function pushNow(slot: string, keepalive: boolean) {
  const save = pending[slot];
  if (!save || remote.sync === 'conflict' || remote.sync === 'signedout' || (slot === 'main' && remote.hold)) return;
  pending[slot] = null;
  remote.sync = 'saving'; remote.onChange();
  const r = await api(`/api/save?slot=${slot}`, 'PUT', { rev: revs[slot], save }, keepalive);
  if (r.status === 200) { revs[slot] = Number(r.data.rev) || revs[slot] + 1; remote.sync = pending[slot] ? 'saving' : 'saved'; }
  else if (r.status === 409) { remote.sync = 'conflict'; remote.onNotice(remote.otherTab ? 'Your game was saved from your other Spellwire tab, so this one stopped saving. Close one tab and reload the other.' : 'This game was saved from another tab or device since you opened it, so this one stopped saving. Reload to continue from the newest save.', 'bad'); }
  else if (r.status === 403 && r.data.limit) { remote.sync = 'error'; remote.onNotice(String(r.data.why ?? 'That is past the free game.'), 'bad'); }   // not sent again: the answer would be the same
  else if (r.status !== 401) { remote.sync = 'error'; pending[slot] = pending[slot] ?? save; timers[slot] = window.setTimeout(() => push(slot), 8000); }
  remote.onChange();
}

/** Called on every local save: the server copy follows a moment later. */
export function queueSave(save: Save) {
  if (!remote.hosted || !remote.me) return;
  const slot = slotOf(save.testing);
  pending[slot] = save;
  // "saved" must mean the server has it: from the moment something is waiting, say "saving"
  if (remote.sync !== 'conflict' && remote.sync !== 'signedout' && remote.sync !== 'saving') { remote.sync = 'saving'; remote.onChange(); }
  window.clearTimeout(timers[slot]);
  if (slot === 'main' && remote.hold) return;   // it goes when the server gives the save back
  timers[slot] = window.setTimeout(() => push(slot), 1500);
}
export function flushSaves() { for (const slot of ['main', 'test']) if (pending[slot]) { window.clearTimeout(timers[slot]); void push(slot, true); } }

/** Sends the main save now and waits for the answer. True when the server has everything this browser has. */
export async function flushNow(): Promise<boolean> {
  if (!remote.hosted || !remote.me) return false;
  window.clearTimeout(timers.main);
  const sent = (async () => { if (busy.main) await busy.main; if (pending.main) await push('main'); })();
  // a server that does not answer must not leave the game standing still: after 5 seconds it counts as not sent
  await Promise.race([sent, new Promise<void>((r) => { window.setTimeout(r, 5000); })]);
  return !pending.main && !busy.main && (remote.sync === 'saved' || remote.sync === 'idle');
}

/** The server wrote the main save itself (a party fight ended): from now on this browser builds on that revision. */
export function adoptSave(rev: number) {
  revs.main = rev;
  pending.main = null;
  window.clearTimeout(timers.main);
  remote.hold = false;
  if (remote.sync !== 'signedout' && remote.sync !== 'conflict') remote.sync = 'saved';
  remote.onChange();
}

/** The save is ours again without the server having changed it: whatever waited is sent now. */
export function releaseHold() {
  if (!remote.hold) return;
  remote.hold = false;
  if (pending.main) { window.clearTimeout(timers.main); timers.main = window.setTimeout(() => push('main'), 300); }
}

/** Reads the main save from the server again (a party fight ended while this browser was away). */
export async function refetchSave(): Promise<Save | null> {
  const r = await api('/api/save?slot=main');
  if (r.status !== 200 || !r.data.save) return null;
  adoptSave(Number(r.data.rev) || 0);
  return r.data.save as Save;
}

export async function setCallsign(name: string): Promise<string | null> {
  const r = await api('/api/callsign', 'POST', { callsign: name });
  if (r.status === 200 && remote.me) { remote.me.callsign = String(r.data.callsign); return null; }
  return typeof r.data.why === 'string' ? r.data.why : 'That did not work. Try again.';
}

export async function signOut() {
  flushSaves();
  const r = await api('/auth/logout', 'POST', {});
  window.location.href = typeof r.data.url === 'string' ? r.data.url : '/';
}

// --- the spell library ---------------------------------------------------------------------------
export interface Hiscores { rows: { rank: number; callsign: string; total: number; level: number; you: boolean }[]; you: { rank: number; total: number } | null; players: number }
export async function hiscores(): Promise<Hiscores | null> {
  const r = await api('/api/hiscores');
  return r.status === 200 ? (r.data as unknown as Hiscores) : null;
}

export async function libraryList(): Promise<LibraryItem[]> {
  const r = await api('/api/library');
  return r.status === 200 && Array.isArray(r.data.list) ? (r.data.list as LibraryItem[]) : [];
}
export async function libraryDo(action: 'publish' | 'star' | 'remove', body: Record<string, unknown>): Promise<{ ok: boolean; why: string }> {
  const r = await api('/api/library', 'POST', { do: action, ...body });
  return { ok: r.status === 200, why: typeof r.data.why === 'string' ? r.data.why : '' };
}

// --- the live world --------------------------------------------------------------------------------
function send(msg: Record<string, unknown>) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

export function sendPos(x: number, y: number) { if (x !== last.x || y !== last.y) { last.x = x; last.y = y; send({ t: 'pos', x, y }); } }
export function sendBusy(v: number) { if (v !== last.busy) { last.busy = v; send({ t: 'busy', v }); } }
export function sendGem(g: number) { if (g !== last.gem) { last.gem = g; send({ t: 'gem', g }); } }
export function say(k: number) { remote.mySay = k; remote.mySayAt = performance.now(); send({ t: 'say', k }); remote.onChange(); }

// --- parties: invitations and fights are numbers only, like everything members send each other ---------
export const amLeader = () => !!remote.party && remote.party.lead === remote.party.me;
export const inParty = (id: number) => !!remote.party && remote.party.list.some((m) => m.id === id);
export function invite(id: number) { send({ t: 'inv', id }); }
export function answerInvite(yes: boolean) {
  const inv = remote.invite;
  if (!inv) return;
  remote.invite = null;
  send({ t: 'inv-ans', from: inv.from, ok: yes ? 1 : 0 });
  remote.onParty();
}
export function leaveParty() { send({ t: 'leave' }); }

/** The leader bumped a pack with party members close by. False when the save could not be sent first: the server builds the fight from it. */
export async function startPartyFight(spawn: number): Promise<boolean> {
  if (!remote.linked || !(await flushNow())) return false;
  remote.hold = true;
  remote.gather = { gid: 0, n: 0, ms: 3000, at: performance.now() };
  send({ t: 'pf-start', spawn });
  remote.onParty();
  return true;
}
export async function answerJoin(yes: boolean) {
  const ask = remote.ask;
  if (!ask) return;
  remote.ask = null;
  remote.onParty();
  if (yes && !(await flushNow())) { yes = false; remote.onNotice('Your game is not saved to the server right now, so you cannot join this fight.', 'bad'); }
  if (yes) { remote.hold = true; remote.joining = true; }
  send({ t: 'pf-join', gid: ask.gid, ok: yes ? 1 : 0 });
  remote.onParty();
}
export function sendAct(fid: number, a: unknown) { send({ t: 'pf-act', fid, a }); }
export function reportDesync(fid: number, tick: number) { send({ t: 'pf-desync', fid, tick }); }
export function askSync(fid: number) { send({ t: 'pf-sync', fid }); }

export function connectWorld() {
  if (!remote.hosted || !remote.me || !remote.me.callsign || ws) return;
  const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws = sock;
  sock.onopen = () => {
    remote.linked = true; retry = 1000;
    const again = { ...last };
    last = { x: -1, y: -1, busy: -1, gem: -2 };
    if (again.x >= 0) sendPos(again.x, again.y);
    if (again.busy >= 0) sendBusy(again.busy);
    if (again.gem > -2) sendGem(again.gem);
    remote.onChange();
  };
  sock.onmessage = (ev) => {
    let m: Record<string, unknown>;
    try { m = JSON.parse(String(ev.data)); } catch { return; }
    const now = performance.now();
    const put = (p: { id: number; n: string; l: number; x: number; y: number; g: number; b: number }) => {
      const old = remote.others.get(p.id);
      remote.others.set(p.id, { id: p.id, name: p.n, level: p.l, x: p.x, y: p.y, fx: old?.x ?? p.x, fy: old?.y ?? p.y, t0: now, gem: p.g, busy: p.b, say: old?.say ?? -1, sayAt: old?.sayAt ?? 0 });
    };
    if (m.t === 'you') {
      remote.myId = Number(m.id);
      remote.others.clear();
      for (const p of (m.list as never[]) ?? []) put(p);
      remote.fight = Number(m.fight) || 0;
      remote.onFight({ t: 'you', fight: remote.fight });
    } else if (m.t === 'party') {
      const list = ((m.list as { id: number; n: string; l: number; on: number; f: number }[]) ?? []).map((e) => ({ id: e.id, name: e.n, level: e.l, on: e.on === 1, fight: e.f === 1 }));
      remote.party = list.length > 1 ? { lead: Number(m.lead), me: Number(m.me), list } : null;
      remote.onParty();
      return;
    } else if (m.t === 'inv') {
      remote.invite = { from: Number(m.from), name: String(m.n), level: Number(m.l), ms: Number(m.ms) || 20000, at: now };
      remote.onParty();
      return;
    } else if (m.t === 'inv-end') { remote.invite = null; remote.onParty(); return; }
    else if (m.t === 'inv-res') {
      const r = Number(m.r), who = remote.others.get(Number(m.id))?.name ?? 'That member';
      remote.onNotice(`${who} ${INV_TEXT[r] ?? 'could not be invited.'}`, r === INV.accepted ? 'good' : r === INV.sent ? 'info' : 'bad');
      return;
    } else if (m.t === 'pf-ask') {
      remote.ask = { gid: Number(m.gid), from: Number(m.from), spawn: Number(m.spawn), ms: Number(m.ms) || 3000, at: now };
      void flushNow();   // so that saying yes costs no time: the server builds the fight from the stored save
      remote.onParty();
      return;
    } else if (m.t === 'pf-wait') {
      remote.gather = { gid: Number(m.gid), n: Number(m.n), ms: Number(m.ms) || 3000, at: now };
      remote.onParty();
      return;
    } else if (m.t === 'pf-off') {
      remote.ask = null; remote.gather = null; remote.joining = false;
      releaseHold();
      remote.onNotice(OFF_TEXT[Number(m.r)] ?? 'The party fight did not start.', 'bad');
      remote.onFight(m as FightMsg);
      remote.onParty();
      return;
    } else if (m.t === 'pf' || m.t === 'pa' || m.t === 'pf-no' || m.t === 'pf-end') {
      if (m.t === 'pf') { remote.ask = null; remote.gather = null; remote.joining = false; remote.fight = Number(m.fid); remote.onParty(); }
      if (m.t === 'pf-no' && Number(m.fid) === 0) { remote.gather = null; releaseHold(); remote.onNotice(NO_TEXT[Number(m.r)] ?? 'The party fight did not start.', 'bad'); remote.onParty(); }
      if (m.t === 'pf-end') remote.fight = 0;
      remote.onFight(m as FightMsg);
      return;
    } else if (m.t === 'tier') { setTier(!!m.free); return; }
    else if (m.t === 'in') put(m.p as never);
    else if (m.t === 'out') remote.others.delete(Number(m.id));
    else if (m.t === 'mv') {
      for (const [id, x, y] of m.list as number[][]) {
        const o = remote.others.get(id);
        if (o) { o.fx = o.x; o.fy = o.y; o.x = x; o.y = y; o.t0 = now; }
      }
      return; // positions change every tick: no need to redraw the panels
    } else if (m.t === 'say') {
      const o = remote.others.get(Number(m.id));
      if (o) { o.say = Number(m.k); o.sayAt = now; }
      return;
    } else if (m.t === 'busy') { const o = remote.others.get(Number(m.id)); if (o) o.busy = Number(m.v); return; }
    else if (m.t === 'gem') { const o = remote.others.get(Number(m.id)); if (o) o.gem = Number(m.g); return; }
    else if (m.t === 'bye') { remote.onNotice(String(m.why ?? 'Disconnected.'), 'bad'); retry = -1; }
    remote.online = remote.others.size + 1;
    remote.onChange();
  };
  sock.onclose = () => {
    if (ws === sock) ws = null;
    remote.linked = false; remote.others.clear(); remote.onChange();
    // the server tells us our party again when we are back; an open question does not survive the connection
    remote.party = null; remote.invite = null; remote.ask = null; remote.gather = null; remote.joining = false;
    if (!remote.fight) releaseHold();   // a fight that was only being gathered is off: the save is ours again
    remote.onFight({ t: 'down' });
    remote.onParty();
    if (retry < 0 || remote.sync === 'signedout') return;   // replaced by another tab, or signed out: do not fight over the seat
    window.setTimeout(connectWorld, retry);
    retry = Math.min(15000, retry * 2);
  };
}
