// The companion: a prompter window for the streamer's other screen. It shows what the wizard is doing, a line the
// streamer could say about it and longer bits for the quiet stretches (written by the local model in the streamer's own
// voice), the live chat, and a typed answer for a viewer. Everything is a draft on a private screen. One thing can leave
// it: a chat answer the streamer approved, which is then typed into the chat (or left on the clipboard to paste).
import { chromium } from 'playwright';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { voiceGuide, midShowGuide, chatGuide, dropGreeting, tooAlike, PLAIN_VOICE, systemPrompt, chatSystemPrompt, gameFacts, sayPrompt, chatPrompt, topicPrompt, TOPICS, cleanLine, cleanBit, cleanChat, plainLine, mentionsAi, asksWhoPlays, worthAnswering, chatSource, parseIrc } from './voice.ts';

/** The "how I talk" guide: the file given, or the talk-like-a-rat skill when this computer has it. Null: plain voice. */
export function findVoiceFile(given) {
  if (given) return existsSync(given) ? given : null;
  const roots = [[join(homedir(), '.claude/plugins/synced'), 'talk-like-a-rat/skills/talk-like-a-rat/SKILL.md'], [join(homedir(), '.claude/skills/synced'), 'talk-like-a-rat/SKILL.md']];
  for (const [root, rest] of roots) {
    let dirs = [];
    try { dirs = readdirSync(root); } catch { continue; }
    for (const d of dirs) { const f = join(root, d, rest); if (existsSync(f)) return f; }
  }
  return null;
}

/** Reads the chat messages on YouTube's pop-out chat page. Runs inside that page. */
export const readYouTubeChat = () => [...document.querySelectorAll('yt-live-chat-text-message-renderer, yt-live-chat-paid-message-renderer')].slice(-60)
  .map((e) => ({ id: e.id || '', author: (e.querySelector('#author-name')?.textContent ?? '').trim(), text: (e.querySelector('#message')?.textContent ?? '').trim() }))
  .filter((m) => m.id && m.author && m.text);

/**
 * YouTube: its own pop-out chat window, opened beside the prompter and read every second and a half. No account, no key.
 * The window has to be a normal, visible one: YouTube turns a windowless browser away, and this does not pretend to be another.
 * An approved answer is typed into that window's chat box when the streamer has signed in there; signing in is theirs to do.
 */
