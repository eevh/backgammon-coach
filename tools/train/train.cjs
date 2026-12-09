// Trains the evaluation network on labelled positions, starting from the current weights.
// Run: node tools/build.mjs && node tools/train/train.cjs <data prefix> <out.b64> [--features] [--epochs=6] [--lr=3e-4]
//        [--race-weight=1] [--from=weights.b64] [--labels=_2ply]
//   <prefix>_contact.json + <prefix>_contact<labels>.json: contact positions labelled by GNU Backgammon (label.cjs);
//   <prefix>_race.json: race positions, labelled here with the starting network so race play stays as it was.
//   --features: add the 8 prime/timing inputs (engine primeFeatures), starting at zero weight, so the starting network
//   is unchanged until training moves them.
// Loss: cross-entropy on the 5 outputs (win, win gammon, win backgammon, lose gammon, lose backgammon); Adam.
// Prints the held-out error against gnubg (3% of contact positions) as cubeless money equity before and per epoch.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const E = require(path.join(root, 'build', 'engine.cjs'));
const args = process.argv.slice(2), opt = n => { const a = args.find(x => x.startsWith(`--${n}=`)); return a ? a.split('=')[1] : null; };
const [prefix, outF] = args.filter(a => !a.startsWith('--'));
const FEAT = args.includes('--features'), EPOCHS = +(opt('epochs') || 6), LR = +(opt('lr') || 3e-4);
const RACE_W = +(opt('race-weight') || 1), LAB = opt('labels') || '_2ply';
const NH = 80, NOUT = 5, NB = 201, NIN = FEAT ? 209 : 201;

// starting weights
const fromB64 = fs.readFileSync(opt('from') || path.join(root, 'build', 'weights.b64'), 'utf8').trim();
E.loadWeights(fromB64);
const f0 = new Float32Array(Buffer.from(fromB64, 'base64').buffer.slice(0));
const nin0 = E.netInputs();
const W1 = new Float32Array(NIN * NH), B1 = new Float32Array(NH), W2 = new Float32Array(NOUT * NH), B2 = new Float32Array(NOUT);
{ let o = 0; W1.set(f0.subarray(o, o += nin0 * NH)); B1.set(f0.subarray(o, o += NH)); W2.set(f0.subarray(o, o += NOUT * NH)); B2.set(f0.subarray(o, o += NOUT)); }

// data: sparse inputs
const contact = JSON.parse(fs.readFileSync(`${prefix}_contact.json`, 'utf8'));
const labels = JSON.parse(fs.readFileSync(`${prefix}_contact${LAB}.json`, 'utf8'));
const race = fs.existsSync(`${prefix}_race.json`) ? JSON.parse(fs.readFileSync(`${prefix}_race.json`, 'utf8')) : [];
const samples = [];   // {P, t (5 targets), w}
contact.forEach((P, i) => { if (labels[i]) samples.push({ P, t: labels[i], w: 1 }); });
for (const P of race) samples.push({ P, t: Array.from(E.evalNet(Int8Array.from(P))), w: RACE_W });   // starting net
console.log(`${samples.length} samples (${samples.length - race.length} contact with gnubg labels, ${race.length} race), ${NIN} inputs`);
const N = samples.length, X = new Float32Array(NIN), off = new Int32Array(N + 1);
const idxs = [], vals = [];
for (let s = 0; s < N; s++) {
  E.encode(Int8Array.from(samples[s].P), X, NIN);
  for (let i = 0; i < NIN; i++) if (X[i] !== 0) { idxs.push(i); vals.push(X[i]); }
  off[s + 1] = idxs.length;
}
const IDX = Int16Array.from(idxs), VAL = Float32Array.from(vals); idxs.length = 0; vals.length = 0;
const T = new Float32Array(N * NOUT), WT = new Float32Array(N);
samples.forEach((s, i) => { T.set(s.t, i * NOUT); WT[i] = s.w; });
const isContact = samples.map((s, i) => i < samples.length - race.length);
// held-out: 3% of contact samples
let hs = 12345; const hr = () => { hs = (Math.imul(hs, 1103515245) + 12345) >>> 0; return (hs >>> 1) / 0x80000000; };
const val = [], train = [];
for (let i = 0; i < N; i++) (isContact[i] && hr() < 0.03 ? val : train).push(i);

