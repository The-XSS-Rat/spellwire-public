// The twelve monsters. Each one fights with a spell written in the same language the player uses.

export interface MonsterKind {
  id: string;
  name: string;
  color: number;   // index into COLORS, -1 for the training dummy
  shape: string;   // which neon sprite to draw
  hp: number;      // health at level 1
  hpPer: number;   // extra health per level
  speed: number;
  move: number;    // tiles per turn
  weight: number;  // compute its attack counts as, for the speed bar
  def: number;     // flat defence
  spell: string;   // empty = never attacks
  boss?: boolean;
}

// Colour → [weak element, weak spell type, resisted element]. Elements index ELEMENTS.
export const COLOR_RULES: { weakEl: number; weakType: string; resistEl: number }[] = [
  { weakEl: 1, weakType: 'bolt', resistEl: 0 },   // RED: weak to FROST and bolts, resists FIRE
  { weakEl: 2, weakType: 'strike', resistEl: 1 }, // BLUE: weak to SHOCK and strikes, resists FROST
  { weakEl: 3, weakType: 'field', resistEl: 2 },  // YELLOW: weak to VENOM and fields, resists SHOCK
  { weakEl: 0, weakType: 'burst', resistEl: 3 },  // GREEN: weak to FIRE and bursts, resists VENOM
  { weakEl: 5, weakType: 'curse', resistEl: 4 },  // WHITE: weak to SHADOW and curses, resists LIGHT
  { weakEl: 4, weakType: 'beam', resistEl: 5 },   // BLACK: weak to LIGHT and beams, resists SHADOW
];

const k = (m: MonsterKind): MonsterKind => m;

