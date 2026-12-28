// Panels that only exist on the server edition: pick a callsign, say a phrase, the public spell library.
import { app, S, persist } from './app.ts';
import { h, $, clear, toast, openPanel, closePanel, button } from './dom.ts';
import { sigilCanvas } from './gfx.ts';
import { remote, setCallsign, say, libraryList, libraryDo, invite, answerInvite, answerJoin, leaveParty, amLeader, inParty, hiscores } from './remote.ts';
import type { LibraryItem, Other } from './remote.ts';
import { MONSTERS } from '../core/combat/monsters.ts';
import { MAX_PARTY } from '../core/combat/engine.ts';
import { PARTY_NEAR } from '../core/game/party.ts';
import { build } from '../core/lang/compiler.ts';
import { unlocked, keepSpell, MAX_LEVEL } from '../core/game/progress.ts';
import { LESSONS } from '../core/learn/lessons.ts';

/** Asks for a callsign until the server accepts one. Members have no names here; this is what others see. */
export function askCallsign(current = ''): Promise<void> {
  return new Promise((resolve) => {
    const input = h('input', { class: 'text', id: 'callsign-input', maxlength: '16', autocomplete: 'off', spellcheck: 'false', value: current, placeholder: 'your callsign' }) as HTMLInputElement;
    const err = h('div', { class: 'res bad', id: 'callsign-error', hidden: true });
    const go = async () => {
      const why = await setCallsign(input.value.trim());
      if (why) { err.hidden = false; err.textContent = why; return; }
      closePanel(true);
      resolve();
    };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') void go(); });
    openPanel('CALLSIGN', h('div', { class: 'col callsign' },
      h('div', { class: 'banner' }, h('b', { text: 'Pick a callsign.' }), ' Others see it over your head. 3–16 letters, digits, _ or -; start with a letter.'),
      input, err, h('div', { class: 'row' }, button(current ? 'Change it' : 'Enter the world', () => void go(), 'primary big'), current ? button('Cancel', () => { closePanel(true); resolve(); }) : null)), { modal: true, id: 'callsign' });
    window.setTimeout(() => input.focus(), 30);
  });
}

/** The hiscores: every player by total skill level. Numbers, no prose. */
export async function openHiscores() {
  const body = h('div', { class: 'col hiscores' }, h('div', { class: 'mini', text: 'Loading…' }));
  openPanel('HISCORES', body, { id: 'hiscores' });
  const hs = await hiscores();
  clear(body);
  if (!hs) { body.appendChild(h('div', { class: 'mini', text: 'The board could not be read. Try again.' })); return; }
  body.appendChild(h('table', { class: 'help-table' },
    h('tr', null, ['#', 'wizard', 'total', 'level'].map((t) => h('th', { text: t }))),
    hs.rows.map((r) => h('tr', { class: r.you ? 'you' : '' }, [String(r.rank), r.callsign, String(r.total), String(r.level)].map((t) => h('td', { text: t }))))));
  if (hs.you && !hs.rows.some((r) => r.you)) body.appendChild(h('div', { class: 'mini', id: 'hiscores-you', text: `You: #${hs.you.rank} of ${hs.players} · total ${hs.you.total}` }));
}

/** What the free game leaves out and how membership is had, in a few lines. */
export function openMembers() {
  const me = remote.me;
  if (!me) return;
  openPanel('MEMBERS', h('div', { class: 'col members' },
    h('div', { class: 'banner' }, h('b', { text: me.free ? `Free game: level ${me.freeLevel}, lessons 1–${me.freeLessons}.` : 'You are a member.' }), me.free ? ' Xp past the limit is kept.' : ' The whole game is yours.'),
    h('ul', { class: 'perks' }, [`All ${LESSONS.length} lessons`, 'Every spell: bursts, beams, fields, curses, capture, shields, familiars', 'Coded gear: write its charm, wear its magic', `Level ${MAX_LEVEL}, all five zones`].map((t) => h('li', { text: t }))),
    h('div', { class: 'mini', text: `Membership: an invite from Uncle Rat, the Endless community${me.join ? (me.join === '/premium' ? ', or premium' : ', or a monthly membership') : ''}. ${me.join === '/premium' ? 'Premium switches on by itself once paid.' : 'Once you are a member, sign out and in again.'}` }),
    h('div', { class: 'row' }, me.join ? h('a', { class: 'btn primary', id: 'join-link', href: me.join, target: '_blank', rel: 'noopener noreferrer' }, me.join === '/premium' ? 'Get premium' : 'Become a member') : null, button('Close', () => closePanel()))), { id: 'members' });
}

