// Shared state of the running game, and the hooks the scenes and panels call on each other.
import type { Save } from '../core/game/save.ts';
import { makeWorld } from '../core/game/world.ts';
import type { Spawn } from '../core/game/world.ts';
import { storeSave } from './store.ts';

export type Mode = 'title' | 'world' | 'fight';

export const app = {
  save: null as Save | null,
  world: makeWorld(),
  mode: 'title' as Mode,
  now: 0, // seconds since the page opened
  go: {
    hud: () => {},
    title: () => {},
    startFight: (_spawn: Spawn) => {},
    spellbook: (_focusId?: number) => {},
    runes: () => {},
    shop: () => {},
    character: () => {},
    help: () => {},
    chest: (_n: number) => {},
    academy: (_focus?: string) => {},
    toWorld: () => {},
  },
};

export function S(): Save {
  if (!app.save) throw new Error('no game loaded');
  return app.save;
}

export function persist() {
  if (app.save) storeSave(app.save);
  app.go.hud();
}
