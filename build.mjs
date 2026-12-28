// Builds the game.
//   spellwire.html        one self-contained file for playing offline: double-click it, no server, no internet
//   dist/client/          the same game as index.html + app.js + app.css, for the hosted server (strict CSP: no inline script)
//   dist/client/site/     the public pages of the hosted server: front page, wiki, pictures and the teaser film
//   dist/server.cjs       the hosted server, bundled (node dist/server.cjs)
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

const min = process.argv.includes('--min');
const out = await build({ entryPoints: ['src/ui/main.ts'], bundle: true, format: 'iife', target: 'es2022', write: false, legalComments: 'none', minify: min });
const js = out.outputFiles[0].text;
const css = readFileSync('src/ui/style.css', 'utf8');
const head = (extra) => `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Spellwire</title>
${extra}
</head>`;

const single = `${head(`<style>\n${css}\n</style>`)}
<body>
<script>
${js.replace(/<\/script/g, '<\\/script')}
</script>
</body>
</html>
`;
writeFileSync('spellwire.html', single);

mkdirSync('dist/client', { recursive: true });
writeFileSync('dist/client/index.html', `${head('<meta name="spellwire-hosted" content="1">\n<link rel="stylesheet" href="/app.css">')}
<body>
<script src="/app.js"></script>
</body>
</html>
`);
writeFileSync('dist/client/app.js', js);
writeFileSync('dist/client/app.css', css);

// The public pages are written by the game's own data (src/site/pages.ts): bundle that, run it, keep the HTML it returns.
const SITE = 'dist/client/site';
rmSync(SITE, { recursive: true, force: true });
const gen = await build({ entryPoints: ['src/site/pages.ts'], bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', write: false, legalComments: 'none' });
const { renderSite } = await import('data:text/javascript;base64,' + Buffer.from(gen.outputFiles[0].text).toString('base64'));
const pages = renderSite();
for (const [path, page] of Object.entries(pages)) { mkdirSync(dirname(join(SITE, path)), { recursive: true }); writeFileSync(join(SITE, path), page); }
writeFileSync(join(SITE, 'site.css'), readFileSync('src/site/site.css', 'utf8'));
const siteJs = await build({ entryPoints: ['src/site/site.ts'], bundle: true, format: 'iife', target: 'es2022', write: false, legalComments: 'none', minify: min });
writeFileSync(join(SITE, 'site.js'), siteJs.outputFiles[0].text);
if (existsSync('site/media')) cpSync('site/media', join(SITE, 'media'), { recursive: true });

await build({ entryPoints: ['src/server/main.ts'], bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: 'dist/server.cjs', legalComments: 'none' });

console.log(`spellwire.html ${(single.length / 1024).toFixed(0)} kB · dist/client (hosted) · ${Object.keys(pages).length} public pages · dist/server.cjs`);
