# Backgammon Coach

A browser backgammon game whose purpose is to make the human player better. You play the computer
(until 10 December 2026 called Bert), at four levels (Beginner, Intermediate, Advanced, Expert). A coach rates every checker play and cube decision,
stops the game on blunders and explains what went wrong and why. Matches go to 5 points by default, with the
doubling cube and the Crawford rule. Everything runs locally in the browser: no server, no external API calls.

The owner (Evert) writes in Dutch but the game's interface is in English. Keep UI text in English unless asked.

## Where things are

```
src/template.html          page skeleton and markup, with <!--#include FILE--> markers for the parts below
src/fonts.css              @font-face rules for the two fonts (url(fonts/...) inlined as data: URLs by the build)
src/fonts/                 Atkinson Hyperlegible 400/700/italic, Bricolage Grotesque (variable 500-700): Latin
                           subset .woff2 from Google Fonts, with their SIL Open Font License texts
src/styles.css             all styles
src/engine.js              engine (inlined as <script id="bgEngineSrc">), also loaded by Node tests
src/weights.b64            trained network weights, base64 (inlined as the string window.BG_WEIGHTS)
src/ui.js                  interface
tools/build.mjs            builds build/backgammon.html (the game, one file) + build/engine.cjs, build/weights.b64
tools/extract.mjs          same as build.mjs; kept so older commands still work
tools/train/               retrains the network on GNU Backgammon labels and scores the result (see Architecture)
tests/build/               checks that every part and font is inlined unchanged and nothing external is referenced
tests/engine/              Node checks: move generation, bear-off database, self-play at every level
tests/browser/             Playwright play-through on desktop, phone portrait and phone landscape
tests/gnubg/               scores the computer's choices against GNU Backgammon: 2-ply ratings and rollouts (needs gnubg installed;
                           run_windows.ps1 on Windows)
.github/workflows/pages.yml publishes the game on GitHub Pages (see Publishing)
```

The single self-contained HTML file `build/backgammon.html` is the deliverable: it is what gets published and
shared. Build it with `node tools/build.mjs` (or `npm run build`); `build/` is not in git. Edit the files in `src/`,
never the built file. `src/template.html` is not the game: opened directly it shows unstyled markup.

Build rules: each `<!--#include FILE-->` marker is replaced by that file's text minus one trailing newline; the
build refuses a part that contains `</script>` or `</style>` (it would end its tag early) or weights that are not
plain base64. In `.css` parts, `url(fonts/NAME.woff2)` (also .woff, .png, .svg) becomes a data: URL.

