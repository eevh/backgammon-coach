// Rolls out the plays that matter in each position of a test set with GNU Backgammon (tests/gnubg/rollout.py), as the
// referee for race gammon decisions. Results are cached in rollout_<set>.json; only plays not yet rolled out are run.
//
// Run: node tools/build.mjs && node tests/gnubg/rollouts.cjs <set> [first N positions] [variant,...]
//   Rolled out per position: GNU Backgammon's 5 best plays at 2-ply (oracle_<set>.json), the engine's 3 best at 0-ply,
//   the stored Hard and Perfect picks, and the picks of the named variants (see eval_variants.cjs).
//   Env: BG_PROCS (parallel gnubg processes, default 6; each takes 300 to 500 MB, and that
//   is the limit rather than the processor: gnubg mostly sleeps between moves),
//   BG_MAXJOBS (rollouts per process before a fresh one, default 3), BG_TRIALS (games per play, default 324), BG_PLIES (search
//   depth of the rollout play, default 0; results go to rollout_<set>_p<n>.json), BG_PICKS_ONLY=1 (roll out only the
//   named variants' picks, in positions where they differ: enough to compare those variants with eval_variants --rollout),
//   BG_PICKS_ONLY=all (their picks in every position: what a new network needs before its rollout scores can be compared).
//   Windows only for now (finds gnubg-cli.exe like run_windows.ps1, works in an ASCII-only temp folder).
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');
const V = require('./variants.cjs');

const [set, nArg, varArg] = process.argv.slice(2);
for (const a of process.argv.slice(5)) V.add(a);   // ad-hoc variants: name=level:{"opt":value}
if (!set) { console.log('usage: node tests/gnubg/rollouts.cjs <set> [N] [variants]'); process.exit(1); }
const T = JSON.parse(fs.readFileSync(path.join(__dirname, `positions_${set}.json`), 'utf8'));
const O = JSON.parse(fs.readFileSync(path.join(__dirname, `oracle_${set}.json`), 'utf8'));
const N = Math.min(T.length, +(nArg || T.length));
T.forEach((t, i) => { const o = O[i].map(r => r[0]); t.gnubg2 = t.cands[o.indexOf(Math.max(...o))].key; });   // variant "gnubg"
const variants = (varArg || '').split(',').filter(Boolean);
const PICKS_ONLY = !!process.env.BG_PICKS_ONLY;
const PROCS = +(process.env.BG_PROCS || 6), MAXJOBS = +(process.env.BG_MAXJOBS || 3), TRIALS = +(process.env.BG_TRIALS || 324), PLIES = +(process.env.BG_PLIES || 0);
const resFile = path.join(__dirname, `rollout_${set}${PLIES ? `_p${PLIES}` : ''}.json`);
const done = fs.existsSync(resFile) ? JSON.parse(fs.readFileSync(resFile, 'utf8')) : {};

const jobs = [];
for (let i = 0; i < N; i++) {
  const t = T[i], o = O[i], P = Int8Array.from(t.P);
  const want = new Set();
  if (PICKS_ONLY) {   // only the named variants' picks, and only where they differ (enough to compare those variants)
    const ks = variants.map(v => V.pick(v, t));
    if (new Set(ks).size > 1 || process.env.BG_PICKS_ONLY === 'all') ks.forEach(k => want.add(k));
  } else {
    t.cands.map((c, j) => j).sort((a, b) => o[b][0] - o[a][0]).slice(0, 5).forEach(j => want.add(t.cands[j].key));
    V.E.evalCandidates(P, t.dice[0], t.dice[1], V.CTX).slice(0, 3).forEach(c => want.add(c.key));
    want.add(t.hard); want.add(t.perfect);
    for (const v of variants) want.add(V.pick(v, t));
  }
  for (const k of want) {
    const c = t.cands.find(x => x.key === k); if (!c) throw new Error(`pick not among the plays (${set} #${i})`);
    const id = `${i}#${t.cands.indexOf(c)}`;
    if (!done[id]) jobs.push({ id, Q: c.Q, seed: 1000 + i });
  }
}
console.log(`${set}: ${N} positions, ${jobs.length} plays to roll out (${Object.keys(done).length} cached), ${TRIALS} games each`);
if (!jobs.length) process.exit(0);

// gnubg-cli.exe and an ASCII-only work folder (the Windows build garbles other paths)
const cli = [path.join(process.env.LOCALAPPDATA || '', 'gnubg', 'gnubg-cli.exe'), 'C:\\Program Files\\gnubg\\gnubg-cli.exe',
  'C:\\Program Files (x86)\\gnubg\\gnubg-cli.exe'].find(f => fs.existsSync(f));
if (!cli) throw new Error('gnubg-cli.exe not found');
const work = path.join(os.tmpdir(), `bgcoach-rollout-${set}-p${PLIES}`);
if (/[^\x20-\x7e]/.test(work)) throw new Error(`temp folder ${work} has non-ASCII characters`);
fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
fs.copyFileSync(path.join(__dirname, 'rollout.py'), path.join(work, 'rollout.py'));
fs.writeFileSync(path.join(work, 'rollout_jobs_r.json'), JSON.stringify(jobs));

const t0 = Date.now();
const count = () => { let n = 0; for (let k = 0; k < PROCS; k++) { const f = path.join(work, `rollout_res_r_${k}.json`); if (fs.existsSync(f)) try { n += Object.keys(JSON.parse(fs.readFileSync(f))).length; } catch (_) { /* being written */ } } return n; };
// one round: PROCS fresh gnubg processes, each doing at most MAXJOBS rollouts (gnubg's Python interface leaks memory: ~70 MB per rollout)
function round() {
  return Promise.all(Array.from({ length: PROCS }, (_, k) => {
    const wrapper = path.join(work, `run_${k}.py`);
    // the finer Windows timer shortens gnubg's sleep after every move (1.5 times faster, same results)
    fs.writeFileSync(wrapper, [`import os, ctypes`, `ctypes.WinDLL('winmm').timeBeginPeriod(1)`, `os.environ['BG_JOBS'] = 'r'`, `os.environ['BG_SHARD'] = '${k}/${PROCS}'`,
      `os.environ['BG_TRIALS'] = '${TRIALS}'`, `os.environ['BG_PLIES'] = '${PLIES}'`, `os.environ['BG_MAXJOBS'] = '${MAXJOBS}'`,
      `p = r'${path.join(work, 'rollout.py')}'`,
      `exec(compile(open(p).read(), p, 'exec'), {'__file__': p, '__name__': '__main__'})`].join('\n'));
    return new Promise(res => {
      const p = spawn(cli, ['-t', '-q', '-p', wrapper], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
      p.on('close', code => res({ k, code, out }));
    });
  }));
}
(async () => {
  let before = -1;
  while (count() < jobs.length && count() > before) {
    before = count();
    for (const r of await round())
      if (r.code || /Traceback/.test(r.out)) console.log(`  process ${r.k} failed:\n${r.out.split('\n').slice(-3).join('\n')}`);
    console.log(`  ${count()}/${jobs.length} plays done, ${Math.round((Date.now() - t0) / 1000)} s`);
  }
  for (let k = 0; k < PROCS; k++) {
    const f = path.join(work, `rollout_res_r_${k}.json`);
    if (fs.existsSync(f)) Object.assign(done, JSON.parse(fs.readFileSync(f, 'utf8')));
  }
  fs.writeFileSync(resFile, JSON.stringify(done));
  console.log(`${set}: ${Object.keys(done).length} plays rolled out in total, ${Math.round((Date.now() - t0) / 1000)} s`);
})();
