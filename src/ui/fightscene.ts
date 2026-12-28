// The fight screen. The engine decides everything; this file only replays its events as animation and collects the player's choices.
// A fight alone runs here in the browser. A party fight runs on the server: this browser sends its choice, waits for the
// server to accept it, replays every accepted action on its own copy of the engine and compares hashes (lockstep).
import { app, S, persist } from './app.ts';
import { TW, TH, C, iso, uniso, rgba, diamond, drawMonster, drawPlayer, drawSigil, label, bar, glow, noGlow, sigilCanvas, EL_COLORS, MON_COLORS, NEUTRAL } from './gfx.ts';
import { view } from './zoom.ts';
import { createFight, act, legalMoves, targetsFrom, beamTiles, rangeOf, verifyReplay, seatsOf, firstHashDiff, ARENA_W, ARENA_H, MAX_MANA, RULES_VERSION, staffManaNeed, cheb } from '../core/combat/engine.ts';
import type { Fight, Ev, Action, FightSetup, Seat } from '../core/combat/engine.ts';
import { MONSTERS, COLOR_RULES } from '../core/combat/monsters.ts';
import { ELEMENTS, STATUSES, COLORS, MULTI_TYPES } from '../core/lang/words.ts';
import { FIZZLE_TEXT } from '../core/lang/vm.ts';
import type { Fizzle } from '../core/lang/vm.ts';
import { fightSetup, applyFight } from '../core/game/progress.ts';
import type { FightReport } from '../core/game/progress.ts';
import type { Save } from '../core/game/save.ts';
import { NO_TEXT, BY } from '../core/game/party.ts';
import { remote, sendAct, reportDesync, askSync, adoptSave, releaseHold, refetchSave, tiered } from './remote.ts';
import { FREE_LEVEL } from '../core/game/tier.ts';
import { RUNE_TYPES } from '../core/lang/words.ts';
import { SKILL_NAMES, TIER2_LEVEL, TIER3_LEVEL } from '../core/game/skills.ts';
import type { FightMsg } from './remote.ts';
import type { Spawn } from '../core/game/world.ts';
import { hex } from '../core/rng.ts';
import { build } from '../core/lang/compiler.ts';
import { h, $, clear, toast, openPanel, closePanel, panelOpen, button, more } from './dom.ts';
import { refreshGem, ws } from './worldscene.ts';

const SPEEDS = [1, 1.9, 3.4];
const SPEED_NAMES = ['normal', 'fast', 'faster'];
const TICK_MS = 100; // the speed bars count down about 10 ticks a second
const STATUS_COL = [EL_COLORS[0], EL_COLORS[1], EL_COLORS[2], EL_COLORS[3], EL_COLORS[4], EL_COLORS[5]];
const STATUS_LETTER = ['B', 'F', 'S', 'P', 'L', 'W'];
const ALLY_TINT = '#8dffb0';   // party members are drawn in green, like other members in the world; you stay cyan
const ECHO_MS = 6000;          // a choice the server has not answered for this long: ask for the whole fight again

/** What the server sent when a party fight ended for this member. */
interface NetEnd { result: string; rep?: FightReport; save?: Save; rev?: number; ticks: number; h: number }
/** A party fight as this browser follows it. */
interface Net {
  fid: number;
  n: number;            // number of the last accepted action applied here
  sent: number;         // when my choice went to the server (0 = nothing is on its way)
  away: number[];       // per seat: 0 here, 1 silent (the caretaker stands in), 2 no connection
  end: NetEnd | null;
  bad: number;          // how often this copy fell out of step
  resynced: boolean;    // this copy was rebuilt from the server's log at least once
}

interface VU {
  id: number; side: number; name: string; shape: string; col: string; level: number; color: number;
  x: number; y: number; fx: number; fy: number; mt0: number; mdur: number;
  hp: number; maxhp: number; alive: boolean; gone: number; flash: number;
  st: number[]; bar: number; barMax: number;
  ward: number; // shield, flat defence
}
interface Fx { k: string; t0: number; dur: number; x0: number; y0: number; x1: number; y1: number; col: string; tiles?: { x: number; y: number }[] }
interface Float { text: string; x: number; y: number; t0: number; col: string; size: number; rise: number }
type Sel = { k: 'rune'; slot: number } | { k: 'staff' } | null;

export const fs = {
  f: null as Fight | null,
  spawn: null as Spawn | null,
  vis: [] as VU[],
  qi: 0,
  busyUntil: 0,
  tick: null as { n: number; t0: number; dur: number } | null,
  mana: MAX_MANA,
  sel: null as Sel,
  move: null as { x: number; y: number } | null,
  hover: null as { x: number; y: number } | null,
  fx: [] as Fx[],
  floats: [] as Float[],
  fields: [] as { x: number; y: number; el: number }[],
  ended: '' as string,
  reported: false,
  fleeArmed: 0,
  scale: 1, ox: 0, oy: 0, w: 0, h: 0,
  rows: new Map<number, { row: HTMLElement; fill: HTMLElement; state: HTMLElement; hp: HTMLElement }>(),
  beltKey: '',
  casts: 0,
  actor: -1,       // who cast last: hits after a cast are theirs
  tipped: false,   // the "it resists that" tip, once per fight
  staffEl: -1,
  me: 0,                       // my seat: 0 in a fight alone
  names: [] as string[],       // callsigns by seat, in a party fight
  gems: [] as string[],        // staff colour by seat
  net: null as Net | null,     // set while the fight on screen is a party fight
};
let waiting: FightMsg | null = null;   // a party fight that arrived before the game was on screen

const speed = () => SPEEDS[S().animSpeed] ?? 1;
const nowMs = () => app.now * 1000;

export function startFight(spawn: Spawn) {
  openFight(createFight(fightSetup(S(), spawn.group)), spawn, 0, [], null, false);
}

/**
 * Puts a fight on screen. `snap` shows it as it stands now (coming back into a party fight) instead of from the first tick.
 */
function openFight(f: Fight, spawn: Spawn | null, me: number, names: string[], net: Net | null, snap: boolean) {
  const setup = f.setup;
  const seats = seatsOf(setup);
  fs.f = f; fs.spawn = spawn; fs.me = me; fs.names = names; fs.net = net;
  fs.gems = f.seats.map((seat) => { const el = build(seat.setup.staffSrc).info?.element ?? -1; return el >= 0 ? EL_COLORS[el] : NEUTRAL; });
  fs.vis = f.units.map((u) => {
    if (u.kind === 'familiar') return familiarView(u.id, u.x, u.y, u.famEl ?? -1, u.maxhp, u.level, u.owner ?? -1, u);
    const k = u.side === 1 ? MONSTERS[u.kind] : null;
    const at = snap ? u : u.side === 0 ? seats[u.id] : setup.monsters[u.id - seats.length];
    return {
      id: u.id, side: u.side, name: k ? k.name : u.id === me ? 'You' : names[u.id] ?? 'Ally', shape: k ? k.shape : 'player',
      col: k ? MON_COLORS[u.color] ?? NEUTRAL : u.id === me ? C.cyan : ALLY_TINT, level: u.level, color: u.color,
      x: at.x, y: at.y, fx: at.x, fy: at.y, mt0: -1e9, mdur: 1,
      hp: snap ? u.hp : u.maxhp, maxhp: u.maxhp, alive: snap ? u.alive : true, gone: 0, flash: -1e9,
      st: snap ? u.st.slice() : [0, 0, 0, 0, 0, 0], bar: snap ? u.bar : 0, barMax: snap ? Math.max(1, u.barMax) : 1,
      ward: snap ? u.ward ?? 0 : 0,
    };
  });
  fs.qi = snap ? f.events.length : 0;
  fs.busyUntil = nowMs() + 350; fs.tick = null; fs.mana = snap ? f.units[me].mana : MAX_MANA;
  fs.sel = null; fs.move = null; fs.hover = null; fs.fx = []; fs.floats = [];
  fs.fields = snap ? f.fields.map((z) => ({ x: z.x, y: z.y, el: z.el })) : [];
  fs.ended = snap && f.over ? f.over : ''; fs.reported = false; fs.fleeArmed = 0; fs.beltKey = ''; fs.casts = 0; fs.actor = -1; fs.tipped = false;
  fs.staffEl = build(f.seats[me].setup.staffSrc).info?.element ?? -1;
  app.mode = 'fight';
  buildHud();
  app.go.hud();
}

