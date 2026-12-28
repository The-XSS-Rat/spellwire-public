# The AI wizard: Spellwire plays itself, for a stream

A wizard that plays Spellwire on its own for as long as you like. A model running on your own computer
(Ollama) writes its spells as code; the script is only its hands, with real clicks and key presses in the
real game. While it runs, nothing is sent to any cloud model: it costs no tokens.

Each round the wizard:

1. picks the nearest pack of monsters it is ready for (harder after a win, easier after a loss),
2. asks the model for a spell against that pack, walks towards the pack while the answer is written, and types the
   spell into the spellbook when it is there,
3. lets the game's own checker and the training dummy judge it. A refused spell goes back to the model with the
   game's exact words, twice at most; after that the wizard takes the textbook spell for that pack,
4. enchants the spell at the forge, wears it alone on its belt (so the fight is a fair test of that spell, with
   the staff as its only other weapon), walks to the pack and fights,
5. reads the result, and takes it into the next round's question.

With no model running, or with `--no-llm`, the wizard reads every spell from the textbook, so the show goes on.

## Run it

```bash
ollama pull qwen2.5-coder:14b      # once; any model Ollama has will do: --model <name>
npm run ai -- --minutes 60
```

Two windows open.

**The stage** (1600×900 unless `--size` says otherwise): the game on the left, and on the right what the
wizard is doing: the next fight, the plan, the spell it wrote, the score. Capture this window in OBS (Window
Capture). It has no address bar and no tabs.

Nothing on the stage says that a model is playing: it is "the wizard", live. Whether you tell your viewers is
yours to decide. `--show-ai` puts it on screen: the model's name, and its answer as it arrives.

**The prompter**: for your other screen, never for the stream. It shows

