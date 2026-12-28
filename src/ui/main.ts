// Boot, input and the frame loop.
import { app, S, persist } from './app.ts';
import { h, $, toast, panelOpen, closePanel, openPanel, button } from './dom.ts';
import { fitCanvas } from './gfx.ts';
import { ws, enterWorld, updateWorld, drawWorld, worldKey, worldClick, worldHover, tileToScreen, partyFightRefused } from './worldscene.ts';
import { fs, startFight, updateFight, drawFight, fightKey, fightClick, fightHover, inputReady, fightTileToScreen, netFightMessage, resumeNetFight } from './fightscene.ts';
import { botAction } from '../core/game/bot.ts';
import { makeItem } from '../core/game/items.ts';
import { Rng } from '../core/rng.ts';
import { openTitle, openSpellbook, openRunes, openShop, openCharacter, openHelp, openGuide, refreshHud, hubLink } from './panels.ts';
import { openChest } from './chests.ts';
import { openAcademy } from './academy.ts';
import { remote, initRemote, connectWorld, flushSaves, sendBusy, signOut, watchOtherTabs, tiered, refreshMe } from './remote.ts';
import { view, attachZoom, onZoom, zoomIn, zoomOut, zoomReset } from './zoom.ts';
import { askCallsign, openSay, openLibrary, renderParty, partyKey } from './online.ts';

function skeleton() {
  const vbar = (id: string, cls: string) => h('div', { class: 'vbar ' + cls }, h('i', { id }), h('span', { id: id + '-t' }));
  document.body.append(
    h('canvas', { id: 'view' }),
    h('div', { id: 'hud', hidden: true },
      h('div', { id: 'hud-card' }),
      h('div', { id: 'party', hidden: true }),
      h('div', { id: 'hud-buttons' },
        h('button', { class: 'btn small', id: 'btn-lessons', onclick: () => openAcademy() }, 'Lessons  L'),
        button('Spellbook  B', () => openSpellbook(), 'small'), button('Runes  R', () => openRunes(), 'small'),
        button('Character  C', () => openCharacter(), 'small'),
        remote.hosted ? button('Say  T', () => openSay(), 'small') : null, remote.hosted ? button('Library  K', () => openLibrary(), 'small') : null,
        button('Help  H', () => openHelp(), 'small'), button('Menu', () => openMenu(), 'small'))),
    h('div', { id: 'zoom-ctl', hidden: true },
      h('button', { class: 'btn small', title: 'Zoom out (−, wheel, pinch)', 'aria-label': 'Zoom out', onclick: () => zoomOut() }, '−'),
      h('button', { class: 'btn small', id: 'zoom-level', title: 'Back to the normal size', onclick: () => zoomReset() }, '100%'),
      h('button', { class: 'btn small', title: 'Zoom in (+, wheel, pinch)', 'aria-label': 'Zoom in', onclick: () => zoomIn() }, '+')),
    h('div', { id: 'hint', hidden: true, onclick: () => { if (app.mode === 'world' && !panelOpen()) openGuide(); } }),
    h('div', { id: 'fight-ui', hidden: true },
      h('div', { id: 'order' }),
      h('div', { id: 'vitals' }, vbar('v-hp', 'hp'), vbar('v-mana', 'mana')),
      h('div', { id: 'fight-bottom' }, h('div', { id: 'fwait', hidden: true, role: 'status' }), h('div', { id: 'finfo' }), h('div', { id: 'belt' }))),
    h('div', { id: 'toasts' }),
    h('div', { id: 'overlay', hidden: true }),
    h('div', { id: 'asks' }),
  );
}

function openMenu() {
  openPanel('MENU', h('div', { class: 'col' },
    button('Back to the game', () => closePanel(), 'primary'),
    button('Save and go to the title screen', () => { persist(); closePanel(); app.go.title(); }),
    remote.hosted ? button('Change my callsign', () => { void askCallsign(remote.me?.callsign ?? ''); }) : null,
    remote.hosted ? button('Sign out', () => { persist(); void signOut(); }, 'danger') : null,
    h('div', { class: 'mini', text: remote.hosted ? 'The game saves to your account by itself as you play.' : 'The game saves by itself as you play.' }),
    remote.hosted ? hubLink() : null), { id: 'menu' });
}

function typing(e: Event): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT');
}