const seat = (): Seat => (fs.f as Fight).seats[fs.me];

// --- a party fight: the server's messages -------------------------------------------------------------

/** Everything the server says about a party fight arrives here. */
export function netFightMessage(m: FightMsg) {
  const net = fs.net;
  if (m.t === 'pf') { startNet(m); return; }
  if (m.t === 'you') {
    // back online: the fight we were watching is no longer running on the server
    if (net && !net.end && m.fight !== net.fid) void lostNet();
    else if (!net && !m.fight && remote.hold) void lostNet();   // it ended while this page was neither connected nor showing it
    return;
  }
  if (m.t === 'pf-end' && (!net || m.fid !== net.fid)) {
    // the server booked a fight this page was not showing: only a reload has the newest save
    if (remote.sync !== 'signedout') { remote.sync = 'conflict'; remote.onNotice('The server finished a party fight for you. Reload to continue from the newest save.', 'bad'); remote.onChange(); }
    return;
  }
  if (!net || !fs.f || m.fid !== net.fid) return;
  if (m.t === 'pa') applyNet(net, m);
  else if (m.t === 'pf-no') { net.sent = 0; fs.beltKey = ''; const why = typeof m.why === 'string' ? m.why : ''; toast(why ? why[0].toUpperCase() + why.slice(1) + '.' : NO_TEXT[Number(m.r)] ?? 'The server refused that move.', 'bad'); }
  else if (m.t === 'pf-end') {
    net.end = { result: String(m.result), rep: m.rep as FightReport | undefined, save: m.save as Save | undefined, rev: m.rev as number | undefined, ticks: Number(m.ticks), h: Number(m.h) };
    if (net.end.result === 'void') { leaveNet('The server called the party fight off. Nothing was gained and nothing was used up.'); releaseHold(); }
  }
}

/** A party fight that reached this page before a game was on screen starts as soon as the world is. */
export function resumeNetFight() {
  if (!waiting || !app.save || app.mode !== 'world') return;
  const m = waiting;
  waiting = null;
  startNet(m);
}

function startNet(m: FightMsg) {
  if (m.rules !== RULES_VERSION) { toast('This page is older than the server. Reload it to play party fights.', 'bad', 9000); return; }
  if (!app.save || app.mode === 'title') { waiting = m; return; }
  if (app.mode === 'fight' && fs.net?.fid !== m.fid) return;   // busy with another fight: the server plays this seat until its end
  const again = fs.net?.fid === m.fid;
  const acts = (m.acts as Action[]) ?? [], hs = (m.hs as number[]) ?? [];
  let f: Fight | null = null, diff = -1;
  try {
    f = createFight(m.setup as FightSetup);
    for (const a of acts) if (act(f, a) !== null) throw new Error('refused');
    diff = firstHashDiff(f.hashes, hs);
  } catch { f = null; }
  if (!f || diff !== -1) {
    // even built fresh from the server's own log this browser gets something else: it cannot follow this fight
    reportDesync(Number(m.fid), diff + 1);
    leaveNet(`Your game and the server disagree about this fight${diff >= 0 ? ` (tick ${diff + 1})` : ''}. The server plays on for you and saves your result. Reload the page.`);
    return;
  }
  if (panelOpen()) closePanel(true);
  remote.hold = true;
  const net: Net = { fid: Number(m.fid), n: Number(m.n) || 0, sent: 0, away: (m.away as number[]) ?? [], end: null, bad: again && fs.net ? fs.net.bad : 0, resynced: again };
  const spawn = app.world.spawns.find((sp) => sp.id === m.spawn) ?? null;
  openFight(f, spawn, Number(m.seat), (m.names as string[]) ?? [], net, again || acts.length > 0);
}

/** One action the server accepted: replay it here and compare every tick's hash with the server's. */
function applyNet(net: Net, m: FightMsg) {
  const f = fs.f as Fight;
  const n = Number(m.n);
  if (n <= net.n) return;                                   // already applied (the fight was sent again meanwhile)
  if (n !== net.n + 1) { askSync(net.fid); return; }        // one is missing: ask for the whole fight
  const before = f.hashes.length;
  let err: string | null;
  try { err = act(f, m.a as Action, Number(m.seat)); } catch { err = 'broke'; }
  net.n = n;
  net.away = (m.away as number[]) ?? net.away;
  const diff = err ? 0 : firstHashDiff(f.hashes.slice(before), (m.hs as number[]) ?? []);
  if (err || diff !== -1) {
    // out of step: say on which tick, and take the fight again from the server's log
    net.bad++;
    reportDesync(net.fid, before + diff + 1);
    if (net.bad > 2) leaveNet('Your game keeps falling out of step with the server. The server plays on for you and saves your result. Reload the page.');
    else toast(`Out of step with the server at tick ${before + diff + 1}. Catching up…`, 'bad');
    return;
  }
  if (Number(m.seat) === fs.me) {
    if (m.by === BY.timeout) toast('You did not choose in 45 seconds: your turn was waited. A caretaker takes your turns with the staff until you choose again.', 'bad', 7000);
    net.sent = 0;
    fs.move = null;
    if (fs.sel && fs.sel.k === 'rune' && seat().runes[fs.sel.slot].count <= 0) fs.sel = null;
  }
  fs.beltKey = '';
}

/** Stops showing a party fight that cannot be followed here. The server keeps the seat and books the result. */
function leaveNet(text: string) {
  toast(text, 'bad', 9000);
  fs.net = null; fs.f = null;
  $('fight-ui').hidden = true;
  if (panelOpen()) closePanel(true);
  app.go.toWorld();
}

/** The fight ended on the server while this browser had no connection: take the save the server wrote. */
async function lostNet() {
  if (!app.save) { releaseHold(); return; }
  fs.net = null; fs.f = null;
  $('fight-ui').hidden = true;
  const save = await refetchSave();
  if (save && app.save) { save.animSpeed = app.save.animSpeed; app.save = tiered(save); }
  else releaseHold();
  toast(save ? 'The party fight ended while you were away. Your game is as the server saved it.' : 'The party fight ended while you were away.', 'info', 7000);
  persist();
  refreshGem();
  app.go.toWorld();
}

function vu(id: number): VU | undefined { return fs.vis[id]; }
/** "an Ember Bat", "a Frost Slug". */
function withArticle(name: string): string { return (/^[aeiou]/i.test(name) ? 'an ' : 'a ') + name; }