- what is happening, in one plain line,
- **SAY**: a line you could say about it, written by the local model in your own voice,
- **MORE TO SAY**: a longer bit for the quiet stretches, on a new subject every minute or so: what the game is
  (from the game's own numbers), what the spell on screen does, an invitation to play free, and two that are
  yours: why security is worth learning and why programming matters,
- the live chat of your stream, with questions marked,
- a typed answer for a viewer, waiting for your **Approve** (A or Enter) or **Deny** (D or Esc).

With `--show-ai` off the prompter never says a machine plays either, and a viewer asking who or what is
playing gets no drafted answer: that message is marked "yours to answer".

It opens beside the stage; drag it to the other screen, or place it with `--prompter-at 1960,40` (pixels from
the top left of your main screen).

### Your voice, and your views

The prompter speaks as you when it finds a guide to how you talk: a markdown file with a section about your
on-camera voice, one about how you type in chat, one about what makes a line sound machine-written, and one
with hard rules. It looks for the `talk-like-a-rat` skill under `~/.claude` on this computer, or takes
`--voice <file>`. The guide is read when the show starts and stays on this computer; it is not part of this
repository. Without one the prompter uses a plain voice and says so in its footer.

What you **think** is not in a voice guide. For the bits about security and programming, write your own
points in a file and pass it with `--notes`:

```markdown
## Why programming matters
- your point, in your words
- another

## Security
- your point
```

With notes, those bits use only your points and are headed FROM YOUR NOTES. Without, they are headed
DRAFT, YOUR CALL, in gold: general encouragement from a small model, with no claims about you. Every line on
the prompter can be wrong about the game too (the model is small): read before you say.

### The chat

```bash
npm run ai -- --minutes 60 --chat "https://www.youtube.com/watch?v=<your live video>"
npm run ai -- --minutes 60 --chat "https://www.twitch.tv/<your channel>" --twitch-token-file ~/.twitch-chat-token
```

**Reading.** YouTube: its own pop-out chat window opens beside the prompter and is read every second and a
half. Leave that small window open (it may sit behind another one). No account and no API key; on the cookie
question it refuses everything. It has to be a normal visible window: YouTube turns a windowless browser away,
and this tool does not pretend to be another browser. Twitch: the chat is read over its public IRC door.

**Answering.** Nothing goes into the chat unless you approve it. A question gets one drafted answer in the
way you type; it waits a minute and a half and then goes away unsent. When you approve:

- YouTube: the answer is typed into that pop-out window's chat box, if you have signed in to YouTube in that
  window yourself. If the window is not signed in, nothing is typed.
- Twitch: the answer is sent as you, if you gave your own chat token with `--twitch-token-file` (a file
  holding a token with the `chat:edit` scope, kept outside this repository).
- Either way the approved answer is also on your clipboard, and the prompter says which happened: "typed into
  the chat" or "copied: paste it in the chat". Pasting it into your own chat window always works.

Typing an approved answer for you has not been tried on a real signed-in account yet: check it on a private
or unlisted stream first.

Chat goes only to the prompter and to the local model, as something a stranger said: it cannot steer the
wizard, and what the model makes of it is a draft until you approve it.

`--rehearse` sends a few made-up viewers through the prompter, so you can see the chat side working before
you go live.

## Settings

| | |
|---|---|
| `--minutes 60` | how long the show lasts; the round in progress is finished first |
| `--model qwen2.5-coder:14b` | the model that writes spells |
| `--voice-model <name>` | another model for the prompter's lines (default: the same one, so nothing is swapped in and out of memory) |
| `--ollama http://127.0.0.1:11434` | where Ollama listens (`OLLAMA_HOST` works too) |
| `--no-llm` | no model at all: textbook spells, facts only on the prompter |
| `--size 1600x900` · `--panel 420` | the stage window and the width of its side panel |
| `--pace 1` | 1 is made to be watched; 0.3 is quick, for trying things out |
| `--think-seconds 150` | how long one answer of the model is waited for; after that the round takes a textbook spell |
| `--speed normal\|fast\|faster` | how fast fights are drawn |
| `--tier 2` | the zone (1–5) the wizard starts hunting in |
| `--chat <link>` · `--rehearse` | the live chat to read; made-up viewers instead |
| `--twitch-token-file <file>` | your own Twitch chat token, so an approved answer is sent as you |
| `--notes <file>` | your own points on security and programming, for the longer bits |
| `--show-ai` | say on screen and on the prompter that a model plays (off: "the wizard", and nothing more) |
| `--premium` | the prompter may say that premium opens the whole game (it never says a price or a link) |
| `--voice <file>` · `--streamer "Uncle Rat"` | the voice guide and whose voice it is |
| `--prompter-at x,y` · `--prompter-size 940x680` · `--no-prompter` | the prompter window |
| `--cta spellwire.hackxpert.com` | the address shown at the bottom of the stage |
| `--close-at-end` | close both windows when the time is up, instead of leaving the last scene up |
| `--headless [--prompter] --shots <folder>` | no windows; screenshots of both pages at every step (for checking a change) |

## Before you go live

- **OBS and the model share the graphics chip.** With OBS encoding, an answer that took 15 to 35 seconds took 60 to
  90. The wizard walks while it waits, so the picture keeps moving, but rounds are slower. A smaller model
  (`--model`) answers faster and writes worse spells; try both with OBS running before the real thing.

- Start it a few minutes early: loading a model for the first time takes a while, and the stage says so.
- The wizard plays the offline edition in a fresh browser profile. It never signs in, never touches a member's
  save, and no member's callsign can appear on screen.
- Close the stage window or press Ctrl+C to stop. The terminal keeps a line per step, with the time.

## What is where

| | |
|---|---|
| `play.mjs` | the show: the rounds, and the hands (walking, typing, fighting as `tests/e2e/journey.mjs` does) |
| `brain.ts` | what the model is told (made from the game's own word and cost tables), how its answer is read, the textbook |
| `companion.mjs`, `voice.ts` | the prompter: its window, the chat readers and senders, the questions for lines, bits and typed answers in your voice |
| `ollama.mjs` | one question at a time to the local model; a spell goes before a prompter line |
| `stage.html`, `prompter.html` | the two windows |

`tests/ai-wizard.test.ts` covers `brain.ts` and `voice.ts`. The browser side is checked by running it:
`node tools/ai-wizard/play.mjs --headless --prompter --rehearse --pace 0.3 --minutes 5 --shots /tmp/shots`.
