// Adds race plays from gnubg-style position files to a training set's race positions (which train.cjs labels with the
// starting network, so the network keeps its race judgement there). Self-play rarely reaches races where one side is
// still saving a gammon; without these, retraining moved the network's gammon-loss estimate there by 0.04 and
// gammon_save play got worse. Positions that also appear in a test set (tests/gnubg/positions_*.json) are left out.
// Make the position files with seeds the tests don't use, then move them out of tests/gnubg, e.g.:
//   for s in 1001 1002 1003 1004 1005 1006 1007 1008; do node tests/gnubg/make_positions.cjs gammon_save 150 $s; done
//   (same for gammon_win), mv tests/gnubg/positions_gammon_*_s100?.json tools/train/data/
// Run: node tools/build.mjs && node tools/train/add_races.cjs <in prefix> <out prefix> <positions.json ...>
//   copies <in>_contact.json and <in>_contact_2ply.json to <out>_..., writes <out>_race.json
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const E = require(path.join(root, 'build', 'engine.cjs'));
const [inP, outP, ...files] = process.argv.slice(2);
const G = path.join(root, 'tests', 'gnubg');
const test = new Set();
for (const f of fs.readdirSync(G).filter(f => /^positions_.*\.json$/.test(f)))
  for (const t of JSON.parse(fs.readFileSync(path.join(G, f), 'utf8'))) test.add(t.P.join(','));
const race = JSON.parse(fs.readFileSync(`${inP}_race.json`, 'utf8'));
const seen = new Set(race.map(P => P.join(','))), add = [];
let used = 0, skipped = 0;
for (const f of files) for (const t of JSON.parse(fs.readFileSync(f, 'utf8'))) {
  if (test.has(t.P.join(','))) { skipped++; continue; }
  used++;
  for (const c of t.cands) { const k = c.Q.join(','); if (!seen.has(k) && !E.contact(Int8Array.from(c.Q))) { seen.add(k); add.push(c.Q); } }
}
fs.writeFileSync(`${outP}_race.json`, JSON.stringify(race.concat(add)));
for (const s of ['_contact.json', '_contact_2ply.json']) fs.copyFileSync(inP + s, outP + s);
console.log(`${used} positions (${skipped} also in a test set, left out): ${add.length} race plays added to ${race.length}`);