/** Once a fight: the monster shrugged off your element — say what it is weak to, and which of your runes carries it. */
function resistTip(f: Fight, v: VU, el: number) {
  const rule = COLOR_RULES[v.color];
  if (!rule) return;
  fs.tipped = true;
  const weak = rule.weakEl;
  const runes = f.seats[fs.me]?.runes ?? [];
  const slot = runes.findIndex((r) => r.element === weak && r.count > 0 && r.prog);
  const tip = slot >= 0 ? `try ${runes[slot].name} (${slot + 1}), a ${ELEMENTS[weak]} rune` : `none of your runes is ${ELEMENTS[weak]} yet — make one at the Rune Forge`;
  toast(`${COLORS[v.color]} monsters resist ${ELEMENTS[el]} and are weak to ${ELEMENTS[weak]}: ${tip}.`, 'info', 6000);
}

/** What a familiar looks like: a wisp in its element's colour. `snap` is the unit as it stands now, when coming back into a fight. */
function familiarView(id: number, x: number, y: number, el: number, maxhp: number, level: number, owner: number, snap?: { hp: number; alive: boolean; st: number[]; bar: number; barMax: number }): VU {
  const col = el >= 0 ? EL_COLORS[el] : NEUTRAL;
  return {
    id, side: 0, name: owner === fs.me ? 'Your familiar' : 'Familiar', shape: 'wisp', col, level, color: -1,
    x, y, fx: x, fy: y, mt0: -1e9, mdur: 1,
    hp: snap ? snap.hp : maxhp, maxhp, alive: snap ? snap.alive : true, gone: 0, flash: -1e9,
    st: snap ? snap.st.slice() : [0, 0, 0, 0, 0, 0], bar: snap ? snap.bar : 0, barMax: snap ? Math.max(1, snap.barMax) : 1, ward: 0,
  };
}
function float(v: { x: number; y: number }, text: string, col: string, size = 13, rise = 0) {
  fs.floats.push({ text, x: v.x, y: v.y, t0: nowMs(), col, size, rise: rise + fs.floats.filter((q) => q.x === v.x && q.y === v.y && nowMs() - q.t0 < 250).length * 13 });
}

/** Applies one engine event to what is on screen. Returns how long to wait before the next one. */
function applyEvent(e: Ev): number {
  const f = fs.f as Fight;
  const v = e.id !== undefined ? vu(e.id) : undefined;
  switch (e.t) {
    case 'bar': if (v) { v.bar = e.n ?? 0; v.barMax = Math.max(1, e.n ?? 1); } return 0;
    case 'mana': if (e.id === undefined || e.id === fs.me) fs.mana = e.n ?? fs.mana; return 0;
    case 'ticks': { const n = e.n ?? 0; fs.tick = { n, t0: nowMs(), dur: (n * TICK_MS) / speed() }; return n * TICK_MS; }
    case 'ready': return 0;
    case 'move': case 'shove': {
      if (!v) return 0;
      const d = Math.max(1, cheb(v.x, v.y, e.x ?? v.x, e.y ?? v.y));
      v.fx = v.x; v.fy = v.y; v.x = e.x ?? v.x; v.y = e.y ?? v.y; v.mt0 = nowMs(); v.mdur = (150 * d) / speed();
      return 150 * d;
    }
    case 'cast': {
      if (!v) return 0;
      const ty = !e.s || e.s === 'familiar' ? 'bolt' : e.s;
      const col = e.el !== undefined && e.el >= 0 ? EL_COLORS[e.el] : NEUTRAL;
      const d = cheb(v.x, v.y, e.x ?? v.x, e.y ?? v.y);
      const dur = ty === 'strike' ? 210 : ty === 'beam' ? 340 : ty === 'burst' ? 380 : ty === 'field' ? 420 : ty === 'curse' ? 400 : ty === 'bind' ? 430 : 200 + d * 28;
      const tiles = ty === 'beam' ? beamTiles(v.x, v.y, e.x ?? v.x, e.y ?? v.y, rangeOf(f, f.units[v.id], 'beam')) : undefined;
      fs.fx.push({ k: ty, t0: nowMs(), dur: dur / speed(), x0: v.x, y0: v.y, x1: e.x ?? v.x, y1: e.y ?? v.y, col, tiles });
      if (v.shape === 'player') fs.casts++;
      fs.actor = v.id;
      float(v, ty.toUpperCase(), rgba(col, 0.9), 10, 16);
      return dur;
    }
    case 'fizzle': {
      if (!v) return 0;
      float(v, 'FIZZLE', C.magenta, 15);
      float(v, FIZZLE_TEXT[(e.s ?? 'budget') as Fizzle] ?? '', C.mute, 10);
      fs.fx.push({ k: 'fizzle', t0: nowMs(), dur: 420 / speed(), x0: v.x, y0: v.y, x1: v.x, y1: v.y, col: C.magenta });
      return 460;
    }
    case 'hit': {
      if (!v) return 0;
      v.hp = e.hp ?? v.hp; v.flash = nowMs();
      const col = e.el !== undefined && e.el >= 0 ? EL_COLORS[e.el] : C.white;
      const tag = e.tag ?? 0;
      float(v, `${e.dmg}${tag > 0 ? '!' : ''}`, col, tag > 0 ? 19 : tag < 0 ? 11 : 15);
      if (tag > 0 && e.s === 'spell') float(v, 'WEAK', C.amber, 9);
      if (tag < 0 && e.s === 'spell') float(v, 'RESIST', C.mute, 9);
      if (tag < 0 && e.s === 'spell' && fs.actor === fs.me && !fs.tipped && v.side === 1) resistTip(f, v, e.el ?? 0);
      return e.s === 'spell' ? 170 : 240;
    }
    case 'status': {
      if (!v || e.st === undefined) return 0;
      const had = v.st[e.st] > 0;
      v.st[e.st] = e.turns ?? 0;
      if ((e.turns ?? 0) > 0 && !had) { float(v, STATUSES[e.st], STATUS_COL[e.st], 10); return 140; }
      return 0;
    }
    case 'shield': {
      if (!v) return 0;
      const before = v.ward;
      v.ward = e.n ?? 0;
      if (v.ward > 0 && v.ward !== before) { float(v, `SHIELD ${v.ward}`, C.cyan, 11); return 200; }
      if (v.ward === 0 && before > 0) { float(v, 'SHIELD DOWN', C.mute, 10); return 160; }
      return 0;
    }
    case 'immune': if (v) float(v, 'IMMUNE', C.mute, 11); return 260;
    case 'skip': if (v) float(v, 'STUNNED — turn lost', EL_COLORS[2], 11); return 420;
    case 'miss': if (v) float(v, 'MISS', C.mute, 13); return 320;
    case 'die': if (v) { v.alive = false; v.gone = nowMs(); if (e.s === 'fade') float(v, 'FADES', C.mute, 10); } return 280;
    case 'summon': {
      if (!e.ok) { if (v) float(v, 'NO ROOM FOR A FAMILIAR', C.mute, 10); return 260; }
      const fam = familiarView(e.id ?? 0, e.x ?? 0, e.y ?? 0, e.el ?? -1, e.n ?? 1, f.units[e.id ?? 0]?.level ?? 1, e.list?.[0] ?? -1);
      fs.vis[fam.id] = fam;
      float(fam, 'FAMILIAR', fam.col, 12);
      buildHud();
      return 320;
    }
    case 'flee': if (v) { v.alive = false; v.gone = nowMs(); float(v, 'LEFT THE FIGHT', C.mute, 11); } return 320;
    case 'capture':
      if (!v) return 0;
      fs.fx.push({ k: 'bind', t0: nowMs(), dur: 420 / speed(), x0: v.x, y0: v.y, x1: v.x, y1: v.y, col: C.lime });
      if (e.ok) { v.alive = false; v.gone = nowMs(); float(v, 'CAPTURED', C.lime, 14); } else float(v, 'TOO STRONG — weaken it to 25%', C.mute, 10);
      return 440;
    case 'field':
      if (e.ok) fs.fields.push({ x: e.x ?? 0, y: e.y ?? 0, el: e.el ?? -1 });
      else { const i = fs.fields.findIndex((z) => z.x === e.x && z.y === e.y); if (i >= 0) fs.fields.splice(i, 1); }
      return 0;
    case 'end': fs.ended = e.s ?? 'flee'; return 520;
  }
  return 0;
}

