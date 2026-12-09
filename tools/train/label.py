"""Labels training positions with GNU Backgammon's cubeless probabilities. Runs inside gnubg's Python; started by
tools/train/label.cjs, which splits the work over several gnubg processes.

Input  label_jobs.json: [[52 ints], ...] positions right after a play (first half = the side that just played,
       second half = the side on roll), in the engine's numbering.
Output label_res_<k>.json: {index: [win, win gammon, win backgammon, lose gammon, lose backgammon]} for the side that
       just played, at BG_PLY plies (default 2).
Env:   BG_SHARD=<k>/<K> (this process labels positions k, k+K, ...), BG_PLY, BG_MAX (stop after this many, so the
       driver can restart processes before gnubg's Python interface runs out of memory).
"""
import gnubg, json, os, time

HERE = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.getcwd()
CI = gnubg.cubeinfo(1, -1, 0, 0, (0, 0), 0, 0)
PLY = int(os.environ.get('BG_PLY', '2'))
EC = gnubg.evalcontext(0, PLY, 0, 1, 0.0)
k, K = map(int, os.environ.get('BG_SHARD', '0/1').split('/'))
MAX = int(os.environ.get('BG_MAX', '100000000'))

jobs = json.load(open(os.path.join(HERE, 'label_jobs.json')))
outf = os.path.join(HERE, f'label_res_{k}.json')
res = json.load(open(outf)) if os.path.exists(outf) else {}


def save():
    with open(outf, 'w') as f:   # closed at once: gnubg exits without flushing open files
        json.dump(res, f)


t0 = time.time(); done = 0
for i, Q in enumerate(jobs):
    if i % K != k or str(i) in res:
        continue
    if done >= MAX:
        break
    b = (tuple(Q[1:25] + [Q[25]]), tuple(Q[27:51] + [Q[51]]))   # (side that just played, side on roll)
    r = gnubg.evaluate(b, CI, EC)                                 # for the side on roll
    res[str(i)] = [round(1 - r[0], 5), round(r[3], 5), round(r[4], 5), round(r[1], 5), round(r[2], 5)]
    done += 1
    if done % 500 == 0:
        save()
save()
print(f'shard {k}/{K}: {done} positions at {PLY}-ply in {time.time() - t0:.0f} s')