async function watchYouTube(id, onMessage, say, { headless, at }) {
  const none = { stop: async () => {}, send: async () => 'no chat window' };
  if (headless) { say('chat: YouTube chat needs a visible window, so it is not read in a --headless run'); return none; }
  const browser = await chromium.launch({ headless: false, args: ['--window-size=420,640', `--window-position=${at[0]},${at[1]}`] });
  const ctx = await browser.newContext({ locale: 'en-US', viewport: null });
  const page = await ctx.newPage();
  let stopped = false, timer = null, first = true, quiet = 0;
  const stop = async () => { stopped = true; if (timer) clearTimeout(timer); await browser.close().catch(() => {}); };
  try {
    await page.goto(`https://www.youtube.com/live_chat?is_popout=1&v=${id}&hl=en`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    if (new URL(page.url()).hostname === 'consent.youtube.com') {
      // the cookie question: say no to everything that can be refused
      await page.getByRole('button', { name: /reject all/i }).first().click({ timeout: 10000 });
      await page.waitForURL(/youtube\.com\/live_chat/, { timeout: 20000 });
    }
  } catch (e) {
    say(`chat: YouTube's chat window did not open (${String(e.message ?? e).split('\n')[0]})`);
    await stop();
    return none;
  }
  say(`chat: reading the YouTube live chat of ${id} (leave its small window open; sign in there yourself if approved answers should be typed for you)`);
  page.on('close', () => { if (!stopped) { stopped = true; say('chat: the YouTube chat window was closed, so the chat is no longer read'); } });
  const tick = async () => {
    if (stopped) return;
    try {
      const got = await page.evaluate(readYouTubeChat);
      for (const m of got) onMessage(m, first);
      if (got.length) { first = false; quiet = 0; }
      else if (++quiet === 40) say(`chat: nothing in the YouTube chat for a minute. The page says: ${(await page.evaluate(() => (document.body.innerText || '').slice(0, 80).replace(/\s+/g, ' '))) || 'nothing'}`);
    } catch { /* the page is between two loads: the next look will do */ }
    timer = setTimeout(tick, 1500);
  };
  timer = setTimeout(tick, 1500);
  /** Types an approved answer into the chat box and sends it. Without a signed-in chat box it says so, and nothing is typed. */
  const send = async (text) => {
    if (stopped) return 'the chat window is closed';
    const box = page.locator('yt-live-chat-text-input-field-renderer #input').first();
    if (!(await box.count()) || !(await box.isVisible().catch(() => false))) return 'that chat window is not signed in';
    await box.click();
    await page.keyboard.insertText(text);
    await page.keyboard.press('Enter');
    return 'sent';
  };
  return { stop, send };
}

/** Twitch: its chat is plain IRC. Reading needs no account; sending an approved answer needs the streamer's own chat token. */
async function watchTwitch(channel, onMessage, say, tokenFile) {
  let token = '', login = '';
  if (tokenFile) {
    try {
      token = readFileSync(tokenFile, 'utf8').trim().replace(/^oauth:/i, '');
      const r = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { authorization: `OAuth ${token}` }, signal: AbortSignal.timeout(8000) });
      const who = r.ok ? await r.json() : null;
      if (who && typeof who.login === 'string' && Array.isArray(who.scopes) && who.scopes.includes('chat:edit')) login = who.login;
      else { token = ''; say('chat: that Twitch token is not valid or lacks chat:edit, so approved answers are copied for you to paste'); }
    } catch { token = ''; say('chat: the Twitch token could not be read or checked, so approved answers are copied for you to paste'); }
  }
  let ws = null, stopped = false, retry = 0, joined = false;
  const open = () => {
    ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
    ws.addEventListener('open', () => {
      ws.send('CAP REQ :twitch.tv/tags');
      if (token) ws.send(`PASS oauth:${token}`);
      ws.send(`NICK ${token ? login : `justinfan${10000 + Math.floor(Math.random() * 80000)}`}`);
      ws.send(`JOIN #${channel}`);
      retry = 0; joined = true;
      say(`chat: reading twitch.tv/${channel}${token ? `, and typing approved answers as ${login}` : ''}`);
    });
    ws.addEventListener('message', (ev) => {
      for (const line of String(ev.data).split('\r\n')) {
        if (line.startsWith('PING')) { ws.send(line.replace('PING', 'PONG')); continue; }
        const m = parseIrc(line);
        if (m) onMessage(m, false);
      }
    });
    ws.addEventListener('close', () => { joined = false; if (!stopped) setTimeout(open, Math.min(30000, 2000 * ++retry)); });
    ws.addEventListener('error', () => {});
  };
  open();
  return {
    stop: async () => { stopped = true; try { ws?.close(); } catch { /* already closed */ } },
    send: async (text) => {
      if (!token) return 'no Twitch chat token was given';
      if (!joined || !ws || ws.readyState !== 1) return 'the chat connection is down';
      ws.send(`PRIVMSG #${channel} :${text.replace(/[\r\n]+/g, ' ').slice(0, 400)}`);
      return 'sent';
    },
  };
}

/**
 * Opens the prompter. `llm` is the shared queue to the local model (ollama.mjs); `modelOn()` says whether it is still there.
 * `show` says how the show is presented (voice.ts): with `show.ai` false no line, bit or answer says a machine plays.
 * Returns happened(kind, fact, detail) for the show to call, spell(src) for the spell on screen, and close().
 */