function finishTick() {
  if (!fs.tick) return;
  for (const v of fs.vis) if (v.alive) v.bar -= fs.tick.n;
  fs.mana = Math.min(MAX_MANA, fs.mana + fs.tick.n);
  fs.tick = null;
}

export function inputReady(): boolean {
  const f = fs.f;
  if (!f || !f.awaiting || f.turn !== fs.me || f.over || fs.qi < f.events.length || nowMs() < fs.busyUntil || fs.ended || panelOpen()) return false;
  // in a party fight a choice is one message to the server: nothing more until it has answered, and nothing without a connection
  return !fs.net || (fs.net.sent === 0 && !fs.net.end && remote.linked);
}

export function updateFight() {
  const f = fs.f;
  if (!f) return;
  const now = nowMs();
  while (now >= fs.busyUntil && fs.qi < f.events.length) {
    finishTick();
    const d = applyEvent(f.events[fs.qi++]);
    if (d > 0) { fs.busyUntil = now + d / speed(); break; }
  }
  const net = fs.net;
  if (net && net.sent && now - net.sent > ECHO_MS) { net.sent = now; askSync(net.fid); }   // no answer to my choice: take the fight again
  if (now >= fs.busyUntil && fs.qi >= f.events.length) {
    finishTick();
    // I left a party fight that goes on without me: for me it is over as soon as the server has settled it
    if (net && net.end && !fs.ended && f.units[fs.me].fled) fs.ended = 'flee';
    if (fs.ended && !fs.reported && (!net || net.end)) { fs.reported = true; finish(); }
    else if (f.awaiting && f.turn === fs.me && fs.sel === null) pickDefault();
  }
  fs.fx = fs.fx.filter((x) => now - x.t0 < x.dur);
  fs.floats = fs.floats.filter((q) => now - q.t0 < 1100);
  syncHud();
}

function pickDefault() {
  const i = seat().runes.findIndex((r) => r.prog && r.count > 0);
  fs.sel = i >= 0 ? { k: 'rune', slot: i } : seat().staff ? { k: 'staff' } : null;
}

function selType(): string | null {
  if (!fs.sel) return null;
  return fs.sel.k === 'staff' ? 'staff' : seat().runes[fs.sel.slot]?.type ?? null;
}
function fromPos(): { x: number; y: number } {
  const pl = (fs.f as Fight).units[fs.me];
  return fs.move ?? { x: pl.x, y: pl.y };
}

function doAct(a: Action) {
  const f = fs.f as Fight;
  if (fs.net) {
    // a party fight: the choice goes to the server, and happens here when the server has accepted it
    if (!inputReady()) return;
    fs.net.sent = nowMs();
    fs.beltKey = '';
    sendAct(fs.net.fid, a);
    return;
  }
  const err = act(f, a);
  if (err) { toast(err[0].toUpperCase() + err.slice(1) + '.', 'bad'); return; }
  fs.move = null;
  fs.beltKey = '';
  if (fs.sel && fs.sel.k === 'rune' && f.runes[fs.sel.slot].count <= 0) fs.sel = null;
}

export function fightKey(e: KeyboardEvent): boolean {
  const f = fs.f;
  if (!f) return false;
  if (e.key === 'f' || e.key === 'F') { cycleSpeed(); return true; }
  if (!inputReady()) return e.key === ' ' || (e.key >= '0' && e.key <= '6');
  if (e.key >= '1' && e.key <= '6') {
    const slot = Number(e.key) - 1;
    const r = seat().runes[slot];
    if (!r || !r.prog) toast(`No rune in slot ${e.key}.`, 'bad');
    else if (r.count <= 0) toast('That stack is used up.', 'bad');
    else { fs.sel = { k: 'rune', slot }; fs.beltKey = ''; }
    return true;
  }
  if (e.key === '0') { if (seat().staff) { fs.sel = { k: 'staff' }; fs.beltKey = ''; } return true; }
  if (e.key === ' ') { doAct(fs.move ? { k: 'wait', mx: fs.move.x, my: fs.move.y } : { k: 'wait' }); return true; }
  if (e.key === 'Escape') { if (fs.move) { fs.move = null; return true; } return false; }
  return false;
}

function cycleSpeed() {
  const s = S();
  s.animSpeed = (s.animSpeed + 1) % SPEEDS.length;
  toast(`Speed: ${SPEED_NAMES[s.animSpeed]}`);
  fs.beltKey = '';
  persist();
}

function screenToTile(sx: number, sy: number): { x: number; y: number } {
  const t = uniso((sx - fs.ox) / fs.scale, (sy - fs.oy) / fs.scale);
  return { x: Math.round(t.x), y: Math.round(t.y) };
}
export function fightTileToScreen(x: number, y: number): { x: number; y: number } {
  const q = iso(x, y);
  return { x: q.x * fs.scale + fs.ox, y: q.y * fs.scale + fs.oy };
}
function unitUnder(sx: number, sy: number): VU | null {
  let best: VU | null = null;
  for (const v of fs.vis) {
    if (!v.alive || v.side === 0) continue;
    const q = iso(v.x, v.y);
    const x = q.x * fs.scale + fs.ox, y = q.y * fs.scale + fs.oy;
    if (Math.abs(sx - x) <= 22 * fs.scale && sy <= y + 8 * fs.scale && sy >= y - 56 * fs.scale) { if (!best || v.x + v.y > best.x + best.y) best = v; }
  }
  return best;
}

export function fightHover(sx: number, sy: number) {
  // the tile under the pointer wins when a monster stands on it; otherwise a monster's body does (bodies are taller than tiles)
  const tile = screenToTile(sx, sy);
  const onTile = fs.vis.some((v) => v.alive && v.side === 1 && v.x === tile.x && v.y === tile.y);
  let u = onTile ? null : unitUnder(sx, sy);
  // a lit move tile half-hidden behind a monster: the monster only wins when your selected spell can reach it
  const f = fs.f;
  if (u && f && inputReady() && legalMoves(f, fs.me).some((m) => m.x === tile.x && m.y === tile.y)) {
    const ty = selType(), from = fromPos();
    if (!ty || targetsFrom(f, f.units[fs.me], from.x, from.y, ty, u.x, u.y).length === 0) u = null;
  }
  const t = u ? { x: u.x, y: u.y } : tile;
  fs.hover = t.x >= 0 && t.y >= 0 && t.x < ARENA_W && t.y < ARENA_H ? t : null;
}

