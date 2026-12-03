// Kept so existing commands still work: builds build/backgammon.html from src/ and writes build/engine.cjs and
// build/weights.b64 (cut from the built page) for the Node tests. Same as: node tools/build.mjs
import { build } from './build.mjs';

const { engine, weights } = build();
console.log(`engine ${engine.length} chars, weights ${weights.length} base64 chars -> build/`);
