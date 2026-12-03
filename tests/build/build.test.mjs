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

check(!html.includes('<!--#include'), 'no include markers left in the built page');
check(count(html, '<script id="bgEngineSrc">') === 1, 'exactly one <script id="bgEngineSrc">');
check(engine === '\n' + part('engine.js') + '\n', 'engine script text is src/engine.js unchanged');
check(weights === part('weights.b64'), 'BG_WEIGHTS is src/weights.b64 unchanged');
check(html.includes('<style>\n' + part('styles.css') + '\n</style>'), 'styles are src/styles.css unchanged');
check(html.includes('<script>\n' + part('ui.js') + '\n</script>'), 'interface script is src/ui.js unchanged');
check(!/<(script|link)[^>]*\ssrc=/i.test(html.replace(/<link[^>]*fonts\.(googleapis|gstatic)\.com[^>]*>/g, '')),
  'no external scripts or stylesheets apart from Google Fonts');
check(html.indexOf('<script id="bgEngineSrc">') < html.indexOf('window.BG_WEIGHTS') &&
  html.indexOf('window.BG_WEIGHTS') < html.indexOf(part('ui.js').slice(0, 200)), 'engine, weights, interface in that order');

if (failures) { console.log(`\n${failures} build check(s) failed`); process.exit(1); }
console.log('\nall build checks passed');
