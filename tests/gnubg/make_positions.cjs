// Builds a test set for scoring Bert against GNU Backgammon.
// For each random position and roll it stores every legal play (as the resulting position) and the plays Bert
// chooses on Hard and Perfect. tests/gnubg/score.py then asks GNU Backgammon to rate them.
//
// Run: node tools/extract.mjs && node tests/gnubg/make_positions.cjs <category> [count] [seed]
// Categories:
//   bearoff          both sides bearing off, no contact (Perfect uses the exact bear-off database here)
//   race             no contact, checkers still coming home
//   bearoff_contact  you bear off while one or two of Bert's checkers sit in your home board
//   gammon_save      race in which you have none off and are far behind (saving the gammon)
//   gammon_win       race in which Bert has none off and you are far ahead (winning the gammon)
//   midgame          positions reached in self-play between Medium players (contact play)
//   prime            you hold a 5- or 6-point prime with one or two of Bert's checkers trapped behind it, and few
//                    spare checkers (short timing): keep the prime, roll it forward, or leave a shot to recirculate
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const E = require(path.join(root, 'build', 'engine.cjs'));
E.loadWeights(fs.readFileSync(path.join(root, 'build', 'weights.b64'), 'utf8'));
{ const it = E.buildBearoff(); let r; do { r = it.next(); } while (!r.done); }

const cat = process.argv[2], N = +(process.argv[3] || 60);
let seed = +(process.argv[4] || 7);
const tag = seed === 7 ? '' : `_s${seed}`;   // the baseline uses seed 7; other seeds get their own file
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const place = (P, off, n, lo, hi) => { for (let k = 0; k < n; k++) P[off + ri(lo, hi)]++; };
// my checkers live at P[1..25], Bert's at P[27..51] in his own numbering: my point i is his point 25 - i.
const clash = P => { for (let i = 1; i <= 24; i++) if (P[i] && P[26 + 25 - i]) return true; return false; };
const furthest = (P, off) => { let h = 0; for (let i = 1; i <= 24; i++) if (P[off + i]) h = i; return h; };

let midPool = null;
function midgame() {
  if (!midPool) {
    midPool = []; const ctx = { myAway: 5, oppAway: 5, cube: 1, pc: false };
    let P = E.startPos();
    while (midPool.length < N * 20) {
      const m = E.chooseMove(P, ri(1, 6), ri(1, 6), ctx, 'medium', rnd);
      if (m.pos[0] === 15) { P = E.startPos(); continue; }
      P = E.swap(m.pos);
      if (E.contact(P)) midPool.push(P);
    }
  }
  return midPool[ri(0, midPool.length - 1)].slice();
}

function make() {
  const P = new Int8Array(52);
  if (cat === 'bearoff') {
    const a = ri(2, 15), b = ri(2, 15); place(P, 0, a, 1, 6); P[0] = 15 - a; place(P, 26, b, 1, 6); P[26] = 15 - b;
  } else if (cat === 'race') {
    const a = ri(8, 15), b = ri(8, 15); place(P, 0, a, 1, 12); P[0] = 15 - a; place(P, 26, b, 1, 12); P[26] = 15 - b;
    if (furthest(P, 0) <= 6 && furthest(P, 26) <= 6) return null;
  } else if (cat === 'bearoff_contact') {
    const a = ri(4, 15); place(P, 0, a, 1, 6); P[0] = 15 - a;
    const back = ri(1, 2), pt = 25 - ri(1, 6);
    if (back === 2 && rnd() < 0.6) P[26 + pt] = 2; else { P[26 + pt] = 1; if (back === 2) P[26 + 25 - ri(1, 6)]++; }
    place(P, 26, 15 - back, 1, 12);
  } else if (cat === 'gammon_save') {
    for (let k = 0; k < 15; k++) P[rnd() < 0.6 ? ri(7, 16) : ri(1, 16)]++;
    const b = ri(4, 12); place(P, 26, b, 1, 9); P[26] = 15 - b;
  } else if (cat === 'gammon_win') {
    const a = ri(6, 15); place(P, 0, a, 1, 9); P[0] = 15 - a;
    for (let k = 0; k < 15; k++) P[26 + (rnd() < 0.6 ? ri(7, 16) : ri(1, 16))]++;
  } else if (cat === 'midgame') {
    return midgame();
  } else if (cat === 'prime') {
    const L = rnd() < 0.7 ? 6 : 5, p = ri(2, 13 - L);            // prime on my points p .. p+L-1
    for (let i = p; i < p + L; i++) P[i] = 2;
    let left = 15 - 2 * L;
    const spare = ri(0, Math.min(2, left));                        // spares on the prime: little timing
    for (let k = 0; k < spare; k++) P[ri(p, p + L - 1)]++;
    left -= spare;
    while (left-- > 0) { const r = rnd(); P[r < 0.4 && p > 2 ? ri(1, p - 1) : r < 0.75 ? ri(p + L, 18) : ri(19, 24)]++; }
    const back = ri(1, 2), b1 = ri(1, p - 1);                      // Bert's trapped checkers, on my points below the prime
    P[26 + 25 - b1] = back === 2 && rnd() < 0.5 ? 2 : 1;
    if (back === 2 && P[26 + 25 - b1] === 1) { const b2 = ri(1, p - 1); P[26 + 25 - b2]++; }
    for (let k = 0; k < 15 - back; k++) P[26 + (rnd() < 0.65 ? ri(1, 6) : ri(7, 12))]++;   // his home board and outfield
    if (rnd() < 0.3) { const bar = 25; P[bar] = 1; let i = 24; while (i > 12 && !P[i]) i--; if (P[i]) P[i]--; else return null; }   // sometimes I'm on the bar
    if (clash(P)) return null;
    let n = 0; for (let i = 0; i <= 25; i++) n += P[i]; if (n !== 15) return null;
    return P;
  } else throw new Error('unknown category ' + cat);
  if (clash(P)) return null;
  if (cat !== 'bearoff_contact' && furthest(P, 0) + furthest(P, 26) > 24) return null;   // keep races free of contact
  return P;
}

const ctx = { myAway: 11, oppAway: 11, cube: 1, pc: false };   // long match: close to money play, which GNU Backgammon scores
const out = [], seen = new Set();
let tries = 0;
while (out.length < N) {
  // the seed arithmetic below loses bits in plain doubles and can cycle; skip repeats (the baseline sets have none)
  if (++tries > 200 * N) { console.log(`only ${out.length} different positions with this seed; try another seed`); break; }
  const P = make(); if (!P) continue;
  const a = ri(1, 6), b = ri(1, 6);
  const sk = P.join(',') + '|' + a + b; if (seen.has(sk)) continue;
  const cands = E.genMoves(P, a, b, true);
  if (cands.length < 2 || cands.some(c => c.pos[0] === 15)) continue;
  E.setExact(false); const hard = E.chooseMove(P, a, b, ctx, 'hard', rnd).key;
  E.setExact(true); const perfect = E.chooseMove(P, a, b, ctx, 'perfect', rnd).key; E.setExact(false);
  seen.add(sk);
  out.push({ P: Array.from(P), dice: [a, b], hard, perfect,
    cands: cands.map(c => ({ key: c.key, move: E.fmtMove(c.steps), Q: Array.from(c.pos) })) });
}
const file = path.join(__dirname, `positions_${cat}${tag}.json`);
fs.writeFileSync(file, JSON.stringify(out));
console.log(`${cat}: ${out.length} positions, ${out.reduce((t, x) => t + x.cands.length, 0)} plays -> ${path.relative(root, file)}`);