export const MONSTERS: Record<string, MonsterKind> = {
  dummy: k({ id: 'dummy', name: 'Training Dummy', color: -1, shape: 'dummy', hp: 99999, hpPer: 0, speed: 100, move: 0, weight: 0, def: 0, spell: '' }),

  ember_bat: k({
    id: 'ember_bat', name: 'Ember Bat', color: 0, shape: 'bat', hp: 58, hpPer: 3, speed: 140, move: 2, weight: 190, def: 0,
    spell: 'spell bite: strike {\n  hit(FIRE, 9)\n}',
  }),
  frost_slug: k({
    id: 'frost_slug', name: 'Frost Slug', color: 1, shape: 'slug', hp: 105, hpPer: 5, speed: 70, move: 1, weight: 210, def: 2,
    spell: 'spell spit: bolt {\n  hit(FROST, 15)\n}',
  }),
  moss_spider: k({
    id: 'moss_spider', name: 'Moss Spider', color: 3, shape: 'spider', hp: 76, hpPer: 4, speed: 110, move: 2, weight: 200, def: 0,
    spell: 'spell fang: strike {\n  hit(VENOM, 8)\n  if not has(target, POISONED) { afflict(POISONED, 2) }\n}',
  }),
  spark_wisp: k({
    id: 'spark_wisp', name: 'Spark Wisp', color: 2, shape: 'wisp', hp: 60, hpPer: 3, speed: 150, move: 2, weight: 190, def: 0,
    spell: 'spell zap: bolt {\n  hit(SHOCK, 10)\n}',
  }),
  volt_golem: k({
    id: 'volt_golem', name: 'Volt Golem', color: 2, shape: 'golem', hp: 150, hpPer: 8, speed: 60, move: 1, weight: 220, def: 5,
    spell: 'spell slam: strike {\n  let p = 22\n  if hp(self) * 2 < maxhp(self) { p = 30 }\n  hit(SHOCK, p)\n}',
  }),
  magma_hound: k({
    id: 'magma_hound', name: 'Magma Hound', color: 0, shape: 'hound', hp: 110, hpPer: 6, speed: 120, move: 2, weight: 200, def: 2,
    spell: 'spell maul: strike {\n  hit(FIRE, 14)\n  if not has(target, BURNING) { afflict(BURNING, 2) }\n}',
  }),
  tide_wraith: k({
    id: 'tide_wraith', name: 'Tide Wraith', color: 1, shape: 'wraith', hp: 95, hpPer: 5, speed: 100, move: 1, weight: 210, def: 0,
    spell: 'spell chill: bolt {\n  hit(FROST, 14)\n  if dist(self, target) <= 2 { afflict(FROZEN, 1) }\n}',
  }),
  venom_serpent: k({
    id: 'venom_serpent', name: 'Venom Serpent', color: 3, shape: 'serpent', hp: 120, hpPer: 6, speed: 115, move: 2, weight: 200, def: 1,
    spell: 'spell spray: bolt {\n  hit(VENOM, 12)\n  afflict(POISONED, 3)\n}',
  }),
  halo_moth: k({
    id: 'halo_moth', name: 'Halo Moth', color: 4, shape: 'moth', hp: 90, hpPer: 5, speed: 145, move: 2, weight: 190, def: 0,
    spell: 'spell dazzle: curse {\n  hit(LIGHT, 16)\n  if turn() % 3 == 1 { afflict(BLINDED, 1) }\n}',
  }),
  pale_sentinel: k({
    id: 'pale_sentinel', name: 'Pale Sentinel', color: 4, shape: 'sentinel', hp: 190, hpPer: 10, speed: 75, move: 1, weight: 220, def: 6,
    spell: 'spell lance: bolt {\n  let p = 20\n  if dist(self, target) > 3 { p = 28 }\n  hit(LIGHT, p)\n}',
  }),
  void_stalker: k({
    id: 'void_stalker', name: 'Void Stalker', color: 5, shape: 'stalker', hp: 140, hpPer: 7, speed: 135, move: 2, weight: 200, def: 2,
    spell: 'spell rend: strike {\n  hit(SHADOW, 17)\n  if rand(3) == 0 { afflict(WEAKENED, 2) }\n}',
  }),
  night_reaper: k({
    id: 'night_reaper', name: 'Night Reaper', color: 5, shape: 'reaper', hp: 210, hpPer: 10, speed: 95, move: 1, weight: 220, def: 4,
    spell: 'spell reap: bolt {\n  let p = 18\n  if hp(target) * 3 < maxhp(target) { p = 30 }\n  hit(SHADOW, p)\n}',
  }),
};

export const MONSTER_IDS: string[] = Object.keys(MONSTERS).filter((id) => id !== 'dummy');

export interface Zone { name: string; lo: number; hi: number; kinds: string[]; groupLo: number; groupHi: number }

/** Zone 0 is the village. Zones 1–5 get harder from west to east. */
export const ZONES: Zone[] = [
  { name: 'Haven', lo: 0, hi: 0, kinds: [], groupLo: 0, groupHi: 0 },
  { name: 'Ember Flats', lo: 1, hi: 3, kinds: ['ember_bat', 'frost_slug', 'moss_spider'], groupLo: 1, groupHi: 2 },
  { name: 'Static Fields', lo: 3, hi: 6, kinds: ['spark_wisp', 'volt_golem', 'moss_spider', 'ember_bat'], groupLo: 1, groupHi: 3 },
  { name: 'Tidal Stacks', lo: 6, hi: 10, kinds: ['magma_hound', 'tide_wraith', 'venom_serpent', 'spark_wisp'], groupLo: 2, groupHi: 3 },
  { name: 'Halo Reach', lo: 10, hi: 14, kinds: ['halo_moth', 'pale_sentinel', 'venom_serpent', 'volt_golem'], groupLo: 2, groupHi: 4 },
  { name: 'Null Sector', lo: 14, hi: 19, kinds: ['void_stalker', 'night_reaper', 'pale_sentinel', 'magma_hound'], groupLo: 3, groupHi: 5 },
];

export function monsterHp(kind: MonsterKind, level: number): number { return kind.hp + kind.hpPer * (level - 1); }