The built page makes no network requests at all (the fonts are embedded since 3 December 2026, so no visitor data
goes to Google; this matters for GDPR when hosting it). Don't add CDN links, web fonts or analytics that load from
elsewhere; the build checks and the play-through fail on any external reference or request. Characters outside the
Latin subset (such as ★ ✓ ≈) fall back to system fonts, as they did with Google Fonts.
The favicon (the brand's two checkers, white and red, overlapping diagonally) is an SVG `data:` URL in the
`<link rel="icon">` in `src/template.html`; the build check allows that one `<link>` and no other.

Keep the `<script id="bgEngineSrc">` element in `src/template.html`: the background worker is built from
its text (see below). The split on 3 December 2026 was checked byte-identical to the original single file.

## Publishing

`.github/workflows/pages.yml` publishes the game on GitHub Pages. On every push to `main` (or by hand from the
Actions tab) it runs `npm test`, then serves `build/backgammon.html` as `index.html`. One-time setup on github.com:
create the repository (Pages is free for public repositories), push `main`, then go to Settings > Pages > Source and
choose "GitHub Actions". The game is then at `https://<user>.github.io/<repo>/`. The browser play-through does not
run there; run it locally before pushing. Keep the address once players use it: saved progress is stored per web
address (see Known weaknesses).

## How to test

Run these after every change, and add tests for new behaviour.

```
npm test                                                         # ~1 s: builds, then build checks + engine checks
pip install playwright && python -m playwright install chromium  # once
python tests/browser/playthrough.py                              # ~3 min; builds, plays build/backgammon.html; fails on
                                                                 # any page error, external request, missing font, layout overflow or page scrolling
```

Strength checks against GNU Backgammon (`brew install gnubg`, `apt install gnubg`, or gnubg.org on Windows):

```
node tools/build.mjs
node tests/gnubg/make_positions.cjs <category> 40      # bearoff, race, bearoff_contact, gammon_save, gammon_win, midgame
gnubg -t -q -p tests/gnubg/score.py                    # or BG_CAT=<category> gnubg -t -q -p tests/gnubg/score.py
```

On Windows (`winget install --id GNU.gnubg -e`) use the runner instead. The Windows build garbles non-ASCII paths
(this folder has "Privé" in it) and starts scripts in its own install folder without `__file__`, so the runner copies
the files to an ASCII temp folder and starts `score.py` from there:

```
powershell -ExecutionPolicy Bypass -File tests\gnubg\run_windows.ps1 -Generate          # make 40 per category, score all
powershell -ExecutionPolicy Bypass -File tests\gnubg\run_windows.ps1 -Category race     # score existing positions
```

Baseline from 29 December 2026, with the 160-unit network (see Architecture). Error rate = average equity loss x 500,
lower is better; "matched" = chose GNU Backgammon's 2-ply best play. Seed 7 sets have 40 positions (prime 60), s101 sets
150 (prime 60, bearoff_contact 100: the seed repeats after that many). The 80-unit network of 9 December on the same
positions in brackets (error rate only):

| Category | Hard: matched / error rate | Perfect: matched / error rate |
|---|---|---|
| bearoff (no contact) | 38/40 / 0.3 (0.3) | 40/40 / 0.0 (0.0) |
| race | 19/40 / 4.0 (4.0) | 19/40 / 3.8 (3.8) |
| race_s101 | 68/150 / 6.5 (5.8) | 71/150 / 7.1 (7.1) |
| midgame (contact) | 29/40 / 2.8 (5.2) | 29/40 / 2.4 (2.7) |
| midgame_s101 | 123/150 / 3.5 (5.6) | 131/150 / 1.0 (2.4) |
| prime | 36/60 / 6.3 (8.9) | 46/60 / 2.5 (4.3) |
| prime_s101 | 46/60 / 3.6 (10.6) | 52/60 / 1.5 (6.9) |
| bearoff_contact | 37/40 / 0.1 (0.1) | 37/40 / 0.1 (0.1) |
| bearoff_contact_s101 | 93/100 / 0.3 (0.7) | 94/100 / 0.3 (0.8) |
| bearoff_contact_s202 | 95/100 / 0.2 (0.7) | 95/100 / 0.2 (0.7) |
| gammon_win (race) | 16/40 / 17.0 (19.5) | 13/40 / 12.2 (15.6) |
| gammon_save (race) | 12/40 / 57.3 (55.1) | 10/40 / 58.2 (67.7) |

Head to head (`tools/train/match.cjs`, Hard against Hard, cubeless money, 48,000 games in pairs with the same dice) the
160-unit network wins +0.080 +- 0.006 points per game against the 80-unit one, which won +0.046 +- 0.010 against the
original (16,000 games). `sh tools/train/evaluate.sh [weights.b64]` runs the checks below for a network (all sets,
rollout scoring, 4-0 score, cube) in a few minutes; `BG_WEIGHTS=<file.b64>` makes the scoring scripts use another network.

Don't call an engine change an improvement unless these numbers (on the same seeds, or more positions) improve.

**Gammon races need rollouts, not 2-ply.** GNU Backgammon's n-ply ratings of race positions with a gammon at stake
swing wildly between plies (one play's gammon loss: 0.90 at 0-ply, 0.42 at 2-ply, 0.88 at 3-ply), so the two
gammon rows above mostly measure gnubg's noise. Judged by rollouts (324 games per play, same dice for every play of a
position, gnubg 0-ply play; 1-ply play gives the same verdicts within about 2 points), the same positions score (160-unit
network, 80-unit one in brackets, 29 December 2026; a few picks were not rolled out, hence /146):

| Category (rollout referee) | Hard: matched / error rate | Perfect: matched / error rate |
|---|---|---|
| gammon_win | 21/40 / 6.1 (4.9) | 20/40 / 6.9 (6.2) |
| gammon_win_s101 | 94/148 / 3.1 (3.9) | 81/146 / 4.4 (3.5) |
| gammon_save | 21/40 / 4.3 (5.0) | 23/40 / 3.2 (3.4) |
| gammon_save_s101 | 85/150 / 6.6 (5.1) | 87/150 / 4.1 (4.5) |
| prime (47 rolled-out positions) | 24/44 / 13.5 (14.7) | 31/45 / 7.6 (7.8) |
| prime_s101 (44 rolled-out positions) | 31/43 / 8.5 (12.8) | 34/43 / 8.4 (11.9) |

Compared position by position, the gammon races did not change: 160 minus 80 units is +0.4 +- 0.4 for Hard and about +0.2
+- 0.5 for Perfect over all four sets.

Rollout noise is about 2 points of error rate on 40 positions, so confirm any gain on a second seed (e.g. `_s101`, 150
positions); a variant tuned on seed 7 alone has fooled us before. Tools (Windows; the scripts find gnubg-cli.exe):

```
node tests/gnubg/make_positions.cjs <category> 150 101          # extra seed -> positions_<category>_s101.json
powershell -ExecutionPolicy Bypass -File tests\gnubg\run_windows.ps1 -Script oracle.py   # gnubg 2-ply rating of every play
node tests/gnubg/eval_variants.cjs <set,...> hard,perfect        # score against that 2-ply rating, in seconds
node tests/gnubg/rollouts.cjs <set> [N] [variants]              # roll out the plays that matter (~30 min per 40 positions)
BG_PICKS_ONLY=all node tests/gnubg/rollouts.cjs <set> 999 hard,perfect,coach   # only the plays a new network picks (do this before comparing)
node tests/gnubg/eval_variants.cjs <set,...> hard,perfect --rollout   # score against the rollouts
```

Variants also include `coach` (the play the coach calls best), `gnubg` (gnubg's 2-ply best) and `perfect-money` /
`coach-money` (ignoring the score). `eval_variants.cjs ... --ctx='{"myAway":1,"oppAway":5,"pc":true}'` chooses and judges
at a match score (by match winning chances from gnubg's probabilities). With the 80-unit network, at 4-0 in a 5-point match (Crawford) the coach
switches to the safe play in 5 of the 10 positions where gnubg does (score-blind: 2), so the score is used, though it
still goes for gammons a bit too often there. rollout.py handles contact since 9 December 2026 (before, it dropped hit
checkers: race rollouts were unaffected, contact rollouts from before then are invalid).

Engine variants are switched with `setOpts` (see `tests/gnubg/variants.cjs`; ad-hoc `name=perfect:{"opt":value}`), and
`BG_PICKS_ONLY=1 node tests/gnubg/rollouts.cjs <set> 999 a,b` rolls out only the plays where variants a and b differ.
gnubg's Python interface leaks memory: a process dies after about 30 rollouts, so rollouts.cjs starts fresh processes
in rounds of 3 rollouts each. Memory is the limit on parallel processes (300-500 MB each), not the processor.

**Cube decisions.** The coach and Perfect evaluate cube decisions two rolls ahead (`evalBeforeRoll` depth 2), Hard
one roll ahead. Positions from Medium self-play at 5- and 9-point match scores, cube centered or owned by the player on
roll, kept when that player wins 60-95%:

```
node tests/gnubg/make_cube_positions.cjs <contact|race> 200 [seed]     # -> cube_<category>[_s<seed>].json
powershell -ExecutionPolicy Bypass -File tests\gnubg\run_windows.ps1 -Script score_cube.py   # gnubg cubeful 1/2/3-ply
node tests/gnubg/eval_cube.cjs contact,contact_s101,race,race_s101 [--depth=1] [--ply=3] [--list] ['name:{"cc":{...}}']
```

gnubg's cube verdicts are stable here (2- and 3-ply agree on 191-198 of 200), so it is a sound referee. score_cube.py
also stores gnubg's cubeless 2-ply probabilities, to tell evaluation errors from cube-model errors. Baseline from
29 December 2026 with the 160-unit network (seeds 7 and 101: 200 positions each, seed 202: 1000; error rate = average
equity loss x 500, take decisions scored in every position), coach and Perfect (two rolls ahead) / Hard (one roll
ahead); the 80-unit network in brackets:

| Set | Double error rate, seeds 7 / 101 / 202 | Take error rate, seeds 7 / 101 / 202 |
|---|---|---|
| contact, coach and Perfect | 3.8 / 4.1 / 5.6 (5.0 / 4.2 / 5.6) | 0.7 / 3.1 / 2.5 (0.7 / 4.7 / 5.1) |
| contact, Hard | 3.1 / 4.5 / 5.5 (4.4 / 2.7 / 6.5) | 0.6 / 2.9 / 4.6 (1.6 / 3.2 / 6.1) |
| race, coach and Perfect | 2.5 / 7.6 / 4.8 (same) | 0.7 / 7.0 / 2.5 (same) |
| race, Hard | 2.8 / 7.5 / 6.2 (same) | 0.9 / 10.8 / 4.0 (same) |

Doubling with contact since 11 December 2026, when the "too good" margin was capped at what the gammon chances are
worth (before: 5.7 / 6.6 / 7.9 coach and Perfect, 6.1 / 5.7 / 8.6 Hard; it called a near-certain win with no gammon
chances "too good to double"). Before `CONTACT_CUBE` contact doubling was 13.8 / 18.8 (seeds 7 / 101). With gnubg's own cubeless probabilities the
same cube formulas make few take errors (contact 1.3 / 5.2 / 3.5), so the take errors that were left came from the
network's winning chances; the retrained networks brought them close to that floor. Race cube decisions use the race
model, not the network's winning chances, so they didn't change.

## Architecture of the game

**Engine** (`src/engine.js`, inlined as `<script id="bgEngineSrc">`, exported as `window.BGEngine`, and as a CommonJS module for Node):
- Position: `Int8Array(52)`. `[0..25]` is the side to move, `[26..51]` the opponent, each in its own numbering:
  index 0 = borne off, 1..24 = points (moving towards 0), 25 = bar. The computer's point j is the human's point 25 - j.
- `genMoves` returns unique resulting positions with their steps; it enforces "use both dice / the larger die".
- Evaluation: a neural network, 209 inputs, 160 hidden, 5 outputs (win, win gammon, win backgammon, lose gammon, lose
  backgammon) for the side that just moved. `encode` builds the inputs: 201 board inputs, plus 8 prime and timing
  inputs (`primeFeatures`: per side the longest prime with enemy checkers behind it, the checkers it holds, timing,
  escape rolls of the rearmost checker). Weights are `src/weights.b64`, inlined as the string `window.BG_WEIGHTS`
  (Float32: W1 209x160, B1 160, W2 5x160, B2 5); `loadWeights` reads the number of inputs (209 or 201) and hidden units
  from their length, so other sizes work without code changes. History: TD self-play (about 530,000 games, 201 inputs, trainer lost), then on 9 December 2026
  trained further on 377,000 contact positions labelled by GNU Backgammon 2-ply (`tools/train`, below), which cut its
  error in winning chances against gnubg from about 0.06 to 0.02 on held-out positions, while 99,000 race positions
  kept the old network's values (80 hidden units). On 29 December 2026 replaced by a network with 160 hidden units, trained
  on 2.2 million contact positions (those plus 1.8 million new ones): error in winning chances on held-out positions
  0.023 -> 0.015. It is 1.7 times slower: in the browser Perfect's midgame move takes ~30 ms (was ~20), the coach's cube
  evaluation ~170 ms (was ~100, on this laptop; on a slow phone, simulated at about 7 times slower, ~1.2 s, at worst
  ~2.2 s). 256 units won a little more (+0.097 head to head) but is 2.5 times slower, 80 units with the same new data
  +0.037, 160 units from random weights instead of the old network's +0.066.
- Training (`tools/train`; data in the gitignored `tools/train/data/`, where the older networks are kept as
  `weights_v1_201.b64` and `weights_v2_209x80.b64`, and those of 28 December in `run1/`; not in git). The 80-unit one step by
  step:
  `node tools/train/make_data.cjs <prefix> 3000 8000 11` (self-play and prime positions after a play, ~90 s),
  `node tools/train/label.cjs <prefix>_contact.json <prefix>_contact_2ply.json 2` (gnubg 2-ply, 7 processes, ~30 min),
  `node tools/train/add_races.cjs <prefix> <prefix2> <gammon position files>` (adds races where a gammon is at stake;
  see the file for how the shipped network's were made: gammon_save/gammon_win seeds 1001-1008),
  `node tools/train/train.cjs <prefix2> out.b64 --features --epochs=20 --from=<old weights>` (Adam, cross-entropy;
  race positions are labelled with the starting network so race play stays put; ~7 min), then `evaluate.sh` and
  `match.cjs`. 6 epochs gained less (+0.011 head to head); without the 8 extra inputs, nothing (-0.007). Without the
  gammon races (first try, +0.038 head to head), the network's gammon-loss estimate in races where a gammon is at
  stake drifted by 0.044 and gammon_save play got worse (rollouts, s101: Perfect 6.5 instead of 4.4).
  The 160-unit one in one go, with `node tools/train/overnight.cjs <run folder>` (12.4 hours on this laptop; resumable with the
  same command): it makes and labels five new sets, trains several sizes (then 80, 160, 256 and 160 from random weights), scores each
  against gnubg and plays 48,000 games each against the shipped network; results in `<run folder>/summary.txt`. More hidden units
  only help when they start as slightly changed copies of the old ones (`train.cjs --init=split`, the default) or from random
  weights (`--init=fresh`): added with random inputs and no say in the outputs they stayed idle. Its rollout scores leave
  out plays never rolled out, which flatters or hurts a new network: run `rollouts.cjs` for its picks before comparing.
- Corrections on top of the network: a race model (`raceG`/`raceWin`, fitted to Tom Keith's 50,000 rolled-out
  race positions), gammon calibration for contact positions (`GAMMON_CAL`, fitted to GNU Backgammon rollouts),
  opening book and reply book (GNU Backgammon rollouts), and the exact one-sided bear-off database
  (`buildBearoff`, 54,264 positions, built at page load) when both sides are bearing off.
- Exact gammon chances at the end of a race (`gammonExact`, since 22 December 2026): when the winner has at most 6 checkers left
  (all home, done within 3 rolls) and the loser at most 5 outside its home board and none off, both sides are counted out
  instead of asking the network, which was a few percent off (93.9% where 95.4% is right). Off inside `evalAfter3` (too slow
  there) and with `setOpts({noGx: true})`. Rollout scores of the gammon sets are unchanged.
- `rollLuck` (a roll's best play against the average roll, in match winning chances) and `highDieFirst` (the computer plays the
  higher die first when the order changes neither the position nor the hits).
- Match equity: Kazaross-XG2 table plus post-Crawford values; all decisions use match winning chances (`mwc`).
- Cube: `cubeAnalysis` with a live-cube take point and doubling windows; races use `RACE_CUBE` (fitted to Tom
  Keith's race database), contact positions `CONTACT_CUBE` (fitted to gnubg's cubeful verdicts, see How to test),
  which also has a "too good" margin: play on for the gammon unless cashing beats it by 0.04 match winning chances,
  or by what the gammon chances are worth at this score if that is less (no gammon chances: no margin).
- Levels (`LEVELS`, keys `easy`, `medium`, `hard`, `perfect`, shown as Beginner, Intermediate, Advanced, Expert;
  the code and test scripts use the keys, and "Hard" / "Perfect" in this file mean those keys): Easy and Medium add noise; Hard plays the top 0-ply move, except when bearing off against
  contact (`bearoffContact`, `deepBoc`), where it searches like Perfect (in the worker); Perfect re-ranks the best
  candidates one opponent roll ahead (2-ply) and uses the bear-off database. Bearing off against contact, Perfect,
  Hard and the coach look two rolls ahead instead (`evalAfter3` via `evalDeep`: the opponent's reply, then the next
  roll of the side that moved; ~120 ms in the browser, up to ~200 ms in a sample of 10). One roll ahead missed which blots get hit (since 10 December
  2026; rollouts of the disputed plays: error rate 4.9 -> 4.6, 32.7 -> 9.1, 26.6 -> 8.9 on seeds 7 / 101 / 202;
  `setOpts({boc: '2ply'})` gives the old search). For the cube (`cubeDepth`) Hard looks one roll ahead, Perfect two
  (its own roll and the reply); the coach always uses two (`cubeEval` in ui.js, started when the human's turn begins
  and when the computer doubles, so the answer is usually ready; it takes ~170 ms, up to ~320 ms).
- Coach analysis: `analyzePlay` (2-ply ranking, 3-ply bearing off against contact), `rollDetail`/`rollStories`
  (which opponent rolls punish the played move), `explainMove` (rule-based "general principles"), `primeStory` (what the
  move did to a prime), `whyStory` (a plain difference between the plays when nothing else gives a reason).

**Background worker** (`Calc`): Perfect's search and the coach analysis run in a Web Worker built from the
engine script's text. If workers are blocked it falls back to the main thread. Always call heavy engine
functions through `Calc.call(name, args)`.

**Interface** (`src/ui.js`, styles in `src/styles.css`, markup in `src/template.html`): SVG board, state in `S` (`S.g` game, `S.match`, `S.ts` turn state, `S.stats`, `S.gstats`).
Every await goes through `hold()`; starting a new match bumps `EPOCH` so in-flight flows (animations,
the computer thinking, open panels) never resume. Test hook: `window.__bg`.

**Saved in the browser** (localStorage): `bgcoach.game` (the match in progress, see below), `bgcoach.settings`, `bgcoach.practice` (saved blunders and progress),
`bgcoach.stats` (all-time and per-day error rates, Best-streak record). Settings > Your progress exports all three
as one JSON file (`{app: 'bgcoach', v: 1, settings, practice, stats}`) and imports it after a confirmation, replacing
what the browser has; the current match goes on. The play-through checks the round trip on every viewport.
The match in progress (`saveGame`/`restoreGame` in ui.js) is saved at calm moments (a game's start, the start of each
turn, after the player's roll, so a reload can't reroll the dice) and whenever a decision is made, so a reload can't undo
one: the player's finished move and its rating, the computer's double (a reload asks the same question again), the player's take
or pass, the computer's take. A reload goes back to the last of these and replays the flow from there; a half-played move starts
over with the same dice. Practice never overwrites it; a finished match removes it. The play-through reloads at random
moments and during the computer's doubles and blunder explanations, and fails if a decision or the position changes.
`bgcoach.intro` remembers that the first-visit tour was seen ('tour' while it runs, so a reload shows it again; '1'
after). It is not exported. Browsers that already have any other `bgcoach.*` key get '1' without a tour.

**First visit** (`startTour`, `showRules`, `openHelp` in ui.js): a tour of the screen (`tourSteps`: a card next to a
highlighted part, a dimmed rest; on narrow screens it opens the drawer for the parts in it), then a question whether to
explain the rules; yes opens `RULES`, step-by-step lessons each with a board picture drawn by `miniBoard` (same
drawing as the real board, `boardBaseSVG`). The **?** button (Help) offers both again. The play-through walks through
all of it on every viewport (`onboarding_check`).

## Product decisions (keep these unless the owner asks otherwise)

Coach and ratings
- Move rating by equity loss: Best < 0.005, Good < 0.04, Inaccuracy < 0.08, Blunder otherwise, at Expert level. The level
  also sets how strictly the coach judges (since 10 December 2026): Good and Inaccuracy thresholds are multiplied by
  `STRICT` (Expert 1, Advanced 1.5, Intermediate 2, Beginner 3; Best stays 0.005). The same factor applies to cube
  decisions, practice answers ("correct" within 0.02 x factor), and so to what stops the game and what is saved for
  practice. A lenient Good says what an expert would call it. Missed "free" or "good moment" doubles are flagged at
  Expert only. Error rates are not scaled.
- The level control is labelled "Level" (Beginner, Intermediate, Advanced, Expert): it sets the computer's strength and the
  coach's strictness together.
- The level can't change during a match (since 11 December 2026; `changeLevel` in ui.js): choosing another level asks
  "Start a new match at X?" (Keep playing leaves the level and the match as they were). Before the first roll of a
  match (`matchInProgress()` false) it just changes, without asking. The level offers after a match use `setLevel`.
- Levels are unlocked one by one (since 10 December 2026): a new player has Beginner only; winning 3 matches at the
  highest open level opens the next (`ST.unlocked`, `ST.wins` per level in `bgcoach.settings`). Locked levels show a
  padlock, can't be chosen, and say on click or hover how many wins are still needed; lower levels stay open. Settings
  saved before the locks keep every level up to the one in use. The first-visit tour names the locked levels.
  Unlocking a level asks whether to move up to it.
- Three matches in a row won at a level (counted across reloads, `ST.mstreak`) make the app ask, before the next
  match, whether to move up a level (only to an unlocked one); three lost in a row, whether to move down. Games inside
  a match don't count. Never above Expert or below Beginner. "Stay" resets the count, so the question comes back
  after three more; changing the level by hand also resets it.
- Badge on the board's bar for the last move: Best blue with a star (the coach's "Best move" uses the same blue) (one subtle pop, no pulsing), Good green,
  Inaccuracy amber, Blunder red. Hover or tap shows the played and stronger move.
  The badge ignores the pointer during the human's move (it must not block bar checkers).
- Best-move streak shown inside the badge from 2 in a row; personal record saved.
- Blunder (and cube blunder) explanations open as a modal on top of the board. "Show stronger play" and the
  clickable rolls shrink the modal to a bar so the board is visible.
- Explanations come first from the roll-by-roll analysis ("after your play, the computer hits you with ..."), then
  rule-based "general principles". Only mention blocking points when an opponent checker is still behind them.
- The level also sets how the coach explains (since 11 December 2026; `explainBody`, `explainShort`, `cubeText` in
  ui.js), in the blunder dialog, the coach panel, practice and cube mistakes:
  Beginner: plain words, one reason (`plainReason`), a tip (`TIPS`, by kind of mistake), one chance ("Your chance to
  win this game: 37% instead of 50%"); cube mistakes in "games in 10"; no equity or jargon.
  Intermediate: what the computer can do next (two roll stories), one general principle, the win and gammon table,
  the cost in match winning chances.
  Advanced: one line per story with shot counts and clickable rolls ("Return shots 30/36, stronger play 11/36"), the
  top 3 plays plus yours (`rankTable`) with equity; title "Blunder: −0.471".
  Expert: numbers only: the top 5 plays plus yours with W/G/BG/L G and equity, the shot counts, title
  "Blunder −0.471 (−3.5% MWC)"; cube mistakes as the match winning chances of no double / double-take / double-pass
  (or take / pass) with the take point.
- Keeping a prime (since 30 December 2026; `primeStory` in engine.js, `primeText`/`primePlain`/`primeTerse`/`primeLine` in ui.js): when the
  player had 4 or more points in a row holding a computer checker and broke them while the stronger play keeps them whole, moves them
  forward in one piece or keeps more of them, the coach says so, with the rolls that get past the old wall after each play. It is the
  main reason (`primeLeads`) unless the stronger play also hits or mostly avoids shots. If the player held on to the prime where giving
  up part of it to hit or to close a home point is better, it says that. Nothing when the computer escapes more easily after the
  stronger play, or when bearing off. Practice and the Mistakes tab have a kind for it, `keepprime` ("Breaking your prime"). Before,
  it said the stronger play "builds" a prime that was already there.
- A concrete reason instead of "positional" (since 30 December 2026; `whyStory`/`nextRolls` in engine.js, `whyText`/`whyPlain`/`whyTerse`/
  `whyLine`, `WHY_TAG`, `WHY_TIPS` in ui.js): when no roll of the computer's and no rule sets the plays apart, or only the gammon chances
  (which say what, not why), the coach names the first of these that does: more checkers off, bringing outside checkers home in a race,
  a blot forced next roll when bearing off, a checker buried deep, more home-board points, more rolls that get a back checker out, more
  rolls that make a point. Advanced and Expert get the numbers. If none fits it says that no single reason stands out, rather than
  naming one that isn't true. Practice and the Mistakes tab have the kinds `deep`, `back` and `flex` for them.
- Score-aware: no gammon advice when a gammon can't change the match result; no doubling when one game wins it.
- Racing to save a gammon is coached like any other move. (Until 4 December 2026 it showed a grey "Hard to judge"
  instead of Inaccuracy or Blunder and skipped stats and practice; dropped once rollouts showed the engine is
  reliable there.)
- Missed double: flagged once per game unless the cube changes.
- Forced moves and "cannot move" are not coached; the coach panel resets at each new game.
- When the player can't move, the status line under the board says why, like "Your turn" (since 11 December 2026;
  before, a panel below the board did): the bar's entry points are held, or every landing point is held, naming the
  dice. It waits for the "Skip turn" button on the board, just below the dice so they stay readable, styled like the
  Roll button and not focused (a focus ring made it look different); Space, Enter or Escape skip too, whatever button
  has the focus. The turn doesn't pass by itself.
- Closed out (a checker on the bar, the computer holding all six home points; since 11 December 2026,
  `closedOut`/`skipClosedOut` in ui.js): no roll is asked for. Skip turn takes the Roll button's place and size,
  there's no Double, and the status line says the home board is closed. Skipping rolls the dice unseen, so the move
  list still shows the roll with "cannot move". Space, Enter or Escape skip too. Not in practice.
- A cube decision within 2 percentage points of the borderline is a close one, never a mistake; beyond that only the part past
  it counts for the rating (`CUBE_SLACK`, `cubeLevel`; since 22 December 2026, before "passed with 36.5%, need 34.6%" was a
  blunder). In the missed-double dialog "Roll anyway" is the primary button, never "Double now".
- The coach's verdict on a double, take, pass or resignation that opens no dialog is repeated in the end-of-game dialog, which
  covers the coach panel (`cubeNote`, `S.g.note`), or named in a short message while play goes on.
- Error rate is clickable and opens "Your progress" (since 22 December 2026), with tabs: Error rate (this game, this match, last 7
  days, all time, each resettable), Trend (per day, or per week after three weeks; needs 10 decisions a period), Mistakes (each
  kind per 100 decisions, last 30 days against before) and Matches & luck. `LSTATS.days` is kept 400 days, with `tags`.
- Win rate per level (`LSTATS.levels`): starting a new match, or changing level, halfway counts as a loss, and the question says so.
- Luck: what your rolls gained in match winning chances against the average roll, minus the computer's; the opening roll isn't counted.
- The end of each game says how well you played, whatever the result, and what the dice did (`playedHTML`, from 3 decisions). The
  error rate, with a marker on the scale of player levels (`ratingScale`, `RATINGS`), comes only at the end of the match; after
  a game only the words ("Solid play so far", judged over the match) and the dice.
  The full statistics summary comes only at the end of the match.

Play and controls
- The opponent has no name: "the computer" in text ("it/its"), "Computer" in the score and the move list. (It
  was called Bert until 10 December 2026; the coach keeps its own role as the one who explains.)
- Moving one checker with both dice at once (drag or select-then-click) is offered only when the order doesn't
  matter; when one order hits the computer on the way and the other doesn't, the player plays one die at a time.
- You double by clicking the cube (no Double button below the board since 10 December 2026): when you may double, a
  clear button lies over the cube (`#bDouble`) and a gold "Double" label appears beside it on hover or focus; touch
  screens, which can't hover, show the label all the time, and tapping it doubles. D on the keyboard doubles too.
- A large gold Roll button sits in the middle of the board's right half (where your dice land) whenever you can
  roll; it is the only Roll button (since 10 December 2026 there is none below the board). Gold, the board's highlight colour, so it stands out on the board.
  Its two little dice are still until the pointer is on the button; then they take turns, every 0.5 s, to hop, tip a
  quarter turn in the air onto a new side and land with a small squash, keeping the turn they landed with (`rollDice`
  in ui.js). The button pops in when it appears and gives a springy press. All of it is off
  when the system asks for reduced motion. The rules and the question that offers them share
  the same gold accent.
- A single click on a checker moves it by the higher die if legal, otherwise the other die. A right-click (mouse
  only; the board has no browser context menu) moves it by the lower die if legal, otherwise the other die.
  Dragging also works.
  Hovering a checker highlights its destinations.
- Dice of the last roll stay visible until the next roll. Move list newest first; each row starts with a checker in
  that side's colour, and the computer's rows are tinted red with a red left edge, so your moves and the computer's are told apart at a glance.
  Marks after your moves: Best a blue double checkmark (the badge's blue), Good a green checkmark, Inaccuracy ?,
  Blunder ??.
- Your rated moves in the move list can be clicked (or Enter) to look back (since 11 December 2026; `keepForReview`,
  `reviewMove` in ui.js): the board shows the position before the move with its dice, the coach's verdict at the
  current level opens below it (Show my play, Show stronger play, the clickable rolls), and Back to the game or Escape
  returns. The game doesn't change. Each row keeps the position before and after, the dice and the match context in
  `data-*` attributes, so it works after a reload. Not while the computer moves, a move is half played, a panel is
  open or in practice (a toast says why). Forced moves and "cannot move" rows aren't clickable.
- New match works at any moment (own confirmation layer, cancels in-flight flows).
- Resign: single / gammon / backgammon; the computer may decline. The computer offers to resign when it can't win, conceding the
  most likely result; when that gives you the match it resigns "the match", whatever the points. When playing on
  can't gain you more (a checker off so no gammon, the gammon certain, or the match won) it is a message with Continue, not a choice
  (since 23 December 2026), and the coach has nothing to rate; otherwise you may decline and play on.
  After a decline it doesn't offer the same (or fewer) points again for 4 of its turns (`RESIGN_GAP`, `g.cpuN`/`g.rsnAt`
  in the saved game), unless playing on can't gain you more; then it resigns at once. Its offer names what it concedes
  in the title and shows the points large, the cube, the three kinds with its offer marked, and the score if you accept.
- The level sets how well the computer resigns (`RESIGN`, since 22 December 2026): lower levels hold on longer, misjudge the gammon
  chances (so offer too little or too much, unless the result is certain) and accept too low a resignation from you.
- The coach rates your answer to an offer to resign like a cube decision (`rateResignAnswer`).
- When you can no longer win and what you lose is certain, a dialog suggests resigning exactly that (single, gammon,
  backgammon or the match), once per game and kind (`suggestResign`). Not while a roll can still save the gammon.
- The computer's double and its offer to resign open as a modal on the board, with "Look at the board" (shrinks it to a bar
  under the board, answer buttons still there) so the position can be studied before answering.
- Reloading the page keeps the match in progress.
- First visit: a tour of the screen, steps forwards and backwards (buttons or arrow keys), closable at any moment
  (cross or Escape). When it ends or is closed, a dialog asks whether to explain the rules; the rules are step-by-step
  lessons for beginners with a board picture where it helps. Both come back from the **?** (Help) button; a tour
  started from Help doesn't ask about the rules again.
- Help also has Strategy (`STRATEGY`, same form as `RULES`): ten lessons on key points, anchors, primes, counting shots, hitting,
  duplication, builders, the race, the cube and bearing in.
- Practice: only blunders are saved, at most 15 per kind of mistake. The Practice button shows a dot, not a
  count. The picker lists kinds with counts; a round is up to 5 random positions of one kind. The earlier wrong
  play is hidden unless the player chooses to see it (then the attempt doesn't count).
- The page never scrolls vertically (since 9 December 2026; the play-through fails if it does). The board is as large
  as the window allows while leaving room below it for the dock (status, Undo/Hint/Done, practice panels); panels and the
  coach column scroll inside themselves. While a practice panel is open the board shrinks to give it more room.
- Wide screens (over 1000 px): header, then board and dock on the left, coach column (coach, stats, moves) on the right.
- Narrow screens (1000 px or less, phones and tablets in portrait): header with title and score, board, dock, and a
  "Coach & menu" button at the bottom; level, menu buttons and coach are in the drawer that swipes in from the right.
- Verdict and moves below the board (since 30 December 2026; `#glance`, `renderGlance`/`setVerdict` in ui.js), wherever the coach is
  in the drawer: the category of your last move with what you played and the stronger play ("Show stronger play" puts it on the board;
  a cube verdict has "Read more", which opens the drawer), then this game's newest moves with their marks. Tapping one of your moves looks
  back at it. Only whole rows that fit, and no moves when fewer than two fit, so small phones show just the verdict. The move you are
  still making isn't listed. The status and buttons keep a fixed height above it, so it stays put when Undo and Hint appear. It gives
  way to panels, previews and practice. The verdict is saved with the match (`verdict`); taking a move back clears it, so it doesn't
  give the stronger play away.
- Phone landscape: board at full height, slim rail (score, status, buttons, "Coach & menu"), everything else in the
  drawer. Full-screen button (F key on desktop); iPhone Safari doesn't support it.
- No layout jumps: fixed space under the board for panels.

## Known weaknesses and lost work

- Gammon decisions in races looked very weak against gnubg 2-ply, but judged by rollouts they are about as good as
  plain races (see the rollout table). Tried and not shipped: a small gammon network fitted to gnubg 0-ply labels, a
  timing model fitted to gnubg 2-ply labels (both learned gnubg's noise), and skipping Perfect's 2-ply in races with
  gammon chances (better on seed 7, worse on 150 seed-101 positions). Next real step: rollout-labelled training data.
- Prime positions were the weakest checker play (`make_positions.cjs prime`: a 5- or 6-point prime holding one or two
  of the computer's checkers, short timing): with the old network the coach scored 11.5 and 20.4 against gnubg 2-ply (seeds
  7 / 101), breaking the prime to stay safe where keeping it and leaving shots is right, and it rated gnubg's correct
  play a blunder in 13 of 39 disputed positions. The 80-unit network scored 5.3 and 3.1, the 160-unit one 2.5 and 1.5
  (by rollouts: see the rollout table). The coach explains keeping a prime since 30 December 2026 (see Product decisions): of 69 sampled
  mistakes where it names the prime as the main reason, gnubg 2-ply agrees in 65 that the coach's play is better, the others by at most 0.035.
- Midgame checker play hardly improved with the 80-unit network, but did with the 160-unit one and more positions (Perfect
  2.4 / 1.0, Hard 2.8 / 3.5 on seeds 7 / 101). Labels from gnubg 3-ply or rollouts are the next thing to try.
- Take decisions with contact were the weakest cube decisions (error rate 16-17 on seeds 101 and 202) because of the
  network's winning chances; with the 80-unit network 4.7 / 5.1, with the 160-unit one 3.1 / 2.5. `GAMMON_CAL` was fitted to the first network; turning
  it off with the 80-unit one (`setOpts({noGcal: true})`) is slightly worse, so it stays.
- `make_positions.cjs` multiplies its random seed in plain doubles, which loses bits and repeats positions in large
  sets (the 300/500-position s202 sets have duplicates; the 40- and 150-position sets do not).
  make_cube_positions.cjs uses `Math.imul`; changing make_positions.cjs would change the baseline positions, so it
  only skips repeats now (it stops early and says so when a seed runs out of new positions).
- The original TD self-play trainer (C) was lost; `tools/train` trains further from given weights on gnubg labels
  (supervised), not by self-play.
- Saved progress lives in browser storage per web address: moving to a new host starts empty unless the player
  exports it first (Settings > Your progress).

- Explanations: of 2,190 mistakes (Beginner's and Intermediate's picks in Intermediate self-play), 475 led with a vague text
  ("positional", only gammon chances and the like) before `whyStory`, 119 after; blunders 237 -> 33 of 1,491. What is left is mostly
  small differences. On those games, not used to choose the reasons, the first reason that sets the plays apart fits the stronger play
  343 times and the weaker one 34 times: weakest are `out` (12 / 4) and `make` (15 / 3). Stacking, spread builders, a blot next roll
  (except when bearing off) and fewer back checkers pointed the wrong way too often and were left out.

## Ideas for next steps

- Improve the network further: gnubg 3-ply or rollout labels, more gammon-race positions, separate race/contact nets, a faster
  `evalNet` (WebAssembly) so that 256 units becomes affordable, measuring every step with `tools/train/evaluate.sh` and `match.cjs`.
- Rollouts in a worker for close decisions on Perfect and for the coach.
- Optionally wrap as an Android app (WebView, built by GitHub Actions).