export function fightClick(sx: number, sy: number) {
  const f = fs.f;
  if (!f || !inputReady()) return;
  fightHover(sx, sy);
  const t = fs.hover;
  if (!t) return;
  const pl = f.units[fs.me];
  // a lit tile always means "step here" — even when a beam or burst could be aimed through it
  if (legalMoves(f, fs.me).some((m) => m.x === t.x && m.y === t.y)) { fs.move = fs.move && fs.move.x === t.x && fs.move.y === t.y ? null : t; fs.beltKey = ''; return; }
  const from = fromPos();
  const ty = selType();
  if (ty && fs.sel) {
    const targets = targetsFrom(f, pl, from.x, from.y, ty, t.x, t.y);
    if (targets.length > 0) {
      const mv = fs.move ? { mx: fs.move.x, my: fs.move.y } : {};
      doAct(fs.sel.k === 'staff' ? { k: 'staff', tx: t.x, ty: t.y, ...mv } : { k: 'rune', slot: fs.sel.slot, tx: t.x, ty: t.y, ...mv });
      return;
    }
  }
  if (t.x === pl.x && t.y === pl.y) { fs.move = null; return; }
  const foe = f.units.find((u) => u.alive && u.side === 1 && u.x === t.x && u.y === t.y);
  if (foe) toast(ty ? `Out of reach for that ${ty}. Move closer (click a lit tile first) or pick another rune.` : 'Pick a rune (1–6) or the staff (0) first.', 'bad');
}

// --- after the fight ---------------------------------------------------------------

function finish() {
  const f = fs.f as Fight;
  const net = fs.net;
  let rep: FightReport;
  let check: { ok: boolean; ticks: number; firstDiff: number };
  if (net && net.end) {
    // a party fight: the server ran it and has already booked it. Its save replaces ours; where we stand stays ours.
    const end = net.end;
    if (!end.rep || !end.save || end.rev === undefined) { leaveNet('The server could not save this party fight. Nothing was gained and nothing was used up.'); releaseHold(); return; }
    const mine = S();
    const next = end.save;
    next.x = mine.x; next.y = mine.y; next.animSpeed = mine.animSpeed; next.defeated = mine.defeated;
    app.save = tiered(next);
    adoptSave(end.rev);
    rep = end.rep;
    const own = verifyReplay(f);
    const same = f.hashes.length === end.ticks && (f.hashes[f.hashes.length - 1] ?? 0) === end.h;
    check = { ok: own.ok && same, ticks: own.ticks, firstDiff: own.ok ? (same ? -1 : f.hashes.length - 1) : own.firstDiff };
  } else {
    check = verifyReplay(f);
    rep = applyFight(S(), f);
  }
  const s = S();
  const stats = f.seats[fs.me].stats;
  if (rep.result === 'win' && fs.spawn && !s.defeated.includes(fs.spawn.id)) s.defeated.push(fs.spawn.id);
  if (rep.result === 'lose') { s.x = app.world.start.x; s.y = app.world.start.y; s.defeated = []; }
  persist();
  refreshGem();
  const title = rep.result === 'win' ? 'VICTORY' : rep.result === 'lose' ? 'DEFEATED' : 'ESCAPED';
  // on top: what you got. Folded under "Details": how it was counted, the numbers of the fight, the replay check.
  const lines: (HTMLElement | null)[] = [], fine: HTMLElement[] = [];
  const line = (cls: string, text: string) => lines.push(h('div', { class: 'rep-line ' + cls, text }));
  const detail = (cls: string, text: string) => fine.push(h('div', { class: 'rep-line ' + cls, text }));
  if (net) {
    const allies = fs.names.filter((_, i) => i !== fs.me);
    detail('mute', `Party fight${allies.length ? ' with ' + allies.join(', ') : ''}. The server ran it and saved your result.`);
  }
  if (rep.result === 'win') {
    if (net && !f.units[fs.me].alive) line('', 'You went down, and your party won it for you.');
    line('good', `+${rep.xp} xp   +${rep.hides} hide${rep.hides === 1 ? '' : 's'}${rep.empties ? `   +${rep.empties} empty rune${rep.empties === 1 ? '' : 's'}` : ''}`);
    for (const k of rep.firsts) line('', `First win over ${withArticle(MONSTERS[k].name)}: +1 empty rune, bonus xp.`);
    if (rep.xpPct !== undefined) detail('mute', rep.xpPct < 100 ? `Kill xp ×${rep.xpPct}%: monsters below your level.` : `Kill xp ×${rep.xpPct}%: monsters above your level.`);
    if (rep.best) {
      const b = rep.best, lead = MONSTERS[b.kind]?.name ?? b.kind;
      const who = b.count === 1 ? withArticle(lead) : b.same ? `${lead} ×${b.count}` : `a pack of ${b.count} led by ${withArticle(lead)}`;
      if (b.prev !== null && b.ticks < b.prev) line('gold', `Won in ${b.ticks} ticks — a new best against ${who} (was ${b.prev}).`);
      else detail('mute', b.prev === null ? `Won in ${b.ticks} ticks — your first time against ${who}.` : `Won in ${b.ticks} ticks — your best against ${who} is ${b.prev}.`);
    }
    if (rep.item) line('gold', `Found: ${rep.item.name} — ${rep.item.desc}. ${S().free ? 'Locked: members write its charm.' : 'Locked: write its charm (C).'}`);
    for (const lv of rep.levels) line('gold', `LEVEL ${lv}`);
    if (rep.limit) line('gold', `Free limit: level ${FREE_LEVEL}. Your xp is kept.`);
    for (const t of rep.mastered) line('gold', `★ Used in a real fight: ${t}. +30 xp.`);
  } else if (rep.result === 'lose') line('bad', 'You wake up in Haven. Used runes are gone; nothing else is lost.');
  else line('', net ? 'You left the fight. Used runes are gone.' : 'You slipped away. Used runes are gone.');
  // skills that rose: the first three by name, the rest counted. A rune type's levels 10 and 20 are where its damage steps up.
  for (const su of rep.skillUps.slice(0, 3)) {
    const step = (RUNE_TYPES as readonly string[]).includes(su.skill) && (su.level === TIER2_LEVEL || su.level === TIER3_LEVEL) ? ` · +${su.level === TIER2_LEVEL ? 25 : 50}% damage` : '';
    line('gold', `${SKILL_NAMES[su.skill]} level ${su.level}${step}`);
  }
  if (rep.skillUps.length > 3) line('gold', `+${rep.skillUps.length - 3} more skills up`);
  if (rep.reviewsDue > 0) line('gold', 'A short review is ready in the Academy (L).');
  detail('mute', `Runes used ${rep.runesUsed} · damage dealt ${stats.dealt} · taken ${stats.taken}${stats.fizzles ? ` · fizzles ${stats.fizzles}` : ''}`);
  const last = hex(f.hashes[f.hashes.length - 1] ?? 0);
  const replay = h('div', { class: 'rep-line ' + (check.ok ? 'replay-ok' : 'bad'), id: 'replay-line' },
    check.ok ? `Replay check ✓  ${check.ticks} ticks re-run from seed + ${net ? 'everyone\'s ' : ''}inputs, every state hash matched${net ? ' the server\'s' : ''} (last ${last})`
      : `REPLAY DIFFERS at tick ${check.firstDiff} — please tell Claude`);
  if (check.ok) fine.push(replay); else lines.push(replay);   // a replay that differs is never folded away
  lines.push(more('Details', fine));
  openPanel(title, [h('div', { class: 'report ' + rep.result }, lines), h('div', { class: 'row end' }, button('Continue', () => closePanel(), 'primary'))], {
    id: 'report',
    onClose: () => { fs.f = null; fs.net = null; $('fight-ui').hidden = true; app.go.toWorld(); },
  });
}

