// Engine checks that need nothing but Node.
// Run: node tools/extract.mjs && node tests/engine/engine.test.cjs
//
// 1. Legal-move generation agrees with an independent brute-force rules checker over thousands of positions
//    reached in self-play (includes hits, bar entry, bear-off, "must use both dice / the larger die" rules).
// 2. Every generated play replays step by step to the same resulting position.
// 3. The exact one-sided bear-off database matches hand-calculated and simulated values.
// 4. A full self-play game finishes at every difficulty level.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const E = require(path.join(root, 'build', 'engine.cjs'));
E.loadWeights(fs.readFileSync(path.join(root, 'build', 'weights.b64'), 'utf8'));

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };

let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const die = () => 1 + Math.floor(rnd() * 6);

// ---------- 1 + 2: move generation ----------
function brute(P, a, b) {
  const res = new Map();
  function rec(Q, dice, used, first) {
    let moved = false;
    for (let i = 0; i < dice.length; i++) {
      if (i > 0 && dice[i] === dice[i - 1]) continue;
      const d = dice[i];
      for (let s = 25; s >= 1; s--) {
        const r = E.step(Q, s, d);
        if (r) { moved = true; rec(r.P, dice.slice(0, i).concat(dice.slice(i + 1)), used + 1, used === 0 ? d : first); }
      }
    }
    if (!moved) {
      const k = E.key(Q), e = res.get(k);
      if (!e || e.used < used || (e.used === used && used === 1 && first > e.first)) res.set(k, { used, first });
    }
  }
  rec(P, a === b ? [a, a, a, a] : [Math.max(a, b), Math.min(a, b)], 0, 0);
  let mx = 0; for (const v of res.values()) mx = Math.max(mx, v.used);
  const hi = Math.max(a, b); let anyHi = false;
  if (mx === 1 && a !== b) for (const v of res.values()) if (v.used === 1 && v.first === hi) anyHi = true;
  const out = new Set();
  for (const [k, v] of res) if (v.used === mx && !(mx === 1 && a !== b && anyHi && v.first !== hi)) out.add(k);
  return out;
}
{
  const ctx = { myAway: 5, oppAway: 5, cube: 1, pc: false };
  let P = E.startPos(), bad = 0, replayBad = 0, n = 0;
  for (let g = 0; g < 3000; g++) {
    const a = die(), b = die();
    const gm = E.genMoves(P, a, b);
    const s1 = new Set(gm.map(c => c.key)), s2 = brute(P, a, b);
    let same = s1.size === s2.size; if (same) for (const k of s1) if (!s2.has(k)) same = false;
    if (!same) bad++;
    for (const c of gm) {
      let Q = P, ok = true;
      for (const [f, t, h, d] of c.steps) { const r = E.step(Q, f, d); if (!r || r.to !== t || r.hit !== h) { ok = false; break; } Q = r.P; }
      if (!ok || E.key(Q) !== c.key) replayBad++;
    }
    n++;
    const m = E.chooseMove(P, a, b, ctx, 'medium', rnd);
    if (m.pos[0] === 15) { P = E.startPos(); continue; }
    P = E.swap(m.pos);
  }
  check(bad === 0, `move generation matches brute force on ${n} positions (${bad} mismatches)`);
  check(replayBad === 0, `every generated play replays to its position (${replayBad} failures)`);
}

