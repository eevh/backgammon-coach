// Engine variants for the gnubg scoring scripts (eval_variants.cjs, rollouts.cjs). Needs a build (node tools/build.mjs).
//   stored-hard, stored-perfect: the picks saved by make_positions.cjs; hard, perfect: the current engine; coach: the
//   play the coach calls best; perfect-money, coach-money: the same, ignoring the match score; gnubg: gnubg's 2-ply best;
//   ad-hoc variants: add('name=level:{"opt":value}'), options read by the engine through setOpts/getOpts.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const E = require(path.join(root, 'build', 'engine.cjs'));
// BG_WEIGHTS=<file.b64>: score another network (e.g. one trained by tools/train/train.cjs) instead of the shipped one
E.loadWeights(fs.readFileSync(process.env.BG_WEIGHTS || path.join(root, 'build', 'weights.b64'), 'utf8'));
{ const it = E.buildBearoff(); let r; do { r = it.next(); } while (!r.done); }

const CTX = { myAway: 11, oppAway: 11, cube: 1, pc: false };   // same as make_positions.cjs; eval_variants --ctx changes it
const MONEY = { myAway: 11, oppAway: 11, cube: 1, pc: false };
const rnd = () => 0.5;
const withOpts = (opts, level, ctx) => t => {
  const old = E.getOpts(); E.setOpts(opts);
  E.setExact(level === 'perfect');
  try { return E.chooseMove(Int8Array.from(t.P), t.dice[0], t.dice[1], ctx || CTX, level, rnd).key; } finally { E.setOpts(old); E.setExact(false); }
};
const coachPick = ctx => t => {
  E.setExact(true);
  try { const an = E.analyzePlay(Int8Array.from(t.P), t.dice[0], t.dice[1], ctx || CTX, null); return an.forced ? t.cands[0].key : an.best.key; } finally { E.setExact(false); }
};
const VARIANTS = {
  'stored-hard': t => t.hard, 'stored-perfect': t => t.perfect,
  hard: withOpts({}, 'hard'), perfect: withOpts({}, 'perfect'),
  // the play the coach calls best (analyzePlay: 2-ply over the top six), what the player is measured against
  coach: coachPick(),
  // score-blind: the same choices made as if for money (11-away, 0-0), whatever --ctx says
  'perfect-money': withOpts({}, 'perfect', MONEY), 'coach-money': coachPick(MONEY),
  // GNU Backgammon's own best play by its 2-ply rating (t.gnubg2, set by the scripts that load the oracle)
  gnubg: t => t.gnubg2,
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