export async function openCompanion({ origin, at = [1700, 40], size = [940, 680], headless = false, llm, model, modelOn, show, voiceFile = '', notesFile = '', streamer = 'Uncle Rat', chat = '', twitchTokenFile = '', rehearse = false, bitEveryMs = 75000, say = () => {} }) {
  const url = `${origin}/tools/ai-wizard/prompter.html`;
  let browser = null, ctx, page, profile = '';
  if (headless) {
    browser = await chromium.launch();
    ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1 });
    page = await ctx.newPage();
    await page.goto(url);
  } else {
    profile = mkdtempSync(join(tmpdir(), 'spellwire-prompter-'));
    ctx = await chromium.launchPersistentContext(profile, { headless: false, viewport: null, permissions: ['clipboard-write'], args: [`--app=${url}`, `--window-size=${size[0]},${size[1]}`, `--window-position=${at[0]},${at[1]}`] });
    page = ctx.pages()[0] ?? await ctx.newPage();
    if (!page.url().startsWith(origin)) await page.goto(url);
  }
  await page.waitForFunction(() => !!window.prompter, null, { timeout: 20000 });
  const ui = (fn, ...args) => page.evaluate(([f, a]) => window.prompter[f](...a), [fn, args]).catch(() => {});

  const file = findVoiceFile(voiceFile);
  let guide = PLAIN_VOICE, typing = '';
  if (file) { try { const md = readFileSync(file, 'utf8'); guide = voiceGuide(md); typing = chatGuide(md); } catch { /* unreadable: the plain voice */ } }
  let notes = '';
  if (notesFile) { try { notes = readFileSync(notesFile, 'utf8'); } catch { say(`prompter: your notes file could not be read (${notesFile})`); } }
  const facts = gameFacts(show);
  const system = systemPrompt(midShowGuide(guide), streamer, facts, show.ai);   // in the middle of the show
  const edges = systemPrompt(guide, streamer, facts, show.ai);                // its first and last line, where a greeting belongs
  const chatSystem = chatSystemPrompt(typing, streamer, facts, show.ai);
  /** A line that lets slip what the show does not say is not put up. */
  const fits = (text) => !!text && (show.ai || !mentionsAi(text));
  say(file ? `prompter: voice from ${file}` : 'prompter: no voice guide found (--voice <file>), so a plain voice');
  if (notesFile && notes) say('prompter: your own notes are used for the bits about security and programming');
  await ui('set', 'voice', `${file ? `voice: ${streamer}, from your own guide` : 'voice: plain (no guide found)'} · ${notes ? 'your notes' : 'no notes file: opinion bits are drafts'} · ${modelOn() ? model : 'no model: facts only'}`);

  const shown = [];           // every line put up, for whoever wants to check
  const seen = new Set();     // chat messages already shown
  let now = 'The show is about to start', spellNow = '';
  let pending = null, pendingChat = null, busy = false, closed = false, turn = 0, topicAt = 0, lastBit = Date.now(), bitTimer = null;
  let draft = null, draftNo = 0, draftTimer = null;     // the typed answer waiting for a verdict

  let chatLink = { stop: async () => {}, send: async () => 'no chat is connected' };
  await page.exposeFunction('prompterVerdict', async (id, verdict) => {
    if (!draft || draft.id !== id) return;
    const d = draft;
    draft = null;
    if (draftTimer) clearTimeout(draftTimer);
    if (verdict !== 'approve') { say(`chat: answer to ${d.author} denied`); void pump(); return; }
    let how = 'no chat is connected';
    try { how = await chatLink.send(d.text); } catch (e) { how = String(e.message ?? e).split('\n')[0]; }
    say(how === 'sent' ? `chat: answer to ${d.author} typed into the chat` : `chat: answer to ${d.author} approved, not typed (${how}): it is on the clipboard`);
    await ui('replyState', how === 'sent' ? 'typed into the chat ✓' : `copied: paste it in the chat (${how})`, true);
    void pump();
  });

  async function pump() {
    if (busy || closed) return;
    busy = true;
    try {
      while (!closed && (pending || (pendingChat && !draft))) {
        if (pending) {
          const e = pending;
          pending = null;
          let text = null;
          if (modelOn()) {
            const edge = e.kind === 'start' || e.kind === 'end';
            try {
              // a line that begins like a recent one is asked for once more, from another angle; then the plain fact will do
              for (let go = 0; go < 2 && !text; go++) {
                const a = await llm.line(model, [{ role: 'system', content: edge ? edges : system }, { role: 'user', content: sayPrompt(e, turn++) }]);
                if (!a) break;
                const line = edge ? cleanLine(a) : dropGreeting(cleanLine(a));
                if (fits(line) && !tooAlike(line, shown)) text = line;
              }
            } catch (err) { say(`prompter: no line from the model (${String(err.message ?? err).split('\n')[0]})`); }
          }
          if (!text && !pending) text = plainLine(e);   // no model, or a spell was waiting: the plain fact, unless something newer came
          if (text) { shown.push(text); await ui('say', text); }
          continue;
        }
        const m = pendingChat;
        pendingChat = null;
        if (!modelOn()) continue;
        try {
          const a = await llm.line(model, [{ role: 'system', content: chatSystem }, { role: 'user', content: chatPrompt(m, now) }], { predict: 70 });
          const text = a ? cleanChat(a) : '';
          if (!fits(text)) continue;
          draft = { id: ++draftNo, author: m.author, text };
          shown.push(`[chat → ${m.author}] ${text}`);
          await ui('reply', draft.id, m.author, m.text.length > 70 ? `${m.text.slice(0, 67)}...` : m.text, text);
          // an answer nobody judged in a minute and a half is stale: it goes, and nothing was typed
          const mine = draft.id;
          draftTimer = setTimeout(() => { if (draft && draft.id === mine) { draft = null; void ui('dropReply'); void pump(); } }, 90000);
        } catch { /* no answer this time */ }
      }
      // a longer bit when it has been quiet for a while
      if (!closed && modelOn() && !pending && Date.now() - lastBit > bitEveryMs) {
        lastBit = Date.now();
        let ask = null;
        for (let i = 0; i < TOPICS.length && !ask; i++) ask = topicPrompt(TOPICS[topicAt++ % TOPICS.length], { spell: spellNow, notes, address: show.address });
        if (ask) {
          try {
            const a = await llm.line(model, [{ role: 'system', content: system }, { role: 'user', content: ask.prompt }], { predict: 190 });
            const text = a ? cleanBit(a) : '';
            if (fits(text)) { shown.push(`[${ask.label}] ${text}`); await ui('more', ask.label, text, ask.draft); }
          } catch { /* no bit this time */ }
        }
      }
    } finally { busy = false; }
  }
  bitTimer = setInterval(() => void pump(), 5000);

  const onChat = (m, backlog) => {
    if (closed || seen.has(m.id)) return;
    seen.add(m.id);
    if (seen.size > 4000) seen.delete(seen.values().next().value);
    // who or what is playing is the streamer's own to answer when the show does not say: no draft is made for it
    const own = !show.ai && asksWhoPlays(m.text);
    const question = !own && worthAnswering(m.text);
    void ui('chat', m.author, m.text, backlog ? '' : own ? 'own' : question ? 'q' : '');
    if (question && !backlog) { pendingChat = m; void pump(); }
  };

  const source = chat ? chatSource(chat) : null;
  if (chat && !source) say(`chat: "${chat}" is not a YouTube or Twitch address I can read`);
  await ui('set', 'chat-cap', source ? `CHAT · ${source.kind}` : rehearse ? 'CHAT · rehearsal, made-up viewers' : 'CHAT · none yet (start with --chat <link to your stream>)');
  if (source) chatLink = source.kind === 'youtube' ? await watchYouTube(source.id, onChat, say, { headless, at: [at[0] + size[0] + 12, at[1]] }) : await watchTwitch(source.channel, onChat, say, twitchTokenFile);

  return {
    shown,
    /** Something happened in the show: the fact goes up at once, a line to say about it follows. */
    happened(kind, fact, detail = '') {
      if (closed) return;
      now = fact;
      void ui('set', 'now', fact);
      pending = { kind, fact, detail };
      void pump();
    },
    /** The spell on screen, for the bit that explains it. */
    spell(src) { spellNow = String(src ?? ''); },
    /** For trying the prompter without a stream: a chat message as if a viewer wrote it. */
    pretendChat(author, text) { onChat({ id: `pretend-${seen.size}`, author, text }, false); },
    page,
    async close() {
      closed = true;
      if (bitTimer) clearInterval(bitTimer);
      if (draftTimer) clearTimeout(draftTimer);
      await chatLink.stop().catch(() => {});
      await ctx.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
      if (profile) rmSync(profile, { recursive: true, force: true });
    },
  };
}
