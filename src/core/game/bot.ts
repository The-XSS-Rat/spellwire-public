// A simple player: uses the first rune that reaches something, else the staff, else walks closer.
// Used by tests and balance checks. In a party fight on the server the caretaker (below) stands in for a member who is away.
import { legalMoves, targetsFrom, cheb, staffManaNeed } from '../combat/engine.ts';
import type { Fight, Action } from '../combat/engine.ts';

/** What the bot would do for the player in seat `who` (by default: whoever's turn it is). */
export function botAction(f: Fight, who: number = f.turn < 0 ? 0 : f.turn, useRunes = true): Action {
  const pl = f.units[who];
  const seat = f.seats[who];
  const foes = f.units.filter((u) => u.side === 1 && u.alive)
    .sort((a, b) => cheb(pl.x, pl.y, a.x, a.y) - cheb(pl.x, pl.y, b.x, b.y) || a.id - b.id);
  if (foes.length === 0) return { k: 'wait' };
  const near = foes[0];
  const moves = legalMoves(f, who).sort((a, b) => cheb(a.x, a.y, near.x, near.y) - cheb(b.x, b.y, near.x, near.y) || a.y - b.y || a.x - b.x);
  const spots = [{ x: pl.x, y: pl.y }, ...moves];
  for (const sp of spots) {
    const moved = sp.x !== pl.x || sp.y !== pl.y;
    for (let slot = 0; useRunes && slot < seat.runes.length; slot++) {
      const r = seat.runes[slot];
      if (!r.prog || r.count <= 0) continue;
      for (const foe of foes) {
        if (r.type === 'bind' && foe.hp * 4 > foe.maxhp) continue;
        if (targetsFrom(f, pl, sp.x, sp.y, r.type, foe.x, foe.y).length > 0) {
          return moved ? { k: 'rune', slot, tx: foe.x, ty: foe.y, mx: sp.x, my: sp.y } : { k: 'rune', slot, tx: foe.x, ty: foe.y };
        }
      }
    }
    if (seat.staff && pl.mana >= staffManaNeed(seat.setup.staffTier)) {
      for (const foe of foes) {
        if (targetsFrom(f, pl, sp.x, sp.y, 'staff', foe.x, foe.y).length > 0) {
          return moved ? { k: 'staff', tx: foe.x, ty: foe.y, mx: sp.x, my: sp.y } : { k: 'staff', tx: foe.x, ty: foe.y };
        }
      }
    }
    if (!useRunes) break;   // a caretaker stays where the member left them
  }
  if (!useRunes) return { k: 'wait' };
  return moves.length > 0 ? { k: 'wait', mx: moves[0].x, my: moves[0].y } : { k: 'wait' };
}

/**
 * Stands in for a party member who is away or lost their connection, so the others are never kept waiting.
 * It spends nothing that is theirs: no runes, no steps into danger, never flees. The staff if it reaches, else it waits.
 */
export function caretakerAction(f: Fight, who: number): Action {
  return botAction(f, who, false);
}

/** Plays a fight to the end with the bot (every seat). Returns the number of player turns taken. */
export function botPlay(f: Fight, act: (f: Fight, a: Action) => string | null, maxTurns = 400): number {
  let turns = 0;
  while (!f.over && f.awaiting && turns < maxTurns) {
    const err = act(f, botAction(f));
    if (err) throw new Error('bot chose an illegal action: ' + err);
    turns++;
  }
  while (!f.over && f.awaiting) act(f, { k: 'flee' });
  return turns;
}
