// The whole training chain in one go: make and label positions, train networks of several sizes, score each against
// GNU Backgammon and against the shipped network. Meant to run for hours without anyone watching.
// Run: node tools/build.mjs && node tools/train/overnight.cjs <run folder> [options]
//   --base=<prefix,...>   labelled sets the shipped network was trained on (default: tools/train/data/d2 and run1/s1 to s5)
//   --shards=5 --games=3500 --primes=4000   new positions: this many sets, each about 350,000
//   --first-set=6         number of the first new set, which fixes its random seed (run1 made 1 to 5: don't repeat them)
//   --sizes=160,256       hidden units to try, not fewer than the shipped network has; f (160f): from random weights
//   --epochs=30   --pairs=4000 (match pairs per process, 6 processes per network)
// Everything is written in the run folder, which also gets its own copy of the build and the scripts, so working on the
// project (or building it) doesn't disturb a run. Finished steps are skipped: start it again with the same command after
// an interruption. Progress: <run>/log.txt; results: <run>/summary.txt; <run>/DONE or <run>/FAILED appears at the end.
// Create <run>/STOP to stop after the current step. Processes run at below-normal priority.
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');
const root = path.join(__dirname, '..', '..');
const args = process.argv.slice(2), opt = (n, d) => { const a = args.find(x => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const run = path.resolve(args.find(a => !a.startsWith('--')) || 'tools/train/data/run');
const DATA = path.join(root, 'tools', 'train', 'data');
const base = opt('base', ['d2', ...[1, 2, 3, 4, 5].map(k => `run1/s${k}`)].map(f => path.join(DATA, f)).join(',')).split(',').map(f => path.resolve(f));
const SHARDS = +opt('shards', 5), FIRST = +opt('first-set', 6), GAMES = opt('games', '3500'), PRIMES = opt('primes', '4000'), SIZES = opt('sizes', '160,256').split(',');
const EPOCHS = opt('epochs', '30'), PAIRS = opt('pairs', '4000');
fs.mkdirSync(run, { recursive: true });
const R = (...p) => path.join(run, ...p), t0 = Date.now();
const log = s => { const l = `${new Date().toLocaleString('sv-SE')}  ${s}`; console.log(l); fs.appendFileSync(R('log.txt'), l + '\n'); };
os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);   // child processes inherit it on Windows
for (const f of ['DONE', 'FAILED', 'STOP']) fs.rmSync(R(f), { force: true });

// a frozen copy of what the steps use
if (!fs.existsSync(R('tools', 'train', 'train.cjs'))) {
  fs.cpSync(path.join(root, 'build'), R('build'), { recursive: true });
  fs.mkdirSync(R('tools', 'train'), { recursive: true });
  for (const f of fs.readdirSync(__dirname).filter(f => /\.(cjs|py|sh)$/.test(f) && f !== 'train.cjs')) fs.copyFileSync(path.join(__dirname, f), R('tools', 'train', f));
  fs.cpSync(path.join(root, 'tests', 'gnubg'), R('tests', 'gnubg'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'train.cjs'), R('tools', 'train', 'train.cjs'));   // last: marks the copy as complete
}
const SHIPPED = R('build', 'weights.b64');

// runs a script of the frozen copy; its output goes to a file that only gets its final name when it succeeded
function step(name, script, a, env) {
  const f = R(name + '.txt'); if (fs.existsSync(f)) return Promise.resolve(false);
  if (fs.existsSync(R('STOP'))) return Promise.reject(new Error('stopped: STOP file found'));
  const s0 = Date.now(), out = fs.openSync(f + '.part', 'w');
  return new Promise((res, rej) => {
    const p = spawn(process.execPath, ['--max-old-space-size=6000', R(script), ...a.map(String)], { cwd: run, env: Object.assign({}, process.env, env), stdio: ['ignore', out, out], windowsHide: true });
    p.on('error', rej);
    p.on('close', code => {
      fs.closeSync(out);
      if (code) return rej(new Error(`${name} failed (exit ${code}): ${fs.readFileSync(f + '.part', 'utf8').trim().split('\n').slice(-4).join(' | ')}`));
      fs.renameSync(f + '.part', f); log(`${name}: done in ${Math.round((Date.now() - s0) / 1000)} s`); res(true);
    });
  });
}
// at most n steps at the same time; one failing doesn't stop the others
async function pool(n, jobs) {
  const errs = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < jobs.length) { const j = jobs[i++]; try { await j(); } catch (e) { errs.push(e.message); log(e.message); } } }));
  if (errs.length) throw new Error(errs.join(' ;; '));
}
const count = f => Object.keys(JSON.parse(fs.readFileSync(f, 'utf8'))).length;

