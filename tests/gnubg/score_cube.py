"""GNU Backgammon's verdict on every cube decision in cube_<set>.json (make_cube_positions.cjs). Runs inside gnubg's
own Python (on Windows: run_windows.ps1 -Script score_cube.py). Writes cube_oracle_<set>.json:
[{"1": [no double, double/take, double/pass], "2": [...], "3": [...], "p": [win, win g, win bg, lose g, lose bg]} per
position]: cubeful equities for the player on roll at 1, 2 and 3 plies (normalised match equity, the coach's scale),
and gnubg's cubeless 2-ply probabilities for that player (to tell evaluation errors from cube-model errors).
eval_cube.cjs scores the engine against them.
Sets that already have an oracle file are skipped; BG_CAT=<set> picks one set.
"""
import gnubg, glob, json, os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.path.join(os.getcwd(), 'tests', 'gnubg')
PLIES = (1, 2, 3)
ECS = {n: gnubg.evalcontext(1, n, 0, 1, 0.0) for n in PLIES}
EC2 = gnubg.evalcontext(0, 2, 0, 1, 0.0)
CI0 = gnubg.cubeinfo(1, -1, 1, 0, (0, 0), 0, 0)


def verdict(t):
    P = t['P']
    # board tuple: (opponent, player on roll), each [points 1..24, bar] in its own numbering. In cubeinfo, index 1 is
    # the player on roll too: 'move' = 1, score = (opponent, roller), owner 1 = the roller.
    b = (tuple(P[27:51] + [P[51]]), tuple(P[1:25] + [P[25]]))
    sc = (t['score'][1], t['score'][0])
    ci = gnubg.cubeinfo(t['cube'], t['owner'], 1, t['len'], sc, 0, 0)
    out = {}
    for n in PLIES:
        r = gnubg.cfevaluate(b, ci, ECS[n])
        out[str(n)] = [round(r[1], 5), round(r[2], 5), round(r[3], 5)]
    out['p'] = [round(x, 5) for x in gnubg.evaluate(b, CI0, EC2)[:5]]
    return out


names = [os.environ['BG_CAT']] if os.environ.get('BG_CAT') else \
    sorted(os.path.basename(f)[5:-5] for f in glob.glob(os.path.join(HERE, 'cube_*.json')) if 'oracle' not in f)
for name in names:
    outf = os.path.join(HERE, f'cube_oracle_{name}.json')
    if os.path.exists(outf):
        print(f'{name}: already rated'); continue
    tests = json.load(open(os.path.join(HERE, f'cube_{name}.json')))
    t0 = time.time()
    res = [verdict(t) for t in tests]
    with open(outf, 'w') as f:   # closed at once: gnubg exits without flushing open files
        json.dump(res, f)
    print(f'{name}: {len(tests)} cube decisions rated in {time.time() - t0:.0f} s'); sys.stdout.flush()
