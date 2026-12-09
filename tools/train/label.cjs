// Labels positions with GNU Backgammon (tools/train/label.py) in parallel gnubg processes.
// Run: node tools/train/label.cjs <positions.json> <labels.json> [ply=2]
//   positions.json: [[52 ints], ...] (positions right after a play); labels.json gets {index: [5 probabilities]}.
//   Labels already in labels.json are kept, so an interrupted run can be resumed. Env BG_PROCS (default 7).
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');
const [inF, outF, plyArg] = process.argv.slice(2);
const PLY = +(plyArg || 2), PROCS = +(process.env.BG_PROCS || 7), CHUNK = +(process.env.BG_CHUNK || 4000);
const pos = JSON.parse(fs.readFileSync(inF, 'utf8'));
const done = fs.existsSync(outF) ? JSON.parse(fs.readFileSync(outF, 'utf8')) : {};
const todo = pos.map((_, i) => i).filter(i => !done[i]);
console.log(`${pos.length} positions, ${todo.length} to label at ${PLY}-ply with ${PROCS} gnubg processes`);
const cli = [path.join(process.env.LOCALAPPDATA || '', 'gnubg', 'gnubg-cli.exe'), 'C:\Program Files\gnubg\gnubg-cli.exe',
  'C:\Program Files (x86)\gnubg\gnubg-cli.exe'].find(f => fs.existsSync(f));
if (!cli) throw new Error('gnubg-cli.exe not found');
const work = path.join(os.tmpdir(), 'bgcoach-label');
if (/[^\x20-\x7e]/.test(work)) throw new Error(`temp folder ${work} has non-ASCII characters`);
const t0 = Date.now();
(async () => {
  for (let c = 0; c < todo.length; c += CHUNK * PROCS) {
    const batch = todo.slice(c, c + CHUNK * PROCS);
    fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
    fs.copyFileSync(path.join(__dirname, 'label.py'), path.join(work, 'label.py'));
    fs.writeFileSync(path.join(work, 'label_jobs.json'), JSON.stringify(batch.map(i => pos[i])));
    await Promise.all(Array.from({ length: PROCS }, (_, k) => {
      const wrapper = path.join(work, `run_${k}.py`), p = path.join(work, 'label.py');
      fs.writeFileSync(wrapper, [`import os`, `os.environ['BG_SHARD'] = '${k}/${PROCS}'`, `os.environ['BG_PLY'] = '${PLY}'`,
        `p = r'${p}'`, `exec(compile(open(p).read(), p, 'exec'), {'__file__': p, '__name__': '__main__'})`].join('\n'));
      return new Promise(res => {
        const pr = spawn(cli, ['-t', '-q', '-p', wrapper], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = ''; pr.stdout.on('data', d => out += d); pr.stderr.on('data', d => out += d);
        pr.on('close', code => { if (code || /Traceback/.test(out)) console.log(`  process ${k} failed: ${out.split('\n').slice(-3).join(' ')}`); res(); });
      });
    }));
    let got = 0;
    for (let k = 0; k < PROCS; k++) {
      const f = path.join(work, `label_res_${k}.json`); if (!fs.existsSync(f)) continue;
      for (const [j, v] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) { done[batch[+j]] = v; got++; }
    }
    fs.writeFileSync(outF, JSON.stringify(done));
    const n = Object.keys(done).length, s = (Date.now() - t0) / 1000;
    console.log(`  ${n}/${pos.length} labelled (${got} this round), ${Math.round(s)} s`);
  }
})();
