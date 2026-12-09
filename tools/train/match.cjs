// Head-to-head: two networks play cubeless money games against each other on one level (default hard). Each pair of
// games uses the same dice with the sides swapped, which removes most of the luck. Prints points per game for A.
// Run: node tools/build.mjs && node tools/train/match.cjs <A.b64> <B.b64> [pairs=1000] [level=hard] [seed=1]
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const E = require(path.join(root, 'build', 'engine.cjs'));
const [fa, fb, pArg, lvArg, sArg] = process.argv.slice(2);
const W = [fs.readFileSync(fa, 'utf8').trim(), fs.readFileSync(fb, 'utf8').trim()];
const PAIRS = +(pArg || 1000), LV = lvArg || 'hard';
{ const it = E.buildBearoff(); let r; do { r = it.next(); } while (!r.done); }
const ctx = { myAway: 11, oppAway: 11, cube: 1, pc: false };
let cur = -1; const use = k => { if (cur !== k) { E.loadWeights(W[k]); cur = k; } };
function game(first, seed) {   // first: which network (0 = A) moves first; returns points for A
  let s = seed >>> 0; const die = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return 1 + ((s >>> 16) % 6); };
  let P = E.startPos(), who = first;
  for (let t = 0; t < 500; t++) {
    const a = die(), b = die(); use(who);
    E.setExact(LV === 'perfect');
    const m = E.chooseMove(P, a, b, ctx, LV, () => 0.5);
    if (m.pos[0] === 15) { const o = E.outcome(m.pos); const pts = o[2] ? 3 : o[1] ? 2 : 1; return who === 0 ? pts : -pts; }
    P = E.swap(m.pos); who = 1 - who;
  }
  return 0;
}
let sum = 0, sum2 = 0, n = 0; const t0 = Date.now();
for (let i = 0; i < PAIRS; i++) {
  const v = (game(0, 1000 + i * 7919 + +(sArg || 1)) + game(1, 1000 + i * 7919 + +(sArg || 1))) / 2;
  sum += v; sum2 += v * v; n++;
  if ((i + 1) % 250 === 0 || i + 1 === PAIRS) {
    const m = sum / n, se = Math.sqrt(Math.max(0, sum2 / n - m * m) / n);
    console.log(`${n} pairs (${2 * n} games): A ${m >= 0 ? '+' : ''}${m.toFixed(3)} points per game +- ${se.toFixed(3)}, ${Math.round((Date.now() - t0) / 1000)} s`);
  }
}
