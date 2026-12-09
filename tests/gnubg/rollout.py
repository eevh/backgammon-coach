"""Rollouts inside GNU Backgammon's Python, as a referee where gnubg's own n-ply evaluations swing too much (gammon
decisions in races, prime and blitz positions). Handles contact: hits send checkers to the bar (index 25).

Both sides play gnubg's best 0-ply move (findbestmove, as in gnubg's standard rollouts). A game stops early once
gammons are settled (both sides have a checker off) or both sides are bearing off; gnubg's 0-ply race / bear-off
evaluation, which is reliable for those, supplies the rest (truncation). All plays of one position get the same dice
sequences, so differences between them are measured much more precisely than their absolute values.

Input  rollout_jobs_<name>.json: [{"id": ..., "Q": position after the play (52 ints, opponent on roll), "seed": n}]
Output rollout_res_<name>_<shard>.json: {id: [equity, std error, P(win), P(win gammon), P(lose gammon), trials]}
for the side that just played, cubeless money. Run through tests/gnubg/rollouts.cjs, which makes the jobs, starts
several gnubg processes and collects the results.

Environment: BG_JOBS=<name>, BG_SHARD=<k>/<K> (this process does jobs k, k+K, ...), BG_TRIALS (default 1296),
BG_PLIES (search depth of the play, default 0), BG_MAXJOBS (stop after this many rollouts, default 15: gnubg's Python
interface leaks memory and a process dies after about 30 rollouts, so rollouts.cjs starts fresh processes in rounds).
"""
import gnubg, json, os, random, time  # noqa

HERE = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.path.join(os.getcwd(), 'tests', 'gnubg')
CI = gnubg.cubeinfo(1, -1, 0, 0, (0, 0), 0, 0)
EC0 = gnubg.evalcontext(0, 0, 0, 1, 0.0)
PLIES = int(os.environ.get('BG_PLIES', '0'))       # search depth of the rollout play (0 = gnubg's standard rollouts)
ECP = gnubg.evalcontext(0, PLIES, 0, 1, 0.0)


def home(s):
    return not any(s[7:26])


def apply(s, o, mv):
    """apply gnubg's move tuple (from, to, from, to, ...; unused = 0; from 25 = bar, to <= 0 = off) to side s (own
    numbering: 0 = off, 25 = bar); a hit sends o's blot (o's point 25 - to) to o's bar. Returns (s, o)."""
    s = s[:]; o = o[:]
    for i in range(0, len(mv) - 1, 2):
        f, t = mv[i], mv[i + 1]
        if f == 0 and t == 0:
            break
        s[f] -= 1
        t = max(t, 0)
        s[t] += 1
        if 1 <= t <= 24 and o[25 - t] == 1:
            o[25 - t] = 0
            o[25] += 1
    return s, o


def tup(s):
    return tuple(s[1:26])   # gnubg: points 1..24, then the bar


def result_points(loser):
    if loser[0] > 0:
        return 1
    if any(loser[19:26]):   # still in the winner's home board or on the bar
        return 3
    return 2


def rollout(Q, seed, trials):
    """equity etc. for the side that just played Q; the other side is on roll"""
    me0 = list(Q[0:26]); op0 = list(Q[26:52])
    tot = tot2 = win = wg = lg = 0.0
    for t in range(trials):
        rng = random.Random(seed * 100003 + t)
        sides = [op0[:], me0[:]]      # sides[0] = opponent, on roll first; sides[1] = me
        turn = 0
        while True:
            s, o = sides[turn], sides[1 - turn]
            gnubg.command('set dice %d %d' % (rng.randint(1, 6), rng.randint(1, 6)))
            mv = gnubg.findbestmove((tup(o), tup(s)), CI, ECP)
            s, o = apply(s, o, mv); sides[turn] = s; sides[1 - turn] = o
            if s[0] == 15:
                pts = result_points(o)
                v, w = (pts, 1.0) if turn == 1 else (-pts, 0.0)
                g_w = 1.0 if turn == 1 and pts >= 2 else 0.0
                g_l = 1.0 if turn == 0 and pts >= 2 else 0.0
                break
            # truncate once gammons are settled (both sides have a checker off) or both sides are bearing off:
            # gnubg's race net / bear-off database is reliable for the rest
            if (s[0] > 0 and o[0] > 0) or (home(s) and home(o)):
                r = gnubg.evaluate((tup(s), tup(o)), CI, EC0)   # side o on roll
                if turn == 1:     # o = opponent on roll
                    v, w, g_w, g_l = -r[5], 1 - r[0], r[3], r[1]
                else:             # o = me on roll
                    v, w, g_w, g_l = r[5], r[0], r[1], r[3]
                break
            turn = 1 - turn
        tot += v; tot2 += v * v; win += w; wg += g_w; lg += g_l
    m = tot / trials
    se = max(tot2 / trials - m * m, 0) ** 0.5 / trials ** 0.5
    return [round(m, 5), round(se, 5), round(win / trials, 5), round(wg / trials, 5), round(lg / trials, 5), trials]


for c in ['set output output off', 'set display off', 'set jacoby off', 'new game', 'set turn 1']:
    gnubg.command(c)
name = os.environ.get('BG_JOBS', 'test')
k, K = map(int, os.environ.get('BG_SHARD', '0/1').split('/'))
trials = int(os.environ.get('BG_TRIALS', '1296'))
maxjobs = int(os.environ.get('BG_MAXJOBS', '15'))
jobs = json.load(open(os.path.join(HERE, f'rollout_jobs_{name}.json')))
outf = os.path.join(HERE, f'rollout_res_{name}_{k}.json')


def save():
    with open(outf, 'w') as f:      # closed at once: gnubg exits without flushing open files
        json.dump(res, f)


res = json.load(open(outf)) if os.path.exists(outf) else {}
t0 = time.time(); done = 0
for n, j in enumerate(jobs):
    if n % K != k or j['id'] in res:
        continue
    if done >= maxjobs:
        break
    res[j['id']] = rollout(j['Q'], j['seed'], trials)
    done += 1
    if done % 5 == 0:
        save()
save()
print(f'shard {k}/{K}: {done} rollouts of {trials} games in {time.time() - t0:.0f} s')