(async () => {
  log(`start: ${SHARDS} new sets, sizes ${SIZES.join(', ')}, ${EPOCHS} epochs`);
  // 1. positions and labels
  const sets = base.slice();
  for (let k = 1; k <= SHARDS; k++) {
    const pf = R(`s${k}`);
    await step(`make_${k}`, 'tools/train/make_data.cjs', [pf, GAMES, PRIMES, 50021 * (FIRST + k - 1) + 17]);
    const n = count(`${pf}_contact.json`);
    for (let t = 1; ; t++) {   // a gnubg process that dies leaves positions unlabelled: go over them again
      await step(`label_${k}_${t}`, 'tools/train/label.cjs', [`${pf}_contact.json`, `${pf}_contact_2ply.json`, 2]);
      const got = fs.existsSync(`${pf}_contact_2ply.json`) ? count(`${pf}_contact_2ply.json`) : 0;
      if (got >= n * 0.995) { log(`set ${k}: ${got} of ${n} labelled`); break; }
      if (t >= 4) throw new Error(`set ${k}: only ${got} of ${n} labelled after ${t} rounds`);
    }
    sets.push(pf);
  }
  // 2. networks, three at a time (each is one process)
  await pool(3, SIZES.map(h => () => step(`train_${h}`, 'tools/train/train.cjs',
    [sets.join(','), R(`w${h}.b64`), '--features', `--hidden=${parseInt(h)}`, `--init=${/f$/.test(h) ? 'fresh' : 'split'}`, `--epochs=${EPOCHS}`, '--lr=2e-3', '--cosine', `--val-last=${base.length}`, `--from=${SHIPPED}`])));
  // 3. scores against gnubg, the shipped network included
  const nets = [['shipped', SHIPPED], ...SIZES.map(h => [`w${h}`, R(`w${h}.b64`)])], G = 'tests/gnubg/';
  const evals = [
    ['play', G + 'eval_variants.cjs', ['midgame,midgame_s101,prime,prime_s101,bearoff_contact,bearoff_contact_s101,race,race_s101', 'hard,perfect,coach']],
    ['rollout', G + 'eval_variants.cjs', ['prime,prime_s101,gammon_win,gammon_win_s101,gammon_save,gammon_save_s101', 'hard,perfect', '--rollout']],
    ['cube', G + 'eval_cube.cjs', ['contact,contact_s101,contact_s202,race,race_s101,race_s202']],
    ['cube1', G + 'eval_cube.cjs', ['contact,contact_s101,contact_s202', '--depth=1']]];
  await pool(4, nets.flatMap(([n, w]) => evals.map(([e, s, a]) => () => step(`eval_${n}_${e}`, s, a, { BG_WEIGHTS: w }))));
  // 4. matches against the shipped network, other dice in every process
  await pool(6, SIZES.flatMap(h => [0, 1, 2, 3, 4, 5].map(k => () => step(`match_${h}_${k}`, 'tools/train/match.cjs', [R(`w${h}.b64`), SHIPPED, PAIRS, 'hard', 1 + 1000003 * k]))));
  // summary
  let s = `Networks against the shipped one, Hard, cubeless points per game:\n`;
  for (const h of SIZES) {
    const r = [0, 1, 2, 3, 4, 5].map(k => /.*A ([+-][\d.]+) points per game \+- ([\d.]+)/.exec(fs.readFileSync(R(`match_${h}_${k}.txt`), 'utf8').trim().split('\n').pop())).map(m => [+m[1], +m[2]]);
    s += `  ${h} hidden: ${(r.reduce((a, x) => a + x[0], 0) / 6).toFixed(4)} +- ${(Math.sqrt(r.reduce((a, x) => a + x[1] ** 2, 0)) / 6).toFixed(4)} (${12 * PAIRS} games)\n`;
  }
  for (const h of SIZES) s += `\ntraining ${h}: ${fs.readFileSync(R(`train_${h}.txt`), 'utf8').trim().split('\n').filter(l => /samples|start:/.test(l)).join(' | ')}\n  ${fs.readFileSync(R(`train_${h}.txt`), 'utf8').trim().split('\n').slice(-2)[0]}\n`;
  for (const [e] of evals) for (const [n] of nets) s += `\n== ${n}, ${e}\n${fs.readFileSync(R(`eval_${n}_${e}.txt`), 'utf8').split('\n').filter(l => l.trim()).join('\n')}\n`;
  fs.writeFileSync(R('summary.txt'), s);
  log(`all done in ${((Date.now() - t0) / 3600e3).toFixed(1)} h`); fs.writeFileSync(R('DONE'), '');
})().catch(e => { log(`FAILED: ${e.message}`); fs.writeFileSync(R('FAILED'), e.message); process.exitCode = 1; });
