/* Backgammon engine: rules, neural-net evaluation, match equity, AI and coaching.
   Position = Int8Array(52): [0..25] side to move ("me"), [26..51] opponent, each in its own numbering.
   index 0 = borne off, 1..24 points (moving toward 0), 25 = bar. */
(function (root) {
'use strict';
const NBASE = 201, NFEAT = 8, NOUT = 5;
let NH = 80;      // hidden units; read from the weights
let NIN = NBASE;   // 201, or 209 for a network trained with the prime/timing inputs (primeFeatures); read from the weights
let W1 = null, B1 = null, W2 = null, B2 = null;
let ACC = new Float64Array(NH), HID = new Float64Array(NH);

function loadWeights(b64) {
  let bin;
  if (typeof atob === 'function') {
    const s = atob(b64); bin = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bin[i] = s.charCodeAt(i);
  } else bin = new Uint8Array(Buffer.from(b64, 'base64'));
  const f = new Float32Array(bin.buffer, 0, bin.byteLength >> 2);
  const nin = [NBASE + NFEAT, NBASE].find(n => (f.length - NOUT) % (n + 1 + NOUT) === 0);   // no size under 207 hidden units fits both
  if (!nin) throw new Error('weights of ' + f.length + ' numbers fit no network');
  NIN = nin; NH = (f.length - NOUT) / (nin + 1 + NOUT);
  if (ACC.length !== NH) { ACC = new Float64Array(NH); HID = new Float64Array(NH); }
  let o = 0;
  W1 = f.slice(o, o += NIN * NH); B1 = f.slice(o, o += NH);
  W2 = f.slice(o, o += NOUT * NH); B2 = f.slice(o, o += NOUT);
}

const ROLLS = [];
for (let a = 1; a <= 6; a++) for (let b = a; b <= 6; b++) ROLLS.push([b, a, a === b ? 1 : 2]);

function startPos() {
  const P = new Int8Array(52);
  for (const [pt, n] of [[24, 2], [13, 5], [8, 3], [6, 5]]) { P[pt] = n; P[26 + pt] = n; }
  return P;
}
function swap(P) { const Q = new Int8Array(52); Q.set(P.subarray(26, 52), 0); Q.set(P.subarray(0, 26), 26); return Q; }
function allHome(P) { for (let i = 7; i <= 25; i++) if (P[i]) return false; return true; }
function key(P) { return String.fromCharCode.apply(null, P); }

function step(P, s, d) {
  if (P[s] <= 0) return null;
  if (P[25] > 0 && s !== 25) return null;
  const t = s - d;
  if (t >= 1) {
    const oi = 51 - t;
    if (P[oi] >= 2) return null;
    const Q = P.slice(); Q[s]--; Q[t]++;
    let hit = false;
    if (Q[oi] === 1) { Q[oi] = 0; Q[51]++; hit = true; }
    return { P: Q, to: t, hit };
  }
  if (!allHome(P)) return null;
  if (t < 0) { for (let i = s + 1; i <= 6; i++) if (P[i]) return null; }
  const Q = P.slice(); Q[s]--; Q[0]++;
  return { P: Q, to: 0, hit: false };
}

/* All legal plays (unique resulting positions). Each: {pos, key, steps:[[from,to,hit,die],...]} */
function genMoves(P, a, b, withSteps) {
  if (withSteps === undefined) withSteps = true;
  const map = new Map(), list = [];
  function add(Q, used, d1, steps) {
    const k = key(Q), e = map.get(k);
    if (e !== undefined) {
      const c = list[e];
      if (used > c.used) { c.used = used; c.d1 = d1; c.steps = steps; }
      else if (used === c.used && used === 1 && d1 > c.d1) { c.d1 = d1; c.steps = steps; }
      return;
    }
    map.set(k, list.length); list.push({ pos: Q, key: k, used, d1, steps });
  }
  function rec(Q, dice, idx, maxFrom, first, steps) {
    let moved = false;
    if (idx < dice.length) {
      const d = dice[idx];
      for (let s = maxFrom; s >= 1; s--) {
        const r = step(Q, s, d);
        if (r) {
          moved = true;
          rec(r.P, dice, idx + 1, s, idx === 0 ? d : first, withSteps ? steps.concat([[s, r.to, r.hit, d]]) : null);
        }
      }
    }
    if (!moved) add(Q, idx, first, steps);
  }
  if (a === b) rec(P, [a, a, a, a], 0, 25, 0, []);
  else { rec(P, [a, b], 0, 25, 0, []); rec(P, [b, a], 0, 25, 0, []); }
  let mx = 0; for (const c of list) if (c.used > mx) mx = c.used;
  const hi = Math.max(a, b); let anyHi = false;
  if (mx === 1 && a !== b) for (const c of list) if (c.used === 1 && c.d1 === hi) anyHi = true;
  const out = list.filter(c => c.used === mx && !(mx === 1 && a !== b && anyHi && c.d1 !== hi));
  out.maxUsed = mx;
  return out;
}

function pips(P, off) { let t = 0; for (let i = 1; i <= 25; i++) t += i * P[off + i]; return t; }
function contact(P) {
  let hm = 0, ho = 0;
  for (let i = 25; i >= 1; i--) if (P[i]) { hm = i; break; }
  for (let i = 25; i >= 1; i--) if (P[26 + i]) { ho = i; break; }
  return hm + ho > 25;
}
/* bearing off (every checker of the side to move in its home board or off) while the opponent still has contact */
function bearoffContact(P) {
  for (let i = 7; i <= 25; i++) if (P[i]) return false;
  return contact(P);
}
function hitRoll(P, mo, src, a, b) {
  for (let k = 0; k < src.length; k++) {
    const s = src[k];
    if (a !== b) {
      let t = s - a; if (t >= 1 && P[mo + 25 - t] === 1) return true;
      t = s - b; if (t >= 1 && P[mo + 25 - t] === 1) return true;
      let m = s - a; if (m >= 1 && P[mo + 25 - m] < 2) { t = m - b; if (t >= 1 && P[mo + 25 - t] === 1) return true; }
      m = s - b; if (m >= 1 && P[mo + 25 - m] < 2) { t = m - a; if (t >= 1 && P[mo + 25 - t] === 1) return true; }
    } else {
      let m = s;
      for (let q = 0; q < 4; q++) { m -= a; if (m < 1) break; if (P[mo + 25 - m] === 1) return true; if (P[mo + 25 - m] >= 2) break; }
    }
  }
  return false;
}
/* approximate shots: tgt 0 => opponent (on roll) hitting my blots; tgt 1 => me hitting opponent blots */
function shotsApprox(P, tgt) {
  const mo = tgt === 0 ? 0 : 26, oo = tgt === 0 ? 26 : 0;
  let any = false; for (let i = 1; i <= 24; i++) if (P[mo + i] === 1) { any = true; break; }
  if (!any) return 0;
  const src = [];
  if (P[oo + 25] > 0) src.push(25); else for (let j = 24; j >= 1; j--) if (P[oo + j] > 0) src.push(j);
  let cnt = 0;
  for (let a = 1; a <= 6; a++) for (let b = a; b <= 6; b++) if (hitRoll(P, mo, src, a, b)) cnt += a === b ? 1 : 2;
  return cnt;
}

/* Prime and timing inputs, for each side (k = 0 the side that just played, 1 the side on roll), at X[201 + 4k ...]:
   the longest run of made points with at least one enemy checker behind it (/6), the enemy checkers it holds (/3),
   timing (pips the side can play without breaking that run, /60), and the escape rolls of the side's own rearmost
   checker past the enemy's points within 12 pips (/36). Zero for runs shorter than 3. */
function primeFeatures(P, X, at) {
  for (let k = 0; k < 2; k++) {
    const me = k * 26, op = 26 - me;
    let best = 0, bestA = 0, held = 0;
    let oppBack = P[op + 25] > 0 ? 0 : 25;   // the enemy's rearmost checker in my numbering (bar = 0)
    if (oppBack) for (let j = 24; j >= 1; j--) if (P[op + j]) { oppBack = 25 - j; break; }
    for (let i = 1; i <= 24;) {
      if (P[me + i] < 2) { i++; continue; }
      let j = i; while (j + 1 <= 24 && P[me + j + 1] >= 2) j++;
      if (oppBack < i && j - i + 1 > best) { best = j - i + 1; bestA = i; }
      i = j + 1;
    }
    let timing = 0;
    if (best >= 3) {
      held = P[op + 25]; for (let j = 1; j <= 24; j++) if (P[op + j] && 25 - j < bestA) held += P[op + j];
      for (let i = 1; i <= 25; i++) {
        let n = P[me + i]; if (i >= bestA && i < bestA + best) n -= 2;
        if (n > 0) timing += n * (i - 1);
      }
    } else best = 0;
    let back = 0; for (let i = 25; i >= 1; i--) if (P[me + i]) { back = i; break; }
    const blk = m => m >= 1 && m <= 24 && P[op + 25 - m] >= 2;
    let target = 0; for (let m = Math.max(1, back - 12); m < back; m++) if (blk(m)) { target = m; break; }
    let esc = 36;
    if (target) {
      esc = 0;
      for (let a = 1; a <= 6; a++) for (let b = a; b <= 6; b++) {
        let ok = false;
        if (a === b) { let m = back; for (let q = 0; q < 4; q++) { m -= a; if (m < 1 || blk(m)) break; if (m < target) { ok = true; break; } } }
        else for (const [d1, d2] of [[a, b], [b, a]]) {
          const m = back - d1; if (m < 1 || blk(m)) continue;
          if (m < target) { ok = true; break; }
          const t = m - d2; if (t >= 1 && !blk(t) && t < target) { ok = true; break; }
        }
        if (ok) esc += a === b ? 1 : 2;
      }
    }
    X[at + 4 * k] = best / 6; X[at + 4 * k + 1] = held / 3; X[at + 4 * k + 2] = Math.min(timing, 120) / 60;
    X[at + 4 * k + 3] = esc / 36;
  }
}
const X = new Float32Array(NBASE + NFEAT);
/* the network's inputs for P (a position right after a play), into X; also used by the trainer (tools/train) */
function encode(P, X, nin) {
  X.fill(0);
  for (let k = 0; k < 2; k++) {
    const off = k * 26, base = k * 98;
    for (let i = 1; i <= 24; i++) {
      const n = P[off + i];
      if (n >= 1) {
        const q = base + (i - 1) * 4; X[q] = 1;
        if (n >= 2) { X[q + 1] = 1; if (n >= 3) { X[q + 2] = 1; if (n > 3) X[q + 3] = (n - 3) * 0.5; } }
      }
    }
    X[base + 96] = P[off + 25] * 0.5; X[base + 97] = P[off] / 15;
  }
  X[196] = shotsApprox(P, 0) / 36; X[197] = shotsApprox(P, 1) / 36;
  X[198] = pips(P, 0) / 100; X[199] = pips(P, 26) / 100; X[200] = contact(P) ? 1 : 0;
  if ((nin || NIN) > NBASE) primeFeatures(P, X, NBASE);
  return X;
}
function evalNet(P) {
  encode(P, X);
  const NH = ACC.length, W1_ = W1, ACC_ = ACC;
  for (let j = 0; j < NH; j++) ACC[j] = B1[j];
  for (let i = 0; i < NIN; i++) {
    const v = X[i];
    if (v !== 0) { const off = i * NH; for (let j = 0; j < NH; j++) ACC_[j] += v * W1_[off + j]; }
  }
  for (let j = 0; j < NH; j++) HID[j] = 1 / (1 + Math.exp(-ACC[j]));
  const o = new Float64Array(5);
  for (let k = 0; k < NOUT; k++) {
    let s = B2[k]; const off = k * NH;
    for (let j = 0; j < NH; j++) s += W2[off + j] * HID[j];
    o[k] = 1 / (1 + Math.exp(-s));
  }
  return o;
}
function outcome(P) {
  const o = new Float64Array(5); o[0] = 1;
  if (P[26] === 0) {
    o[1] = 1;
    let bg = P[51] > 0; for (let i = 19; i <= 24; i++) if (P[26 + i]) bg = true;
    if (bg) o[2] = 1;
  }
  return o;
}
function fixProbs(o, P) {
  o[1] = Math.min(o[1], o[0]); o[2] = Math.min(o[2], o[1]);
  o[3] = Math.min(o[3], 1 - o[0]); o[4] = Math.min(o[4], o[3]);
  if (P[26] > 0) { o[1] = 0; o[2] = 0; }
  if (P[0] > 0) { o[3] = 0; o[4] = 0; }
  if (!contact(P)) {
    let ob = P[51]; for (let i = 19; i <= 24; i++) ob += P[26 + i];
    if (!ob) o[2] = 0;
    let mb = P[25]; for (let i = 19; i <= 24; i++) mb += P[i];
    if (!mb) o[4] = 0;
  }
  return o;
}
/* probabilities for the side that just moved (opponent on roll) */
/* ---------- race model (no contact) ----------
   Cubeless winning chances for the player on roll, trained on Tom Keith's database of 50,000 race positions
   rolled out by GNU Backgammon (bkgm.com/articles/CubeHandlingInRaces/) plus 30,000 exact bear-off positions.
   raceG is a learned effective pip count for one side; both sides share it, so the model is symmetric. */
const RACE = {"k":[1.97686,0.56114,0.8416,0.3552,0.23469,0.32042],"W":[[-0.72761,-0.21701,-0.37532,0.18871,0.82551,-0.09073,-0.50815,-0.19792,1.21964,0.78889,0.36765,0.03951,-0.36777,-0.40664,-0.16792,-0.32087,-0.27931,-0.36175,0.24144,0.429,0.9575,-0.09521,-0.50332,-0.28806,0.16143,-0.13105,0.40701,-0.26383,0.68186,0.08123,-0.13611,0.09663,0.00107,-0.20242],[0.20819,0.11721,6e-05,0.3028,0.0447,0.04548,0.47968,0.44111,0.0509,-0.11071,-1.27175,-2.26353,-1.2396,-0.76211,-1.16809,-0.97102,-2.5304,-2.04006,-0.16188,0.56725,0.28459,0.11472,-0.10256,0.0739,0.23751,0.60171,-0.96735,-1.59174,-4.29361,-0.17779,0.53378,0.01435,0.19136,-0.17283],[-0.64209,-0.63387,-0.43348,-0.65292,-0.23139,0.16207,0.16463,0.07845,0.56055,0.28195,0.56705,1.27347,0.57618,1.75511,1.39729,1.90152,1.27806,0.90738,-0.59944,-0.38372,-0.40268,-0.07591,-0.11229,0.12001,-0.28059,-0.29938,1.86209,1.26375,0.34692,0.36844,0.11717,-0.13399,0.0927,0.3427],[0.51459,0.70667,0.4584,0.853,0.22473,0.9644,-0.21959,0.03086,-0.21304,-0.46151,-1.09214,-2.39706,-1.11027,-2.70353,-3.61853,-3.16865,-2.44641,-2.17445,1.52693,0.7114,0.55481,-0.14866,-0.04129,0.27122,0.84432,0.37035,-3.57837,-2.68734,-0.56853,0.37176,0.61715,-0.19949,0.0251,-0.12353],[-0.05511,-0.4279,3.05701,-0.44114,-0.45714,0.14937,-0.24292,1.10856,0.68084,0.1804,0.92126,-0.34877,0.45403,-0.65885,-0.40537,-0.46155,-0.42271,-0.38188,0.1374,-1.8543,0.02058,-0.54628,-0.00164,0.44146,0.18835,0.44978,-0.07074,-0.1961,-0.26554,-0.41803,-5.17128,0.54685,0.86281,1.0426],[0.17978,0.01344,0.14962,0.47964,-2.43917,-0.21643,0.05903,-1.01561,0.48495,1.57603,-0.81114,0.49249,0.25748,0.53467,0.04527,0.35544,0.3667,0.00289,-0.3898,0.75242,-0.85008,0.31125,-0.54516,0.20916,0.46756,-0.17888,0.32092,0.50773,0.07922,0.40972,0.58959,-0.41682,-0.47183,-0.56603],[-0.5547,-0.19724,-0.23889,0.3664,0.35956,-0.09836,-0.92438,1.01924,-0.07729,-0.08709,-0.39482,-0.59342,-0.43928,-0.62291,-0.52611,-0.79658,-0.71283,-0.49883,0.00728,0.10418,0.35721,0.27038,-0.13649,-0.3707,0.38536,0.30947,-0.32965,-0.05094,0.42347,-0.34084,1.03181,-0.04914,0.06355,0.01012],[0.67674,-0.13559,0.14263,0.84356,0.89804,-3.79346,0.11119,-0.43,-0.83643,0.55227,1.21908,1.08308,1.1562,1.09599,0.79263,1.4869,0.75932,0.66266,-0.12643,-0.74349,-2.05373,-0.10984,-0.12207,-0.32509,-0.57834,-0.27897,1.41426,2.17368,-0.52477,0.53335,-0.62412,0.03506,-0.39917,-0.67602],[-0.43679,-0.51286,-0.48935,1.59092,-0.13136,-0.07112,-0.10799,-0.47254,0.27515,0.28615,0.53675,0.09135,0.30917,-0.24734,-0.46221,-0.03617,-0.31012,0.18125,0.14678,1.1877,0.15063,-0.0236,-0.02226,-0.17724,0.04571,0.06486,0.07904,-0.45835,0.45029,0.19156,1.58356,0.05274,0.09844,0.18479],[0.31861,-0.05573,0.57287,0.65193,-1.81246,0.40573,0.63826,0.16708,0.86472,0.18494,0.81677,0.68784,-2.07158,0.96936,1.35915,0.65103,0.96638,0.37685,-0.67378,0.37293,-1.87315,-0.229,0.14632,0.32067,-0.49146,0.49545,0.18882,0.43005,-0.62105,-0.20967,-0.9089,-0.16553,0.3331,-0.33356],[-0.26531,-0.2204,0.59031,0.67695,0.36595,0.33625,0.32002,0.08278,0.3848,0.12609,0.01529,-0.22686,0.02843,0.0664,-0.22211,-0.44437,-0.11209,0.14113,0.25521,0.11867,0.27149,-0.1931,-0.69313,-0.48034,0.3871,-0.38813,-0.61957,-0.80063,0.1703,-0.61782,0.28247,0.11676,0.21391,0.2292],[0.13682,-0.25567,0.14221,-0.79341,0.11258,-0.62771,-1.4984,-0.05841,0.34475,0.08873,0.17211,0.19769,0.20974,0.55833,0.52162,0.44199,0.5304,0.38179,-0.29222,-1.57183,-1.30093,-0.54882,-0.22545,-0.30775,0.33606,-0.26715,-0.36809,0.35007,0.03846,0.9156,-0.28437,0.08948,-0.5355,-0.37383],[0.17771,0.17266,0.27581,-1.48271,-0.13615,-0.26676,-0.22035,-0.05757,-0.57612,-0.40418,-0.46659,-0.10701,-0.23603,0.03005,0.07311,-0.01121,-0.02926,-0.76496,-0.74051,-1.07781,-0.62644,0.27885,-0.13743,-0.13833,0.68709,-0.28078,-0.02224,-0.53128,-0.08553,0.26192,-0.67749,-0.09439,0.47865,0.06363],[0.52616,0.09114,-0.37028,0.44039,-0.57767,0.29509,-0.22362,0.56972,-1.89073,-0.65009,-0.63233,0.49038,0.07688,0.4012,0.17758,0.47755,0.11673,-0.13577,-0.27367,0.37309,-0.17113,-0.07894,-0.27667,-0.14934,-0.42924,0.19453,-0.83662,-0.04148,-1.27621,0.53413,-0.09509,-0.10222,0.30374,-0.09994],[1.10895,0.08862,-0.16753,-1.56826,0.57883,0.70647,0.09302,-2.09656,-1.50294,-0.05243,-0.18196,0.52872,-0.24816,0.34529,0.43668,0.42533,0.36218,-0.027,0.21849,-0.2002,-1.9326,-0.34828,-0.42293,0.15539,-0.41834,-0.08559,-0.35973,0.08819,-0.96523,-0.58699,0.84898,-0.63915,0.31458,-0.21282],[-0.42283,-0.12387,-0.44594,-0.3228,-0.10721,0.19326,-0.18152,-0.41599,-0.11063,0.76451,0.21925,0.80557,-0.01783,0.73764,0.94726,0.95392,1.03958,0.73457,0.31183,1.00546,0.25615,-0.09799,-0.07638,0.13206,-0.00886,-0.28871,2.05473,1.2576,0.16272,-0.02515,0.58225,-0.55189,-0.46514,-0.37163],[0.78443,0.15215,-0.15299,-0.22422,-1.38724,0.19271,-0.18061,-0.76129,0.24191,-0.27171,-0.24201,0.25845,-0.0614,0.2438,0.35618,0.49885,0.06276,0.16631,0.01602,-0.08484,-1.47134,0.0442,-0.04856,-0.0594,0.1639,-0.17644,0.28342,0.23068,-0.61215,0.37102,-0.87569,-0.46684,0.06696,-0.43949],[0.60357,-0.17393,0.35867,-0.74174,0.1421,-0.47736,0.32841,0.3791,0.66826,-0.71253,-1.03242,-0.23305,-0.25662,0.64845,0.03157,0.28682,0.57373,0.54017,-0.60651,-1.51428,-0.34642,-0.1393,-0.57145,-0.30658,-0.02005,-0.07611,0.45291,0.47561,-0.62488,0.62246,0.23818,0.24474,-0.46274,-0.2523],[0.29694,0.19956,-0.26486,-1.05132,-0.19688,-0.2004,1.03723,-0.80297,-0.90134,-0.07728,0.23394,0.30239,0.05734,0.11125,0.19369,0.38692,0.31287,-0.19625,-0.64204,-0.73551,-0.51463,0.17527,0.13319,0.21224,0.18661,-0.12435,-0.54214,0.29332,-0.1732,0.37896,0.07303,0.01579,-0.14836,0.10888],[-0.54479,-0.27554,-0.49385,-0.80872,-0.75162,2.24712,-1.00312,-0.1128,-0.47207,-0.82921,-1.19129,-1.42572,-0.52396,-0.14357,-0.35492,-0.45918,0.31005,0.61102,0.37797,0.1933,1.06113,-0.00483,0.51825,-0.08595,-0.13673,0.46391,-1.17203,-1.48409,0.43408,0.16174,0.0083,-0.0687,0.32375,0.18956],[0.58939,-0.18222,-0.42963,-0.04277,-1.05662,0.03216,-1.02366,-0.27672,-1.004,-0.34775,0.42368,0.67786,1.0217,1.23831,0.46514,0.84407,0.44196,0.39039,-0.27006,0.34794,-2.61977,0.05114,0.03568,0.15971,-0.85245,0.16894,0.18127,-0.34961,0.68258,-0.40063,0.22386,-0.31198,-0.09585,-0.35046],[0.44493,0.38618,0.50445,0.06491,-0.07828,-0.70781,0.11336,0.10262,-0.0194,-0.11069,-0.63064,-1.20589,-0.58298,-0.98256,-0.92133,-1.51726,-0.94868,-0.54907,0.03646,-0.5375,-0.19407,-0.50181,-0.18792,-0.3313,0.52738,0.74755,-1.00447,-0.92011,-0.58452,-0.37336,-0.15555,-0.52071,0.45888,-0.11459],[-0.55399,-0.129,0.34096,0.28743,1.29092,0.12632,-0.25243,-0.10649,-0.00887,0.70197,0.49556,-0.10777,0.25895,-0.20454,0.10995,-0.29452,-0.01703,-0.00882,0.7679,0.14076,0.15257,0.48572,-0.1072,-0.08707,-0.17123,-0.22051,0.36566,-0.55456,0.42311,-0.38077,-0.73793,0.76553,0.00424,0.18334],[-0.47865,-0.14865,-0.28874,-0.60117,-1.04448,-0.11135,0.24567,0.37174,0.58506,0.92002,0.82035,1.15512,1.0764,1.52822,1.07744,1.14723,0.92012,0.63215,-0.59349,-0.95157,-0.49899,0.15649,-0.27202,-0.23432,-0.53274,-0.64931,1.82483,1.12427,0.37762,0.02843,-0.06633,-0.04118,0.60887,-0.23776]],"c":[0.33533,-0.29536,0.22671,-0.22326,0.27506,-0.42565,0.34888,-0.38876,0.36666,-0.30072,0.37676,-0.42496,-0.36423,-0.33693,-0.29181,0.2278,-0.36916,-0.36047,-0.36173,0.35366,-0.31238,-0.30992,0.36277,0.28844],"V":[-0.34851,0.63851,-0.58443,0.55341,-0.30871,0.35515,-0.32958,0.40043,-0.42857,0.39672,-0.33585,0.33532,0.3852,0.35107,0.31637,-0.87069,0.28548,0.34917,0.34626,-0.45171,0.31018,0.48511,-0.31717,-0.55004],"d":-0.18324,"b0":-4.3962,"b1":0.01242,"s0":0.316534,"s1":0.652154};
function raceG(P, off) {
  let pips = 0, on = 0, outside = 0, cross = 0;
  for (let i = 1; i <= 25; i++) { const n = P[off + i]; pips += i * n; on += n; if (i >= 7) { outside += n; cross += n * Math.floor((i - 1) / 6); } }
  const a1 = P[off + 1], a2 = P[off + 2], a3 = P[off + 3];
  const keith = [Math.max(0, a1 - 1), Math.max(0, a2 - 1), Math.max(0, a3 - 3),
    +(P[off + 4] === 0 && on > 0), +(P[off + 5] === 0 && on > 0), +(P[off + 6] === 0 && on > 0)];
  const x = new Float64Array(34);
  for (let i = 1; i <= 24; i++) x[i - 1] = P[off + i] / 3;
  x[24] = pips / 60; x[25] = on / 15; x[26] = outside / 15; x[27] = cross / 15;
  for (let j = 0; j < 6; j++) x[28 + j] = keith[j] / 3;
  let g = pips + RACE.d;
  for (let j = 0; j < 6; j++) g += RACE.k[j] * keith[j];
  for (let h = 0; h < RACE.c.length; h++) {
    let s = RACE.c[h]; const w = RACE.W[h];
    for (let i = 0; i < 34; i++) s += w[i] * x[i];
    g += RACE.V[h] * Math.tanh(s);
  }
  return g;
}
/* P is the position after "me" moved: the opponent (P[26..51]) is on roll. Returns my cubeless winning chances. */
function raceWin(P) {
  const gR = raceG(P, 26), gO = raceG(P, 0);
  const z = (gO - gR - RACE.b0 - RACE.b1 * gR) / (RACE.s0 + RACE.s1 * Math.sqrt(Math.max(gR + gO + 1, 1e-6)));
  return 1 - 1 / (1 + Math.exp(-z));
}
/* sets my winning chances to w and scales the gammon estimates to match */
function setWin(o, w) {
  const kw = o[0] > 1e-6 ? w / o[0] : 0, kl = o[0] < 1 - 1e-6 ? (1 - w) / (1 - o[0]) : 0;
  o[1] = Math.min(w, o[1] * kw); o[2] = Math.min(o[1], o[2] * kw);
  o[3] = Math.min(1 - w, o[3] * kl); o[4] = Math.min(o[3], o[4] * kl); o[0] = w;
  return o;
}
/* The network underestimates gammons in contact positions, most of all when it expects few (openings).
   Correction fitted to 1,832 GNU Backgammon rollouts of opening and reply positions plus 444 rolled-out
   later contact positions (160 games each): logit(gammon share) -> GAMMON_CAL[0] + GAMMON_CAL[1] * logit(share),
   for wins and losses alike; backgammons scale with gammons. Races and bear-offs are left as they are. */
const GAMMON_CAL = [0.23, 0.96];
function calibrateGammons(o) {
  const fix = (g, base) => {
    if (base < 1e-9 || g < 1e-9) return g;
    const s = Math.min(0.98, Math.max(0.005, g / base));
    return Math.min(base, base / (1 + Math.exp(-(GAMMON_CAL[0] + GAMMON_CAL[1] * Math.log(s / (1 - s))))));
  };
  const gw = fix(o[1], o[0]), gl = fix(o[3], 1 - o[0]);
  if (o[1] > 1e-9) o[2] = Math.min(gw, o[2] * gw / o[1]);
  if (o[3] > 1e-9) o[4] = Math.min(gl, o[4] * gl / o[3]);
  o[1] = gw; o[3] = gl;
  return o;
}
/* ---------- exact gammon chances at the end of a race ----------
   Without contact, when the winner has at most GX_MAX checkers left (all home) and the loser none off, both sides can be
   counted out: the winner's chances to finish within n rolls, and the loser's best chance to bring everything home and
   bear one checker off before that. The network was a few percent off here. */
const GX_MAX = 6, GX_ROLLS = 3, GX_OUT = 5;   // GX_OUT: most loser's checkers still outside its home board
let GX_ON = true;
const gxWin = new Map(), gxSave = new Map();
function gxPut(m, k, v) { if (m.size > 60000) m.clear(); m.set(k, v); return v; }
/* best chance to bear off all checkers t[1..6] within n rolls */
function gxClear(t, n) {
  let on = 0; for (let i = 1; i <= 6; i++) on += t[i];
  if (!on) return 1; if (n <= 0 || on > 4 * n) return 0;
  const k = n + ':' + t.join(), c = gxWin.get(k); if (c !== undefined) return c;
  let sum = 0;
  for (const [a, b, w] of ROLLS) {
    let best = 0; const seen = new Set();
    const rec = (dice) => {
      let hi = 6; while (hi && !t[hi]) hi--;
      if (!dice.length || !hi) { const kk = t.join(); if (!seen.has(kk)) { seen.add(kk); const v = gxClear(t.slice(), n - 1); if (v > best) best = v; } return; }
      const d = dice[0], rest = dice.slice(1);
      for (let s = hi; s >= 1; s--) {
        if (!t[s] || (s < d && s !== hi)) continue;
        const to = s - d; t[s]--; if (to > 0) t[to]++;
        rec(rest);
        t[s]++; if (to > 0) t[to]--;
      }
    };
    if (a === b) rec([a, a, a, a]); else { rec([a, b]); rec([b, a]); }
    sum += w * best;
  }
  return gxPut(gxWin, k, sum / 36);
}
/* The loser's best chance to bear off a checker in time. t[1..24]: its checkers, on roll; alive[i]: the chance that the
   winner, not finished before the loser's i-th roll from now, is still not finished before the one after it. */
function gxSaved(t, alive, i, id) {
  let pips = 0, out = 0; for (let j = 7; j <= 24; j++) if (t[j]) { out += t[j]; pips += t[j] * (j - 6); }
  const left = alive.length - i;
  if (left <= 0 || out + 1 > 4 * left || pips + 1 > 24 * left) return 0;
  const k = id + '|' + i + ':' + t.join(), c = gxSave.get(k); if (c !== undefined) return c;
  let sum = 0;
  for (const [a, b, w] of ROLLS) {
    if (!alive[i] && (pips + 1 > (a === b ? 4 * a : a + b) || out + 1 > (a === b ? 4 : 2))) continue;   // last chance, roll too small
    let best = 0; const seen = new Set();
    const rec = (dice) => {
      if (best === 1) return;
      let hi = 24; while (!t[hi]) hi--;
      if (!dice.length) { const kk = t.join(); if (!seen.has(kk)) { seen.add(kk); const v = alive[i] ? alive[i] * gxSaved(t.slice(), alive, i + 1, id) : 0; if (v > best) best = v; } return; }
      const d = dice[0], rest = dice.slice(1);
      if (hi <= 6 && (t[d] || hi < d)) { best = 1; return; }
      for (let s = hi; s >= (hi > 6 ? 7 : 1); s--) {   // while checkers are outside, moves inside the home board don't help
        if (!t[s] || s - d < 1) continue;
        t[s]--; t[s - d]++; rec(rest); t[s]++; t[s - d]--;
      }
    };
    if (a === b) rec([a, a, a, a]); else { rec([a, b]); rec([b, a]); }
    sum += w * best;
  }
  return gxPut(gxSave, k, sum / 36);
}
/* chance that the side at offset w wins a gammon in P (no contact), or -1 when it can't be counted out.
   first: the winner is on roll */
function gammonExact(P, w, first) {
  const l = 26 - w;
  if (P[l] || 15 - P[w] > GX_MAX || P[l + 25] || !boHome(P, w)) return -1;
  const W = Array.from(P.subarray(w, w + 7)), L = Array.from(P.subarray(l, l + 25)); W[0] = L[0] = 0;
  const live = [1]; let n = 0;   // live[n]: chance that the winner is not finished after n rolls
  while (n < GX_ROLLS && live[n] > 0) { n++; live[n] = 1 - gxClear(W, n); if (live[n] < 1e-9) live[n] = 0; }
  if (live[n] > 0.002) return -1;
  live[n] = 0;
  const f = first ? 1 : 0, p0 = live[f]; if (!p0) return 1;
  const alive = []; for (let i = f; i < n; i++) alive.push(live[i + 1] / live[i]);
  let out = 0; for (let j = 7; j <= 24; j++) out += L[j];
  if (out > GX_OUT && out + 1 <= 4 * alive.length) return -1;   // too much to count out quickly
  return 1 - p0 * gxSaved(L, alive, 0, alive.map(x => x.toFixed(9)).join());
}
function applyGammonExact(o, P) {
  let g = gammonExact(P, 0, false);   // the side that just moved wins
  if (g >= 0) { o[0] = 1; o[1] = g; o[2] = Math.min(o[2], g); o[3] = o[4] = 0; return; }
  g = gammonExact(P, 26, true);
  if (g >= 0) { o[0] = o[1] = o[2] = 0; o[3] = g; o[4] = Math.min(o[4], g); }
}
function evalAfter(P) {
  if (P[0] === 15) return outcome(P);
  const o = fixProbs(evalNet(P), P);
  if (contact(P)) { if (!OPTS.noGcal) calibrateGammons(o); } else setWin(o, raceWin(P));
  if (EXACT && BO && boHome(P, 0) && boHome(P, 26)) {
    const w = 1 - boWinOnRoll(boIdx(P, 26), boIdx(P, 0));
    const kw = o[0] > 1e-6 ? w / o[0] : 0, kl = o[0] < 1 - 1e-6 ? (1 - w) / (1 - o[0]) : 0;
    o[1] = Math.min(w, o[1] * kw); o[2] = Math.min(o[1], o[2] * kw);
    o[3] = Math.min(1 - w, o[3] * kl); o[4] = Math.min(o[3], o[4] * kl); o[0] = w;
  }
  if (GX_ON && !OPTS.noGx && !contact(P)) applyGammonExact(o, P);
  return o;
}
function flip(o) { return Float64Array.of(1 - o[0], o[3], o[4], o[1], o[2]); }

/* ---------- Match equity ---------- */
const MET_UP = {
  1: [67.9, 75.0, 81.5, 84.2, 88.7, 90.7, 93.3, 94.4, 95.9, 96.6],
  2: [59.9, 66.9, 74.4, 79.9, 84.2, 87.5, 90.2, 92.4, 94.1],
  3: [57.1, 64.6, 71.0, 76.2, 80.4, 84.1, 87.2, 89.7],
  4: [57.5, 64.3, 69.9, 74.6, 78.9, 82.5, 85.5],
  5: [57.0, 63.1, 68.4, 73.3, 77.4, 80.9],
  6: [56.4, 62.0, 67.2, 71.8, 75.8],
  7: [55.8, 61.3, 66.2, 70.6],
  8: [55.6, 60.7, 65.3],
  9: [55.2, 60.0],
  10: [54.9]
};
const MET = [];
for (let i = 0; i <= 11; i++) MET.push(new Float64Array(12));
for (let i = 1; i <= 11; i++) {
  MET[i][i] = 0.5;
  if (MET_UP[i]) MET_UP[i].forEach((v, k) => { const j = i + 1 + k; MET[i][j] = v / 100; MET[j][i] = 1 - v / 100; });
}
/* post-Crawford: trailer's equity needing n (leader needs 1), from the Kazaross-XG2 table
   (bkgm.com/articles/Keith/KazarossXG2MET/) */
const PCT = Float64Array.of(0, 0.5, 0.48803, 0.32264, 0.31002, 0.19012, 0.18072, 0.11559, 0.10906, 0.06953,
  0.065161, 0.042069, 0.039060, 0.025371, 0.023428, 0.015304);
function metPre(a, b) {
  if (a <= 11 && b <= 11) return MET[a][b];
  const d = (b - a) / Math.sqrt(a + b); return 1 / (1 + Math.exp(-1.9 * d));
}
/* equity of player needing a vs opponent needing b; pc: Crawford already used */
function met(a, b, pc) {
  if (a <= 0) return 1; if (b <= 0) return 0;
  if (a === 1 && b === 1) return 0.5;
  if (a === 1) return pc ? 1 - PCT[Math.min(b, 15)] : metPre(1, b);
  if (b === 1) return pc ? PCT[Math.min(a, 15)] : metPre(a, 1);
  return metPre(a, b);
}
function mwc(o, ctx) {
  const a = ctx.myAway, b = ctx.oppAway, c = ctx.cube, pc = ctx.pc;
  const ws = o[0] - o[1], wg = o[1] - o[2], wb = o[2], ls = 1 - o[0] - o[3], lg = o[3] - o[4], lb = o[4];
  return ws * met(a - c, b, pc) + wg * met(a - 2 * c, b, pc) + wb * met(a - 3 * c, b, pc)
    + ls * met(a, b - c, pc) + lg * met(a, b - 2 * c, pc) + lb * met(a, b - 3 * c, pc);
}
function emgScale(ctx) {
  const w = met(ctx.myAway - ctx.cube, ctx.oppAway, ctx.pc), l = met(ctx.myAway, ctx.oppAway - ctx.cube, ctx.pc);
  return 2 / Math.max(1e-6, w - l);
}
function oppCtx(ctx) { return { myAway: ctx.oppAway, oppAway: ctx.myAway, cube: ctx.cube, pc: ctx.pc }; }

/* ---------- search ---------- */
function evalCandidates(P, a, b, ctx) {
  const c = genMoves(P, a, b, true);
  for (const m of c) { m.probs = evalAfter(m.pos); m.mwc = mwc(m.probs, ctx); }
  c.sort((x, y) => y.mwc - x.mwc);
  return c;
}
/* look one opponent roll ahead (each reply chosen by static eval); result for the side that just moved */
function evalAfter2(Pafter, ctx) {
  if (Pafter[0] === 15) return outcome(Pafter);
  const Q = swap(Pafter), oc = oppCtx(ctx), acc = new Float64Array(5);
  for (const [a, b, w] of ROLLS) {
    const cands = genMoves(Q, a, b, false);
    let best = null, bm = -1;
    for (const c of cands) { const pr = evalAfter(c.pos); const m = mwc(pr, oc); if (m > bm) { bm = m; best = pr; } }
    acc[0] += w * (1 - best[0]); acc[1] += w * best[3]; acc[2] += w * best[4]; acc[3] += w * best[1]; acc[4] += w * best[2];
  }
  for (let i = 0; i < 5; i++) acc[i] /= 36;
  return acc;
}
/* two rolls ahead: the opponent's reply (chosen by static eval), then our own roll (chosen by static eval) */
function evalAfter3(Pafter, ctx) {
  if (Pafter[0] === 15) return outcome(Pafter);
  const was = GX_ON; GX_ON = false;   // too many positions to count each one out
  try { return evalAfter3In(Pafter, ctx); } finally { GX_ON = was; }
}
function evalAfter3In(Pafter, ctx) {
  const Q = swap(Pafter), oc = oppCtx(ctx), acc = new Float64Array(5);
  for (const [a, b, w] of ROLLS) {
    const cands = genMoves(Q, a, b, false);
    let bp = null, bm = -1;
    for (const c of cands) { const m = mwc(evalAfter(c.pos), oc); if (m > bm) { bm = m; bp = c.pos; } }
    const o = bp[0] === 15 ? flip(outcome(bp)) : evalBeforeRoll(swap(bp), ctx, 1);
    for (let i = 0; i < 5; i++) acc[i] += w * o[i];
  }
  for (let i = 0; i < 5; i++) acc[i] /= 36;
  return acc;
}
/* the look-ahead used to rank candidate plays. Bearing off against contact it looks two rolls ahead: one roll
   ahead misjudged which blots get hit there (gnubg 2-ply error rate 1.4 / 6.8 / 4.5 -> 0.1 / 0.8 / 0.7 on the
   bearoff_contact sets, seeds 7 / 101 / 202); OPTS.boc = '2ply' turns that off (tests) */
function evalDeep(pos, ctx, boc) {
  return boc && OPTS.boc !== '2ply' ? evalAfter3(pos, ctx) : evalAfter2(pos, ctx);
}
/* probabilities for the player about to roll (P from roller's perspective) */
function evalBeforeRoll(P, ctx, depth) {
  if (!depth) return flip(evalAfter(swap(P)));
  const acc = new Float64Array(5);
  for (const [a, b, w] of ROLLS) {
    const cands = genMoves(P, a, b, false);
    let best = null, bm = -1;
    let bestPos = null;
    for (const c of cands) { const pr = evalAfter(c.pos); const m = mwc(pr, ctx); if (m > bm) { bm = m; best = pr; bestPos = c.pos; } }
    if (depth >= 2) best = evalAfter2(bestPos, ctx);   // also look at the opponent's reply to the chosen play
    for (let i = 0; i < 5; i++) acc[i] += w * best[i];
  }
  for (let i = 0; i < 5; i++) acc[i] /= 36;
  return acc;
}
/* How lucky a roll was: match winning chances with the best play of a-b minus the average over all rolls. */
function rollLuck(P, a, b, ctx) {
  let avg = 0, mine = 0; const x = Math.max(a, b), y = Math.min(a, b);
  for (const [i, j, w] of ROLLS) {
    let best = -1; for (const c of genMoves(P, i, j, false)) { const m = mwc(evalAfter(c.pos), ctx); if (m > best) best = m; }
    avg += w * best; if (Math.max(i, j) === x && Math.min(i, j) === y) mine = best;
  }
  return mine - avg / 36;
}
/* The same play with the higher die first, when the order makes no difference (same position, same hits). */
function highDieFirst(P, steps) {
  if (steps.length !== 2 || steps[0][3] >= steps[1][3]) return steps;
  const [[f0, t0, h0, lo], [f1, t1, h1, hi]] = steps;
  const run = l => { let Q = P; const out = []; for (const [f, d] of l) { const r = step(Q, f, d); if (!r) return null; out.push([f, r.to, r.hit, d]); Q = r.P; } return { k: key(Q), out }; };
  const was = run([[f0, lo], [f1, hi]]), hits = x => x.filter(s => s[2]).length; if (!was) return steps;
  for (const l of [f1 === t0 ? [[f0, hi], [f0 - hi, lo]] : null, [[f1, hi], [f0, lo]]]) {
    const r = l && l[1][0] > 0 ? run(l) : null;
    if (r && r.k === was.k && hits(r.out) === hits(was.out)) return r.out;
  }
  return steps;
}
function gauss(rng) { let u = 0, v = 0; while (u === 0) u = rng(); while (v === 0) v = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

const LEVELS = {
  easy: { noise: 0.32, ply: 0, cubeNoise: 0.10, cubeDepth: 0 },
  medium: { noise: 0.075, ply: 0, cubeNoise: 0.035, cubeDepth: 0 },
  // deepBoc: Hard looks one roll ahead (like Perfect) when bearing off against contact, where 0-ply is weak
  // (gnubg error rate 14.5 -> 3.4 and 12.1 -> 8.7 on the bearoff_contact sets, seeds 7 and 101)
  hard: { noise: 0, ply: 0, cubeNoise: 0, cubeDepth: 1, deepBoc: true },
  perfect: { noise: 0, ply: 2, cubeNoise: 0, cubeDepth: 2 }
};
function deepen(cands, ctx, n, boc) {
  const top = cands.slice(0, n);
  for (const c of top) { c.probs2 = evalDeep(c.pos, ctx, boc); c.mwc2 = mwc(c.probs2, ctx); }
  top.sort((x, y) => y.mwc2 - x.mwc2);
  return top;
}
/* ---------- opening book ----------
   GNU Backgammon 0.14 rollouts of every opening play, 46,656 trials each, cubeless money play
   (bkgm.com/openings/rollouts.html). Each entry: play, then win, gammon win, backgammon win,
   gammon loss, backgammon loss (gammons include backgammons, as in evalAfter). The source lists
   every play within 0.05 equity of the best one. Match scores are handled by converting the
   probabilities to match winning chances with mwc(), like any other evaluation. */
const BOOK_SRC = {
  21: [['13/11 6/5', .5058, .1415, .0059, .1418, .0084], ['24/23 13/11', .4996, .1369, .0056, .1319, .0053],
    ['24/21', .4918, .1254, .0056, .1315, .0057], ['13/10', .4897, .1378, .0059, .1419, .0068], ['24/23 24/22', .4868, .1213, .0051, .1329, .0053]],
  31: [['8/5 6/5', .5546, .1708, .0071, .1150, .0051]],
  32: [['13/11 13/10', .4977, .1493, .0065, .1387, .0072], ['24/21 13/11', .5017, .1355, .0064, .1341, .0060],
    ['24/22 13/10', .4985, .1366, .0059, .1345, .0056], ['13/10 6/4', .4918, .1369, .0061, .1455, .0090],
    ['24/22 24/21', .4924, .1223, .0054, .1350, .0055], ['13/8', .4887, .1344, .0067, .1469, .0064]],
  41: [['24/23 13/9', .4984, .1405, .0058, .1348, .0059], ['13/9 6/5', .5000, .1414, .0062, .1448, .0091],
    ['24/23 24/20', .4886, .1223, .0052, .1320, .0045], ['13/8', .4887, .1344, .0067, .1469, .0064], ['24/20 6/5', .4879, .1270, .0059, .1429, .0064]],
  42: [['8/4 6/4', .5380, .1697, .0074, .1242, .0055]],
  43: [['13/10 13/9', .4984, .1529, .0075, .1374, .0073], ['24/21 13/9', .4996, .1404, .0066, .1342, .0060],
    ['24/20 13/10', .4989, .1355, .0061, .1330, .0056], ['24/21 24/20', .4980, .1223, .0056, .1311, .0048]],
  51: [['24/23 13/8', .5006, .1350, .0054, .1311, .0049], ['13/8 6/5', .4976, .1374, .0058, .1348, .0067], ['24/18', .4930, .1179, .0048, .1355, .0053]],
  52: [['24/22 13/8', .5007, .1334, .0058, .1327, .0047], ['13/11 13/8', .4970, .1442, .0074, .1414, .0065], ['13/8 6/4', .4899, .1335, .0057, .1403, .0063]],
  53: [['8/3 6/3', .5173, .1617, .0076, .1339, .0062], ['24/21 13/8', .5061, .1386, .0071, .1338, .0045], ['13/10 13/8', .4970, .1498, .0073, .1406, .0062]],
  54: [['24/20 13/8', .5051, .1362, .0072, .1331, .0050], ['13/9 13/8', .4999, .1499, .0077, .1365, .0064],
    ['24/15', .5034, .1168, .0052, .1313, .0046], ['13/4', .4852, .1382, .0066, .1426, .0070]],
  61: [['13/7 8/7', .5353, .1516, .0063, .1201, .0049]],
  62: [['24/18 13/11', .5068, .1270, .0058, .1346, .0052], ['13/5', .4931, .1421, .0067, .1390, .0069], ['24/16', .5028, .1187, .0053, .1363, .0050]],
  63: [['24/18 13/10', .5053, .1299, .0062, .1339, .0056], ['24/15', .5034, .1168, .0052, .1313, .0046],
    ['24/21 13/7', .4863, .1346, .0062, .1403, .0063], ['13/4', .4852, .1382, .0066, .1426, .0070], ['13/10 13/7', .4816, .1405, .0077, .1489, .0087]],
  64: [['8/2 6/2', .4981, .1540, .0077, .1417, .0060], ['24/18 13/9', .5034, .1348, .0061, .1350, .0058], ['24/14', .5065, .1179, .0053, .1313, .0046]],
  65: [['24/13', .5282, .1164, .0053, .1200, .0036], ['24/18 13/8', .5099, .1287, .0068, .1350, .0045]]
};
/* ---------- reply book ----------
   Every reply roll (doubles included) after the 33 most common opening plays: 693 positions, 1,783 plays.
   GNU Backgammon rollouts by Tom Keith, 2,592 trials each, cubeless, truncated at about 16 plies
   (bkgm.com/openings/replyrollouts.html). Keyed by the opener's play; each roll lists
   'play@WWWGGGBBBLLLMMM' entries: win, gammon win, backgammon win, gammon loss, backgammon loss in
   thousandths, for the side replying. Like the opening table, plays more than 0.05 behind are left out. */
const REPLY_SRC = {
  '24/23 13/11': {11:'24/22 6/5(2)@544147006123004;24/23 6/5(3)@539151006125005;24/23(2) 6/5(2)@530150006124005;8/5 6/5@522156006134006',21:'24/21@466112004145005;24/23 13/11@465122005153006;24/23 24/22@459111004153006;13/10@452119005160008;13/11 6/5@457121005175012',22:'13/11(2) 6/4(2)@553168008128006;24/20(2)@539135005090003;24/22(2) 6/4(2)@538134004090003',31:'8/5 6/5@522156006134006',32:'24/21 13/11@471120005143006;24/22 24/21@471115005150006;24/22 13/10@468121005154006;13/11 13/10@462130005159009;13/8@460118005158006',33:'24/21(2) 13/10(2)@555140005086003;24/21(2) 6/3(2)@544142005090003;8/5(2) 6/3(2)@525178008127006',41:'6/2*/1*@469130004151007;24/23 13/9@462126005157007;24/23 24/20@462112004146005;13/8@460118005158006;24/23 6/2*@455115004154007',42:'8/4 6/4@504149006143007',43:'24/21 13/9@470129006149007;24/21 6/2*@467116004143007;13/10 13/9@463136006160009;24/21 24/20@467117006154006;24/20 13/10@466122005155007',44:'24/20(2) 13/9(2)@602156005066002;24/20(2) 6/2*(2)@587174007078002;8/4(2) 6/2*(2)@574225013112005',51:'24/23 13/8@476122005144005;24/18@469113005161006;24/23 6/1*@459119004153007',52:'24/22 13/8@472120005149005;13/11 13/8@464128005156007;24/22 6/1*@460121004153007;13/11 6/1*@459129005162009',53:'24/21 13/8@485121005138005;8/3 6/3@481142006151007',54:'24/20 13/8@475123005149005;24/15@476112005157006;13/9 13/8@463134005154007;24/20 6/1*@464118004153006;13/8 6/2*@461124005154008',55:'8/3(2) 6/1*(2)@519204007134006;13/8(2) 6/1*(2)@521176006131004;13/3(2)@518171007137006;13/3 8/3 6/1*@511179008135006',61:'13/7 8/7@500137006144005',62:'24/18 13/11@480120005157007;24/16@471116005163006;24/22 24/18@463118006170006',63:'24/18 13/10@477120005156007;24/15@476112005157006;24/21 24/18@471112005157006;24/21 8/2*@457118004147007',64:'24/14*@553141007122004',65:'24/13@496103004143004;24/18 13/8@487123005155005',66:'24/18(2) 13/7(2)@633153005074002'},
  '13/11 6/5': {11:'24/20*@525154010119005;8/7(2) 6/5(2)@531156008139007;24/22 6/5(2)@526142007134005',21:'24/23 13/11@443119005173007;13/11 6/5@442123005182012;24/21@437108005174007;24/23 24/22@433108004174007;13/10@429121005181009',22:'24/20* 6/4(2)@597215019090003',31:'24/20*@525154010119005',32:'24/21 13/11@449117005174008;24/22 13/10@442120005174008;13/11 13/10@437134006181011;24/22 24/21@443110005173007;13/10 6/4@436125006187012',33:'24/21(2) 8/5(2)@538156006096003;24/21(2) 13/10(2)@533134005094003;8/5(2) 6/3(2)@532186011148008;24/21(2) 6/3(2)@528137005095003',41:'24/23 24/20*@527162011119004',42:'24/20* 13/11@537171012118005;24/22 24/20*@530162010121004;24/20*/18@531156010126005',43:'24/21 24/20*@537164011114004;24/20* 13/10@532172012118005',44:'24/20*(2) 13/9(2)@630205013068002;24/20*(2) 8/4(2)@611218018077002',51:'24/23 13/8@443119005176007;13/8 6/5@436118005179010;13/7@427121005181010;24/18@432105005185007',52:'24/22 13/8@440116005175007;13/11 13/8@436127006183009;13/8 6/4@433120005179009',53:'8/3 6/3@455139007177008;24/21 13/8@451118006171006',54:'24/20* 13/8@537172012117004;24/20*/15@536156010125005',55:'13/3(2)@465150010170007',61:'13/7 8/7@466131006161007',62:'24/22 13/7@435119005179008;24/18 13/11@442113005189008;13/5@429123005180010;24/16@435105005185007;13/11 13/7@429124006189012;24/22 24/18@433105005188007',63:'24/15@450107005179006;24/21 13/7@442121006180009;24/21 24/18@444105005181007;24/18 13/10@439115005184009;13/4@429124006184009;13/10 13/7@425126006189013',64:'24/20*/14*@594210017093003',65:'24/13@476109005163005',66:'24/18(2) 13/7(2)@615146005081002'},
  '8/5 6/5': {11:'24/22 6/5(2)@502134005138005;8/7(2) 6/5(2)@502145006153008;24/23 6/5(3)@488135005154007',21:'24/23 13/11@421110004188009;24/23 24/22@417101004188007;24/21@414101004187008;13/10@405111005191010;13/11 6/5@410107004205015',22:'24/22(2) 6/4(2)@494132005113004;13/11(2) 6/4(2)@502158007156007;24/22 13/11 6/4(2)@488141006150007',31:'8/5 6/5@474138006161008',32:'24/22 13/10@422110005186008;24/21 13/11@419107005186009;24/22 24/21@420103005193007;13/11 13/10@406117005194012;13/8@407110005196009',33:'24/21(2) 13/10(2)@519125004091003;24/21(2) 6/3(2)@512126004093003;24/21(2) 8/5(2)@506136004098004;24/18(2)@520107003103003;8/5(2) 6/3(2)@496171008155008',41:'24/23 13/9@421113005189009;13/8@407110005196009',42:'8/4 6/4@456136006171008',43:'24/21 13/9@420111005185009;13/10 13/9@410120005196013',44:'13/5(2)@492162008156007',51:'24/23 13/8@425115005185007;24/18@420099004196007',52:'24/22 13/8@428111005179007;13/11 13/8@410117005194010',53:'8/3 6/3@433131006185009;24/21 13/8@426111005182007',54:'13/9 13/8@414122006188010',55:'13/3(2)@446145009179008',61:'13/7 8/7@449122005168007',62:'24/18 13/11@430105005196009;24/16@423099004194007;24/22 24/18@418098004210008',63:'24/18 13/10@425106005197009;24/15@422097004190007',64:'24/14@431098004184007;8/2 6/2@413127006197009;24/18 13/9@424108005201009',65:'24/13@463104005171005',66:'24/18(2) 13/7(2)@612141005081002'},
  '24/21 13/11': {11:'6/4*(2)@549165008117005;6/4* 6/5(2)@543162007132007',21:'24/23 6/4*@469125005156008;6/4*/3@458120005160009;24/21@457102004145005;24/23 13/11@454111004153007',22:'13/11(2) 6/4*(2)@596202011105005;24/22 13/11 6/4*(2)@587191010105005',31:'8/5 6/5@508140006131006',32:'13/10 6/4*@481137006163011;24/21 6/4*@477125005148008;6/4*/1*@469130004151007;24/21 13/11@460108004145006',33:'24/21(2) 13/10(2)@550129005086003;24/21(2) 6/3(2)@530122004087003;13/10(2) 6/3(2)@531157007125006',41:'24/23 8/4*@457126005161009;24/23 24/20@449103004150006;8/4*/3@448123005169009;13/8@445110004159007;8/4* 6/5@451119005185015',42:'8/4* 6/4@546176008118005',43:'24/21 8/4*@468127005153008;13/10 8/4*@469140006166011;8/4*/1*@460133005158007;24/21 24/20@457109005153006',44:'24/20(2) 8/4*(2)@601189008076003;8/4*(2) 6/2(2)@574225013112005',51:'24/23 13/8@462110004143005;24/18@455104004164006;24/23 6/1*@445111003157007',52:'13/8 6/4*@476131005146007;24/22 13/8@466113004151005',53:'8/3 6/3@470132005149007;24/21 13/8@473108004136005',54:'13/4*@474137006149008;24/20 13/8@466115005148005;24/15@467112005159006',55:'8/3(2) 6/1*(2)@514193006127005;13/8(2) 6/1*(2)@510155004125004',61:'13/7 8/7@479122005140005',62:'24/18 13/11@463111005161007;13/7 6/4*@459126005169012;24/18 6/4*@463115005171009;24/16@455103004159006;24/22 24/18@452109005173006;13/5@444114004160009;24/22 13/7@442113004157007',63:'13/4*@474137006149008;24/15@467112005159006',64:'24/14*@540130006123004',65:'24/13@486095004138004;24/18 13/8@470110005153005',66:'24/18(2) 13/7(2)@612119004067002'},
  '13/11 13/10': {11:'8/7(2) 6/5(2)@562172009137007;24/22 6/5(2)@551157008135005',21:'24/23 13/11@462128006170007;13/11 6/5@468131006180012;13/10@451128006174009;24/23 24/22@455119006176007;24/21@452118006176007',22:'13/11(2) 6/4(2)@547174010143007;24/20(2)@539132005084003;24/22(2) 6/4(2)@541153007112004;24/22 13/11 6/4(2)@540162009139006;13/9 6/4(2)@533171009144007',31:'8/5 6/5@526163008149007',32:'13/11 13/10@462140007173010;24/22 13/10@464127006169007;24/21 13/11@465127006176008;24/22 24/21@458119007180007;13/10 6/4@455128006186013;13/11 8/5@451132006186013',33:'24/21(2) 8/5(2)@559171007095003;8/5(2) 6/3(2)@560197012140007;24/21(2) 6/3(2)@556155007094003;24/21(2) 13/10(2)@554151006095003',41:'24/23 13/9@462133007171008;13/9 6/5@467133007182013',42:'8/4 6/4@502156008158007',43:'13/10 13/9@465145007170010;24/21 13/9@468135007174008',44:'24/20(2) 13/9(2)@603165006071002',51:'24/23 13/8@462127006171006;13/8 6/5@460127006174010;24/18@459116005173007;13/7@449125006168009',52:'24/22 13/8@463123006169006;13/11 13/8@455133006177009;13/8 6/4@451125006177009',53:'8/3 6/3@478150008171008',54:'24/15*@538151009135005',55:'13/3(2)@492161010163007',61:'13/7 8/7@492141007160007',62:'24/18 13/11@471126006175008;24/16@463120006176007;24/22 24/18@463118006181007;13/11 13/7@454133006175011;24/22 13/7@453127006173008;13/5@453130006176010',63:'24/15*@538151009135005',64:'24/14*@551151009129005',65:'24/13@487111005159005;24/18 13/8@474125006168006',66:'24/18(2) 13/7(2)@632154007082003'},
  '24/23 13/9': {11:'24/22 6/5(2)@537144006128005;24/23 6/5(3)@530148006137005;24/23(2) 6/5(2)@522147006129006',21:'24/23 13/11@458121005167007;24/21@457112004163006;24/23 24/22@452111004168006;13/10@447119005167009;13/11 6/5@455118005184014;24/22 6/5@451109004183010',22:'24/22(2) 6/4(2)@545155005100004;13/11(2) 6/4(2)@549166007133006;24/16*@549144007126004;24/20(2)@527115003079002',31:'8/5 6/5@513151006144006',32:'24/22 13/10@465126005166007;24/21 13/11@466120005164007;13/11 13/10@457130005167010;13/8@453120005170007;24/22 24/21@455111004168006',33:'24/21(2) 13/10(2)@555144005089003;24/21(2) 6/3(2)@549145005092003',41:'6/2*/1*@466125005155008;24/23 24/20@460115005160007;24/23 13/9@460116005161007;24/23 6/2*@455117005159008;13/8@454117005165007',42:'8/4 6/4@497148006150007',43:'24/21 6/2*@470122005153007;24/21 13/9@465125005161007;24/20 13/10@463122005158007;13/10 13/9@458136006166010;24/21 24/20@458115006164006',44:'24/16* 6/2*(2)@609212013098003;24/16* 13/9(2)@605176009097003;24/20(2) 13/9(2)@590145004068002',51:'24/23 13/8@469124005160006;24/23 6/1*@455119004163008;24/18@461110004171006',52:'24/22 13/8@465121005162006;13/11 13/8@459130005166008;24/22 6/1*@456118004165007;13/11 6/1*@453126005170010',53:'24/16*@549144007126004',54:'24/20 6/1*@472124005153007;24/20 13/8@472120005151005;13/9 13/8@461135006162008;24/15@473110005162006;13/8 6/2*@458125005162009',55:'8/3(2) 6/1*(2)@518204007137006;13/8(2) 6/1*(2)@517171006136005;13/3(2)@512171007140006',61:'13/7 8/7@494136005152006',62:'24/16*@549144007126004',63:'24/15@473110005162006;24/18 13/10@469122005167007;24/21 8/2*@459123005160008;24/21 13/7@446118004164008',64:'8/2* 6/2@507166008143006',65:'24/13@491103004146004;24/18 13/8@479121005160005',66:'24/18(2) 13/7(2)@631147005076002'},
  '24/20 6/5': {11:'24/22 6/5*(2)@588188010097003;24/23 6/5*(3)@580189010103004;24/23 8/7 6/5*(2)@573188010108005',21:'24/22 6/5*@477126006143007;13/11 6/5*@475136007157010',22:'24/20* 6/4(2)@586161008085002',31:'8/5* 6/5@559190010114005',32:'24/22 8/5*@464128006147007;13/11 8/5*@463137007164011',33:'8/5*(2) 6/3(2)@598255016104005',41:'24/20* 6/5*@565164009098004',42:'24/22 24/20*@528136006114004;24/20* 13/11@517133006112004;24/20*/18@520127005124004;24/20* 8/6@510134006122004',43:'24/20* 8/5*@552167009104004',44:'13/5*(2)@587234013101004;24/20*(2) 13/5*@601179009073002;24/20*(2) 13/9(2)@608150007070002;24/20* 13/5* 13/9@581202013095004;24/20* 13/5*/1*@576206008093003',51:'13/8 6/5*@475128006142007;6/5* 6/1*@478132005152009',52:'24/22 13/8@450106004151005;24/22 6/1*@441106003149006',53:'8/5* 6/1*@474143006158009;13/5*@471137006148007',54:'24/20* 13/8@538145007105003;24/20*/15@531138007122004;24/20* 6/1*@522138005111004',55:'8/3(2) 6/1*(2)@511214008133005',61:'24/18 6/5*@478117005148007',62:'13/5*@471137006148007',63:'24/18 8/5*@467119006155007',64:'24/20*/14@535137007122004;24/20* 13/7@514134006106004;24/20* 24/18@522123005124004',65:'24/13@472092003146004;24/18 6/1*@451097003153006;24/18 13/8@452098004157005',66:'24/18(2) 13/7(2)@602108003067002'},
  '13/9 6/5': {11:'24/20*@535171012121004;8/7(2) 6/5(2)@533162009146007',21:'13/11 6/5@443127006188013;24/23 13/11@438118005178008;24/21@430107005179007;24/22 6/5@437114005201011;24/23 24/22@427109005190008',22:'24/20* 6/4(2)@604219020090003;24/20*/16*@589210017097003',31:'24/20*@535171012121004',32:'24/21 13/11@443116005175008;24/22 13/10@436117005185009;24/22 24/21@435106005179007;13/11 13/10@429129006186011;13/11 8/5@428127006198015',33:'24/21(2) 8/5(2)@533158006098004;24/21(2) 6/3(2)@535146006101004;24/21(2) 13/10(2)@533137005097003;8/5(2) 6/3(2)@521185011152008',41:'24/23 24/20*@538168011116004',42:'24/20* 13/11@542185015118005;24/22 24/20*@541165011116004',43:'24/21 24/20*@550167012116004;24/20* 13/10@540183014118005',44:'24/20*/16* 8/4(2)@618281034082003;24/20*/16* 13/9(2)@626255025077003',51:'24/23 13/8@437118005176007;13/8 6/5@439124006183010;24/18@431106005191007',52:'24/22 13/8@433116005184007;13/11 13/8@425121006188009;13/8 6/4@425119005186009',53:'24/16*@529152009134005',54:'24/20* 13/8@546183014115004;24/20*/15@542158010124005',55:'13/3(2)@453147009172007',61:'13/7 8/7@465130006170007',62:'24/16*@529152009134005',63:'24/15@441103005178007;24/18 13/10@440115006191009;24/21 13/7@421113005188010',64:'24/20*/14@548159010122004;24/20* 13/7@528172012119005;24/20* 24/18@535161011125005',65:'24/13@469106005165005',66:'24/18(2) 13/7(2)@613142005084002'},
  '8/4 6/4': {11:'8/7(2) 6/5(2)@518154007151008;24/22 6/5(2)@516143006143005;24/23 6/5(3)@509144006153006;24/23(2) 6/5(2)@499146006138006',21:'24/23 13/11@439116005180008;24/23 24/22@430105004183007;13/10@423116005185010;13/11 6/5@432114004197015',22:'24/22(2) 6/4(2)@519142005110004;13/11(2) 6/4(2)@522163008152008;24/20(2)@513105003080002',31:'8/5 6/5@490148006160008',32:'24/22 13/10@436113005185009;13/11 13/10@428124005187012;13/8@424116005192009',33:'8/5(2) 6/3(2)@516183009148008;13/10(2) 6/3(2)@505168009154008',41:'24/23 13/9@438121005190009;24/23 24/20@432106005181007;13/8@424116005192009',42:'8/4 6/4@471143007167008',43:'24/20 13/10@435112005177008;13/10 13/9@431130006188012',44:'24/20(2) 13/9(2)@574148005072002',51:'24/23 13/8@444119005179007;13/8 6/5@428115004187011',52:'24/22 13/8@446116005181006;13/11 13/8@429123006187009',53:'8/3 6/3@450139007180009',54:'24/20 13/8@447113005169007;13/9 13/8@428129007187010',55:'13/3(2)@468151010173007',61:'13/7 8/7@466128005165007',62:'24/18 13/11@440109005198010;24/16@432099004190007;13/5@423119005189012',63:'24/15@436098004184007;24/18 13/10@438112005201010;13/4@417118005196012',64:'8/2 6/2@431136007190010;24/14@440101004185007;24/18 13/9@436115005202010',65:'24/13@470102005169005',66:'24/18(2) 13/7(2)@614144005081002'},
  '24/21 24/20': {11:'6/5*/4*(2)@593194008099004;6/5*(2) 6/4*@587189007107005',21:'6/5* 6/4*@499139005150010',22:'13/11(2) 6/4*(2)@577165007102004',31:'8/5* 6/5@554157006106004',32:'8/5* 6/4*@494143005153010;24/21 6/4*@475110004132006',33:'8/5*(2) 6/3(2)@581205008098004',41:'8/4* 6/5*@494143005153010;24/20 6/5*@484115004132006',42:'8/4* 6/4@526143005115005',43:'24/20 8/5*@473115004135006;24/21 8/4*@466109004135007;24/21 24/20@462090003118004;24/20 6/3@460103004129005;8/5* 8/4*@467137005172014;13/10 8/4*@458126005156010',44:'13/5* 8/4*(2)@586244009107005;13/5*(2)@589192007093003',51:'13/8 6/5*@475118004142007;24/23 13/8@454103003125005;24/18@460088003128005',52:'13/8 6/4*@473112004135006;24/22 13/8@458102003130005',53:'8/3 6/3@466118004126006;13/5*@473121004140007;24/21 13/8@469102003122004;13/8 6/3@456109004132006',54:'24/20 13/8@474099003119004;13/4*@471115004135006',55:'13/3(2)@514139004109004',61:'13/7 8/7@471108003117004;13/7 6/5*@471123004147009;24/18 6/5*@473104004150007',62:'13/5*@473121004140007;13/7 6/4*@466117004146008;24/18 6/4*@465096003148007',63:'13/4*@471115004135006;24/18 6/3@467098004138006;13/7 8/5*@459124004152010;24/21 13/7@453111004131006;24/18 8/5*@463105004153007',64:'8/2 6/2@459118004132006;13/3@459113004132005;24/20 13/7@453108004129006;13/7 8/4*@455117004150009;24/18 8/4*@458098003151007;24/18 6/2@453099004147006;24/20 24/18@453083003133005',65:'24/18 13/8@485098003123004;24/13@477082003109003',66:'24/18(2) 13/7(2)@610105003054001'},
  '24/21 13/9': {11:'6/4*(2)@549162007121005;6/4* 6/5(2)@544162007136007',21:'24/23 6/4*@470124005163009;6/4*/3@453118005170010',22:'13/11(2) 6/4*(2)@596196010108005;24/22 13/11 6/4*(2)@586184009110004;24/22(2) 6/4*(2)@580175008094003;24/20 6/4*(2)@580177010105004',31:'8/5 6/5@501136005140006',32:'24/21 6/4*@480126006158008;13/10 6/4*@479139006169012;6/4*/1*@466129005159008',33:'24/21(2) 13/10(2)@552128004087003',41:'24/23 8/4*@460126005166009;24/23 24/20@448106004162006',42:'8/4* 6/4@545175008126006',43:'24/21 8/4*@468128006165009;13/10 8/4*@466139006175013;8/4*/1*@457132005166008',44:'24/16* 8/4*(2)@621233015095004',51:'24/23 13/8@453111004157006;24/23 6/1*@447116004164008;24/18@448098004165006;13/8 6/5@439107004168010',52:'13/8 6/4*@476132006156008',53:'24/16*@539132006127004',54:'13/4*@471137006158009;24/20 13/8@461117005156006;24/20 6/1*@460118004157007',55:'8/3(2) 6/1*(2)@518199007131006;13/8(2) 6/1*(2)@512159005129004',61:'13/7 8/7@473122005150006',62:'24/16*@539132006127004',63:'13/4*@471137006158009',64:'24/14@457099004157006;8/2 6/2@447127005165007;24/18 8/4*@448116005183010;13/7 8/4*@443126005186014;24/20 13/7@437114004169009;13/3@433117005170009',65:'24/13@477089003143004;24/18 13/8@463105004155006',66:'24/18(2) 13/7(2)@603117004071002'},
  '24/20 13/10': {11:'24/22 6/5*(2)@597173008097004;24/23 6/5*(3)@587173008104004;8/7(2) 6/5*(2)@581179009111005',21:'13/11 6/5*@485134006161011;24/22 6/5*@476123005152008',22:'13/11(2) 6/4(2)@524135005125005;24/20(2)@508092003074002;24/22(2) 6/4(2)@501111004098003',31:'8/5* 6/5@570180009114005',32:'13/11 8/5*@470136006164011;24/22 8/5*@463123005155008',33:'8/5*(2) 6/3(2)@610232012101005',41:'24/20 6/5*@483123005150007;13/9 6/5*@479134006166012;6/5*/1*@469129005153007',42:'8/4 6/4@473116004139006',43:'24/20 8/5*@470124005155008;13/9 8/5*@466137006170012;8/5*/1*@459131005161008',44:'13/5*(2)@602216011100004',51:'13/8 6/5*@479130005150008',52:'24/22 13/8@454104004149005;24/22 6/1*@441102003150007;13/8 6/4@439098003155007',53:'13/5*@474135006150008;8/3 6/3@459123005153007',54:'24/15*@530127006131004',55:'8/3(2) 6/1*(2)@515193007131005;13/8(2) 6/1*(2)@508156005128004',61:'13/7 8/7@465112004144005;24/18 6/5*@470116005169008;13/7 6/5*@462123005167011',62:'13/5*@474135006150008',63:'24/15*@530127006131004',64:'8/2 6/2@443121004159007;24/14@449094004160006;24/18 13/9@442114005178009',65:'24/13@474088003141004;24/18 13/8@465096004144005',66:'24/18(2) 13/7(2)@604115004069002'},
  '13/10 13/9': {11:'8/7(2) 6/5(2)@557170009143007',21:'13/11 6/5@469133006183013;24/23 13/11@454123005179008',22:'24/22(2) 6/4(2)@541159007112004;13/11(2) 6/4(2)@541167008149007;24/16*@540154010137005;24/20(2)@530123004085002',31:'8/5 6/5@525154008146007',32:'24/22 13/10@461124006178008;13/11 13/10@453137007181011;24/21 13/11@451121006188009;13/11 8/5@449132006191015;13/10 6/4@450127006194014',33:'24/21(2) 8/5(2)@556169007095004;24/21(2) 6/3(2)@553154006093003;24/15* 13/10@561166011127005;24/21(2) 13/10(2)@553150006096003;24/15* 24/21@564157011126005;8/5(2) 6/3(2)@546193012145007',41:'13/9 6/5@465133006183014;24/23 13/9@454128006179008',42:'8/4 6/4@493150007165008',43:'13/10 13/9@458142007178011;24/21 13/9@454126006186009;24/20 13/10@449117005178008',44:'24/16* 13/9(2)@599186013105004;24/20(2) 13/9(2)@594159006071002;24/16*(2)@604146008102003',51:'13/8 6/5@455127006179011;24/23 13/8@450122005177007;24/18@453111005179007',52:'24/22 13/8@453118005177006;13/11 13/8@445128006186010;13/8 6/4@445122006187010',53:'24/16*@540154010137005',54:'24/15*@545155010134005',55:'13/3(2)@481154010170007',61:'13/7 8/7@488136006166007',62:'24/16*@540154010137005',63:'24/15*@545155010134005',64:'24/14@472113006175006;24/18 13/9@466130007181009;8/2 6/2@443137007187009',65:'24/13@482106005165005;24/18 13/8@466121006174006',66:'24/18(2) 13/7(2)@626148006083003'},
  '24/23 13/8': {11:'24/22 6/5(2)@542147005121004;24/23(2) 6/5(2)@531153005122005;24/23 6/5(3)@532149005129005;8/5 6/5@527159006132006',21:'24/21@464108004147005;13/10@458120004156008;24/23 13/11@457115004155007;13/11 6/5@462121004172012;24/23 24/22@455106004153005',22:'13/11(2) 6/4(2)@561174007122006;24/22(2) 6/4(2)@545152005098004',31:'8/5 6/5@527159006132006',32:'24/21 13/11@468115004145006;13/11 13/10@465130005156009;13/8@463120004153006;24/22 13/10@464116004154006;24/22 24/21@462107004152005',33:'24/21(2) 13/10(2)@558138004080003;24/21(2) 6/3(2)@548142005086003;13/10(2) 6/3(2)@546169007125006',41:'6/2*/1*@465128004155007;13/8@463120004153006;24/23 24/20@461105004142005;24/23 13/9@454122004160007;24/23 6/2*@453113004157007',42:'8/4 6/4@509152006140007',43:'24/21 24/20@470108004143005;24/20 13/10@468115004145006;13/10 13/9@465134005159009;24/21 13/9@465121005150006;24/21 6/2*@460113004144007;13/6@455118004157007;13/10 6/2*@456122004166010',44:'24/20(2) 13/9(2)@592145004065002;8/4(2) 6/2*(2)@576217010113005;24/20(2) 6/2*(2)@572151005075002;13/9(2) 6/2*(2)@568192008113005',51:'24/23 13/8@468118004149005;24/23 6/1*@458118004154007;24/18@464102004154005;13/8 6/5@456119004158009',52:'24/22 13/8@475117004145005;13/11 13/8@466126004153007;13/11 6/1*@461128004165009;24/22 6/1*@458117004152006',53:'8/3 6/3@487146006147007;24/21 13/8@482118004139005',54:'24/20 13/8@482117005139005;24/15@485110004148005;13/9 13/8@468132005149007;24/20 6/1*@468114003140006',55:'8/3(2) 6/1*(2)@518199006135006;13/3(2)@526166006129005;13/8(2) 6/1*(2)@525165005129004;13/3 8/3 6/1*@514173006136006',61:'13/7 8/7@506137005136005',62:'24/16@477105004150005;24/18 13/11@468107004153006;13/5@453121004158009',63:'24/15@485110004148005;24/18 13/10@469109004151006',64:'8/2* 6/2@506160006138006',65:'24/13@499101004133004;24/18 13/8@483109004145005',66:'24/18(2) 13/7(2)@634142004072002'},
  '24/18': {11:'8/7*(2) 6/5(2)@586182007102004;8/7*/5 6/5@576181007105004;24/23 8/7* 6/5(2)@573177007108005',21:'13/11 8/7*@486138005146008;24/22 8/7*@482129005137006',22:'13/11(2) 6/4(2)@531147005109004;24/22(2) 6/4(2)@517128004084003;24/20(2)@517099003060002',31:'8/5 6/5@494135004117005;24/21 8/7*@485128005130006',32:'24/22 24/21@458105004128005;24/21 13/11@456113004137006;24/21 6/4@455110004138006;13/8@453115004141006;6/1*@449123004145007;13/11 8/5@449124005148009;24/22 13/10@450110004137006;24/21 8/6@448103003129005;13/10 6/4@449118004149009',33:'13/7*(2)@565166007108004;13/7* 8/5(2)@546191008119006;13/7* 6/3(2)@547179008117005;24/21(2) 13/10(2)@537119004070002',41:'24/20 8/7*@487127005127005;13/9 8/7*@488144006146008',42:'13/7*@496139005134006;8/4 6/4@488137005124005',43:'24/21 24/20@463102004120004;24/21 13/9@461115004134006;24/20 13/10@455110004131006;24/20 8/5@450111004141007;13/6@446115004144006;24/21 8/4@447110004141007',44:'24/20(2) 13/9(2)@576121003053002;24/20(2) 6/2(2)@554123003062002',51:'13/7*@496139005134006;8/7* 6/1*@485146004145007',52:'24/22 13/8@469115004126004;24/22 6/1*@459124004131006;13/8 6/4@458120004138006',53:'24/21 13/8@480115004117004;8/3 6/3@477131004127005;24/21 6/1*@466124004128006',54:'24/20 13/8@481115004119004;24/20 6/1*@476123004121005',55:'8/3(2) 6/1*(2)@547242006109005;13/8(2) 6/1*(2)@553208005098004',61:'13/7* 8/7@544152006113004',62:'24/22 13/7*@502140006126005;13/11 13/7*@501148006140007;13/7*/5@490138005138007',63:'24/21 13/7*@507139006122005;13/10 13/7*@498149006139007',64:'24/20 13/7*@510139005115004;13/9 13/7*@502156007139008',65:'13/7* 6/1*@513163005130006;13/8 13/7*@506147006128006',66:'24/18(2) 13/7*(2)@652160005063002;13/7*/1*(2)@588249006100003'},
  '13/8 6/5': {11:'8/7(2) 6/5(2)@553169009133006;24/20*@535149008113004',21:'13/11 6/5@451124005175012;24/23 13/11@444117004169007;13/10@439121005172009;24/21@441107004166007;24/23 6/4@441118005185009;24/23 24/22@437107004169006;24/22 6/5@436108004179009',22:'24/20* 6/4(2)@602191013087003',31:'24/20*@535149008113004',32:'24/21 13/11@453113005160007;24/22 13/10@451116005161007;13/10 6/4@451124005172012;13/11 13/10@446128005167010;24/22 24/21@448105004164006;24/21 6/4@445113005176009;13/11 8/5@435121005177012',33:'24/21(2) 8/5(2)@540158005092003;8/5(2) 6/3(2)@540191010142007;24/21(2) 13/10(2)@535135004089003;24/21(2) 6/3(2)@532140005092003',41:'24/23 24/20*@532148008114004',42:'24/20* 13/11@543162009112004;24/22 24/20*@538152008115004',43:'24/20* 13/10@543162009110004;24/21 24/20*@540151009111004',44:'24/20*(2) 13/9(2)@632176008068002;24/20*(2) 8/4(2)@610189011076002',51:'24/23 13/8@446118005168006;13/8 6/5@446118005167009;13/7@433118005174009',52:'13/8 6/4@447125005169008;24/22 13/8@448115005163006;13/11 13/8@444127005174009',53:'8/3 6/3@461138006166008;24/21 13/8@456117005158006;13/10 13/8@444130006172009',54:'24/20* 13/8@548161009110004;24/20*/15@549151008119004',55:'13/3(2)@482155009160006',61:'13/7 8/7@484134006155006',62:'24/16@453104004171006;13/5@441122005169009;24/18 13/11@449110005180008;13/7 6/4@441121005181013;13/11 13/7@435125005181011;24/22 13/7@435115004175008;24/22 24/18@437100004185006',63:'24/15@459106004171006;13/4@445132006174009;24/18 13/10@448112005176008;24/21 13/7@440115005172008;13/10 13/7@433127005183012',64:'24/20*/14@550147008118004;24/20* 13/7@527155009111004;24/20* 24/18@537140007123004',65:'24/13@481106005158005',66:'24/18(2) 13/7(2)@621144005079002'},
  '24/22 13/8': {11:'24/22 6/5(2)@535139005120004;24/23 6/5(3)@525144005127005;24/23(2) 6/5(2)@521142005123005;8/5 6/5@518147005131006',21:'24/23 13/11@464120004152007;24/21@458110004146005;13/10@455120004156008;6/3*@458119004160009;24/23 24/22@454108004152005;13/11 6/5@458119004176012',22:'13/11(2) 6/4(2)@552154006119005;24/22(2) 6/4(2)@538138005097003',31:'8/5 6/5@518147005131006',32:'24/21 13/11@472123005153007;13/11 6/3*@470130005163010;6/3*/1*@465128004155007;24/22 6/3*@464119004152007;13/11 13/10@459129005159010;13/8@460116004152007;24/22 24/21@460109004151005;24/22 13/10@454117004153007',33:'8/5(2) 6/3*(2)@604232009102005',41:'13/8@460116004152007;24/23 24/20@459105004145005;8/3*@447121004169010;24/23 13/9@444115004163007',42:'8/4 6/4@501142005134006',43:'24/20 6/3*@470117004145007;13/9 6/3*@471136005163011;24/21 24/20@465106004142005;24/20 13/10@458114004149007',44:'24/20(2) 13/9(2)@588130004065002',51:'24/23 13/8@466120004148005;24/18@464104004156005;24/23 8/3*@450120004163008',52:'13/11 13/8@468129005152007;24/22 13/8@469118004146005;8/3*/1*@454127004159008;13/11 8/3*@455129005169011;24/22 8/3*@452121004158008;24/22 6/1*@452115004153007',53:'8/3* 6/3@526168007130006',54:'24/20 13/8@476115004142005;24/15@471102004147005;24/20 6/1*@462114003143006;24/20 8/3*@460117004146007;13/9 8/3*@462137005167011',55:'8/3*(2) 6/1*(2)@598290007104004',61:'13/7 8/7@498130005136005',62:'24/18 13/11@473110004155006;24/16@474102004152005',63:'24/15@471102004147005;24/18 13/10@464108004155006;13/7 6/3*@459124004165011;24/21 24/18@456102004164006;24/21 13/7@444118004157008',64:'13/3*@467132005153008;24/14@470107004146005;8/2 6/2@462133004154007;24/18 13/9@456110004155007',65:'24/13@494096003130004;24/18 13/8@481110004146005',66:'24/18(2) 13/7(2)@617128004070002'},
  '13/8 6/4': {11:'8/7(2) 6/5(2)@565174008131006',21:'24/21*@532146007115004',22:'24/22(2) 6/4(2)@543154006107004;13/11(2) 6/4(2)@547170008138007;13/9 6/4(2)@534166008140007;24/22 13/11 6/4(2)@533159007137006',31:'24/21*/20@535149008113004;24/23 24/21*@532144007118004',32:'24/21* 13/11@544160009114004;24/22 24/21*@540144007115004',33:'24/21*(2) 8/5(2)@608195011085003;24/21* 13/10 6/3(2)@596203014095004;24/21* 13/10 8/5(2)@592212014101005;24/21* 8/5(3)@594205014099004;24/21*(2) 6/3(2)@601179010086003;24/21*(2) 13/10(2)@600176008083003',41:'13/9 6/5@473134006169012;24/20 6/5@471118004161008;24/23 13/9@461130005163007;24/23 24/20@454110004156006',42:'8/4 6/4@496151007153007',43:'24/21* 13/9@545171010115005;24/21* 24/20@540151009111004',44:'24/20(2) 13/9(2)@580148004066002',51:'13/8 6/5@468127005160009;24/23 13/8@459124005163006',52:'13/11 13/8@458130006169008;24/22 13/8@457117005159006;13/8 6/4@453124005166008',53:'24/21* 13/8@548159008110004;24/21*/16@548151008121004',54:'24/20 13/8@470119005150005;13/9 13/8@460137006165008;24/15@463106004166006',55:'13/3(2)@494158009154006',61:'13/7 8/7@496138006153006',62:'13/5@463131005162009;24/16@464104004167006;13/11 13/7@449130006175011;24/18 13/11@456114005178008',63:'24/21*/15@549151008119004;24/21* 13/7@527154008115004;24/21* 24/18@534141008124004',64:'24/14@474107005158005;8/2 6/2@453139007171008;24/20 13/7@453118005161008;13/9 13/7@451136006176011;24/18 13/9@457120005179008',65:'24/13@486104004151004',66:'24/18(2) 13/7(2)@625148006080002'},
  '13/11 13/8': {11:'8/7(2) 6/5(2)@569173008127006',21:'13/11 6/5@477136005169011;24/23 13/11@465129005164007;13/10@460131005162009;24/21@462115004155006',22:'13/11(2) 6/4(2)@561176008131006;24/22(2) 6/4(2)@552158006101004;13/9 6/4(2)@543172008134007;24/20(2)@536128004079002',31:'8/5 6/5@531166007140007',32:'13/11 13/10@473143006162010;24/21 13/11@473129006160007;24/22 13/10@464128006164007;13/10 6/4@465131005170011;13/11 8/5@462138006174012',33:'8/5(2) 6/3(2)@560201010128007;24/21(2) 8/5(2)@555166006090003;24/21(2) 13/10(2)@556147005086003;24/21(2) 6/3(2)@553148005088003',41:'13/9 6/5@471132006171012;24/23 13/9@463133006165008;24/23 24/20@460116005162006;13/8@453122005164007',42:'8/4 6/4@507160007148007',43:'13/10 13/9@475147007159009;24/21 13/9@473131006159007;24/20 13/10@466129006172008',44:'24/20(2) 13/9(2)@601161005067002',51:'13/8 6/5@469130005160009;24/23 13/8@463126005161006;13/7@452127005164009;24/18@460114005172007',52:'13/11 13/8@467137006163008;24/22 13/8@464123005162006;13/8 6/4@460127005160009',53:'8/3 6/3@483151007157007;24/21 13/8@476125005151005;13/10 13/8@468138006159008',54:'13/9 13/8@470143006160008;24/20 13/8@473126006164006;24/15@474114005160006;13/4@455132005163009',55:'13/3(2)@510169009147006',61:'13/7 8/7@505145006147006',62:'24/18 13/11@474124006170007;13/5@464136006163009;13/11 13/7@460136006171011;24/16@467117005171007',63:'24/15@474114005160006;24/18 13/10@472125006168008;13/4@455132005163009;13/10 13/7@457137006172011;24/21 24/18@465110005169006;24/21 13/7@456125006167008',64:'24/14*@549139007124004',65:'24/13@489111004148005;24/18 13/8@475123006165006',66:'24/18(2) 13/7(2)@631153006080002'},
  '8/3 6/3': {11:'8/7(2) 6/5(2)@546167007141008',21:'24/23 13/11@460123005174008;24/21@454114005174007;13/11 6/5@458126005189015;13/10@445126005177010',22:'13/11(2) 6/4(2)@548176008143007',31:'8/5 6/5@513159007151008',32:'24/21 13/11@462122005175008;13/11 13/10@451135006179011;13/8@445124005183009',33:'24/21(2) 13/10(2)@551148005091003;24/21(2) 8/5(2)@539160006097003;24/21(2) 6/3(2)@542146005097003;8/5(2) 6/3(2)@537195009141008',41:'24/23 13/9@458128005184009;24/23 24/20@454115005178007;13/8@445124005183009;13/9 6/5@452125005197017',42:'8/4 6/4@494154007159009',43:'24/21 13/9@459125005176008;13/10 13/9@455138006179012;24/21 24/20@459115006176007;24/20 13/10@455122006176008',44:'24/20(2) 13/9(2)@581153005072002',51:'24/23 13/8@462125005172007;13/8 6/5@450123005178011',52:'13/11 13/8@454132006177009;13/8 6/4@445124005183011',53:'8/3 6/3@471148007170009;24/21 13/8@467126006172007',54:'24/20 13/8@466122005167007;13/9 13/8@457140007178010',55:'13/3(2)@498161010163007',61:'13/7 8/7@491139006156007',62:'24/18 13/11@458116005191009;13/5@446127005179011;24/16@449104004183007;13/11 13/7@438126005195015',63:'24/18 13/10@458117005196009;24/15@452106005182007;13/4@442128006185011;24/21 13/7@442118005191010',64:'8/2 6/2@454145007182010;24/14@456104004178007;24/18 13/9@455123006200010',65:'24/13@478104005161005;24/18 13/8@464120005188007',66:'24/18(2) 13/7(2)@621148006081002'},
  '13/10 13/8': {11:'8/7(2) 6/5(2)@570173008133007',21:'13/11 6/5@474133005172012;24/23 13/11@462125005170007;13/10@454127005169009',22:'13/11(2) 6/4(2)@552172008138007;24/22(2) 6/4(2)@544154006107004;13/9 6/4(2)@538167008139007;24/20(2)@530126004085002;24/22 13/11 6/4(2)@540159008137006',31:'8/5 6/5@529163007143007',32:'24/21 13/11@471126006168008;13/11 13/10@464138006166010;24/22 13/10@463124005167007;13/10 6/4@460127005178012;13/11 8/5@458132005179012',33:'24/21(2) 8/5(2)@558169006092003;24/21(2) 6/3(2)@560154005088003;8/5(2) 6/3(2)@561194010133007;24/15* 13/10@564158009121005;24/21(2) 13/10(2)@553150005090003',41:'13/9 6/5@472133006173012;24/23 13/9@462131006170008',42:'8/4 6/4@502154007153008',43:'13/10 13/9@471142006165010;24/21 13/9@473133007172008;24/20 13/10@463123006166007',44:'24/20(2) 13/9(2)@595157005069002',51:'13/8 6/5@465127005167009;24/23 13/8@457122005164006;24/18@462111005168006;13/7@449124005169009',52:'13/11 13/8@461131006168008;24/22 13/8@462119005164006;13/8 6/4@457125005170009',53:'8/3 6/3@482149007163008',54:'24/15*@546143007128005',55:'13/3(2)@502161008151006',61:'13/7 8/7@503142006153007',62:'24/18 13/11@474120005166007;24/16@467113005172007;13/5@456131005169010;13/11 13/7@457132006174011;24/22 24/18@460110005179006;24/22 13/7@452122005173008',63:'24/15*@546143007128005',64:'24/18 13/9@474127006166007;24/14@472112005164005;8/2 6/2@453140006172008;13/9 13/7@457136006174012',65:'24/13@486106004150005;24/18 13/8@477119005159005',66:'24/18(2) 13/7(2)@625149006081002'},
  '24/20 13/8': {11:'24/22 6/5*(2)@582169007100004;8/7(2) 6/5*(2)@577179007111005;24/23 6/5*(3)@572169006108004;24/23(2) 6/5*(2)@566169006109005;8/5* 6/5@563178007114005;24/23 8/7 6/5*(2)@565173007117005',21:'13/11 6/5*@486134005160011;24/22 6/5*@472120004151007',22:'13/11(2) 6/4(2)@534139005118005;24/22(2) 6/4(2)@512115003093003',31:'8/5* 6/5@563178007114005',32:'13/11 8/5*@472136005163011;24/22 8/5*@459122004154007',33:'8/5*(2) 6/3(2)@604232009102005',41:'13/9 6/5*@480136005164011;24/20 6/5*@474118004147007;6/5*/1*@465128004155007',42:'8/4 6/4@482124004137006',43:'13/9 8/5*@466136005167012;24/20 8/5*@462119004148007;8/5*/1*@454127004159008;24/21 24/20@450093003138005;24/21 13/9@448118004159008',44:'13/5*(2)@601210008099004',51:'13/8 6/5*@479129004149008',52:'24/22 13/8@455101003144005;13/8 6/4@443103003152008;24/22 6/1*@440101003150006;13/6@434103003154006',53:'13/5*@474132005148008;8/3 6/3@468122004143006;24/21 13/8@466103004135005',54:'24/20 13/8@462101004137005;13/9 13/8@444125004153008;24/20 6/1*@450098003141006;24/15@452091003149005',55:'8/3(2) 6/1*(2)@509184005132005;13/8(2) 6/1*(2)@509149004126004;13/3(2)@505145005126005',61:'13/7 8/7@476115004134005;13/7 6/5*@465124004163011',62:'13/5*@474132005148008',63:'13/7 8/5*@449124004170012;24/15@452091003149005;24/18 8/5*@450108004168008;13/4@441107003151008;24/21 13/7@439108004156007;24/21 24/18@443090003160005;24/18 13/10@434092003157007',64:'8/2 6/2@451119004148006;24/14@450092003152005',65:'24/13@476084003131004;24/18 13/8@464094003144004',66:'24/18(2) 13/7(2)@602112004065002'},
  '13/9 13/8': {11:'8/7(2) 6/5(2)@566172008133007',21:'13/11 6/5@475133005174012;24/23 13/11@458125005177008',22:'24/22(2) 6/4(2)@557163006104004;13/11(2) 6/4(2)@552172008141007',31:'8/5 6/5@520161007148007',32:'13/11 13/10@460136006171011;24/21 13/11@464122005171008;13/11 8/5@460135006180013;24/22 13/10@460124005175008;13/10 6/4@457128005180012',33:'24/21(2) 6/3(2)@557154006094003;24/21(2) 13/10(2)@558148005091003;24/21(2) 8/5(2)@550166005093003;8/5(2) 6/3(2)@555195010137007',41:'13/9 6/5@471133005176013;24/20 6/5@467123006181009;24/23 13/9@456129006180008;24/23 24/20@453112005172006',42:'8/4 6/4@499155007158008',43:'13/10 13/9@464141006170011;24/21 13/9@462125005172008;24/20 13/10@460128006172008;13/9 8/5@454133006181014',44:'24/16* 13/9(2)@609176010102004;24/20(2) 13/9(2)@592154005066002',51:'13/8 6/5@466130005169010;24/23 13/8@455122005174007',52:'13/11 13/8@457132006175009;13/8 6/4@452125005174010;24/22 13/8@453118005174006',53:'24/16*@546142007129005',54:'13/9 13/8@462139006170009;24/20 13/8@463119005165006;24/15@468113005170006;13/4@447129005176010',55:'13/3(2)@499157008157007',61:'13/7 8/7@497140006157007',62:'24/16*@546142007129005',63:'24/15@468113005170006;24/18 13/10@466120005176008;13/4@447129005176010',64:'24/14@472112005167006;24/18 13/9@469126006180008;8/2 6/2@452141006177009',65:'24/13@485104004154005;24/18 13/8@469117005170006',66:'24/18(2) 13/7(2)@628148006082002'},
  '13/7 8/7': {11:'8/7(2) 6/5(2)@528155006137007;24/22 6/5(2)@528143005132005;24/23(2) 6/5(2)@510145005128005;24/23 6/5(3)@513142005137005',21:'13/11 6/5@447119004176011;24/23 13/11@442116004173007;24/21@440105004163006;24/23 24/22@439107004170006;13/10@428117004170009;24/22 6/5@436105003178008',22:'13/11(2) 6/4(2)@533165007138007;24/22(2) 6/4(2)@524142005105004;24/22 13/11 6/4(2)@526148006132005;24/20(2)@515107003074002',31:'8/5 6/5@497148006145007',32:'24/21 13/11@451114005163007;24/22 13/10@449117004163007;24/22 24/21@447105004169006;13/11 13/10@437126005170009',33:'24/21(2) 13/10(2)@537136004088003;24/21(2) 6/3(2)@531136004088003;24/21(2) 8/5(2)@525147004089003;8/5(2) 6/3(2)@524179008138007',41:'24/23 13/9@445122004176008;24/23 24/20@441103004159006;13/9 6/5@438116004179012;13/8@428113004170008;24/20 6/5@437105004184010',42:'8/4 6/4@480143006153007',43:'24/21 13/9@449117004163007;24/21 24/20@450102004160006;24/20 13/10@445113005166008;13/10 13/9@436128005167010',44:'24/20(2) 13/9(2)@580143004064002',51:'24/23 13/8@446116004164006;13/8 6/5@435113004169009',52:'24/22 13/8@450114004159006;13/11 13/8@435123004171009',53:'8/3 6/3@456136005165008;24/21 13/8@453114004156006',54:'24/20 13/8@450110004158006;24/15@449102004164006;13/9 13/8@435129005166008',55:'13/3(2)@473150009160006',61:'13/7 8/7@473128004151006',62:'24/16@446101004165006;13/5@429118004169010;24/22 13/7@430110004174008;13/11 13/7@422117004178011',63:'24/15@449102004164006;24/21 13/7@436111004172008',64:'24/14@452102004160006;8/2 6/2@435132005170008',65:'13/8 13/7@420117005169009',66:'13/7(2) 8/2(2)@470154008161007;13/7(4)@465140006141005;13/7(3) 8/2@465145006158007'},
  '24/18 13/11': {11:'8/7*(2) 6/5(2)@577177008110005;8/7*/5 6/5@565179008113005;24/23 8/7* 6/5(2)@566177008116005',21:'13/11 8/7*@473134006157009;24/22 8/7*@468127005149007',22:'13/11(2) 6/4(2)@512142006119005;24/20(2)@502097003065002;24/22(2) 6/4(2)@501121004090003;24/20 6/4(2)@495125005115004',31:'8/5 6/5@480129005124005;24/21 8/7*@474125005139007',32:'24/21 6/4@443108004152008;24/22 24/21@441099004141006;24/21 13/11@438107004149007;13/8@433112004154007;24/22 13/10@433105004148007;6/1*@430116004152008;13/11 8/5@431117004162010;13/10 6/4@433112004163011;24/21 8/6@426099003142006;24/22 8/5@429107004163008;24/22 6/3@425104004160007',33:'13/7*(2)@549164008116004;13/7* 8/5(2)@534189009128007;13/7* 6/3(2)@535178009124006;24/21(2) 6/3(2)@522118004077002',41:'24/20 8/7*@475127005138006;13/9 8/7*@474140006156009',42:'13/7*@481135006145007;8/4 6/4@473130005131006',43:'24/21 13/9@445114004149007;24/21 24/20@444099004136005;24/20 13/10@436105004150007;24/21 8/4@432109004158008',44:'24/20(2) 13/9(2)@560120003058002',51:'13/7*@481135006145007;8/7* 6/1*@472143005156008',52:'24/22 6/1*@446121004142006;24/22 13/8@447111004140005;13/8 6/4@440115004151007',53:'8/3 6/3@458128005141006;24/21 13/8@459111004129005;24/21 6/1*@452119004135006;13/5@444121004147008',54:'24/20 6/1*@460119004142006;24/20 13/8@454111004134005',55:'8/3(2) 6/1*(2)@535240008114005;13/8(2) 6/1*(2)@536204007108004',61:'13/7* 8/7@527149006122004',62:'24/22 13/7*@489138006138006;13/11 13/7*@489146007149008;13/7*/5@477136006148008',63:'24/21 13/7*@496140006131006;13/10 13/7*@486146007150009',64:'24/14*@532128006118004',65:'13/7* 6/1*@500162006138007;13/8 13/7*@491143007140007',66:'24/18(2) 13/7*(2)@635165006073002;13/7*/1*(2)@582254009106004'},
  '24/16': {11:'24/22 6/5(2)@518140005107004;8/7(2) 6/5(2)@515147005118006;24/23 6/5(3)@511141005113005;24/23 8/7 6/5(2)@504148005125006;24/23(2) 6/5(2)@502134004109005;8/5 6/5@498146005119005',21:'24/21@448104003122005;24/23 24/22@443105004129005;24/22 6/5@442111004152007;24/23 13/11@438113004147007;13/11 6/5@442116004163011',22:'13/9* 6/4(2)@587191008105004',31:'13/9*@510149006132006;8/5 6/5@498146005119005',32:'24/22 24/21@454106004128005;24/21 13/11@451115004139006;13/8@442112004141006;24/21 6/4@444111004145007;24/22 13/10@440116004147007;24/21 8/6@436105004132005',33:'8/5(2) 6/3(2)@530185006107005;24/21(2) 13/10(2)@539130004071002;24/21(2) 6/3(2)@533129004069002;24/21(2) 8/5(2)@526143004071003;13/10(2) 6/3(2)@522163006116005',41:'24/23 13/9*@517151006125005;13/9*/8@507137006132005',42:'24/22 13/9*@517151006124005;13/11 13/9*@517158007133007',43:'24/21 13/9*@523150006121005;13/10 13/9*@520162007131007',44:'13/9*/5(2)@612215009093003;24/20(2) 13/9*(2)@620166006063002',51:'24/23 13/8@455116004128005;24/18@451102004129005;13/8 6/5@448119004142008;13/7@437118004139007',52:'24/22 13/8@457114004125005;13/8 6/4@444118004145007',53:'8/3 6/3@473137005129006;24/21 13/8@466115004121004',54:'13/9* 13/8@521159007126005',55:'8/3(2) 6/1*(2)@545235005101005',61:'13/7 8/7@477128005124005',62:'24/22 13/7@448124005138006;13/5@447123004139008;24/22 24/18@451101004137005;24/16@449102004138005;24/18 13/11@448109004147006;24/18 8/6@441100004134005;13/7 6/4@436120004153010',63:'24/21 13/7@456123004134006;24/18 13/10@454108004138006;24/21 24/18@452102004143005;13/4@442122004143008',64:'24/18 13/9*@519137006127005;13/9* 13/7@502156007139008',65:'24/13@479099003118003;24/18 13/8@473110004122004',66:'24/18(2) 13/7(2)@620141004056002'},
  '13/5': {11:'8/7(2) 6/5(2)@560171009136006;24/20*@539146007116004',21:'13/11 6/5@456126005181012;24/23 13/11@447119005176008;13/10@442122005175009;24/21@441108004170007;24/23 24/22@438107004175007',22:'24/20* 6/4(2)@607190012090003',31:'24/20*@539146007116004',32:'13/11 13/10@450133006175011;24/21 13/11@454117005171008;13/10 6/4@454129005180012;24/22 13/10@452118005171008;24/22 24/21@447107004172007;24/21 6/4@447116005187009;13/11 8/5@440127005187013',33:'8/5(2) 6/3(2)@550195011143007;24/21(2) 8/5(2)@541158005094003;24/21(2) 6/3(2)@536141005093003;24/21(2) 13/10(2)@535136005090003',41:'24/23 24/20*@539146007116004',42:'24/20* 13/11@548160009115005;24/22 24/20*@542149008116004;24/20*/18@540143007127004',43:'24/20* 13/10@551161009114004;24/21 24/20*@544149008113004',44:'24/20*(2) 13/9(2)@638175008066002;24/20*(2) 8/4(2)@617188010077002',51:'13/8 6/5@450121005173009;24/23 13/8@448118005173007;13/7@439120005177010;24/18@442102004184006',52:'13/8 6/4@449126005175009;24/22 13/8@450116005171006;13/11 13/8@448127005177009',53:'8/3 6/3@464142007172009;24/21 13/8@458116005164006;13/10 13/8@449132006175009',54:'24/20* 13/8@555158009111004;24/20*/15@554148008120004',55:'13/3(2)@486158009166007',61:'13/7 8/7@489138006160007',62:'24/18 13/11@454112005186008;13/5@442125005175009;24/16@453104004180006;13/7 6/4@445122005184013;13/11 13/7@441126005184012;24/22 13/7@436115005182008;24/22 24/18@442101004188006',63:'13/4@447132006180009;24/15@458104005178006;24/18 13/10@455114005190008;24/21 13/7@443117005180008;13/10 13/7@440128006185012;24/21 24/18@449098004184006',64:'24/20*/14@556144007118004;24/20* 13/7@533152008113004;24/20* 24/18@540142008128004',65:'24/13@479103005163005;24/18 13/8@458113005180006',66:'24/18(2) 13/7(2)@619144005081002'},
  '24/18 13/10': {11:'8/7*(2) 6/5(2)@581179009111005;8/7*/5 6/5@570180009114005;24/23 8/7* 6/5(2)@569175008116005',21:'13/11 8/7*@470135006160010;24/22 8/7*@468124005149007',22:'13/11(2) 6/4(2)@513142006123005;24/22(2) 6/4(2)@502120004092003;24/20(2)@495093002066002',31:'8/5 6/5@480129005129005;24/21 8/7*@471126005145007',32:'24/22 24/21@437103004153006;24/21 13/11@436108004159008;24/22 13/10@432103004149006;6/1*@428115004155008;24/21 6/4@438108004169009;13/8@430109004157007;13/10 6/4@432112004167011;13/11 8/5@428115004169011;24/22 8/5@428109004167008;24/22 6/3@424106004166008;24/21 8/6@417099003155006',33:'13/7*(2)@551163007116004;13/7* 8/5(2)@536193010129007;13/7* 6/3(2)@534175008125006;24/21(2) 6/3(2)@518118004077002',41:'24/20 8/7*@475126005144007;13/9 8/7*@473139006162010',42:'13/7*@479136006147007;8/4 6/4@472129005135006',43:'24/21 13/9@439112005158007;24/20 13/10@438105004154007;24/21 24/20@431104005158006;8/1*@420117004162009;13/10 8/4@424117005173012;13/6@419108004161008',44:'24/20(2) 13/9(2)@553114003057002',51:'13/7*@479136006147007;8/7* 6/1*@472142005159009',52:'24/22 6/1*@449120004145007;24/22 13/8@449114004143006;13/8 6/4@438112004153007',53:'8/3 6/3@456128005145007;24/21 13/8@449110004140005;24/21 6/1*@448118004148007',54:'24/15*@526128006121004',55:'8/3(2) 6/1*(2)@535237008113005;13/8(2) 6/1*(2)@537209007111004',61:'13/7* 8/7@528148006123005',62:'24/22 13/7*@491137006138006;13/11 13/7*@488144007151009',63:'24/15*@526128006121004',64:'24/20 13/7*@498138006131005;13/9 13/7*@489151007152009',65:'13/7* 6/1*@499160006141007;13/8 13/7*@490142007141007',66:'24/18(2) 13/7*(2)@641153006070002;13/7*/1*(2)@586255009106004'},
  '24/15': {11:'24/22 6/5(2)@517142005110004;8/7(2) 6/5(2)@514149005120006;24/23 6/5(3)@505139004112005;24/23 8/7 6/5(2)@502147005127006;24/23(2) 6/5(2)@500134004110005',21:'13/10*@508142006131006',22:'13/11(2) 6/4(2)@528157006118006;24/22(2) 6/4(2)@516133004086003;24/20(2)@505104002061002',31:'24/23 13/10*@512143005123005;13/10*/9@510149006132006;8/5 6/5@494144005119006',32:'24/22 13/10*@519143005121005;13/11 13/10*@517152007132007;13/10*/8@507137006132005',33:'13/10*(2) 6/3(2)@594200010103004;13/10*(2) 8/5(2)@583209009108005;24/21(2) 13/10*(2)@584162006083003;13/10* 8/5(3)@572206009111005',41:'24/23 13/9@450119004133006;13/9 6/5@451123004149010;24/23 24/20@442102004123005;24/20 6/5@447112004150007;13/8@435110004143007',42:'8/4 6/4@484141005123006',43:'24/20 13/10*@523140006115004;13/10* 13/9@520162007131007',44:'24/20(2) 13/9(2)@573136003051002',51:'24/23 13/8@451114004128005;13/8 6/5@447117004143008;24/18@446096003128005;13/7@435117004141007',52:'24/22 13/8@456113004129005;24/22 6/1*@437111003128006;13/8 6/4@440117004147008',53:'13/10* 13/8@517150006127005;13/10* 6/1*@499156005138007',54:'24/20 13/8@458113005126005;24/20 6/1*@452114003131006;13/9 13/8@449124004135007',55:'8/3(2) 6/1*(2)@544235006099004',61:'13/7 8/7@474126004128005',62:'13/5@446124004142008;24/22 13/7@444119004138006;24/18 13/11@451103003137006;24/22 24/18@447098004141005;24/18 8/6@437096003137005;24/16@437103003148006;13/7 6/4@434118004155010',63:'24/18 13/10*@519130005125005;13/10* 13/7@498149006139007',64:'24/18 13/9@465114004131006;8/2 6/2@452135004136006;24/20 13/7@447119004133006',65:'24/13@475098003117003;24/18 13/8@468108004124004',66:'24/18(2) 13/7(2)@619136003056002'},
  '8/2 6/2': {11:'8/7(2) 6/5(2)@567177008137008',21:'13/11 6/5@480135005183014;13/10@469134005170009;24/21@469120005170006',22:'24/22(2) 6/4(2)@564166006102004;13/11(2) 6/4(2)@569182009136007',31:'8/5 6/5@536168007145008',32:'13/11 13/10@479144006172011;24/22 13/10@478132006175007;24/21 13/11@478129006174008;13/8@466131005173009;24/22 24/21@469119005176006',33:'24/21(2) 13/10(2)@564152006091003;8/5(2) 6/3(2)@558205009136008;24/21(2) 6/3(2)@555154006096003;24/21(2) 8/5(2)@550167006099003;13/10(2) 6/3(2)@554187009138007',41:'13/8@466131005173009;13/9 6/5@474133005191016',42:'8/4 6/4@515164007153008',43:'13/10 13/9@479147007173011;24/21 13/9@476133006176008;24/20 13/10@472129006178008',44:'24/20(2) 13/9(2)@587155005069002',51:'13/8 6/5@472132005170010;13/7@457128005179011',52:'24/22 13/8@483129005167005;13/11 13/8@478140006170009',53:'8/3 6/3@491155007163009;24/21 13/8@485130006164005;13/10 13/8@478142006168009',54:'13/9 13/8@481147007168009;24/20 13/8@481129006167006',55:'13/3(2)@523171010155007',61:'13/7 8/7@512149006153007',62:'13/5@467135005174010;24/18 13/11@474123006190008;24/16@466111005184007;13/11 13/7@460134006190014;24/22 13/7@458125005186009',63:'24/18 13/10@472125006192009;13/4@461134005177011;24/15@469111005180006;24/21 13/7@457125005188009;13/10 13/7@456135006194015',64:'8/2 6/2@475152007172009',65:'24/13@495110005163004;24/18 13/8@478126006181006',66:'24/18(2) 13/7(2)@635157006076002'},
  '24/18 13/9': {11:'8/7*(2) 6/5(2)@578178008114005;24/23 8/7* 6/5(2)@570176009119005;8/7*/5 6/5@564179008119005',21:'24/22 8/7*@468124005152007;13/11 8/7*@468131005165010;8/7*/5@456125005169011',22:'24/16*@528131006121004;24/22(2) 6/4(2)@508127004095003;13/11(2) 6/4(2)@507140006129006;24/20(2)@494090002066002',31:'8/5 6/5@470126005136006;24/21 8/7*@475127005151007;13/10 8/7*@466132006169011',32:'24/21 13/11@434104004154007;6/1*@426116004161009;24/22 13/10@427104004159007;24/22 24/21@427098004158006;13/11 8/5@426112004170011;13/8@420104004159007;13/10 6/4@425108004172011;24/21 6/4@425098003164008;24/22 8/5@426106004175009',33:'13/7*(2)@550163007119004;13/7* 6/3(2)@537177008127006;13/7* 8/5(2)@532189009133007;24/21(2) 13/7*@536141005099003;24/21(2) 13/10(2)@519111003078003',41:'24/20 8/7*@475131006152007;13/9 8/7*@472140006166011',42:'13/7*@477134006152008;8/4 6/4@464128005143007',43:'24/21 13/9@435107004157008;24/20 8/5@432110005165008;24/20 13/10@432103004157008;24/21 24/20@428096004151006;8/1*@418117004165009',44:'24/16* 13/9(2)@589159008095003;24/16*(2)@598124005085002;24/16* 6/2(2)@569166009107004',51:'13/7*@477134006152008;8/7* 6/1*@469143005162009',52:'24/22 6/1*@449121004154007;24/22 13/8@438107004153006',53:'24/16*@528131006121004',54:'24/20 6/1*@458126004148007;24/20 13/8@448106004139006',55:'8/3(2) 6/1*(2)@536243008118005;13/8(2) 6/1*(2)@535206006114004',61:'13/7* 8/7@528149007128005',62:'24/16*@528131006121004',63:'24/21 13/7*@500141006138006',64:'24/20 13/7*@500142007135006;13/9 13/7*@486150007156009',65:'13/7* 6/1*@500162006145007;13/8 13/7*@488142006147007',66:'24/18(2) 13/7*(2)@641158006071002;13/7*/1*(2)@583255009108004'},
  '24/14': {11:'8/7(2) 6/5(2)@515152005123006;24/22 6/5(2)@505138004115004;24/23 6/5(3)@498137004115005',21:'24/23 13/11*@514139005123005;13/11*/10@508142006131006',22:'13/11*(2) 6/4(2)@607196009100004;24/22 13/11* 6/4(2)@595187008098004',31:'8/5 6/5@488140004122006',32:'24/21 13/11*@520140006118005;13/11* 13/10@517152007132007;13/11*/8@507137006132005',33:'24/21(2) 13/10(2)@529125003073003;8/5(2) 6/3(2)@520179006108005;24/21(2) 6/3(2)@527125003071002;24/21(2) 8/5(2)@518138004070002',41:'13/9 6/5@451123004154010;24/23 13/9@441115004133006;24/20 6/5@449112004149008;24/23 24/20@439099003124005;13/8@431107003143007',42:'24/20 13/11*@521138006114004;13/11* 13/9@517158007133007',43:'24/20 13/10@454114004126006;24/21 13/9@450115004128006;13/10 13/9@443127004136007;24/21 24/20@446096003121005',44:'24/20(2) 13/9(2)@568137003052002',51:'24/23 13/8@445113003131005;13/8 6/5@445119004145008;24/18@447100004138005;13/7@430115004143008',52:'13/11* 13/8@517148006129005;13/11* 6/1*@499149005139006',53:'8/3 6/3@463133004133006;24/21 13/8@455110004123005',54:'24/20 13/8@457112004124005;24/20 6/1*@449111003132006;13/9 13/8@444121004136007',55:'8/3(2) 6/1*(2)@534221004101005',61:'13/7 8/7@470125004128006',62:'24/18 13/11*@521128005124005;13/11* 13/7@501148006140007',63:'24/18 13/10@462113004136006;24/21 13/7@445117004135006',64:'24/18 13/9@455112004135006;8/2 6/2@445132004136006;24/20 13/7@444117004135006',65:'24/13@468096003120004;24/18 13/8@463109004131005;24/18 6/1*@451105003140006',66:'24/18(2) 13/7(2)@616139003056002'},
  '24/13': {11:'8/7(2) 6/5(2)@503143004118005;24/22 6/5(2)@499134004110004;24/23 6/5(3)@492136004115005;24/23 8/7 6/5(2)@492141004128006;24/23(2) 6/5(2)@484128004107005;8/5 6/5@482140004120006',21:'13/11 6/5@453122004150009;24/23 13/11@446115004133006;24/21@432099003120005;13/10@433111004139007;24/22 6/5@436108003153007',22:'13/11(2) 6/4(2)@526158005118006;24/22 13/11 6/4(2)@512149005111005;24/22(2) 6/4(2)@504124003079003;24/20(2)@489095002054002',31:'8/5 6/5@482140004120006',32:'24/21 13/11@451113004128005;13/11 13/10@444124004140008;24/22 13/10@444111004130005;13/11 8/5@445125004152009;13/10 6/4@439117004151009;24/22 24/21@434092003123005',33:'24/21(2) 13/10(2)@529123003070002;24/21(2) 6/3(2)@522116003060002;8/5(2) 6/3(2)@514173005104005;24/21(2) 8/5(2)@507127003062002;13/10(2) 6/3(2)@515157005116005',41:'24/23 13/9@441114004132006;13/9 6/5@443118004146009;24/23 24/20@433096003122005;24/20 6/5@441107003148007;13/8@429103003136006',42:'8/4 6/4@472136004121006',43:'24/21 13/9@448114004124005;13/10 13/9@443124004132007;24/20 13/10@447110004130005;24/21 24/20@443095003122004',44:'24/20(2) 13/9(2)@564131003048002',51:'24/23 13/8@440108003125005;13/8 6/5@440115003138008;24/18@437094003133005;13/7@427111003138007',52:'13/11 13/8@446118004138007;24/22 13/8@443104003122004;13/8 6/4@435112004143007;24/22 6/1*@427106003130006;13/11 6/1*@427115003143008',53:'8/3 6/3@459130004127006;24/21 13/8@453106003115004;13/10 13/8@444119004133006',54:'24/20 13/8@453106004121004;13/9 13/8@441117004128006;24/20 6/1*@443107003124006;24/15@443096003136005',55:'8/3(2) 6/1*(2)@526209004098004',61:'13/7 8/7@469120004122005',62:'24/18 13/11@453104003130005;13/5@438118004136007;13/11 13/7@439123004149009;24/22 13/7@437113004137006;24/16@439096003134005',63:'24/18 13/10@451104003131005;24/21 13/7@443114004132006;24/15@443096003136005;13/10 13/7@435123004146009;13/4@433116004142008',64:'8/2 6/2@446128004129006;24/18 13/9@452106004126005;24/20 13/7@441114004132006;24/14@447095003133005',65:'24/13@464090002115003;24/18 13/8@458101003125004;13/8 13/7@437119004132006',66:'24/18(2) 13/7(2)@620131003049002'},
};
const BOOK_FLOOR = 0.05; // a play the source doesn't list loses at least this much
let BOOK = null;
// applies a book play such as 24/20 with hits and (2) repeats; hits are found from the board
function applyBookPlay(P0, mv) {
  const Q = P0.slice();
  for (let seg of mv.split(' ')) {
    let n = 1; const m = seg.match(/\((\d)\)$/); if (m) { n = +m[1]; seg = seg.slice(0, -3); }
    const pts = seg.split('/').map(x => parseInt(x, 10));
    for (let k = 0; k < n; k++) for (let i = 0; i + 1 < pts.length; i++) {
      const f = pts[i], t = pts[i + 1];
      Q[f]--; Q[t]++;
      if (Q[51 - t] === 1) { Q[51 - t] = 0; Q[51]++; }
    }
  }
  return Q;
}
/* [[positionKey, probs], ...] for a position and roll the opening or reply book covers, else null */
function bookFor(P, a, b) {
  if (!BOOK) {
    BOOK = new Map();
    const start = startPos(), rolls = {};
    for (const r in BOOK_SRC) rolls[r] = BOOK_SRC[r].map(([mv, w, g, bg, lg, lbg]) => [key(applyBookPlay(start, mv)), [w, g, bg, lg, lbg]]);
    BOOK.set(key(start), rolls);
    for (const open in REPLY_SRC) {
      const R = swap(applyBookPlay(start, open)), e = {};
      for (const r in REPLY_SRC[open]) e[r] = REPLY_SRC[open][r].split(';').map(item => {
        const [mv, d] = item.split('@'), pr = [0, 3, 6, 9, 12].map(i => Number(d.slice(i, i + 3)) / 1000);
        return [key(applyBookPlay(R, mv)), pr];
      });
      BOOK.set(key(R), e);
    }
  }
  const e = BOOK.get(key(P));
  return (e && e[Math.max(a, b) * 10 + Math.min(a, b)]) || null;
}
/* the book's plays as move candidates, best first for this match score; .all holds every legal play */
function bookCandidates(P, a, b, ctx) {
  const book = bookFor(P, a, b); if (!book) return null;
  const all = genMoves(P, a, b, true), byKey = new Map(all.map(c => [c.key, c])), out = [];
  for (const [k, pr] of book) {
    const c = byKey.get(k); if (!c) continue;
    c.probs = Float64Array.from(pr); c.mwc = mwc(c.probs, ctx); c.book = true; out.push(c);
  }
  if (!out.length) return null;
  out.sort((x, y) => y.mwc - x.mwc); out.all = all;
  return out;
}

function chooseMove(P, a, b, ctx, level, rng) {
  const L = LEVELS[level] || LEVELS.hard;
  const book = bookCandidates(P, a, b, ctx);
  const cands = book || evalCandidates(P, a, b, ctx);
  if (cands.length === 1) return cands[0];
  const deep = L.ply === 2 || (L.deepBoc && OPTS.deepBoc !== false && bearoffContact(P));
  if (deep && !book) {
    const sc = emgScale(ctx);
    let n = 0; while (n < cands.length && n < 8 && (n < 4 || (cands[0].mwc - cands[n].mwc) * sc < 0.12)) n++;
    return deepen(cands, ctx, Math.max(2, n), bearoffContact(P))[0];
  }
  if (L.noise > 0) {
    const s = L.noise / emgScale(ctx);
    let best = cands[0], bv = -1e9;
    for (const c of cands) { const v = c.mwc + gauss(rng) * s; if (v > bv) { bv = v; best = c; } }
    return best;
  }
  return cands[0];
}

/* ---------- cube ---------- */
/* o: doubler's cubeless probabilities before rolling. ctx: doubler's perspective; ctx.centered */
/* Cube settings for races, used when ctx.race is 'race' (checkers outside home) or 'home' (both sides home,
   where the bear-off database is exact): the live-cube take-point factor and the doubling windows as a fraction
   of the take point (gapC centered cube, gapO owned cube). Fitted to the cubeful equities in Tom Keith's race
   database (bkgm.com/articles/CubeHandlingInRaces/); on held-out positions the equity lost to cube mistakes fell
   from 97.6 to 60.0. */
// The caps (window size at money-like scores, where the data comes from) keep scores with high take points
// from getting windows the money-play data cannot vouch for.
const RACE_CUBE = { race: { live: 0.79, gapC: 0.40, gapO: 0.25, capC: 0.085, capO: 0.055 },
  home: { live: 0.89, gapC: 0.45, gapO: 0.30, capC: 0.105, capO: 0.07 } };
/* Cube settings for contact positions. tg: "too good" margin in match winning chances: play on for the gammon
   instead of cashing when no double is worth at least DP - tg (the cubeless no-double value undervalues playing on,
   which keeps cube access). Fitted to GNU Backgammon's cubeful 2-ply verdicts on 2 x 200 self-play positions at
   5- and 9-point match scores (tests/gnubg/eval_cube.cjs), each set checked against the other: doubling errors fell
   from 13.8 / 18.8 to 6.9 / 9.0. The take point (live 0.8) did not carry over between the sets, so it stays.
   cubeAnalysis caps tg at the value of the gammon chances (seeds 7 / 101 / 202 two rolls ahead: 5.7 / 6.6 / 7.9 ->
   5.0 / 4.2 / 5.6; one roll ahead 6.1 / 5.7 / 8.6 -> 4.4 / 2.7 / 6.5). */
const CONTACT_CUBE = { live: 0.8, gapC: 0.10, gapO: 0.15, capC: 0.10, capO: 0.08, tg: 0.04 };
/* 'home' if both sides have every checker in their home board, 'race' for other positions without contact, else null */
function raceKind(P) {
  if (contact(P)) return null;
  for (let i = 7; i <= 25; i++) if (P[i] || P[26 + i]) return 'race';
  return 'home';
}
function cubeAnalysis(o, ctx) {
  const rc = ctx.race ? RACE_CUBE[ctx.race] : OPTS.cc || CONTACT_CUBE;
  const a = ctx.myAway, b = ctx.oppAway, c = ctx.cube, pc = ctx.pc, c2 = 2 * c;
  const mD = (x, y) => met(x, y, pc);
  const w = o[0], pT = 1 - w;
  const DP = mD(a - c, b);
  const ND = mwc(o, ctx);
  const DTdead = mwc(o, { myAway: a, oppAway: b, cube: c2, pc });
  const gT = pT > 1e-6 ? o[3] / pT : 0, bT = pT > 1e-6 ? o[4] / pT : 0;
  const gL = w > 1e-6 ? o[1] / w : 0, bL = w > 1e-6 ? o[2] / w : 0;
  const WT = 1 - ((1 - gT) * mD(a, b - c2) + (gT - bT) * mD(a, b - 2 * c2) + bT * mD(a, b - 3 * c2));
  const LT = 1 - ((1 - gL) * mD(a - c2, b) + (gL - bL) * mD(a - 2 * c2, b) + bL * mD(a - 3 * c2, b));
  const passT = 1 - DP;
  let tpDead = (WT - LT) > 1e-9 ? (passT - LT) / (WT - LT) : 1;
  tpDead = Math.max(0, Math.min(1, tpDead));
  const live = b > c2;
  const tp = live ? tpDead * rc.live : tpDead;
  const credit = (tpDead - tp) * (WT - LT);
  const DT = DTdead - credit;
  const takeMargin = pT - tp;
  const shouldTake = takeMargin >= 0;
  // the margin rewards playing on for a gammon, so it is at most what your gammon chances are worth here: with no
  // gammon chances (or none that count at this score) playing on is too good only if it beats cashing outright
  const gVal = Math.max(0, ND - mwc([w, 0, 0, o[3], o[4]], ctx));
  const tooGood = !shouldTake && ND + Math.min(rc.tg || 0, gVal) > DP;
  const gap = ctx.centered ? Math.min(rc.capC, rc.gapC * tp) : Math.min(rc.capO, rc.gapO * tp);
  let action = 'nodouble', reason;
  if (c >= a) reason = 'dead';
  else if (b <= c) { action = tooGood ? 'nodouble' : 'double'; reason = tooGood ? 'toogood' : 'free'; }
  else if (!shouldTake) { action = tooGood ? 'nodouble' : 'double'; reason = tooGood ? 'toogood' : 'cash'; }
  else if (pT <= tp + gap && DT >= ND - 0.002) { action = 'double'; reason = 'window'; }
  else reason = 'early';
  return { action, reason, pD: w, pT, tp, tpDead, live, gap, takeMargin, shouldTake, tooGood, ND, DT, DP, WT, LT,
    scale: emgScale(ctx), gD: o[1], gTt: o[3] };
}

/* ---------- notation ---------- */
function fmtPt(p) { return p === 25 ? 'bar' : p === 0 ? 'off' : String(p); }
function fmtMove(steps) {
  if (!steps || !steps.length) return 'cannot move';
  const segs = [];
  for (const [f, t, hit] of steps) {
    let seg = null;
    for (let i = segs.length - 1; i >= 0; i--) if (segs[i].end === f && f !== 0) { seg = segs[i]; break; }
    if (seg) { seg.pts.push([t, hit]); seg.end = t; }
    else segs.push({ from: f, pts: [[t, hit]], end: t });
  }
  const strs = segs.map(s => {
    let str = fmtPt(s.from);
    s.pts.forEach(([t, hit], i) => { if (hit || i === s.pts.length - 1) str += '/' + fmtPt(t) + (hit ? '*' : ''); });
    return { str, from: s.from };
  });
  strs.sort((x, y) => y.from - x.from);
  const out = [], seen = new Map();
  for (const s of strs) { if (seen.has(s.str)) seen.set(s.str, seen.get(s.str) + 1); else { seen.set(s.str, 1); out.push(s.str); } }
  return out.map(s => seen.get(s) > 1 ? `${s}(${seen.get(s)})` : s).join(' ');
}

/* ---------- coach: features and explanations ---------- */
function exactShots(P) {
  // Opponent on roll hitting my blots. A hit is "costly" when the blot sits outside the opponent's home board
  // (many pips lost), or anywhere once the opponent has 3+ home points (hard to re-enter).
  let blot = false; for (let i = 1; i <= 24; i++) if (P[i] === 1) blot = true;
  const pts = new Set(); if (!blot) return { count: 0, all: 0, points: pts };
  let oh = 0; for (let i = 1; i <= 6; i++) if (P[26 + i] >= 2) oh++;
  const lim = oh >= 3 ? 24 : 18;
  const Q = swap(P); let count = 0, all = 0;
  for (const [a, b, w] of ROLLS) {
    const cands = genMoves(Q, a, b, true); let hit = false, costly = false;
    for (const c of cands) for (const s of c.steps) if (s[2]) { hit = true; const mp = 25 - s[1]; if (mp <= lim) { costly = true; pts.add(mp); } }
    if (hit) all += w; if (costly) count += w;
  }
  return { count, all, points: pts };
}
function longestPrime(P, off) {
  let best = { len: 0, lo: 0, hi: 0 }, run = 0;
  for (let i = 1; i <= 24; i++) {
    if (P[off + i] >= 2) { run++; if (run > best.len) best = { len: run, lo: i - run + 1, hi: i }; } else run = 0;
  }
  return best;
}
/* my longest run of made points with a computer checker behind it (a wall that holds something) */
function holdingPrime(P) {
  let back = P[51] > 0 ? 0 : 25;   // the computer's rearmost checker in my numbering (bar = 0)
  if (back) for (let j = 24; j >= 1; j--) if (P[26 + j]) { back = 25 - j; break; }
  let best = { len: 0, lo: 0, hi: 0 };
  for (let i = back + 1; i <= 24;) {
    if (P[i] < 2) { i++; continue; }
    let j = i; while (j < 24 && P[j + 1] >= 2) j++;
    if (j - i + 1 >= best.len) best = { len: j - i + 1, lo: i, hi: j };
    i = j + 1;
  }
  return best;
}
/* rolls (of 36) with which the computer, to move, can bring a checker from behind my lo-point to my hi-point or past it */
function escapeRolls(P, lo, hi) {
  const Q = swap(P), sum = (R, a, b) => { let n = 0; for (let j = a; j <= b; j++) n += R[j]; return n; };
  const held = R => sum(R, 26 - lo, 25), past = R => sum(R, 0, 25 - hi), h = held(Q), p = past(Q);
  let n = 0; for (const [a, b, w] of ROLLS) if (genMoves(Q, a, b, false).some(c => held(c.pos) < h && past(c.pos) > p)) n += w;
  return n;
}
/* What my play U did to a prime (4 or more points in a row holding a computer checker) that the stronger play B treats
   differently; null if that isn't what sets them apart. kind: 'keep' (B keeps its length, U breaks it), 'most' (both shorten
   it, U more), 'release' (U holds on to it, B gives up part of it to hit or to close a home point). was, user, best:
   the runs; escU, escB: the computer's rolls that get past the old wall. */
function primeStory(Pb, U, B) {
  if (boHome(Pb, 0) || B.pos[0] > Pb[0]) return null;   // bearing off: the points have to go anyway
  const was = holdingPrime(Pb); if (was.len < 4) return null;
  const user = holdingPrime(U.pos), best = holdingPrime(B.pos);
  const hits = B.pos[51] > U.pos[51], home = P => { let n = 0; for (let i = 1; i <= 6; i++) if (P[i] >= 2) n++; return n; };
  let held = Pb[51]; for (let j = 26 - was.lo; j <= 24; j++) held += Pb[26 + j];
  const st = { was, user, best, held, hits };
  if (user.len >= was.len && best.len < was.len) {
    const closes = home(B.pos) > home(U.pos);
    return hits || closes ? Object.assign(st, { kind: 'release', closes }) : null;
  }
  if (user.len >= Math.min(was.len, 6) || best.len < 4 || best.len <= user.len || best.len > was.len) return null;
  st.escU = escapeRolls(U.pos, was.lo, was.hi); st.escB = escapeRolls(B.pos, was.lo, was.hi);
  if (st.escU < st.escB) return null;   // the computer gets out more easily after B: the prime isn't the reason
  return Object.assign(st, { kind: best.len === was.len ? 'keep' : 'most' });
}
/* What my next roll can do in position P, had the computer passed. make: rolls (of 36) that can make a new useful point (a
   block with a computer checker behind it, or an anchor) without breaking a point; out: rolls that can bring a back checker out
   of the computer's home board; blot: rolls that leave a checker alone whatever I play. */
function nextRolls(P) {
  let far = P[51] > 0 ? 0 : 25; if (far) for (let j = 24; j >= 1; j--) if (P[26 + j]) { far = 25 - j; break; }
  const back = Q => { let n = Q[25]; for (let i = 19; i <= 24; i++) n += Q[i]; return n; }, b0 = back(P), out = { make: 0, out: 0, blot: 0 };
  for (const [a, b, w] of ROLLS) {
    let mk = false, ot = false, safe = false;
    for (const { pos: Q } of genMoves(P, a, b, false)) {
      if (!ot && back(Q) < b0) ot = true;
      if (!safe) { safe = true; for (let i = 1; i <= 25; i++) if (Q[i] === 1) { safe = false; break; } }
      if (mk) continue;
      let gain = false, lost = false;
      for (let i = 2; i <= 21; i++) {
        if (i <= 10 && P[i] >= 2 && Q[i] < 2) { lost = true; break; }
        if (P[i] < 2 && Q[i] >= 2 && (i >= 18 || i <= 10 && i > far)) gain = true;
      }
      mk = gain && !lost;
    }
    if (mk) out.make += w; if (ot) out.out += w; if (!safe) out.blot += w;
  }
  return out;
}
/* Why B is better than my play U when no rolls of the computer and no plain rule (a hit, a point made or broken) say so: the
   first of these that sets the two apart, or null. Ordered by how often the reason favoured the stronger play in 2,300
   mistakes from self-play (numbers in CLAUDE.md). Kinds: 'off' (B bears off more), 'home' (a race: B brings its outside
   checkers closer), 'blot' (bearing off: U must leave a blot more often), 'deep' (U buries a checker), 'board' (B has more
   home points), 'out' (B gets a back checker out with more rolls), 'make' (B makes a point with more rolls). */
function whyStory(Pb, U, B) {
  const u = U.pos, b = B.pos, sum = (P, f) => { let n = 0; for (let i = 1; i <= 25; i++) n += f(P[i], i); return n; };
  if (b[0] > u[0]) return { kind: 'off', u: u[0] - Pb[0], b: b[0] - Pb[0] };
  if (!contact(u) && !contact(b)) {
    const outside = P => sum(P, (n, i) => i > 6 ? n * (i - 6) : 0), d = outside(u) - outside(b);
    return d > 0 ? { kind: 'home', n: d, left: sum(b, (n, i) => i > 6 ? n : 0), save: b[0] === 0 && U.probs[3] - B.probs[3] >= 0.03 } : null;
  }
  if (contact(u) !== contact(b)) return null;
  if (bearoffContact(Pb)) {
    const nu = nextRolls(u).blot, nb = nextRolls(b).blot;
    return nu - nb >= 4 ? { kind: 'blot', u: nu, b: nb } : null;
  }
  const spare = P => sum(P, (n, i) => i <= 3 ? Math.max(0, n - 2) : 0), low = P => P[1] + P[2];
  if (spare(u) > spare(b) || low(u) > low(b)) for (const k of [1, 2, 3])
    if (u[k] > Pb[k] && u[k] > b[k] && (u[k] > 2 || u[k] === 1 && k < 3)) return { kind: 'deep', pt: k, n: u[k] };
  const board = (P, lo) => sum(P, (n, i) => i >= lo && i <= 6 && n >= 2 ? 1 : 0), bu = board(u, 1), bb = board(b, 1);
  if (bb > bu && board(b, 3) > board(u, 3)) return { kind: 'board', u: bu, b: bb };
  const nu = nextRolls(u), nb = nextRolls(b);
  if (nb.out - nu.out >= 6) return { kind: 'out', u: nu.out, b: nb.out };
  if (bb === bu && nb.make - nu.make >= 8) return { kind: 'make', u: nu.make, b: nb.make };
  return null;
}
function feats(P) {
  const f = { made: new Set(), blots: [] };
  for (let i = 1; i <= 24; i++) { if (P[i] >= 2) f.made.add(i); if (P[i] === 1) f.blots.push(i); }
  f.home = 0; for (let i = 1; i <= 6; i++) if (P[i] >= 2) f.home++;
  f.oppHome = 0; for (let i = 1; i <= 6; i++) if (P[26 + i] >= 2) f.oppHome++;
  f.prime = longestPrime(P, 0);
  f.back = P[25]; for (let i = 19; i <= 24; i++) f.back += P[i];
  f.pip = pips(P, 0); f.opip = pips(P, 26); f.off = P[0]; f.oppBar = P[51];
  f.contact = contact(P);
  f.maxStack = 0; f.stackPt = 0; for (let i = 1; i <= 24; i++) if (P[i] > f.maxStack) { f.maxStack = P[i]; f.stackPt = i; }
  const sh = exactShots(P); f.shots = sh.count; f.allShots = sh.all; f.hitPts = [...sh.points].sort((x, y) => y - x);
  return f;
}
const PT_VAL = { 5: 3, 4: 2.4, 7: 2.2, 6: 2, 20: 2.2, 3: 1.6, 21: 1.6, 18: 1.5, 2: 1.2, 8: 1.2, 9: 1, 10: 0.9, 11: 0.8, 1: 0.6 };
function ptVal(i) { return PT_VAL[i] || 0.7; }
function ptName(i) {
  if (i === 7) return 'bar point (7-point)';
  if (i === 20) return '20-point (the computer’s 5-point)';
  if (i === 18) return '18-point (the computer’s bar point)';
  return i + '-point';
}
function joinList(a) { return a.length <= 1 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }
function pct(x) { return (x * 100).toFixed(1) + '%'; }
function makeText(i) {
  if (i === 5) return 'makes your 5-point, the most valuable point on the board: it blocks the computer’s back checkers and gives your builders a safe landing spot.';
  if (i === 4) return 'makes your 4-point, a key home-board point that blocks the computer and makes your future hits stronger.';
  if (i === 7) return 'makes your bar point, extending your blockade so the computer’s back checkers can’t simply run with 6s.';
  if (i === 6) return 'makes your 6-point, the anchor of your home board and your blockade.';
  if (i === 20) return 'makes an anchor on your 20-point (the computer’s 5-point), the best defensive anchor: your back checkers get a safe base the computer can’t easily prime.';
  if (i >= 18) return 'makes an anchor on your ' + i + '-point, giving your back checkers a safe base inside the computer’s territory.';
  if (i <= 3) return 'makes your ' + i + '-point, another closed home-board point, so a checker you hit has a harder time coming back in.';
  return 'makes your ' + i + '-point, a blocking point that restricts the computer’s back checkers.';
}
function explainMove(Pb, U, B, ctx) {
  const fu = feats(U.pos), fb = feats(B.pos);
  const f0 = { made: new Set() }; for (let i = 1; i <= 24; i++) if (Pb[i] >= 2) f0.made.add(i);
  const R = [];
  const hitsU = U.pos[51] - Pb[51], hitsB = B.pos[51] - Pb[51];
  if (hitsB > hitsU) {
    const hs = (B.steps || []).filter(s => s[2]).map(s => s[1]);
    const where = hs.length ? ' on your ' + joinList(hs.map(h => h + '-point')) : '';
    const gain = fb.opip - fu.opip;
    let t = `The stronger play hits${hitsB > 1 ? ' ' + hitsB + ' of the computer’s checkers' : ' one of the computer’s checkers'}${where}. That costs the computer about ${Math.max(gain, 1)} pips and it must use part of its next roll just to re-enter.`;
    if (fb.home >= 3) t += ` With ${fb.home} home-board points made, it may not come in at all.`;
    R.push({ s: 3 + 0.5 * (hitsB - hitsU), t });
  }
  const dShots = fu.shots - fb.shots;
  if (dShots >= 4) {
    const bl = fu.hitPts.length ? fu.hitPts : fu.blots;
    const desc = bl.length === 1 ? `a blot on your ${ptName(bl[0])}` : `blots on your ${joinList(bl.map(x => x + '-point'))}`;
    const lose = 25 - Math.min.apply(null, bl);
    let t = `Your move leaves ${desc} that the computer hits with ${fu.shots} of 36 rolls (${Math.round(fu.shots / 36 * 100)}%). ` +
      (lose >= 7 ? `A hit there sends the checker all the way back, costing you ${lose} pips. ` : '') +
      (fb.shots === 0 ? 'The stronger play leaves no blot that is costly to lose.' : `The stronger play cuts that to ${fb.shots} rolls.`);
    if (fu.oppHome >= 3) t += ` Getting hit is expensive now: the computer already has ${fu.oppHome} home-board points, so coming back in is hard.`;
    else if (fu.pip < fu.opip - 15) t += ' You lead the race, so there is no reason to take risks.';
    if (hitsU > hitsB) t = 'Your hit is too loose here. ' + t;
    R.push({ s: 1 + dShots / 5 + (fu.oppHome >= 3 ? 0.6 : 0), t });
  } else if (dShots <= -6 && fb.oppHome <= 2) {
    R.push({ s: 0.4, t: `The stronger play accepts more risk (${fb.shots} dangerous shots instead of ${fu.shots}). That is fine here because the computer’s home board is weak, so being hit costs little, and the play gains more than it risks.` });
  }
  if (fu.contact) {
    for (let k = 1; k <= 3; k++) {
      if (U.pos[k] > Pb[k] && (U.pos[k] === 1 || U.pos[k] >= 3) && B.pos[k] <= Pb[k] && !f0.made.has(k) && !(U.pos[51] > Pb[51])) {
        R.push({ s: 1.1, t: `Your move sends a checker deep to your ${k}-point. Down there it is out of play: it can no longer help block the computer or make more useful points.` });
        break;
      }
    }
  }
  const behind = (Q, i) => { if (Q[51] > 0) return true; for (let j = 1; j <= 24; j++) if (Q[26 + j] && 25 - j < i) return true; return false; };
  const newB = [...fb.made].filter(i => !fu.made.has(i) && !f0.made.has(i) && (i >= 18 ? fb.contact : behind(B.pos, i))).sort((x, y) => ptVal(y) - ptVal(x));
  if (newB.length) {
    const i = newB[0];
    R.push({ s: ptVal(i) + (newB.length > 1 ? 0.5 : 0), t: 'The stronger play ' + makeText(i) + (newB.length > 1 ? ` It also makes your ${joinList(newB.slice(1).map(x => x + '-point'))}.` : '') });
  }
  const broke = [...f0.made].filter(i => fb.made.has(i) && !fu.made.has(i) && (i >= 18 ? fu.contact : behind(U.pos, i))).sort((x, y) => ptVal(y) - ptVal(x));
  if (broke.length) {
    const i = broke[0];
    const t = i >= 18 ? `Your move gives up your anchor on the ${ptName(i)}. Without it your back checkers can be attacked and primed.`
      : `Your move breaks your ${ptName(i)}, a point you had already made. Made points are hard to rebuild.`;
    R.push({ s: ptVal(i) * 0.85, t });
  }
  if (fb.prime.len >= 3 && fb.prime.len > fu.prime.len) {
    let trapped = U.pos[51] > 0 || B.pos[51] > 0;
    for (let j = 1; j <= 24; j++) if (B.pos[26 + j] && 25 - j < fb.prime.lo) trapped = true;
    if (trapped) R.push({ s: 1 + 0.8 * (fb.prime.len - fu.prime.len) + (fb.prime.len >= 5 ? 1 : 0),
      t: `The stronger play ${longestPrime(Pb, 0).len >= fb.prime.len ? 'keeps' : 'builds'} a ${fb.prime.len}-point prime (your ${fb.prime.hi}- to ${fb.prime.lo}-points in a row). A wall of consecutive points traps the computer’s checkers behind it.` });
  }
  if (fb.oppBar > 0 && fb.home > fu.home) {
    R.push({ s: 1.8, t: `With one of the computer’s checkers on the bar, every closed home point matters: the stronger play leaves you a ${fb.home}-point board, yours only ${fu.home}.` });
  }
  if (fu.contact && fb.back < fu.back && fb.contact) {
    R.push({ s: 1.2, t: 'The stronger play escapes a back checker. Checkers left behind in the computer’s home board risk getting trapped as it builds its blockade.' });
  }
  if (fu.contact && !fb.contact) {
    const lead = fb.opip - fb.pip;
    R.push({ s: 2, t: lead > 0 ? `The stronger play breaks contact and turns the game into a pure race in which you lead by ${lead} pips. No more risk of being hit.`
      : 'The stronger play breaks contact, removing all risk of being hit.' });
  }
  if (!fu.contact && fb.contact) {
    const behind = fu.pip - fu.opip;
    if (behind > 0) R.push({ s: 2, t: `Your move breaks contact while you trail the race by ${behind} pips. Keeping contact preserves your chances of hitting a late shot.` });
  }
  if (!fu.contact && !fb.contact) {
    if (fb.off > fu.off) R.push({ s: 2.2, t: `In a pure race, bear off whenever you can: the stronger play takes off ${fb.off - Pb[0]} checker${fb.off - Pb[0] === 1 ? '' : 's'}, yours takes off ${fu.off - Pb[0]}.` });
    else {
      const spread = P => { let n = 0; for (let i = 1; i <= 6; i++) if (P[i]) n++; return n; };
      R.push({ s: 1, t: 'In a pure race the goal is to waste as few pips as possible.' + (spread(B.pos) > spread(U.pos) ? ' The stronger play leaves your checkers spread over more points, so fewer future rolls are wasted.' : ' The stronger play uses this roll a little better.') });
    }
  }
  if (fu.maxStack >= 6 && fu.maxStack - fb.maxStack >= 2) {
    R.push({ s: 0.9, t: `Your move piles ${fu.maxStack} checkers on your ${fu.stackPt}-point. Stacked checkers are out of play; spreading them as builders gives you more ways to make new points.` });
  }
  const dg = U.probs[3] - B.probs[3];
  if (dg >= 0.03 && ctx.oppAway > ctx.cube) R.push({ s: dg * 25, t: `Your move raises your risk of losing a gammon (double points) from ${pct(B.probs[3])} to ${pct(U.probs[3])}.` });
  const wg = B.probs[1] - U.probs[1];
  if (wg >= 0.03 && ctx.myAway > ctx.cube) R.push({ s: wg * 22, t: `The stronger play keeps more gammon chances: ${pct(B.probs[1])} instead of ${pct(U.probs[1])}.` });
  R.sort((x, y) => y.s - x.s);
  const reasons = R.slice(0, 3).map(r => r.t);
  if (!reasons.length) reasons.push('The difference is positional: no single reason stands out. Looking ahead at the computer’s best replies, the stronger play does a little better with many different rolls.');
  return reasons;
}

/* full analysis of a human checker play. Returns null if forced */
function analyzePlay(Pb, a, b, ctx, userKey) {
  const book = bookCandidates(Pb, a, b, ctx);
  if (book) return analyzeOpening(book, ctx, userKey);
  const cands = evalCandidates(Pb, a, b, ctx);
  if (cands.length <= 1) return { forced: true };
  const N = Math.min(6, cands.length);
  const set = cands.slice(0, N);
  const ui = cands.findIndex(c => c.key === userKey);
  if (ui >= N) set.push(cands[ui]);
  const boc = bearoffContact(Pb);
  for (const c of set) { c.probs2 = evalDeep(c.pos, ctx, boc); c.mwc2 = mwc(c.probs2, ctx); }
  set.sort((x, y) => y.mwc2 - x.mwc2);
  const sc = emgScale(ctx);
  const best = set[0], user = set.find(c => c.key === userKey) || null;
  const ranked = set.map(c => ({ c, loss: (best.mwc2 - c.mwc2) * sc }));
  if (user && user !== best && user.pos[0] < 15 && best.pos[0] < 15) { user.detail = rollDetail(user.pos, ctx); best.detail = rollDetail(best.pos, ctx); }
  return { forced: false, best, user, loss: user ? (best.mwc2 - user.mwc2) * sc : 0, ranked, scale: sc, count: cands.length,
    rank: user ? set.indexOf(user) + 1 : 0 };
}


/* analyzePlay for an opening roll, with the book's rollout numbers in place of the network's */
function analyzeOpening(listed, ctx, userKey) {
  const sc = emgScale(ctx), set = listed.slice();
  for (const c of set) { c.probs2 = c.probs; c.mwc2 = c.mwc; }
  let user = set.find(c => c.key === userKey) || null;
  const u = user ? null : listed.all.find(c => c.key === userKey);
  if (u) {
    // not in the book: the network measures it against the listed play it rates highest
    let ref = -1; for (const c of listed) ref = Math.max(ref, mwc(evalAfter2(c.pos, ctx), ctx));
    u.probs = evalAfter(u.pos); u.probs2 = evalAfter2(u.pos, ctx);
    const loss = Math.max(BOOK_FLOOR, (ref - mwc(u.probs2, ctx)) * sc);
    u.mwc = u.mwc2 = set[0].mwc2 - loss / sc;
    set.push(u); user = u;
  }
  set.sort((x, y) => y.mwc2 - x.mwc2);
  const best = set[0], ranked = set.map(c => ({ c, loss: (best.mwc2 - c.mwc2) * sc }));
  if (user && user !== best) { user.detail = rollDetail(user.pos, ctx); best.detail = rollDetail(best.pos, ctx); }
  return { forced: false, book: true, best, user, loss: user ? (best.mwc2 - user.mwc2) * sc : 0, ranked, scale: sc,
    count: listed.all.length, rank: user ? set.indexOf(user) + 1 : 0 };
}

/* ---------- coach: what the opponent can do with each roll ---------- */
/* For the position after my move, find the opponent's best reply to each of the 21 rolls (same rule as evalAfter2)
   and record what it does. m = my match winning chances after that reply. */
function rollDetail(Pafter, ctx) {
  const Q = swap(Pafter), oc = oppCtx(ctx), out = [];
  for (const [a, b, w] of ROLLS) {
    const cands = genMoves(Q, a, b, true);
    let best = null, bm = -1, bp = null;
    for (const c of cands) { const pr = evalAfter(c.pos); const m = mwc(pr, oc); if (m > bm) { bm = m; best = c; bp = pr; } }
    out.push({ a, b, w, steps: best.steps, m: 1 - bm, ev: replyEvents(Q, best.pos, best.steps) });
  }
  return out;
}
/* Qb/Qa: replying side's perspective before/after its move */
function replyEvents(Qb, Qa, steps) {
  const ev = { hits: [], dance: false, made: [], escaped: 0, closeout: false };
  for (const st of steps) if (st[2]) ev.hits.push(25 - st[1]);
  if (Qb[25] > 0 && Qa[25] >= Qb[25]) ev.dance = true;
  for (let i = 1; i <= 7; i++) if (Qa[i] >= 2 && Qb[i] < 2) ev.made.push(i);
  const back = Q => { let n = Q[25]; for (let i = 19; i <= 24; i++) n += Q[i]; return n; };
  ev.escaped = Math.max(0, back(Qb) - back(Qa));
  let hp = 0; for (let i = 1; i <= 6; i++) if (Qa[i] >= 2) hp++;
  ev.closeout = hp === 6 && Qa[51] > 0;
  ev.kind = ev.closeout ? 'closeout' : ev.hits.length ? 'hit' : ev.dance ? 'dance' : ev.made.length ? 'point' : ev.escaped ? 'escape' : 'quiet';
  return ev;
}
/* Group the opponent's rolls into short stories that explain why my move U is worse than B. */
function rollStories(U, B) {
  if (!U.detail || !B.detail) return { stories: [], total: 0 };
  const rows = U.detail.map((u, i) => ({ i, a: u.a, b: u.b, w: u.w, u, bb: B.detail[i], c: u.w * (B.detail[i].m - u.m) / 36 }));
  const total = rows.reduce((t, r) => t + Math.max(0, r.c), 0);
  const groups = { hit: [], double: [], dance: [], point: [], escape: [] };
  for (const r of rows) {
    if (r.c <= 0) continue;
    const ku = r.u.ev.kind, kb = r.bb.ev.kind, hu = r.u.ev.hits.length, hb = r.bb.ev.hits.length;
    if ((ku === 'hit' || ku === 'closeout') && hb === 0) groups.hit.push(r);
    else if (hu > hb && hb > 0) groups.double.push(r);
    else if (kb === 'dance' && !r.u.ev.dance) groups.dance.push(r);
    else if (ku === 'point' && !r.bb.ev.made.some(p => r.u.ev.made.includes(p))) groups.point.push(r);
    else if (ku === 'escape' && !r.bb.ev.escaped) groups.escape.push(r);
  }
  const stories = [];
  if (total > 1e-6) for (const kind of Object.keys(groups)) {
    const g = groups[kind]; if (!g.length) continue;
    g.sort((x, y) => y.c - x.c);
    const share = g.reduce((t, r) => t + r.c, 0) / total, n = g.reduce((t, r) => t + r.w, 0);
    if (share < 0.2) continue;
    const st = { kind, rolls: g, share, n };
    if (kind === 'hit' || kind === 'double') {
      const cnt = {}; for (const r of g) for (const h of r.u.ev.hits) cnt[h] = (cnt[h] || 0) + r.w;
      const pts = Object.keys(cnt).map(Number).sort((x, y) => cnt[y] - cnt[x]);
      st.where = pts.slice(0, 2); st.whereAll = pts.length <= 2;
      st.closeout = g.filter(r => r.u.ev.kind === 'closeout');
    }
    if (kind === 'point') {
      const cnt = {}; for (const r of g) for (const p of r.u.ev.made) cnt[p] = (cnt[p] || 0) + r.w;
      st.point = Number(Object.keys(cnt).sort((x, y) => cnt[y] - cnt[x])[0]);
    }
    stories.push(st);
  }
  stories.sort((x, y) => y.share - x.share);
  return { stories: stories.slice(0, 2), total };
}

/* ---------- one-sided bear-off database: exact distribution of rolls needed to bear off ---------- */
const BO_K = 32, BO_N = 54264;
const BOC = [];
for (let m = 0; m <= 6; m++) { const r = new Int32Array(16); for (let s = 0; s <= 15; s++) { let c = 1; for (let i = 1; i <= m; i++) c = c * (s + i) / i; r[s] = Math.round(c); } BOC.push(r); }
let BO = null, EXACT = false;
function boIdx(t, off) { let idx = 0, s = 15; for (let i = 6; i >= 1; i--) { const x = t[off + i]; for (let v = 0; v < x; v++) idx += BOC[i - 1][s - v]; s -= x; } return idx; }
function boHome(P, off) { for (let i = 7; i <= 25; i++) if (P[off + i]) return false; return true; }
function boBestChild(tp, a, b, mean) {
  const t = tp.slice(); let best = -1, bm = 1e9, pb = -1, pm = 1e9;
  function rec(ds, idx, maxFrom) {
    let any = false; for (let i = 1; i <= 6; i++) if (t[i]) { any = true; break; }
    if (idx === ds.length || !any) { const id = boIdx(t, 0), v = mean[id]; if (v < bm) { bm = v; best = id; } return; }
    const d = ds[idx]; let moved = false;
    for (let s = maxFrom; s >= 1; s--) {
      if (!t[s]) continue;
      const to = s - d;
      if (to < 0) { let hi = false; for (let i = s + 1; i <= 6; i++) if (t[i]) { hi = true; break; } if (hi) continue; }
      t[s]--; if (to > 0) t[to]++;
      moved = true; rec(ds, idx + 1, s);
      t[s]++; if (to > 0) t[to]--;
    }
    if (!moved) { const id = boIdx(t, 0), v = mean[id]; if (v < pm) { pm = v; pb = id; } }
  }
  if (a === b) rec([a, a, a, a], 0, 6); else { rec([a, b], 0, 6); rec([b, a], 0, 6); }
  return best >= 0 ? best : pb;
}
function* buildBearoff() {
  const tuples = [], t = new Int8Array(7);
  (function rec(i, s) { if (i > 6) { tuples.push(t.slice()); return; } for (let v = 0; v <= s; v++) { t[i] = v; rec(i + 1, s - v); } t[i] = 0; })(1, 15);
  const pp = x => { let p = 0; for (let i = 1; i <= 6; i++) p += i * x[i]; return p; };
  tuples.sort((x, y) => pp(x) - pp(y));
  const mean = new Float32Array(BO_N), dist = new Float32Array(BO_N * BO_K), acc = new Float64Array(BO_K);
  dist[0] = 1;
  for (let k = 1; k < tuples.length; k++) {
    const tp = tuples[k], id = boIdx(tp, 0);
    acc.fill(0); let m = 0;
    for (const [a, b, w] of ROLLS) {
      const c = boBestChild(tp, a, b, mean), base = c * BO_K;
      m += w * mean[c];
      for (let j = 0; j < BO_K - 1; j++) acc[j + 1] += w * dist[base + j];
      acc[BO_K - 1] += w * dist[base + BO_K - 1];
    }
    mean[id] = 1 + m / 36;
    for (let j = 0; j < BO_K; j++) dist[id * BO_K + j] = acc[j] / 36;
    if (k % 400 === 0) yield k / tuples.length;
  }
  BO = { mean, dist };
}
/* chance that side A (on roll) bears off first */
function boWinOnRoll(iA, iB) {
  const d = BO.dist, A = iA * BO_K, B = iB * BO_K; let cdfB = 0, p = 0;
  for (let n = 1; n < BO_K; n++) { cdfB += d[B + n - 1]; p += d[A + n] * Math.max(0, 1 - cdfB); }
  return p;
}
function setExact(v) { EXACT = !!v; }
/* experimental switches, used by tests/gnubg/eval_variants.cjs to compare engine variants */
let OPTS = {};
function setOpts(o) { OPTS = Object.assign({}, o); }
function getOpts() { return OPTS; }
function boReady() { return !!BO; }
function boMean(P, off) { return BO ? BO.mean[boIdx(P, off)] : NaN; }
/* distribution of the number of rolls to bear off (index n = P(exactly n rolls)) for a side with all checkers home */
function boDist(P, off) { const i = boIdx(P, off) * BO_K; return BO ? BO.dist.subarray(i, i + BO_K) : null; }

const api = { whyStory, nextRolls, gammonExact, rollLuck, highDieFirst, setOpts, getOpts, encode, evalNet, primeFeatures, netInputs: () => NIN, bearoffContact, raceG, boDist, boHome, RACE_CUBE, CONTACT_CUBE, raceKind, raceWin, bookFor, BOOK_SRC, REPLY_SRC, applyBookPlay, rollDetail, rollStories, setExact, boReady, boMean, buildBearoff, boWinOnRoll, loadWeights, startPos, swap, step, genMoves, key, pips, contact, evalAfter, evalAfter2, evalBeforeRoll,
  flip, met, mwc, emgScale, oppCtx, evalCandidates, chooseMove, cubeAnalysis, fmtMove, explainMove, primeStory, holdingPrime, escapeRolls, analyzePlay,
  shotsApprox, exactShots, feats, ROLLS, LEVELS, MET, PCT, evalNet, outcome, pct };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BGEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);

