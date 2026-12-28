// The overworld: walk the isometric map, bump into monsters, buildings and chests.
import { app, S, persist } from './app.ts';
import { TW, TH, C, iso, uniso, rgba, diamond, block, drawMonster, drawPlayer, label, labelWidth, plateLabel, glow, noGlow, bubble, MON_COLORS, ZONE_COLORS, EL_COLORS, NEUTRAL } from './gfx.ts';
import { view } from './zoom.ts';
import { remote, sendPos, sendGem, startPartyFight, amLeader, inParty } from './remote.ts';
import type { Other } from './remote.ts';
import { openMember } from './online.ts';
import { PARTY_NEAR } from '../core/game/party.ts';

const OTHER_TINT = '#8dffb0';   // other members are drawn in green, you in cyan
const PARTY_TINT = '#ffd166';   // the members of your party in gold
const SAY_MS = 4500;
import { T_WALL, T_VOID, T_PLAZA, T_SHOP, T_FORGE, T_DUMMY, T_GATE, T_CHEST, T_ACADEMY, isWalkable, findPath, inVillage } from '../core/game/world.ts';
import type { Spawn } from '../core/game/world.ts';
import { MONSTERS, ZONES } from '../core/combat/monsters.ts';
import { build } from '../core/lang/compiler.ts';
import { toast, panelOpen } from './dom.ts';

export const STEP_MS = 200;     // 5 tiles a second
const ROAM_MS = 480;
const NOTICE = 2;               // a monster this close notices you and stands still

interface Roamer { spawn: Spawn; x: number; y: number; fx: number; fy: number; t0: number; next: number; alert: boolean }

export const ws = {
  px: 0, py: 0, fx: 0, fy: 0,
  moving: false, t0: 0,
  path: [] as { x: number; y: number }[],
  taps: [] as { dx: number; dy: number }[],   // key presses not walked yet: no tap is ever lost
  tapAt: 0,
  keys: new Set<string>(),
  roamers: [] as Roamer[],
  hover: null as { x: number; y: number } | null,
  zoom: 1, w: 0, h: 0,
  steps: 0,
  zone: 0,
  gem: C.amber,
  map: null as HTMLCanvasElement | null,
};

const W = () => app.world;
const tileAt = (x: number, y: number) => (x < 0 || y < 0 || x >= W().w || y >= W().h ? T_WALL : W().tiles[y * W().w + x]);
const zoneAt = (x: number, y: number) => (x < 0 || y < 0 || x >= W().w || y >= W().h ? 1 : W().zone[y * W().w + x]);
const roamerAt = (x: number, y: number) => ws.roamers.find((r) => r.x === x && r.y === y) ?? null;
const free = (x: number, y: number) => isWalkable(tileAt(x, y)) && !roamerAt(x, y);
const cheb = (ax: number, ay: number, bx: number, by: number) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));

export function enterWorld() {
  const s = S();
  if (s.x < 0) { s.x = W().start.x; s.y = W().start.y; }
  ws.px = ws.fx = s.x; ws.py = ws.fy = s.y;
  ws.moving = false; ws.path = []; ws.taps = []; ws.keys.clear();
  ws.zone = inVillage(ws.px, ws.py) ? 0 : zoneAt(ws.px, ws.py);
  refreshRoamers();
  refreshGem();
  sendPos(ws.px, ws.py);
  app.mode = 'world';
  app.go.hud();
}

export function refreshRoamers() {
  const s = S();
  ws.roamers = W().spawns.filter((sp) => !s.defeated.includes(sp.id))
    .map((sp) => ({ spawn: sp, x: sp.x, y: sp.y, fx: sp.x, fy: sp.y, t0: -1e9, next: app.now * 1000 + 600 + Math.random() * 2400, alert: false }));
}

export function refreshGem() {
  const b = build(S().staffSrc);
  ws.gem = b.info && b.info.element >= 0 ? EL_COLORS[b.info.element] : NEUTRAL;
  sendGem(b.info ? b.info.element : -1);
}

