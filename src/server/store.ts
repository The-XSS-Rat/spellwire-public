// What the server keeps on disk: one small record per member, their saves, and the public spell library.
// Members are known only by a hash of their Keycloak subject. No name, no e-mail is ever written here.
import { mkdir, readFile, writeFile, rename, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from '../core/lang/compiler.ts';
import { nameIsDecent } from './names.ts';
import { checkSave } from '../core/game/save.ts';
import { provenLessons } from '../core/learn/verify.ts';
import type { Written } from './progress.ts';
import { totalLevel } from '../core/game/skills.ts';
import type { Verdict } from './stripe.ts';

export interface PlayerRec { callsign: string; level: number; total?: number }   // total: the sum of the twelve skill levels (hiscores)
export interface LibraryEntry { id: number; uid: string; by: string; name: string; type: string; element: number; src: string; words: string[]; stars: string[] }
export type Slot = 'main' | 'test';
export interface PremiumRec { since: number; session: string; customer: string | null; subscription: string | null; intent: string | null }
const EVENTS_KEPT = 2000, REFS_MAX = 20000;
const REF_FRESH_MS = 7 * 24 * 3600 * 1000, REF_KEPT_MS = 60 * 24 * 3600 * 1000;   // a reference is reused for a week and honoured for two months

export const MAX_SAVE_BYTES = 256 * 1024;
export const MAX_SPELL_CHARS = 2000;
export const MAX_SPELLS_PER_MEMBER = 20;
const UID = /^[0-9a-f]{32}$/;

/** A spell without its notes: comments are free text, and free text is never shown to other members. */
export function stripComments(source: string): string {
  return source.split('\n').map((l) => l.replace(/#.*$/, '').replace(/\s+$/, '')).filter((l) => l.trim() !== '').join('\n');
}

export class Store {
  private dir: string;
  private players = new Map<string, PlayerRec>();
  private byCallsign = new Map<string, string>();
  private library: LibraryEntry[] = [];
  private nextLibId = 1;
  // premium that was paid for: who has it, the references handed out to find a payment's account, the events already handled
  private premium = new Map<string, PremiumRec>();
  private refs = new Map<string, { uid: string; at: number }>();
  private events: string[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private n = 0;

  constructor(dir: string) { this.dir = dir; }

  async init() {
    await mkdir(join(this.dir, 'saves'), { recursive: true });
    const p = await this.readJson<Record<string, PlayerRec>>('players.json');
    if (p) for (const uid of Object.keys(p)) if (UID.test(uid)) { this.players.set(uid, p[uid]); this.byCallsign.set(p[uid].callsign.toLowerCase(), uid); }
    const lib = await this.readJson<{ next: number; list: LibraryEntry[] }>('library.json');
    if (lib) { this.library = lib.list; this.nextLibId = lib.next; }
    const pr = await this.readJson<{ members?: Record<string, PremiumRec>; refs?: Record<string, { uid: string; at: number }>; events?: string[] }>('premium.json');
    if (pr) {
      for (const [uid, rec] of Object.entries(pr.members ?? {})) if (UID.test(uid)) this.premium.set(uid, rec);
      for (const [ref, r] of Object.entries(pr.refs ?? {})) if (UID.test(r.uid)) this.refs.set(ref, r);
      this.events = Array.isArray(pr.events) ? pr.events.slice(-EVENTS_KEPT) : [];
    }
  }

  private async readJson<T>(name: string): Promise<T | null> {
    try { return JSON.parse(await readFile(join(this.dir, name), 'utf8')) as T; } catch { return null; }
  }
  /** Writes are atomic (write beside, then rename) and happen one at a time. */
  private write(name: string, value: unknown): Promise<void> {
    const run = async () => {
      const file = join(this.dir, name);
      const tmp = `${file}.tmp-${process.pid}-${this.n++}`;
      await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
      await rename(tmp, file);
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }
  private savePlayers() { return this.write('players.json', Object.fromEntries(this.players)); }
  private savePremium() { return this.write('premium.json', { members: Object.fromEntries(this.premium), refs: Object.fromEntries(this.refs), events: this.events }); }
  private saveLibrary() { return this.write('library.json', { next: this.nextLibId, list: this.library }); }

  player(uid: string): PlayerRec | undefined { return this.players.get(uid); }
  playerCount(): number { return this.players.size; }

  async setCallsign(uid: string, callsign: string): Promise<'ok' | 'taken'> {
    const owner = this.byCallsign.get(callsign.toLowerCase());
    if (owner && owner !== uid) return 'taken';
    const old = this.players.get(uid);
    if (old) this.byCallsign.delete(old.callsign.toLowerCase());
    this.players.set(uid, { callsign, level: old?.level ?? 1 });
    this.byCallsign.set(callsign.toLowerCase(), uid);
    for (const e of this.library) if (e.uid === uid) e.by = callsign;
    await this.savePlayers();
    return 'ok';
  }

  async readSave(uid: string, slot: Slot): Promise<{ rev: number; save: unknown } | null> {
    if (!UID.test(uid)) return null;
    return this.readJson<{ rev: number; save: unknown }>(join('saves', uid, `${slot}.json`));
  }

  /** Stores a save if the caller built on the latest revision. A stale writer is told the current revision instead. */
  async writeSave(uid: string, slot: Slot, baseRev: number, save: { level?: unknown }): Promise<{ ok: boolean; rev: number }> {
    if (!UID.test(uid)) throw new Error('bad uid');
    const cur = await this.readSave(uid, slot);
    const rev = cur ? cur.rev : 0;
    if (baseRev !== rev) return { ok: false, rev };
    await mkdir(join(this.dir, 'saves', uid), { recursive: true });
    await this.write(join('saves', uid, `${slot}.json`), { rev: rev + 1, save });
    if (slot === 'main') { await this.noteProgress(uid, save); await this.noteLessons(uid, save, cur?.save ?? null); }
    return { ok: true, rev: rev + 1 };
  }

  /**
   * Stores a save the server itself wrote (the result of a party fight). It does not ask which revision the browser has:
   * the server's copy is the newest by definition, and the browser is told the new revision.
   */
  async replaceSave(uid: string, slot: Slot, save: { level?: unknown }): Promise<{ rev: number }> {
    if (!UID.test(uid)) throw new Error('bad uid');
    const cur = await this.readSave(uid, slot);
    const rev = (cur ? cur.rev : 0) + 1;
    await mkdir(join(this.dir, 'saves', uid), { recursive: true });
    await this.write(join('saves', uid, `${slot}.json`), { rev, save });
    if (slot === 'main') { await this.noteProgress(uid, save); await this.noteLessons(uid, save, cur?.save ?? null); }
    return { rev };
  }

  /** Keeps what others may see of a player (level, total skill level) in step with the save just stored. */
  private async noteProgress(uid: string, save: { level?: unknown }) {
    const p = this.players.get(uid);
    if (!p) return;
    const full = checkSave(JSON.parse(JSON.stringify(save)));   // a copy: checking must not touch what was stored
    const level = typeof save.level === 'number' ? save.level : p.level;
    const total = full ? totalLevel(full) : p.total;
    if (level !== p.level || total !== p.total) { p.level = level; p.total = total; await this.savePlayers(); }
  }

  /**
   * Records the lessons this save proves (learn/verify.ts), for Rat Pack. What was recorded stays. The first time, what the
   * save before it already proved is recorded without a date: nobody knows when that was.
   */
  private async noteLessons(uid: string, save: unknown, before: unknown): Promise<Written> {
    const name = join('saves', uid, 'lessons.json');
    const had = await this.readJson<Written>(name);
    const now: Written = { ...had };
    const add = (from: unknown, at: string | null) => {
      const full = from === null ? null : checkSave(from);
      if (full) for (const id of provenLessons(full, new Set(Object.keys(now)))) now[id] = at;
    };
    if (!had) add(before, null);
    add(save, new Date().toISOString());
    if (!had || Object.keys(now).length > Object.keys(had).length) await this.write(name, now);
    return now;
  }

  /** The lessons this account has proven, or null when it has no saved game. */
  async lessonsWritten(uid: string): Promise<Written | null> {
    if (!UID.test(uid)) return null;
    const had = await this.readJson<Written>(join('saves', uid, 'lessons.json'));
    if (had) return had;
    const cur = await this.readSave(uid, 'main');
    return cur ? this.noteLessons(uid, null, cur.save) : null;
  }

  /** The hiscores: players by total skill level, then by level, then by name. With `uid`, that player's own place too. */
  hiscores(uid: string, top = 25): { rows: { rank: number; callsign: string; total: number; level: number; you: boolean }[]; you: { rank: number; total: number } | null; players: number } {
    const all = [...this.players].map(([id, p]) => ({ id, callsign: p.callsign, total: p.total ?? 12, level: p.level }))
      .sort((a, b) => b.total - a.total || b.level - a.level || a.callsign.localeCompare(b.callsign));
    const at = all.findIndex((p) => p.id === uid);
    return {
      rows: all.slice(0, top).map((p, i) => ({ rank: i + 1, callsign: p.callsign, total: p.total, level: p.level, you: p.id === uid })),
      you: at >= 0 ? { rank: at + 1, total: all[at].total } : null,
      players: all.length,
    };
  }

  async memberCountOnDisk(): Promise<number> { try { return (await readdir(join(this.dir, 'saves'))).length; } catch { return 0; } }

  // --- premium that was paid for ---------------------------------------------------------------------

  isPremium(uid: string): boolean { return this.premium.has(uid); }
  premiumCount(): number { return this.premium.size; }

  /**
   * The reference an account takes to the payment page, so that the payment can be matched to it afterwards.
   * It is random and says nothing about the account. One per account, renewed after a week.
   */
  async premiumRef(uid: string, now: number, make: () => string): Promise<string> {
    if (!UID.test(uid)) throw new Error('bad uid');
    for (const [ref, r] of this.refs) {
      if (now - r.at > REF_KEPT_MS) this.refs.delete(ref);
      else if (r.uid === uid && now - r.at < REF_FRESH_MS) return ref;
    }
    while (this.refs.size >= REFS_MAX) this.refs.delete(this.refs.keys().next().value as string);
    const ref = make();
    this.refs.set(ref, { uid, at: now });
    await this.savePremium();
    return ref;
  }

  /**
   * Acts on what a verified payment event means. Each event counts once, however often it is delivered.
   * Returns what happened and to whom, for the log and for telling a player who is online.
   */
  async applyPayment(eventId: string, verdict: Verdict, now: number): Promise<{ did: 'seen' | 'granted' | 'revoked' | 'nothing'; uids: string[]; why?: string }> {
    if (this.events.includes(eventId)) return { did: 'seen', uids: [] };
    let out: { did: 'granted' | 'revoked' | 'nothing'; uids: string[]; why?: string } = { did: 'nothing', uids: [], why: verdict.do === 'nothing' ? verdict.why : undefined };
    if (verdict.do === 'grant') {
      const uid = this.refs.get(verdict.ref)?.uid;
      if (!uid) out = { did: 'nothing', uids: [], why: 'a reference this game did not hand out' };
      else { this.premium.set(uid, { since: now, ...verdict.paid }); out = { did: 'granted', uids: [uid] }; }
    } else if (verdict.do === 'revoke') {
      const hit = [...this.premium].filter(([, r]) => (verdict.by === 'subscription' ? r.subscription : r.intent) === verdict.id).map(([uid]) => uid);
      for (const uid of hit) this.premium.delete(uid);
      out = hit.length ? { did: 'revoked', uids: hit } : { did: 'nothing', uids: [], why: 'nobody had premium through that' };
    }
    this.events.push(eventId);
    if (this.events.length > EVENTS_KEPT) this.events.splice(0, this.events.length - EVENTS_KEPT);
    await this.savePremium();
    return out;
  }

  // --- the spell library: published spells anyone may read and copy -----------------------------

  list(viewer: string): { id: number; by: string; name: string; type: string; element: number; src: string; words: string[]; stars: number; starred: boolean; mine: boolean }[] {
    return this.library.map((e) => ({ id: e.id, by: e.by, name: e.name, type: e.type, element: e.element, src: e.src, words: e.words, stars: e.stars.length, starred: e.stars.includes(viewer), mine: e.uid === viewer }))
      .sort((a, b) => b.stars - a.stars || b.id - a.id);
  }

  /** Publishes a spell. It must pass the real checker; comments are stripped, because comments are free text. */
  async publish(uid: string, source: unknown): Promise<{ ok: true; id: number } | { ok: false; why: string }> {
    const p = this.players.get(uid);
    if (!p) return { ok: false, why: 'Pick a callsign first.' };
    if (typeof source !== 'string' || source.length > MAX_SPELL_CHARS * 4) return { ok: false, why: 'That is not a spell.' };
    const src = stripComments(source);
    if (src.length > MAX_SPELL_CHARS) return { ok: false, why: `A published spell is at most ${MAX_SPELL_CHARS} characters.` };
    const b = build(src, null);
    if (!b.ok || !b.info) return { ok: false, why: 'Only a spell without mistakes can be published.' };
    if (!nameIsDecent(b.info.name)) return { ok: false, why: 'Pick a spell name everyone is comfortable reading.' };
    const mine = this.library.filter((e) => e.uid === uid);
    if (mine.some((e) => e.src === src)) return { ok: false, why: 'You have already published exactly this spell.' };
    if (mine.length >= MAX_SPELLS_PER_MEMBER) return { ok: false, why: `You can have ${MAX_SPELLS_PER_MEMBER} spells in the library. Remove one first.` };
    const id = this.nextLibId++;
    this.library.push({ id, uid, by: p.callsign, name: b.info.name, type: b.info.type, element: b.info.element, src, words: b.info.words, stars: [] });
    await this.saveLibrary();
    return { ok: true, id };
  }

  async star(uid: string, id: number): Promise<number | null> {
    const e = this.library.find((x) => x.id === id);
    if (!e) return null;
    const i = e.stars.indexOf(uid);
    if (i >= 0) e.stars.splice(i, 1); else if (e.uid !== uid) e.stars.push(uid);
    await this.saveLibrary();
    return e.stars.length;
  }

  async unpublish(uid: string, id: number, staff: boolean): Promise<boolean> {
    const i = this.library.findIndex((x) => x.id === id && (x.uid === uid || staff));
    if (i < 0) return false;
    this.library.splice(i, 1);
    await this.saveLibrary();
    return true;
  }
}
