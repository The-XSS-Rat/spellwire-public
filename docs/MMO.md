# Spellwire as an online world (no player-versus-player)

Wesley, 3 Dec 2026: *"i wantt thhis to become a mmo witthout pvp"*. For the first online version he picked
all four ways of playing together, and preset phrases as the only way to talk.

| Together | Status |
|---|---|
| See each other in the world (callsign, level, what they are doing) | **Live** in the server edition |
| Preset phrases | **Live**: twelve phrases, shown as a bubble over the head |
| Share and study spells | **Live**: the library — publish, read, star, copy |
| Fight monsters as a party | **Live** since version 0.2.0 (5 Dec 2026), step 2 below |
| Solve chests together | After that (step 3) |

## How the server edition works today

- One Node process (`src/server`), one pod. Members sign in through Keycloak (public client, PKCE);
  a signed `__Host-` cookie is the session; every change needs the session's CSRF token and a matching Origin.
- A member is known by a hash of the Keycloak subject. They pick a callsign (block list, reserved names).
- Saves: the browser plays, the server stores (`PUT /api/save` with a revision, so a stale device cannot
  overwrite a newer save). The server's copy wins at sign-in.
- Live world: one WebSocket per member. The client says "I stand on this walkable tile", "I say phrase k";
  the server checks both and tells everyone five times a second. Monsters are still each member's own.

- Party fights (step 2): the server runs the fight and writes its result into each member's save itself.
- Backup: every night at 03:50 UTC, CronJob `spellwire-backup` copies the whole data volume, encrypted, to the
  bucket, kept 35 days (on since 5 Dec 2026; labs-control `deploy/spellwire/README.md`). A restore has not been
  rehearsed yet.

What this does **not** give yet: outside a party fight the browser still decides progress. A fight alone, a
lesson, the shop: the browser plays, the server stores. So a member can still edit their own save, and that
save (level, equipment, runes) is what they bring into a party fight. Moving fights alone and lessons to the
server is the step that closes this; the judge and the engine are pure, so it is the same move again.

## Step 2 — party fights (built 4 Dec 2026, live since version 0.2.0 on 5 Dec 2026)

**What members see.** Click another member → "Invite to party" (they accept or decline; up to 4). The party
shows in a small panel: callsign, level, who leads (★); in a fight the party's rows carry their health. When
the leader walks into a pack, every party member within 6 tiles gets "Fight starting — join?" for three
seconds. The pack grows with the party (60% more health per extra member, same monsters), everyone gets
their own loot and xp, nobody can hurt anybody. A member who goes down watches and still shares the win; the
fight is lost only when everyone is down. Whoever is not choosing reads "Waiting for your ally: … is choosing".

**How it is built.**

1. *Engine: several players* (`src/core/combat/engine.ts`). A fight has `seats[]`: each player with their own
   runes, staff, mana, equipment and counters; a player's unit id is their seat. `turn` says whose choice is
   awaited, `act(f, action, who)` refuses anyone else, monsters go for the nearest player. A fight alone is a
   party of one: the same code, and every hash is what it was before (a test holds the old digests).
2. *Server runs the fight* (`src/server/party.ts`). The server builds the fight from the members' **stored**
   saves, picks the seed, is the only one who accepts actions, and numbers them. Browsers send a choice, wait
   for it to come back accepted, replay it on their own copy — **lockstep** — and compare the hash of every
   tick with the server's; a difference is reported with its tick and the browser takes the fight again from
   the server's log.
3. *Server owns the result.* When the fight ends the server applies it (xp, loot, lessons "used in a fight",
   runes spent) to each member's save and stores it; the browser receives that save. While a fight is being
   gathered or runs, a save from the browser is refused (423), and afterwards the browser's older revision
   cannot overwrite the result. Nothing a browser sends reaches the reward: an action is rebuilt from its
   known fields, and messages only the server sends are ignored when a member sends them.

**Decisions taken where this page was silent** (4 Dec 2026, to be confirmed by Wesley):

- *Who starts.* Only the leader's bump starts a party fight, and only with a member close by. Anyone else's
  bump, or a leader with nobody near, is a fight alone, in the browser as before.
- *Leaving.* "Flee" in a party fight takes that one member out: they are settled at once (runes used, no
  reward) and the others fight on. If the last one standing leaves, it is an escape for those who left and a
  loss for those who were down.
- *Silent or gone.* 45 seconds of silence on your turn: the turn is waited (as this page said). From then on,
  and for a member whose connection dropped, a **caretaker** takes their turns (after 4 seconds, 1 second
  when offline): the staff if it reaches, else wait. It never spends their runes, never moves them, never
  leaves. The moment the member chooses again it steps aside. Coming back online returns you to the fight;
  either way you are paid like everyone else.
- *Party membership* survives a lost connection for 30 seconds; a leader who leaves hands over to the next
  member; a party of one is no party.
- *Spells of other members* reach your browser without their comments (comments are free text), and are
  never shown.
- *Invitations* are a member's number in and yes or no back: one open invitation per invited member, one
  every 2 seconds per inviter, 30 seconds before the same member can be asked again after a "no".
- A fight of 3,000 accepted actions is called off (nothing gained, nothing used up), and so is any fight in
  which the engine fails. A server restart loses running fights the same way: no save was touched yet.
- The testing game (staff) takes no part: party fights use the main save.

**Tests** (`npm test`, `npm run hosted`): party fights replayed from the action log give the same hashes in
every copy and on the server, in this process and in a separate one; an action from the wrong member, out of
turn or out of shape is refused and changes nothing; a member who disconnects or stays silent does not stall
the others; an injected difference is reported on the tick it happens; a browser cannot pay itself (save
refused during the fight, extra fields dropped, forged server messages ignored, stale revision refused);
four members play one fight end to end from four copies; two real browsers form a party, win a fight and
are both paid by the server. Not done: four real browsers in one Playwright run (two are).

## Step 3 — chests together

Two or more members open the same chest. They see one diagram, each other's picked changes (in their
callsign's colour), and the same frame playback after a try. Anyone can press "Try the lock"; the server
evaluates it (the network simulator is pure as well) and everyone in the room gets the reward once.
Talking is the preset phrases plus pointing: clicking a device or cable shows a marker to the others.

## Later

- World events on a schedule (a boss pack in Haven that needs several parties).
- A teacher's view: who is stuck on which lesson (the save already records tries, hints and reviews).
- More than one server process (only needed past a few hundred members online).