let soloUntil = 0;       // after the server refused a party fight, the next bump is a fight alone
let soloNoted = false;
let asking = false;      // the save is on its way to the server before a party fight is asked for

/** The server did not start the party fight (it says why): the leader is not left without a way to fight. */
export function partyFightRefused() { soloUntil = app.now * 1000 + 30000; }

/** Walking into a pack. With party members close by the leader's fight is a party fight, run by the server; otherwise it is yours alone. */
function fightPack(spawn: Spawn) {
  const p = remote.party;
  if (remote.hosted && remote.linked && p && !S().testing && app.now * 1000 >= soloUntil) {
    const close = p.list.some((m, i) => {
      const o = i === p.me || !m.on || m.fight ? undefined : remote.others.get(m.id);
      return !!o && o.busy !== 1 && cheb(o.x, o.y, ws.px, ws.py) <= PARTY_NEAR;
    });
    if (amLeader() && close) {
      asking = true;
      void startPartyFight(spawn.id).then((ok) => {
        asking = false;
        if (ok) return;
        toast('Your game could not be saved to the server just now, so this fight is yours alone.', 'bad');
        app.go.startFight(spawn);
      });
      return;
    }
    if (!amLeader() && close && !soloNoted) { soloNoted = true; toast('Only the party leader (★) starts a party fight. This one is yours alone.'); }
  }
  app.go.startFight(spawn);
}

function bump(x: number, y: number): boolean {
  const r = roamerAt(x, y);
  if (r) { stop(); persist(); fightPack(r.spawn); return true; }
  const t = tileAt(x, y);
  if (t === T_SHOP) { stop(); app.go.shop(); return true; }
  if (t === T_FORGE) { stop(); app.go.runes(); return true; }
  if (t === T_DUMMY) { stop(); app.go.spellbook(); return true; }
  if (t === T_ACADEMY) { stop(); app.go.academy(); return true; }
  if (t === T_CHEST) { stop(); const c = W().chests.find((q) => q.x === x && q.y === y); if (c) app.go.chest(c.n); return true; }
  return false;
}

function stop() { ws.path = []; ws.taps = []; ws.keys.clear(); }

function begin(x: number, y: number) {
  ws.fx = ws.px; ws.fy = ws.py;
  ws.px = x; ws.py = y;
  ws.moving = true;
  ws.t0 = app.now * 1000;
}

/** One step in a direction. Diagonals slide along a wall instead of stopping dead. */
function tryStep(dx: number, dy: number): boolean {
  const x = ws.px + dx, y = ws.py + dy;
  if (bump(x, y)) return true;
  if (dx !== 0 && dy !== 0) {
    if (free(x, y) && (free(ws.px + dx, ws.py) || free(ws.px, ws.py + dy))) { begin(x, y); return true; }
    if (bump(ws.px + dx, ws.py) || bump(ws.px, ws.py + dy)) return true;
    if (free(ws.px + dx, ws.py)) { begin(ws.px + dx, ws.py); return true; }
    if (free(ws.px, ws.py + dy)) { begin(ws.px, ws.py + dy); return true; }
    return false;
  }
  if (free(x, y)) { begin(x, y); return true; }
  return false;
}

function keyDir(): { dx: number; dy: number } | null {
  const k = ws.keys;
  const vx = (k.has('right') ? 1 : 0) - (k.has('left') ? 1 : 0);
  const vy = (k.has('down') ? 1 : 0) - (k.has('up') ? 1 : 0);
  if (vx === 0 && vy === 0) return null;
  // screen directions → tile directions (the map is drawn rotated 45°)
  return { dx: Math.sign(vx + vy), dy: Math.sign(vy - vx) };
}

const KEYMAP: Record<string, string> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right',
};

