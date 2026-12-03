// Pulls the engine and the trained network weights out of src/backgammon.html so Node tests can use them.
// Usage: node tools/extract.mjs            -> writes build/engine.cjs and build/weights.b64
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'src', 'backgammon.html'), 'utf8');

const open = '<script id="bgEngineSrc">';
const i = html.indexOf(open);
if (i < 0) throw new Error('engine <script id="bgEngineSrc"> not found');
const j = html.indexOf('</script>', i);
const engine = html.slice(i + open.length, j);

const m = html.match(/window\.BG_WEIGHTS = "([A-Za-z0-9+/=]+)"/);
if (!m) throw new Error('BG_WEIGHTS not found');

mkdirSync(join(root, 'build'), { recursive: true });
writeFileSync(join(root, 'build', 'engine.cjs'), engine);
writeFileSync(join(root, 'build', 'weights.b64'), m[1]);
console.log(`engine ${engine.length} chars, weights ${m[1].length} base64 chars -> build/`);