const h = new Float64Array(NH), out = new Float64Array(NOUT);
function forward(s) {
  for (let j = 0; j < NH; j++) h[j] = B1[j];
  for (let q = off[s]; q < off[s + 1]; q++) { const v = VAL[q], o = IDX[q] * NH; for (let j = 0; j < NH; j++) h[j] += v * W1[o + j]; }
  for (let j = 0; j < NH; j++) h[j] = 1 / (1 + Math.exp(-h[j]));
  for (let k = 0; k < NOUT; k++) { let z = B2[k]; const o = k * NH; for (let j = 0; j < NH; j++) z += W2[o + j] * h[j]; out[k] = 1 / (1 + Math.exp(-z)); }
}
const eq = o => 2 * o[0] - 1 + o[1] - o[3] + o[2] - o[4];
function evalVal() {
  let e = 0, ew = 0;
  for (const s of val) { forward(s); const t = T.subarray(s * NOUT, s * NOUT + NOUT); e += Math.abs(eq(out) - eq(t)); ew += Math.abs(out[0] - t[0]); }
  return `held-out vs gnubg: equity error ${(e / val.length).toFixed(4)}, win error ${(ew / val.length).toFixed(4)}`;
}
console.log(`start: ${evalVal()}`);

// Adam
const P = [W1, B1, W2, B2], G = P.map(a => new Float32Array(a.length)), M = P.map(a => new Float32Array(a.length)), V = P.map(a => new Float32Array(a.length));
const b1 = 0.9, b2 = 0.999, eps = 1e-8, BATCH = 64; let step = 0;
const dz = new Float64Array(NOUT), dh = new Float64Array(NH);
let sh = 777; const sr = () => { sh = (Math.imul(sh, 1103515245) + 12345) >>> 0; return (sh >>> 1) / 0x80000000; };
for (let ep = 1; ep <= EPOCHS; ep++) {
  for (let i = train.length - 1; i > 0; i--) { const j = Math.floor(sr() * (i + 1)); const t = train[i]; train[i] = train[j]; train[j] = t; }
  const lr = LR * (ep > EPOCHS * 0.7 ? 0.3 : 1);
  const t0 = Date.now(); let loss = 0;
  for (let b = 0; b < train.length; b += BATCH) {
    G.forEach(g => g.fill(0));
    const end = Math.min(train.length, b + BATCH);
    for (let n = b; n < end; n++) {
      const s = train[n], w = WT[s]; forward(s);
      for (let k = 0; k < NOUT; k++) { const t = T[s * NOUT + k]; dz[k] = w * (out[k] - t); loss -= w * (t * Math.log(out[k] + 1e-9) + (1 - t) * Math.log(1 - out[k] + 1e-9)); }
      for (let j = 0; j < NH; j++) dh[j] = 0;
      for (let k = 0; k < NOUT; k++) { const o = k * NH; G[3][k] += dz[k]; for (let j = 0; j < NH; j++) { G[2][o + j] += dz[k] * h[j]; dh[j] += dz[k] * W2[o + j]; } }
      for (let j = 0; j < NH; j++) dh[j] *= h[j] * (1 - h[j]);
      for (let j = 0; j < NH; j++) G[1][j] += dh[j];
      for (let q = off[s]; q < off[s + 1]; q++) { const v = VAL[q], o = IDX[q] * NH; for (let j = 0; j < NH; j++) G[0][o + j] += v * dh[j]; }
    }
    step++; const n = end - b, c1 = 1 - Math.pow(b1, step), c2 = 1 - Math.pow(b2, step);
    for (let a = 0; a < 4; a++) {
      const p = P[a], g = G[a], m = M[a], v = V[a];
      for (let i = 0; i < p.length; i++) {
        const gi = g[i] / n; if (gi === 0 && m[i] === 0) continue;
        m[i] = b1 * m[i] + (1 - b1) * gi; v[i] = b2 * v[i] + (1 - b2) * gi * gi;
        p[i] -= lr * (m[i] / c1) / (Math.sqrt(v[i] / c2) + eps);
      }
    }
  }
  console.log(`epoch ${ep}: train loss ${(loss / train.length).toFixed(4)}, ${evalVal()}, ${Math.round((Date.now() - t0) / 1000)} s`);
  const all = new Float32Array(W1.length + B1.length + W2.length + B2.length);
  let o = 0; for (const a of P) { all.set(a, o); o += a.length; }
  fs.writeFileSync(outF, Buffer.from(all.buffer).toString('base64'));
}
console.log(`weights -> ${outF}`);
