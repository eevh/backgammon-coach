# Backgammon Coach: starter package for Claude Code

Open this folder in Claude Code. It reads CLAUDE.md automatically, which describes the project, the decisions
made so far and how to test.

Suggested first requests to Claude Code:

1. "Put this folder under git and make a first commit."
2. "Run the engine checks and the browser play-through from CLAUDE.md and tell me if anything fails."
3. "Split src/backgammon.html into separate files (styles, engine, weights, interface) with a build step that
   produces the same single HTML file. The tests must still pass on the built file."

To play the game, open `src/backgammon.html` in a browser.

## Contents

- `CLAUDE.md`: project notes for Claude Code
- `src/backgammon.html`: the game as published on 3 December 2026
- `tools/extract.mjs`: pulls the engine and network weights out of the HTML for Node tests
- `tests/engine/engine.test.cjs`: rules and bear-off checks, self-play at each level
- `tests/browser/playthrough.py`: automated games in a headless browser on three screen sizes
- `tests/gnubg/`: compares Bert's choices with GNU Backgammon
- `package.json`: shortcuts (`npm test`, `npm run test:browser`)
