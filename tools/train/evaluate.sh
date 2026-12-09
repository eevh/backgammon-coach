#!/bin/sh
# Scores a network on all gnubg test sets: checker play (2-ply oracle; race gammons by rollouts) and cube decisions.
# Run: sh tools/train/evaluate.sh [weights.b64]   (default: the shipped network)
W=${1:-build/weights.b64}
export BG_WEIGHTS="$W"
echo "== $W"
node tests/gnubg/eval_variants.cjs midgame,midgame_s101,prime,prime_s101,bearoff_contact,bearoff_contact_s101,race,race_s101 hard,perfect,coach | grep -v '^$'
node tests/gnubg/eval_variants.cjs prime,prime_s101 coach,perfect --rollout | grep -v '^$'
node tests/gnubg/eval_variants.cjs gammon_win,gammon_save hard,perfect --rollout | grep -v '^$'
node tests/gnubg/eval_variants.cjs midgame,prime,prime_s101 coach '--ctx={"myAway":1,"oppAway":5,"pc":true}' | grep -v '^$'
node tests/gnubg/eval_cube.cjs contact,contact_s101,contact_s202,race,race_s101,race_s202 | grep -v '^$'
node tests/gnubg/eval_cube.cjs contact,contact_s101,contact_s202 --depth=1 | grep -v '^$'