// ---------- 3: bear-off database ----------
{
  const it = E.buildBearoff(); let r; do { r = it.next(); } while (!r.done);
  check(E.boReady(), 'bear-off database builds');
  const Q = new Int8Array(52);
  Q[6] = 1; Q[0] = 14;
  check(Math.abs(E.boMean(Q, 0) - 1.25) < 1e-4, `one checker on the 6-point needs 1.25 rolls on average (got ${E.boMean(Q, 0).toFixed(4)})`);
  const R = new Int8Array(52); R[1] = 1; R[0] = 14;
  check(Math.abs(E.boMean(R, 0) - 1) < 1e-6, 'one checker on the 1-point needs exactly 1 roll');
  // simulate a 15-checker bear-off with the database's own greedy play and compare the mean
  const S = new Int8Array(52); for (const [p, k] of [[6, 3], [5, 3], [4, 3], [3, 2], [2, 2], [1, 2]]) S[p] = k; S[26 + 6] = 15;
  const exact = E.boMean(S, 0);
  let tot = 0; const N = 20000;
  for (let i = 0; i < N; i++) {
    let X = S.slice(), rolls = 0;
    while (X[0] < 15 && rolls < 100) {
      const cands = E.genMoves(X, die(), die(), false);
      let best = null, bm = 1e9;
      for (const c of cands) { const v = c.pos[0] === 15 ? 0 : E.boMean(c.pos, 0); if (v < bm) { bm = v; best = c.pos; } }
      X = best; rolls++;
    }
    tot += rolls;
  }
  const sim = tot / N;
  check(Math.abs(sim - exact) < 0.05, `15-checker bear-off: database ${exact.toFixed(3)} rolls vs simulated ${sim.toFixed(3)}`);
}

// ---------- 4: full games finish at every level ----------
for (const level of ['easy', 'medium', 'hard', 'perfect']) {
  let P = E.startPos(), plies = 0, done = false;
  const ctx = { myAway: 5, oppAway: 5, cube: 1, pc: false };
  const t0 = Date.now();
  while (plies < 400) {
    const m = E.chooseMove(P, die(), die(), ctx, level, rnd);
    plies++;
    if (m.pos[0] === 15) { done = true; break; }
    P = E.swap(m.pos);
  }
  check(done, `self-play game finishes on ${level} (${plies} moves, ${Date.now() - t0} ms)`);
}

// ---------- 5: cube settings: contact positions use CONTACT_CUBE, races RACE_CUBE ----------
{
  const C = E.CONTACT_CUBE, R = E.RACE_CUBE.race;
  let ok = true, nearTooGood = 0, n = 0;
  for (const race of [null, 'race']) for (const centered of [true, false]) for (let w = 0.55; w < 0.98; w += 0.03) for (const gw of [0, 0.15, 0.35]) {
    const o = Float64Array.of(w, gw * w, 0, 0.05 * (1 - w), 0);
    const ctx = { myAway: 7, oppAway: 7, cube: centered ? 1 : 2, pc: false, centered, race };
    const ca = E.cubeAnalysis(o, ctx), rc = race ? R : C;
    const gap = centered ? Math.min(rc.capC, rc.gapC * ca.tp) : Math.min(rc.capO, rc.gapO * ca.tp);
    // the margin is at most what the gammon chances are worth: none without them
    const gVal = Math.max(0, ca.ND - E.mwc(Float64Array.of(w, 0, 0, o[3], o[4]), ctx));
    const tg = race ? 0 : Math.min(C.tg, gVal);
    if (Math.abs(ca.gap - gap) > 1e-12 || ca.tooGood !== (!ca.shouldTake && ca.ND + tg > ca.DP)) ok = false;
    if (!race && !ca.shouldTake && ca.ND < ca.DP && ca.ND + tg > ca.DP) { nearTooGood++; if (ca.action !== 'nodouble' || ca.reason !== 'toogood') ok = false; }
    if (!race && gw === 0 && ca.reason === 'toogood') ok = false;
    n++;
  }
  check(ok && nearTooGood > 0, `cube windows and "too good" margin follow CONTACT_CUBE / RACE_CUBE (${n} cases, ${nearTooGood} within the margin)`);
  // a near-certain win with no gammon chances is a cash, never "too good" (the coach said "too good" at 0.0% gammons)
  const sure = E.cubeAnalysis(Float64Array.of(0.97, 0, 0, 0.001, 0), { myAway: 4, oppAway: 5, cube: 1, pc: false, centered: true, race: null });
  check(sure.action === 'double' && sure.reason === 'cash', `no gammon chances: a near-certain win is a double and pass, not "too good" (${sure.reason})`);
}