export function worldKey(e: KeyboardEvent, down: boolean): boolean {
  const dir = KEYMAP[e.key];
  if (!dir) return false;
  if (down) {
    if (!ws.keys.has(dir)) {
      ws.keys.add(dir);
      ws.path = [];
      // every fresh press is one step, even when it is pressed and let go between two frames or during a step
      const d = keyDir();
      const now = app.now * 1000;
      if (d) {
        // two keys pressed together are one diagonal step, not two steps
        if (ws.taps.length > 0 && now - ws.tapAt < 45) ws.taps[ws.taps.length - 1] = d;
        else if (ws.taps.length < 6) ws.taps.push(d);
        ws.tapAt = now;
      }
    }
  } else ws.keys.delete(dir);
  return true;
}

function arrive() {
  const s = S();
  s.x = ws.px; s.y = ws.py;
  ws.steps++;
  sendPos(ws.px, ws.py);
  const z = inVillage(ws.px, ws.py) ? 0 : zoneAt(ws.px, ws.py);
  if (z !== ws.zone) {
    ws.zone = z;
    if (z === 0 && s.defeated.length > 0) {
      s.defeated = [];
      refreshRoamers();
      toast('Back in Haven. The wilds stir again: every monster has returned.');
    } else toast(z === 0 ? 'Haven — the hub' : `${ZONES[z].name} · monsters level ${ZONES[z].lo}–${ZONES[z].hi}`);
    persist();
  } else if (ws.steps % 12 === 0) persist();
}

export function updateWorld() {
  const now = app.now * 1000;
  if (ws.moving && now - ws.t0 >= STEP_MS) {
    ws.moving = false;
    ws.fx = ws.px; ws.fy = ws.py;
    arrive();
  }
  // while a party fight is being gathered you stand still: it starts where you are
  const held = asking || !!remote.gather || remote.joining;
  if (held) stop();
  if (!ws.moving && !panelOpen() && app.mode === 'world' && !held) {
    if (ws.path.length > 0) {
      const n = ws.path[0];
      const dx = n.x - ws.px, dy = n.y - ws.py;
      if (Math.abs(dx) + Math.abs(dy) !== 1 || !tryStep(dx, dy)) ws.path = []; else if (app.mode === 'world') ws.path.shift();
    } else {
      const d = ws.taps.shift() ?? keyDir();
      if (d) tryStep(d.dx, d.dy);
    }
  }
  // monsters stroll on their own; one that notices you stands still
  for (const r of ws.roamers) {
    r.alert = cheb(r.x, r.y, ws.px, ws.py) <= NOTICE;
    if (r.alert || now < r.next || now - r.t0 < ROAM_MS) continue;
    r.next = now + 900 + Math.random() * 2200;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const [dx, dy] = dirs[Math.floor(Math.random() * 4)];
    const x = r.x + dx, y = r.y + dy;
    if (!free(x, y) || (x === ws.px && y === ws.py) || cheb(x, y, r.spawn.x, r.spawn.y) > 3 || tileAt(x, y) === T_PLAZA || tileAt(x, y) === T_GATE) continue;
    r.fx = r.x; r.fy = r.y; r.x = x; r.y = y; r.t0 = now;
  }
}

function playerPos(): { x: number; y: number } {
  if (!ws.moving) return { x: ws.px, y: ws.py };
  const k = Math.min(1, (app.now * 1000 - ws.t0) / STEP_MS);
  return { x: ws.fx + (ws.px - ws.fx) * k, y: ws.fy + (ws.py - ws.fy) * k };
}
function roamerPos(r: Roamer): { x: number; y: number } {
  const k = Math.min(1, (app.now * 1000 - r.t0) / ROAM_MS);
  const e = k * k * (3 - 2 * k);
  return { x: r.fx + (r.x - r.fx) * e, y: r.fy + (r.y - r.fy) * e };
}

function screenToTile(sx: number, sy: number): { x: number; y: number } {
  const p = playerPos();
  const cam = iso(p.x, p.y);
  const t = uniso((sx - ws.w / 2) / ws.zoom + cam.x, (sy - ws.h * 0.54) / ws.zoom + cam.y);
  return { x: Math.round(t.x), y: Math.round(t.y) };
}
export function tileToScreen(x: number, y: number): { x: number; y: number } {
  const p = playerPos();
  const cam = iso(p.x, p.y), q = iso(x, y);
  return { x: (q.x - cam.x) * ws.zoom + ws.w / 2, y: (q.y - cam.y) * ws.zoom + ws.h * 0.54 };
}

