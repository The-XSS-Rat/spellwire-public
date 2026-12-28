// Makes the teaser film for the front page: tools/site/teaser.html cuts the clips from capture.mjs on the beat of a score
// it synthesises itself, and records the result (picture and sound) in the browser. No other program is needed.
// Run: node build.mjs && node tools/site/capture.mjs && node tools/site/teaser.mjs
//   site/media/teaser.webm   the film (VP9 + Opus)
//   site/media/poster.jpg    the still picture shown before it plays
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';

const CLIPS = 'report/teaser/clips';
if (!existsSync(join(CLIPS, 'marks.json'))) { console.error('No clips yet: run node tools/site/capture.mjs first.'); process.exit(1); }

// the page and its clips from one origin, so the canvas may be recorded; films are asked for in ranges
const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  const file = path === '/' ? 'tools/site/teaser.html' : /^\/clips\/[a-z]+\.(webm|json)$/.test(path) ? join(CLIPS, path.slice(7)) : null;
  if (!file || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.json') ? 'application/json' : 'video/webm';
  const size = statSync(file).size;
  const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (range) {
    const from = Number(range[1]), to = range[2] === '' ? size - 1 : Math.min(size - 1, Number(range[2]));
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${to}/${size}`, 'content-length': to - from + 1 });
    res.end(readFileSync(file).subarray(from, to + 1));
    return;
  }
  res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

// a window with a real picture pipeline: the film is recorded as it plays, at its own speed
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()); });
  await page.goto(`http://127.0.0.1:${port}/`);
  const out = await page.evaluate(() => window.__teaser);
  const video = Buffer.from(out.video, 'base64');
  // A film recorded as it plays does not know its own length. The copy of ffmpeg that comes with Playwright rewrites the
  // container (no re-encoding) so that players can show the length and jump around in it. Without it the film still plays.
  const raw = join(CLIPS, '..', 'teaser-raw.webm');
  writeFileSync(raw, video);
  let cache = dirname(chromium.executablePath());
  for (let up = 0; up < 8 && !readdirSync(cache).some((d) => d.startsWith('ffmpeg-')); up++) cache = dirname(cache);
  const tool = readdirSync(cache).filter((d) => d.startsWith('ffmpeg-')).sort().reverse().flatMap((d) => readdirSync(join(cache, d)).filter((f) => f.startsWith('ffmpeg')).map((f) => join(cache, d, f)))[0];
  const remux = tool ? spawnSync(tool, ['-hide_banner', '-loglevel', 'error', '-y', '-i', raw, '-c', 'copy', 'site/media/teaser.webm'], { encoding: 'utf8' }) : null;
  if (!remux || remux.status !== 0) { copyFileSync(raw, 'site/media/teaser.webm'); console.log(`not rewritten (${tool ? remux.stderr.trim() : 'no ffmpeg beside the browser'}): the film has no length in its header`); }
  writeFileSync('site/media/poster.jpg', Buffer.from(out.poster.split(',')[1], 'base64'));
  console.log(`teaser.webm ${(video.length / 1048576).toFixed(1)} MB · ${out.seconds.toFixed(1)} s · ${out.mime} · ${out.frames} frames drawn (${(out.frames / out.seconds).toFixed(0)} a second)`);
  console.log(`score: peak before levelling ${out.peak}; loudness per bar (dB) ${out.bars.join(' ')}`);
  console.log(`score: by pitch (dB) ${Object.entries(out.bands).map(([k, v]) => `${k}: ${v}`).join(' · ')}`);
} finally {
  await browser.close();
  server.close();
}
