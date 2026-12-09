// Scores the engine's cube decisions against GNU Backgammon's (cube_oracle_<set>.json from score_cube.py), without
// running gnubg. The coach and Perfect look two rolls ahead (evalBeforeRoll depth 2, then cubeAnalysis, with the
// bear-off database); Hard looks one roll ahead (--depth=1).
//
// Run: node tools/build.mjs && node tests/gnubg/eval_cube.cjs <set,...> [--ply=2] [--depth=2] [--list] [name:{"opt":value} ...]
//   set:      cube_<set>.json, e.g. contact, race, contact_s101
//   --ply:    which gnubg verdict to judge by (1, 2 or 3; default 2)
//   --depth:  how far the engine looks ahead for its cube decision (1 = Hard, 2 = Perfect and the coach; default 2)
//   --list:   print the costly mistakes
//   name:{}:  extra engine variants, options passed to the engine through setOpts
// Doubling: the error is the equity the roller gives up against gnubg's best of No double and Double (with the
// opponent answering correctly). Taking: the taker's answer to a double in every position (so a variant that doubles
// less is not scored on fewer take decisions); the error is what the taker gives up. Error rate = average error x 500, as in the other gnubg checks.
const fs = require('fs'), path = require('path');
const V = require('./variants.cjs'), E = V.E;

const args = process.argv.slice(2);
const sets = (args[0] || '').split(',').filter(Boolean);
const ply = (args.find(a => a.startsWith('--ply=')) || '--ply=2').slice(6);
const list = args.includes('--list');
const depth = +(args.find(a => a.startsWith('--depth=')) || '--depth=2').slice(8);
const variants = [['engine', {}]];
for (const a of args.slice(1)) { const m = a.match(/^([\w.-]+):(\{.*\})$/); if (m) variants.push([m[1], JSON.parse(m[2])]); }

function engineCube(t) {
  const P = Int8Array.from(t.P), myAway = t.len - t.score[0], oppAway = t.len - t.score[1];
  const ctx = { myAway, oppAway, cube: t.cube, pc: myAway === 1 || oppAway === 1, centered: t.owner === -1, race: E.raceKind(P) };
  E.setExact(true);
  try { const ca = E.cubeAnalysis(E.evalBeforeRoll(P, ctx, depth), ctx); return { double: ca.action === 'double', take: ca.shouldTake, ca }; }
  finally { E.setExact(false); }
}
const act = (nd, dEq) => dEq > nd ? 'double' : 'no double';

for (const set of sets) {
  const T = JSON.parse(fs.readFileSync(path.join(__dirname, `cube_${set}.json`), 'utf8'));
  const O = JSON.parse(fs.readFileSync(path.join(__dirname, `cube_oracle_${set}.json`), 'utf8'));
  // how stable gnubg's own verdicts are between plies
  const agree = (a, b) => T.filter((t, i) => {
    const [n1, t1, p1] = O[i][a], [n2, t2, p2] = O[i][b];
    return act(n1, Math.min(t1, p1)) === act(n2, Math.min(t2, p2)) && (t1 <= p1) === (t2 <= p2);
  }).length;
  console.log(`\n${set}: ${T.length} positions, engine looks ${depth} roll${depth > 1 ? 's' : ''} ahead, judged by gnubg ${ply}-ply` +
    `   (gnubg's own double+take verdicts agree: 1 vs 2 ply ${agree('1', '2')}/${T.length}, 2 vs 3 ply ${agree('2', '3')}/${T.length})`);
  const truth = T.map((t, i) => {
    const [nd, dt, dp] = O[i][ply], dEq = Math.min(dt, dp);
    return { nd, dt, dp, dEq, best: Math.max(nd, dEq), double: dEq > nd, take: dt <= dp };
  });
  for (const [name, opts] of variants) {
    const old = E.getOpts(); E.setOpts(opts);
    let dSum = 0, dWrong = 0, dBig = 0, missed = 0, early = 0, tooGood = 0, tSum = 0, tN = 0, tWrong = 0, tBig = 0, badTake = 0, badPass = 0;
    const bad = [];
    T.forEach((t, i) => {
      const g = truth[i], e = engineCube(t);
      const dErr = g.best - (e.double ? g.dEq : g.nd);
      dSum += dErr;
      if (dErr > 1e-4) {
        dWrong++; if (dErr > 0.08) dBig++;
        if (!e.double) missed++; else if (g.take) early++; else tooGood++;
        if (dErr > 0.04) bad.push([dErr, i, `${e.double ? 'doubled' : 'no double'}, gnubg: ${g.double ? 'double' : 'no double'}`, e, g, t]);
      }
      {
        const tErr = e.take ? Math.max(0, g.dt - g.dp) : Math.max(0, g.dp - g.dt);
        tN++; tSum += tErr;
        if (tErr > 1e-4) {
          tWrong++; if (tErr > 0.08) tBig++; if (e.take) badTake++; else badPass++;
          if (tErr > 0.04) bad.push([tErr, i, `${e.take ? 'take' : 'pass'}, gnubg: ${g.take ? 'take' : 'pass'}`, e, g, t]);
        }
      }
    });
    E.setOpts(old);
    console.log(`  ${name.padEnd(10)} double: wrong ${String(dWrong).padStart(3)}/${T.length} (missed ${missed}, too early ${early}, ` +
      `too good ${tooGood}), error rate ${(dSum / T.length * 500).toFixed(1)}, blunders ${dBig}`);
    console.log(`  ${''.padEnd(10)} take:   wrong ${String(tWrong).padStart(3)}/${tN} (wrong takes ${badTake}, wrong passes ${badPass}), ` +
      `error rate ${(tSum / Math.max(1, tN) * 500).toFixed(1)}, blunders ${tBig}`);
    if (list) for (const [err, i, what, e, g, t] of bad.sort((a, b) => b[0] - a[0]).slice(0, 12))
      console.log(`    #${i} loss ${err.toFixed(3)}: ${what}. ${t.len}-pt ${t.score.join('-')}, cube ${t.cube}${t.owner === 1 ? ' owned' : ''}` +
        `   engine win ${(e.ca.pD * 100).toFixed(0)}% take point ${(e.ca.tp * 100).toFixed(0)}% (${e.ca.reason})` +
        `   gnubg ND ${g.nd.toFixed(3)} DT ${g.dt.toFixed(3)} DP ${g.dp.toFixed(3)}`);
  }
}