// --- the fight's panels (plain HTML over the canvas) -----------------------------------

function buildHud() {
  const f = fs.f as Fight;
  $('fight-ui').hidden = false;
  const order = $('order');
  clear(order);
  fs.rows.clear();
  order.appendChild(h('div', { class: 'cap', text: 'SPEED — bar empty = attack' }));
  for (const v of fs.vis) {
    const fill = h('div', { class: 'sb-fill' });
    const state = h('span', { class: 'sb-state', text: 'preparing' });
    const hp = h('div', { class: 'sb-hp' });
    const row = h('div', { class: 'sb-row' + (v.id === fs.me ? ' me' : v.side === 0 ? (v.shape === 'player' ? ' ally' : ' ally fam') : ''), 'data-id': v.id },
      h('div', { class: 'sb-name' }, h('i', { class: 'dot', style: `background:${v.col};box-shadow:0 0 8px ${v.col}` }), `${v.name}${v.side || fs.net ? ' L' + v.level : ''}`, state),
      h('div', { class: 'sb-bar' }, fill), h('div', { class: 'sb-hpbar' }, hp));
    order.appendChild(row);
    fs.rows.set(v.id, { row, fill, state, hp });
  }
  void f;
  $('fwait').hidden = true;
  syncHud();
}

function beltButton(key: string, type: string, element: number, name: string, sub: string, selected: boolean, disabled: boolean, onclick: () => void): HTMLElement {
  return h('button', { class: 'slot' + (selected ? ' sel' : '') + (disabled ? ' off' : ''), onclick, title: `${name} — ${type}`, 'data-key': key },
    h('span', { class: 'key', text: key }), sigilCanvas(type, element, 44, disabled), h('span', { class: 'slot-name', text: name }), h('span', { class: 'slot-sub', text: sub }));
}

function syncHud() {
  const f = fs.f;
  if (!f) return;
  const now = nowMs();
  const prog = fs.tick ? Math.min(1, (now - fs.tick.t0) / Math.max(1, fs.tick.dur)) * fs.tick.n : 0;
  for (const v of fs.vis) {
    const r = fs.rows.get(v.id);
    if (!r) continue;
    const left = Math.max(0, v.bar - (v.alive ? prog : 0));
    const frac = v.barMax > 1e6 ? 1 : Math.max(0, Math.min(1, left / v.barMax));
    r.fill.style.width = `${frac * 100}%`;
    const st = !v.alive ? 'out' : frac <= 0 ? 'attack' : frac < 0.25 ? 'soon' : 'prep';
    const away = v.alive && v.side === 0 && v.id !== fs.me ? fs.net?.away[v.id] ?? 0 : 0;
    const word = st === 'out' ? (f.units[v.id].captured ? 'captured' : f.units[v.id].fled ? 'left' : 'down')
      : away === 2 ? 'offline' : away === 1 ? 'away' : st === 'attack' ? (v.shape !== 'player' && v.side === 0 ? 'acting' : v.side === 0 && v.id !== fs.me ? 'choosing' : 'ATTACK!') : 'preparing';
    if (r.row.dataset.st !== st || r.row.dataset.word !== word) {
      r.row.dataset.st = st;
      r.row.dataset.word = word;
      r.state.textContent = word;
    }
    r.hp.style.width = `${Math.max(0, (v.hp / v.maxhp) * 100)}%`;
  }
  const me = fs.vis[fs.me];
  const mana = Math.min(MAX_MANA, fs.mana + prog);
  $('v-hp').style.width = `${(me.hp / me.maxhp) * 100}%`;
  $('v-hp-t').textContent = `HP ${me.hp} / ${me.maxhp}`;
  $('v-mana').style.width = `${mana}%`;
  $('v-mana-t').textContent = `MANA ${Math.floor(mana)} / ${MAX_MANA}`;

  const ready = inputReady();
  const mine = seat();
  const key = `${ready}|${JSON.stringify(fs.sel)}|${mine.runes.map((r) => r.count).join(',')}|${Math.floor(mana) >= staffManaNeed(mine.setup.staffTier)}|${S().animSpeed}|${fs.fleeArmed > now}|${!!fs.move}`;
  if (key !== fs.beltKey) {
    fs.beltKey = key;
    const belt = $('belt');
    clear(belt);
    const need = staffManaNeed(mine.setup.staffTier);
    const staffEl = mine.staff ? fs.staffEl : -1;
    belt.appendChild(beltButton('0', 'staff', staffEl, 'staff', `${need} mana`, !!fs.sel && fs.sel.k === 'staff', !mine.staff || Math.floor(mana) < need, () => { if (mine.staff) { fs.sel = { k: 'staff' }; fs.beltKey = ''; } }));
    mine.runes.forEach((r, i) => {
      belt.appendChild(beltButton(String(i + 1), r.type || 'bolt', r.element, r.name, `×${r.count}`, !!fs.sel && fs.sel.k === 'rune' && fs.sel.slot === i, r.count <= 0 || !r.prog,
        () => { if (r.count > 0 && r.prog) { fs.sel = { k: 'rune', slot: i }; fs.beltKey = ''; } }));
    });
    for (let i = mine.runes.length; i < 6; i++) belt.appendChild(h('div', { class: 'slot empty' }, h('span', { class: 'key', text: String(i + 1) }), h('span', { class: 'slot-sub', text: 'empty' })));
    belt.appendChild(h('div', { class: 'belt-actions' },
      button(fs.move ? 'Move + wait  [Space]' : 'Wait  [Space]', () => { if (inputReady()) doAct(fs.move ? { k: 'wait', mx: fs.move.x, my: fs.move.y } : { k: 'wait' }); }, 'small', !ready),
      button(fs.fleeArmed > now ? (fs.net ? 'Really leave?' : 'Really flee?') : fs.net ? 'Leave the fight' : 'Flee', () => {
        if (!inputReady()) return;
        if (fs.fleeArmed > nowMs()) doAct({ k: 'flee' }); else { fs.fleeArmed = nowMs() + 2500; fs.beltKey = ''; }
      }, 'small danger', !ready),
      button(`Speed: ${SPEED_NAMES[S().animSpeed]}  [F]`, cycleSpeed, 'small')));
  }
  if (fs.fleeArmed && fs.fleeArmed <= now) { fs.fleeArmed = 0; fs.beltKey = ''; }

  // the line that explains what you are about to do
  const info = $('finfo');
  let text = '';
  // a party fight: who everyone is waiting for, said in one clear place
  const net = fs.net;
  const drained = fs.qi >= f.events.length && now >= fs.busyUntil;
  let wait = '';
  if (net && !fs.ended && !f.over) {
    const mine2 = f.units[fs.me];
    if (!remote.linked) wait = 'Connection lost. Reconnecting — the fight goes on, and a caretaker takes your turns meanwhile.';
    else if (drained && f.awaiting && f.turn !== fs.me) {
      const who = fs.names[f.turn] ?? 'your ally', a = net.away[f.turn] ?? 0;
      wait = (a === 2 ? `${who} lost their connection: a caretaker takes their turn in a moment.` : a === 1 ? `${who} is away: a caretaker takes their turn in a moment.` : `Waiting for your ally: ${who} is choosing…`)
        + (mine2.fled ? '' : mine2.alive ? '' : '  You are down, and still share the win.');
    } else if (drained && f.awaiting && net.sent) wait = 'Sending your move…';
    else if (drained && !mine2.alive && !mine2.fled) wait = 'You are down. Your party fights on — you still share the win.';
  } else if (net && fs.ended && !net.end) wait = 'The server is saving the fight…';
  const fw = $('fwait');
  if (fw.textContent !== wait) fw.textContent = wait;
  if (fw.hidden !== (wait === '')) fw.hidden = wait === '';
  if (fs.ended) text = '';
  else if (!ready) text = f.awaiting ? '' : 'Enemies are acting…';
  else {
    const ty = selType();
    const hov = fs.hover ? fs.vis.find((v) => v.alive && v.side === 1 && v.x === fs.hover?.x && v.y === fs.hover?.y) : undefined;
    if (hov) {
      const rule = COLOR_RULES[hov.color];
      text = `${hov.name} L${hov.level} · ${hov.hp}/${hov.maxhp} hp` + (rule ? ` · ${COLORS[hov.color]}: weak to ${ELEMENTS[rule.weakEl]} and ${rule.weakType}, resists ${ELEMENTS[rule.resistEl]}` : '');
    } else text = `YOUR TURN — ${fs.move ? 'move set · ' : 'click a lit tile to move (up to 2) · '}${ty ? `click a target for your ${ty}` : 'pick a rune 1–6 or the staff 0'}`;
  }
  if (info.textContent !== text) info.textContent = text;
}

