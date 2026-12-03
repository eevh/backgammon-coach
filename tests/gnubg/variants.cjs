// Engine variants for the gnubg scoring scripts (eval_variants.cjs, rollouts.cjs). Needs a build (node tools/build.mjs).
//   stored-hard, stored-perfect: the picks saved by make_positions.cjs; hard, perfect: the current engine;
//   ad-hoc variants: add('name=level:{"opt":value}'), options read by the engine through setOpts/getOpts.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const E = require(path.join(root, 'build', 'engine.cjs'));
E.loadWeights(fs.readFileSync(path.join(root, 'build', 'weights.b64'), 'utf8'));
{ const it = E.buildBearoff(); let r; do { r = it.next(); } while (!r.done); }

const CTX = { myAway: 11, oppAway: 11, cube: 1, pc: false };   // same as make_positions.cjs
const rnd = () => 0.5;
const withOpts = (opts, level) => t => {
  const old = E.getOpts(); E.setOpts(opts);
  E.setExact(level === 'perfect');
  try { return E.chooseMove(Int8Array.from(t.P), t.dice[0], t.dice[1], CTX, level, rnd).key; } finally { E.setOpts(old); E.setExact(false); }
};
const VARIANTS = {
  'stored-hard': t => t.hard, 'stored-perfect': t => t.perfect,
  hard: withOpts({}, 'hard'), perfect: withOpts({}, 'perfect'),
};
function add(arg) {
  const m = arg.match(/^([\w.-]+)=(hard|perfect):(.*)$/);
  if (!m) return false;
  VARIANTS[m[1]] = withOpts(JSON.parse(m[3]), m[2]); return true;
}
function pick(name, t) {
  const f = VARIANTS[name]; if (!f) throw new Error(`unknown variant ${name}`);
  return f(t);
}
module.exports = { E, CTX, VARIANTS, add, pick };
