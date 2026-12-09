// Scores engine variants against GNU Backgammon's 2-ply rating of every play (oracle_<set>.json from oracle.py),
// without running gnubg. Fast enough to try many variants; confirm a winner with score.py on the baseline seeds.
//
// Run: node tools/build.mjs && node tests/gnubg/eval_variants.cjs <set,set,...> <variant,variant,...> [--probs]
//   sets:     names of positions_<set>.json files that have an oracle_<set>.json, e.g. gammon_save_s101
//   variants: stored-hard, stored-perfect (the picks saved by make_positions), hard, perfect (current engine), plus
//             any name in VARIANTS below
//   --probs:  also compare the engine's 0-ply probabilities with gnubg's 2-ply ones (mean absolute error)
//   --rollout[=_p1]: judge by rollout_<set>[_p1].json (rollouts.cjs) instead: "best" is the best rolled-out play, and a
//             pick that was not rolled out is counted as missing (roll it out by naming the variant in rollouts.cjs)
//   --ctx='{"myAway":1,"oppAway":5,"pc":true}': choose and judge at that match score instead of 11-away 0-0. Plays are
//             judged by match winning chances from gnubg's 2-ply probabilities and the engine's match equity table
//             (gnubg's cubeless probabilities hardly depend on the score), shown as an error rate via emgScale
// "best" is gnubg's best 2-ply play among ALL plays (score.py only re-rates its 0-ply top six plus the picks),
// so numbers can differ slightly from score.py's.
const fs = require('fs');
const path = require('path');
const V = require('./variants.cjs'), E = V.E;
for (const a of process.argv.slice(4)) if (!a.startsWith('--')) V.add(a);   // ad-hoc: name=level:{"opt":value}

const sets = (process.argv[2] || '').split(',').filter(Boolean);
const names = (process.argv[3] || 'stored-hard,stored-perfect').split(',').filter(Boolean);
const showProbs = process.argv.includes('--probs');
const roArg = process.argv.find(a => a.startsWith('--rollout'));
const ctxArg = process.argv.find(a => a.startsWith('--ctx='));
if (ctxArg) Object.assign(V.CTX, JSON.parse(ctxArg.slice(6)));
const score = r => ctxArg ? E.mwc(r[1], V.CTX) * E.emgScale(V.CTX) / 2 : r[0];   // money-like equity either way
// referee: per position, equity of each play index (undefined = not rated)
function referee(set, oracle) {
  if (!roArg) return oracle.map(o => o.map(score));
  const f = path.join(__dirname, `rollout_${set}${roArg.split('=')[1] || ''}.json`);
  const R = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  const ref = oracle.map(() => []);
  for (const [id, r] of Object.entries(R)) { const [i, j] = id.split('#').map(Number); if (ref[i]) ref[i][j] = ctxArg ? score([r[0], [r[2], r[3], 0, r[4], 0]]) : r[0]; }   // rollouts: [mean, se, win, wg, lg, n]
  return ref;
}
for (const set of sets) {
  const tests = JSON.parse(fs.readFileSync(path.join(__dirname, `positions_${set}.json`), 'utf8'));
  const oracle = JSON.parse(fs.readFileSync(path.join(__dirname, `oracle_${set}.json`), 'utf8'));
  const ref = referee(set, oracle);
  tests.forEach((t, i) => { const o = oracle[i].map(score); t.gnubg2 = t.cands[o.indexOf(Math.max(...o))].key; });
  const N = ref.filter(r => r.some(x => x !== undefined)).length;
  console.log(`\n${set}: ${N} positions${roArg ? ' (rollout referee)' : ''}${ctxArg ? ` at ${JSON.stringify(V.CTX)}` : ''}`);
  for (const name of names) {
    const f = V.VARIANTS[name]; if (!f) { console.log(`  unknown variant ${name}`); continue; }
    const t0 = Date.now(); let matched = 0, sum = 0, blunders = 0, worst = 0, missing = 0;
    tests.forEach((t, i) => {
      const eq = ref[i]; if (!eq.some(x => x !== undefined)) return;
      const best = Math.max(...eq.filter(x => x !== undefined));
      const k = f(t), j = t.cands.findIndex(c => c.key === k);
      if (j < 0) throw new Error(`${name} chose a play that is not listed (${set} #${i})`);
      if (eq[j] === undefined) { missing++; return; }
      const loss = best - eq[j];
      if (loss < 1e-4) matched++; if (loss > 0.08) blunders++; sum += loss; worst = Math.max(worst, loss);
    });
    const n = N - missing;
    console.log(`  ${name.padEnd(16)} matched ${String(matched).padStart(3)}/${n}   error rate ${(sum / n * 500).toFixed(1).padStart(5)}` +
      `   blunders ${String(blunders).padStart(2)}   worst ${worst.toFixed(3)}   ${((Date.now() - t0) / N).toFixed(0)} ms/position` +
      (missing ? `   (${missing} picks not rolled out)` : ''));
  }
  if (showProbs) {   // engine 0-ply vs gnubg 2-ply probabilities over all plays
    const err = new Float64Array(5); let n = 0;
    tests.forEach((t, i) => t.cands.forEach((c, j) => {
      const o = E.evalAfter(Int8Array.from(c.Q)), g = oracle[i][j][1];
      for (let k = 0; k < 5; k++) err[k] += Math.abs(o[k] - g[k]); n++;
    }));
    console.log('  0-ply probability error vs gnubg 2-ply (win, win gammon, win bg, lose gammon, lose bg): ' +
      Array.from(err, e => (e / n).toFixed(4)).join(' '));
  }
}
