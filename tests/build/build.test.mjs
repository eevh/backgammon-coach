// Checks that tools/build.mjs turns src/ into one self-contained page with every part inlined unchanged.
// Run: node tests/build/build.test.mjs        (builds first)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, root } from '../../tools/build.mjs';

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };
const part = f => readFileSync(join(root, 'src', f), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');

const { html, engine, weights } = build();
const count = (s, sub) => s.split(sub).length - 1;

check(!html.includes('<!--#include') && !html.includes('<!--#note'), 'no include markers or template notes left');
check(html.startsWith('<!DOCTYPE html>'), 'built page starts with <!DOCTYPE html>');
check(count(html, '<script id="bgEngineSrc">') === 1, 'exactly one <script id="bgEngineSrc">');
check(engine === '\n' + part('engine.js') + '\n', 'engine script text is src/engine.js unchanged');
check(weights === part('weights.b64'), 'BG_WEIGHTS is src/weights.b64 unchanged');
check(html.includes('\n' + part('styles.css') + '\n</style>'), 'styles are src/styles.css unchanged');
check(html.includes('<script>\n' + part('ui.js') + '\n</script>'), 'interface script is src/ui.js unchanged');

// Self-contained: nothing is fetched from anywhere (fonts included).
const links = [...html.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]);   // only the favicon, embedded as a data: URL
check(links.length === 1 && /rel="icon"/.test(links[0]) && /href="data:image\/svg\+xml,/.test(links[0]), 'the only <link> is the favicon, as a data: URL');
check(!/<(script|img|iframe)\b[^>]*\ssrc=/i.test(html), 'no script/img/iframe with src');
const urls = [...html.matchAll(/url\(\s*['"]?([^'")]+)/g)].map(m => m[1]);   // CSS, and SVG references like url(#sh)
check(urls.some(u => u.startsWith('data:')) && urls.every(u => u.startsWith('data:') || u.startsWith('#')),
  `every url() is a data: URL or an in-page #reference (${urls.length} found)`);
check(!/fonts\.(googleapis|gstatic)\.com/.test(html), 'no Google Fonts references');
const faces = [...html.matchAll(/font-family: '([^']+)';[^}]*?font-style: (\w+);\s*font-weight: ([\d ]+);[^}]*?url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\)/g)];
const want = { 'Atkinson Hyperlegible normal 400': 'atkinson-hyperlegible-400.woff2', 'Atkinson Hyperlegible normal 700': 'atkinson-hyperlegible-700.woff2',
  'Atkinson Hyperlegible italic 400': 'atkinson-hyperlegible-400-italic.woff2', 'Bricolage Grotesque normal 500 700': 'bricolage-grotesque-variable.woff2' };
const got = Object.fromEntries(faces.map(m => [`${m[1]} ${m[2]} ${m[3]}`, m[4]]));
check(Object.keys(got).length === 4 && Object.entries(want).every(([k, f]) =>
  got[k] === readFileSync(join(root, 'src', 'fonts', f)).toString('base64')), 'all four fonts embedded, each identical to its file in src/fonts');
check(html.indexOf('<script id="bgEngineSrc">') < html.indexOf('window.BG_WEIGHTS') &&
  html.indexOf('window.BG_WEIGHTS') < html.indexOf(part('ui.js').slice(0, 200)), 'engine, weights, interface in that order');

if (failures) { console.log(`\n${failures} build check(s) failed`); process.exit(1); }
console.log('\nall build checks passed');
