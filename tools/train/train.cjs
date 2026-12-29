// Trains the evaluation network on labelled positions, starting from the current weights.
// Run: node tools/build.mjs && node tools/train/train.cjs <data prefix> <out.b64> [--features] [--epochs=6] [--lr=3e-4]
//        [--race-weight=1] [--from=weights.b64] [--labels=_2ply] [--hidden=160] [--batch=64] [--cosine] [--val-last[=1]]
//   <data prefix> may be several, separated by commas; with --val-last=N the first N supply no held-out positions
//   (N = 1 without a number: the sets the starting network was trained on). Positions in the gnubg test sets are left out.
//   --hidden: more hidden units than the starting network. --init=split (default): the new units are slightly changed
//   (--jitter) copies of the old ones and share their output weights, so the network starts close to the old one;
//   fresh: all random. (Adding units with random inputs and no say in the outputs hardly helped: they stayed idle.)
//   --cosine: learning rate falls smoothly to 2%. --val: share of positions held out (0.03).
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
const INIT = opt('init') || 'split', JIT = +(opt('jitter') || 0.1), VAL = +(opt('val') || 0.03);
const RACE_W = +(opt('race-weight') || 1), LAB = opt('labels') || '_2ply';
const NOUT = 5, NIN = FEAT ? 209 : 201;

// starting weights
const fromB64 = fs.readFileSync(opt('from') || path.join(root, 'build', 'weights.b64'), 'utf8').trim();
E.loadWeights(fromB64);
const f0 = new Float32Array(Buffer.from(fromB64, 'base64').buffer.slice(0));
const nin0 = E.netInputs(), nh0 = (f0.length - NOUT) / (nin0 + 1 + NOUT), NH = +(opt('hidden') || nh0);
if (NH < nh0 || NIN < nin0) throw new Error(`can't start a ${NIN}x${NH} network from ${nin0}x${nh0}`);
const W1 = new Float32Array(NIN * NH), B1 = new Float32Array(NH), W2 = new Float32Array(NOUT * NH), B2 = new Float32Array(NOUT);
{
  let ws = 4242; const wr = () => { ws = (Math.imul(ws, 1103515245) + 12345) >>> 0; return (ws >>> 1) / 0x40000000 - 1; };   // -1..1
  const oB = nin0 * nh0, oW2 = oB + nh0, oB2 = oW2 + NOUT * nh0;
  for (let i = 0; i < NIN; i++) for (let j = 0; j < NH; j++) W1[i * NH + j] = INIT === 'fresh' ? wr() * 0.2 : (i < nin0 ? f0[i * nh0 + j % nh0] : 0) + (NH > nh0 ? wr() * JIT : 0);
  const copies = j => Math.floor((NH - 1 - j % nh0) / nh0) + 1;   // how many units share old unit j's work
  for (let j = 0; j < NH; j++) if (INIT !== 'fresh') {
    B1[j] = f0[oB + j % nh0];
    for (let k = 0; k < NOUT; k++) W2[k * NH + j] = f0[oW2 + k * nh0 + j % nh0] / copies(j);
  } else for (let k = 0; k < NOUT; k++) W2[k * NH + j] = wr() * 0.1;
  if (INIT !== 'fresh') for (let k = 0; k < NOUT; k++) B2[k] = f0[oB2 + k];
}

// data: sparse inputs, kept in typed arrays that grow (millions of positions fit in memory)
const prefixes = prefix.split(','), VAL_LAST = args.includes('--val-last') ? 1 : +(opt('val-last') || 0);
const G0 = path.join(root, 'tests', 'gnubg'), test = new Set();
for (const f of fs.readdirSync(G0).filter(f => /^positions_.*\.json$/.test(f)))
  for (const t of JSON.parse(fs.readFileSync(path.join(G0, f), 'utf8'))) for (const c of t.cands) if (c.Q) test.add(c.Q.join(','));