/** The preset phrases: the only way to talk, so there is nothing to moderate. */
export function openSay() {
  if (!remote.me) return;
  const grid = h('div', { class: 'phrases' }, remote.me.phrases.map((p, k) => button(p, () => { say(k); closePanel(); }, 'phrase')));
  openPanel('SAY', [h('div', { class: 'mini', text: `${remote.online} member${remote.online === 1 ? '' : 's'} online. Everyone sees it over your head.` }), grid], { id: 'say' });
}

export function openLibrary() {
  const s = S();
  const u = unlocked(s);
  const body = h('div', { class: 'library' });
  const lockedWords = (it: LibraryItem) => (u === null ? [] : it.words.filter((w) => !u.has(w)));
  const render = (list: LibraryItem[]) => {
    clear(body);
    body.appendChild(h('div', { class: 'banner' }, h('b', { text: 'The spell library.' }), ' Published by other players. Star one, or copy it into your spellbook.'));
    const own = s.spells.map((sp) => ({ sp, b: build(sp.src, null) })).filter((x) => x.b.ok && x.b.info);
    const pick = h('select', { id: 'publish-pick' }, own.map((x) => h('option', { value: x.sp.id, text: `${x.b.info?.name} (${x.b.info?.type})` }))) as HTMLSelectElement;
    body.appendChild(h('div', { class: 'row wrap' }, h('span', { class: 'mini', text: 'Publish one of yours:' }), pick, button('Publish', async () => {
      const sp = s.spells.find((x) => x.id === Number(pick.value));
      if (!sp) return;
      const r = await libraryDo('publish', { src: sp.src });
      if (!r.ok) { toast(r.why || 'That could not be published.', 'bad'); return; }
      toast('Published. Notes after # are left out: the library shows code only.', 'good');
      render(await libraryList());
    }, 'small primary', own.length === 0)));
    if (list.length === 0) body.appendChild(h('div', { class: 'mini', text: 'Nothing published yet. Be the first.' }));
    const cards = h('div', { class: 'lib-list' });
    for (const it of list) {
      const locked = lockedWords(it);
      const code = h('div', { class: 'codeblock', hidden: true }, it.src.split('\n').map((line, i) => h('div', { class: 'cl' }, h('span', { class: 'cn', text: i + 1 }), h('span', { class: 'ct', text: line || ' ' }))));
      const starBtn = button(`${it.starred ? '★' : '☆'} ${it.stars}`, async () => { const r = await libraryDo('star', { id: it.id }); if (r.ok) render(await libraryList()); }, 'small', it.mine, it.mine ? 'Your own spell' : 'Star it');
      cards.appendChild(h('div', { class: 'lib-item', 'data-id': it.id },
        h('div', { class: 'card' }, sigilCanvas(it.type, it.element, 46),
          h('div', { class: 'card-main' }, h('b', { text: it.name }), h('small', { text: `${it.type} · by ${it.by}${locked.length ? ` · uses ${locked.map((w) => `${w} (lesson ${LESSONS.findIndex((l) => l.unlocks.includes(w)) + 1})`).join(', ')}` : ''}` })),
          starBtn,
          button('Read', () => { code.hidden = !code.hidden; }, 'small'),
          button('Copy to my spellbook', () => { keepSpell(s, it.src); persist(); toast(`"${it.name}" is in your spellbook (B).`, 'good'); }, 'small'),
          it.mine || remote.me?.staff ? button('Remove', async () => { const r = await libraryDo('remove', { id: it.id }); if (r.ok) render(await libraryList()); else toast(r.why, 'bad'); }, 'small danger') : null),
        code));
    }
    body.appendChild(cards);
  };
  body.appendChild(h('div', { class: 'mini', text: 'Loading the library…' }));
  openPanel('SPELL LIBRARY', body, { wide: true, id: 'library' });
  void libraryList().then(render);
  void app;
}

// --- parties: invite, accept, the list, and the questions that float over the game ------------------------
// Everything here is a preset choice. Members never type to each other.

const playing = () => !!app.save && app.mode !== 'title' && !app.save.testing;

function packText(spawnId: number): string {
  const sp = app.world.spawns.find((q) => q.id === spawnId);
  if (!sp) return 'a pack';
  const top = Math.max(...sp.group.map((g) => g.level));
  return `${MONSTERS[sp.group[0].kind].name} L${top}${sp.group.length > 1 ? ` and ${sp.group.length - 1} more` : ''}${sp.boss ? ' — the final trial' : ''}`;
}

/** Clicking another member: who they are, and the one thing you can ask them. */
export function openMember(o: Other) {
  const mate = inParty(o.id);
  const size = remote.party?.list.length ?? 1;
  const why = !playing() ? 'Parties are for the real game, not the testing game.'
    : mate ? `${o.name} is in your party.`
      : remote.party && !amLeader() ? 'Only the leader of your party can invite. The leader has a ★ in the party list.'
        : size >= MAX_PARTY ? `Your party is full: ${MAX_PARTY} members at most.` : '';
  openPanel('MEMBER', h('div', { class: 'col' },
    h('div', { class: 'banner' }, h('b', { text: o.name }), ` · level ${o.level}${o.busy === 1 ? ' · in a fight' : o.busy === 2 ? ' · reading or writing' : ''}`),
    h('div', { class: 'mini', text: why || `Fight packs together: a tougher pack, your own xp and loot. Stay within ${PARTY_NEAR} tiles of the leader.` }),
    h('div', { class: 'row' }, button('Invite to party', () => { invite(o.id); closePanel(); }, 'primary', why !== ''), button('Close', () => closePanel()))), { id: 'member' });
}

