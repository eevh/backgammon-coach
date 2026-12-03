# Backgammon Coach

A browser backgammon game with a coach that explains your blunders. Open this folder in Claude Code: it reads
CLAUDE.md automatically, which describes the project, the decisions made so far and how to test.

To play the game, build it and open `build/backgammon.html` in a browser:

```
node tools/build.mjs
```

## Contents

- `CLAUDE.md`: project notes for Claude Code
- `src/`: the game's sources: `template.html` (page and markup; not playable on its own), `fonts.css` and `fonts/` (embedded fonts, SIL Open
  Font License), `styles.css`, `engine.js`, `weights.b64` (trained network), `ui.js` (interface)
- `tools/build.mjs`: builds the single self-contained `build/backgammon.html` from `src/`
- `tests/build/build.test.mjs`: checks that the build inlines every part and font unchanged, with no external links
- `tests/engine/engine.test.cjs`: rules and bear-off checks, self-play at each level
- `tests/browser/playthrough.py`: automated games in a headless browser on three screen sizes
- `tests/gnubg/`: compares Bert's choices with GNU Backgammon (`run_windows.ps1` on Windows)
- `package.json`: shortcuts (`npm run build`, `npm test`, `npm run test:browser`)
