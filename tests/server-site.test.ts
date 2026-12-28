// The hosted server, part four: the public pages. Anyone may read the front page and the wiki; the game stays behind the sign-in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { startServer } from '../src/server/app.ts';
import type { Running } from '../src/server/app.ts';
import { configFromEnv } from '../src/server/config.ts';
import { renderSite, SHOTS, WIKI_SLUGS, code } from '../src/site/pages.ts';
import { AUTH_SLOT, CTA_SLOT, LOGIN_HELP } from '../src/site/slots.ts';
import { LESSONS } from '../src/core/learn/lessons.ts';
import { CHESTS } from '../src/core/puzzles/chests.ts';
import { MONSTER_IDS, MONSTERS } from '../src/core/combat/monsters.ts';
import { PHRASES } from '../src/server/names.ts';
import { startFakeIdp, Jar } from './helpers/fake-idp.ts';
import type { FakeIdp } from './helpers/fake-idp.ts';

const SECRET = 'test-secret-test-secret-test-secret-0123';
let idp: FakeIdp, app: Running, base: string, dir: string;

before(async () => {
  idp = await startFakeIdp();
  dir = mkdtempSync(join(tmpdir(), 'spellwire-site-'));
  const probe = await startServer({ ...configFromEnv({ SW_BASE_URL: 'http://127.0.0.1:1', SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port: 0 });
  const port = probe.port;
  await probe.close();
  app = await startServer({ ...configFromEnv({ SW_BASE_URL: `http://127.0.0.1:${port}`, SW_OIDC_ISSUER: idp.issuer, SW_SESSION_SECRET: SECRET, SW_DATA_DIR: dir, SW_STATIC_DIR: 'dist/client' }), port });
  base = `http://127.0.0.1:${port}`;
});
after(async () => { await app.close(); await idp.close(); rmSync(dir, { recursive: true, force: true }); });

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { redirect: 'manual', headers });
const PAGES = ['/', '/wiki', ...WIKI_SLUGS.map((s) => `/wiki/${s}`)];
/** Everything a page points at on this site: links, pictures, the film, style and script. */
const refs = (html: string): string[] => [...html.matchAll(/(?:href|src|poster|data-full)="(\/[^"#]*)(?:#[^"]*)?"/g)].map((m) => m[1]).filter((p) => p !== '');

test('the front page is public: no sign-in, no cookie, and it offers the way in', async () => {
  const r = await get('/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /^text\/html/);
  assert.equal(r.headers.get('set-cookie'), null);
  assert.equal(r.headers.get('cache-control'), 'no-store');                       // the button differs per visitor: never kept by a cache
  const html = await r.text();
  assert.match(html, /<html lang="en-GB">/);
  assert.match(html, /<div class="auth"><a class="btn" id="sign-in" href="\/play">Sign in<\/a><\/div>/);
  assert.equal(html.includes('Play now'), false);
  assert.equal(html.includes(AUTH_SLOT) || html.includes(CTA_SLOT), false);
  assert.match(html, /<a class="btn play big" href="\/play">Play free<\/a>/);
  assert.match(html, /Free with any XSS Rat account, up to level 4\. Members get all 20 lessons, every spell type and coded gear/);
  assert.ok(html.includes(LOGIN_HELP));                                          // which account this site uses
  assert.match(html, /Spellwire is an optional extra beside the Practise step/);   // where it sits on the ladder, and what comes next
  assert.match(html, /What to do next:[^\n]*labs\.thexssrat\.com[^\n]*ratctf\.com[^\n]*me\.thexssrat\.com/);
  assert.equal(/eighteen/i.test(html), false);
  assert.match(html, /Uncle Rat/);                                                // the instructor is named where the product speaks
  // the teaser: a film with a still picture, silent until asked
  assert.match(html, /<video id="teaser" poster="\/site\/media\/poster\.jpg" playsinline muted loop autoplay preload="metadata">\s*<source src="\/site\/media\/teaser\.webm" type="video\/webm">/);
  assert.match(html, /<button type="button" id="sound"[^>]*>♪ Play the teaser with sound<\/button>/);
  // screenshots, each with words for people who cannot see them
  assert.equal(SHOTS.length, 8);
  for (const s of SHOTS) assert.match(html, new RegExp(`<img src="/site/media/${s.file}\\.jpg" alt="${s.title}: a screenshot of the game"`));
  assert.match(html, /<a href="\/wiki">Wiki<\/a>/);
});

test('a signed-in member gets "Play now" at the top right of every public page', async () => {
  idp.user = { sub: 'site-member', roles: ['member'] }; idp.tamper = null;
  const j = new Jar(base);
  const game = await j.signIn();
  assert.equal(game.status, 200);
  assert.match(await game.text(), /<meta name="spellwire-hosted" content="1">/);    // signing in lands in the game, at /play
  for (const path of PAGES) {
    const html = await (await j.go(path)).text();
    assert.match(html, /<div class="auth"><a class="btn play" id="play-now" href="\/play">▶ Play now<\/a><\/div>/, path);
    assert.equal(html.includes('id="sign-in"'), false, path);
  }
  const front = await (await j.go('/')).text();
  assert.equal((front.match(/href="\/play">▶ Play now/g) ?? []).length, 3);       // the top bar and both calls to action
  assert.equal(front.includes('Play free'), false);
  // a member page tells nothing about the member
  assert.equal(/site-member|csrf|sw_session/.test(front), false);
  // an account that is not a member plays the free game, so it gets "Play now" too
  idp.user = { sub: 'site-free', roles: ['free'] };
  const free = new Jar(base);
  assert.equal((await free.signIn()).status, 200);
  assert.match(await (await free.go('/')).text(), /id="play-now"/);
});

test('the game moved to /play and is still behind the sign-in', async () => {
  const play = await get('/play');
  assert.deepEqual([play.status, play.headers.get('location')], [302, '/auth/login']);
  for (const p of ['/app.js', '/app.css', '/api/me', '/api/save', '/api/library']) assert.equal((await get(p)).status, 401, p);
  // the public pages do not carry the game
  const front = await (await get('/')).text();
  assert.equal(/app\.js|spellwire-hosted/.test(front), false);
});

test('the wiki: every page is there, built from the game\'s own data, with no answers in it', async () => {
  const pages: Record<string, string> = {};
  for (const path of PAGES.slice(1)) {
    const r = await get(path);
    assert.equal(r.status, 200, path);
    pages[path] = await r.text();
    assert.match(pages[path], /<nav class="wiki-nav"/, path);
    assert.equal(pages[path].includes(AUTH_SLOT), false, path);
  }
  assert.equal((await get('/wiki/')).status, 200);
  for (const bad of ['/wiki/nothing', '/wiki/Language', '/wiki/language.html', '/wiki/language/x', '/wiki/' + 'a'.repeat(40)]) assert.equal((await get(bad)).status, 404, bad);
  // lessons: all titles and ideas; none of the worked examples, hints or tasks
  const academy = pages['/wiki/academy'];
  for (const l of LESSONS) { assert.ok(academy.includes(l.title.replace(/&/g, '&amp;')), l.title); }
  for (const l of LESSONS) { assert.equal(academy.includes(l.hint2.slice(0, 40)), false, `hint of ${l.id}`); assert.equal(academy.includes(l.hint3.example.split('\n')[1] ?? '\u0000'), false, `example of ${l.id}`); }
  // chests: the ten stories, never a change that opens one
  const chests = pages['/wiki/chests'];
  for (const c of CHESTS) { assert.ok(chests.includes(c.name), c.name); for (const id of c.answer) assert.equal(chests.includes(id), false, `answer of chest ${c.n}`); }
  // monsters: all twelve, each with the spell it really casts
  for (const id of MONSTER_IDS) { assert.ok(pages['/wiki/monsters'].includes(`id="${id}"`), id); assert.ok(pages['/wiki/monsters'].includes(code(MONSTERS[id].spell)), `spell of ${id}`); }
  for (const p of PHRASES) assert.ok(pages['/wiki/online'].includes(p.replace(/'/g, '\'')), p);
  assert.match(pages['/wiki/language'], /<span class="k">if<\/span> <span class="f">color<\/span>\(<span class="u">target<\/span>\) == <span class="c">RED<\/span>/);
});

test('every link, picture and film on the public pages is really there', async () => {
  const seen = new Set<string>();
  for (const path of PAGES) for (const ref of refs(await (await get(path)).text())) seen.add(ref);
  assert.ok(seen.size > 20, `${seen.size} things linked`);
  for (const ref of seen) {
    const r = await get(ref);
    assert.equal(r.status, ref === '/play' ? 302 : 200, ref);
    await r.arrayBuffer();
  }
  for (const s of SHOTS) assert.ok(seen.has(`/site/media/${s.file}.jpg`), s.file);
  assert.ok(seen.has('/site/media/teaser.webm') && seen.has('/site/media/poster.jpg') && seen.has('/site/site.css') && seen.has('/site/site.js'));
});

test('the pages are locked down like the game: no inline script, nothing from another host', async () => {
  for (const path of ['/', '/wiki/language', '/site/site.js', '/site/media/poster.jpg']) {
    const r = await get(path);
    const csp = r.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'/, path);
    assert.match(csp, /script-src 'self';/, path);
    assert.match(csp, /style-src 'self';/, path);
    assert.match(csp, /media-src 'self'/, path);
    assert.equal(/unsafe-inline|unsafe-eval|https?:/.test(csp), false, path);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    await r.arrayBuffer();
  }
  // and the pages keep to it: no script or style written into the HTML, no address outside this site but the way back to Rat Pack and, on the front page, the two places to practise next
  for (const [name, html] of Object.entries(renderSite())) {
    assert.equal(/<script(?![^>]*\ssrc=)[^>]*>|<style|\son[a-z]+=|\sstyle=|javascript:/i.test(html), false, name);
    const outside = [...html.matchAll(/(\w+)="((?:https?:)?\/\/[^"]*)"/g)].map((m) => `${m[1]} ${m[2]}`);
    assert.deepEqual([...new Set(outside)], name === 'index.html' ? ['href https://me.thexssrat.com', 'href https://labs.thexssrat.com', 'href https://ratctf.com'] : ['href https://me.thexssrat.com'], name);
    assert.match(html, /<a class="lockup" href="\/"[^>]*><img src="\/site\/media\/xssrat-mark\.png"[^>]*>.*The XSS Rat/, name);
  }
});

test('the shared brand files are served from this site: the rat mark and the code font', async () => {
  const css = await (await get('/site/site.css')).text();
  assert.match(css, /url\("\/site\/media\/jetbrains-mono\.woff2"\)/);
  for (const [path, type] of [['/site/media/jetbrains-mono.woff2', 'font/woff2'], ['/site/media/xssrat-mark.png', 'image/png']]) {
    const r = await get(path);
    assert.deepEqual([r.status, r.headers.get('content-type')], [200, type], path);
    assert.match(r.headers.get('content-security-policy') ?? '', /font-src 'self';/, path);
    await r.arrayBuffer();
  }
});

test('pictures and the film: cached, and the film can be asked for in pieces', async () => {
  const film = await get('/site/media/teaser.webm');
  const size = Number(film.headers.get('content-length'));
  assert.deepEqual([film.status, film.headers.get('content-type'), film.headers.get('accept-ranges'), film.headers.get('cache-control')], [200, 'video/webm', 'bytes', 'public, max-age=3600']);
  const all = Buffer.from(await film.arrayBuffer());
  assert.equal(all.length, size);
  assert.ok(size > 1_000_000 && size < 12_000_000, `the film is ${size} bytes`);
  assert.deepEqual([...all.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);              // it is a WebM file
  const part = await get('/site/media/teaser.webm', { range: 'bytes=100-299' });
  assert.deepEqual([part.status, part.headers.get('content-range'), part.headers.get('content-length')], [206, `bytes 100-299/${size}`, '200']);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), all.subarray(100, 300));
  const tail = await get('/site/media/teaser.webm', { range: 'bytes=-50' });
  assert.deepEqual([tail.status, tail.headers.get('content-range')], [206, `bytes ${size - 50}-${size - 1}/${size}`]);
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), all.subarray(size - 50));
  const open = await get('/site/media/teaser.webm', { range: `bytes=${size - 10}-` });
  assert.deepEqual([open.status, (await open.arrayBuffer()).byteLength], [206, 10]);
  const beyond = await get('/site/media/teaser.webm', { range: `bytes=${size}-` });
  assert.deepEqual([beyond.status, beyond.headers.get('content-range')], [416, `bytes */${size}`]);
  // an unchanged file is not sent twice
  const etag = film.headers.get('etag') ?? '';
  assert.equal((await get('/site/media/teaser.webm', { 'if-none-match': etag })).status, 304);
  const head = await fetch(base + '/site/media/poster.jpg', { method: 'HEAD' });
  assert.deepEqual([head.status, head.headers.get('content-type')], [200, 'image/jpeg']);
  // only what is in the site folder, by its exact name
  for (const bad of ['/site/', '/site/index.html', '/site/wiki/language.html', '/site/media/', '/site/media/nothing.jpg', '/site/..%2fapp.js', '/site/media/..%2f..%2fapp.js']) assert.equal((await get(bad)).status, 404, bad);
  // a path that climbs out of the folder, sent exactly as written (a browser would tidy it first): it is the game's script, which needs a sign-in
  const raw = (path: string) => new Promise<number>((resolve, reject) => { request(base + '/', { path, method: 'GET' }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject).end(); });
  for (const climb of ['/site/../app.js', '/site/media/../../app.js', '/wiki/../app.js', '/site/%2e%2e/app.js']) assert.equal(await raw(climb), 401, climb);
  assert.equal(await raw('/site/../../../etc/passwd'), 404);
});
