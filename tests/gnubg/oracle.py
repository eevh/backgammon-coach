"""Rates EVERY play of every test position with GNU Backgammon at 2-ply and saves it, so engine variants can be scored
in Node without gnubg (tests/gnubg/eval_variants.cjs). Runs inside gnubg's own Python, like score.py:

    gnubg -t -q -p tests/gnubg/oracle.py              (all positions_*.json without an oracle_*.json yet)
    BG_CAT=gammon_save_s101 gnubg -t -q -p tests/gnubg/oracle.py
    (on Windows: tests\\gnubg\\run_windows.ps1 -Script oracle.py)

Writes oracle_<name>.json: for each position, for each play (same order as cands) the mover's cubeless money
equity and probabilities [win, win gammon, win backgammon, lose gammon, lose backgammon] at 2-ply.
"""
import gnubg, json, os, glob

HERE = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.path.join(os.getcwd(), 'tests', 'gnubg')
CI = gnubg.cubeinfo(1, -1, 0, 0, (0, 0), 0, 0)
EC2 = gnubg.evalcontext(0, 2, 0, 1, 0.0)


def board(Q):
    # same as score.py: Q is the position after my play, so Bert (Q[26..51]) is on roll
    return (tuple(Q[1:25] + [Q[25]]), tuple(Q[27:51] + [Q[51]]))


def rate(Q):
    r = gnubg.evaluate(board(Q), CI, EC2)   # probabilities and equity for the side on roll (Bert)
    return [round(-r[5], 5), [round(1 - r[0], 5), round(r[3], 5), round(r[4], 5), round(r[1], 5), round(r[2], 5)]]


def run(name):
    tests = json.load(open(os.path.join(HERE, f'positions_{name}.json')))
    out = [[rate(c['Q']) for c in t['cands']] for t in tests]
    with open(os.path.join(HERE, f'oracle_{name}.json'), 'w') as f:   # closed at once: gnubg exits without flushing
        json.dump(out, f)
    print(f'{name}: {len(tests)} positions, {sum(len(x) for x in out)} plays rated at 2-ply')


names = [os.environ['BG_CAT']] if os.environ.get('BG_CAT') else \
    sorted(os.path.basename(f)[10:-5] for f in glob.glob(os.path.join(HERE, 'positions_*.json'))
           if not os.path.exists(os.path.join(HERE, 'oracle_' + os.path.basename(f)[10:])))
for n in names:
    run(n)