/** The monster whose drawn body is under the pointer, if any (bodies are taller than their tile). */
function roamerUnder(sx: number, sy: number): Roamer | null {
  const tile = screenToTile(sx, sy);
  const exact = roamerAt(tile.x, tile.y);
  if (exact) return exact;
  let best: Roamer | null = null;
  for (const r of ws.roamers) {
    const p = roamerPos(r);
    const s = tileToScreen(p.x, p.y);
    if (Math.abs(sx - s.x) <= 24 * ws.zoom && sy <= s.y + 10 * ws.zoom && sy >= s.y - 58 * ws.zoom) { if (!best || r.x + r.y > best.x + best.y) best = r; }
  }
  return best;
}

export function worldHover(sx: number, sy: number) {
  const r = roamerUnder(sx, sy);
  ws.hover = r ? { x: r.x, y: r.y } : screenToTile(sx, sy);
}

/** The other member whose drawn body is under the pointer, if any. */
function otherUnder(sx: number, sy: number): Other | null {
  let best: Other | null = null;
  for (const o of remote.others.values()) {
    const s = tileToScreen(o.x, o.y);
    if (Math.abs(sx - s.x) <= 20 * ws.zoom && sy <= s.y + 10 * ws.zoom && sy >= s.y - 66 * ws.zoom) { if (!best || o.x + o.y > best.x + best.y) best = o; }
  }
  return best;
}

export function worldClick(sx: number, sy: number) {
  // another member: who they are, and "invite to party"
  const o = remote.hosted && !roamerUnder(sx, sy) ? otherUnder(sx, sy) : null;
  if (o) { stop(); openMember(o); return; }
  const r = roamerUnder(sx, sy);
  const t = r ? { x: r.x, y: r.y } : screenToTile(sx, sy);
  if (t.x === ws.px && t.y === ws.py) return;
  const kind = tileAt(t.x, t.y);
  const thing = !!roamerAt(t.x, t.y) || kind === T_SHOP || kind === T_FORGE || kind === T_DUMMY || kind === T_CHEST || kind === T_ACADEMY;
  if (!thing && !isWalkable(kind)) return;
  const path = findPath(W(), ws.px, ws.py, t.x, t.y, (x, y) => !!roamerAt(x, y));
  if (path.length === 0) { toast('No way there.'); return; }
  ws.keys.clear();
  ws.taps = [];
  ws.path = path;
}

// --- drawing -----------------------------------------------------------------------

function miniMap(): HTMLCanvasElement {
  if (ws.map) return ws.map;
  const w = W();
  const c = document.createElement('canvas');
  c.width = w.w * 2; c.height = w.h * 2;
  const g = c.getContext('2d');
  if (g) {
    g.fillStyle = '#04060b'; g.fillRect(0, 0, c.width, c.height);
    for (let y = 0; y < w.h; y++) for (let x = 0; x < w.w; x++) {
      const t = w.tiles[y * w.w + x];
      if (t === T_WALL || t === T_VOID) continue;
      g.fillStyle = t === T_PLAZA ? rgba(C.cyan, 0.75) : t === T_GATE ? '#ffffff' : rgba(ZONE_COLORS[w.zone[y * w.w + x]], 0.3);
      g.fillRect(x * 2, y * 2, 2, 2);
    }
  }
  ws.map = c;
  return c;
}

