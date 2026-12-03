"""Scores Bert's choices against GNU Backgammon. Runs inside gnubg's own Python:

    gnubg -t -q -p tests/gnubg/score.py              (category from BG_CAT, default all files found)
    BG_CAT=bearoff_contact gnubg -t -q -p tests/gnubg/score.py

Needs positions_<category>.json from make_positions.cjs. Every play is rated by GNU Backgammon at 0-ply; the six
best plus Bert's picks are re-rated at 2-ply (cubeless money equity), and Bert's loss is measured against the best.
The error rate is the average loss x 500, the same scale the coach shows the player.
"""
import gnubg, json, os, glob

HERE = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else os.path.join(os.getcwd(), 'tests', 'gnubg')
CI = gnubg.cubeinfo(1, -1, 0, 0, (0, 0), 0, 0)
EC0 = gnubg.evalcontext(0, 0, 0, 1, 0.0)
EC2 = gnubg.evalcontext(0, 2, 0, 1, 0.0)


def board(Q):
    # gnubg's tuple is (player not on roll, player on roll), each [points 1..24, bar] in its own numbering.
    # Q is the position after my play, so Bert (Q[26..51]) is on roll.
    return (tuple(Q[1:25] + [Q[25]]), tuple(Q[27:51] + [Q[51]]))


def my_equity(Q, ec):
    return -gnubg.evaluate(board(Q), CI, ec)[5]


def score(cat):
    tests = json.load(open(os.path.join(HERE, f'positions_{cat}.json')))
    loss = {'hard': [], 'perfect': []}
    worst = []
    for t in tests:
        c = t['cands']
        e0 = [my_equity(x['Q'], EC0) for x in c]
        idx = set(sorted(range(len(c)), key=lambda i: -e0[i])[:6])
        picks = {lvl: next(i for i, x in enumerate(c) if x['key'] == t[lvl]) for lvl in loss}
        idx |= set(picks.values())
        e2 = {i: my_equity(c[i]['Q'], EC2) for i in idx}
        best = max(e2, key=e2.get)
        for lvl, i in picks.items():
            loss[lvl].append(e2[best] - e2[i])
        if e2[best] - e2[picks['perfect']] > 0.08:
            worst.append((round(e2[best] - e2[picks['perfect']], 3), '-'.join(map(str, t['dice'])), c[picks['perfect']]['move'], c[best]['move']))
    print(f'\n{cat}: {len(tests)} positions')
    for lvl, L in loss.items():
        n = len(L)
        print(f'  {lvl:8s} matched best {sum(1 for x in L if x < 1e-4)}/{n}   error rate {sum(L) / n * 500:5.1f}   '
              f'blunders (>0.08) {sum(1 for x in L if x > 0.08)}   worst {max(L):.3f}')
    for w in sorted(worst, reverse=True)[:4]:
        print(f'    perfect blunder {w[0]}: rolled {w[1]}, played {w[2]}, best {w[3]}')


cats = [os.environ['BG_CAT']] if os.environ.get('BG_CAT') else \
    sorted(os.path.basename(f)[10:-5] for f in glob.glob(os.path.join(HERE, 'positions_*.json')))
for c in cats:
    score(c)
