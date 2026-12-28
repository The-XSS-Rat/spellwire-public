# Spellwire

A cyber-styled isometric monster-battler where **spells are programs** and **chests are network puzzles**.
One self-contained file, no server, no internet: build it and double-click `spellwire.html`.

```bash
npm install          # dev tools only (esbuild, typescript, playwright); the game has no runtime dependencies
npm run build        # writes spellwire.html
npm run serve        # builds and serves on http://localhost:4780
npm test             # unit tests (Node runs the TypeScript directly)
npm run e2e          # headless Chromium plays the game with mouse and keyboard
```

## What is in it

| Part | Where | What it does |
|---|---|---|
| Spell language | `src/core/lang` | Lexer, parser, checker with line:column messages and did-you-mean, compiler to bytecode, metered VM |
| Fights | `src/core/combat` | Deterministic fixed-tick engine, integer maths, seeded RNG, a state hash every tick, replay check after every fight |
| Academy | `src/core/learn` | 20 lessons in a fixed order; each idea is seen, repaired, written, then used in a fight. Words unlock by writing lessons |
| Progression | `src/core/game` | Runes made in stacks, skills that grow with use, loot, shop, equipment you wear by writing its charm, the world map |
| Network simulator | `src/core/net` | Frames, MAC learning and aging, VLAN access/trunk/native, spanning tree with timers, routers with ARP and TTL |
| Chests | `src/core/puzzles` | Ten broken networks, judged on the simulator; an exhaustive solver proves the shortest repair |
| Screen | `src/ui` | Canvas world and arena in neon vector art, panels in plain HTML |

Everything under `src/core` is pure: no clock, no `Math.random`, no decimals, no DOM. A test scans for that.

## How a student learns

Nobody is expected to just know how to program. A new game opens in the **Academy**:

1. **See it** — a worked spell, explained in four short paragraphs. Run it and the lines that ran light up.
2. **Repair it** — a broken spell with one fault. The checker names the line and column; test situations show "wanted" against "your spell".
3. **Write it** — your own spell from a plain-words goal. It is judged on behaviour in hidden situations, never on its text.
4. **Use it** — win a fight with a rune that uses the idea. This step finishes by itself.

Help comes in three sizes: where it goes wrong (always), which word is needed, and a worked example of a *different* problem. Never the answer.
A student who struggled gets a short review of that idea after 1, 3, 8 and 20 more fights. One who already knows can go straight to "Write it".

## Server edition

The same game served to signed-in members, with progress saved to their account and other members
visible in the world. `npm run build` also writes `dist/client/` and `dist/server.cjs`.

```bash
SW_BASE_URL=https://spellwire.hackxpert.com SW_OIDC_ISSUER=https://kc.hackxpert.com/realms/labs \
SW_SESSION_SECRET=… SW_DATA_DIR=/data node dist/server.cjs
```

Settings: `SW_BASE_URL`, `SW_OIDC_ISSUER`, `SW_SESSION_SECRET` (32+ characters, from a Secret) are required;
`SW_OIDC_CLIENT_ID` (spellwire), `SW_ROLES` (member,coach,admin), `SW_STAFF_ROLES` (coach,admin), `SW_DATA_DIR`,
`PORT` have defaults. `SW_HUB_TOKEN` (32+ characters, from a Secret) lets Rat Pack read progress, see `docs/HUB-PROGRESS.md`; without it that route is off. `npm run hosted` plays it with two members in two browsers against a stand-in Keycloak.
How it becomes a full online world is in `docs/MMO.md`.

**Front page and wiki.** `/` is a public page: the teaser film, eight screenshots, what the game is, and at the top
right "Play now" for a signed-in member or "Members: sign in" for anyone else. `/wiki` holds ten public pages written
from the game's own data (`src/site/pages.ts`): the language, compute, fights, monsters, the Academy, runes and gear,
chests, playing together, controls. No lesson answers and no chest solutions are in them. The game itself lives at
`/play`, behind the sign-in, with everything under `/api`.

The pictures and the film in `site/media/` are made by playing the real game, and are kept in the repository:

```bash
node build.mjs && node tools/site/capture.mjs   # eight screenshots; five silent clips into report/teaser/clips
node tools/site/teaser.mjs                      # cuts the clips to a score it synthesises itself: teaser.webm, poster.jpg
```

Both run in headless Chromium and need nothing else installed. The score is original: oscillators and noise, written
in `tools/site/teaser.html`.

**Parties.** Click another member to invite them (up to 4; they say yes or no). When the leader walks into a
pack, members within 6 tiles are asked to join. A party fight runs on the server (`src/server/party.ts`): it
builds the fight from the stored saves, accepts and numbers every action, and writes xp, drops and lesson
marks into each save itself. Browsers replay the accepted actions on their own engine and compare the hash of
every tick. A member who is silent or offline is covered by a caretaker that uses the staff only.

## Playing

- Walk: arrow keys / WASD, or click. Bump into monsters, buildings and chests.
- `L` lessons · `B` spellbook · `R` runes · `C` character · `H` help · `Esc` closes.
- Fight: click a lit tile to step (up to 2), `1`–`6` picks a rune, `0` the staff, click a target, `Space` waits, `F` changes speed.

## The numbers

- A rune has 200 compute. Each instruction costs 1, each effect 10, power `P` on one monster costs `P + P²/50` on the running total; further monsters are half price. A spell that cannot pay fizzles.
- The speed bar after a cast is `(10 + compute/10) × 100 / speed` ticks.
- Damage order: base → flat → summed % → multipliers → cap → enemy defence → enemy resist % → minimum.
- One empty rune makes 50 runes, then 100–150, then 200–300 as the skill for that spell type grows.

## Tests

`npm test` runs the unit suites: language (bad spells with hand-written expected messages, 20,000 random legal spells, 200,000 junk inputs),
VM (exact compute costs, runaway spells stopping exactly at budget for budgets 0–500), fights (400 random fights replaying bit-identically,
the same fights in a separate process), loot, the curriculum (every lesson is fair and uses no word before it is taught),
the network simulator (hand-written frame traces, written before the code), and the chests (the solver's proofs).

The server suites add sign-in, saves, the live world, the public pages (every link and picture is there, the game is
not, the film can be fetched in ranges), and party fights: lifecycle of a party, lockstep with two and four copies,
refusals, a member dropping out or staying silent, and that a browser cannot pay itself from a party fight.

`npm run e2e` runs the smoke play-through; `npm run journey` plays the whole game like a new student — 112 steps with real mouse and keyboard — and writes `report/journey/index.html` with a screenshot per step and a film.

## License

Spellwire's source is public under the [PolyForm Noncommercial License 1.0.0](LICENSE).

- **You may** read it, run it, study it, change it and share it, for any noncommercial purpose: personal play,
  hobby projects, research, and use by schools, charities and public institutions.
- **You may not** use it commercially. That covers selling or reselling it or a changed copy of it, hosting it as a
  paid service, and putting it inside a paid product, course or training.
- Anyone you pass a copy to must get the license and the `Required Notice:` line in [NOTICE](NOTICE) with it.

This is a source-available license, not an OSI-approved open-source one, because it limits commercial use.
For a commercial license, write to info@thexssrat.com. The name "Spellwire" and the hosted game at
spellwire.hackxpert.com are not covered by the license.
