// Saving. Offline: two slots in this browser. On the server edition the browser copy is only a cache:
// every save also goes to the member's account (remote.ts), and the server's copy wins at the next sign-in.
import { SAVE_VERSION } from '../core/game/save.ts';
import type { Save } from '../core/game/save.ts';
import { cacheKey, queueSave } from './remote.ts';

export function loadSave(testing: boolean): Save | null {
  try {
    const raw = localStorage.getItem(cacheKey(testing));
    if (!raw) return null;
    const s = JSON.parse(raw) as Save;
    if (!s || s.v !== SAVE_VERSION || typeof s.level !== 'number' || !Array.isArray(s.spells)) return null;
    if (!s.lessons) s.lessons = {};   // saves from before the Academy
    return s;
  } catch { return null; }
}

export function storeSave(s: Save) {
  try { localStorage.setItem(cacheKey(s.testing), JSON.stringify(s)); } catch { /* storage full or blocked: the game still plays */ }
  queueSave(s);
}

export function wipeSave(testing: boolean) {
  try { localStorage.removeItem(cacheKey(testing)); } catch { /* nothing to do */ }
}