function boot() {
  skeleton();
  const canvas = $('view') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d');
  if (!ctx) { document.body.textContent = 'This browser cannot draw the game (no 2D canvas).'; return; }

  app.go.hud = () => { refreshHud(); if (remote.hosted) renderParty(); showZoom(); };
  app.go.title = openTitle;
  app.go.startFight = startFight;
  app.go.spellbook = openSpellbook;
  app.go.runes = openRunes;
  app.go.shop = openShop;
  app.go.character = openCharacter;
  app.go.help = openHelp;
  app.go.chest = openChest;
  app.go.academy = openAcademy;
  app.go.toWorld = () => { enterWorld(); };

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape' && panelOpen()) { closePanel(); e.preventDefault(); return; }
    if (remote.hosted && !typing(e) && !e.repeat && partyKey(e.key)) { e.preventDefault(); return; }
    if (typing(e) || panelOpen() || !app.save) return;
    if ((app.mode === 'world' || app.mode === 'fight') && (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_')) {
      if (e.key === '-' || e.key === '_') zoomOut(); else zoomIn();
      e.preventDefault();
      return;
    }
    if (app.mode === 'fight') { if (fightKey(e)) e.preventDefault(); return; }
    if (app.mode !== 'world') return;
    if (worldKey(e, true)) { e.preventDefault(); return; }
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 'b') openSpellbook(); else if (k === 'r') openRunes(); else if (k === 'c') openCharacter(); else if (k === 'h') openHelp(); else if (k === 'l') openAcademy();
    else if (k === 'g') openGuide();
    else if (k === 't' && remote.hosted) openSay(); else if (k === 'k' && remote.hosted) openLibrary(); else return;
    e.preventDefault();
  });
  window.addEventListener('keyup', (e) => { worldKey(e, false); });
  window.addEventListener('blur', () => ws.keys.clear());

  // zoom: the wheel and a pinch come before the click handler, so a second finger is never taken for a tap
  const pinch = attachZoom(canvas, zoomable);
  onZoom(showZoom);
  const pos = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointermove', (e) => { const p = pos(e); if (app.mode === 'world') worldHover(p.x, p.y); else if (app.mode === 'fight') fightHover(p.x, p.y); });
  const press = (p: { x: number; y: number }) => { if (app.mode === 'world') worldClick(p.x, p.y); else if (app.mode === 'fight') fightClick(p.x, p.y); };
  // A mouse acts when it goes down. A finger acts when it lifts, and only if no second finger joined it and it did
  // not slide: otherwise the first finger of every pinch would also be a tap, and the player would walk off.
  let tap: { id: number; x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || panelOpen()) return;
    if (e.pointerType === 'touch') { tap = pinch.pinching() ? null : { id: e.pointerId, x: e.clientX, y: e.clientY }; return; }
    press(pos(e));
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!tap || e.pointerId !== tap.id) return;
    const still = Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 12;
    tap = null;
    if (still && !panelOpen()) press(pos(e));
  });
  canvas.addEventListener('pointercancel', () => { tap = null; });
  canvas.addEventListener('pointerleave', () => { ws.hover = null; fs.hover = null; });

  let lastDraw = 0;
  const frame = (ms: number) => {
    app.now = ms / 1000;
    if (remote.hosted) sendBusy(app.mode === 'fight' ? 1 : panelOpen() ? 2 : 0);
    if (app.save && app.mode === 'world') { if (remote.hosted) resumeNetFight(); updateWorld(); }
    else if (app.save && app.mode === 'fight') updateFight();
    // behind an open panel nothing needs 60 pictures a second
    const slow = panelOpen() || document.hidden;
    if (!slow || ms - lastDraw > 200) {
      lastDraw = ms;
      const v = fitCanvas(canvas);
      if (app.save && app.mode === 'fight' && fs.f) drawFight(ctx, v.w, v.h, v.dpr);
      else if (app.save && app.mode !== 'title') drawWorld(ctx, v.w, v.h, v.dpr);
      else { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#05070d'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  // for automated play-throughs and debugging; the game itself never reads this
  (window as unknown as Record<string, unknown>).__sw = {
    app, ws, fs, S, inputReady, toast, worldXY: tileToScreen, fightXY: fightTileToScreen, bot: botAction,
    /** Test shortcut: drops a piece of coded equipment into the pack, as a win sometimes does. */
    giveItem: (seed: number) => { const s = S(); const it = makeItem(s.nextId++, s.level, new Rng(seed)); s.items.push(it); persist(); return it; },
    remote,
  };
  void start();
}

/** Offline this is just the title screen. On the server edition: who am I, my saves, my callsign, then the world. */
async function start() {
  if (!remote.hosted) { openTitle(); return; }
  remote.onNotice = (text, kind) => toast(text, kind, 7000);
  // premium was paid for (or ended) while the game is open: the limits go (or come back) without a reload
  remote.onTier = () => {
    if (app.save) { tiered(app.save); persist(); }
    refreshHud();
    const free = !!remote.me?.free;
    toast(free ? 'Premium has ended: this is the free game again.' : 'Premium is on. The whole game is yours.', free ? 'bad' : 'good', 8000);
    if (!free && panelOpen() && document.querySelector('#members')) closePanel();
  };
  // coming back from the payment page: ask who this account is now
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshMe(); });
  remote.onParty = renderParty;
  remote.onFight = (m) => { if (m.t === 'pf-off' || (m.t === 'pf-no' && m.fid === 0)) partyFightRefused(); netFightMessage(m); };
  let timer = 0;
  remote.onChange = () => { if (!timer) timer = window.setTimeout(() => { timer = 0; app.go.hud(); }, 250); };
  const note = (text: string) => openPanel('', h('div', { class: 'title' }, h('div', { class: 'logo', text: 'SPELLWIRE' }), h('div', { class: 'tag', id: 'boot-note', text })), { modal: true, id: 'title' });
  note('Connecting…');
  const r = await initRemote();
  if (r === 'ok') watchOtherTabs();
  if (r === 'signedout') { window.location.href = '/auth/login'; return; }
  if (r === 'offline') { note('The Spellwire server did not answer. Reload the page to try again.'); return; }
  if (!remote.me?.callsign) await askCallsign();
  connectWorld();
  window.addEventListener('pagehide', flushSaves);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushSaves(); });
  openTitle();
}

boot();

function zoomable(): boolean { return (app.mode === 'world' || app.mode === 'fight') && !panelOpen() && !!app.save; }
function showZoom() {
  const el = document.getElementById('zoom-ctl');
  if (!el) return;
  el.hidden = !((app.mode === 'world' || app.mode === 'fight') && !!app.save); // panels cover it; only input waits for them
  const lv = document.getElementById('zoom-level');
  if (lv) lv.textContent = `${Math.round(view.zoom * 100)}%`;
}