// ---------- 6: cube evaluation two rolls ahead (coach and Perfect) ----------
{
  let P = E.startPos(), ok = true, n = 0, ms = 0;
  const ctx = { myAway: 5, oppAway: 5, cube: 1, pc: false, centered: true, race: null };
  for (let k = 0; k < 24; k++) {
    P = E.swap(E.chooseMove(P, die(), die(), ctx, 'medium', rnd).pos);
    if (P[26] === 15 || P[0] === 15) break;
    if (k % 4) continue;
    const t0 = Date.now(), o2 = E.evalBeforeRoll(P, ctx, 2); ms = Math.max(ms, Date.now() - t0);
    const o1 = E.evalBeforeRoll(P, ctx, 1);
    if (!(o2[0] >= 0 && o2[0] <= 1 && o2[1] <= o2[0] + 1e-9 && o2[3] <= 1 - o2[0] + 1e-9 && Math.abs(o2[0] - o1[0]) < 0.25)) ok = false;
    n++;
  }
  check(ok && n > 2 && E.LEVELS.perfect.cubeDepth === 2 && E.LEVELS.hard.cubeDepth === 1,
    `cube evaluation two rolls ahead gives sane probabilities (${n} positions, slowest ${ms} ms); Perfect uses it, Hard not`);
}

// ---------- 7: Hard looks one roll ahead when bearing off against contact (like Perfect), nowhere else ----------
{
  const ctx = { myAway: 11, oppAway: 11, cube: 1, pc: false };
  let same = 0, n = 0, other = 0, otherSame = 0, tries = 0;
  E.setExact(false);
  while (n < 20 && ++tries < 5000) {
    const P = new Int8Array(52);
    const mine = 4 + Math.floor(rnd() * 12); for (let k = 0; k < mine; k++) P[1 + Math.floor(rnd() * 6)]++; P[0] = 15 - mine;
    P[26 + 19 + Math.floor(rnd() * 6)] = 1; for (let k = 0; k < 14; k++) P[26 + 1 + Math.floor(rnd() * 12)]++;
    let clash = false; for (let i = 1; i <= 24; i++) if (P[i] && P[26 + 25 - i]) clash = true;
    if (clash || !E.bearoffContact(P)) continue;
    const a = die(), b = die();
    if (E.genMoves(P, a, b, true).length < 3) continue;
    n++; if (E.chooseMove(P, a, b, ctx, 'hard', rnd).key === E.chooseMove(P, a, b, ctx, 'perfect', rnd).key) same++;
  }
  let Q = E.startPos();   // self-play positions that are not bearing off against contact: Hard plays as before
  for (let k = 0; k < 60 && other < 30; k++) {
    const a = die(), b = die(), m = E.chooseMove(Q, a, b, ctx, 'medium', rnd);
    if (k > 4 && !E.bearoffContact(Q)) {
      other++;
      const now = E.chooseMove(Q, a, b, ctx, 'hard', rnd).key;
      E.setOpts({ deepBoc: false }); const before = E.chooseMove(Q, a, b, ctx, 'hard', rnd).key; E.setOpts({});
      if (now === before) otherSame++;
    }
    Q = m.pos[0] === 15 ? E.startPos() : E.swap(m.pos);
  }
  check(n === 20 && same === n && otherSame === other && !E.bearoffContact(E.startPos()),
    `Hard matches Perfect bearing off against contact (${same}/${n}) and keeps its 0-ply play elsewhere (${otherSame}/${other})`);
}

