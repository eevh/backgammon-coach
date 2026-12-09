// Training positions for the network: positions right after a play, from self-play games (the chosen play and one
// other legal play per turn, so the network learns to tell plays apart) and from prime positions with short timing
// (tests/gnubg/make_positions.cjs "prime", plus a few self-play moves after them).
// Contact positions go to <out>_contact.json (to be labelled by GNU Backgammon, tools/train/label.cjs); others to
// <out>_race.json (labelled with the current network, so training doesn't move race play).
// Run: node tools/build.mjs && node tools/train/make_data.cjs <out prefix> [games=3000] [primes=8000] [seed=11]
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const E = require(path.join(root, 'build', 'engine.cjs'));
E.loadWeights(fs.readFileSync(path.join(root, 'build', 'weights.b64'), 'utf8'));
const [out, gArg, pArg, sArg] = process.argv.slice(2);
const GAMES = +(gArg || 3000), PRIMES = +(pArg || 8000);
let seed = +(sArg || 11) >>> 0;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 1) / 0x80000000; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const ctx = { myAway: 11, oppAway: 11, cube: 1, pc: false };
const seen = new Set(), contact = [], race = [];
function add(Q) {
  if (Q[0] === 15 || Q[26] === 15) return;
  const k = Q.join(','); if (seen.has(k)) return; seen.add(k);
  (E.contact(Q) ? contact : race).push(Array.from(Q));
}
function turn(P, level) {   // P: side to move first; adds the chosen play and one other; returns the position after
  const a = ri(1, 6), b = ri(1, 6), c = E.genMoves(P, a, b, true);
  if (!c.length) return E.swap(P);
  const m = level === 'random' ? c[ri(0, c.length - 1)] : E.chooseMove(P, a, b, ctx, level, rnd);
  add(m.pos);
  if (c.length > 1) { let o = c[ri(0, c.length - 1)]; if (o.key === m.key) o = c[(c.indexOf(o) + 1) % c.length]; add(o.pos); }
  return m.pos[0] === 15 ? null : E.swap(m.pos);
}
const LV = ['easy', 'medium', 'medium', 'hard', 'hard'];
for (let g = 0; g < GAMES; g++) {
  const lv = [LV[ri(0, 4)], LV[ri(0, 4)]];
  let P = E.startPos(), side = 0;
  for (let t = 0; t < 400 && P; t++) { P = turn(P, lv[side]); side = 1 - side; }
  if (g % 500 === 499) console.log(`  ${g + 1} games: ${contact.length} contact, ${race.length} race positions`);
}
// prime positions (same recipe as tests/gnubg/make_positions.cjs, other seeds), all plays of one roll, then 6 moves on
const clash = P => { for (let i = 1; i <= 24; i++) if (P[i] && P[26 + 25 - i]) return true; return false; };
function prime() {
  const P = new Int8Array(52);
  const L = rnd() < 0.6 ? 6 : rnd() < 0.6 ? 5 : 4, p = ri(2, 13 - L);
  for (let i = p; i < p + L; i++) P[i] = 2;
  let left = 15 - 2 * L;
  const spare = ri(0, Math.min(3, left)); for (let k = 0; k < spare; k++) P[ri(p, p + L - 1)]++;
  left -= spare;
  while (left-- > 0) { const r = rnd(); P[r < 0.4 && p > 2 ? ri(1, p - 1) : r < 0.75 ? ri(p + L, 18) : ri(19, 24)]++; }
  const back = ri(1, 3); for (let k = 0; k < back; k++) P[26 + 25 - ri(1, p - 1)]++;
  for (let k = 0; k < 15 - back; k++) P[26 + (rnd() < 0.65 ? ri(1, 6) : ri(7, 12))]++;
  if (rnd() < 0.3) { let i = 24; while (i > 12 && !P[i]) i--; if (!P[i]) return null; P[i]--; P[25] = 1; }
  if (clash(P)) return null;
  return rnd() < 0.5 ? P : E.swap(P);   // half the time the side with the prime is not on roll
}
let made = 0;
while (made < PRIMES) {
  const P0 = prime(); if (!P0) continue; made++;
  const a = ri(1, 6), b = ri(1, 6), c = E.genMoves(P0, a, b, true);
  const pick = c.length <= 6 ? c : c.slice().sort(() => rnd() - 0.5).slice(0, 6);
  pick.forEach(m => add(m.pos));
  let P = P0; for (let t = 0; t < 6 && P; t++) P = turn(P, LV[ri(1, 4)]);
}
fs.writeFileSync(`${out}_contact.json`, JSON.stringify(contact));
fs.writeFileSync(`${out}_race.json`, JSON.stringify(race));
console.log(`${contact.length} contact and ${race.length} race positions -> ${out}_contact.json, ${out}_race.json`);
