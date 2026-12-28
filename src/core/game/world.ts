// The overworld: a village (the hub) and five zones that get harder from west to east.
// Built once from a fixed seed, so every save walks the same map.
import { Rng } from '../rng.ts';
import { idiv } from '../lang/costs.ts';
import { ZONES } from '../combat/monsters.ts';

export const T_FLOOR = 0, T_WALL = 1, T_VOID = 2, T_PLAZA = 3, T_SHOP = 4, T_FORGE = 5, T_DUMMY = 6, T_GATE = 7, T_CHEST = 8, T_ACADEMY = 9;
export const WORLD_W = 78, WORLD_H = 34;
export const WORLD_SEED = 20261203;
const ZONE_X = [0, 0, 30, 42, 54, 66, WORLD_W]; // zone z spans ZONE_X[z] … ZONE_X[z+1]-1
const VILLAGE = { x0: 3, y0: 12, x1: 12, y1: 21 };

export interface Spawn { id: number; x: number; y: number; zone: number; group: { kind: string; level: number }[]; boss: boolean }
export interface ChestSpot { n: number; x: number; y: number; zone: number }
export interface World {
  w: number; h: number;
  tiles: number[];
  zone: number[];
  spawns: Spawn[];
  chests: ChestSpot[];
  start: { x: number; y: number };
}

export function zoneAtX(x: number): number {
  for (let z = 5; z >= 1; z--) if (x >= ZONE_X[z]) return z;
  return 1;
}
export const inVillage = (x: number, y: number) => x >= VILLAGE.x0 && x <= VILLAGE.x1 && y >= VILLAGE.y0 && y <= VILLAGE.y1;

export function isWalkable(t: number): boolean { return t === T_FLOOR || t === T_PLAZA || t === T_GATE; }