// ---------- 8: network inputs: 209 (201 + prime/timing), weights with 201 inputs still load ----------
{
  const X = new Float32Array(209);
  E.encode(E.startPos(), X, 209);
  const startZero = Array.from(X.slice(201)).every(v => v === 0);
  // a 6-point prime (points 4-9) with one enemy checker behind it on its 2-point (my point 23)
  const P = new Int8Array(52);
  for (let i = 4; i <= 9; i++) P[i] = 2; P[13] = 3;
  P[26 + 23] = 1; P[26 + 6] = 14;
  E.encode(P, X, 209);
  const prime = X[201] === 1 && Math.abs(X[202] - 1 / 3) < 1e-6 && X[204] === 1;
  const w201 = Buffer.alloc((201 * 80 + 80 + 5 * 80 + 5) * 4).toString('base64');
  const cur = fs.readFileSync(path.join(root, 'build', 'weights.b64'), 'utf8');
  E.loadWeights(w201); const n201 = E.netInputs();
  E.loadWeights(cur);
  check(E.netInputs() === 209 && n201 === 201 && startZero && prime,
    `network has ${E.netInputs()} inputs, old 201-input weights load (${n201}), prime inputs (start ${startZero ? 'zero' : 'not zero'}, 6-prime ${prime ? 'seen' : 'missed'})`);
}

