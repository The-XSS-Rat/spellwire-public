# Progress for Rat Pack

Rat Pack (`me.thexssrat.com`) is the hub. It asks each site for one account's progress, server to server. This is Spellwire's answer.

```
GET /api/internal/progress?sub=<Keycloak subject, realm labs>
Authorization: Bearer <SW_HUB_TOKEN>
```

```json
{
  "lessons_done": [{ "lesson": "hit", "title": "Your first spell", "completed_at": "2026-12-26T16:00:00.000Z" }],
  "totals": { "lessons": 20 }
}
```

| Status | Means |
|---|---|
| 200 | The account has a saved game. `lessons_done` may be empty. |
| 400 | `sub` is missing or malformed |
| 401 | no token, or the wrong one |
| 404 | this account has no saved game here |
| 405 | not a GET |
| 503 | `SW_HUB_TOKEN` is not set: the route is off |

- **Not self-reported.** The browser's "written" mark is not enough. The server judges the spell in the spellbook again, with the
  Academy's own judge, and records the lesson only when it passes (`src/core/learn/verify.ts`). A recorded lesson stays recorded.
- `completed_at` is when the server first saw the proof. It is `null` for a lesson written before the server kept count.
- A lesson from before that whose spell was changed or removed since is not reported until the student writes it again
  ("Check it" on the lesson's third step puts the spell back).
- Identifier in Rat Pack's scheme: `spellwire:lesson:<lesson>`.
- Levels, xp, wins and chests are **not** reported: the browser works them out, so they are the player's own word.
- No name, callsign or e-mail is in the answer, and the subject asked for is not logged. Accounts are stored under a hash of it.
- Spellwire is optional. Rat Pack must not show "not played" as missing progress.