export function makeWorld(seed: number = WORLD_SEED): World {
  const rng = new Rng(seed);
  const w = WORLD_W, h = WORLD_H;
  const tiles: number[] = [], zone: number[] = [];
  const at = (x: number, y: number) => y * w + x;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const border = x === 0 || y === 0 || x === w - 1 || y === h - 1;
    const v = inVillage(x, y);
    const nearVillage = x >= VILLAGE.x0 - 2 && x <= VILLAGE.x1 + 3 && y >= VILLAGE.y0 - 2 && y <= VILLAGE.y1 + 2;
    let t = T_FLOOR;
    if (border) t = T_WALL;
    else if (v) t = T_PLAZA;
    else if (!nearVillage) { const r = rng.int(100); t = r < 9 ? T_WALL : r < 11 ? T_VOID : T_FLOOR; }
    tiles.push(t);
    zone.push(v ? 0 : zoneAtX(x));
  }
  // firewalls between zones, two gates each, with a clear approach on both sides
  for (let z = 2; z <= 5; z++) {
    const x = ZONE_X[z];
    const g1 = rng.range(4, 13), g2 = rng.range(19, h - 5);
    for (let y = 1; y < h - 1; y++) tiles[at(x, y)] = T_WALL;
    for (const gy of [g1, g2]) {
      tiles[at(x, gy)] = T_GATE;
      for (let dx = -3; dx <= 3; dx++) if (dx !== 0) for (let dy = -1; dy <= 1; dy++) tiles[at(x + dx, gy + dy)] = T_FLOOR;
    }
  }
  // village buildings
  tiles[at(5, 13)] = T_SHOP;
  tiles[at(10, 13)] = T_FORGE;
  tiles[at(10, 20)] = T_DUMMY;
  tiles[at(5, 20)] = T_ACADEMY;
  const start = { x: 7, y: 17 };

  // chests: two per zone; the first sits just outside the village
  const chests: ChestSpot[] = [];
  const reachable = (): boolean[] => {
    const seen: boolean[] = new Array(w * h).fill(false);
    const q = [at(start.x, start.y)];
    seen[q[0]] = true;
    for (let i = 0; i < q.length; i++) {
      const c = q[i], cx = c % w, cy = idiv(c, w);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = at(nx, ny);
        if (!seen[n] && isWalkable(tiles[n])) { seen[n] = true; q.push(n); }
      }
    }
    return seen;
  };
  let reach = reachable();
  const taken: { x: number; y: number }[] = [];
  const farFromTaken = (x: number, y: number, d: number) => taken.every((t) => Math.abs(t.x - x) + Math.abs(t.y - y) >= d);
  const pickSpot = (z: number, xLo: number, xHi: number, gap: number): { x: number; y: number } => {
    for (let tries = 0; tries < 4000; tries++) {
      const x = rng.range(xLo, xHi), y = rng.range(2, h - 3);
      if (zone[at(x, y)] !== z || tiles[at(x, y)] !== T_FLOOR || !reach[at(x, y)]) continue;
      if (tiles[at(x - 1, y)] === T_GATE || tiles[at(x + 1, y)] === T_GATE) continue;
      if (!farFromTaken(x, y, gap)) continue;
      taken.push({ x, y });
      return { x, y };
    }
    throw new Error('world: no free spot in zone ' + z);
  };
  taken.push({ x: 15, y: 17 });
  chests.push({ n: 1, x: 15, y: 17, zone: 1 });
  for (let z = 1; z <= 5; z++) {
    for (let k = z === 1 ? 1 : 0; k < 2; k++) {
      const s = pickSpot(z, ZONE_X[z] + 2, ZONE_X[z + 1] - 3, 6);
      chests.push({ n: (z - 1) * 2 + k + 1, x: s.x, y: s.y, zone: z });
    }
  }
  for (const c of chests) tiles[at(c.x, c.y)] = T_CHEST;
  // anything cut off from the village becomes wall
  reach = reachable();
  for (let i = 0; i < tiles.length; i++) if (tiles[i] === T_FLOOR && !reach[i]) tiles[i] = T_WALL;

  // monsters: deeper into a zone means higher level and bigger groups
  const spawns: Spawn[] = [];
  let id = 1;
  for (let z = 1; z <= 5; z++) {
    const Z = ZONES[z];
    const x0 = z === 1 ? VILLAGE.x1 + 4 : ZONE_X[z] + 2, x1 = ZONE_X[z + 1] - 3;
    const width = x1 - x0 + 1;
    for (let k = 0; k < 6; k++) {
      const band = idiv(k * width, 6);
      const s = pickSpot(z, x0 + band, x0 + band + idiv(width, 6), 4);
      const depth = idiv((s.x - x0) * 100, width); // 0..99
      const level = Z.lo + idiv(depth * (Z.hi - Z.lo + 1), 100);
      const size = Z.groupLo + idiv(depth * (Z.groupHi - Z.groupLo + 1), 100);
      const group: { kind: string; level: number }[] = [];
      const lead = Z.kinds[k % Z.kinds.length];
      for (let i = 0; i < size; i++) group.push({ kind: i === 0 ? lead : rng.pick(Z.kinds), level: level > Z.hi ? Z.hi : level });
      spawns.push({ id: id++, x: s.x, y: s.y, zone: z, group, boss: false });
    }
  }
  // the final trial waits at the far east
  const b = pickSpot(5, WORLD_W - 6, WORLD_W - 3, 3);
  spawns.push({
    id: id++, x: b.x, y: b.y, zone: 5, boss: true,
    group: [
      { kind: 'night_reaper', level: 20 }, { kind: 'void_stalker', level: 19 }, { kind: 'void_stalker', level: 19 },
      { kind: 'pale_sentinel', level: 19 }, { kind: 'night_reaper', level: 19 }, { kind: 'halo_moth', level: 18 },
    ],
  });
  return { w, h, tiles, zone, spawns, chests, start };
}

/** Shortest walkable path (4 directions), not including the start tile. Empty when there is none. */
export function findPath(world: World, sx: number, sy: number, tx: number, ty: number, blocked: (x: number, y: number) => boolean): { x: number; y: number }[] {
  const w = world.w, h = world.h;
  if (tx < 0 || ty < 0 || tx >= w || ty >= h) return [];
  const prev: number[] = new Array(w * h).fill(-1);
  const startI = sy * w + sx, goal = ty * w + tx;
  const q = [startI];
  prev[startI] = startI;
  for (let i = 0; i < q.length && prev[goal] === -1; i++) {
    const c = q[i], cx = c % w, cy = idiv(c, w);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (prev[n] !== -1) continue;
      // the goal itself may be a thing you bump into (a monster, a chest, a building)
      if (n !== goal && (!isWalkable(world.tiles[n]) || blocked(nx, ny))) continue;
      prev[n] = c;
      q.push(n);
    }
  }
  if (prev[goal] === -1) return [];
  const out: { x: number; y: number }[] = [];
  for (let c = goal; c !== startI; c = prev[c]) out.push({ x: c % w, y: idiv(c, w) });
  return out.reverse();
}