// ---------- 9: bearing off against contact the coach looks two rolls ahead ----------
{
  const ctx = { myAway: 11, oppAway: 11, cube: 1, pc: false };
  const coach = (P, a, b, o) => { E.setOpts(o); try { return E.analyzePlay(P, a, b, ctx, null).best.pos; } finally { E.setOpts({}); } };
  // gnubg bearoff_contact_s101 #9, 3-2: 5/off leaves a blot that the computer's three checkers on the 1- and 3-points hit
  // (rollouts: 0.40 worse than 6/3 5/3); with the 80-unit network the coach called 5/off best one roll ahead
  const P = Int8Array.from([11, 0, 0, 0, 0, 1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 2, 1, 3,
    0, 0, 1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0]);
  const m = coach(P, 3, 2, {}), now = [m[6], m[5], m[3], m[0]].join(','), hard = E.chooseMove(P, 3, 2, ctx, 'hard', rnd).pos;
  check(now === '2,0,2,11' && E.key(hard) === E.key(m), `bearing off against contact the coach and Hard play 6/3 5/3, not 5/off (coach ${now})`);
  // gnubg bearoff_contact_s202 #7, 4-3: 4/off 4/1 is better than 6/2 6/3* (gnubg 2-ply 0.07, rollouts 0.12), which the
  // 160-unit network still prefers one roll ahead. If a new network gets this right too, look for another such position.
  const P2 = Int8Array.from([3, 2, 3, 0, 2, 3, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 1, 0, 4,
    0, 0, 4, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
  const two = coach(P2, 4, 3, {}), one = coach(P2, 4, 3, { boc: '2ply' }), hard2 = E.chooseMove(P2, 4, 3, ctx, 'hard', rnd).pos;
  check(two[4] === 0 && two[0] === 4 && one[6] === 0 && E.key(hard2) === E.key(two),
    `two rolls ahead the coach and Hard find 4/off 4/1 (${two[0]} off), one roll ahead it plays 6/2 6/3* (${one[0]} off)`);
}

// ---------- a network with more hidden units ----------
{
  const b64 = fs.readFileSync(path.join(root, 'build', 'weights.b64'), 'utf8').trim(), f = new Float32Array(Uint8Array.from(Buffer.from(b64, 'base64')).buffer);
  const nin = E.netInputs(), nh = (f.length - 5) / (nin + 6), big = nh + 40, g = new Float32Array(big * (nin + 6) + 5), P = E.startPos(), was = E.evalNet(P);
  for (let i = 0; i < nin + 1; i++) for (let j = 0; j < big; j++) g[i * big + j] = j < nh ? f[i * nh + j] : 0.1;   // inputs and biases
  for (let k = 0; k < 5; k++) { for (let j = 0; j < nh; j++) g[(nin + 1 + k) * big + j] = f[(nin + 1 + k) * nh + j]; g[g.length - 5 + k] = f[f.length - 5 + k]; }
  E.loadWeights(Buffer.from(g.buffer).toString('base64')); const now = E.evalNet(P); E.loadWeights(b64);
  check(E.netInputs() === nin && was.every((v, k) => Math.abs(v - now[k]) < 1e-9), `the hidden layer's size is read from the weights (${nh}; ${big} with idle extra units gives the same chances)`);
}
// ---------- exact gammon chances at the end of a race ----------
{
  const P = new Int8Array(52); for (const [k, n] of Object.entries({ 11: 3, 6: 3, 5: 2, 4: 3, 3: 2, 1: 2 })) P[k] = n;
  P[26] = 14; P[27] = 1;
  const ctx = { myAway: 5, oppAway: 3, cube: 1, pc: false, centered: true, race: 'race' };
  const now = E.evalBeforeRoll(P, ctx, 1);
  check(Math.abs(now[3] - 34 / 36) < 1e-9, `three checkers on the 11-point, the computer one left: only 5-5 and 6-6 save the gammon (${(now[3] * 100).toFixed(1)}%)`);
  const Q = P.slice(); Q[26] = 12; Q[27] = 2; Q[28] = 1;   // the computer to roll with three left: 1/6 doubles end it at once
  check(Math.abs(E.evalAfter(Q)[3] - (1 / 6 + 5 / 6 * 34 / 36)) < 1e-9, 'the same one roll earlier: 95.4%');
  // against simulation of a harder case, the loser choosing by the exact figure
  const S0 = new Int8Array(52); for (const [k, n] of Object.entries({ 13: 1, 9: 2, 6: 6, 4: 6 })) S0[k] = n; S0[26] = 11; S0[27] = 2; S0[28] = 2;
  const want = E.evalBeforeRoll(S0, ctx, 1)[3]; let lost = 0; const N = 1500;
  for (let i = 0; i < N; i++) {
    let R = S0;
    for (;;) {
      let best = null, bv = 2; for (const m of E.genMoves(R, die(), die(), false)) { const v = m.pos[0] ? 0 : E.gammonExact(m.pos, 26, true); if (v < bv) { bv = v; best = m.pos; } }
      if (best[0]) break;
      let W = E.swap(best), wb = null, wv = -1; for (const m of E.genMoves(W, die(), die(), false)) if (m.pos[0] > wv) { wv = m.pos[0]; wb = m.pos; }
      if (wb[0] === 15) { lost++; break; }
      R = E.swap(wb);
    }
  }
  check(Math.abs(lost / N - want) < 0.04, `exact gammon chance ${want.toFixed(3)} agrees with ${N} played-out games (${(lost / N).toFixed(3)})`);
}
// ---------- the higher die first, when the order doesn't matter ----------
{
  let same = true, high = 0, n = 0, P = E.startPos();
  for (let k = 0; k < 400; k++) {
    const a = die(), b = die(), l = E.genMoves(P, a, b, true), m = l[Math.floor(rnd() * l.length)], st = E.highDieFirst(P, m.steps);
    let Q = P, hits = 0; for (const [f, t, h, d] of st) { const r = E.step(Q, f, d); if (!r || r.to !== t || r.hit !== h) { same = false; break; } Q = r.P; hits += h ? 1 : 0; }
    if (E.key(Q) !== m.key || hits !== m.steps.filter(s => s[2]).length) same = false;
    if (st.length === 2 && a !== b) { n++; if (st[0][3] > st[1][3]) high++; }
    P = m.pos[0] === 15 ? E.startPos() : E.swap(m.pos);
  }
  check(same && high / n > 0.8, `the computer's steps: higher die first in ${high} of ${n} plays, always the same position and hits`);
  const o = E.highDieFirst(E.startPos(), [[24, 23, false, 1], [13, 7, false, 6]]);
  check(o[0][3] === 6 && o[1][3] === 1, '24/23 13/7 with 6-1 plays the 6 first');
}
// ---------- luck ----------
{
  const ctx = { myAway: 5, oppAway: 5, cube: 1, pc: false, centered: true, race: null }, P = E.startPos(); let sum = 0;
  for (const [a, b, w] of E.ROLLS) sum += w * E.rollLuck(P, a, b, ctx);
  check(Math.abs(sum) < 1e-9 && E.rollLuck(P, 3, 1, ctx) > 0 && E.rollLuck(P, 4, 1, ctx) < 0, 'luck averages to zero over all rolls; 3-1 is lucky, 4-1 is not');
}
// ---------- the coach's reason when no roll or rule sets the plays apart ----------
{
  // positions from self-play: mine, the computer's, dice, my play, the stronger one, the expected reason
  const pos = (me, cpu) => { const P = new Int8Array(52); for (const k in me) P[+k] = me[k]; for (const k in cpu) P[26 + +k] = cpu[k]; return P; };
  const cases = [
    ['deep', { 1: 2, 5: 3, 6: 2, 8: 2, 12: 1, 13: 4, 23: 1 }, { 3: 2, 5: 2, 6: 4, 7: 1, 18: 2, 21: 2, 22: 2 }, 5, 5, '23/18*/13 6/1(2)', '23/18*/8 13/8', { pt: 1, n: 4 }],
    ['board', { 3: 2, 4: 2, 5: 2, 6: 3, 7: 2, 13: 2, 20: 2 }, { 1: 2, 2: 1, 4: 2, 6: 3, 9: 1, 13: 2, 17: 2, 23: 2 }, 2, 1, '5/3 5/4', '6/3', { u: 3, b: 4 }],
    ['home', { 1: 2, 2: 3, 3: 1, 5: 1, 6: 4, 8: 1, 9: 1, 11: 1, 19: 1 }, { 0: 13, 1: 2 }, 5, 3, '9/4 6/3', '19/11', { n: 5, left: 4 }],
    ['off', { 0: 1, 1: 3, 2: 7, 3: 2, 5: 1, 6: 1 }, { 0: 1, 1: 2, 2: 4, 3: 3, 4: 4, 6: 1 }, 3, 5, '6/1 5/2', '5/off 3/off', { u: 0, b: 2 }],
    ['out', { 3: 2, 5: 2, 6: 4, 8: 2, 13: 2, 24: 2, 25: 1 }, { 3: 2, 4: 2, 6: 5, 8: 2, 13: 2, 23: 1, 24: 1 }, 1, 5, 'bar/24 13/8', 'bar/20 6/5', { u: 18, b: 32 }],
    ['make', { 2: 2, 3: 2, 4: 3, 5: 2, 6: 2, 20: 2, 25: 2 }, { 1: 8, 2: 4, 3: 2, 14: 1 }, 6, 6, 'bar/19(2) 20/14(2)', 'bar/19 bar/7', { u: 1, b: 12 }],
    ['blot', { 0: 6, 2: 3, 3: 2, 4: 4 }, { 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2, 7: 1, 18: 1, 24: 1 }, 2, 6, '4/off 2/off', '4/2 4/off', { u: 32, b: 8 }],
  ];
  for (const [kind, me, cpu, a, b, user, best, want] of cases) {
    const P = pos(me, cpu), l = E.genMoves(P, a, b, true), f = m => { const c = l.find(c => E.fmtMove(c.steps) === m); return c && { pos: c.pos, probs: E.evalAfter(c.pos) }; };
    const U = f(user), B = f(best), w = U && B && E.whyStory(P, U, B), back = U && B && E.whyStory(P, B, U);
    const ok = w && w.kind === kind && Object.keys(want).every(k => w[k] === want[k]) && !(back && back.kind === kind);
    check(ok, `reason '${kind}' for ${best} over ${user}: ${JSON.stringify(w)}`);
  }
  const Q = E.startPos(), n = E.nextRolls(Q);
  check(n.make > 0 && n.make <= 36 && n.out > 0 && n.out <= 36, `next rolls from the start: ${n.make} make a point, ${n.out} move a back checker out`);
}
// ---------- the coach on keeping a prime ----------
{
  const ctx = { myAway: 5, oppAway: 5, cube: 1, pc: false };
  const story = (P0, a, b, user, best) => {
    const P = Int8Array.from(P0), l = E.genMoves(P, a, b, true), f = m => l.find(c => E.fmtMove(c.steps) === m), U = f(user), B = f(best);
    return { s: E.primeStory(P, U, B), why: E.explainMove(P, Object.assign({}, U, { probs: E.evalAfter(U.pos) }), Object.assign({}, B, { probs: E.evalAfter(B.pos) }), ctx).join(' ') };
  };
  const run = r => r.hi + '-' + r.lo;
  // the computer's checker stands right behind the 9- to 4-points: past five in a row it needs a 6 (11 rolls), past six nothing helps
  const k = story([0,0,2,0,2,2,2,2,2,2,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2,2,2,2,2,0,1,1,0,0,1,1,0,0,0,0,0,0,0,0,0,1,0,0,0], 5, 1, '9/4 9/8', '10/4');
  check(k.s && k.s.kind === 'keep' && run(k.s.was) === '9-4' && k.s.user.len === 5 && k.s.best.len === 6 && k.s.escU === 11 && k.s.escB === 0,
    `breaking a 6-point prime: the computer gets out with ${k.s && k.s.escU} rolls instead of ${k.s && k.s.escB}`);
  check(/keeps a 6-point prime/.test(k.why) && !/builds a/.test(k.why), 'a prime that was already there is kept, not built');
  const fw = story([0,0,0,2,0,2,2,2,2,2,2,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,3,2,0,2,0,2,0,0,1,2,0,1,0,0,0,0,0,0,0,0,0,0,2,0,0], 5, 6, '17/12 9/3', '10/4 9/4').s;
  check(fw && fw.kind === 'keep' && run(fw.was) === '10-5' && run(fw.best) === '8-3', 'moving a prime forward in one piece counts as keeping it');
  const mo = story([0,0,0,0,0,3,2,3,2,2,2,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,2,2,3,0,3,2,0,0,0,1,0,0,0,0,0,0,0,0,0,1,0,0,0], 4, 4, '10/6 7/3* 7/3(2)', '8/4(2) 7/3* 7/3').s;
  check(mo && mo.kind === 'most' && mo.user.len === 2 && mo.best.len === 4, 'both plays shorten the prime, the stronger one less');
  const re = story([0,0,0,0,0,0,0,3,2,2,2,2,2,0,0,0,1,1,0,0,0,0,0,0,0,0,0,2,1,0,1,2,4,1,0,0,1,0,1,0,0,0,0,0,0,1,0,1,0,0,0,0], 6, 3, '17/8', '16/13* 12/6*').s;
  check(re && re.kind === 'release' && re.hits, 'giving up part of a prime to hit is recognised');
  const swapped = story([0,0,2,0,2,2,2,2,2,2,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2,2,2,2,2,0,1,1,0,0,1,1,0,0,0,0,0,0,0,0,0,1,0,0,0], 5, 1, '10/4', '9/4 9/8').s, off = story([1,3,3,2,2,2,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,5,2,0,3,2,2,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1], 2, 5, '5/off 4/2', '5/3 5/off').s;
  check(!swapped && !off, 'no prime advice when the stronger play breaks it for no visible reason, or when bearing off');
  // the length agrees with the network's own prime input, over self-play positions
  let P = E.startPos(), n = 0, bad = 0; const X = new Float32Array(8);
  for (let i = 0; i < 4000; i++) {
    const l = E.genMoves(P, die(), die(), false), Q = l[Math.floor(rnd() * l.length)].pos;
    E.primeFeatures(Q, X, 0); const h = E.holdingPrime(Q), want = Math.round(X[0] * 6);
    if (want) n++; if ((h.len >= 3 ? h.len : 0) !== want) bad++;
    P = Q[0] === 15 ? E.startPos() : E.swap(Q);
  }
  check(!bad && n > 100, `primes found agree with the network's prime input (${n} positions with one, ${bad} differ)`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall engine checks passed');
process.exit(failures ? 1 : 0);