// --- drawing -------------------------------------------------------------------------

function unitPos(v: VU): { x: number; y: number } {
  const k = Math.min(1, (nowMs() - v.mt0) / Math.max(1, v.mdur));
  const e = k * k * (3 - 2 * k);
  return { x: v.fx + (v.x - v.fx) * e, y: v.fy + (v.y - v.fy) * e };
}

export function drawFight(ctx: CanvasRenderingContext2D, w: number, h2: number, dpr: number) {
  const f = fs.f;
  if (!f) return;
  const t = app.now, now = nowMs();
  const narrow = w < 820;
  const left = narrow ? 0 : 250, bottom = narrow ? 210 : 150, top = narrow ? 150 : 70;
  fs.w = w; fs.h = h2;
  const fit = Math.max(0.5, Math.min(1.9, Math.min((w - left - 20) / ((ARENA_W + ARENA_H) * (TW / 2) + 30), (h2 - top - bottom) / ((ARENA_W + ARENA_H) * (TH / 2) + 80))));
  fs.scale = fit * view.zoom;
  // zoomed in, the view slides from the arena's middle towards you, so you stay on screen
  const centre = iso((ARENA_W - 1) / 2, (ARENA_H - 1) / 2);
  const mine = fs.vis[fs.me];
  const k = Math.max(0, Math.min(1, view.zoom - 1));
  const mid = mine ? { x: centre.x + (iso(mine.x, mine.y).x - centre.x) * k, y: centre.y + (iso(mine.x, mine.y).y - centre.y) * k } : centre;
  fs.ox = left + (w - left) / 2 - mid.x * fs.scale;
  fs.oy = top + (h2 - top - bottom) / 2 + 26 * fs.scale - mid.y * fs.scale;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, w * dpr, h2 * dpr);
  const z = fs.scale * dpr;
  ctx.setTransform(z, 0, 0, z, fs.ox * dpr, fs.oy * dpr);

  // floor
  const tiles = new Path2D();
  for (let y = 0; y < ARENA_H; y++) for (let x = 0; x < ARENA_W; x++) {
    const q = iso(x, y);
    tiles.moveTo(q.x, q.y - TH / 2); tiles.lineTo(q.x + TW / 2, q.y); tiles.lineTo(q.x, q.y + TH / 2); tiles.lineTo(q.x - TW / 2, q.y); tiles.closePath();
  }
  ctx.fillStyle = '#0a1122'; ctx.fill(tiles);
  ctx.strokeStyle = rgba(C.cyan, 0.2); ctx.lineWidth = 1; ctx.stroke(tiles);
  const a = iso(-0.5, -0.5), b = iso(ARENA_W - 0.5, -0.5), c = iso(ARENA_W - 0.5, ARENA_H - 0.5), d = iso(-0.5, ARENA_H - 0.5);
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.closePath();
  glow(ctx, C.cyan, 14); ctx.strokeStyle = rgba(C.cyan, 0.55); ctx.lineWidth = 1.5; ctx.stroke(); noGlow(ctx);

  const paint = (x: number, y: number, col: string, fillA: number, strokeA: number, inset = 0.9) => {
    const q = iso(x, y);
    diamond(ctx, q.x, q.y, TW * inset, TH * inset);
    if (fillA > 0) { ctx.fillStyle = rgba(col, fillA); ctx.fill(); }
    if (strokeA > 0) { ctx.strokeStyle = rgba(col, strokeA); ctx.lineWidth = 1.4; ctx.stroke(); }
  };

  // standing fields
  for (const zf of fs.fields) {
    const col = zf.el >= 0 ? EL_COLORS[zf.el] : NEUTRAL;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = zf.x + dx, y = zf.y + dy;
      if (x < 0 || y < 0 || x >= ARENA_W || y >= ARENA_H) continue;
      paint(x, y, col, 0.1 + 0.07 * Math.sin(t * 5 + x + y), 0.5, 0.82);
    }
  }

  // what the player can do right now
  if (inputReady()) {
    const pl = f.units[fs.me];
    const from = fromPos();
    for (const m of legalMoves(f, fs.me)) paint(m.x, m.y, C.cyan, fs.move && fs.move.x === m.x && fs.move.y === m.y ? 0.35 : 0.07, 0.3);
    const ty = selType();
    if (ty) {
      const range = rangeOf(f, pl, ty);
      for (const u of f.units) {
        if (!u.alive || u.side === 0) continue;
        const ok = ty === 'beam' ? targetsFrom(f, pl, from.x, from.y, ty, u.x, u.y).includes(u.id) : cheb(from.x, from.y, u.x, u.y) <= range + (MULTI_TYPES.includes(ty) ? 1 : 0);
        if (ok) paint(u.x, u.y, C.magenta, 0.1, 0.75);
      }
      if (fs.hover) {
        const hv = fs.hover;
        const targets = targetsFrom(f, pl, from.x, from.y, ty, hv.x, hv.y);
        if (legalMoves(f, fs.me).some((m) => m.x === hv.x && m.y === hv.y)) paint(hv.x, hv.y, C.cyan, 0.2, 0.95);
        else if (targets.length > 0) {
          const area = ty === 'beam' ? beamTiles(from.x, from.y, hv.x, hv.y, range)
            : MULTI_TYPES.includes(ty) ? [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => ({ x: hv.x + dx, y: hv.y + dy }))).filter((q) => q.x >= 0 && q.y >= 0 && q.x < ARENA_W && q.y < ARENA_H)
              : [hv];
          glow(ctx, C.magenta, 10);
          for (const q of area) paint(q.x, q.y, C.magenta, 0.16, 0.95);
          noGlow(ctx);
        }
      }
    }
    if (fs.move) { const q = iso(fs.move.x, fs.move.y); drawPlayer(ctx, q.x, q.y, 1, t, fs.gems[fs.me] ?? ws.gem, false, 0.4); }
  }

  // units, back to front
  // on a tie in depth a player is drawn last, so a monster beside them never hides them
  const order = fs.vis.slice().sort((p, q) => { const pp = unitPos(p), qq = unitPos(q); return pp.x + pp.y - (qq.x + qq.y) || (p.shape === 'player' ? 1 : 0) - (q.shape === 'player' ? 1 : 0); });
  for (const v of order) {
    const fade = v.alive ? 1 : Math.max(0, 1 - (now - v.gone) / 320);
    if (fade <= 0) continue;
    const p = unitPos(v);
    const q = iso(p.x, p.y);
    const flash = now - v.flash < 110 ? 1 : 0;
    const moving = now - v.mt0 < v.mdur;
    if (v.shape === 'player') drawPlayer(ctx, q.x, q.y, 1, t + v.id, fs.gems[v.id] ?? ws.gem, moving, fade, flash, v.id === fs.me ? C.cyan : ALLY_TINT);
    else drawMonster(ctx, v.shape, v.col, q.x, q.y, 1, t + v.id, fade, flash);
    if (v.alive) {
      // in a party fight everyone on your side wears their callsign
      if (v.shape === 'player' && fs.net) label(ctx, v.name, q.x, q.y - 92, v.col, 10);
      bar(ctx, q.x - 17, q.y - 70, 34, 4, v.hp / v.maxhp, v.side === 0 ? C.lime : v.col);
      let sx = q.x - 17;
      for (let i = 0; i < 6; i++) if (v.st[i] > 0) {
        ctx.fillStyle = rgba(STATUS_COL[i], 0.9); ctx.fillRect(sx, q.y - 82, 9, 9);
        label(ctx, STATUS_LETTER[i], sx + 4.5, q.y - 77, '#05070d', 7, 'center', false);
        sx += 11;
      }
      if (v.ward > 0) {
        ctx.strokeStyle = rgba(C.cyan, 0.9); ctx.lineWidth = 1.5; ctx.strokeRect(sx + 0.5, q.y - 81.5, 8, 8);
        label(ctx, 'S', sx + 4.5, q.y - 77, C.cyan, 7, 'center', false);
      }
    }
  }

  // spell effects
  for (const x of fs.fx) {
    const k = Math.min(1, (now - x.t0) / x.dur);
    const p0 = iso(x.x0, x.y0), p1 = iso(x.x1, x.y1);
    ctx.save();
    ctx.lineCap = 'round';
    glow(ctx, x.col, 16);
    ctx.strokeStyle = x.col; ctx.fillStyle = x.col;
    if (x.k === 'strike') {
      ctx.lineWidth = 3.5; ctx.globalAlpha = 1 - k * 0.6;
      const r = 20;
      ctx.beginPath(); ctx.arc(p1.x, p1.y - 22, r, -2.4 + k * 2.6, -1.0 + k * 2.6); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(p1.x - 16 + k * 6, p1.y - 40 + k * 30); ctx.lineTo(p1.x + 14 - k * 4, p1.y - 6 - k * 6); ctx.stroke();
    } else if (x.k === 'beam') {
      const tl = x.tiles ?? [];
      const end = tl.length ? iso(tl[tl.length - 1].x, tl[tl.length - 1].y) : p1;
      ctx.globalAlpha = k < 0.25 ? k * 4 : 1 - (k - 0.25) / 0.75;
      ctx.lineWidth = 9 * (1 - k * 0.5);
      ctx.beginPath(); ctx.moveTo(p0.x + 14, p0.y - 46); ctx.lineTo(end.x, end.y - 22); ctx.stroke();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(p0.x + 14, p0.y - 46); ctx.lineTo(end.x, end.y - 22); ctx.stroke();
    } else if (x.k === 'burst') {
      ctx.globalAlpha = 1 - k;
      for (const m of [1, 0.6]) { diamond(ctx, p1.x, p1.y, TW * 3 * k * m, TH * 3 * k * m); ctx.lineWidth = 3; ctx.stroke(); }
      for (let i = 0; i < 8; i++) { const an = (i * Math.PI) / 4; ctx.beginPath(); ctx.moveTo(p1.x + Math.cos(an) * 20 * k, p1.y - 20 + Math.sin(an) * 12 * k); ctx.lineTo(p1.x + Math.cos(an) * 70 * k, p1.y - 20 + Math.sin(an) * 40 * k); ctx.lineWidth = 2; ctx.stroke(); }
    } else if (x.k === 'field') {
      ctx.globalAlpha = Math.sin(k * Math.PI);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const q = iso(x.x1 + dx, x.y1 + dy);
        diamond(ctx, q.x, q.y - 14 * (1 - k), TW * 0.85, TH * 0.85); ctx.lineWidth = 2; ctx.stroke();
      }
    } else if (x.k === 'curse') {
      ctx.globalAlpha = k < 0.8 ? 1 : (1 - k) * 5;
      drawSigil(ctx, 'curse', x.col, p1.x, p1.y - 96 + 66 * Math.min(1, k * 1.4), 30);
    } else if (x.k === 'bind') {
      ctx.globalAlpha = 1 - k * 0.5; ctx.lineWidth = 2.5;
      for (const m of [1, 0.65]) { ctx.beginPath(); ctx.ellipse(p1.x, p1.y - 22, 34 * (1 - k) * m + 8, 15 * (1 - k) * m + 4, 0, 0, Math.PI * 2); ctx.stroke(); }
    } else if (x.k === 'fizzle') {
      ctx.globalAlpha = 1 - k; ctx.lineWidth = 1.5;
      for (let i = 0; i < 7; i++) { const an = i * 0.9 + x.t0; ctx.beginPath(); ctx.moveTo(p0.x + Math.cos(an) * 6, p0.y - 34 + Math.sin(an) * 6); ctx.lineTo(p0.x + Math.cos(an) * (10 + 22 * k), p0.y - 34 + Math.sin(an) * (10 + 22 * k)); ctx.stroke(); }
    } else { // bolt, staff: a travelling orb with a tail
      const sx = p0.x + 14, sy = p0.y - 46, ex = p1.x, ey = p1.y - 24;
      const e = k * k * (3 - 2 * k);
      const x2 = sx + (ex - sx) * e, y2 = sy + (ey - sy) * e - Math.sin(e * Math.PI) * 14;
      const e0 = Math.max(0, e - 0.22);
      const x3 = sx + (ex - sx) * e0, y3 = sy + (ey - sy) * e0 - Math.sin(e0 * Math.PI) * 14;
      ctx.lineWidth = 4; ctx.globalAlpha = 0.8;
      ctx.beginPath(); ctx.moveTo(x3, y3); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.beginPath(); ctx.arc(x2, y2, x.k === 'staff' ? 4 : 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x2, y2, 2, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // numbers and words floating up
  for (const q of fs.floats) {
    const k = (now - q.t0) / 1100;
    const p = iso(q.x, q.y);
    ctx.globalAlpha = k < 0.7 ? 1 : (1 - k) / 0.3;
    label(ctx, q.text, p.x, p.y - 58 - q.rise - k * 30, q.col, q.size);
    ctx.globalAlpha = 1;
  }
  void h2;
}
