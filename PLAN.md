# Spellwire — where it stands

Rebuilt from scratch on 3 December 2026 from the earlier build's conversation log, with a cyber look and with a real teaching layer.

## Built

| Original session | Status |
|---|---|
| 1 Spell language: lexer, parser, checker | Done |
| 2 Compiler, metered VM, spellbook, enchanting, training dummy | Done |
| 3 Fight engine, monsters, equipment modifiers, replay check | Done |
| 3b Playable hub and arena | Done — isometric from the start, neon vector art |
| 4 Network simulator: switching, MAC learning and aging, spanning tree | Done |
| 5 VLANs, trunks, native VLAN, routers | Done |
| Ten chests on the real simulator, with frame playback | Done |
| Learning layer (proposed in the old log, never built) | Done: the Academy, 20 lessons (19 and 20 came in 0.3.0) |

## Decisions taken in this rebuild

- **Words unlock by writing Academy lessons, not by level.** Levels still make you stronger.
- A new game starts with one spell and no runes; lessons 1 and 2 pay the first two.
- Coded equipment only drops after the charm lesson, and never needs an idea that was not taught.
- Runes are used up; one empty rune makes a stack (50 / 100–150 / 200–300 by skill).
- Fights are turn-based with speed bars; the staff runs on mana.
- A field burns each monster at most 3 times at half strength; a stunned monster is immune for its next 2 turns.

## Server edition (members only, an online world without PvP)

Built on 3 Dec 2026 on Wesley's instruction: Keycloak sign-in for members, progress saved to the account,
callsigns, members visible to each other in the world, preset phrases, the public spell library, a
container with CI, and cluster manifests (labs-control `deploy/spellwire/`).

Party fights (step 2 of `docs/MMO.md`) were built on 4 Dec 2026: the engine takes up to four players, the
server runs a party fight and books its result into each member's save, browsers follow in lockstep. Released
to members in version 0.2.0 on 5 Dec 2026. Shared chests (step 3) are designed and not built.

A public front page and wiki were added on 4 Dec 2026 (Wesley: "a wicked cool front page … Play now … screenshots and
a wiki + teaser"): `/` with the teaser film and "Play now" for a signed-in member, `/wiki` built from the game's own
data, and the game moved to `/play`. Released in version 0.2.0 on 5 Dec 2026, on Wesley's "Yes, release": `/` and
`/wiki` are open to everyone, the game stays for members.

Versions since then (labs-control `deploy/spellwire/README.md`): 0.3.0 (6 Dec 2026) shields, familiars, Academy
lessons 19 and 20 and a beginner's guide; 0.4.0 a step-through debugger, live compute in the spellbook and familiar
spells; 0.4.1 zoom for the world and the fights; 0.4.2 fixes from playing 0.4.1 on a phone. The nightly backup of
the data volume to the bucket has been on since 5 Dec 2026.

## Not built yet

- Session 6: the chest **generator** and the 10,000-seed solver run, with difficulty gated by what the player has unlocked. The ten chests are hand-made; the solver exists and proves each one.
- Session 7: lockstep multiplayer over the simulated network (the simulator already carries data payloads for it). Lockstep itself now exists for party fights, over the server's WebSocket.
- Fights alone and lessons decided by the server, like party fights already are (until then a member can still edit their own save).
- Session 8: the final trial as a gate to New Game+ (the final pack already stands at the far east).
- Sound.
- A teacher's view of what each student finds hard (the save already records tries, hints and reviews per lesson).

## Things to tune by playing

- Monster strength per zone (a simple bot wins almost everything in zones 1–2 and most of zones 3–5; the final pack beats it).
- How many empty runes the lessons hand out (20, one per lesson written) against how many fights use them.
- The chest difficulty ratings: the game records tries, time, and the player's own difficulty and fun score per chest.