function ask(id: string, text: string, sub: string, msLeft: number, buttons: (HTMLElement | null)[]): HTMLElement {
  return h('div', { class: 'ask', id: `ask-${id}`, role: 'alertdialog' },
    h('div', { class: 'ask-text', text }), sub ? h('div', { class: 'mini', text: sub }) : null,
    buttons.length ? h('div', { class: 'row' }, buttons) : null,
    msLeft > 0 ? h('i', { class: 'ask-bar', style: `animation-duration:${Math.round(msLeft)}ms` }) : null);
}

/** Y and N answer the open question. Returns true when the key was used. */
export function partyKey(key: string): boolean {
  const k = key.toLowerCase();
  if (k !== 'y' && k !== 'n') return false;
  if (remote.ask && playing()) { void answerJoin(k === 'y'); return true; }
  if (remote.invite && playing()) { answerInvite(k === 'y'); return true; }
  return false;
}

let drawn = '';

/** Draws the party list in the corner and the open questions. Called whenever the server says something about the party. */
export function renderParty() {
  // somebody who is not in the game (title screen, testing game) cannot answer: say no for them, so nobody waits
  if (remote.invite && !playing()) { answerInvite(false); return; }
  if (remote.ask && (!playing() || app.mode !== 'world')) { void answerJoin(false); return; }
  // only redraw when something changed: a redraw between pressing and letting go would eat the click
  const key = JSON.stringify([remote.invite, remote.ask, remote.gather, remote.joining, remote.party, remote.hold, playing(), app.mode, remote.others.size]);
  if (key === drawn) return;
  drawn = key;
  const now = performance.now();
  const asks = $('asks');
  clear(asks);
  const nameOf = (id: number) => remote.others.get(id)?.name ?? remote.party?.list.find((m) => m.id === id)?.name ?? 'Your leader';
  if (remote.invite) {
    const inv = remote.invite;
    asks.appendChild(ask('invite', `${inv.name} (level ${inv.level}) invites you to a party.`, 'Fight packs together: everyone gets their own xp and loot, nobody can hurt anybody.', inv.ms - (now - inv.at),
      [button('Accept  Y', () => answerInvite(true), 'primary small'), button('Decline  N', () => answerInvite(false), 'small')]));
  }
  if (remote.ask) {
    const a = remote.ask;
    asks.appendChild(ask('join', `Fight starting — join? ${nameOf(a.from)} walked into ${packText(a.spawn)}.`, '', a.ms - (now - a.at),
      [button('Join the fight  Y', () => void answerJoin(true), 'primary small'), button('Not now  N', () => void answerJoin(false), 'small')]));
  }
  if (remote.gather) asks.appendChild(ask('gather', remote.gather.n > 0 ? `Gathering your party… ${remote.gather.n} member${remote.gather.n === 1 ? ' is' : 's are'} close enough to join.` : 'Starting the party fight…', '', remote.gather.ms - (now - remote.gather.at), []));
  else if (remote.joining) asks.appendChild(ask('gather', 'Joining the fight…', '', 0, []));

  const box = $('party');
  const p = remote.party;
  const show = !!p && playing() && app.mode === 'world';
  box.hidden = !show;
  if (!p || !show) return;
  clear(box);
  box.appendChild(h('div', { class: 'cap', text: `PARTY  ${p.list.length} / ${MAX_PARTY}` }));
  p.list.forEach((m, i) => {
    box.appendChild(h('div', { class: 'pm' + (i === p.me ? ' me' : '') + (m.on ? '' : ' off'), 'data-name': m.name },
      h('span', { class: 'pm-name', text: `${i === p.lead ? '★ ' : ''}${m.name}`, title: i === p.lead ? 'Party leader: walks into a pack to start a party fight' : '' }),
      h('span', { class: 'pm-lv', text: `L${m.level}` }),
      h('span', { class: 'pm-st', text: !m.on ? 'offline' : m.fight ? 'in a fight' : i === p.me ? 'you' : '' })));
  });
  box.appendChild(h('div', { class: 'mini', text: amLeader() ? 'You lead: walk into a pack and your party is asked to join.' : 'Stay close to your leader (★) to be asked into their fights.' }));
  box.appendChild(button('Leave party', () => leaveParty(), 'small', remote.hold));
}
