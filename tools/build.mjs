// Builds the single self-contained game file from the sources in src/.
//
//   src/index.html    page skeleton and markup, with <!--#include FILE--> markers
//   src/styles.css    all styles                      (inside <style>)
//   src/engine.js     engine, exported as BGEngine    (inside <script id="bgEngineSrc">; the worker is built from its text)
//   src/weights.b64   trained network weights, base64 (the string assigned to window.BG_WEIGHTS)
//   src/ui.js         interface                       (inside the last <script>)
//
// Each marker is replaced by the file's text with one trailing newline removed (editors add one).
// Output: build/backgammon.html, plus build/engine.cjs and build/weights.b64 taken from the built file for Node tests.
// Usage: node tools/build.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = join(root, 'build', 'backgammon.html');

export function build() {
  const src = join(root, 'src');
  const tpl = readFileSync(join(src, 'index.html'), 'utf8');
  const used = new Set();
  const html = tpl.replace(/<!--#include ([\w.-]+)-->/g, (_, file) => {
    if (used.has(file)) throw new Error(`${file} is included twice`);
    used.add(file);
    const text = readFileSync(join(src, file), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');
    // Inlined code must not close its own tag early.
    if (/<\/(script|style)/i.test(text)) throw new Error(`${file} contains a closing </script> or </style> tag`);
    if (file.endsWith('.b64') && !/^[A-Za-z0-9+/=]+$/.test(text)) throw new Error(`${file} is not plain base64`);
    return text;
  });
  if (!html.includes('<script id="bgEngineSrc">')) throw new Error('<script id="bgEngineSrc"> missing from src/index.html');
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, html);

  // Engine and weights for the Node tests, cut from the built page so the tests check what ships.
  const open = '<script id="bgEngineSrc">';
  const i = html.indexOf(open), j = html.indexOf('</script>', i);
  const engine = html.slice(i + open.length, j);
  const m = html.match(/window\.BG_WEIGHTS = "([A-Za-z0-9+/=]+)"/);
  if (!m) throw new Error('window.BG_WEIGHTS not found in the built page');
  writeFileSync(join(root, 'build', 'engine.cjs'), engine);
  writeFileSync(join(root, 'build', 'weights.b64'), m[1]);
  return { html, engine, weights: m[1] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { html, engine, weights } = build();
  console.log(`build/backgammon.html ${html.length} chars (engine ${engine.length}, weights ${weights.length} base64 chars)`);
}
