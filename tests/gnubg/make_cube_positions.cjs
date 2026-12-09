// Builds a test set of cube decisions for scoring Bert and the coach against GNU Backgammon (score_cube.py).
// Positions come from self-play between Medium players, at random match scores and cube states in which the
// player on roll may double, and are kept when that player is a clear favourite (the zone where cube decisions
// matter). The engine's own decisions are not stored: eval_cube.cjs computes them, so engine variants can be tried.
//
// Run: node tools/build.mjs && node tests/gnubg/make_cube_positions.cjs <contact|race> [count] [seed]
//   -> cube_<category>[_s<seed>].json: [{P, len, score: [roller, opponent], cube, owner}]
//   P is from the roller's side (P[0..25] the player on roll), owner is -1 (centered) or 1 (the roller).
//   Match lengths 5 (the game's default) and 9; post-Crawford when a side is 1-away (no Crawford games: no cube).
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const E = require(path.join(root, 'build', 'engine.cjs'));
E.loadWeights(fs.readFileSync(path.join(root, 'build', 'weights.b64'), 'utf8'));
{ const it = E.buildBearoff(); let r; do { r = it.next(); } while (!r.done); }

const cat = process.argv[2], N = +(process.argv[3] || 100);
let seed = +(process.argv[4] || 7);
const tag = seed === 7 ? '' : `_s${seed}`;
if (!['contact', 'race'].includes(cat)) { console.log('usage: node tests/gnubg/make_cube_positions.cjs <contact|race> [count] [seed]'); process.exit(1); }
// exact 32-bit LCG (seed * 1103515245 in plain doubles loses bits and falls into short cycles)
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));

const out = [], seen = new Set();
const ctxPlay = { myAway: 5, oppAway: 5, cube: 1, pc: false };
let P = E.startPos(), moves = 0;
while (out.length < N) {
  const m = E.chooseMove(P, ri(1, 6), ri(1, 6), ctxPlay, 'medium', rnd);
  if (m.pos[0] === 15 || ++moves > 200) { P = E.startPos(); moves = 0; continue; }
  P = E.swap(m.pos);
  if ((cat === 'race') === E.contact(P) || rnd() < 0.7) continue;   // spread samples over many games
  // match state in which the roller may double
  const len = rnd() < 0.7 ? 5 : 9, s = [ri(0, len - 1), ri(0, len - 1)];   // [roller, opponent]
  const myAway = len - s[0], oppAway = len - s[1];
  if (myAway === 1) continue;                                                 // dead cube for the roller
  const r = rnd(), cube = r < 0.6 ? 1 : r < 0.9 ? 2 : 4, owner = cube === 1 ? -1 : 1;
  if (cube >= myAway) continue;
  const ctx = { myAway, oppAway, cube, pc: myAway === 1 || oppAway === 1, centered: owner === -1, race: E.raceKind(P) };
  const w = E.evalBeforeRoll(P, ctx, 0)[0];
  if (w < 0.6 || w > 0.95) continue;
  const item = { P: Array.from(P), len, score: s, cube, owner }, k = JSON.stringify(item);
  if (seen.has(k)) continue;
  seen.add(k); out.push(item);
}
const file = path.join(__dirname, `cube_${cat}${tag}.json`);
fs.writeFileSync(file, JSON.stringify(out));
console.log(`${path.basename(file)}: ${out.length} positions`);