const grow = (a, n) => { if (n <= a.length) return a; const b = new a.constructor(Math.max(n, Math.ceil(a.length * 1.5))); b.set(a); return b; };
let N = 0, nz = 0, off = new Int32Array(1 << 18), IDX = new Int16Array(1 << 23), XV = new Float32Array(1 << 23);
let T = new Float32Array(1 << 20), WT = new Float32Array(1 << 18), KIND = new Uint8Array(1 << 18);   // KIND: 0 race, 1 contact, 2 contact that may be held out
const X = new Float32Array(NIN); let inTest = 0, nContact = 0;
const seen = new Set();
function addSample(P, t, w, kind) {
  const key = String.fromCharCode(...P.map(x => x + 32)); if (seen.has(key)) return; seen.add(key);
  if (test.has(P.join(','))) { inTest++; return; }
  E.encode(Int8Array.from(P), X, NIN);
  off = grow(off, N + 2); IDX = grow(IDX, nz + NIN); XV = grow(XV, nz + NIN); T = grow(T, (N + 1) * NOUT); WT = grow(WT, N + 1); KIND = grow(KIND, N + 1);
  for (let i = 0; i < NIN; i++) if (X[i] !== 0) { IDX[nz] = i; XV[nz++] = X[i]; }
  T.set(t, N * NOUT); WT[N] = w; KIND[N] = kind; N++; off[N] = nz; if (kind) nContact++;
}
prefixes.forEach((pf, n) => {
  const contact = JSON.parse(fs.readFileSync(`${pf}_contact.json`, 'utf8')), labels = JSON.parse(fs.readFileSync(`${pf}_contact${LAB}.json`, 'utf8'));
  contact.forEach((P, i) => { if (labels[i]) addSample(P, labels[i], 1, n < VAL_LAST && prefixes.length > VAL_LAST ? 1 : 2); });
  const race = fs.existsSync(`${pf}_race.json`) ? JSON.parse(fs.readFileSync(`${pf}_race.json`, 'utf8')) : [];
  for (const P of race) addSample(P, Array.from(E.evalNet(Int8Array.from(P))), RACE_W, 0);   // labelled with the starting net
});
seen.clear(); test.clear();
console.log(`${N} samples (${nContact} contact with gnubg labels, ${N - nContact} race), ${inTest} in a test set left out; ${NIN} inputs, ${NH} hidden`);
// held-out: 3% of contact samples
let hs = 12345; const hr = () => { hs = (Math.imul(hs, 1103515245) + 12345) >>> 0; return (hs >>> 1) / 0x80000000; };
const val = [], train = [];
for (let i = 0; i < N; i++) (KIND[i] === 2 && hr() < VAL && val.length < 30000 ? val : train).push(i);

const h = new Float64Array(NH), out = new Float64Array(NOUT);
function forward(s) {
  for (let j = 0; j < NH; j++) h[j] = B1[j];
  for (let q = off[s]; q < off[s + 1]; q++) { const v = XV[q], o = IDX[q] * NH; for (let j = 0; j < NH; j++) h[j] += v * W1[o + j]; }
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
const b1 = 0.9, b2 = 0.999, eps = 1e-8, BATCH = +(opt('batch') || 64), COS = args.includes('--cosine'); let step = 0;
const dz = new Float64Array(NOUT), dh = new Float64Array(NH);
let sh = 777; const sr = () => { sh = (Math.imul(sh, 1103515245) + 12345) >>> 0; return (sh >>> 1) / 0x80000000; };
for (let ep = 1; ep <= EPOCHS; ep++) {
  for (let i = train.length - 1; i > 0; i--) { const j = Math.floor(sr() * (i + 1)); const t = train[i]; train[i] = train[j]; train[j] = t; }
  let lr = LR * (ep > EPOCHS * 0.7 ? 0.3 : 1);
  const t0 = Date.now(); let loss = 0;
  for (let b = 0; b < train.length; b += BATCH) {
    G.forEach(g => g.fill(0));
    if (COS) lr = LR * (0.02 + 0.98 * 0.5 * (1 + Math.cos(Math.PI * (ep - 1 + b / train.length) / EPOCHS)));
    const end = Math.min(train.length, b + BATCH);
    for (let n = b; n < end; n++) {
      const s = train[n], w = WT[s]; forward(s);
      for (let k = 0; k < NOUT; k++) { const t = T[s * NOUT + k]; dz[k] = w * (out[k] - t); loss -= w * (t * Math.log(out[k] + 1e-9) + (1 - t) * Math.log(1 - out[k] + 1e-9)); }
      for (let j = 0; j < NH; j++) dh[j] = 0;
      for (let k = 0; k < NOUT; k++) { const o = k * NH; G[3][k] += dz[k]; for (let j = 0; j < NH; j++) { G[2][o + j] += dz[k] * h[j]; dh[j] += dz[k] * W2[o + j]; } }
      for (let j = 0; j < NH; j++) dh[j] *= h[j] * (1 - h[j]);
      for (let j = 0; j < NH; j++) G[1][j] += dh[j];
      for (let q = off[s]; q < off[s + 1]; q++) { const v = XV[q], o = IDX[q] * NH; for (let j = 0; j < NH; j++) G[0][o + j] += v * dh[j]; }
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
  fs.writeFileSync(outF + '.tmp', Buffer.from(all.buffer).toString('base64')); fs.renameSync(outF + '.tmp', outF);
}
console.log(`weights -> ${outF}`);