export function drawWorld(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number) {
  const world = W();
  const s = S();
  ws.w = w; ws.h = h;
  // the fit for this window, times the player's own zoom (wheel, + / −, pinch)
  ws.zoom = Math.max(0.35, Math.min(3, Math.max(0.62, Math.min(1.5, Math.min(w / 1050, h / 620))) * view.zoom));
  const z = ws.zoom * dpr;
  const p = playerPos();
  const cam = iso(p.x, p.y);
  const t = app.now;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w * dpr, h * dpr);
  ctx.setTransform(z, 0, 0, z, (w / 2) * dpr - cam.x * z, h * 0.54 * dpr - cam.y * z);

  // which tiles are on screen
  const c1 = screenToTile(0, 0), c2 = screenToTile(w, 0), c3 = screenToTile(0, h), c4 = screenToTile(w, h);
  const x0 = Math.max(0, Math.min(c1.x, c2.x, c3.x, c4.x) - 2), x1 = Math.min(world.w - 1, Math.max(c1.x, c2.x, c3.x, c4.x) + 2);
  const y0 = Math.max(0, Math.min(c1.y, c2.y, c3.y, c4.y) - 2), y1 = Math.min(world.h - 1, Math.max(c1.y, c2.y, c3.y, c4.y) + 2);
  const margin = 80;
  const onScreen = (q: { x: number; y: number }) => {
    const sx = (q.x - cam.x) * ws.zoom + w / 2, sy = (q.y - cam.y) * ws.zoom + h * 0.54;
    return sx > -margin && sx < w + margin && sy > -margin && sy < h + margin;
  };

  // ground, batched: one path per look
  const floor = new Path2D(), plaza = new Path2D(), voidp = new Path2D();
  const lines: Path2D[] = ZONE_COLORS.map(() => new Path2D());
  const tall: { d: number; k: number; x: number; y: number; r?: Roamer; o?: Other }[] = [];
  const dia = (path: Path2D, cx: number, cy: number, sc = 1) => {
    const hw = (TW / 2) * sc, hh = (TH / 2) * sc;
    path.moveTo(cx, cy - hh); path.lineTo(cx + hw, cy); path.lineTo(cx, cy + hh); path.lineTo(cx - hw, cy); path.closePath();
  };
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const q = iso(x, y);
    if (!onScreen(q)) continue;
    const tile = world.tiles[y * world.w + x];
    const zn = world.zone[y * world.w + x];
    if (tile === T_VOID) { dia(voidp, q.x, q.y, 0.5); continue; }
    if (tile === T_PLAZA || tile === T_SHOP || tile === T_FORGE || tile === T_DUMMY || tile === T_ACADEMY) dia(plaza, q.x, q.y);
    else { dia(floor, q.x, q.y); dia(lines[zn], q.x, q.y); }
    if (tile === T_WALL) tall.push({ d: x + y, k: 0, x, y });
    else if (tile !== T_PLAZA && tile !== 0) tall.push({ d: x + y, k: tile, x, y });
  }
  ctx.fillStyle = '#0a1020'; ctx.fill(floor);
  ctx.fillStyle = '#0c1832'; ctx.fill(plaza);
  ctx.lineWidth = 1;
  lines.forEach((path, i) => { ctx.strokeStyle = rgba(ZONE_COLORS[i], 0.17); ctx.stroke(path); });
  ctx.strokeStyle = rgba(C.cyan, 0.42); ctx.stroke(plaza);
  ctx.strokeStyle = rgba(C.magenta, 0.16 + 0.06 * Math.sin(t * 2)); ctx.stroke(voidp);

  // where you are heading
  if (ws.hover && app.mode === 'world' && !panelOpen()) {
    const q = iso(ws.hover.x, ws.hover.y);
    const tile = tileAt(ws.hover.x, ws.hover.y);
    if (tile !== T_WALL && tile !== T_VOID) { diamond(ctx, q.x, q.y); glow(ctx, C.cyan, 8); ctx.strokeStyle = rgba(C.cyan, 0.8); ctx.lineWidth = 1.5; ctx.stroke(); noGlow(ctx); }
  }
  if (ws.path.length > 0) {
    ctx.fillStyle = rgba(C.cyan, 0.75);
    for (const n of ws.path) { const q = iso(n.x, n.y); ctx.beginPath(); ctx.arc(q.x, q.y, 2.2, 0, Math.PI * 2); ctx.fill(); }
  }

  for (const r of ws.roamers) { const rp = roamerPos(r); if (onScreen(iso(rp.x, rp.y))) tall.push({ d: rp.x + rp.y + 0.01, k: 100, x: rp.x, y: rp.y, r }); }
  // other members, walking where the server says they are
  const nowMs = performance.now();
  for (const o of remote.others.values()) {
    const k = Math.min(1, (nowMs - o.t0) / 230);
    const ox = o.fx + (o.x - o.fx) * k, oy = o.fy + (o.y - o.fy) * k;
    if (onScreen(iso(ox, oy))) tall.push({ d: ox + oy + 0.015, k: 102, x: ox, y: oy, o });
  }
  tall.push({ d: p.x + p.y + 0.02, k: 101, x: p.x, y: p.y });
  tall.sort((a, b) => a.d - b.d || a.k - b.k);

  const signs: { x: number; y: number; w: number }[] = [];
  const names: { text: string; x: number; y: number; col: string }[] = [];
  for (const o of tall) {
    const q = iso(o.x, o.y);
    const zc = ZONE_COLORS[zoneAt(Math.round(o.x), Math.round(o.y))];
    if (o.k === 0) block(ctx, q.x, q.y, 20, '#0f182b', zc, 0.6);
    else if (o.k === T_GATE) {
      diamond(ctx, q.x, q.y, TW * 0.8, TH * 0.8);
      glow(ctx, C.lime, 10); ctx.strokeStyle = rgba(C.lime, 0.55 + 0.3 * Math.sin(t * 3)); ctx.lineWidth = 1.5; ctx.stroke(); noGlow(ctx);
    } else if (o.k === T_SHOP || o.k === T_FORGE || o.k === T_DUMMY || o.k === T_ACADEMY) {
      const col = o.k === T_SHOP ? C.amber : o.k === T_FORGE ? C.magenta : o.k === T_ACADEMY ? C.cyan : C.lime;
      if (o.k === T_DUMMY) drawMonster(ctx, 'dummy', col, q.x, q.y + 4, 1, t);
      else {
        block(ctx, q.x, q.y, 34, '#12203a', col, 0.95);
        diamond(ctx, q.x, q.y - 34, TW * 0.5, TH * 0.5);
        glow(ctx, col, 12); ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.stroke(); noGlow(ctx);
      }
      const sign = o.k === T_SHOP ? 'SHOP' : o.k === T_FORGE ? 'RUNE FORGE' : o.k === T_ACADEMY ? 'ACADEMY' : 'DUMMY';
      const sy = q.y - 58 + Math.sin(t * 2 + o.x) * 1.5;
      label(ctx, sign, q.x, sy, col, 11);
      signs.push({ x: q.x, y: sy, w: labelWidth(ctx, sign, 11) });
    } else if (o.k === T_CHEST) {
      const c = world.chests.find((ch) => ch.x === o.x && ch.y === o.y);
      const done = c ? !!s.chests[String(c.n)]?.solved : false;
      const col = done ? C.lime : C.amber;
      block(ctx, q.x, q.y + 2, 13, done ? '#10231a' : '#241a08', col, done ? 0.5 : 0.95, TW * 0.56, TH * 0.56);
      if (!done) { glow(ctx, col, 10 + 5 * Math.sin(t * 4)); ctx.fillStyle = col; ctx.fillRect(q.x - 2, q.y - 9, 4, 5); noGlow(ctx); }
      label(ctx, done ? `#${c?.n} ✓` : `#${c?.n}`, q.x, q.y - 28, col, 10);
    } else if (o.k === 100 && o.r) {
      const g = o.r.spawn.group;
      for (let i = Math.min(2, g.length - 1); i >= 1; i--) {
        const m = MONSTERS[g[i].kind];
        drawMonster(ctx, m.shape, MON_COLORS[m.color] ?? NEUTRAL, q.x + (i === 1 ? -15 : 15), q.y - 7, 0.6, t + i, 0.85);
      }
      const lead = MONSTERS[g[0].kind];
      const col = MON_COLORS[lead.color] ?? NEUTRAL;
      drawMonster(ctx, lead.shape, col, q.x, q.y, o.r.spawn.boss ? 1.25 : 0.95, t);
      const top = Math.max(...g.map((m) => m.level));
      label(ctx, `L${top}${g.length > 1 ? ' ×' + g.length : ''}${o.r.spawn.boss ? ' ☠' : ''}`, q.x, q.y - 62, top > s.level + 2 ? C.red : col, 10);
      if (o.r.alert) label(ctx, '!', q.x, q.y - 76 - Math.abs(Math.sin(t * 6)) * 4, C.amber, 16);
    } else if (o.k === 101) {
      drawPlayer(ctx, q.x, q.y, 1, t, ws.gem, ws.moving);
      if (remote.hosted && remote.me?.callsign) names.push({ text: remote.me.callsign, x: q.x, y: q.y - 72, col: C.cyan });
      if (remote.mySay >= 0 && nowMs - remote.mySayAt < SAY_MS) bubble(ctx, remote.me?.phrases[remote.mySay] ?? '', q.x, q.y - 92, C.cyan, Math.min(1, (SAY_MS - (nowMs - remote.mySayAt)) / 500));
    } else if (o.k === 102 && o.o) {
      const m = o.o;
      const tint = inParty(m.id) ? PARTY_TINT : OTHER_TINT;
      drawPlayer(ctx, q.x, q.y, 1, t + m.id, m.gem >= 0 ? EL_COLORS[m.gem] : NEUTRAL, nowMs - m.t0 < 230, 0.95, 0, tint);
      names.push({ text: `${tint === PARTY_TINT ? '◆ ' : ''}${m.name} · L${m.level}${m.busy === 1 ? ' ⚔' : m.busy === 2 ? ' ✎' : ''}`, x: q.x, y: q.y - 72, col: tint });
      if (m.say >= 0 && nowMs - m.sayAt < SAY_MS) bubble(ctx, remote.me?.phrases[m.say] ?? '', q.x, q.y - 92, tint, Math.min(1, (SAY_MS - (nowMs - m.sayAt)) / 500));
    }
  }

  // names last, on a plate, and lifted clear of any building sign they would cover
  for (const n of names) {
    const w = labelWidth(ctx, n.text, 10) + 10;
    let y = n.y;
    for (const g of signs) if (Math.abs(g.x - n.x) < (w + g.w) / 2 + 4 && Math.abs(g.y - y) < 16) y = g.y - 18;
    plateLabel(ctx, n.text, n.x, y, n.col, 10);
  }

  // minimap, top right
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (w > 620) {
    const m = miniMap();
    const mx = w - m.width - 14, my = 64;
    ctx.globalAlpha = 0.9;
    ctx.drawImage(m, mx, my);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = rgba(C.cyan, 0.4); ctx.lineWidth = 1; ctx.strokeRect(mx - 0.5, my - 0.5, m.width + 1, m.height + 1);
    for (const r of ws.roamers) { ctx.fillStyle = MON_COLORS[MONSTERS[r.spawn.group[0].kind].color] ?? NEUTRAL; ctx.fillRect(mx + r.x * 2, my + r.y * 2, 2, 2); }
    for (const c of world.chests) { ctx.fillStyle = s.chests[String(c.n)]?.solved ? C.lime : C.amber; ctx.fillRect(mx + c.x * 2 - 1, my + c.y * 2 - 1, 3, 3); }
    for (const o of remote.others.values()) { ctx.fillStyle = inParty(o.id) ? PARTY_TINT : OTHER_TINT; ctx.fillRect(mx + o.x * 2 - 1, my + o.y * 2 - 1, 3, 3); }
    if (Math.sin(t * 6) > -0.3) { ctx.fillStyle = '#ffffff'; ctx.fillRect(mx + p.x * 2 - 1, my + p.y * 2 - 1, 4, 4); }
  }
}
