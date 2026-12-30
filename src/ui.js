(function () {
'use strict';
const E = window.BGEngine;
E.loadWeights(window.BG_WEIGHTS);

/* ---------- background worker: Perfect search, coach analysis, bear-off database ---------- */
const Calc = (function () {
  const WORKER_MAIN = `
;(function () {
  const E = self.BGEngine; let building = false;
  self.onmessage = function (e) {
    const m = e.data;
    if (m.type === 'init') {
      E.loadWeights(m.weights); E.setExact(true); self.postMessage({ type: 'ready' });
      if (!building) { building = true; const it = E.buildBearoff();
        (function run() { const t0 = Date.now(); let r; do { r = it.next(); } while (!r.done && Date.now() - t0 < 40);
          if (r.done) self.postMessage({ type: 'bo' }); else setTimeout(run, 0); })(); }
      return;
    }
    if (m.type === 'call') {
      let res = null, err = null;
      try { res = E[m.fn].apply(null, m.args); } catch (x) { err = String(x && x.stack || x); }
      self.postMessage({ type: 'res', id: m.id, res: res, err: err });
    }
  };
})();`;
  let w = null, ready = false, seq = 0, mainBuilt = false;
  const pend = new Map();
  const info = { mode: 'starting', bearoff: false };
  function runMain(fn, args) { E.setExact(true); try { return E[fn].apply(null, args); } finally { E.setExact(false); } }
  function buildMain() {
    if (mainBuilt) return; mainBuilt = true;
    const it = E.buildBearoff();
    (function run() { const t0 = performance.now(); let r; do { r = it.next(); } while (!r.done && performance.now() - t0 < 12);
      if (r.done) info.bearoff = true; else setTimeout(run, 16); })();
  }
  function fail() {
    if (w) { try { w.terminate(); } catch (_) { /* ignore */ } }
    w = null; ready = false; info.mode = 'main';
    for (const [id, p] of pend) { try { p.res(runMain(p.fn, p.args)); } catch (x) { p.rej(x); } pend.delete(id); }
    buildMain();
  }
  function start() {
    try {
      const src = document.getElementById('bgEngineSrc').textContent + WORKER_MAIN;
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      w = new Worker(url);
      w.onmessage = e => {
        const m = e.data;
        if (m.type === 'ready') { ready = true; info.mode = 'worker'; }
        else if (m.type === 'bo') info.bearoff = true;
        else if (m.type === 'res') {
          const p = pend.get(m.id); if (!p) return; pend.delete(m.id);
          if (m.err) { try { p.res(runMain(p.fn, p.args)); } catch (x) { p.rej(x); } } else p.res(m.res);
        }
      };
      w.onerror = ev => { if (ev && ev.preventDefault) ev.preventDefault(); fail(); };
      w.postMessage({ type: 'init', weights: window.BG_WEIGHTS });
      setTimeout(() => { if (!ready && w) fail(); }, 3000);
    } catch (e) { fail(); }
  }
  // A worker that stalls or is killed without an error event would leave a call waiting forever.
  // The slowest calls take about 150 ms on a desktop, so after CALL_TIMEOUT the worker is presumed
  // stuck: fail() switches to main-thread mode and reruns every pending call there.
  const CALL_TIMEOUT = 12000;
  function call(fn, args) {
    if (!w) return hold(Promise.resolve().then(() => runMain(fn, args)));
    return hold(new Promise((res, rej) => {
      const id = ++seq;
      const timer = setTimeout(() => { if (pend.has(id)) fail(); }, CALL_TIMEOUT);
      pend.set(id, { fn, args, res: v => { clearTimeout(timer); res(v); }, rej: x => { clearTimeout(timer); rej(x); } });
      w.postMessage({ type: 'call', id, fn, args });
    }));
  }
  return { start, call, info };
})();

const $ = id => document.getElementById(id);

/* ---------- geometry & colours ---------- */
const G = { W: 1000, H: 690, top: 36, bot: 654, mid: 345, ph: 262, pw: 62, r: 28, lx: 70, bx: 442, bw: 70, rx: 512, tx: 896, tw: 84 };
const C = { frame: '#3D2B20', frameEdge: '#2C1F17', field: '#1B4A5C', tray: '#143B4A', bone: '#E3D6BC', olive: '#8A934C', num: '#CDB99C', saffron: '#F2B33D', hRim: '#33444B', cRim: '#5E1120' };
const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

function rng() { try { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296; } catch (e) { return Math.random(); } }
const rollDie = () => 1 + Math.floor(rng() * 6);
/* Every await in the game goes through hold(): starting a new match bumps EPOCH, and any flow that was
   waiting (an animation, the computer thinking, an open panel) simply never resumes. */
let EPOCH = 0;
function hold(p) { const ep = EPOCH; return p.then(v => (ep === EPOCH ? v : new Promise(() => {}))); }
const sleep = ms => hold(new Promise(r => setTimeout(r, ms)));
const nextFrame = () => hold(new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))));
const pct = x => (x * 100).toFixed(1) + '%';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- settings ---------- */
const DEF = { level: 'easy', matchLength: 5, alerts: 'blunders', autoDone: true, autoForced: true, showPips: true, showNumbers: true, speed: 'normal', showLast: true };
function loadJSON(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ? Object.assign({}, d, v) : Object.assign({}, d); } catch (e) { return Object.assign({}, d); } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
const ST = loadJSON('bgcoach.settings', DEF);
/* Levels are unlocked one by one: ST.unlocked is the index (in LEVEL_ORDER) of the highest open level; winning
   UNLOCK_WINS matches at that level opens the next (ST.wins counts match wins per level). A new player starts with
   Beginner only. Settings saved before locks existed keep every level up to the one in use. */
const UNLOCK_WINS = 3, STREAK_ASK = 3;
function initLocks(saved) {
  if (typeof ST.unlocked !== 'number') ST.unlocked = saved ? Math.max(0, ['easy', 'medium', 'hard', 'perfect'].indexOf(saved.level || 'medium')) : 0;
  ST.unlocked = Math.min(3, Math.max(0, ST.unlocked | 0));
  if (!ST.wins || typeof ST.wins !== 'object') ST.wins = {};
  // wins counted when unlocking took 5 (before 11 December 2026): enough of them open the next level now
  while (ST.unlocked < 3 && (ST.wins[['easy', 'medium', 'hard'][ST.unlocked]] || 0) >= UNLOCK_WINS) ST.unlocked++;
  delete ST.streak;   // the old count of games in a row; the level offer now counts matches (ST.mstreak)
}
initLocks((() => { try { return JSON.parse(localStorage.getItem('bgcoach.settings')); } catch (e) { return null; } })());
/* The level sets how well the computer plays and how strictly the coach rates your moves (the keys are the engine's LEVELS).
   STRICT scales the rating thresholds: Expert uses the usual ones (Good under 0.04, Inaccuracy under 0.08), a Beginner
   gets three times as much room. Best (under 0.005) is the same at every level. */
const LEVEL_NAMES = { easy: 'Beginner', medium: 'Intermediate', hard: 'Advanced', perfect: 'Expert' };
const STRICT = { easy: 3, medium: 2, hard: 1.5, perfect: 1 };
const LEVEL_TOAST = { easy: 'The computer plays weakly, and the coach stops you only for big blunders.', medium: 'The computer makes some mistakes, and the coach lets small errors pass.',
  hard: 'The computer plays well, and the coach is fairly strict.', perfect: 'The computer plays its very best, and the coach is strict.' };
const strict = () => STRICT[ST.level] || 1;
const BLUNDER = () => 0.08 * strict();   // equity loss from which a decision is a blunder at the current level
const LEVEL_ORDER = ['easy', 'medium', 'hard', 'perfect'];
const levelOpen = v => LEVEL_ORDER.indexOf(v) <= ST.unlocked;
function lockNote(v) {   // why a level is locked, and how far along the player is
  const prev = LEVEL_ORDER[LEVEL_ORDER.indexOf(v) - 1];
  if (LEVEL_ORDER.indexOf(v) > ST.unlocked + 1) return `Locked. Unlock ${LEVEL_NAMES[prev]} first.`;
  const w = ST.wins[prev] || 0;
  return `Locked. Win ${UNLOCK_WINS} matches at ${LEVEL_NAMES[prev]} to unlock it (${w} of ${UNLOCK_WINS} so far).`;
}
function showLocks() {
  document.querySelectorAll('input[name=lvl]').forEach(r => {
    const open = levelOpen(r.value), lab = r.closest('label');
    r.disabled = !open; r.checked = r.value === ST.level;
    lab.classList.toggle('locked', !open);
    if (!lab.dataset.tip) lab.dataset.tip = lab.title;
    lab.title = open ? lab.dataset.tip : lockNote(r.value);
    r.setAttribute('aria-label', LEVEL_NAMES[r.value] + (open ? '' : ' (locked)'));
  });
}
function setLevel(v, quiet) {
  if (!levelOpen(v)) { showLocks(); toast(`${LEVEL_NAMES[v]}: ${lockNote(v)}`); return; }
  ST.level = v; ST.mstreak = { level: v, n: 0 }; saveJSON('bgcoach.settings', ST);
  showLocks(); if (S.stats) updateStats();
  if (!quiet) toast(`${LEVEL_NAMES[v]}: ${LEVEL_TOAST[v]}`);
}
/* At the end of a match: count a win towards unlocking the next level, and count matches in a row won (n > 0) or
   lost (n < 0) at the current level. Returns the level just unlocked, if any. */
function countMatch(winner) {
  const lvl = ST.level, i = LEVEL_ORDER.indexOf(lvl); let opened = null;
  if (winner === 0) {
    ST.wins[lvl] = (ST.wins[lvl] || 0) + 1;
    if (i === ST.unlocked && i < 3 && ST.wins[lvl] >= UNLOCK_WINS) { ST.unlocked = i + 1; opened = LEVEL_ORDER[i + 1]; }
  }
  const k = ST.mstreak && ST.mstreak.level === lvl ? ST.mstreak : { level: lvl, n: 0 };
  k.n = winner === 0 ? Math.max(k.n, 0) + 1 : Math.min(k.n, 0) - 1;
  ST.mstreak = k; saveJSON('bgcoach.settings', ST); showLocks();
  return opened;
}
/* Before the next match: a level just unlocked is announced with an offer to move up; otherwise three matches in a row
   won offer the next level up (if it is unlocked), three lost the next level down. "Stay" resets the count. */
async function offerLevelChange(opened) {
  const cur = LEVEL_NAMES[ST.level], about = v => `At ${LEVEL_NAMES[v]} level ${LEVEL_TOAST[v].replace(/^The computer/, 'the computer')}`;
  const ask = async (title, html, to, up, cls) => {
    const a = await dialog({ cls, title, html, buttons: [{ label: `Stay at ${cur}`, value: 'stay', esc: true }, { label: `${up ? 'Move up' : 'Move down'} to ${LEVEL_NAMES[to]}`, value: 'go', primary: true }] });
    if (a === 'go') setLevel(to); else { ST.mstreak = { level: ST.level, n: 0 }; saveJSON('bgcoach.settings', ST); }
  };
  if (opened) {
    const left = LEVEL_ORDER.slice(ST.unlocked + 1).map(v => LEVEL_NAMES[v]);
    return ask(`${LEVEL_NAMES[opened]} unlocked`, `<p>You’ve won ${UNLOCK_WINS} matches at ${cur} level, so <b>${LEVEL_NAMES[opened]}</b> is now open.</p><p>${about(opened)}</p>` +
      (left.length ? `<p>Win ${UNLOCK_WINS} matches there to unlock ${left[0]}.</p>` : ''), opened, true, 'good unlock');
  }
  const k = ST.mstreak; if (!k || k.level !== ST.level || Math.abs(k.n) < STREAK_ASK) return;
  const i = LEVEL_ORDER.indexOf(ST.level), up = k.n > 0, to = LEVEL_ORDER[i + (up ? 1 : -1)], n = Math.abs(k.n);
  if (!to || !levelOpen(to)) return;   // nothing above Expert or below Beginner; a locked level isn't offered
  return ask(`${up ? 'Move up' : 'Move down'} to ${LEVEL_NAMES[to]}?`,
    up ? `<p>You’ve won ${n} matches in a row at ${cur} level. Ready for a stronger opponent?</p><p>${about(to)}</p>`
       : `<p>The computer has won ${n} matches in a row at ${cur} level. Want to make it a bit easier?</p><p>${about(to)}</p>`, to, up, up ? 'good' : '');
}

/* ---------- state ---------- */
const S = { match: null, g: null, ts: null, stats: null, sel: null, dests: null, drag: null, busy: false,
  preview: null, hidden: [], extra: [], ghost: null, moving: null, lastCpu: null, hover: null };

function newStats() { return { dec: 0, loss: 0, inacc: 0, blund: 0 }; }
/* lasting stats: all time plus one bucket per day (kept KEEP_DAYS days), for
   the "last 7 days" figure and the trend. tags: per kind of mistake [count, equity lost]; levels: matches won and lost per level */
const KEEP_DAYS = 400;
const SKEY = 'bgcoach.stats';
function dayKey(t) { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
let LSTATS = (function () {
  let v = null; try { v = JSON.parse(localStorage.getItem(SKEY)); } catch (e) { /* ignore */ }
  if (!v || !v.total || !v.days) v = { total: newStats(), days: {} };
  const cut = dayKey(Date.now() - KEEP_DAYS * 864e5); for (const k of Object.keys(v.days)) if (k < cut) delete v.days[k];
  return v;
})();
function saveLStats() { try { localStorage.setItem(SKEY, JSON.stringify(LSTATS)); } catch (e) { /* ignore */ } }
function todayStats() { const k = dayKey(Date.now()); return LSTATS.days[k] || (LSTATS.days[k] = newStats()); }
function weekStats() {
  const cut = dayKey(Date.now() - 6 * 864e5), w = newStats();
  for (const [k, st] of Object.entries(LSTATS.days)) if (k >= cut) { w.dec += st.dec; w.loss += st.loss; w.inacc += st.inacc; w.blund += st.blund; }
  return w;
}
function bumpStats(st, loss, sev, k, tag) {
  if (tag) { const t = st.tags || (st.tags = {}), e = t[tag] || (t[tag] = [0, 0]); e[0] += k; e[1] += k * loss; if (e[0] <= 0) delete t[tag]; }
  st.dec += k; st.loss += k * loss; if (sev === 'inaccuracy') st.inacc += k; if (sev === 'blunder') st.blund += k; if (sev === 'best') st.best = (st.best || 0) + k; }
function prText(st) { return st.dec ? (Math.max(0, st.loss) / st.dec * 500).toFixed(1) : '–'; }

/* ---------- board drawing ---------- */
function pointX(hp) {
  if (hp <= 6) return G.rx + (6 - hp) * G.pw + G.pw / 2;
  if (hp <= 12) return G.lx + (12 - hp) * G.pw + G.pw / 2;
  if (hp <= 18) return G.lx + (hp - 13) * G.pw + G.pw / 2;
  return G.rx + (hp - 19) * G.pw + G.pw / 2;
}
const isTop = hp => hp >= 13;
function stackStep(n) { return n <= 5 ? 2 * G.r : Math.min(2 * G.r, (8 * G.r) / (n - 1)); }
function slotXY(side, own, idx, n) {
  if (own === 25) { const st = n > 1 ? Math.min(2 * G.r, 220 / (n - 1)) : 0; return [G.bx + G.bw / 2, side === 0 ? G.mid + 40 + idx * st : G.mid - 40 - idx * st]; }
  if (own === 0) return [G.tx + G.tw / 2, side === 0 ? G.bot - 12 - idx * 16 : G.top + 12 + idx * 16];
  const hp = side === 0 ? own : 25 - own;
  const off = G.r + 2 + idx * stackStep(n);
  return [pointX(hp), isTop(hp) ? G.top + off : G.bot - off];
}
const cnt = (P, side, own) => P[(side ? 26 : 0) + own];
function triPts(hp) {
  const x = pointX(hp), h = G.pw / 2 - 3;
  return isTop(hp) ? `${x - h},${G.top} ${x + h},${G.top} ${x},${G.top + G.ph}` : `${x - h},${G.bot} ${x + h},${G.bot} ${x},${G.bot - G.ph}`;
}
function drawStatic() {
  let s = `<defs>
    <radialGradient id="gH" cx="36%" cy="30%" r="78%"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".55" stop-color="#F4EFE4"/><stop offset="1" stop-color="#D6CAB1"/></radialGradient>
    <radialGradient id="gC" cx="36%" cy="30%" r="78%"><stop offset="0" stop-color="#CF4A61"/><stop offset=".55" stop-color="#A2263B"/><stop offset="1" stop-color="#6E1526"/></radialGradient>
    <linearGradient id="gF" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4A3427"/><stop offset="1" stop-color="#33241A"/></linearGradient>
    <filter id="sh" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="2.2" stdDeviation="2" flood-color="#000" flood-opacity=".38"/></filter>
    <marker id="ah0" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="3.4" markerHeight="3.4" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${C.saffron}"/></marker>
    <marker id="ah1" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="3.6" markerHeight="3.6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#F08C9C"/></marker>
  </defs>`;
  s += boardBaseSVG('nums');
  s += `<g id="hl"></g><g id="dyn"></g><g id="fx"></g>`;
  $('board').innerHTML = s;
}
/* the empty board: frame, fields, trays, points and their numbers (in <g id="nums"> on the real board) */
function boardBaseSVG(numsId) {
  let s = `<rect x="0" y="0" width="${G.W}" height="${G.H}" rx="22" fill="url(#gF)"/>`;
  s += `<rect x="${G.lx}" y="${G.top}" width="${6 * G.pw}" height="${G.bot - G.top}" rx="5" fill="${C.field}"/>`;
  s += `<rect x="${G.rx}" y="${G.top}" width="${6 * G.pw}" height="${G.bot - G.top}" rx="5" fill="${C.field}"/>`;
  s += `<rect x="${G.tx}" y="${G.top}" width="${G.tw}" height="${G.mid - 14 - G.top}" rx="6" fill="${C.tray}"/>`;
  s += `<rect x="${G.tx}" y="${G.mid + 14}" width="${G.tw}" height="${G.bot - G.mid - 14}" rx="6" fill="${C.tray}"/>`;
  s += `<line x1="${G.bx + G.bw / 2}" y1="${G.top + 6}" x2="${G.bx + G.bw / 2}" y2="${G.bot - 6}" stroke="#000" stroke-opacity=".18" stroke-width="2"/>`;
  for (let hp = 1; hp <= 24; hp++) s += `<polygon points="${triPts(hp)}" fill="${hp % 2 ? C.bone : C.olive}"/>`;
  s += numsId ? `<g id="${numsId}">` : '<g>';
  for (let hp = 1; hp <= 24; hp++) s += `<text x="${pointX(hp)}" y="${isTop(hp) ? 25 : G.H - 13}" text-anchor="middle" font-size="14" font-weight="500" fill="${C.num}">${hp}</text>`;
  return s + '</g>';
}
function checkerSVG(side, x, y, label, extra) {
  return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})"${extra || ''}><circle r="${G.r}" fill="url(#g${side ? 'C' : 'H'})" stroke="${side ? C.cRim : C.hRim}" stroke-width="1.6" filter="url(#sh)"/>` +
    `<circle r="${G.r - 9}" fill="none" stroke="${side ? 'rgba(255,214,222,.3)' : 'rgba(40,55,60,.2)'}" stroke-width="1.5"/>` +
    (label ? `<text y="7" text-anchor="middle" font-size="20" font-weight="700" fill="${side ? '#FBEDEF' : '#1D2B31'}">${label}</text>` : '') + `</g>`;
}
function hiddenCount(side, own) { let k = 0; for (const h of S.hidden) if (h.side === side && h.own === own) k++; return k; }
function stackSVG(side, own, n) {
  let s = ''; const hide = hiddenCount(side, own);
  for (let i = 0; i < n - hide; i++) {
    const [x, y] = slotXY(side, own, i, n);
    s += checkerSVG(side, x, y, (i === n - hide - 1 && n - hide >= 6 && own !== 0) ? String(n - hide) : '');
  }
  return s;
}
function offSVG(side, n) {
  let s = ''; const hide = hiddenCount(side, 0);
  for (let i = 0; i < n - hide; i++) {
    const [x, y] = slotXY(side, 0, i, n);
    s += `<rect x="${x - 33}" y="${y - 6.5}" width="66" height="13" rx="3.5" fill="${side ? '#A2263B' : '#F1EADC'}" stroke="${side ? C.cRim : C.hRim}" stroke-width="1.2"/>`;
  }
  return s;
}
const PIPS = { 1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]], 4: [[-1, -1], [1, -1], [-1, 1], [1, 1]], 5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]], 6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]] };
function dieSVG(x, y, v, side, used, sz) {
  const h = sz / 2, o = sz * 0.26;
  let s = `<g opacity="${used ? 0.42 : 1}"><rect x="${x - h}" y="${y - h}" width="${sz}" height="${sz}" rx="${sz * 0.2}" fill="${side ? '#A2263B' : '#F8F4EB'}" stroke="${side ? C.cRim : C.hRim}" stroke-width="1.5" filter="url(#sh)"/>`;
  for (const [dx, dy] of PIPS[v]) s += `<circle cx="${(x + dx * o).toFixed(1)}" cy="${(y + dy * o).toFixed(1)}" r="${(sz * 0.088).toFixed(1)}" fill="${side ? '#F8EDE2' : '#1D2B31'}"/>`;
  return s + '</g>';
}
function diceSVG() {
  const g = S.g; let s = '';
  if (g.opening) {
    const o = g.opening;
    if (o.h) s += dieSVG(G.rx + 3 * G.pw, G.mid, o.h, 0, false, 54);
    if (o.c) s += dieSVG(G.lx + 3 * G.pw, G.mid, o.c, 1, false, 54);
    return s;
  }
  return diceOf(g.dice);
}
function diceOf(d) {
  let s = ''; if (!d) return '';
  const cx = d.side === 0 ? G.rx + 3 * G.pw : G.lx + 3 * G.pw;
  const n = d.vals.length, sz = n > 2 ? 46 : 54, gap = sz + 10;
  d.vals.forEach((v, i) => { s += dieSVG(cx + (i - (n - 1) / 2) * gap, G.mid, v, d.side, d.used[i], sz); });
  return s;
}
function cubeSVG() {
  const g = S.g, v = g.cube === 1 ? 64 : g.cube;
  const y = g.owner === -1 ? G.mid - 26 : g.owner === 0 ? G.bot - 58 : G.top + 6;
  const live = g.phase === 'preroll' && canDouble(0) && !S.busy;
  return `<g opacity="${g.crawford ? 0.38 : 1}" style="cursor:${live ? 'pointer' : 'default'}"><rect x="9" y="${y}" width="52" height="52" rx="9" fill="#F3EBDB" stroke="${live ? C.saffron : '#2A1C14'}" stroke-width="${live ? 3 : 1.5}" filter="url(#sh)"/>` +
    `<text x="35" y="${y + 35}" text-anchor="middle" font-size="${v >= 10 ? 22 : 26}" font-weight="700" fill="#2A1C14">${v}</text></g>`;
}
function pipSVG(P) {
  if (!ST.showPips) return '';
  const cp = E.pips(P, 26), hp = E.pips(P, 0), x = G.tx + G.tw / 2;
  return `<text x="${x}" y="${G.mid - 24}" text-anchor="middle" font-size="19" font-weight="700" fill="#F3C6CE">${cp}</text>` +
    `<text x="${x}" y="${G.mid - 44}" text-anchor="middle" font-size="11.5" fill="#9FC0CB">pips</text>` +
    `<text x="${x}" y="${G.mid + 42}" text-anchor="middle" font-size="19" font-weight="700" fill="#F4EFE4">${hp}</text>` +
    `<text x="${x}" y="${G.mid + 60}" text-anchor="middle" font-size="11.5" fill="#9FC0CB">pips</text>`;
}
function curPos() { return S.preview ? S.preview.P : S.g.P; }
function updateRating() {
  const el = $('rating'), r = S.rating;
  if (!r || S.practice) { el.hidden = true; el.dataset.k = ''; return; }
  const k = r.sev + '|' + r.um + '|' + (r.streak || 0);
  if (el.dataset.k === k && !el.hidden) return;
  const sym = { best: '★', good: '✓', inaccuracy: '?', blunder: '??' }[r.sev], word = { best: 'Best', good: 'Good', inaccuracy: 'Inaccuracy', blunder: 'Blunder' }[r.sev];
  const streakTxt = r.sev === 'best' && r.streak >= 2 ? ` That’s ${r.streak} Best moves in a row${r.record ? ', a new personal record' : `; your record is ${LSTATS.bestStreak || r.streak}`}.` : '';
  const tip = r.sev === 'best' ? `You played <b>${esc(r.um)}</b>, the strongest play.${streakTxt}`
    : `You played <b>${esc(r.um)}</b>. Strongest was <b>${esc(r.bm)}</b>, which is ${r.loss.toFixed(3)} better.${r.sev === 'good' ? (r.loss < 0.04 ? ' A tiny difference.' : ' Close enough at your level.') : ' The Coach panel explains why.'}`;
  el.className = 'rating ' + r.sev; el.innerHTML = `<span class="sym" aria-hidden="true">${sym}</span>${word}${r.sev === 'best' && r.streak >= 2 ? `<span class="streak${r.record ? ' rec' : ''}">${r.record ? 'New record: ' + r.streak : r.streak + ' in a row'}</span>` : ''}<span class="tip" role="tooltip">${tip}</span>`;
  el.removeAttribute('title'); el.tabIndex = 0;
  el.onclick = e => { if (!e.target.closest('.tip')) el.classList.toggle('open'); };
  el.setAttribute('aria-label', `Last move rated ${word}`);
  el.hidden = false; el.dataset.k = k;
  void el.offsetWidth; el.classList.add('pop');
}
function render() {
  if (!S.g) return;
  const P = curPos(); let s = '';
  for (let hp = 1; hp <= 24; hp++) {
    const nh = P[hp], nc = P[26 + 25 - hp];
    if (nh) s += stackSVG(0, hp, nh);
    if (nc) s += stackSVG(1, 25 - hp, nc);
  }
  if (P[25]) s += stackSVG(0, 25, P[25]);
  if (P[51]) s += stackSVG(1, 25, P[51]);
  s += offSVG(0, P[0]) + offSVG(1, P[26]);
  for (const e of S.extra) s += checkerSVG(e.side, e.x, e.y, '');
  s += cubeSVG() + (S.preview ? (S.preview.dice ? diceOf({ side: 0, vals: S.preview.dice, used: S.preview.dice.map(() => !!S.preview.steps.length) }) : '') : diceSVG()) + pipSVG(P);
  $('dyn').innerHTML = s;
  $('nums').style.display = ST.showNumbers ? '' : 'none';
  updateRating();
  $('rating').classList.toggle('passive', !!(S.g && S.g.phase === 'move'));
  const bmod = $('boardModal');
  if (bmod && !bmod.hidden) {
    bmod.classList.toggle('peek', !!S.preview || !!S.peek);
    const pt = $('peekText');
    if (pt && S.preview) pt.textContent = S.preview.side === 0 ? (S.preview.label || 'Showing the stronger play.') : ($('pvNote') ? $('pvNote').textContent.replace(/ Click the roll again to hide it\.$/, '') : '');
  }
  renderHL(); renderFX();
}
function renderHL() {
  let s = '';
  const D = S.dests || (S.hv && S.hv.dests), em = S.dests ? S.hover : (S.hv && S.hv.click);
  if (D && !S.preview) {
    for (const to of D.keys()) {
      const hov = em === to;
      if (to === 0) s += `<rect x="${G.tx + 3}" y="${G.mid + 17}" width="${G.tw - 6}" height="${G.bot - G.mid - 20}" rx="6" fill="${C.saffron}" fill-opacity="${hov ? 0.45 : 0.22}" stroke="${C.saffron}" stroke-width="3"/>`;
      else s += `<polygon points="${triPts(to)}" fill="${C.saffron}" fill-opacity="${hov ? 0.6 : 0.34}" stroke="${C.saffron}" stroke-width="2.5" stroke-linejoin="round"/>`;
    }
  }
  $('hl').innerHTML = s;
}
function arrowsSVG(Pstart, side, steps, color, op, width) {
  let P = Pstart, s = '';
  for (const [f, t, , d] of steps) {
    const n0 = cnt(P, side, f); const [x0, y0] = slotXY(side, f, Math.max(0, n0 - 1), Math.max(1, n0));
    const Ps = side === 0 ? P : E.swap(P); const r = E.step(Ps, f, d); if (!r) break;
    const P1 = side === 0 ? r.P : E.swap(r.P);
    const n1 = cnt(P1, side, t); const [x1, y1] = slotXY(side, t, n1 - 1, n1);
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1, bend = Math.min(70, len * 0.22);
    const cx = (x0 + x1) / 2 - dy / len * bend, cy = (y0 + y1) / 2 + dx / len * bend;
    const ex = x1 - dx / len * 10, ey = y1 - dy / len * 10;
    s += `<circle cx="${x0}" cy="${y0}" r="${width * 1.3}" fill="${color}" fill-opacity="${op}"/>`;
    s += `<path d="M${x0.toFixed(1)},${y0.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}" fill="none" stroke="${color}" stroke-opacity="${op}" stroke-width="${width}" stroke-linecap="round" marker-end="url(#ah${side})"/>`;
    P = P1;
  }
  return s;
}
function renderFX() {
  const g = S.g; let s = '';
  if (S.preview) s += arrowsSVG(S.preview.P, S.preview.side || 0, S.preview.steps, S.preview.side ? '#F08C9C' : C.saffron, 0.95, 6);
  else if (S.lastCpu && ST.showLast && g.phase === 'preroll') s += arrowsSVG(S.lastCpu.P, 1, S.lastCpu.steps, '#F08C9C', 0.75, 4);
  if (S.sel != null && !S.preview) {
    const P = g.P, n = cnt(P, 0, S.sel);
    if (n) { const [x, y] = slotXY(0, S.sel, n - 1, n); if (!(S.drag && S.drag.moved)) s += `<circle cx="${x}" cy="${y}" r="${G.r + 3.5}" fill="none" stroke="${C.saffron}" stroke-width="4.5"/>`; }
    if (S.dests) for (const to of S.dests.keys()) if (to > 0) {
      const m = cnt(P, 0, to); const [x, y] = slotXY(0, to, m, m + 1);
      s += `<circle cx="${x}" cy="${y}" r="9" fill="${C.saffron}" stroke="#2A1C14" stroke-opacity=".5" stroke-width="1.2"/>`;
    }
  }
  if (S.sel == null && S.hv && !S.preview && !S.drag) {
    const P = g.P, n = cnt(P, 0, S.hv.src);
    if (n) { const [x, y] = slotXY(0, S.hv.src, n - 1, n); s += `<circle cx="${x}" cy="${y}" r="${G.r + 3.5}" fill="none" stroke="${C.saffron}" stroke-width="4.5"/>`; }
    for (const to of S.hv.dests.keys()) if (to > 0) {
      const m = cnt(P, 0, to); const [x, y] = slotXY(0, to, m, m + 1);
      s += `<circle cx="${x}" cy="${y}" r="${to === S.hv.click ? 11 : 9}" fill="${C.saffron}" stroke="#2A1C14" stroke-opacity=".5" stroke-width="1.2"/>`;
    }
  }
  if (S.ghost) s += checkerSVG(0, S.ghost[0], S.ghost[1], '', ' opacity=".92"');
  $('fx').innerHTML = s;
  if (S.moving) $('fx').appendChild(S.moving);
}

/* ---------- animation ---------- */
function moveDur() { if (reduceMotion || ST.speed === 'off') return 0; return ST.speed === 'fast' ? 150 : 300; }
function makeMover(side, x, y) {
  const wrap = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  wrap.innerHTML = checkerSVG(side, 0, 0, '');
  wrap.setAttribute('transform', `translate(${x},${y})`);
  return wrap;
}
function tween(el, x0, y0, x1, y1, dur) { return hold(tween0(el, x0, y0, x1, y1, dur)); }
function tween0(el, x0, y0, x1, y1, dur) {
  return new Promise(res => {
    const t0 = performance.now(), dist = Math.hypot(x1 - x0, y1 - y0), lift = Math.min(40, dist * 0.12);
    function f(t) {
      const k = Math.min(1, (t - t0) / dur), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      const x = x0 + (x1 - x0) * e, y = y0 + (y1 - y0) * e - Math.sin(Math.PI * e) * lift;
      el.setAttribute('transform', `translate(${x.toFixed(1)},${y.toFixed(1)})`);
      if (k < 1) requestAnimationFrame(f); else res();
    }
    requestAnimationFrame(f);
  });
}
async function animStep(side, from, die, instant) {
  const g = S.g, P0 = g.P;
  const Ps = side === 0 ? P0 : E.swap(P0); const r = E.step(Ps, from, die);
  if (!r) throw new Error('illegal step');
  const P1 = side === 0 ? r.P : E.swap(r.P);
  const dur = instant ? 0 : moveDur();
  if (dur > 0) {
    const n0 = cnt(P0, side, from); const [x0, y0] = slotXY(side, from, n0 - 1, n0);
    const n1 = cnt(P1, side, r.to); const [x1, y1] = slotXY(side, r.to, n1 - 1, n1);
    g.P = P1; S.hidden = [{ side, own: r.to }];
    if (r.hit) { S.hidden.push({ side: 1 - side, own: 25 }); S.extra = [{ side: 1 - side, x: x1, y: y1 }]; }
    S.moving = makeMover(side, x0, y0); render();
    await tween(S.moving, x0, y0, x1, y1, dur);
    if (r.hit) {
      const o = 1 - side, nb = cnt(P1, o, 25); const [bx, by] = slotXY(o, 25, nb - 1, nb);
      S.extra = []; S.hidden = [{ side: o, own: 25 }]; S.moving = makeMover(o, x1, y1); render();
      await tween(S.moving, x1, y1, bx, by, dur * 0.8);
    }
    S.moving = null; S.hidden = []; S.extra = [];
  } else g.P = P1;
  markDie(die);
  render();
  return r;
}
function markDie(v) { const d = S.g.dice; if (!d) return; for (let i = 0; i < d.vals.length; i++) if (d.vals[i] === v && !d.used[i]) { d.used[i] = true; return; } }
async function rollAnim(side, a, b) {
  const g = S.g; const vals = a === b ? [a, a, a, a] : [a, b];
  if (moveDur() > 0) {
    for (let k = 0; k < 6; k++) { g.dice = { side, vals: [rollDie(), rollDie()], used: [false, false] }; render(); await sleep(55); }
  }
  g.dice = { side, vals, used: vals.map(() => false) }; render();
}

/* ---------- match / game control ---------- */
function away(side) { return S.match.length - S.match.score[side]; }
function ctxFor(side) { const g = S.g; return { myAway: away(side), oppAway: away(1 - side), cube: g.cube, pc: S.match.crawfordDone, centered: g.owner === -1, race: g.P ? E.raceKind(g.P) : null }; }
function canDouble(side) {
  const g = S.g; if (!g || g.crawford || S.match.over) return false;
  if (!(g.owner === -1 || g.owner === side)) return false;
  return g.cube < away(side) && g.cube < 64;
}
function abortFlows() {
  EPOCH++;
  dlgOpen = false; dlgResolve = null;
  const d = $('dialog'); d.onclick = null; d.hidden = true;
  $('overlay').hidden = true; $('banner').hidden = true; $('controls').hidden = false; $('boardModal').hidden = true; $('boardModal').classList.remove('peek');
  if (S.practice) { S.practice = null; updatePracticeBtn(); }
  Object.assign(S, { preview: null, peek: false, busy: false, noMove: false, skipTurn: null, moving: null, hidden: [], extra: [], sel: null, dests: null, hv: null, drag: null, ghost: null, hover: null, ts: null });
  statusLock = 0; $('board').style.cursor = '';
}
function newMatch() {
  abortFlows();
  S.match = { length: ST.matchLength, score: [0, 0], crawfordDone: false, over: false, game: 0 };
  S.stats = newStats(); updateStats();
  $('log').innerHTML = ''; $('hintSec').hidden = true;
  coach('', '', `<p class="intro">I check every move and cube decision you make. When you blunder, I stop the game and show you what went wrong and why.</p>`);
  startGame();
}
function startGame() {
  const m = S.match; m.game++; S.gstats = newStats();
  const aH = away(0), aC = away(1);
  const crawford = !m.crawfordDone && (aH === 1 || aC === 1) && !(aH === 1 && aC === 1);
  if (crawford) m.crawfordDone = true;
  S.g = { P: E.startPos(), cube: 1, owner: -1, turn: -1, phase: 'opening', dice: null, crawford, opening: null };
  S.ts = null; S.lastCpu = null; S.sel = null; S.dests = null; S.preview = null; S.rating = null; coachReset();
  logSep(`Game ${m.game}. Score ${m.score[0]}–${m.score[1]}${crawford ? ', Crawford game (no doubling)' : ''}`);
  updateScore(); render(); updateUI();
  saveGame();
}
/* ---------- keep the match across page reloads ----------
   The match is saved at calm moments (a game's start, the start of each turn, after the player's roll) and whenever a
   decision is made, so a reload can't undo one: the player's finished move and its rating, the computer's double (a reload
   asks the same question again), the player's take or pass. A reload goes back to the last of these and replays the
   flow from there. Practice never overwrites the saved match.
   Saved phases besides the game's own: 'cpu' (the computer to play), 'cpuDouble' (the computer has doubled, waiting for the answer),
   'cpuPass' (the player passed: the computer wins the game). */
const GKEY = 'bgcoach.game';
function saveGame(dice, phase) {
  if (S.practice || !S.match || !S.g) return;
  try {
    if (S.match.over) { localStorage.removeItem(GKEY); return; }
    const g = Object.assign({}, S.g, { P: Array.from(S.g.P), opening: null }, phase ? { phase } : null);
    const lc = S.lastCpu ? { P: Array.from(S.lastCpu.P), steps: S.lastCpu.steps } : null;
    localStorage.setItem(GKEY, JSON.stringify({ v: 1, at: Date.now(), match: S.match, g, dice: dice || null, stats: S.stats, gstats: S.gstats,
      lastCpu: lc, streak: S.streak || 0, verdict: S.verdict || null, log: $('log').innerHTML }));
  } catch (e) { /* storage full or blocked: the match just won't survive a reload */ }
}
function restoreGame() {
  let d = null; try { d = JSON.parse(localStorage.getItem(GKEY)); } catch (e) { /* ignore */ }
  if (!d || d.v !== 1 || !d.match || !d.g || !Array.isArray(d.g.P) || d.g.P.length !== 52 || d.match.over) return false;
  try {
    S.match = d.match; S.stats = Object.assign(newStats(), d.stats); S.gstats = Object.assign(newStats(), d.gstats);
    S.g = Object.assign({}, d.g, { P: Int8Array.from(d.g.P) });
    S.lastCpu = d.lastCpu ? { P: Int8Array.from(d.lastCpu.P), steps: d.lastCpu.steps } : null;
    S.streak = d.streak || 0; S.ts = null; S.rating = null;
    $('log').innerHTML = d.log || '';
    for (const li of $('log').children) { const w = li.querySelector('.who'); if (w && !li.className) li.className = w.textContent === 'You' ? 'me' : 'bert'; }   // saved before rows had a side
    lastHumanLi = [...$('log').children].find(li => !li.dataset.cube && li.querySelector('.who') && li.querySelector('.who').textContent === 'You' && li.querySelector('.dice').textContent) || null;
    coachReset(); S.verdict = d.verdict || null; updateScore(); updateStats(); render(); updateUI();
    const g = S.g, ph = g.phase, dice = d.dice;
    if (ph === 'opening') { /* waiting for the opening roll */ }
    else if (ph === 'preroll') beginHumanTurn();
    else if (ph === 'move' && dice) startHumanMove(dice);
    else if (ph === 'cpu' && dice) cpuPlay(dice);
    else if (ph === 'cpu') cpuTurn('restore');
    else if (ph === 'cpuDouble') cpuTurn('double');
    else if (ph === 'cpuPass') endGame(1, g.cube, 'pass');
    else if (ph === 'over') startGame();
    else throw new Error('phase ' + ph);
    return true;
  } catch (e) {
    try { localStorage.removeItem(GKEY); } catch (e2) { /* ignore */ }
    return false;
  }
}
/* ---------- full screen ---------- */
const FS_ON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
const FS_OFF = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';
function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
function updateFullBtn() {
  const on = !!fsElement();
  for (const id of ['btnFull', 'btnFull2']) { const b = $(id); if (!b) continue; b.innerHTML = on ? FS_OFF : FS_ON; b.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen'); b.title = on ? 'Exit full screen (F)' : 'Full screen (F)'; }
}
async function toggleFull() {
  const d = document.documentElement;
  try {
    if (fsElement()) { if (document.exitFullscreen) await document.exitFullscreen(); else if (document.webkitExitFullscreen) document.webkitExitFullscreen(); return; }
    const enabled = document.fullscreenEnabled !== false && document.webkitFullscreenEnabled !== false;
    if (!enabled || !(d.requestFullscreen || d.webkitRequestFullscreen)) throw new Error('unsupported');
    if (d.requestFullscreen) await d.requestFullscreen({ navigationUI: 'hide' }); else d.webkitRequestFullscreen();
  } catch (e) {
    toast(/iPhone|iPod/.test(navigator.userAgent) ? 'iPhone Safari only allows full screen for videos. Turn the phone sideways for the largest board.' : 'This browser or page doesn’t allow full screen here.');
  }
  setTimeout(updateFullBtn, 300);
}
function updateScore() {
  $('scH').textContent = S.match.score[0]; $('scC').textContent = S.match.score[1];
  $('mLen').textContent = S.match.length; $('crTag').hidden = !(S.g && S.g.crawford);
  $('rsH').textContent = S.match.score[0]; $('rsC').textContent = S.match.score[1]; $('rsL').textContent = S.match.length; $('rsCr').hidden = !(S.g && S.g.crawford);
}
/* ---------- narrow screens and phone landscape: the page fits the window, so the level buttons, menu buttons and coach
   go into a drawer that swipes in from the right ("Coach & menu"). Phone landscape also gets a slim rail beside the board. ---------- */
const MQ = q => window.matchMedia ? matchMedia(q) : { matches: false };
const LAND = MQ('(orientation: landscape) and (max-height: 520px)');
const NARROW = MQ('(max-width: 1000px)');
let landMode = false;
function applyLayoutMode() {
  $('railTop').hidden = !LAND.matches;
  const on = LAND.matches || NARROW.matches; if (on === landMode) return; landMode = on;
  const tools = document.querySelector('.tools'), coachEl = document.querySelector('aside.coach'), body = $('drawerBody');
  if (on) { body.appendChild(tools); body.appendChild(coachEl); }
  else { document.querySelector('header.top').appendChild(tools); document.querySelector('main.layout').appendChild(coachEl); closeDrawer(); }
  $('drawer').classList.toggle('on', on); $('btnDrawer').hidden = !on;
  if (S.g) { render(); updateUI(); }
}
function openDrawer() {
  if (!landMode) return;
  const d = $('drawer'); d.classList.add('open'); d.setAttribute('aria-hidden', 'false'); $('scrim').hidden = false;
  $('btnDrawer').setAttribute('aria-expanded', 'true'); $('cdot').hidden = true;
}
function closeDrawer() {
  const d = $('drawer'); d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); $('scrim').hidden = true;
  $('btnDrawer').setAttribute('aria-expanded', 'false');
}
function markCoachNew(level) {
  const c = $('cdot'); if (!c || !landMode || $('drawer').classList.contains('open')) return;
  c.className = 'cdot ' + (level || ''); c.hidden = false;
}
/* ---------- the verdict and the latest moves below the board ----------
   Where the coach is in the drawer, the free space below the status and buttons shows its verdict on your last move and the
   newest moves of this game (copies of the rows in the drawer; tapping one of yours looks back at it, as there). Only what
   fits: whole rows, no moves when there is room for fewer than two, so on small phones just the verdict. */
let glanceT = 0;
function glanceSoon() { if (!glanceT) glanceT = requestAnimationFrame(() => { glanceT = 0; renderGlance(); }); }
function verdictHTML() {
  const v = S.verdict;
  if (!v) return '<p class="wait">The coach’s verdict on your move appears here.</p>';
  if (v.note) return `<p class="wait">${esc(v.note)}</p>`;
  const wrong = v.level === 'inaccuracy' || v.level === 'blunder', head = link => `<div class="glHead"><h3>${esc(v.title)}</h3>${link}</div>`;
  if (!v.um) return head('<button type="button" class="linkbtn" data-gl="coach">Read more</button>') + `<p>${v.text}</p>`;
  const mv = m => `<span class="mv">${esc(m)}</span>`;
  return head(wrong ? `<button type="button" class="linkbtn" data-gl="best">${showBestLabel()}</button>` : '') +
    `<p>You played ${mv(v.um)}${v.level === 'best' ? ', the strongest play' : `. ${v.level === 'good' ? 'Slightly stronger' : xLevel() === 'easy' ? 'Better' : 'Stronger'} is ${mv(v.bm)}`}.</p>`;
}
function renderGlance() {
  const box = $('glance'), rows = [];
  if (landMode && S.g && !S.practice) for (const li of $('log').children) {
    if (li.classList.contains('sep')) break;
    if (rows.length || li.querySelector('.what').textContent) rows.push(li);   // not the move you are still making: it only repeats the dice
  }
  box.hidden = !rows.length; if (!rows.length) return;
  const room = box.clientHeight; if (!room) return;   // a panel or question has the space
  const vd = $('glVerdict'), mv = $('glMoves'), list = $('glLog'), card = box.firstElementChild, fits = () => card.offsetHeight <= room;
  const html = verdictHTML(); if (vd.dataset.html !== html) { vd.dataset.html = html; vd.innerHTML = html; }
  vd.className = 'glVerdict ' + (S.verdict && S.verdict.level || '');
  list.innerHTML = ''; mv.hidden = false; card.hidden = false;
  const first = [...$('log').children].indexOf(rows[0]);
  rows.slice(0, 12).forEach((li, i) => { const c = li.cloneNode(true); c.classList.remove('on'); c.dataset.row = first + i; list.appendChild(c); });
  while (list.children.length && !fits()) list.lastElementChild.remove();
  if (list.children.length < Math.min(2, rows.length)) mv.hidden = true;
  if (!fits()) card.hidden = true;
}
function initGlance() {
  const row = e => { const c = e.target.closest && e.target.closest('li.review'); return c ? $('log').children[+c.dataset.row] : null; };
  $('glLog').addEventListener('click', e => { const li = row(e); if (li) reviewMove(li); });
  $('glLog').addEventListener('keydown', e => { const li = (e.key === 'Enter' || e.key === ' ') && row(e); if (li) { e.preventDefault(); reviewMove(li); } });
  $('glVerdict').addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-gl]'), v = S.verdict; if (!b || !v) return;
    if (b.dataset.gl === 'coach') return openDrawer();
    if (S.busy || S.preview) { toast('Wait for the computer to finish its turn.'); return; }
    previewOnly(Int8Array.from(v.start), v.steps, `Stronger play: ${v.bm}`);
  });
  new MutationObserver(glanceSoon).observe($('log'), { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  if (window.ResizeObserver) { const o = new ResizeObserver(glanceSoon); o.observe($('dock')); o.observe($('controls')); } else addEventListener('resize', glanceSoon);
}
function initDrawer() {
  initGlance();
  $('btnDrawer').onclick = () => ($('drawer').classList.contains('open') ? closeDrawer() : openDrawer());
  $('btnDrawerClose').onclick = closeDrawer; $('scrim').onclick = closeDrawer;
  $('drawer').addEventListener('click', e => { if (e.target.closest && e.target.closest('#btnNew, #btnPractice, #btnResign, #btnSet, #btnHelp')) closeDrawer(); });
  let sx = 0, sy = 0, from = '';
  document.addEventListener('touchstart', e => {
    if (!landMode || e.touches.length !== 1) { from = ''; return; }
    const t = e.touches[0]; sx = t.clientX; sy = t.clientY;
    const open = $('drawer').classList.contains('open');
    from = open && $('drawer').contains(e.target) ? 'drawer' : (!open && sx > innerWidth - 28 ? 'edge' : '');
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (!from) return; const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
    if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) { if (from === 'edge' && dx < 0) openDrawer(); if (from === 'drawer' && dx > 0) closeDrawer(); }
    from = '';
  }, { passive: true });
  for (const m of [LAND, NARROW]) { if (m.addEventListener) m.addEventListener('change', applyLayoutMode); else if (m.addListener) m.addListener(applyLayoutMode); }
  applyLayoutMode();
}
let statusLock = 0, statusT = 0;
function status(html, lockMs) {
  $('status').innerHTML = html; clearTimeout(statusT);
  if (lockMs) { statusLock = Date.now() + lockMs; statusT = setTimeout(updateUI, lockMs + 40); } else statusLock = 0;
}
function diceText(d) { return `${d[0]}-${d[1]}`; }
function updateUI() {
  const g = S.g; if (!g) return;
  glanceSoon();
  const ph = g.phase, ts = S.ts;
  const show = (id, v) => { $(id).hidden = !v; };
  // Double: the cube itself, when you may double; a button laid over it that says "Double" on hover
  const shut = closedOutNow();
  const dbl = ph === 'preroll' && canDouble(0) && !S.busy && !S.preview && !shut;
  show('bDouble', dbl);
  if (dbl) {
    const b = $('bDouble'), y = g.owner === -1 ? G.mid - 26 : G.bot - 58;
    Object.assign(b.style, { left: 9 / G.W * 100 + '%', top: y / G.H * 100 + '%', width: 52 / G.W * 100 + '%', height: 52 / G.H * 100 + '%' });
    b.title = `Offer to double the stakes to ${g.cube * 2}`;
  }
  show('btnUndo', ph === 'move'); $('btnUndo').disabled = !(ts && ts.hist.length) || S.busy;
  show('btnHint', ph === 'move' && !S.practice); $('btnHint').disabled = S.busy;
  const complete = ts && ts.played.length === ts.maxUsed;
  show('btnDone', ph === 'move' && (!ST.autoDone || complete)); $('btnDone').disabled = !complete || S.busy;
  // the same Roll, large, in the middle of the right half of the board where your dice land; Skip turn over the dice
  show('bRoll', (ph === 'opening' || ph === 'preroll') && !S.busy && !S.preview && !shut);
  show('bSkip', (!!S.noMove && ph === 'move') || shut);
  $('bSkip').classList.toggle('alone', shut);   // no dice of yours on the board: it takes Roll's place
  if (Date.now() < statusLock) return;
  if (ph === 'opening') status('Roll to see who goes first.');
  else if (shut) status(`<b>You can’t move.</b> The computer has closed its home board, so your checker${S.g.P[25] > 1 ? 's' : ''} on the bar can’t come in. Skip your turn until it opens a point.`);
  else if (ph === 'preroll') status(canDouble(0) ? 'Your turn. Roll the dice, or offer a double first.' : 'Your turn. Roll the dice.');
  else if (ph === 'move' && S.noMove) status(`<b>You can’t move.</b> ${S.noMove}`);
  else if (ph === 'move' && ts) {
    const left = ts.maxUsed - ts.played.length;
    if (!left) status(`Move complete. Press <b>Done</b>, or <b>Undo</b> to change it.`);
    else status(`You rolled <b>${diceText(ts.dice)}</b>. Click a checker to move it by the higher die${matchMedia('(hover: hover) and (pointer: fine)').matches ? ' (right-click: lower die)' : ''}, or drag it to a highlighted point.`);
  }
}

/* ---------- human turn ---------- */
function beginHumanTurn() {
  const g = S.g; g.turn = 0; g.phase = 'preroll'; S.ts = null; S.busy = false;
  render(); updateUI(); saveGame();
  suggestResign();
  if (canDouble(0)) cubeEval(g.P, ctxFor(0));   // start the coach's cube check now, so Roll doesn't wait for it
}
/* Probabilities for cube decisions, looking two rolls ahead (the roller's roll and the reply): on 2,800 test
   positions this cut take errors against looking one roll ahead (tests/gnubg/eval_cube.cjs). Used by the coach and
   by Perfect; the last result is kept, so the coach and the computer share one calculation per position. */
const CUBE_DEPTH = 2;
function cubeEval(P, ctx) {
  const k = Array.from(P).join(',') + '|' + JSON.stringify(ctx);
  if (S.cubePre && S.cubePre.k === k) return S.cubePre.p;
  const p = Calc.call('evalBeforeRoll', [P, ctx, CUBE_DEPTH]);
  S.cubePre = { k, p };
  return p;
}
/* Closed out: you have a checker on the bar and the computer holds all six points of its home board, so no roll can
   bring it in. Skip turn takes Roll's place; the dice are still rolled (unseen) for the move list. */
function closedOut(P) { if (!P[25]) return false; for (let j = 1; j <= 6; j++) if (P[26 + j] < 2) return false; return true; }
function closedOutNow() { const g = S.g; return !!g && g.phase === 'preroll' && !S.practice && !S.busy && !S.preview && closedOut(g.P); }
async function skipClosedOut() {
  const g = S.g; if (!closedOutNow()) return;
  S.busy = true; S.lastCpu = null;
  const a = rollDie(), b = rollDie();
  log(0, [a, b], 'cannot move');
  S.busy = false; g.phase = 'cpu'; S.ts = null; coachReset();
  cpuTurn();
}
async function onRoll() {
  const g = S.g; if (!g || S.busy || S.preview) return;
  if (g.phase === 'opening') return openingRoll();
  if (g.phase !== 'preroll') return;
  if (closedOut(g.P) && !S.practice) return skipClosedOut();
  S.busy = true; updateUI();
  if (canDouble(0)) {
    const r = await coachNoDouble();
    if (r === 'double') { S.busy = false; updateUI(); return onDouble(); }
  }
  S.lastCpu = null;
  const a = rollDie(), b = rollDie();
  if (!S.practice) addLuck(0, g.P.slice(), a, b);
  await rollAnim(0, a, b);
  log(0, [a, b], '');
  S.busy = false;
  startHumanMove([a, b]);
}
async function openingRoll() {
  const g = S.g; S.busy = true; updateUI();
  let h, c;
  for (;;) {
    h = rollDie(); c = rollDie();
    if (moveDur() > 0) for (let k = 0; k < 6; k++) { g.opening = { h: rollDie(), c: rollDie() }; render(); await sleep(55); }
    g.opening = { h, c }; render();
    if (h !== c) break;
    status(`You both rolled ${h}. Rolling again…`, 1100); await sleep(1100);
  }
  await sleep(500);
  g.opening = null;
  if (h > c) {
    status(`You rolled ${h}, the computer ${c}. You go first with <b>${h}-${c}</b>.`, 2200);
    g.dice = { side: 0, vals: [h, c], used: [false, false] };
    log(0, [h, c], '');
    S.busy = false; startHumanMove([h, c]);
  } else {
    status(`The computer rolled ${c}, you ${h}. The computer goes first.`, 1800);
    g.dice = { side: 1, vals: [c, h], used: [false, false] }; render();
    await sleep(500);
    await cpuPlay([c, h]);
  }
}
function startHumanMove(dice) {
  const g = S.g; g.turn = 0; g.phase = 'move';
  const list = E.genMoves(g.P, dice[0], dice[1], true);
  S.ts = { start: g.P.slice(), dice, rem: dice[0] === dice[1] ? [dice[0], dice[0], dice[0], dice[0]] : [dice[0], dice[1]],
    maxUsed: list.maxUsed, finals: new Set(list.map(c => c.key)), cands: list, played: [], hist: [], memo: new Map() };
  S.sel = null; S.dests = null; $('hintSec').hidden = true;
  render(); updateUI(); saveGame(dice);
  if (list.maxUsed === 0) {   // no legal move: the status line says why; wait for Skip turn on the board, just below the dice
    S.busy = true; S.noMove = noMoveReason(g.P, dice); updateUI();
    setLogText(lastHumanLi, 'cannot move'); coachReset();
    (async () => {
      await hold(new Promise(res => { S.skipTurn = res; }));   // the board's Skip turn, or Enter, Space or Escape
      S.skipTurn = null; S.noMove = false; S.busy = false; g.phase = 'cpu'; S.ts = null; cpuTurn();
    })();
    return;
  }
  if (list.length === 1 && ST.autoForced) {
    S.busy = true; updateUI();
    status(`Only one way to play <b>${diceText(dice)}</b>: ${E.fmtMove(list[0].steps)}.`, 1800); coachReset();
    (async () => {
      await sleep(500);
      for (const st of list[0].steps) { await animStep(0, st[0], st[3]); S.ts.played.push(st); }
      S.busy = false; finishHumanMove(true);
    })();
    return;
  }
  if (g.P[25] > 0) selectSrc(25, true);
}
/* why the player can't move: entering from the bar, or every checker landing on points the computer holds */
/* The board's Roll button: while the pointer is on it, its two dice take turns, every 0.5 s, to hop, tip a quarter
   turn in the air onto a new side and land with a small squash. Each die keeps the turn it landed with (no snap back
   afterwards). Still otherwise, and always with reduced motion. */
function dieFace(v) {
  return '<rect x="2" y="2" width="20" height="20" rx="5" fill="#F8F4EB" stroke="#2A1C14" stroke-width="1.6"/>' +
    (PIPS[v] || []).map(([dx, dy]) => `<circle cx="${12 + dx * 4.5}" cy="${12 + dy * 4.5}" r="2.1" fill="#1D2B31"/>`).join('');
}
function rollDice() {
  const btn = $('bRoll'), dz = [...btn.querySelectorAll('.dz')]; if (dz.length !== 2) return;
  const faces = [3, 5], rot = [-12, 9], still = MQ('(prefers-reduced-motion: reduce)');
  let turn = 0, timer = 0;
  dz.forEach((d, i) => { d.innerHTML = dieFace(faces[i]); d.style.transform = `rotate(${rot[i]}deg)`; });
  const stop = () => { clearInterval(timer); timer = 0; };
  const step = () => {
    if (btn.hidden || !btn.matches(':hover')) return stop();   // a hidden button may never get its pointerleave
    if (still.matches || !dz[0].animate) return;
    const i = turn++ % 2, d = dz[i], r = rot[i], to = r + 90, dur = 380;
    let v; do v = 1 + Math.floor(Math.random() * 6); while (v === faces[i]);
    faces[i] = v; rot[i] = to % 360;
    d.style.transform = `rotate(${rot[i]}deg)`;   // where it lands, so nothing jumps when the animation ends
    d.animate([
      { transform: `translateY(0) rotate(${r}deg) scale(1)` },
      { transform: `translateY(-38%) rotate(${r + 45}deg) scale(1)`, offset: 0.45 },
      { transform: `translateY(0) rotate(${to}deg) scale(1.15, .82)`, offset: 0.8 },
      { transform: `translateY(0) rotate(${to}deg) scale(1)` }], { duration: dur, easing: 'ease-in-out' });
    setTimeout(() => { d.innerHTML = dieFace(v); }, dur * 0.45);   // the new side shows at the top of the hop
  };
  btn.addEventListener('pointerenter', () => { if (timer) return; timer = setInterval(step, 500); step(); });
  btn.addEventListener('pointerleave', stop); btn.addEventListener('click', stop);
}
function noMoveReason(P, dice) {
  const ds = dice[0] === dice[1] ? [dice[0]] : dice.slice().sort((a, b) => b - a), roll = `<b>${diceText(dice)}</b>`;
  if (P[25] > 0) {
    const pts = ds.map(d => `your ${25 - d}-point (for the ${d})`);   // where a checker from the bar enters with d
    return `You rolled ${roll}. Your ${P[25] > 1 ? 'checkers' : 'checker'} on the bar must come in first, but the computer holds ` +
      `${ds.length > 1 ? 'both entry points' : 'the entry point'}: ${pts.join(' and ')}.`;
  }
  return `You rolled ${roll}. Every move would land on a point the computer holds, so ` +
    `${ds.length > 1 ? `neither the ${ds[0]} nor the ${ds[1]}` : `no ${ds[0]}`} can be played.`;
}
function removeOne(arr, v) { const i = arr.indexOf(v); const a = arr.slice(); a.splice(i, 1); return a; }
function canReach(Q, rem, need) {
  const ts = S.ts;
  if (need === 0) return ts.finals.has(E.key(Q));
  const mk = E.key(Q) + '|' + rem.join('') + '|' + need;
  const c = ts.memo.get(mk); if (c !== undefined) return c;
  let ok = false; const tried = new Set();
  for (const d of rem) {
    if (tried.has(d)) continue; tried.add(d);
    const rem2 = removeOne(rem, d);
    for (let s = 25; s >= 1 && !ok; s--) { const r = E.step(Q, s, d); if (r && canReach(r.P, rem2, need - 1)) ok = true; }
    if (ok) break;
  }
  ts.memo.set(mk, ok); return ok;
}
/* Points this checker can reach with one or more dice, each with the steps to get there. A point reached in several
   ways that end differently (one order hits the computer's blot on the way, the other doesn't) is left out, so the player
   decides by playing the dice one at a time; such points are listed in res.amb. */
function destinations(src) {
  const ts = S.ts, res = new Map(), need0 = ts.maxUsed - ts.played.length, ends = new Map();
  const cost = st => { let h = 0, d = 0; st.forEach((s, i) => { if (s[2] && i < st.length - 1) h++; d += s[3]; }); return h * 100 + st.length * 10 + d * 0.01; };
  function dfs(Q, rem, cur, steps, need) {
    const tried = new Set();
    for (const d of rem) {
      if (tried.has(d)) continue; tried.add(d);
      const r = E.step(Q, cur, d); if (!r) continue;
      const rem2 = removeOne(rem, d);
      if (!canReach(r.P, rem2, need - 1)) continue;
      const st = steps.concat([[cur, r.to, r.hit, d]]);
      const ek = E.key(r.P); if (!ends.has(r.to)) ends.set(r.to, new Set()); ends.get(r.to).add(ek);
      const prev = res.get(r.to);
      if (!prev || cost(st) < cost(prev)) res.set(r.to, st);
      if (r.to > 0 && need - 1 > 0) dfs(r.P, rem2, r.to, st, need - 1);
    }
  }
  if (need0 > 0) dfs(S.g.P, ts.rem, src, [], need0);
  res.amb = new Set();
  for (const [to, ks] of ends) if (ks.size > 1) { res.delete(to); res.amb.add(to); }
  return res;
}
function selectSrc(src, quiet) {
  const d = destinations(src);
  if (!d.size) { if (!quiet) toast('That checker has no legal move.'); clearSel(); return false; }
  S.sel = src; S.dests = d; render(); updateUI(); return true;
}
function clearSel() { S.sel = null; S.dests = null; S.hover = null; render(); updateUI(); }
async function doHumanPath(path, instant) {
  const ts = S.ts, g = S.g;
  S.busy = true; S.sel = null; S.dests = null; S.hover = null; S.hv = null; $('board').style.cursor = '';
  ts.hist.push({ P: g.P.slice(), rem: ts.rem.slice(), played: ts.played.length, used: g.dice ? g.dice.used.slice() : null });
  for (const st of path) {
    await animStep(0, st[0], st[3], instant);
    ts.rem = removeOne(ts.rem, st[3]); ts.played.push(st);
  }
  S.busy = false;
  if (ts.played.length === ts.maxUsed) {
    if (g.dice) g.dice.used = g.dice.used.map(() => true);
    render();
    if (ST.autoDone) return finishHumanMove(false);
  } else if (g.P[25] > 0) selectSrc(25, true);
  updateUI();
}
function onUndo() {
  const ts = S.ts; if (!ts || !ts.hist.length || S.busy) return;
  const h = ts.hist.pop(); S.g.P = h.P; ts.rem = h.rem; ts.played.length = h.played; if (h.used) S.g.dice.used = h.used;
  S.sel = null; S.dests = null; render(); updateUI();
  if (S.g.P[25] > 0) selectSrc(25, true);
}
async function finishHumanMove(forced) {
  if (S.practice) return practiceCheckMove();
  const g = S.g, ts = S.ts; if (!ts) return;
  S.busy = true; S.sel = null; S.dests = null; g.phase = 'review'; updateUI();
  const userKey = E.key(g.P);
  setLogText(lastHumanLi, E.fmtMove(ts.played));
  if (!forced && ts.cands.length > 1) keepForReview(lastHumanLi, ts, g.P);
  if (g.P[0] === 15) { S.busy = false; return bearoffWin(0); }
  saveGame(null, 'cpu');   // the move is final: a reload goes on with the computer's turn
  if (forced || ts.cands.length <= 1) { coachReset(); S.rating = null; updateRating(); }
  if (!forced && ts.cands.length > 1) {
    status('Checking your move…'); await nextFrame();
    const an = await Calc.call('analyzePlay', [ts.start, ts.dice[0], ts.dice[1], ctxFor(0), userKey]);
    if (an && !an.forced && an.user) {
      let res = judgePlay(an, ts);
      if (res && res.promise) res = await res.promise;
      if (res === 'back') { S.busy = false; return takeBack(); }
    }
  }
  S.busy = false;
  g.phase = 'cpu'; S.ts = null;
  cpuTurn();
}
function takeBack() {
  const ts = S.ts, g = S.g;
  g.P = ts.start.slice(); ts.rem = ts.dice[0] === ts.dice[1] ? [ts.dice[0], ts.dice[0], ts.dice[0], ts.dice[0]] : [ts.dice[0], ts.dice[1]];
  ts.played = []; ts.hist = []; g.dice.used = g.dice.used.map(() => false);
  g.phase = 'move'; S.preview = null; $('banner').hidden = true; $('controls').hidden = false;
  if (S.lastJudge) { removeStat(S.lastJudge.loss, S.lastJudge.sev, S.lastJudge.tag); S.lastJudge = null; }
  S.rating = null; S.streak = S.streakPrev || 0; setVerdict({ note: 'Move taken back: find a stronger play.' });
  setLogText(lastHumanLi, '', null);
  status(`Try again: find a stronger way to play <b>${diceText(ts.dice)}</b>.`, 4000);
  render(); updateUI(); saveGame(ts.dice);
  if (g.P[25] > 0) selectSrc(25, true);
}

/* ---------- coach: checker play ---------- */
function severity(loss) { return loss < 0.005 ? 'best' : loss < 0.04 * strict() ? 'good' : loss < BLUNDER() ? 'inaccuracy' : 'blunder'; }
function addStat(loss, sev, tag) {
  for (const st of [S.stats, S.gstats || (S.gstats = newStats()), LSTATS.total, todayStats()]) bumpStats(st, loss, sev, 1, tag);
  saveLStats(); updateStats();
}
function removeStat(loss, sev, tag) {
  for (const st of [S.stats, S.gstats || (S.gstats = newStats()), LSTATS.total, todayStats()]) bumpStats(st, loss, sev, -1, tag);
  saveLStats(); updateStats();
}
/* luck: match winning chances gained by your rolls minus those gained by the computer's (the opening roll isn't counted) */
function addLuck(side, P, a, b) {
  const st = [S.stats, S.gstats];
  Calc.call('rollLuck', [P, a, b, ctxFor(side)]).then(v => {
    if (!isFinite(v)) return;
    for (const x of st) if (x) x.luck = (x.luck || 0) + (side === 0 ? v : -v);
    updateStats();
  }).catch(() => { /* no luck figure for this roll */ });
}
function luckText(v) { const n = Math.round((v || 0) * 100); return n > 0 ? `+${n}%` : n < 0 ? `−${-n}%` : '0%'; }
/* matches won and lost per level; a match given up for a new one counts as lost */
function countResult(won) {
  const m = S.practice ? S.practice.stash.match : S.match, g = S.practice ? S.practice.stash.g : S.g; if (!m || m.counted) return;
  if (!won && !(m.score[0] + m.score[1]) && g && g.phase === 'opening') return;   // nothing rolled yet
  m.counted = true;
  const l = LSTATS.levels || (LSTATS.levels = {}), r = l[ST.level] || (l[ST.level] = { w: 0, l: 0 });
  if (won) r.w++; else r.l++;
  saveLStats(); updateStats();
}
function winRate(lv) { const r = (LSTATS.levels || {})[lv]; return r && r.w + r.l ? { n: r.w + r.l, w: r.w, p: r.w / (r.w + r.l) } : null; }
/* error rate per period, oldest first: days while there are fewer than three weeks of play, then weeks */
function trendPoints() {
  const days = Object.keys(LSTATS.days).filter(k => LSTATS.days[k].dec > 0).sort(); if (!days.length) return { unit: 'day', pts: [] };
  const at = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const weekly = at(days[days.length - 1]) - at(days[0]) > 20 * 864e5, map = new Map();
  for (const k of days) {
    const d = at(k); if (weekly) d.setDate(d.getDate() - (d.getDay() + 6) % 7);
    const key = dayKey(d), e = map.get(key) || { d, dec: 0, loss: 0 }; e.dec += LSTATS.days[k].dec; e.loss += LSTATS.days[k].loss; map.set(key, e);
  }
  return { unit: weekly ? 'week' : 'day', pts: [...map.values()].filter(e => e.dec >= 10).slice(-26).map(e => ({ d: e.d, dec: e.dec, er: Math.max(0, e.loss) / e.dec * 500 })) };
}
function trendHTML() {
  const { unit, pts } = trendPoints();
  if (pts.length < 2) return '<p>Your error rate over time appears here once you have played on two different days, with at least 10 decisions on each.</p>';
  const W = 520, H = 190, l = 34, r = 14, t = 14, b = 28, mx = Math.max(10, Math.ceil(Math.max(...pts.map(p => p.er)) / 5) * 5);
  const x = i => l + i * (W - l - r) / (pts.length - 1), y = v => t + (1 - v / mx) * (H - t - b), dt = d => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const step = mx > 40 ? 20 : mx > 20 ? 10 : 5; let g = '';
  for (let v = 0; v <= mx; v += step) g += `<line x1="${l}" x2="${W - r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${l - 7}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  const first = pts[0], last = pts[pts.length - 1];
  g += `<text x="${l}" y="${H - 8}">${dt(first.d)}</text><text x="${W - r}" y="${H - 8}" text-anchor="end">${dt(last.d)}</text>`;
  g += `<polyline points="${pts.map((p, i) => `${x(i).toFixed(1)},${y(p.er).toFixed(1)}`).join(' ')}"/>` +
    pts.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.er).toFixed(1)}" r="4.5"><title>${unit === 'week' ? 'Week of ' : ''}${dt(p.d)}: ${p.er.toFixed(1)} (${p.dec} decisions)</title></circle>`).join('');
  const k = Math.max(1, Math.floor(pts.length / 2)), avg = a => a.reduce((q, p) => q + p.er * p.dec, 0) / a.reduce((q, p) => q + p.dec, 0);
  const was = avg(pts.slice(0, k)), now = avg(pts.slice(-k)), d = now - was;
  return `<p>Your error rate per ${unit}. Lower is better.</p><svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="Error rate per ${unit}, from ${first.er.toFixed(1)} to ${last.er.toFixed(1)}">${g}</svg>` +
    `<p>${Math.abs(d) < 0.5 ? `Steady: about ${now.toFixed(1)} throughout.` : d < 0 ? `<b>You’re improving:</b> ${now.toFixed(1)} in the most recent half, ${was.toFixed(1)} before.` : `Your recent error rate is ${now.toFixed(1)}, up from ${was.toFixed(1)} before.`}</p>`;
}
/* kinds of mistakes: how much each costs per 100 decisions, the last 30 days next to before */
function kindsHTML() {
  const cut = dayKey(Date.now() - 29 * 864e5), sum = f => { const o = { dec: 0, tags: {} }; for (const [k, st] of Object.entries(LSTATS.days)) if (f(k) && st.tags) { o.dec += st.dec; for (const [t, [n, l]] of Object.entries(st.tags)) { const e = o.tags[t] || (o.tags[t] = [0, 0]); e[0] += n; e[1] += l; } } return o; };
  const now = sum(k => k >= cut), old = sum(k => k < cut), all = [...new Set([...Object.keys(now.tags), ...Object.keys(old.tags)])];
  if (!all.length) return '<p>The kinds of mistakes you make appear here, counted from now on.</p>';
  const per = (o, t) => (o.tags[t] ? o.tags[t][0] : 0) / o.dec * 100, cost = t => ((now.tags[t] || [0, 0])[1]) + ((old.tags[t] || [0, 0])[1]);
  const cell = (o, t) => o.dec ? per(o, t).toFixed(1) : '–';
  return '<p>Inaccuracies and blunders per 100 decisions, costliest kind first.</p><table class="ertable kinds"><thead><tr><th></th><th>Before</th><th>Last 30 days</th></tr></thead><tbody>' +
    all.sort((a, b) => cost(b) - cost(a)).slice(0, 10).map(t => {
      const d = now.dec >= 50 && old.dec >= 50 ? per(now, t) - per(old, t) : 0;
      return `<tr><th scope="row">${esc(typeName(t))}</th><td>${cell(old, t)}</td><td class="er">${cell(now, t)}${Math.abs(d) >= 0.5 ? ` <span class="${d < 0 ? 't-good' : 't-bad'}" title="${d < 0 ? 'Fewer than before' : 'More than before'}">${d < 0 ? '↓' : '↑'}</span>` : ''}</td></tr>`;
    }).join('') + '</tbody></table>';
}
function matchesHTML() {
  const rows = LEVEL_ORDER.map(lv => { const r = winRate(lv); return `<tr><th scope="row">${LEVEL_NAMES[lv]}</th><td>${r ? r.n : 0}</td><td>${r ? r.w : 0}</td><td class="er">${r ? Math.round(r.p * 100) + '%' : '–'}</td></tr>`; }).join('');
  return `<table class="ertable"><thead><tr><th></th><th>Matches</th><th>Won</th><th>Win rate</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="nums">Counted since this overview was added. Starting a new match before the current one is finished counts as a loss.</p>
    <p><b>Your luck:</b> ${luckText((S.gstats || {}).luck)} this game, ${luckText(S.stats.luck)} this match.</p>
    <p class="nums">Luck is what the dice did to your chances of winning the match: how much better your rolls were than average, minus the computer’s. It says nothing about how well you played.</p>`;
}
async function openErrorRates() {
  if (dlgOpen || cfOpen) { toast('Close the open panel first.'); return; }
  let tab = 'rate';
  for (;;) {
    const tabs = '<div class="ptabs">' + [['rate', 'Error rate'], ['trend', 'Trend'], ['kinds', 'Mistakes'], ['matches', 'Matches & luck']].map(([k, l]) => `<button type="button" data-value="tab:${k}" aria-pressed="${k === tab}">${l}</button>`).join('') + '</div>';
    const rows = [['game', 'This game', S.gstats || newStats()], ['match', 'This match', S.stats], ['week', 'Last 7 days', weekStats()], ['total', 'All time', LSTATS.total]];
    const html = tabs + (tab === 'trend' ? trendHTML() : tab === 'kinds' ? kindsHTML() : tab === 'matches' ? matchesHTML() : '<p>Average equity you give up per decision, times 500. Lower is better.</p>' +
      '<table class="ertable"><thead><tr><th></th><th class="hide-s">Decisions</th><th class="hide-s">Inaccuracies</th><th>Blunders</th><th>Error rate</th><th></th></tr></thead><tbody>' +
      rows.map(([k, l, st]) => `<tr><th scope="row">${l}</th><td class="hide-s">${st.dec}</td><td class="hide-s">${st.inacc}</td><td>${st.blund}</td><td class="er">${prText(st)}</td><td><button type="button" class="linkbtn" data-value="reset:${k}"${st.dec ? '' : ' disabled'}>Reset</button></td></tr>`).join('') +
      '</tbody></table><p class="nums">As a guide: under 5 is expert, under 8 advanced, under 12 solid club level, under 18 casual.</p>');
    const v = await dialog({ title: 'Your progress', cls: 'progress', html, buttons: [{ label: 'Close', value: null, primary: true, esc: true }] });
    if (v && String(v).startsWith('tab:')) { tab = String(v).slice(4); continue; }
    if (!v || !String(v).startsWith('reset:')) return;
    const k = String(v).slice(6);
    const what = { game: 'this game', match: 'this match', week: 'the last 7 days', total: 'all time' }[k];
    const extra = k === 'total' ? ' This also clears the last 7 days, the trend and the kinds of mistakes; your match results are kept.' : k === 'week' ? ' Your all-time figures are kept.' : k === 'match' ? ' The current game’s figures are kept.' : '';
    if (await confirmBox(`Reset the error rate for ${what}?`, `Decisions, inaccuracies and blunders for ${what} go back to zero.${extra} This can’t be undone.`, 'Reset', 'Cancel')) {
      const fresh = st => Object.assign(newStats(), st && st.luck ? { luck: st.luck } : null);
      if (k === 'game') S.gstats = fresh(S.gstats);
      else if (k === 'match') S.stats = fresh(S.stats);
      else if (k === 'week') { const cut = dayKey(Date.now() - 6 * 864e5); for (const d of Object.keys(LSTATS.days)) if (d >= cut) delete LSTATS.days[d]; saveLStats(); }
      else { LSTATS = Object.assign({}, LSTATS, { total: newStats(), days: {} }); saveLStats(); }
      updateStats();
    }
  }
}
function updateStats() {
  const st = S.stats; $('stDec').textContent = st.dec; $('stInc').textContent = st.inacc; $('stBlu').textContent = st.blund;
  $('stPR').textContent = prText(st);
  const r = winRate(ST.level);
  $('stLuck').innerHTML = `Luck this match: <b>${luckText(st.luck)}</b>${r ? ` · Won at ${LEVEL_NAMES[ST.level]}: <b>${Math.round(r.p * 100)}%</b> of ${plural(r.n, 'match').replace('matchs', 'matches')}` : ''}`;
}
const COACH_INTRO = '<p class="intro">I check every move and cube decision you make. When you blunder, I stop the game and show you what went wrong and why.</p>';
function coachReset() { $('coachBody').innerHTML = COACH_INTRO; $('hintSec').hidden = true; setVerdict(null); }
/* the short verdict below the board on narrow screens (renderGlance); not during practice, which keeps the game's */
function setVerdict(v) { if (!S.practice) { S.verdict = v; glanceSoon(); } }
function coach(level, title, html, v) {   // v: what the short verdict needs for a move (judgePlay)
  if (level) setVerdict(v || { level, title, text: html.replace(/<[^>]*>/g, '') });
  $('coachBody').innerHTML = level ? `<div class="fb ${level}"><h3>${esc(title)}</h3>${html}</div>` : html;
  if (level) markCoachNew(level);
}
function probsLine(pr) { return `${pct(pr[0])} to win the game, ${pct(pr[1])} gammon wins, ${pct(pr[3])} gammon losses`; }
function judgePlay(an, ts) {
  const loss = Math.max(0, an.loss), sev = severity(loss), wrong = sev === 'inaccuracy' || sev === 'blunder';
  const reasons = wrong ? buildExplanation(an, ts) : null, tag = wrong ? tagFor(reasons) : null;
  addStat(loss, sev, tag); S.lastJudge = { loss, sev, tag };
  const um = E.fmtMove(ts.played), bm = E.fmtMove(an.best.steps);
  S.streakPrev = S.streak || 0;
  S.streak = sev === 'best' ? S.streakPrev + 1 : 0;
  let record = false;
  if (S.streak > (LSTATS.bestStreak || 0)) { LSTATS.bestStreak = S.streak; saveLStats(); record = S.streak >= 3; }
  S.rating = { sev, um, bm, loss, streak: S.streak, record }; updateRating();
  if (sev === 'inaccuracy' || sev === 'blunder') { const gs = S.gstats || (S.gstats = newStats()); if (!gs.worst || loss > gs.worst.loss) gs.worst = { loss, um, bm }; }
  const mark = { best: ['✓✓', 'best', 'Best move'], good: ['✓', 'good', 'Good move'], inaccuracy: ['?', 'warn', 'Inaccuracy'], blunder: ['??', 'bad', 'Blunder'] }[sev];
  setLogText(lastHumanLi, um, mark);
  const verdict = { level: sev, title: mark[2], um, bm, start: Array.from(ts.start), steps: an.best.steps };
  setVerdict(verdict);
  saveGame(null, 'cpu');   // with its rating counted
  const u = an.user;
  if (sev === 'best') {
    coach('best', 'Best move', `<p><span class="mv">${esc(um)}</span> is the strongest play${an.count > 8 ? ` out of ${an.count} options` : ''}.</p><p class="nums">${probsLine(u.probs2)}.</p>`, verdict);
    return 'go';
  }
  if (sev === 'good') {
    const strictNote = loss < 0.04 ? `, but the difference is tiny (${loss.toFixed(3)})` : ` (${loss.toFixed(3)} better). That is close enough at ${LEVEL_NAMES[ST.level]} level; an expert would call it ${loss < 0.08 ? 'an inaccuracy' : 'a blunder'}`;
    coach('good', 'Good move', `<p>You played <span class="mv">${esc(um)}</span>. The engine prefers <span class="mv">${esc(bm)}</span>${strictNote}.</p><p class="nums">${probsLine(u.probs2)}.</p>`, verdict);
    return 'go';
  }
  savePosition({ type: 'move', P: ts.start, dice: ts.dice.slice(), your: um, loss, sev, tag });
  const dm = (an.best.mwc2 - u.mwc2) * 100;
  const title = sev === 'blunder' ? 'Blunder' : 'Inaccuracy';
  coach(sev, title, explainShort(reasons, an, um, bm, loss, dm) +
    `<p><button class="linkbtn" data-show-best>${xLevel() === 'easy' ? 'Show the better play' : 'Show the stronger play'}</button></p>`, verdict);
  const sb = document.querySelector('[data-show-best]');
  const startCopy = ts.start.slice(), steps = an.best.steps;
  if (sb) sb.onclick = () => { if (!S.busy && !S.preview) previewOnly(startCopy, steps, `Stronger play: ${bm}`); };
  const alert = ST.alerts !== 'off' && (sev === 'blunder' || ST.alerts === 'all');
  if (!alert) return 'go';
  return { promise: blunderDialog(sev, um, bm, reasons, u, an, ts, loss, dm) };
}


/* ---------- practice: replay your own mistakes ---------- */
const PKEY = 'bgcoach.practice';
let PR = loadPractice();
function loadPractice() { try { const v = JSON.parse(localStorage.getItem(PKEY)); if (v && Array.isArray(v.items)) return v; } catch (e) { /* ignore */ } return { v: 1, counter: 0, items: [] }; }
function savePractice() { try { localStorage.setItem(PKEY, JSON.stringify(PR)); } catch (e) { /* storage full or blocked */ } }
function snapCtx() { const m = S.match, g = S.g; return { length: m.length, score: m.score.slice(), crawfordDone: m.crawfordDone, crawford: !!g.crawford, cube: g.cube, owner: g.owner }; }
function savePosition(rec) {
  if (S.practice || rec.sev !== 'blunder') return;   // only blunders are worth drilling
  rec.ctx = Object.assign(snapCtx(), rec.ctxOverride); delete rec.ctxOverride; rec.P = Array.from(rec.P);
  const id = [rec.type, rec.role || '', rec.P.join(','), rec.dice ? rec.dice.slice().sort().join('') : '', rec.ctx.score.join('-'), rec.ctx.length, rec.ctx.cube, rec.ctx.owner].join('|');
  const ex = PR.items.find(it => it.id === id);
  if (ex) { Object.assign(ex, { your: rec.your, loss: rec.loss, sev: rec.sev, tag: rec.tag, streak: 0, due: PR.counter, at: Date.now() }); ex.wrong++; }
  else {
    PR.items.push(Object.assign({ id, at: Date.now(), streak: 0, wrong: 1, right: 0, due: PR.counter }, rec));
    const same = PR.items.filter(it => it.tag === rec.tag);
    if (same.length > PER_TYPE) { const drop = same.find(it => it.streak >= 2) || same[0]; PR.items.splice(PR.items.indexOf(drop), 1); }
  }
  savePractice(); updatePracticeBtn();
}
const PER_TYPE = 15, ROUND = 5;
(function prune() { const n = PR.items.length; PR.items = PR.items.filter(it => it.sev === 'blunder'); if (PR.items.length !== n) savePractice(); })();
const TAG_NAMES = { hit: 'Leaving shots the computer hits', double: 'Leaving two blots to be hit', dance: 'Letting the computer in from the bar',
  point: 'Letting the computer make key points', escape: 'Letting the computer’s back checkers escape', misshit: 'Missing a hit', makept: 'Not making key points',
  broke: 'Breaking points you had made', keepprime: 'Breaking your prime', prime: 'Not building a prime', race: 'Racing and bearing off', stack: 'Stacking checkers', gammon: 'Gammon risk',

  deep: 'Playing checkers too deep', back: 'Leaving back checkers behind', flex: 'Leaving few good rolls for your next turn', positional: 'Positional judgement' };
function tagFor(x) {
  if (x.primeLeads) return 'keepprime';
  if (x.stories.length) return x.stories[0].kind;
  if (x.whyLeads) return WHY_TAG[x.why.kind];
  const r = x.general[0] || '';
  if (/^The stronger play hits|^Don’t hold on .* to hit/.test(r)) return 'misshit';
  if (/^The stronger play keeps a \d-point prime|^Keep /.test(r)) return 'keepprime';
  if (/builds a \d-point prime/.test(r)) return 'prime';
  if (/^The stronger play makes|^Don’t hold on /.test(r)) return 'makept';
  if (/sends a checker deep/.test(r)) return 'deep';
  if (/escapes a back checker/.test(r)) return 'back';
  if (/breaks your|gives up your anchor/.test(r)) return 'broke';
  if (/race|bear off/i.test(r)) return 'race';
  if (/piles|Stacked/.test(r)) return 'stack';
  if (/gammon/.test(r)) return 'gammon';
  if (/^Your move leaves|too loose/.test(r)) return 'hit';
  return 'positional';
}
function practiceCounts() { const learned = PR.items.filter(it => it.streak >= 2).length; return { all: PR.items.length, learned, open: PR.items.length - learned }; }
function typeName(tag) { return TAG_NAMES[tag] || tag; }
function practiceTypes() {
  const m = new Map();
  for (const it of PR.items) { const t = m.get(it.tag) || { tag: it.tag, name: typeName(it.tag), all: 0, open: 0 }; t.all++; if (it.streak < 2) t.open++; m.set(it.tag, t); }
  return [...m.values()].sort((a, b) => b.open - a.open || b.all - a.all);
}
function updatePracticeBtn() {
  const b = $('btnPractice'); if (!b) return;
  const n = practiceCounts().open;
  b.classList.toggle('on', !!S.practice);
  document.querySelector('.coach').classList.toggle('practicing', !!S.practice);
  b.innerHTML = S.practice ? 'Stop practice' : 'Practice' + `<span class="pdot"${n ? ' title="You have positions to practise"' : ' style="visibility:hidden"'} aria-hidden="true"></span>`;
  b.setAttribute('aria-label', S.practice ? 'Stop practice' : n ? 'Practice (positions waiting)' : 'Practice');
}
function plural(n, w) { return `${n} ${w}${n === 1 ? '' : 's'}`; }
/* the type picker; resolves to a tag, '*' for a mix, 'clear', or null */
async function choosePracticeType(again) {
  const types = practiceTypes(), pc = practiceCounts();
  const rows = types.map(t => `<button type="button" class="ptype" data-value="tag:${esc(t.tag)}"><span class="pn">${esc(t.name)}</span><span class="pc">${t.open ? `${t.open} to learn` : 'all learned'}${t.all > t.open ? `, ${t.all - t.open} learned` : ''}</span></button>`).join('');
  const mix = types.length > 1 ? `<button type="button" class="ptype mix" data-value="tag:*"><span class="pn">A random mix of everything</span><span class="pc">${pc.open} to learn</span></button>` : '';
  const v = await dialog({ inline: !!again, title: again ? 'Pick what to practise next' : 'Practise your blunders',
    html: `<p>Pick a kind of mistake and you’ll get up to ${ROUND} of your own positions of that kind, chosen at random. A position counts as learned once you get it right twice in a row.</p><div class="ptypes">${rows}${mix}</div>` +
      (again ? '' : '<p class="nums">Your current game is paused and comes back exactly as it was when you stop practising. Only blunders are saved here, at most ' + PER_TYPE + ' of each kind.</p>'),
    buttons: again ? [{ label: 'Back to your game', value: 'stop', primary: true }] : [{ label: 'Cancel', value: null, esc: true }, { label: 'Clear saved positions', value: 'clear' }] });
  return v;
}
function buildRound(tag) {
  const pool = PR.items.filter(it => tag === '*' || it.tag === tag);
  const open = pool.filter(it => it.streak < 2), src = (open.length ? open : pool).slice();
  for (let i = src.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [src[i], src[j]] = [src[j], src[i]]; }
  return src.slice(0, ROUND);
}
async function togglePractice() {
  if (S.practice) {
    if (dlgOpen) { toast('Use the buttons below the board to finish this position first.'); return; }
    return exitPractice();
  }
  if (dlgOpen || S.preview || S.busy) { toast('Finish the current action first.'); return; }
  if (!PR.items.length) {
    await dialog({ title: 'Nothing to practise yet', html: '<p>Blunders you make in a game, cube decisions included, are saved here automatically. After a game or two, come back and replay them until you find the stronger play.</p>', buttons: [{ label: 'OK', value: 1, primary: true }] });
    return;
  }
  const v = await choosePracticeType(false);
  if (v === 'clear') {
    const c = await dialog({ title: 'Clear all saved positions?', html: `<p>This deletes all ${plural(PR.items.length, 'saved position')} and your progress on them. It can’t be undone.</p>`, buttons: [{ label: 'Keep them', value: 0, esc: true }, { label: 'Delete all', value: 1, primary: true }] });
    if (c) { PR = { v: 1, counter: 0, items: [] }; savePractice(); updatePracticeBtn(); toast('Saved positions cleared.'); }
    return;
  }
  if (!v || !String(v).startsWith('tag:')) return;
  S.practice = { stash: { match: S.match, g: S.g, ts: S.ts, lastCpu: S.lastCpu, coach: $('coachBody').innerHTML, hint: $('hintSec').hidden }, done: 0, right: 0 };
  updatePracticeBtn();
  startRound(String(v).slice(4));
}
function startRound(tag) {
  const p = S.practice;
  p.tag = tag; p.queue = buildRound(tag); p.idx = 0; p.done = 0; p.right = 0;
  nextPractice();
}
async function roundComplete() {
  const p = S.practice, t = practiceTypes().find(x => x.tag === p.tag), left = p.tag === '*' ? practiceCounts().open : (t ? t.open : 0);
  coach('', '', `<div class="fb practice"><h3>Round complete</h3><p>${p.right} of ${p.done} right.</p></div>`);
  const name = p.tag === '*' ? 'the mix' : typeName(p.tag);
  const v = await dialog({ inline: true, cls: p.right === p.done ? 'good' : '', title: 'Round complete',
    html: `<p>You got ${p.right} of ${p.done} right in ${esc(name)}. ${left ? `${plural(left, 'position')} of this kind still to learn.` : 'Everything of this kind is learned.'}</p>`,
    buttons: [{ label: 'Back to your game', value: 'stop' }, { label: 'Pick another kind', value: 'pick' }].concat(left ? [{ label: 'Another round', value: 'again', primary: true }] : []) });
  if (v === 'again') return startRound(p.tag);
  if (v === 'pick') {
    const w = await choosePracticeType(true);
    if (w && String(w).startsWith('tag:')) return startRound(String(w).slice(4));
  }
  exitPractice();
}
function exitPractice() {
  const st = S.practice.stash; S.practice = null;
  S.match = st.match; S.g = st.g; S.ts = st.ts; S.lastCpu = st.lastCpu;
  S.sel = null; S.dests = null; S.preview = null; S.busy = false;
  $('coachBody').innerHTML = st.coach; $('hintSec').hidden = st.hint;
  $('dialog').onclick = null;
  updateScore(); updatePracticeBtn(); render(); updateUI();
  if (S.g.phase === 'move' && S.ts && S.g.P[25] > 0) selectSrc(25, true);
  toast('Back to your game.');
}
function nextLabel() { const p = S.practice; return p && p.idx >= p.queue.length ? 'Finish round' : 'Next position'; }
function progressLine() {
  const p = S.practice;
  return `This round: ${p.right} of ${p.done} right, position ${Math.min(p.idx, p.queue.length)} of ${p.queue.length}.`;
}
function nextPractice() {
  const p = S.practice;
  if (p.idx >= p.queue.length) { roundComplete(); return; }
  const it = p.queue[p.idx++], c = it.ctx;
  p.item = it; p.attempted = false; p.peeked = false;
  PR.counter++; savePractice();
  S.match = { length: c.length, score: c.score.slice(), crawfordDone: c.crawfordDone, over: false, game: 0 };
  S.g = { P: Int8Array.from(it.P), cube: c.cube, owner: c.owner, turn: 0, phase: 'practice', dice: null, crawford: c.crawford, opening: null };
  S.ts = null; S.lastCpu = null; S.sel = null; S.dests = null; S.preview = null; S.busy = false;
  $('hintSec').hidden = true;
  updateScore();
  const when = new Date(it.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const ask = it.type === 'move' ? `Find the strongest play for <b>${diceText(it.dice)}</b>.` : it.role === 'double' ? 'You are on roll. Should you double?' : `The computer doubles to ${2 * c.cube}. Take or pass?`;
  const last = it.type === 'move' ? `Last time you played <span class="mv">${esc(it.your)}</span>.` : `Last time you ${esc(it.your)}.`;
  coach('', '', `<div class="fb practice"><h3>Practice: ${esc(p.tag === '*' ? 'a random mix' : typeName(p.tag))}</h3><p>${ask}</p><p class="nums">Position ${p.idx} of ${p.queue.length}. Saved ${esc(when)}, with the score at ${c.score[0]}–${c.score[1]} in a match to ${c.length}${c.cube > 1 ? `, cube on ${c.cube}` : ''}.${it.streak === 1 ? ' One more right answer and it counts as learned.' : ''}</p>` +
    `<p class="nums"><button type="button" class="linkbtn" data-reveal title="If you look, this attempt won’t count toward learning the position">Show my earlier mistake</button><span data-earlier hidden>${last} Peeking means this attempt won’t count toward learning it.</span></p></div>`);
  const rb = document.querySelector('[data-reveal]');
  if (rb) rb.onclick = () => { if (S.practice) S.practice.peeked = true; rb.hidden = true; const e = document.querySelector('[data-earlier]'); if (e) e.hidden = false; };
  if (it.type === 'move') {
    const d = it.dice;
    S.g.dice = { side: 0, vals: d[0] === d[1] ? [d[0], d[0], d[0], d[0]] : d.slice(), used: (d[0] === d[1] ? [0, 0, 0, 0] : [0, 0]).map(() => false) };
    startHumanMove(d.slice());
    status(`Practice: find the strongest play for <b>${diceText(d)}</b>.`, 5000);
  } else { render(); updateUI(); practiceCube(it); }
}
function recordAttempt(ok) {
  const p = S.practice, it = p.item; if (p.attempted) return; p.attempted = true;
  p.done++;
  if (ok && !p.peeked) { p.right++; it.right++; it.streak++; } else if (!ok) { it.wrong++; it.streak = 0; }
  it.due = PR.counter + (ok && !p.peeked ? 5 * it.streak : 3);
  savePractice(); updatePracticeBtn();
}
function attemptNote(ok) {
  const it = S.practice.item;
  if (!ok) return 'You’ll see this position again soon.';
  if (S.practice.peeked) return 'Right, but it doesn’t count toward learning this position because you looked at your earlier play. It will come back soon.';
  return it.streak >= 2 ? 'You’ve now learned this position.' : 'Get it right once more to mark it as learned.';
}
function strongerToggle(start, steps) {
  return { label: 'Show stronger play', action: el => {
    const showing = S.preview && S.preview.side === 0;
    $('dialog').querySelectorAll('.rollchip').forEach(c => c.setAttribute('aria-pressed', 'false'));
    if (showing) { S.preview = null; el.textContent = 'Show stronger play'; } else { S.preview = { P: start.slice(), steps, side: 0 }; el.textContent = 'Show my play'; }
    render(); updateUI();
  } };
}
async function practiceCheckMove() {
  const ts = S.ts, g = S.g; if (!ts) return;
  S.busy = true; S.sel = null; S.dests = null; g.phase = 'review'; updateUI(); status('Checking your play…');
  await nextFrame();
  const an = await Calc.call('analyzePlay', [ts.start, ts.dice[0], ts.dice[1], ctxFor(0), E.key(g.P)]);
  S.busy = false;
  if (!S.practice) return;
  const loss = an && an.user ? Math.max(0, an.loss) : 0, ok = loss < 0.02 * strict();
  recordAttempt(ok);
  const um = E.fmtMove(ts.played), bm = an.best ? E.fmtMove(an.best.steps) : um;
  let html, title, cls;
  if (ok) {
    title = 'Correct'; cls = 'good';
    html = `<p>${loss < 0.005 ? `<span class="mv">${esc(um)}</span> is the strongest play.` : `<span class="mv">${esc(um)}</span> is within ${loss.toFixed(3)} of the top choice, <span class="mv">${esc(bm)}</span>, so it counts as correct.`}</p>`;
  } else {
    title = loss >= BLUNDER() ? 'Still a blunder' : 'Not quite'; cls = loss >= BLUNDER() ? 'blunder' : 'inaccuracy';
    html = explainBody(buildExplanation(an, ts), an, um, bm, loss, (an.best.mwc2 - an.user.mwc2) * 100, true);
  }
  html += `<p class="nums">${attemptNote(ok)} ${progressLine()}</p>`;
  const buttons = ok ? [{ label: 'Stop practice', value: 'stop' }, { label: nextLabel(), value: 'next', primary: true }]
    : [strongerToggle(ts.start, an.best.steps), { label: 'Try again', value: 'retry' }, { label: 'Stop practice', value: 'stop' }, { label: nextLabel(), value: 'next', primary: true }];
  const pv = dialog({ inline: true, cls, title, html, buttons });
  if (!ok) wireRollChips(an, 'Show stronger play');
  const v = await pv;
  $('dialog').onclick = null; S.preview = null; render(); updateUI();
  if (v === 'stop') return exitPractice();
  if (v === 'retry') {
    g.P = ts.start.slice(); ts.rem = ts.dice[0] === ts.dice[1] ? [ts.dice[0], ts.dice[0], ts.dice[0], ts.dice[0]] : [ts.dice[0], ts.dice[1]];
    ts.played = []; ts.hist = []; g.dice.used = g.dice.used.map(() => false); g.phase = 'move';
    render(); updateUI(); status('Try again. This attempt won’t change your progress.', 3500);
    if (g.P[25] > 0) selectSrc(25, true);
    return;
  }
  nextPractice();
}
function lvlOf(loss) { return loss >= BLUNDER() ? 'blunder' : 'inaccuracy'; }
async function cubeVerdict(role, choice) {
  const g = S.g, c = g.cube, pl = n => plural(n, 'point');
  if (role === 'double') {
    const ctx = ctxFor(0), pr = await cubeEval(g.P, ctx), ca = E.cubeAnalysis(pr, ctx);
    const you = pct(ca.pD), cpu = pct(ca.pT), tp = pct(ca.tp), sl = scoreLine(ctx, 0);
    if (choice === 'double') {
      if (ca.action === 'double') return { ok: true, title: 'Right to double', text: ca.reason === 'cash' ? `The computer should pass: it wins only ${cpu} of the time and needs ${tp} to take.` : ca.reason === 'free' ? 'Doubling costs you nothing at this score.' : `You win ${you} of the time, enough to double, and the computer still has a take (it needs ${tp}).` };
      if (ca.reason === 'toogood') { const loss = Math.max(0, (ca.ND - ca.DP) * ca.scale); return { ok: loss < 0.03 * strict(), level: lvlOf(loss), title: 'Too good to double', text: cubeText('toogood', ca, `You win a gammon ${pct(ca.gD)} of the time. Playing on is worth more than cashing ${pl(c)} now. ${sl}`) }; }
      const loss = Math.max(0.01, 0.5 * cubeLoss(ca.pT - (ca.tp + ca.gap), ca));
      const lv = cubeLevel(loss, 0.04, ca.pT - (ca.tp + ca.gap));
      return { ok: lv === 'good', level: lv, title: lv === 'good' ? 'A little early, but acceptable' : 'Too early to double', text: cubeText('early', ca, `You win ${you} of the time. The computer has an easy take (it has ${cpu}, needs only ${tp}) and would then own the cube. ${sl}`) };
    }
    if (ca.action !== 'double') return { ok: true, title: ca.reason === 'toogood' ? 'Right to play on' : 'Right not to double', text: ca.reason === 'toogood' ? `You are too good to double: you win a gammon ${pct(ca.gD)} of the time, which is worth more than cashing now.` : ca.reason === 'dead' ? 'Winning this game already wins you the match, so doubling can’t help.' : `You win ${you} of the time. That isn’t enough to double yet, and the computer would have an easy take (it needs ${tp}).` };
    if (ca.reason === 'cash') { const lv = cubeLevel(0.5 * cubeLoss(ca.tp - ca.pT, ca), 0.04, ca.tp - ca.pT); return { ok: lv === 'good', level: lv, title: 'You should double', text: cubeText('cash', ca, `The computer has only ${cpu} and needs ${tp} to take, so it should pass. Rolling instead risks losing your market. ${sl}`) }; }
    if (ca.reason === 'free') return { ok: false, level: 'inaccuracy', title: 'You should double', text: cubeText('free', ca, 'Doubling costs you nothing at this score: the computer needs so few points that a bigger cube can’t hurt you.') };
    const inside = ca.tp + ca.gap - ca.pT;
    return { ok: inside < 0.03, level: 'inaccuracy', title: inside < 0.03 ? 'Close decision' : 'A good moment to double', text: inside < 0.03 ? `You win ${you} of the time and the computer still has a take (it has ${cpu}, needs ${tp}). Rolling is fine here; doubling would also be reasonable. ${sl}` : cubeText('window', ca, `You win ${you} of the time and the computer still has a take (it has ${cpu}, needs ${tp}). Doubling now makes it play on for higher stakes while you are the favourite. ${sl}`) };
  }
  const ctxD = ctxFor(1), pr = await cubeEval(E.swap(g.P), ctxD), ca = E.cubeAnalysis(pr, ctxD);
  const m = ca.takeMargin, lv = cubeLevel(cubeLoss(m, ca), 0.03, m), you = pct(ca.pT), tp = pct(ca.tp), sl = scoreLine(ctxFor(0), 0);
  if (choice === 'take') return m >= 0 || lv === 'good' ? { ok: true, title: m >= 0 ? 'Right to take' : 'A close take', text: `You win ${you} of the time and need ${tp} to take at this score.` }
    : { ok: false, level: lv, title: 'This is a pass', text: cubeText('take', ca, `You win only ${you} of the time, but a take needs ${tp}. Passing loses ${pl(c)}; taking risks ${2 * c} or more. ${sl}`) };
  return m <= 0 || lv === 'good' ? { ok: true, title: m <= 0 ? 'Right to pass' : 'A close pass', text: `You win only ${you} of the time and would need ${tp} to take.` }
    : { ok: false, level: lv, title: 'This is a take', text: cubeText('pass', ca, `You win ${you} of the time and need only ${tp} to take. Passing gives away ${pl(c)} for certain; taking keeps you in the game and you would own the cube. ${sl}`) };
}
async function practiceCube(it) {
  const g = S.g, c = g.cube, sl = scoreLine(ctxFor(0), 0);
  const choice = it.role === 'double'
    ? await dialog({ inline: true, title: 'Double or roll?', html: `<p>You are on roll${g.owner === 0 ? ' and own the cube' : ''}. ${sl} Do you offer a double to ${2 * c}?</p>`, buttons: [{ label: 'Stop practice', value: 'stop' }, { label: 'No double, roll', value: 'roll' }, { label: 'Double', value: 'double', primary: true }], noEsc: true })
    : await dialog({ inline: true, title: `The computer doubles to ${2 * c}`, html: `<p>${sl} If you pass, you lose ${plural(c, 'point')}. If you take, the game is worth ${2 * c} and you own the cube.</p>`, buttons: [{ label: 'Stop practice', value: 'stop' }, { label: 'Pass', value: 'pass' }, { label: 'Take', value: 'take', primary: true }], noEsc: true });
  if (choice === 'stop') return exitPractice();
  S.busy = true; status('Checking your decision…'); await nextFrame();
  const vd = await cubeVerdict(it.role, choice);
  S.busy = false;
  if (!S.practice) return;
  recordAttempt(vd.ok);
  const v = await dialog({ inline: true, cls: vd.ok ? 'good' : vd.level, title: vd.ok ? 'Correct' : 'Not quite',
    html: `<p><strong>${esc(vd.title)}.</strong> ${vd.text}</p><p class="nums">${attemptNote(vd.ok)} ${progressLine()}</p>`,
    buttons: (vd.ok ? [] : [{ label: 'Try again', value: 'retry' }]).concat([{ label: 'Stop practice', value: 'stop' }, { label: nextLabel(), value: 'next', primary: true }]) });
  if (v === 'stop') return exitPractice();
  if (v === 'retry') return practiceCube(it);
  nextPractice();
}

/* ---------- roll-by-roll explanations ---------- */
function rollLabel(r) { return `${r.a}-${r.b}`; }
function ptWord(p) { return p === 7 ? 'bar point' : p + '-point'; }
function rollList(st, chip) {
  const shown = st.rolls.slice(0, 5), more = st.rolls.length - shown.length;
  const parts = shown.map(r => chip ? `<button type="button" class="rollchip" data-roll="${r.i}" aria-pressed="false" title="Show the computer’s answer to ${rollLabel(r)} after your play">${rollLabel(r)}</button>` : rollLabel(r));
  const list = parts.length === 1 ? parts[0] : parts.slice(0, -1).join(', ') + (more ? ', ' : ' and ') + parts[parts.length - 1];
  return list + (more ? ` and ${more} more` : '') + ` (${st.n} of 36 rolls)`;
}
function storyText(st, chip) {
  const R = rollList(st, chip);
  let t;
  if (st.kind === 'hit') {
    const wh = st.where.length ? ` ${st.whereAll ? 'on' : 'mostly on'} your ${st.where.length === 1 ? st.where[0] + '-point' : st.where[0] + '- and ' + st.where[1] + '-points'}` : '';
    t = `After your play, the computer hits you with ${R}${wh}. After the stronger play, its best answer to those same rolls doesn’t hit.`;
    if (st.closeout.length) t += ` With ${st.closeout.map(rollLabel).join(' and ')} it even closes you out.`;
  } else if (st.kind === 'double') t = `After your play, ${R} let the computer hit two of your checkers. After the stronger play, those rolls hit only one.`;
  else if (st.kind === 'dance') t = `After the stronger play, ${R} leave the computer stuck on the bar. After your play, it comes in with them.`;
  else if (st.kind === 'point') t = `After your play, ${R} let the computer make its ${ptWord(st.point)}. After the stronger play, its best answer to those rolls doesn’t.`;
  else t = `After your play, ${R} let the computer escape a back checker. After the stronger play, its best answer to those rolls doesn’t.`;
  return t + (st.share >= 0.5 ? ' This is most of the difference between the two plays.' : st.share >= 0.3 ? ' This is a large part of the difference.' : '');
}
function buildExplanation(an, ts) {
  const u = an.user, b = an.best;
  const reasons = E.explainMove(ts.start, Object.assign({}, u, { probs: u.probs2 }), Object.assign({}, b, { probs: b.probs2 }), ctxFor(0));
  const rs = E.rollStories(u, b);
  const hasHit = rs.stories.some(st => st.kind === 'hit' || st.kind === 'double');
  const general = reasons.filter(r => !(hasHit && /^(Your move leaves|Your hit is too loose|The stronger play accepts more risk)/.test(r)))
    .filter(r => !/^The difference is positional/.test(r) || !rs.stories.length);
  const pr = E.primeStory(ts.start, u, b), broken = pr && pr.kind !== 'release';
  // the prime is the main reason unless the stronger play also hits, or mostly avoids being hit
  const primeLeads = !!broken && !pr.hits && (!rs.stories.length || (pr.was.len >= 5 || pr.escU > pr.escB) && shotsOf(u.detail) - shotsOf(b.detail) < 6);
  if (pr) {
    const same = r => {   // what the prime reason already says
      if (/^The stronger play (keeps|builds) a \d-point prime/.test(r)) return true;
      const m = /^Your move breaks your .*?(\d+)-point/.exec(r); return !!m && +m[1] >= pr.was.lo && +m[1] <= pr.was.hi;
    };
    if (broken) for (let i = general.length - 1; i >= 0; i--) if (same(general[i])) general.splice(i, 1);
    general.splice(broken && pr.hits && /^The stronger play hits/.test(general[0] || '') ? 1 : 0, 0, primeText(pr, u, b));
  }
  // nothing concrete so far (no roll of the computer's, no rule, or only the gammon chances, which say what but not why)
  const isVague = r => /^The difference is positional|raises your risk of losing a gammon|keeps more gammon chances|accepts more risk|^In a pure race the goal/.test(r);
  const vague = !rs.stories.length && !pr && isVague(general[0] || '');
  const why = vague ? E.whyStory(ts.start, { pos: u.pos, probs: u.probs2 }, { pos: b.pos, probs: b.probs2 }) : null;
  if (why) {
    if (/^The difference is positional|^In a pure race the goal/.test(general[0])) general.shift();
    general.unshift(whyText(why));
    for (let i = general.length - 1; i > 0; i--) if (/^In a pure race(, bear off| the goal)/.test(general[i]) || why.kind === 'deep' && /sends a checker deep/.test(general[i])) general.splice(i, 1);
  } else if (vague) { const k = general.findIndex(r => !isVague(r)); if (k > 0) general.unshift(general.splice(k, 1)[0]); }   // a plain rule before the gammon chances
  return { stories: rs.stories, general: general.slice(0, rs.stories.length ? 2 : 3), prime: pr, primeLeads, why, whyLeads: !!why };
}
/* ---------- keeping a prime (E.primeStory) ---------- */
const runName = r => `${r.hi}- to ${r.lo}-points`;
const heldName = n => `${n === 1 ? 'one' : n} of the computer’s checkers`;
function escapeText(pr) {
  const { escU: a, escB: c, was, user } = pr, it = pr.held === 1 ? 'it' : 'one of them';
  if (a > c) return c ? `Now ${it} can get out with ${a} of the computer’s 36 rolls, instead of ${c}.` : `Now ${it} can get out with ${a} of the computer’s 36 rolls; after the stronger play, with none.`;
  if (was.len >= 6 && pr.best.len >= 6 && user.len < 6) return `Nothing gets past six in a row; ${user.len >= 3 ? `behind ${user.len} in a row` : 'now'} ${it} can escape later.`;
  return '';
}
function primeText(pr, u, b) {
  const { was, user, best } = pr;
  if (pr.kind === 'release') return `Don’t hold on to your whole prime here: the stronger play gives up part of it (your ${runName(was)}) ${pr.hits ? 'to hit' : 'to make another point in your home board'}, and that is worth more.`;
  const left = user.len >= 3 ? `leaves only ${user.len} in a row` : 'breaks it up';
  const kept = best.lo === was.lo && best.hi === was.hi ? 'the stronger play keeps it whole'
    : pr.kind === 'keep' && best.lo < was.lo && best.hi >= was.lo ? `the stronger play moves it forward in one piece, to your ${runName(best)}` : `the stronger play still has ${best.len}`;
  const risk = !pr.hits && shotsOf(b.detail) > shotsOf(u.detail) ? 'The stronger play leaves more shots, but holding the prime is worth that risk.' : '';
  return [`Keep your prime: your ${runName(was)} in a row held ${heldName(pr.held)}. Your move ${left}; ${kept}.`, escapeText(pr), risk].filter(Boolean).join(' ');
}
/* the same for a beginner */
function primePlain(pr, u, b) {
  const it = pr.held === 1 ? 'it' : 'one of them', a = pr.escU, c = pr.escB;
  return `You had ${pr.was.len} points in a row, a wall with ${heldName(pr.held)} behind it. Your play breaks it up; the better play keeps ${pr.kind === 'most' ? 'more of it' : 'it whole'}.` +
    (a > c ? ` Now ${it} can get past with ${rollsOf36(a)}${c ? `, instead of ${c}` : ''}.` : '') +
    (!pr.hits && shotsOf(b.detail) > shotsOf(u.detail) ? ' The better play is a bit riskier, but the wall is worth it.' : '');
}
function primeTerse(pr) {
  if (!pr || pr.kind === 'release') return '';
  return `Prime ${pr.user.len} long, stronger play ${pr.best.len}${pr.escU > pr.escB ? `; escapes ${pr.escU}/36, stronger play ${pr.escB}/36` : ''}`;
}
/* ---------- a plain difference between the two plays (E.whyStory), when nothing else says why ---------- */
const WHY_TAG = { off: 'race', home: 'race', blot: 'hit', deep: 'deep', board: 'makept', out: 'back', make: 'flex' };
const times = n => n === 1 ? 'one checker' : `${n} checkers`;
function whyText(w) {
  if (w.kind === 'off') return `The stronger play takes ${times(w.b)} off, yours ${w.u ? 'only ' + times(w.u) : 'none'}. Bearing off comes first when it costs you nothing.`;
  if (w.kind === 'home') return `Bring your outside checkers home first: the stronger play uses ${w.n} more ${w.n === 1 ? 'pip' : 'pips'} for that, while yours ${w.n === 1 ? 'spends it' : 'spends them'} inside your home board. ` +
    (w.save ? 'You can’t bear off until every checker is home, and one checker off saves the gammon.' : 'You can’t bear off until every checker is home, so moves inside your home board are mostly wasted now.');
  if (w.kind === 'blot') return `Think of your next roll: after your play ${w.u} of your 36 rolls force you to leave a checker alone, after the stronger play ${w.b || 'none'}${w.b ? '' : ' do'}. While the computer can still hit you, clear your points safely.`;
  if (w.kind === 'deep') return w.n > 2 ? `Your move puts another checker on your ${w.pt}-point, which now holds ${w.n}. Two are enough to hold a point; ${w.n === 3 ? 'the third is out of play that deep, where it' : 'the others are out of play that deep, where they'} can’t help you block or make new points.`
    : `Your move plays a checker deep, to your ${w.pt}-point. It is out of play there: checkers never move back, so it can’t help you make better points any more.`;
  if (w.kind === 'board') return `The stronger play leaves you with ${w.b} points in your home board, yours with ${w.u}. Each one makes it harder for a checker you hit to come back in, and gives your own checkers a safe place to land.`;
  if (w.kind === 'out') return `Think of your next roll: after the stronger play, ${w.b} of your 36 rolls can bring a back checker out of the computer’s home board, after yours ${w.u || 'none'}. The longer they wait, the harder it gets.`;
  return `Think of your next roll: after the stronger play, ${w.b} of your 36 rolls can make a useful new point, after yours ${w.u || 'none'}. Place your spare checkers so that many rolls work well.`;
}
/* the same for a beginner */
function whyPlain(w) {
  if (w.kind === 'off') return `The better play takes ${times(w.b)} off the board; yours takes off ${w.u ? 'only ' + times(w.u) : 'none'}.`;
  if (w.kind === 'home') return `You can only start taking checkers off when all of them are in your home board. The better play brings the ones outside closer; yours moves checkers that were already home.${w.save ? ' Taking one off in time saves you from losing double points.' : ''}`;
  if (w.kind === 'blot') return `After your play, ${w.u} of your 36 possible rolls next turn force you to leave a checker alone, where it can be hit. After the better play, ${w.b ? 'only ' + w.b : 'none'}${w.b ? '' : ' do'}.`;
  if (w.kind === 'deep') return w.n > 2 ? `You put checker number ${w.n} on your ${w.pt}-point. Two are enough to keep that point; the extra ones have almost nowhere left to go.`
    : `You moved a checker almost to the end of the board, to your ${w.pt}-point. Checkers can’t move back, so it can’t do much for you there.`;
  if (w.kind === 'board') return `After the better play you hold ${w.b} points in your home board; after yours ${w.u}. The more you hold, the harder it is for the computer to come back in when you hit it.`;
  if (w.kind === 'out') return `Your back checkers need to get away. After the better play, ${w.b} of your 36 possible rolls next turn can bring one out; after yours ${w.u ? 'only ' + w.u : 'none'}.`;
  return `After the better play, ${w.b} of your 36 possible rolls next turn can make a new point; after yours ${w.u ? 'only ' + w.u : 'none'}.`;
}
function whyTerse(w) {
  if (w.kind === 'off') return `Checkers off ${w.u}, stronger play ${w.b}`;
  if (w.kind === 'home') return `Pips used to bring checkers home: ${w.n} fewer than the stronger play`;
  if (w.kind === 'blot') return `Next roll leaves a blot ${w.u}/36, stronger play ${w.b}/36`;
  if (w.kind === 'deep') return w.n > 2 ? `Checker ${w.n} on your ${w.pt}-point: out of play` : `Checker on your ${w.pt}-point: out of play`;
  if (w.kind === 'board') return `Home points ${w.u}, stronger play ${w.b}`;
  if (w.kind === 'out') return `Next roll gets a back checker out ${w.u}/36, stronger play ${w.b}/36`;
  return `Next roll makes a point ${w.u}/36, stronger play ${w.b}/36`;
}
/* Expert: numbers only, so nothing for a buried checker */
function whyLine(w) {
  return !w || w.kind === 'deep' || w.kind === 'home' ? '' : w.kind === 'off' ? `Off ${w.u} vs ${w.b}` : w.kind === 'board' ? `Home points ${w.u} vs ${w.b}`
    : `${w.kind === 'blot' ? 'Next roll leaves a blot' : w.kind === 'out' ? 'Next roll gets a back checker out' : 'Next roll makes a point'} ${w.u}/36 vs ${w.b}/36`;
}
function explanationHTML(x, chip, gHead) {
  let h = '';
  if (x.stories.length) {
    h += `<h3 class="sub">What the computer can do next</h3><ul class="why">${x.stories.map(st => `<li>${storyText(st, chip)}</li>`).join('')}</ul>`;
    if (chip) h += `<p class="pvnote" id="pvNote">Click a roll to see the computer’s answer on the board.</p>`;
  } else h += `<p class="pvnote">The difference doesn’t come from a few specific rolls by the computer; it is about how your position develops over the next turns.</p>`;
  if (x.general.length) h += `<h3 class="sub">${gHead || 'General principles'}</h3><ul class="why">${x.general.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`;
  return h;
}
function firstReason(x) { return x.stories.length && !x.primeLeads ? storyText(x.stories[0], false) : (x.general[0] || ''); }
function wireRollChips(an, toggleBtnLabel, base) {   // base: what the board shows when no roll is pressed (a review)
  const d = $('dialog');
  d.onclick = e => {
    const el = e.target.closest && e.target.closest('.rollchip'); if (!el) return;
    const i = +el.dataset.roll, r = an.user.detail[i], on = el.getAttribute('aria-pressed') === 'true';
    d.querySelectorAll('.rollchip').forEach(c => c.setAttribute('aria-pressed', 'false'));
    const tb = d.querySelector('.acts button'); if (tb) tb.textContent = toggleBtnLabel;
    const note = $('pvNote');
    if (on) { S.preview = base || null; if (note) note.textContent = 'Click a roll to see the computer’s answer on the board.'; }
    else {
      d.querySelectorAll(`.rollchip[data-roll="${i}"]`).forEach(c => c.setAttribute('aria-pressed', 'true'));
      S.preview = { P: an.user.pos.slice(), steps: r.steps, side: 1 };
      if (note) note.textContent = `Board: your play, then the computer’s best answer to ${rollLabel(r)}${r.steps.length ? ': ' + E.fmtMove(r.steps.map(([f, t, h, d]) => [f === 25 ? 25 : 25 - f, t === 0 ? 0 : 25 - t, h, d])) : ', which cannot move'}. Click the roll again to hide it.`;
    }
    render(); updateUI();
  };
}
/* ---------- explanations by level ----------
   The level sets how the coach explains, as well as how strictly it judges: Beginner gets plain words, one reason and
   one tip; Intermediate what the computer can do next, one principle and the win and gammon chances; Advanced shot
   counts, the top 3 plays and equity; Expert numbers only, like an analysis program. */
function xLevel() { return LEVEL_NAMES[ST.level] ? ST.level : 'medium'; }
const pct0 = x => Math.round(x * 100) + '%';
function shotsOf(det) { return det ? det.reduce((t, r) => t + (r.ev.hits.length ? r.w : 0), 0) : 0; }
function rollsOf36(n) { return `${n} of its 36 rolls${n >= 19 ? ', more often than not' : n >= 9 ? `, about one time in ${Math.round(36 / n)}` : ''}`; }
function plainReason(x, an) {
  if (x.primeLeads) return primePlain(x.prime, an.user, an.best);
  if (x.whyLeads) return whyPlain(x.why);
  const st = x.stories[0];
  if (!st) return x.general[0] ? esc(x.general[0]) : 'The better play leaves you in a stronger position for the next few turns.';
  const su = shotsOf(an.user.detail), sb = shotsOf(an.best.detail);
  if (st.kind === 'hit' || st.kind === 'double') {
    const t = su > sb ? `Your play leaves checkers on their own where the computer can hit them: it hits with ${rollsOf36(su)}. After the better play, ${sb ? 'only ' + sb : 'none'} of its rolls hit.`
      : `With ${rollsOf36(st.n)} the computer hits one of your checkers. After the better play, those rolls don’t hit.`;
    return t + (st.kind === 'double' ? ' With some rolls it can even hit two.' : '');
  }
  if (st.kind === 'dance') return `The computer has a checker on the bar. After the better play it stays stuck there with ${rollsOf36(st.n)}; after your play it comes in.`;
  if (st.kind === 'point') return `After your play, the computer can make its ${ptWord(st.point)} with ${rollsOf36(st.n)}. Every point it makes is one more your checkers can’t land on.`;
  return `After your play, the computer can bring a back checker to safety with ${rollsOf36(st.n)}. The better play keeps it trapped.`;
}
const TIPS = {
  keepprime: 'Points in a row are your strongest weapon. Move your other checkers first, and open the wall only when you must.',
  hit: 'A checker on its own can be hit and sent back to the start. Leave as few of them as you can where the computer can reach them.',
  double: 'Leaving two checkers open at once is risky: the computer may hit both.',
  dance: 'When the computer has a checker on the bar, making points in your home board keeps it stuck there.',
  point: 'Don’t make it easy for the computer to build points: each one blocks your checkers.',
  escape: 'Keep the computer’s back checkers trapped behind your points; once they get away, your advantage shrinks.' };
const WHY_TIPS = {
  off: 'Once all your checkers are home, take one off whenever you can do it safely.',
  home: 'In a race, first bring every checker into your home board, using as little of the dice as you can inside it.',
  blot: 'While the computer can still hit you, clear your points from the back and try to keep an even number of checkers on the last two.',
  deep: 'Keep your checkers in front of the computer’s back checkers, where they block, for as long as you can.',
  board: 'Points in your home board pay off later: every checker you hit has to get past them.',
  out: 'Start moving your back checkers early, before the computer builds a wall in front of them.',
  make: 'Before you finish your move, look ahead: which rolls would be good for you next turn? Leave yourself many of them.' };
function plainNums(u, b) {
  const [uw, bw] = [u.probs2[0], b.probs2[0]], [ul, bl] = [u.probs2[3], b.probs2[3]], [ug, bg] = [u.probs2[1], b.probs2[1]];
  if (bw - uw >= 0.01 || (bl - ul < 0.01 && ug - bg < 0.01)) return `Your chance to win this game: ${pct0(uw)} instead of ${pct0(bw)}.`;
  if (ul - bl >= bg - ug) return `Your chance to lose a gammon (double points): ${pct0(ul)} instead of ${pct0(bl)}.`;
  return `Your chance to win a gammon (double points): ${pct0(ug)} instead of ${pct0(bg)}.`;
}
function chipsOf(st, chip) {
  const shown = st.rolls.slice(0, 5).map(r => chip ? `<button type="button" class="rollchip" data-roll="${r.i}" aria-pressed="false" title="Show the computer’s answer to ${rollLabel(r)} after your play">${rollLabel(r)}</button>` : rollLabel(r));
  return shown.join(' ') + (st.rolls.length > 5 ? ' …' : '');
}
function terseLines(x, an, chip) {
  const su = shotsOf(an.user.detail), sb = shotsOf(an.best.detail);
  const pt = primeTerse(x.prime), ls = x.stories.map(st => {
    const R = chipsOf(st, chip);
    if (st.kind === 'hit') return su > sb ? `Return shots ${su}/36, stronger play ${sb}/36: ${R}` : `Hits ${st.n}/36 that miss after the stronger play: ${R}`;
    if (st.kind === 'double') return `Double hits ${st.n}/36: ${R}`;
    if (st.kind === 'dance') return `Enters with ${st.n}/36 that dance after the stronger play: ${R}`;
    if (st.kind === 'point') return `Makes its ${ptWord(st.point)} ${st.n}/36: ${R}`;
    return `Escapes a back checker ${st.n}/36: ${R}`;
  });
  if (pt) ls.splice(x.primeLeads ? 0 : ls.length, 0, pt);
  if (x.whyLeads) ls.push(whyTerse(x.why));
  return ls;
}
function primeLine(pr) {
  if (!pr || pr.kind === 'release') return '';
  return `Prime ${pr.user.len} vs ${pr.best.len}` + (pr.escU > pr.escB ? `, escapes ${pr.escU}/36 vs ${pr.escB}/36` : '');
}
function shotsLine(an) {
  const su = shotsOf(an.user.detail), sb = shotsOf(an.best.detail);
  return su || sb ? `Shots ${su}/36 vs ${sb}/36` : '';
}
function numbersLine(x, an) { return [shotsLine(an), primeLine(x.prime), whyLine(x.why)].filter(Boolean).join('. '); }
/* the top n plays, and yours below them if it isn't among them; full adds backgammons (Expert) */
function rankTable(an, n, full) {
  const uk = an.user && an.user.key, ui = an.ranked.findIndex(r => r.c.key === uk);
  const rows = an.ranked.slice(0, n).map((r, i) => [r, i]); if (ui >= n) rows.push([an.ranked[ui], ui]);
  const f = x => (x * 100).toFixed(1);
  const head = full ? '<th>W</th><th>G</th><th>BG</th><th>L G</th>' : '<th>Win</th><th>Gammon</th><th>Lose g.</th>';
  return `<table class="rank"><thead><tr><th>#</th><th class="pl">Play</th>${head}<th>Equity</th></tr></thead><tbody>` + rows.map(([r, i]) => {
    const p = r.c.probs2, cells = full ? [p[0], p[1], p[2], p[3]] : [p[0], p[1], p[3]];
    return `<tr${i === ui ? ' class="you" title="Your play"' : ''}><td>${i + 1}</td><td class="pl">${esc(E.fmtMove(r.c.steps))}</td>${cells.map(v => `<td>${f(v)}</td>`).join('')}<td>${i ? '−' + r.loss.toFixed(3) : 'best'}</td></tr>`;
  }).join('') + '</tbody></table>';
}
function gammonNote(short) {
  if (away(0) > S.g.cube) return '';
  return short ? ' Gammons don’t count for you.' : ` You need only ${plural(away(0), 'more point')}, so winning a gammon adds nothing here.`;
}
/* The explanation of a checker-play mistake at the current level; chip: rolls can be clicked to show the answer */
function explainBody(x, an, um, bm, loss, dm, chip) {
  const lv = xLevel(), u = an.user, b = an.best;
  if (lv === 'easy') {
    const tip = x.primeLeads ? TIPS.keepprime : x.whyLeads ? WHY_TIPS[x.why.kind] : x.stories.length ? TIPS[x.stories[0].kind] : '';
    return `<p>You played <span class="mv">${esc(um)}</span>. Better was <span class="mv">${esc(bm)}</span>.</p><p>${plainReason(x, an)}</p>` +
      (tip ? `<p class="coachTip"><b>Tip:</b> ${tip}</p>` : '') + `<p class="nums">${plainNums(u, b)}</p>`;
  }
  if (lv === 'medium') {
    return `<p>You played <span class="mv">${esc(um)}</span>. The stronger play is <span class="mv">${esc(bm)}</span>.</p>` +
      explanationHTML({ stories: x.stories.slice(0, 2), general: x.general.slice(0, 1) }, chip, 'General principle') +
      `<div class="cmp"><span></span><span class="h">Your play</span><span class="h">Stronger play</span>` +
      `<span class="h">Win game</span><span class="v">${pct(u.probs2[0])}</span><span class="v">${pct(b.probs2[0])}</span>` +
      `<span class="h">Win gammon</span><span class="v">${pct(u.probs2[1])}</span><span class="v">${pct(b.probs2[1])}</span>` +
      `<span class="h">Lose gammon</span><span class="v">${pct(u.probs2[3])}</span><span class="v">${pct(b.probs2[3])}</span></div>` +
      `<p class="nums">This costs ${dm.toFixed(1)} points of match winning chances.${gammonNote(false)}</p>`;
  }
  if (lv === 'hard') {
    const ls = terseLines(x, an, chip);
    return (ls.length ? `<ul class="why terse">${ls.map(l => `<li>${l}</li>`).join('')}</ul>` + (chip && x.stories.length ? `<p class="pvnote" id="pvNote">Click a roll to see the computer’s answer on the board.</p>` : '') : '') +
      rankTable(an, 3, false) + `<p class="nums">−${dm.toFixed(1)}% match winning chances.${gammonNote(true)}</p>`;
  }
  const sl = numbersLine(x, an);
  return rankTable(an, 5, true) + `<p class="nums">${sl ? sl + '.' : ''}${gammonNote(true)}</p>`;
}
function explainTitle(sev, loss, dm) {
  const lv = xLevel(), w = sev === 'blunder' ? 'Blunder' : 'Inaccuracy';
  if (lv === 'hard') return `${w}: −${loss.toFixed(3)}`;
  if (lv === 'perfect') return `${w} −${loss.toFixed(3)} (−${dm.toFixed(1)}% MWC)`;
  return sev === 'blunder' ? 'That was a blunder' : 'That was an inaccuracy';
}
function showBestLabel() { const lv = xLevel(); return lv === 'easy' ? 'Show better play' : lv === 'perfect' ? 'Show best' : 'Show stronger play'; }
/* the coach panel's short version */
function explainShort(x, an, um, bm, loss, dm) {
  const lv = xLevel();
  if (lv === 'easy') return `<p>You played <span class="mv">${esc(um)}</span>. Better was <span class="mv">${esc(bm)}</span>.</p><p>${plainReason(x, an)}</p><p class="nums">${plainNums(an.user, an.best)}</p>`;
  if (lv === 'medium') return `<p>You played <span class="mv">${esc(um)}</span>. Stronger is <span class="mv">${esc(bm)}</span>.</p><p>${firstReason(x)}</p><p class="nums">Costs ${dm.toFixed(1)} points of match winning chances.</p>`;
  const sl = lv === 'hard' ? terseLines(x, an, false)[0] : numbersLine(x, an);
  return `<p><span class="mv">${esc(um)}</span> −${loss.toFixed(3)} (−${dm.toFixed(1)}% MWC). Best: <span class="mv">${esc(bm)}</span>.</p>` + (sl ? `<p class="nums">${sl}</p>` : '');
}
async function blunderDialog(sev, um, bm, reasons, u, an, ts, loss, dm) {
  const b = an.best;
  for (;;) {
    const SB = showBestLabel();
    const html = explainBody(reasons, an, um, bm, loss, dm, true) +
      `<div class="peekbar"><span id="peekText"></span><button type="button" class="linkbtn" data-unpeek>Back to the explanation</button></div>`;
    const clearChips = () => { $('dialog').querySelectorAll('.rollchip').forEach(c => c.setAttribute('aria-pressed', 'false')); const n = $('pvNote'); if (n) n.textContent = 'Click a roll to see the computer’s answer on the board.'; };
    const pv = dialog({ board: true, cls: sev + ' lv-' + xLevel(), title: explainTitle(sev, loss, dm), html,
      buttons: [{ label: SB, action: el => { const showingBest = S.preview && S.preview.side === 0; clearChips(); if (showingBest) { S.preview = null; el.textContent = SB; } else { S.preview = { P: ts.start.slice(), steps: b.steps, side: 0, label: `Showing the stronger play: ${bm}` }; el.textContent = 'Show my play'; } render(); } }, { label: 'Take back', value: 'back' }, { label: 'Continue', value: 'go', primary: true }] });
    wireRollChips(an, SB);
    const chipClick = $('dialog').onclick;
    $('dialog').onclick = e => {
      if (e.target.closest && e.target.closest('[data-unpeek]')) { S.preview = null; clearChips(); const tb = $('dialog').querySelector('.acts button'); if (tb) tb.textContent = SB; render(); updateUI(); return; }
      if (chipClick) chipClick(e);
    };
    const v = await pv;
    $('dialog').onclick = null; S.preview = null; render(); updateUI();
    if (v === 'show') {
      const v2 = await previewChoice(ts.start, b.steps, `Stronger play: ${bm}`,
        [{ label: 'Explain again', value: 'again' }, { label: 'Take back', value: 'back' }, { label: 'Continue', value: 'go', primary: true }]);
      if (v2 === 'again') continue;
      return v2;
    }
    return v;
  }
}

/* preview helpers */
function previewChoice(P, steps, label, buttons) { return hold(previewChoice0(P, steps, label, buttons)); }
function previewChoice0(P, steps, label, buttons) {
  return new Promise(res => {
    S.preview = { P: P.slice(), steps, side: 0 }; render(); updateUI();
    const bn = $('banner'); bn.innerHTML = `<p>${esc(label)}</p>`;
    const done = v => { bn.hidden = true; $('controls').hidden = false; S.preview = null; render(); updateUI(); unread(); res(v); };   // updateUI: Roll comes back
    buttons.forEach(b => {
      const el = document.createElement('button'); el.className = 'btn' + (b.primary ? ' primary' : ''); el.textContent = b.label;
      el.onclick = () => done(b.value);
      bn.appendChild(el);
    });
    $('controls').hidden = true; bn.hidden = false;
    const f = bn.querySelector('.primary') || bn.querySelector('button'); if (f) f.focus({ preventScroll: true });
  });
}
function previewOnly(P, steps, label) { return previewChoice(P, steps, label, [{ label: 'Back to the game', value: 'ok', primary: true }]); }

/* ---------- coach: cube ---------- */
function scoreLine(ctx, side) {
  const you = side === 0 ? ctx.myAway : ctx.oppAway, cpu = side === 0 ? ctx.oppAway : ctx.myAway;
  return `At this score you need ${you} point${you === 1 ? '' : 's'} and the computer needs ${cpu}.`;
}
function markOf(level) { return level === 'blunder' ? ['??', 'bad', 'Blunder'] : level === 'inaccuracy' ? ['?', 'warn', 'Inaccuracy'] : null; }
function levelOf(loss, lo) { return loss >= BLUNDER() ? 'blunder' : loss >= lo * strict() ? 'inaccuracy' : 'good'; }
/* A cube decision within CUBE_SLACK of the borderline is a close one, never a mistake (the winning chances themselves are
   only that accurate); beyond it, only the part past the slack counts for the rating. */
const CUBE_SLACK = 0.02;
function cubeLevel(loss, lo, margin) { const m = Math.abs(margin); return levelOf(m > CUBE_SLACK ? loss * (1 - CUBE_SLACK / m) : 0, lo); }
function cubeLoss(margin, ca) { return Math.abs(margin) * (ca.WT - ca.LT) * ca.scale; }
/* A cube mistake explained at the current level: Beginner in plain words, Expert in numbers (match winning chances of
   each choice), the other levels with `text`. kind: cash, free, window (a missed double), toogood, early (a wrong
   double), take, pass (a wrong take or pass; then ca is from the computer's side, as the doubler). */
function inTen(p) { const k = Math.round(p * 10); return k < 1 ? 'less than 1 game in 10' : k === 1 ? 'about 1 game in 10' : `about ${k} games in 10`; }
function cubeText(kind, ca, text, c = S.g.cube) {   // c: the cube before the double
  const lv = xLevel();
  if (lv === 'perfect') {
    if (kind === 'take' || kind === 'pass') return `Take ${pct(1 - ca.DT)} · pass ${pct(1 - ca.DP)} (your match winning chances). You win ${pct(ca.pT)}, need ${pct(ca.tp)}; gammon losses ${pct(ca.gD)}.`;
    return `No double ${pct(ca.ND)} · double/take ${pct(ca.DT)} · double/pass ${pct(ca.DP)} (match winning chances). Wins ${pct(ca.pD)}, gammons ${pct(ca.gD)}; take point ${pct(ca.tp)}.`;
  }
  if (lv !== 'easy') return text;
  return {
    cash: `You were so far ahead that the computer would have had to give up the game if you had doubled: it wins only ${inTen(ca.pT)} from here. By rolling on, you give it a chance to get back into the game.`,
    free: `Doubling can’t hurt you here: the computer needs only ${plural(away(1), 'point')} to win the match, so a bigger cube costs you nothing.`,
    window: `You were well ahead: you win ${inTen(ca.pD)} from here. Doubling now makes the computer play on for twice the points while you are the favourite.`,
    toogood: `You are so far ahead that you may well win a gammon (double points). If you double, the computer just gives up and you get only ${plural(c, 'point')}. Play on instead.`,
    early: `${ca.pD >= 0.5 ? `You are ahead, but not by enough to double yet: you win ${inTen(ca.pD)}.` : `You aren’t ahead: you win only ${inTen(ca.pD)} from here.`} The computer will happily take, and then it holds the cube and can double you back later.`,
    take: `The computer was too far ahead: you win only ${inTen(ca.pT)} from here. Giving up costs ${plural(c, 'point')}; playing on risks ${2 * c} or more.`,
    pass: `You still win ${inTen(ca.pT)} from here, which is enough to play on. Passing gives away ${plural(c, 'point')} for certain.`,
  }[kind] || text;
}
/* A verdict that opens no dialog: it is in the coach panel, which the end-of-game dialog covers and narrow screens keep in
   the drawer. So the end-of-game dialog repeats it (S.g.note), and while play goes on a short message names it. */
function cubeNote(level, title, text) { S.g.note = { level, title, text }; }
function noteHTML() { const n = S.g.note; return n ? `<div class="fb ${n.level} endnote"><h3>${esc(n.title)}</h3><p>${n.text}</p></div>` : ''; }
function noteToast() { const n = S.g.note; if (n) toast(n.level === 'good' ? `Coach: ${n.title.toLowerCase()}.` : `Coach: ${n.title.toLowerCase()} (${n.level}).`); S.g.note = null; }
async function cubeFeedback(sev, title, text, buttons, head) {
  addStat(sev.loss, sev.level, sev.level === 'good' ? null : title);
  coach(sev.level, title, `<p>${text}</p>`);
  const alert = ST.alerts !== 'off' && (sev.level === 'blunder' || (ST.alerts === 'all' && sev.level === 'inaccuracy'));
  if (!alert) { cubeNote(sev.level, title, text); return null; }
  return dialog({ board: true, cls: sev.level, title: head || (sev.level === 'blunder' ? 'Cube blunder' : 'Cube inaccuracy'), html: `<p><strong>${esc(title)}.</strong> ${text}</p>`, buttons });
}
async function coachNoDouble() {
  const ctx = ctxFor(0); await nextFrame();
  const pr = await cubeEval(S.g.P, ctx), ca = E.cubeAnalysis(pr, ctx);
  if (ca.action !== 'double') return null;
  const ack = S.g.cube + '/' + S.g.owner;
  if (S.g.missedAck === ack) return null;
  let level, loss, text;
  const you = pct(ca.pD), cpu = pct(ca.pT), tp = pct(ca.tp);
  if (ca.reason === 'cash') {
    loss = 0.5 * cubeLoss(ca.tp - ca.pT, ca); level = cubeLevel(loss, 0.04, ca.tp - ca.pT);
    text = cubeText('cash', ca, `You were strong enough to double the computer out. You win ${you} of the time${ctx.myAway > ctx.cube ? ` (gammons ${pct(ca.gD)})` : ''}; the computer has only ${cpu} and needs at least ${tp} to take. Rolling on risks losing your market: one good roll for the computer and your sure point is gone. ${scoreLine(ctx, 0)}`);
  } else if (ca.reason === 'free') {
    loss = 0.05; level = levelOf(loss, 0.04);   // an inaccuracy for Expert; lower levels aren't flagged
    text = cubeText('free', ca, S.match.crawfordDone && away(1) === 1
      ? 'After the Crawford game, the player who is behind should double at the first chance. The computer needs only one point, so a bigger cube can’t hurt you, and doubling early stops it from choosing its moment to pass.'
      : `Doubling costs you nothing here: the computer needs only ${away(1)} point${away(1) === 1 ? '' : 's'}, so losing a doubled game is no worse than losing this one.`);
  } else {
    if (ca.tp + ca.gap - ca.pT < 0.03) return null;
    loss = 0.03; level = levelOf(loss, 0.03);   // Expert only
    text = cubeText('window', ca, `This was a good moment to double. You win ${you} of the time and the computer still has a take (it has ${cpu}, needs ${tp}). Doubling now makes it play on for higher stakes while you are the favourite. ${scoreLine(ctx, 0)}`);
  }
  if (level === 'good') return null;
  S.g.missedAck = ack;
  text += ' If you keep rolling, I won’t flag this again in this game unless the cube changes.';
  savePosition({ type: 'cube', role: 'double', P: S.g.P, your: 'rolled without doubling', loss, sev: level, tag: 'Missed double' });
  const li = logLine(0, '', 'rolls, no double', markOf(level));
  const v = await cubeFeedback({ level, loss }, 'Missed double', text, [{ label: 'Double now', value: 'double' }, { label: 'Roll anyway', value: 'roll', esc: true, primary: true }]);
  S.g.note = null;
  if (v === 'double') { removeStat(loss, level, 'Missed double'); li.remove(); return 'double'; }
  return null;
}
async function onDouble() {
  const g = S.g; if (!g || !canDouble(0) || S.busy || S.preview || g.phase !== 'preroll') return;
  S.busy = true; updateUI();
  const ctx = ctxFor(0); await nextFrame();
  const pr = await cubeEval(g.P, ctx), ca = E.cubeAnalysis(pr, ctx);
  let level = 'good', loss = 0, title = 'Good double', text;
  const you = pct(ca.pD), cpu = pct(ca.pT), tp = pct(ca.tp);
  if (ca.action === 'double') {
    text = ca.reason === 'cash' ? `The computer should pass: it wins only ${cpu} of the time and needs ${tp} to take.`
      : ca.reason === 'free' ? 'Doubling costs you nothing at this score, so turning the cube is right.'
      : `You win ${you} of the time, which is enough to double, and the computer still has a take (it needs ${tp}).`;
  } else if (ca.reason === 'toogood') {
    loss = Math.max(0, (ca.ND - ca.DP) * ca.scale); level = levelOf(loss, 0.03);
    title = 'Too good to double';
    text = cubeText('toogood', ca, `You win a gammon ${pct(ca.gD)} of the time. Playing on is worth more than cashing now: if the computer passes you collect only ${g.cube} point${g.cube > 1 ? 's' : ''}. ${scoreLine(ctx, 0)}`);
  } else {
    loss = Math.max(0.01, 0.5 * cubeLoss(ca.pT - (ca.tp + ca.gap), ca)); level = cubeLevel(loss, 0.04, ca.pT - (ca.tp + ca.gap));
    title = 'Double too early';
    text = cubeText('early', ca, `You win ${you} of the time, not enough to double yet. The computer has an easy take (it has ${cpu}, needs only ${tp}) and then owns the cube, so it can redouble if the game turns. ${scoreLine(ctx, 0)}`);
  }
  g.note = null;
  if (level === 'good') { addStat(0, 'good'); coach('good', title, `<p>${text}</p>`); cubeNote('good', title, text); }
  else {
    savePosition({ type: 'cube', role: 'double', P: g.P, your: 'doubled', loss, sev: level, tag: title });
    const v = await cubeFeedback({ level, loss }, title, text, [{ label: 'Take it back', value: 'back' }, { label: 'Double anyway', value: 'go', primary: true }]);
    if (v === 'back') { removeStat(loss, level, title); S.busy = false; updateUI(); status('Double withdrawn. Roll when you are ready.', 2500); return; }
  }
  const L = E.LEVELS[ST.level];
  const prC = L.cubeDepth === CUBE_DEPTH ? pr : L.cubeDepth ? await Calc.call('evalBeforeRoll', [g.P, ctx, L.cubeDepth]) : E.evalBeforeRoll(g.P, ctx, 0);
  const caC = E.cubeAnalysis(noisy(prC, L.cubeNoise), ctx);
  logLine(0, '', `double to ${g.cube * 2}`, markOf(level));
  status('You offer a double…'); await sleep(700);
  if (caC.shouldTake) {
    g.cube *= 2; g.owner = 1;
    logLine(1, '', 'takes');
    g.note = null; toast(`The computer takes. The cube is on ${g.cube}. Coach: ${title.toLowerCase()}.`);
    S.busy = false; render(); updateUI(); saveGame();
    status(`The computer took. This game is now worth ${g.cube}. Roll the dice.`, 2500);
  } else {
    logLine(1, '', 'passes');
    S.busy = false;
    endGame(0, g.cube, 'pass');
  }
}
function noisy(o, s) {
  if (!s) return o;
  let u = 0, v = 0; while (!u) u = rng(); while (!v) v = rng();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  const w = Math.min(0.995, Math.max(0.005, o[0] + z * s)), kw = w / Math.max(1e-6, o[0]), kl = (1 - w) / Math.max(1e-6, 1 - o[0]);
  return Float64Array.of(w, Math.min(w, o[1] * kw), Math.min(w, o[2] * kw), Math.min(1 - w, o[3] * kl), Math.min(1 - w, o[4] * kl));
}
async function humanRespondToDouble() {
  const g = S.g, c = g.cube;
  cubeEval(E.swap(g.P), ctxFor(1));   // the coach's verdict is computed while the player decides
  const v = await boardQuestion({ title: `The computer doubles to ${2 * c}`, html: `<p>If you pass, you give up this game and the computer scores ${c} point${c > 1 ? 's' : ''}. If you take, play continues for ${2 * c} points and you own the cube, so only you can double next.</p><p class="nums">${scoreLine(ctxFor(0), 0)}</p>` + PEEK_LINK + peekBar(`The computer doubles to ${2 * c}. Take or pass?`),
    buttons: [{ label: 'Pass', value: 'pass' }, { label: 'Take', value: 'take', primary: true }], noEsc: true });
  const ctxD = ctxFor(1), ctx0 = ctxFor(0), owner0 = g.owner;
  // the answer is final at once: a reload during the coach's verdict goes on from it
  const li = logLine(0, '', v === 'take' ? 'take' : 'pass');
  if (v === 'take') { g.cube *= 2; g.owner = 0; render(); }
  const commit = () => saveGame(null, v === 'take' ? 'cpu' : 'cpuPass');
  commit();
  await nextFrame();
  const pr = await cubeEval(E.swap(g.P), ctxD), ca = E.cubeAnalysis(pr, ctxD);
  const m = ca.takeMargin, loss = cubeLoss(m, ca), you = pct(ca.pT), tp = pct(ca.tp);
  let level = 'good', title, text;
  if (v === 'take') {
    if (m >= 0) { title = 'Good take'; text = `You win ${you} of the time and need only ${tp} to take at this score.`; }
    else {
      level = cubeLevel(loss, 0.03, m); title = level === 'good' ? 'Close take' : 'Wrong take';
      const gRate = ca.gTt / Math.max(1e-6, 1 - ca.pT);
      text = `You took with ${you} winning chances, but at this score a take needs at least ${tp}.${gRate > 0.2 && away(1) > 2 * c ? ` The computer also wins a gammon ${pct(ca.gTt)} of the time, which would now cost you ${4 * c} points.` : ''} Passing loses ${c} point${c > 1 ? 's' : ''}; taking risks ${2 * c} or more. ${scoreLine(ctx0, 0)}`;
      text = level !== 'good' ? cubeText('take', ca, text, c) : `You win ${you} of the time and a take needs ${tp}. That is so close that taking is fine.`;
    }
  } else if (m <= 0) { title = 'Good pass'; text = `You win only ${you} of the time and would need ${tp} to take.`; }
  else {
    level = cubeLevel(loss, 0.03, m); title = level === 'good' ? 'Close pass' : 'Wrong pass';
    text = `You passed with ${you} winning chances, but at this score you need only ${tp} to take. Passing gives away ${c} point${c > 1 ? 's' : ''} for certain; taking keeps you in a game you win often enough, and you would own the cube. ${scoreLine(ctx0, 0)}`;
    text = level !== 'good' ? cubeText('pass', ca, text, c) : `You win ${you} of the time and need ${tp} to take. That is so close that passing is fine.`;
  }
  setLogText(li, v === 'take' ? 'take' : 'pass', markOf(level));
  g.note = null;
  if (level === 'good') { addStat(0, 'good'); coach('good', title, `<p>${text}</p>`); cubeNote('good', title, text); commit(); }
  else {
    savePosition({ type: 'cube', role: 'take', P: g.P, your: v === 'take' ? 'took' : 'passed', loss, sev: level, tag: title, ctxOverride: { cube: c, owner: owner0 } });
    commit();
    await cubeFeedback({ level, loss }, title, text, [{ label: 'Got it', value: 'ok', primary: true }]);
    commit();
  }
  if (v === 'take') noteToast();
  return { v };
}

/* ---------- computer turn ---------- */
const RESIGN_GAP = 4;   // computer turns without an offer to resign after the player declines one
/* How well the computer judges a lost game, by level. race, contact: it resigns below these winning chances; z: or when it is this
   far behind in a race; blur: how far off its idea of the gammon chances is (it may offer too much or too little, unless the
   result is certain); tol: match winning chances it gives away when it accepts your resignation. */
const RESIGN = { easy: { race: 0.0005, contact: 0.0005, z: 4.5, blur: 0.3, tol: 0.06 }, medium: { race: 0.004, contact: 0.002, z: 3.6, blur: 0.15, tol: 0.03 },
  hard: { race: 0.012, contact: 0.004, z: 2.9, blur: 0.05, tol: 0.01 }, perfect: { race: 0.012, contact: 0.004, z: 2.9, blur: 0, tol: 0.002 } };
const SURE = 0.0005;   // chances below this count as impossible, above 1 - SURE as certain
const KIND = ['', 'a single game', 'a gammon', 'a backgammon'];
async function cpuMaybeResign() {
  const g = S.g, c = g.cube, R = RESIGN[ST.level], pr = await Calc.call('evalBeforeRoll', [E.swap(g.P), ctxFor(1), 1]);
  const race = !E.contact(g.P), hp = E.pips(g.P, 0) + 2 * (15 - g.P[0]), cp = E.pips(g.P, 26);
  const z = (cp - hp - 4) / Math.sqrt(2.26 * (cp + hp));
  if (!(race ? (z > R.z || pr[0] < R.race) : pr[0] < R.contact)) return false;
  if (g.P[26] > 0) pr[3] = pr[4] = 0;   // it has borne off a checker: no gammon any more
  const need = away(0), blur = p => p < SURE || p > 1 - SURE ? p : p + (R.blur ? R.blur * (rng() + rng() + rng() - 1.5) * 2 : 0);
  let n = blur(pr[4]) > 0.5 ? 3 : blur(pr[3]) > 0.5 ? 2 : 1;
  while (n > 1 && (n - 1) * c >= need) n--;
  const more = n === 1 ? pr[3] : n === 2 ? pr[4] : 0, canGain = more > SURE && n * c < need;
  const extra = more >= 0.05 && canGain ? (xLevel() === 'easy' ? ' You might win more by playing on.' : ` If you play on, you win ${KIND[n + 1]} about ${pct(more)} of the time.`) : '';
  const pts = n * c, wins = pts >= need;
  // after a declined offer, wait RESIGN_GAP computer turns before offering the same (or less) again, unless playing on can't gain more:
  // then it simply resigns
  if (canGain && g.rsnAt != null && g.cpuN - g.rsnAt <= RESIGN_GAP && pts <= g.rsnPts) return false;
  const what = wins ? 'the match' : KIND[n], kind = ['', 'Single game', 'Gammon', 'Backgammon'][n], ptxt = plural(pts, 'point');
  // what it concedes, at a glance: the points, how they add up, the three kinds with its offer marked, and the new score
  const how = c > 1 ? `${kind} × cube ${c}` : kind, sc = S.match.score[0] + pts;
  const scale = [1, 2, 3].map(k => `<li class="${k === n ? 'on' : ''}">${['Single', 'Gammon', 'Backgammon'][k - 1]} <b>${k * c}</b></li>`).join('');
  const card = wins ? `<div class="rsn match"><div class="rsnPts"><b>Match</b></div><div class="rsnHow">You win ${S.match.length}–${S.match.score[1]}</div></div>`
    : `<div class="rsn"><div class="rsnPts"><b>${pts}</b> point${pts > 1 ? 's' : ''}</div><div class="rsnHow">${esc(how)}</div>`
    + `<ol class="rsnScale" aria-label="What the computer could concede, in points">${scale}</ol>`
    + `<div class="rsnScore">${canGain ? 'If you accept, the' : 'The'} score becomes <b>You ${sc} – ${S.match.score[1]} Computer</b> (first to ${S.match.length}).</div></div>`;
  if (!canGain) {   // playing on can't win more: nothing to decide, so it is a message
    logLine(1, '', wins ? 'resigns the match' : `resigns ${what} (${ptxt})`);
    await boardQuestion({ cls: 'good', title: `The computer resigns ${what}`, html: card + `<p class="nums">It can’t realistically win this game any more, and ${wins ? 'losing it loses the match' : 'you couldn’t win more by playing on'}.</p>` + PEEK_LINK + peekBar(`The computer resigns ${what}.`), buttons: [{ label: 'Continue', value: 'ok', primary: true, esc: true }] });
    g.note = null; S.busy = false; endGame(0, pts, 'resign');
    return true;
  }
  logLine(1, '', `offers to resign ${what} (${ptxt})`);
  const v = await boardQuestion({ cls: 'good', title: `The computer offers to resign ${what}`, html: card + `<p class="nums">It can no longer realistically win this game. Accept to take the points now, or decline and play on for more.${extra}</p>` + PEEK_LINK + peekBar(`The computer offers ${what}: ${ptxt}. Accept?`), buttons: [{ label: 'Decline and play on', value: 'no', esc: true }, { label: `Accept ${ptxt}`, value: 'ok', primary: true }] });
  const li = logLine(0, '', v === 'no' ? 'decline' : 'accept');
  if (v === 'no') { g.rsnAt = g.cpuN; g.rsnPts = pts; saveGame(); }
  await rateResignAnswer(v !== 'no', pts, n, pr, li);
  if (v === 'no') { noteToast(); saveGame(); status('You declined. The computer plays on.', 1800); return false; }
  S.busy = false; endGame(0, pts, 'resign');
  return true;
}
/* The coach on your answer to an offer to resign: the points now against playing on (pr: the computer's chances before its roll). */
async function rateResignAnswer(took, pts, n, pr, li) {
  const g = S.g, ctx = ctxFor(0), me = E.flip(pr), on = E.mwc(me, ctx), now = E.met(ctx.myAway - pts, ctx.oppAway, ctx.pc);
  const gain = (took ? now - on : on - now) * E.emgScale(ctx), loss = Math.max(0, -gain), level = levelOf(loss, 0.03);
  const more = n < 3 ? me[n] : 0, kind = KIND[Math.min(3, n + 1)], easy = xLevel() === 'easy', nums = easy ? '' : ` Accepting: ${pct(now)} to win the match; playing on: ${pct(on)}.`;
  const often = easy ? inTen(more) : pct(more) + ' of the time';
  let title, text;
  if (Math.abs(gain) < 0.005) { title = took ? 'Fine to accept' : 'Fine to play on'; text = took ? 'Playing on would have brought you nothing extra.' : 'It makes no real difference: you win the same by playing on.'; }
  else if (gain > 0) { title = took ? 'Right to accept' : 'Right to decline'; text = (took ? 'The points for certain are worth more than playing on.' : `You win ${kind} ${often} by playing on, so the offer was too low.`) + nums; }
  else {
    title = took ? (level === 'good' ? 'Close: accepting' : 'Accepted too little') : (level === 'good' ? 'Close: declining' : 'Should have accepted');
    text = (took ? `By playing on you win ${kind} ${often}, which is worth more than ${plural(pts, 'point')} now.` : `You win ${kind} only ${often} by playing on. That isn’t worth giving up ${plural(pts, 'sure point')} for.`) + nums;
  }
  g.note = null;
  if (level === 'good') { if (Math.abs(gain) >= 0.005) addStat(0, 'good'); coach('good', title, `<p>${text}</p>`); cubeNote('good', title, text); return; }
  setLogText(li, took ? 'accept' : 'decline', markOf(level));
  await cubeFeedback({ level, loss }, title, text, [{ label: 'Got it', value: 'ok', primary: true }], level === 'blunder' ? 'Resignation blunder' : 'Resignation inaccuracy');
}
/* When you can no longer win and what you lose is certain, playing on is pointless: suggest resigning exactly that, once per game and kind. */
async function suggestResign() {
  const g = S.g; if (S.practice || E.contact(g.P)) return;
  const pr = await Calc.call('evalBeforeRoll', [g.P, ctxFor(0), 1]);
  const sure = p => p > 1 - SURE, no = p => p < SURE;
  if (!no(pr[0])) return;
  let n = no(pr[3]) ? 1 : sure(pr[4]) ? 3 : sure(pr[3]) && no(pr[4]) ? 2 : 0;
  const c = g.cube, need = away(1);
  if (c >= need || (sure(pr[3]) && 2 * c >= need)) n = c >= need ? 1 : 2;   // the match is lost whatever happens
  if (!n || (g.rsgN || 0) >= n) return;
  if (S.g !== g || g.phase !== 'preroll' || S.busy || S.preview || dlgOpen || cfOpen || TOUR.open) return;
  g.rsgN = n; saveGame();
  const match = n * c >= need, what = match ? 'the match' : KIND[n], ptxt = plural(n * c, 'point');
  const v = await boardQuestion({ title: `Resign ${what}?`, html: `<p>You can’t win this game any more${n > 1 && !match ? `, and you can’t avoid losing ${KIND[n]}` : n === 1 && !match ? ', and you can’t lose more than a single game' : ''}. ${match ? 'That also decides the match.' : `Playing on changes nothing: it costs you ${ptxt} either way.`}</p>` + PEEK_LINK + peekBar(`Resign ${what}?`),
    buttons: [{ label: 'Play on', value: 'no', esc: true }, { label: match ? 'Resign the match' : `Resign (${ptxt})`, value: 'yes', primary: true }] });
  if (v !== 'yes' || S.g !== g || g.phase !== 'preroll') { render(); updateUI(); return; }
  logLine(0, '', match ? 'resign the match' : `resign (${ptxt})`);
  endGame(1, n * c, 'resign');
}
async function cpuTurn(resume) {   // resume 'double': after a reload, the computer's double is waiting for the answer; 'restore': a reload in its turn
  const g = S.g; if (g.phase === 'over') return;
  g.turn = 1; g.phase = 'cpu'; S.busy = true; render(); updateUI();
  if (resume === 'double') { if (await answerDouble()) return; }
  else {
    if (resume !== 'restore') g.cpuN = (g.cpuN || 0) + 1;   // a reload replays the same turn: don't count it twice
    saveGame();
    status('The computer is thinking…');
    await sleep(380);
    if (await cpuMaybeResign()) return;
    if (canDouble(1)) {
      const ctx = ctxFor(1), L = E.LEVELS[ST.level];
      await nextFrame();
      let pr = L.cubeDepth === CUBE_DEPTH ? await cubeEval(E.swap(g.P), ctx) : L.cubeDepth ? await Calc.call('evalBeforeRoll', [E.swap(g.P), ctx, L.cubeDepth]) : E.evalBeforeRoll(E.swap(g.P), ctx, 0);
      pr = noisy(pr, L.cubeNoise);
      const ca = E.cubeAnalysis(pr, ctx);
      if (ca.action === 'double') {
        logLine(1, '', `doubles to ${g.cube * 2}`);
        saveGame(null, 'cpuDouble');   // a reload asks the same question again
        if (await answerDouble()) return;
      }
    }
  }
  const a = rollDie(), b = rollDie();
  addLuck(1, E.swap(g.P), a, b);
  await rollAnim(1, a, b);
  await cpuPlay([a, b]);
}
async function answerDouble() {   // true when the player passed and the game is over
  const r = await humanRespondToDouble();
  if (r.v === 'pass') { S.busy = false; endGame(1, S.g.cube, 'pass'); return true; }
  render(); return false;
}
async function cpuPlay(dice) {
  const g = S.g; g.turn = 1; g.phase = 'cpu'; S.busy = true; updateUI(); saveGame(dice);
  status(`The computer rolled <b>${diceText(dice)}</b>…`);
  await nextFrame();
  const t0 = performance.now();
  const Pc = E.swap(g.P), L = E.LEVELS[ST.level];
  const searches = ST.level === 'perfect' || (L.deepBoc && E.bearoffContact(Pc));   // look-ahead runs in the worker
  const m = searches ? await Calc.call('chooseMove', [Pc, dice[0], dice[1], ctxFor(1), ST.level, null]) : E.chooseMove(Pc, dice[0], dice[1], ctxFor(1), ST.level, rng);
  const wait = 420 - (performance.now() - t0); if (wait > 0) await sleep(wait);
  const before = g.P.slice(); m.steps = E.highDieFirst(Pc, m.steps);   // the higher die first when the order doesn't matter
  if (!m.steps.length) { logLine(1, diceText(dice), 'cannot move'); status(`The computer rolled <b>${diceText(dice)}</b> and can’t move.`, 1400); await sleep(1300); }
  else {
    for (const st of m.steps) { await animStep(1, st[0], st[3]); await sleep(moveDur() ? 70 : 0); }
    logLine(1, diceText(dice), E.fmtMove(m.steps));
    S.lastCpu = { P: before, steps: m.steps };
  }
  if (g.P[26] === 15) { S.busy = false; return bearoffWin(1); }
  await sleep(moveDur() ? 90 : 125);   // after the last checker lands (and its 70 ms), your Roll appears: ~160 ms
  S.busy = false;
  beginHumanTurn();
  if (m.steps.length && !closedOutNow()) status(`The computer played <b>${E.fmtMove(m.steps)}</b>. Your turn.`, 3500);
  updateUI();
  if (m.steps.length && closedOutNow()) $('status').insertAdjacentHTML('afterbegin', `The computer played <b>${E.fmtMove(m.steps)}</b>. `);
}

/* ---------- game end ---------- */
function bearoffWin(side) {
  const P = side === 0 ? S.g.P : E.swap(S.g.P), o = E.outcome(P);
  const mult = o[2] ? 3 : o[1] ? 2 : 1;
  endGame(side, S.g.cube * mult, ['single', 'gammon', 'backgammon'][mult - 1]);
}
/* the player levels an error rate stands for, weakest first: [name, error rate from, down to] */
const RATINGS = [['Beginner', 30, 18], ['Casual', 18, 12], ['Intermediate', 12, 8], ['Advanced', 8, 5], ['Expert', 5, 2.5], ['World-class', 2.5, 0]];
function ratingBand(pr) { const i = RATINGS.findIndex(r => pr >= r[2]); return i < 0 ? RATINGS.length - 1 : i; }
/* where an error rate sits among those levels: the bands side by side, a marker in the right one */
function ratingScale(pr) {
  const k = ratingBand(pr), [name, hi, lo] = RATINGS[k], x = Math.min(0.96, Math.max(0.04, (hi - pr) / (hi - lo)));
  return `<div class="rscale" role="img" aria-label="Error rate ${pr.toFixed(1)}: ${name} level, on a scale from Beginner to World-class">` +
    RATINGS.map(([n, h, l], i) => `<span class="${i === k ? 'on' : ''}" title="${n}: ${i ? `${l} to ${h}` : `${l} or more`}">${i === k ? `<i style="left:${(x * 100).toFixed(0)}%"></i>` : ''}${n}</span>`).join('') + '</div>';
}
function statsSummaryHTML() {
  const g = S.gstats || newStats(), m = S.stats;
  const row = (l, b) => `<span class="h">${l}</span><span class="v">${b}</span>`;
  let h = '<div class="cmp one">' + row('Decisions checked', m.dec) + row('Best moves', m.best || 0) + row('Inaccuracies', m.inacc) + row('Blunders', m.blund) + '</div>';
  if (g.worst) h += `<p class="nums">Costliest mistake in the last game: <span class="mv">${esc(g.worst.um)}</span>, where <span class="mv">${esc(g.worst.bm)}</span> was ${g.worst.loss.toFixed(3)} better.</p>`;
  return h;
}
/* How well you played this match (so far), whatever the result, and what the dice did: over the match at its end, else in this game.
   The error rate itself is only shown at the end of the match. */
function playedHTML(won, over) {
  const st = S.stats; if (st.dec < 3) return '';
  const pr = Math.max(0, st.loss) / st.dec * 500, luck = (over ? st : S.gstats || {}).luck || 0, big = Math.abs(luck) >= 0.05;
  const q = pr < 5 ? 'Excellent play' : pr < 8 ? 'Strong play' : pr < 12 ? 'Solid play' : pr < 18 ? 'Uneven play' : 'Room to improve';
  const when = over ? '' : ' this game', dice = !big ? `The dice were about even${when}.` : `The dice were ${luck > 0 ? 'on your side' : 'against you'}${when} (${luckText(luck)}).`;
  const sum = !over ? '' : !won && pr < 8 ? (luck <= -0.05 ? ' You lost this one to the dice, not to your play.' : ' You lost, but you played well.') : won && pr >= 18 ? (luck >= 0.05 ? ' You won, with help from the dice.' : ' You won, but your moves can be much better.') : '';
  return `<div class="played ${pr < 8 ? 'hi' : pr < 18 ? 'mid' : 'lo'}"><b>${q}${over ? '' : ' so far'}</b>${over ? `<span>Your error rate this match: <strong>${pr.toFixed(1)}</strong></span>${ratingScale(pr)}` : ''}<span>${dice}${sum}</span></div>`;
}
async function endGame(winner, pts, how) {
  const g = S.g, m = S.match;
  g.phase = 'over'; S.ts = null; S.sel = null; S.dests = null; S.busy = false; render(); updateUI();
  m.score[winner] += pts; updateScore();
  const kind = how === 'gammon' ? 'a gammon' : how === 'backgammon' ? 'a backgammon' : how === 'pass' ? 'a passed double' : how === 'resign' ? 'by resignation' : 'a single game';
  logSep(`${winner === 0 ? 'You win' : 'The computer wins'} ${pts} point${pts > 1 ? 's' : ''} (${kind}).`);
  status(winner === 0 ? 'You won the game.' : 'The computer won the game.');
  const over = m.score[winner] >= m.length;
  let opened = null;
  if (over) { m.over = true; opened = countMatch(winner); countResult(winner === 0); }
  saveGame();   // a reload now goes on with the next game (or a new match)
  if (over) {
    const html = `<p class="big">${m.score[0]}–${m.score[1]}</p><p>${winner === 0 ? `You beat the computer at ${LEVEL_NAMES[ST.level]} level.` : `The computer took this one, at ${LEVEL_NAMES[ST.level]} level.`} The last game ${how === 'resign' ? 'was resigned for' : `ended in ${kind} worth`} ${pts} point${pts > 1 ? 's' : ''}.</p>` + noteHTML() + playedHTML(winner === 0, true) + statsSummaryHTML();
    await dialog({ cls: winner === 0 ? 'good' : '', title: winner === 0 ? 'You won the match' : 'The computer won the match', html, buttons: [{ label: 'Play another match', value: 'new', primary: true }] });
    await offerLevelChange(opened);
    newMatch();
    return;
  }
  const nextCrawford = !m.crawfordDone && (away(0) === 1 || away(1) === 1);
  const html = `<p class="big">${m.score[0]}–${m.score[1]}</p><p>${winner === 0 ? 'You win' : 'The computer wins'} ${kind}, worth ${pts} point${pts > 1 ? 's' : ''}${g.cube > 1 ? ` with the cube on ${g.cube}` : ''}. First to ${m.length} wins the match.</p>` + noteHTML() + playedHTML(winner === 0, false) +
    (nextCrawford ? `<p>${away(0) === 1 ? 'You are' : 'The computer is'} one point from victory, so the next game is the Crawford game: nobody may double in it.</p>` : '');
  await dialog({ cls: winner === 0 ? 'good' : '', title: winner === 0 ? 'You won the game' : 'The computer won the game', html, buttons: [{ label: 'Next game', value: 'next', primary: true }] });
  startGame();
}

/* ---------- log ---------- */
let lastHumanLi = null;
function logSep(text) { const li = document.createElement('li'); li.className = 'sep'; li.textContent = text; $('log').prepend(li); scrollLog(); }
function logLine(side, dice, text, mark, isCube) {
  const li = document.createElement('li'); li.className = side === 0 ? 'me' : 'bert';
  li.innerHTML = `<span class="who">${side === 0 ? 'You' : 'Computer'}</span><span class="dice">${esc(dice)}</span><span class="what">${esc(text)}</span><span class="mk ${mark ? mark[1] : ''}" title="${mark ? mark[2] : ''}">${mark ? mark[0] : ''}</span>`;
  $('log').prepend(li); scrollLog(); if (isCube) li.dataset.cube = '1';
  return li;
}
function log(side, dice, text) { const li = logLine(side, diceText(dice), text); if (side === 0) lastHumanLi = li; return li; }
function setLogText(li, text, mark) {
  if (!li) return; li.querySelector('.what').textContent = text;
  const mk = li.querySelector('.mk'); mk.textContent = mark ? mark[0] : ''; mk.className = 'mk ' + (mark ? mark[1] : ''); mk.title = mark ? mark[2] : '';
}
function popLog() { const l = $('log').lastElementChild; if (l && l.dataset.cube) l.remove(); }
function scrollLog() { const l = $('log'); l.scrollTop = 0; }

/* ---------- looking back at one of your moves ----------
   Each of your moves that the coach rated keeps, on its row in the move list, the position before it, the dice, the
   play and the match context (data-*, so it survives a reload with the saved log). Clicking the row shows that position
   with its dice on the board and the coach's verdict below it, at the current level; the game itself doesn't change. */
function keepForReview(li, ts, after) {
  if (!li) return;
  Object.assign(li.dataset, { pos: Array.from(ts.start).join(','), after: Array.from(after).join(','), dice: ts.dice.join(','), ctx: JSON.stringify(ctxFor(0)) });
  li.classList.add('review'); li.tabIndex = 0; li.setAttribute('role', 'button');
  li.title = 'Look at this position again, with the coach';
}
function reviewBlocked() {
  const g = S.g;
  if (S.practice) return 'Leave practice first.';
  if (dlgOpen || S.preview || TOUR.open) return 'Close the open panel first.';
  if (!g || S.busy) return 'Wait for the computer to finish its turn.';
  if (g.phase === 'move' && S.ts && S.ts.played.length) return 'Finish or undo your move first.';
  if (!['opening', 'preroll', 'move', 'over'].includes(g.phase)) return 'Wait for the computer to finish its turn.';
  return '';
}
async function reviewMove(li) {
  const why = reviewBlocked(); if (why) { toast(why); return; }
  closeDrawer();
  const start = Int8Array.from(li.dataset.pos.split(',').map(Number)), dice = li.dataset.dice.split(',').map(Number), ctx = JSON.parse(li.dataset.ctx);
  const ep = EPOCH; S.busy = true; updateUI(); status('Looking at that move…'); await nextFrame();
  const an = await Calc.call('analyzePlay', [start, dice[0], dice[1], ctx, E.key(Int8Array.from(li.dataset.after.split(',').map(Number)))]);
  if (ep !== EPOCH) return;
  S.busy = false; status('');
  if (!an || an.forced || !an.user) { updateUI(); toast('Nothing to look at for that move.'); return; }
  const base = { P: start, steps: [], side: 0, dice };
  const um = E.fmtMove(an.user.steps), bm = E.fmtMove(an.best.steps), loss = Math.max(0, an.loss), sev = severity(loss);
  const dm = (an.best.mwc2 - an.user.mwc2) * 100, SB = showBestLabel();
  let html, title;
  if (sev === 'best' || sev === 'good') {
    title = sev === 'best' ? 'Best move' : 'Good move';
    html = `<p>You rolled ${dice.join('-')} and played <span class="mv">${esc(um)}</span>. ${sev === 'best' ? 'That is the strongest play.' : `The engine prefers <span class="mv">${esc(bm)}</span>${xLevel() === 'easy' ? ', but yours is fine' : ` (${loss.toFixed(3)} better)`}.`}</p>`;
  } else {
    title = explainTitle(sev, loss, dm);
    html = `<p class="nums">You rolled ${dice.join('-')}.</p>` + explainBody(buildExplanation(an, { start }), an, um, bm, loss, dm, true);
  }
  li.classList.add('on'); S.preview = base; render(); updateUI();
  const mine = { P: start, steps: an.user.steps, side: 0, dice }, best = { P: start, steps: an.best.steps, side: 0, dice };
  const toggle = (which, label, other) => ({ label, action: el => {
    $('dialog').querySelectorAll('.rollchip').forEach(c => c.setAttribute('aria-pressed', 'false'));
    const on = S.preview && S.preview.steps === which.steps;
    S.preview = on ? base : which; el.textContent = on ? label : 'Hide it';
    const o = [...$('dialog').querySelectorAll('.acts button')].find(b => b !== el && b.textContent === 'Hide it'); if (o) o.textContent = other;
    render(); } });
  const buttons = [toggle(mine, 'Show my play', SB)];
  if (sev !== 'best') buttons.push(toggle(best, SB, 'Show my play'));
  buttons.push({ label: 'Back to the game', value: 'back', primary: true, esc: true });
  const pv = dialog({ inline: true, cls: (sev === 'best' || sev === 'good' ? 'good' : sev) + ' lv-' + xLevel() + ' review', title, html, buttons });
  if (sev !== 'best' && sev !== 'good') {
    wireRollChips(an, 'Show my play', base);
    const chip = $('dialog').onclick;   // a pressed roll replaces a shown play: both buttons read "Show" again
    $('dialog').onclick = e => { chip(e); if (e.target.closest && e.target.closest('.rollchip')) { const bs = $('dialog').querySelectorAll('.acts button'); if (bs[1] && bs[1].textContent === 'Hide it') bs[1].textContent = SB; } };
  }
  try { await pv; } finally {
    $('dialog').onclick = null; li.classList.remove('on');
    if (ep === EPOCH) { S.preview = null; render(); updateUI(); }
  }
}

/* ---------- hint ---------- */
async function onHint() {
  const ts = S.ts; if (!ts || S.busy || S.g.phase !== 'move' || S.practice) return;
  S.busy = true; updateUI(); status('Looking at the options…'); await nextFrame();
  const an = await Calc.call('analyzePlay', [ts.start, ts.dice[0], ts.dice[1], ctxFor(0), '']);
  S.busy = false;
  const list = $('hintList'); list.innerHTML = '';
  if (an.forced) { list.innerHTML = '<li><span></span><span>Only one legal play.</span></li>'; }
  else an.ranked.slice(0, 3).forEach((r, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="rk">${i + 1}</span><span class="mv">${esc(E.fmtMove(r.c.steps))}</span><span class="w">${pct(r.c.probs2[0])}</span><span class="d">${i ? '−' + r.loss.toFixed(3) : 'best'}</span>`;
    li.style.cursor = 'pointer'; li.title = 'Show this play on the board'; li.tabIndex = 0;
    const show = () => { if (!S.busy && !S.preview) previewOnly(ts.start, r.c.steps, `Option ${i + 1}: ${E.fmtMove(r.c.steps)}`); };
    li.onclick = show; li.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(); } };
    list.appendChild(li);
  });
  $('hintSec').hidden = false;
  updateUI();
  toast('Tap an option to see it on the board.');
}

/* ---------- dialogs & toast ---------- */
let dlgResolve = null, dlgOpen = false;
function unread() { setTimeout(() => { if (!dlgOpen && $('banner').hidden) $('controls').parentNode.classList.remove('reading'); }, 0); }
function dialog(o) { return hold(dialog0(o)); }
/* A question on the board (the computer doubles, the computer offers to resign) with a link that shrinks it to a bar under the board,
   so the position can be studied before answering; the answer buttons stay visible. */
const PEEK_LINK = '<p class="nums"><button type="button" class="linkbtn" data-peek>Look at the board</button></p>';
function peekBar(text) { return `<div class="peekbar"><span>${esc(text)}</span><button type="button" class="linkbtn" data-unpeek>Back to the question</button></div>`; }
async function boardQuestion(o) {
  const p = dialog(Object.assign({ board: true }, o));
  $('dialog').onclick = e => {
    const t = e.target.closest ? e.target : null; if (!t) return;
    if (t.closest('[data-peek]')) { S.peek = true; render(); } else if (t.closest('[data-unpeek]')) { S.peek = false; render(); }
  };
  try { return await p; } finally { $('dialog').onclick = null; S.peek = false; }
}
function dialog0({ title, html, buttons, cls, noEsc, inline, board }) {
  return new Promise(res => {
    const ov = $('overlay'), d = $('dialog'), bmod = $('boardModal');
    d.className = 'dialog ' + (cls || '') + (board ? ' onboard' : inline ? ' inline' : '');
    d.style.maxHeight = '';
    const ctl = $('controls');
    const close = () => { dlgOpen = false; dlgResolve = null; if (board) { d.hidden = true; bmod.hidden = true; bmod.classList.remove('peek'); } else if (inline) { d.hidden = true; ctl.hidden = false; unread(); } else ov.hidden = true; };
    if (board) bmod.appendChild(d);
    else if (inline) { ctl.parentNode.insertBefore(d, ctl); ctl.hidden = true; ctl.parentNode.classList.add('reading'); } else ov.appendChild(d);
    d.hidden = false;
    d.innerHTML = `<h2 id="dlgTitle">${esc(title)}</h2>${html}<div class="acts"></div>`;
    const acts = d.querySelector('.acts');
    buttons.forEach(b => {
      const el = document.createElement('button'); el.className = 'btn' + (b.primary ? ' primary' : ''); el.textContent = b.label;
      el.onclick = b.action ? () => b.action(el) : () => { close(); res(b.value); };
      acts.appendChild(el);
    });
    d.querySelectorAll('[data-value]').forEach(el => { el.onclick = () => { close(); res(el.dataset.value); }; });
    dlgResolve = noEsc ? null : () => { close(); const p = buttons.find(b => b.esc) || buttons.find(b => b.primary) || buttons[buttons.length - 1]; res(p.value); };
    dlgOpen = true;
    if (board) {
      bmod.classList.remove('peek'); bmod.hidden = false; d.scrollTop = 0;
      const bw = $('boardWrap').getBoundingClientRect();
      if (bw.height < 430 && $('dock').getBoundingClientRect().top >= bw.bottom - 4) d.style.maxHeight = Math.round(bw.height + $('dock').getBoundingClientRect().height - 10) + 'px';
      if (bw.bottom < 60 || bw.top > innerHeight - 60) $('boardWrap').scrollIntoView({ block: 'nearest' });
    } else if (!inline) ov.hidden = false; else {
      d.scrollTop = 0; const r = $('dock').getBoundingClientRect(); if (r.top > innerHeight - 80 || r.bottom < 80) $('dock').scrollIntoView({ block: 'nearest' });
      const ab = acts.getBoundingClientRect().bottom;   // the panel space can run past the fold: bring the buttons into view
      if (ab > innerHeight && ab - innerHeight < r.height) scrollBy(0, ab - innerHeight + 12);
    }
    const f = acts.querySelector('.primary') || acts.querySelector('button'); if (f) f.focus({ preventScroll: true });
  });
}
let toastT = 0;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600); }

/* ---------- pointer input ---------- */
function svgPoint(e) { const r = $('board').getBoundingClientRect(); return [(e.clientX - r.left) / r.width * G.W, (e.clientY - r.top) / r.height * G.H]; }
function locate(x, y) {
  if (x >= G.tx && x <= G.tx + G.tw && y >= G.top && y <= G.bot) return { kind: 'off' };
  if (x >= G.bx && x < G.bx + G.bw) return { kind: 'bar' };
  if (x < G.lx) return { kind: 'cube' };
  let col = -1, half = '';
  if (x >= G.lx && x < G.lx + 6 * G.pw) { col = Math.floor((x - G.lx) / G.pw); half = 'L'; }
  else if (x >= G.rx && x < G.rx + 6 * G.pw) { col = Math.floor((x - G.rx) / G.pw); half = 'R'; }
  if (col < 0) return null;
  const top = y < G.mid;
  if (half === 'R' && y > G.top + G.ph + 4 && y < G.bot - G.ph - 4 && x > G.rx + 60 && x < G.rx + 6 * G.pw - 60) return { kind: 'dice', hp: top ? 19 + col : 6 - col };
  return { kind: 'point', hp: half === 'L' ? (top ? 13 + col : 12 - col) : (top ? 19 + col : 6 - col) };
}
function targetOf(loc) { if (!loc) return null; if (loc.kind === 'point' || loc.kind === 'dice') return loc.hp; if (loc.kind === 'off') return 0; if (loc.kind === 'bar') return 25; return null; }
function onDown(e) {
  if (e.button === 2) { onRightDown(e); return; }
  if (e.button !== undefined && e.button !== 0) return;
  const g = S.g; if (!g || S.busy || S.preview) return;
  const [x, y] = svgPoint(e), loc = locate(x, y);
  if (loc && loc.kind === 'dice' && (g.phase === 'preroll' || g.phase === 'opening')) { onRoll(); return; }
  if (loc && loc.kind === 'cube' && g.phase === 'preroll' && canDouble(0)) { onDouble(); return; }
  if (g.phase !== 'move' || !S.ts) return;
  const t = targetOf(loc), P = g.P;
  if (S.sel != null && S.dests && t != null && S.dests.has(t)) { doHumanPath(S.dests.get(t), false); return; }
  if (S.sel != null && S.dests && t != null && S.dests.amb && S.dests.amb.has(t) && !(g.P[t] > 0)) { toast('Play one die at a time here: the order decides whether you hit.'); return; }
  let src = null;
  if (t === 25 && P[25] > 0) src = 25; else if (t != null && t >= 1 && t <= 24 && P[t] > 0) src = t;
  if (src == null) { if (S.sel != null) clearSel(); return; }
  if (P[25] > 0 && src !== 25) { toast('Bring your checker in from the bar first.'); selectSrc(25, true); return; }
  const toggle = S.sel === src;
  if (!toggle && !selectSrc(src)) return;
  S.drag = { src, x0: x, y0: y, moved: false, toggle };
  try { $('board').setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  e.preventDefault();
}
function clickTarget(src) {
  const ts = S.ts, g = S.g, need = ts.maxUsed - ts.played.length;
  for (const die of [...new Set(ts.rem)].sort((a, b) => b - a)) {
    const r = E.step(g.P, src, die);
    if (r && need > 0 && canReach(r.P, removeOne(ts.rem, die), need - 1)) return r.to;
  }
  return null;
}
function clearHover() { $('board').style.cursor = ''; if (S.hv) { S.hv = null; renderHL(); renderFX(); } }
function hoverAt(e) {
  if (e.pointerType && e.pointerType !== 'mouse') return;
  const g = S.g, ts = S.ts;
  if (!g || g.phase !== 'move' || !ts || S.busy || S.preview || S.sel != null || ts.played.length >= ts.maxUsed) return clearHover();
  const [x, y] = svgPoint(e), t = targetOf(locate(x, y)), P = g.P;
  let src = null;
  if (t === 25 && P[25] > 0) src = 25; else if (t != null && t >= 1 && t <= 24 && P[t] > 0 && P[25] === 0) src = t;
  if (src == null) return clearHover();
  const k = src + '|' + ts.played.length + '|' + ts.rem.join('');
  if (S.hv && S.hv.k === k) return;
  const dests = destinations(src);
  if (!dests.size) { $('board').style.cursor = 'not-allowed'; if (S.hv) { S.hv = null; renderHL(); renderFX(); } return; }
  S.hv = { k, src, dests, click: clickTarget(src) };
  $('board').style.cursor = 'pointer';
  renderHL(); renderFX();
}
function onMove(e) {
  const d = S.drag; if (!d) return hoverAt(e);
  const [x, y] = svgPoint(e);
  if (!d.moved && Math.hypot(x - d.x0, y - d.y0) > 12) { d.moved = true; S.hidden = [{ side: 0, own: d.src }]; render(); }
  if (d.moved) {
    S.ghost = [x, y]; const t = targetOf(locate(x, y)); const hv = S.dests && t != null && S.dests.has(t) ? t : null;
    if (hv !== S.hover) { S.hover = hv; renderHL(); }
    renderFX();
  }
}
function onUp(e) {
  const d = S.drag; if (!d) return; S.drag = null;
  if (d.moved) {
    S.ghost = null; S.hidden = []; S.hover = null;
    const [x, y] = svgPoint(e), t = targetOf(locate(x, y));
    if (t != null && S.dests && S.dests.has(t)) { doHumanPath(S.dests.get(t), true); return; }
    if (t != null && S.dests && S.dests.amb && S.dests.amb.has(t)) toast('Play one die at a time here: the order decides whether you hit.');
    render(); return;
  }
  clickMove(d.src);
}
// Right-click (mouse only) on one of your checkers: move it by the lower die if legal, otherwise the other die.
function onRightDown(e) {
  if (e.pointerType && e.pointerType !== 'mouse') return;
  const g = S.g; if (!g || S.busy || S.preview || S.drag || g.phase !== 'move' || !S.ts) return;
  e.preventDefault();
  const [x, y] = svgPoint(e), t = targetOf(locate(x, y)), P = g.P;
  let src = null;
  if (t === 25 && P[25] > 0) src = 25; else if (t != null && t >= 1 && t <= 24 && P[t] > 0) src = t;
  if (src == null) return;
  if (P[25] > 0 && src !== 25) { toast('Bring your checker in from the bar first.'); selectSrc(25, true); return; }
  if (!destinations(src).size) { toast('That checker has no legal move.'); return; }
  clickMove(src, true);
}
function clickMove(src, lowFirst) {
  const ts = S.ts, g = S.g; if (!ts || S.busy || g.phase !== 'move') return;
  const need = ts.maxUsed - ts.played.length;
  const dice = [...new Set(ts.rem)].sort((a, b) => lowFirst ? a - b : b - a);
  for (const die of dice) {
    const r = E.step(g.P, src, die);
    if (r && need > 0 && canReach(r.P, removeOne(ts.rem, die), need - 1)) { doHumanPath([[src, r.to, r.hit, die]], false); return; }
  }
  clearSel();
}
function onCancel() { if (S.drag) { S.drag = null; S.ghost = null; S.hidden = []; S.hover = null; render(); } }

/* ---------- settings ---------- */
async function openSettings() {
  if (dlgOpen || S.preview) return;
  const opt = (v, l, cur) => `<option value="${v}"${String(cur) === String(v) ? ' selected' : ''}>${l}</option>`;
  const html = `<div class="form">
    <label class="row"><span>Match length<span class="hint">Takes effect when you start a new match.</span></span><select id="fLen">${[1, 3, 5, 7, 9, 11].map(n => opt(n, n + (n === 1 ? ' point' : ' points'), ST.matchLength)).join('')}</select></label>
    <label class="row"><span>Stop the game for<span class="hint">The coach still rates every move in the side panel.</span></span><select id="fAl">${opt('blunders', 'Blunders', ST.alerts)}${opt('all', 'Blunders and inaccuracies', ST.alerts)}${opt('off', 'Nothing', ST.alerts)}</select></label>
    <label class="row"><span>Animation</span><select id="fSp">${opt('normal', 'Normal', ST.speed)}${opt('fast', 'Fast', ST.speed)}${opt('off', 'Off', ST.speed)}</select></label>
    <label class="row"><span>Finish my move automatically when the dice are used</span><input type="checkbox" id="fAd"${ST.autoDone ? ' checked' : ''}></label>
    <label class="row"><span>Play forced moves for me</span><input type="checkbox" id="fAf"${ST.autoForced ? ' checked' : ''}></label>
    <label class="row"><span>Show the computer’s last move</span><input type="checkbox" id="fSl"${ST.showLast ? ' checked' : ''}></label>
    <label class="row"><span>Show pip counts</span><input type="checkbox" id="fPc"${ST.showPips ? ' checked' : ''}></label>
    <label class="row"><span>Show point numbers</span><input type="checkbox" id="fPn"${ST.showNumbers ? ' checked' : ''}></label>
    <div class="row"><span>Your progress<span class="hint">Move saved positions, error rates and settings to another browser or device with a file.</span></span>
      <span class="pbtns"><button type="button" class="btn" id="fExp">Export</button><label class="btn" id="fImpL">Import<input type="file" id="fImp" accept=".json,application/json" hidden></label><button type="button" hidden data-value="imported"></button></span></div>
  </div>`;
  const pending = {};
  const p = dialog({ title: 'Settings', html, buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Save', value: 'save', primary: true }] });
  const grab = () => { pending.len = +$('fLen').value; pending.al = $('fAl').value; pending.sp = $('fSp').value; pending.ad = $('fAd').checked; pending.af = $('fAf').checked; pending.sl = $('fSl').checked; pending.pc = $('fPc').checked; pending.pn = $('fPn').checked; };
  $('dialog').addEventListener('change', grab); grab();
  $('fExp').onclick = exportProgress;
  $('fImp').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (f && await importProgress(f)) $('dialog').querySelector('[data-value=imported]').click();   // close; the form shows old settings
  };
  const v = await p;
  if (v !== 'save') return;
  const lenChanged = pending.len !== ST.matchLength;
  Object.assign(ST, { matchLength: pending.len, alerts: pending.al, speed: pending.sp, autoDone: pending.ad, autoForced: pending.af, showLast: pending.sl, showPips: pending.pc, showNumbers: pending.pn });
  saveJSON('bgcoach.settings', ST); render(); updateUI();
  if (lenChanged) {
    const w = await dialog({ title: 'Start a new match?', html: `<p>The new length of ${ST.matchLength} point${ST.matchLength > 1 ? 's' : ''} applies to the next match.</p>`, buttons: [{ label: 'Later', value: 'no' }, { label: 'Start new match', value: 'yes', primary: true }] });
    if (w === 'yes') newMatch();
  }
}
/* ---------- export / import of everything saved in the browser ---------- */
function exportProgress() {
  const data = { app: 'bgcoach', v: 1, exported: new Date().toISOString(), settings: ST, practice: PR, stats: LSTATS };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = `backgammon-coach-progress-${dayKey(Date.now())}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('Progress exported.');
}
function progressSummary(pr, ls) {
  const n = pr.items.length, d = ls.total.dec;
  return `${n} saved position${n === 1 ? '' : 's'} and ${d} rated decision${d === 1 ? '' : 's'}`;
}
async function importProgress(file) {
  let d = null;
  try { d = JSON.parse(await file.text()); } catch (e) { /* not JSON */ }
  const ok = d && d.app === 'bgcoach' && d.practice && Array.isArray(d.practice.items) && d.stats && d.stats.total && d.stats.days &&
    typeof d.stats.total.dec === 'number' && d.settings && typeof d.settings === 'object';
  if (!ok) { toast('That file isn’t a Backgammon Coach progress file.'); return false; }
  const when = d.exported ? ` (exported ${new Date(d.exported).toLocaleDateString()})` : '';
  if (!await confirmBox('Replace your saved progress?', `The file${when} has ${progressSummary(d.practice, d.stats)}. It replaces what this browser has saved now: ${progressSummary(PR, LSTATS)}. The current match goes on.`, 'Replace', 'Cancel')) return false;
  PR = Object.assign({ v: 1, counter: 0 }, d.practice); savePractice();
  LSTATS = { total: Object.assign(newStats(), d.stats.total), days: d.stats.days }; if (d.stats.bestStreak) LSTATS.bestStreak = d.stats.bestStreak; if (d.stats.levels) LSTATS.levels = d.stats.levels; saveLStats();
  for (const k of ['unlocked', 'wins', 'mstreak', 'streak']) delete ST[k];
  Object.assign(ST, DEF, d.settings); if (!LEVEL_NAMES[ST.level]) ST.level = DEF.level;
  initLocks(d.settings || {}); if (!levelOpen(ST.level)) ST.level = LEVEL_ORDER[ST.unlocked];
  saveJSON('bgcoach.settings', ST);   // a new match length applies from the next match, as in Settings
  showLocks();
  updatePracticeBtn(); render(); updateUI(); updateStats();
  toast('Progress imported.');
  return true;
}
async function onResign() {
  const g = S.g; if (!g) return;
  if (S.practice) { toast('Stop practice first to get back to your game.'); return; }
  if (dlgOpen || S.preview) { toast('Close the open panel first, then resign.'); return; }
  const myTurn = () => !S.busy && S.g === g && (g.phase === 'opening' || g.phase === 'preroll' || g.phase === 'move');
  if (!myTurn()) { toast(g.phase === 'over' ? 'This game is already over.' : 'Wait for the computer to finish its turn, then resign.'); return; }
  const c = g.cube, pl = n => `${n} point${n > 1 ? 's' : ''}`;
  const v = await dialog({ title: 'Resign this game?', html: `<p>Choose what you concede. ${c > 1 ? `The cube is on ${c}, so every option counts ${c} times. ` : ''}The computer may decline if it expects to win more by playing on.</p>`,
    buttons: [{ label: 'Cancel', value: 0, esc: true }, { label: `Single game (${pl(c)})`, value: 1 }, { label: `Gammon (${pl(2 * c)})`, value: 2 }, { label: `Backgammon (${pl(3 * c)})`, value: 3 }] });
  if (!v || !myTurn()) return;
  const P0 = S.ts ? S.ts.start : g.P;
  const prC = E.flip(await Calc.call('evalBeforeRoll', [P0, ctxFor(0), 1]));
  const playOn = E.mwc(prC, ctxFor(1)), accept = E.met(away(1) - v * c, away(0), S.match.crawfordDone);
  if (accept + RESIGN[ST.level].tol < playOn) {
    logLine(0, '', `offer to resign for ${pl(v * c)}, declined`);
    await dialog({ title: 'Resignation declined', html: `<p>The computer turns down ${pl(v * c)}: it expects to win more than that by playing on. Offer more, or keep playing.</p>`, buttons: [{ label: 'OK', value: 1, primary: true }] });
    return;
  }
  logLine(0, '', `resign (${pl(v * c)})`);
  endGame(1, v * c, 'resign');
}
let cfOpen = null;
function confirmBox(title, text, okLabel, cancelLabel) {
  return new Promise(res => {
    const ov = $('cfOverlay'), box = $('cfBox');
    box.innerHTML = `<h2 id="cfTitle">${esc(title)}</h2><p>${esc(text)}</p><div class="acts"><button class="btn" data-v="0">${esc(cancelLabel)}</button><button class="btn primary" data-v="1">${esc(okLabel)}</button></div>`;
    const done = v => { ov.hidden = true; cfOpen = null; res(v); };
    box.querySelectorAll('button').forEach(b => { b.onclick = () => done(b.dataset.v === '1'); });
    cfOpen = () => done(false);
    ov.hidden = false; box.querySelector('.primary').focus({ preventScroll: true });
  });
}
/* a match has started once its first roll is made (or a game is scored); practice pauses a match */
function matchInProgress() { return S.practice || S.match.score[0] + S.match.score[1] > 0 || (S.g && S.g.phase !== 'opening'); }
const DISCARD = () => S.practice ? 'This ends practice and discards your paused match, which counts as a loss. Your saved practice positions are kept.' : `The current match will be discarded and counts as a loss at ${LEVEL_NAMES[ST.level]} level.`;
async function confirmNew() {
  if (cfOpen) return;
  if (matchInProgress() && !(await confirmBox('Start a new match?', DISCARD(), 'Start new match', 'Keep playing'))) return;
  if (matchInProgress()) countResult(false);
  newMatch();
}
/* The level can't change during a match: choosing another one asks to start a new match at it. Before the first roll
   of a match nothing has happened yet, so the level just changes. */
async function changeLevel(v) {
  if (cfOpen || v === ST.level) return;
  if (!levelOpen(v) || !matchInProgress()) return setLevel(v);
  showLocks();   // the control keeps showing the current level while the question is open
  if (!(await confirmBox(`Start a new match at ${LEVEL_NAMES[v]}?`, `The level can’t change during a match. ${DISCARD()}`, 'Start new match', 'Keep playing'))) return;
  countResult(false); setLevel(v); newMatch();
}

/* ---------- first visit: a tour of the screen, then (if wanted) the rules ---------- */
const IKEY = 'bgcoach.intro';   // set once the first tour has been seen or closed
const TOUCH = MQ('(hover: none)');
/* a small static board for the rules. Checkers by YOUR point numbers: { me: {6: 5}, bert: {19: 5}, meBar, bertBar,
   meOff, bertOff, dice: [a, b], moves: [[from, to, die], ...] (yours, drawn as arrows), ok: [points], no: [points],
   zones: [[from, to, label]], cube: {v, owner: -1 | 0 | 1}, path: true (your direction of travel), alt } */
function rulesPos(b) {
  const P = new Int8Array(52);
  for (const [h, n] of Object.entries(b.me || {})) P[+h] = n;
  for (const [h, n] of Object.entries(b.bert || {})) P[26 + 25 - h] = n;
  P[25] = b.meBar || 0; P[51] = b.bertBar || 0; P[0] = b.meOff || 0; P[26] = b.bertOff || 0;
  return P;
}
function miniBoard(b) {
  const P = rulesPos(b);
  let s = `<svg class="mini" viewBox="0 0 ${G.W} ${G.H}" role="img" aria-label="${esc(b.alt || 'Board diagram')}">` + boardBaseSVG();
  for (const [a, z, label] of b.zones || []) {
    const x0 = Math.min(pointX(a), pointX(z)) - G.pw / 2 + 2, x1 = Math.max(pointX(a), pointX(z)) + G.pw / 2 - 2, top = isTop(a);
    s += `<rect x="${x0}" y="${top ? G.top + 2 : G.bot - G.ph - 2}" width="${x1 - x0}" height="${G.ph}" rx="8" fill="${C.saffron}" fill-opacity=".14" stroke="${C.saffron}" stroke-width="3" stroke-dasharray="10 7"/>`;
    if (label) s += `<text x="${(x0 + x1) / 2}" y="${top ? G.top + G.ph + 34 : G.bot - G.ph - 18}" text-anchor="middle" font-size="25" font-weight="700" fill="${C.saffron}" stroke="#10303B" stroke-width="7" stroke-linejoin="round" paint-order="stroke">${esc(label)}</text>`;
  }
  for (const h of b.ok || []) s += `<polygon points="${triPts(h)}" fill="${C.saffron}" fill-opacity=".45" stroke="${C.saffron}" stroke-width="3" stroke-linejoin="round"/>`;
  for (const h of b.no || []) s += `<polygon points="${triPts(h)}" fill="#E5484D" fill-opacity=".5" stroke="#E5484D" stroke-width="3" stroke-linejoin="round"/>`;
  if (b.path) {
    const yt = G.top + G.ph + 22, yb = G.bot - G.ph - 22, xr = pointX(24), xl = pointX(13);
    s += `<path d="M${xr},${yt} L${xl + 10},${yt} Q${G.lx - 4},${G.mid} ${xl + 10},${yb} L${pointX(1)},${yb} Q${G.tx + G.tw / 2},${yb} ${G.tx + G.tw / 2},${G.bot - 70}" fill="none" stroke="${C.saffron}" stroke-width="7" stroke-dasharray="16 10" stroke-linecap="round" marker-end="url(#ah0)"/>`;
  }
  const stack = (side, own, n) => { for (let i = 0; i < n; i++) { const [x, y] = slotXY(side, own, i, n); s += checkerSVG(side, x, y, i === n - 1 && n >= 6 && own !== 0 ? String(n) : ''); } };
  for (let hp = 1; hp <= 24; hp++) { if (P[hp]) stack(0, hp, P[hp]); if (P[26 + 25 - hp]) stack(1, 25 - hp, P[26 + 25 - hp]); }
  if (P[25]) stack(0, 25, P[25]); if (P[51]) stack(1, 25, P[51]);
  for (const side of [0, 1]) for (let i = 0; i < P[side ? 26 : 0]; i++) {
    const [x, y] = slotXY(side, 0, i, P[side ? 26 : 0]);
    s += `<rect x="${x - 33}" y="${y - 6.5}" width="66" height="13" rx="3.5" fill="${side ? '#A2263B' : '#F1EADC'}" stroke="${side ? C.cRim : C.hRim}" stroke-width="1.2"/>`;
  }
  for (const h of b.no || []) {   // a red disc with a cross where the checker would have landed
    const n = P[26 + 25 - h], [x, y] = slotXY(1, 25 - h, n, n + 1), k = 11;
    s += `<circle cx="${x}" cy="${y}" r="${G.r - 2}" fill="#C8243F" stroke="#FFE3E6" stroke-width="3"/><path d="M${x - k},${y - k} L${x + k},${y + k} M${x + k},${y - k} L${x - k},${y + k}" stroke="#FFF" stroke-width="6" stroke-linecap="round"/>`;
  }
  if (b.cube) {
    const y = b.cube.owner === -1 ? G.mid - 26 : b.cube.owner === 0 ? G.bot - 58 : G.top + 6;
    s += `<rect x="9" y="${y}" width="52" height="52" rx="9" fill="#F3EBDB" stroke="${C.saffron}" stroke-width="3" filter="url(#sh)"/><text x="35" y="${y + 35}" text-anchor="middle" font-size="${b.cube.v >= 10 ? 22 : 26}" font-weight="700" fill="#2A1C14">${b.cube.v}</text>`;
  }
  if (b.opening) { s += dieSVG(G.rx + 3 * G.pw, G.mid, b.opening[0], 0, false, 54) + dieSVG(G.lx + 3 * G.pw, G.mid, b.opening[1], 1, false, 54); }
  if (b.dice) b.dice.forEach((v, i) => { s += dieSVG(G.rx + 3 * G.pw + (i - (b.dice.length - 1) / 2) * 64, G.mid, v, b.diceSide || 0, false, 54); });
  if (b.moves) s += arrowsSVG(P, 0, b.moves.map(([f, t, d]) => [f, t, 0, d]), C.saffron, 0.95, 6);
  return s + '</svg>';
}
const START = { me: { 24: 2, 13: 5, 8: 3, 6: 5 }, bert: { 1: 2, 12: 5, 17: 3, 19: 5 } };
const RULES = [
  { title: 'The goal', board: Object.assign({ alt: 'The starting position' }, START),
    html: `<p>You and the computer each have 15 checkers. You both race them around the board in opposite directions, into your own <b>home board</b>, and then off the board.</p>
      <p>The first player to take all 15 checkers off the board wins. On the way you can block and hit each other’s checkers, which is what makes the game exciting.</p>
      <p>This is the starting position. You play the light checkers, the computer the red ones.</p>` },
  { title: 'The board', board: Object.assign({ alt: 'Your home board is at the bottom right, the computer’s at the top right', zones: [[1, 6, 'Your home board'], [19, 24, 'The computer’s home board']] }, START),
    html: `<p>The board has 24 narrow triangles called <b>points</b>, numbered 1 to 24 from your side. The strip in the middle is the <b>bar</b>.</p>
      <p>Your <b>home board</b> is points 1 to 6, at the bottom right. The computer’s home board is at the top right. The trays on the far right hold the checkers that have been taken off.</p>` },
  { title: 'Which way you move', board: Object.assign({ alt: 'Your direction of travel, from the top right round to your home board at the bottom right and off', path: true }, START),
    html: `<p>You move from your 24-point at the top right, along the top to the left, then along the bottom to your home board, and finally off the board into the tray.</p>
      <p>The computer moves the other way round: from the bottom right, along the bottom to the left, then along the top to its home board at the top right.</p>` },
  { title: 'Rolling and moving', board: Object.assign({ alt: 'You rolled 5-3 and play 8/3 6/3', dice: [5, 3], moves: [[8, 3, 5], [6, 3, 3]] }, START),
    html: `<p>On your turn you roll two dice. Each die is a separate move: with 5-3 you move one checker 5 points and one checker 3 points. You can also move one checker 5 and then 3 more.</p>
      <p>Here you move a checker from the 8-point to the 3-point (5) and one from the 6-point to the 3-point (3). The game counts the points for you and only lets you make legal moves.</p>` },
  { title: 'Open and blocked points', board: { alt: 'With 4-1 your checker on the 11-point cannot use the 4: the computer holds the 7-point', me: { 11: 1, 6: 5, 8: 3, 13: 4, 24: 2 }, bert: { 7: 2, 19: 5, 17: 3, 12: 5 }, dice: [4, 1], ok: [10], no: [7] },
    html: `<p>A checker may land on any point that is empty, holds your own checkers, or holds just <b>one</b> of the computer’s checkers.</p>
      <p>It may <b>not</b> land on a point where the computer has two or more checkers: that point is <b>blocked</b>. Here you rolled 4-1. The 4 from the 11-point would land on the 7-point, which the computer holds, so it can’t go there. The 1 to the 10-point is fine.</p>` },
  { title: 'Doubles', board: Object.assign({ alt: 'You rolled 6-6 and play 24/18(2) 13/7(2)', dice: [6, 6, 6, 6], moves: [[24, 18, 6], [24, 18, 6], [13, 7, 6], [13, 7, 6]] }, START),
    html: `<p>When both dice show the same number, you play that number <b>four</b> times. With 6-6 you make four moves of 6.</p>
      <p>Here two checkers go from the 24-point to the 18-point, and two from the 13-point to the 7-point.</p>` },
  { title: 'You must use your roll', board: null,
    html: `<p>You must use both dice if you can. If you can play only one of them, you play that one; if either one could be played but not both, you must play the <b>larger</b> number.</p>
      <p>If no move is possible at all, your turn is over. The game takes care of this: it tells you when you can’t move, and when only one way to play is left it can play it for you (see Settings).</p>` },
  { title: 'Blots and hitting', board: { alt: 'Your checker on the 8-point hits the computer’s single checker on the 5-point with a 3', me: { 8: 3, 6: 5, 13: 5, 24: 2 }, bert: { 5: 1, 19: 5, 12: 4, 17: 3, 1: 2 }, dice: [3, 2], moves: [[8, 5, 3]] },
    html: `<p>A point with just one checker on it is called a <b>blot</b>. If you land on a blot of the computer’s, you <b>hit</b> it: its checker goes to the bar, and has to start its journey all over again.</p>
      <p>Here your 3 hits the computer’s blot on your 5-point. The computer can hit your blots in the same way, so try not to leave them where its rolls can reach them.</p>` },
  { title: 'Coming back in from the bar', board: { alt: 'Your checker on the bar can enter with the 3 on the 22-point; the 6 is blocked', meBar: 1, me: { 6: 5, 8: 3, 13: 4, 24: 2 }, bert: { 19: 4, 20: 2, 21: 2, 12: 4, 17: 3 }, dice: [6, 3], ok: [22], no: [19], moves: [[25, 22, 3]] },
    html: `<p>When one of your checkers is hit, it goes to the bar. Before you can move anything else, it has to come back in, in <b>The computer’s home board</b> (top right): a 1 enters on your 24-point, a 2 on your 23-point, and so on up to a 6 on your 19-point.</p>
      <p>It can only enter on a point that isn’t blocked. Here the 6 is blocked, the 3 enters. If both numbers are blocked, you can’t move at all: you <b>dance</b> and your turn is over.</p>` },
  { title: 'Making points and primes', board: { alt: 'Your six points in a row from the 4-point to the 9-point trap the computer’s checker on your 2-point', me: { 4: 2, 5: 2, 6: 3, 7: 2, 8: 2, 9: 2, 13: 2 }, bert: { 2: 1, 19: 4, 20: 3, 21: 3, 12: 4 }, zones: [[4, 9, 'A prime']] },
    html: `<p>Two or more of your checkers on a point <b>make</b> that point: the computer can’t land there, and your checkers there are safe.</p>
      <p>Several made points in a row are hard to get past. Six in a row is called a <b>prime</b>: the computer’s checker behind it can’t get past at all until you break it.</p>` },
  { title: 'Bearing off', board: { alt: 'All your checkers are home; with 6-4 you bear off from the 6-point and the 4-point', me: { 6: 2, 5: 3, 4: 3, 2: 2, 1: 2 }, meOff: 3, bert: { 19: 4, 20: 3, 22: 3 }, bertOff: 5, dice: [6, 4], moves: [[6, 0, 6], [4, 0, 4]] },
    html: `<p>Once <b>all 15</b> of your checkers are in your home board, you can start taking them off: <b>bearing off</b>. A 6 takes a checker off the 6-point, a 4 one off the 4-point, and so on.</p>
      <p>If there is no checker on the point of the number you rolled, you must move a checker from a higher point. If there is none higher either, you take one off from your highest point. You may also use a roll to move inside your home board instead. If one of your checkers is hit now, it must come all the way home before you bear off again.</p>` },
  { title: 'Winning: single game, gammon, backgammon', board: null,
    html: `<p>The first player to bear off all 15 checkers wins the game. How many points it is worth depends on how far behind the loser is:</p>
      <ul class="why"><li><b>Single game</b>, 1 point: the loser has borne off at least one checker.</li>
      <li><b>Gammon</b>, 2 points: the loser hasn’t borne off any checkers.</li>
      <li><b>Backgammon</b>, 3 points: the loser hasn’t borne off any checkers and still has a checker on the bar or in the winner’s home board.</li></ul>
      <p>These points are multiplied by the value of the doubling cube.</p>` },
  { title: 'The doubling cube', board: Object.assign({ alt: 'The doubling cube in the middle of the left edge, at 64 because nobody has doubled yet', cube: { v: 64, owner: -1 } }, START),
    html: `<p>A game starts with a stake of 1 point. Before you roll, if you think you are winning, you can <b>double</b>: offer to play on for twice the stake.</p>
      <p>The computer then chooses. It can <b>pass</b>: it gives up and you win the current stake. Or it can <b>take</b>: the game goes on for double, and it now owns the cube, so only it can double next. The computer can double you in the same way.</p>
      <p>At the start the cube lies in the middle showing 64, its highest value; the stake is still 1. After a double it shows 2 and moves to the side of the player who took it.</p>` },
  { title: 'Matches and the Crawford rule', board: null,
    html: `<p>You play a <b>match</b>: the first to reach a set number of points wins (5 here; you can change it in Settings). Each game adds its points to the winner’s score.</p>
      <p>When one player first gets within one point of winning the match, the next game is the <b>Crawford game</b>: no one may double in it. After that, doubling is allowed again. The score bar tells you when a Crawford game is being played.</p>` },
  { title: 'Starting a game', board: Object.assign({ alt: 'The opening roll: you roll a 5, the computer a 3, so you move first and play 5-3', opening: [5, 3] }, START),
    html: `<p>To start a game, you and the computer each roll one die. The higher number moves first and plays both numbers as its first roll. On a tie you both roll again. After that you take turns.</p>
      <p>That’s everything you need to play. You don’t have to know any strategy yet: play your moves, and the coach will tell you when a different move was better and why.</p>` },
];
const CPU15 = { 1: 2, 12: 5, 17: 3, 19: 5 };
/* strategy lessons, from Help; same form as RULES */
const STRATEGY = [
  { title: 'The points worth making', board: { alt: 'Your 4-, 5- and 6-point made, with the bar point highlighted', me: { 4: 2, 5: 2, 6: 3, 8: 3, 13: 3, 24: 2 }, bert: CPU15, zones: [[4, 7, 'Your key points']] },
    html: `<p>Not every point is worth the same. The most valuable ones are next to your 6-point: your <b>5-point</b> first, then your <b>4-point</b> and your <b>bar point</b> (7). Together they form a wall in front of the computer’s back checkers, and they make it hard to come in after a hit.</p>
      <p>Your 1- and 2-point are too deep early on: checkers there no longer block anything. If a roll makes one of the key points, that is usually the play.</p>` },
  { title: 'Hold an anchor', board: { alt: 'Your two checkers on the 20-point form an anchor in the computer’s home board', me: { 20: 2, 13: 5, 8: 3, 6: 5 }, bert: CPU15, zones: [[20, 20, 'Anchor']] },
    html: `<p>A point you hold in the computer’s home board is an <b>anchor</b>. With one, you can always come in from the bar, so you can never be shut out and can take more risks elsewhere.</p>
      <p>The best anchor is your <b>20-point</b> (the computer’s 5-point), then the 21- and 18-point. They also block the computer and are easy to leave later. An anchor on the 24-point is safe but hard to escape from. Don’t give a good anchor up without a reason.</p>` },
  { title: 'Build a prime', board: { alt: 'Your five points in a row from the 4- to the 8-point hold two computer checkers on your 3-point', me: { 4: 2, 5: 2, 6: 3, 7: 2, 8: 3, 13: 3 }, bert: { 3: 2, 12: 5, 17: 3, 19: 5 }, zones: [[4, 8, 'Five in a row']] },
    html: `<p>Points in a row are far stronger than the same points with gaps. Behind these five, the computer can only get out with a <b>6</b>, and only because it stands right at the edge.</p>
      <p>With a prime, bring extra checkers as spares so you can keep it while the computer has to break up its own board. If you are trapped yourself, move up to the <b>edge</b> of the prime: from further back you need two good rolls to escape.</p>` },
  { title: 'Count the shots', board: { alt: 'Your blot on the 9-point is 8 pips from the computer’s checkers on your 1-point', me: { 9: 1, 6: 5, 8: 3, 13: 4, 24: 2 }, bert: CPU15, zones: [[9, 9, '8 away']] },
    html: `<p>Before you leave a blot, count how far the computer’s checkers are from it. Out of 36 rolls, this many hit when nothing is in the way:</p>
      <table class="ertable shots"><tbody><tr><th>Distance</th><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td><td>6</td><td>7</td><td>8</td><td>9</td><td>10</td><td>11</td></tr><tr><th>Rolls</th><td>11</td><td>12</td><td>14</td><td>15</td><td>15</td><td>17</td><td>6</td><td>6</td><td>5</td><td>3</td><td>2</td></tr></tbody></table>
      <p>So within 6, <b>closer is safer</b>; and 7 or more away is much safer than 6 or less. Also weigh what a hit costs: early on, losing a checker from your home board costs little, but one that is almost home costs a lot.</p>` },
  { title: 'When to hit', board: { alt: 'Your 13-point checker can hit the computer’s blot on your 7-point with a 6', me: { 6: 5, 8: 3, 13: 5, 24: 2 }, bert: { 1: 1, 7: 1, 12: 5, 17: 3, 19: 5 }, dice: [6, 1], moves: [[13, 7, 6], [8, 7, 1]] },
    html: `<p>A hit costs the computer ground in the race and half its next roll, since it has to come in first. Hit when it takes away a good roll, when the computer is about to make a key point, or when you make a point at the same time, as here.</p>
      <p>Be careful with a <b>loose</b> hit deep in your home board: if the computer hits back from the bar, you lose far more than it did. The stronger your home board and the weaker the computer’s, the more you can risk.</p>` },
  { title: 'Duplicate the computer’s good numbers', board: { alt: 'Your blots on the 5- and 16-point are both hit by a 4', me: { 5: 1, 16: 1, 6: 4, 8: 3, 13: 4, 24: 2 }, bert: CPU15, ok: [5, 16] },
    html: `<p>If you must leave two blots, try to have the computer need the <b>same number</b> for both. Here it needs a 4 from your 1-point to hit on the 5-point, and also a 4 from the 12-point to hit on the 16-point. That is called <b>duplication</b>.</p>
      <p>If it needed a 4 for one and a 3 for the other, many more rolls would hit. It works just as well when the computer needs that number for something else, such as escaping or making a point.</p>` },
  { title: 'Spread your own good numbers', board: { alt: 'Your checkers on the 10-, 9-, 8- and 6-point all aim at your 5-point', me: { 10: 1, 9: 1, 8: 3, 6: 5, 13: 3, 24: 2 }, bert: CPU15, ok: [5] },
    html: `<p>For yourself you want the opposite: many <b>different</b> numbers that do something good. Here a 5, 4, 3 or 1 each brings a checker to your 5-point, so any two of them make it.</p>
      <p>Checkers placed like this are called <b>builders</b>. Six on one point and none elsewhere can do much less, so avoid stacking.</p>` },
  { title: 'Know who is ahead in the race', board: null,
    html: `<p>The <b>pip count</b> next to each tray is how far that side still has to go. It tells you what kind of game you want:</p>
      <ul class="why"><li><b>Ahead:</b> break contact and run home safely. Trade safety for nothing you don’t need.</li>
      <li><b>Behind:</b> keep contact. Hold your anchor or the midpoint (13) and wait for a shot.</li></ul>
      <p>In a pure race, a rule of thumb for the cube: double when you lead by about 8% of your own count, and take when you are behind by up to about 12%.</p>` },
  { title: 'Doubling and taking', board: Object.assign({ alt: 'The doubling cube on 2, owned by you', cube: { v: 2, owner: 0 } }, START),
    html: `<p>Passing a double costs 1 point. Taking and losing costs 2, taking and winning earns 2. So you should <b>take when you win at least about 1 game in 4</b>. Owning the cube helps, so a little less is enough; many gammon losses mean you need more.</p>
      <p>Double when you are clearly ahead and one good exchange would make the computer pass. If you are far ahead <b>and</b> often win a gammon, play on instead. The score changes these numbers; the coach takes that into account.</p>` },
  { title: 'Bringing it home', board: { alt: 'With the computer still on your 1-point, clear your 8- and 7-point before the others', me: { 8: 2, 7: 2, 6: 3, 5: 3, 4: 3, 3: 2 }, bert: { 1: 2, 19: 5, 20: 4, 21: 4 }, zones: [[7, 8, 'Clear these first']] },
    html: `<p>While the computer can still hit you, clear your points <b>from the back</b>, keep an even number of checkers on the last two points, and avoid gaps.</p>
      <p>Without contact, just waste no pips: bring checkers to the 6-, 5- and 4-point, then take one off with every number you can. If you are far behind, <b>save the gammon</b> first: get your last checkers into your home board by the shortest way and take one off.</p>` },
];
let rulesNav = null;   // arrow keys while the lessons are open
function showRules() { return showLessons(RULES, 'Start playing'); }
async function showLessons(list, last) {
  let i = 0;
  const body = () => { const r = list[i]; return `${r.board ? miniBoard(r.board) : ''}<div class="rtext"><p class="rprog">Step ${i + 1} of ${list.length}</p>${r.html}</div>`; };
  const p = dialog({ title: list[0].title, cls: 'rules', html: `<div class="rstep" id="rulesBody">${body()}</div><button type="button" hidden data-value="done"></button>`,
    buttons: [{ label: 'Close', value: 'close', esc: true }, { label: 'Back', action: () => go(-1) }, { label: 'Next', primary: true, action: () => go(1) }] });
  const d = $('dialog'), [, back, next] = d.querySelectorAll('.acts button');
  const show = () => {
    $('dlgTitle').textContent = list[i].title; $('rulesBody').innerHTML = body(); d.scrollTop = 0;
    back.disabled = i === 0; next.textContent = i === list.length - 1 ? last : 'Next';
  };
  function go(k) {
    if (i + k >= list.length) { d.querySelector('[data-value=done]').click(); return; }
    i = Math.max(0, i + k); show(); (k > 0 ? next : back.disabled ? next : back).focus({ preventScroll: true });
  }
  show(); rulesNav = go;
  try { return await p; } finally { rulesNav = null; }
}
async function askRules() {
  const v = await dialog({ cls: 'rulesAsk', title: 'Want to learn the rules?', html: `<p>New to backgammon? I can explain the rules step by step, with pictures. It takes about five minutes.</p>
    <p>You can also find them later under <b>Help</b> (the <b>?</b> button).</p>`,
    buttons: [{ label: 'No, thanks', value: 'no', esc: true }, { label: 'Explain the rules', value: 'yes', primary: true }] });
  if (v === 'yes') await showRules();
}
async function openHelp() {
  if (dlgOpen || S.preview || TOUR.open) return;
  const v = await dialog({ title: 'Help', html: `<p>Take the tour to see what everything on the screen does, read the rules of backgammon step by step, or learn some strategy: which points to make, when to hit, how to count shots and when to double.</p>`,
    buttons: [{ label: 'Close', value: 'close', esc: true }, { label: 'Rules of backgammon', value: 'rules' }, { label: 'Strategy', value: 'strategy' }, { label: 'Tour of the screen', value: 'tour', primary: true }] });
  if (v === 'rules') showRules(); else if (v === 'strategy') showLessons(STRATEGY, 'Done'); else if (v === 'tour') startTour(false);
}

/* The tour: a card next to a highlighted part of the screen, steps forwards and backwards, closable at any time.
   Narrow screens open the drawer for the parts that live in it. */
const TOUR = { open: false, i: 0, steps: [], first: false, el: null };
function rectOf(...sels) {
  let r = null;
  for (const sel of sels) for (const el of document.querySelectorAll(sel)) {
    if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue;
    const b = el.getBoundingClientRect(); if (!b.width || !b.height) continue;
    r = r ? { left: Math.min(r.left, b.left), top: Math.min(r.top, b.top), right: Math.max(r.right, b.right), bottom: Math.max(r.bottom, b.bottom) } : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  }
  return r;
}
function boardRect(x0, y0, x1, y1) {   // a part of the board, in board coordinates
  const b = $('board').getBoundingClientRect(), k = b.width / G.W;
  return { left: b.left + x0 * k, top: b.top + y0 * k, right: b.left + x1 * k, bottom: b.top + y1 * k };
}
function tourSteps() {
  const touch = TOUCH.matches, drawer = landMode;
  const st = [
    { title: 'Welcome to Backgammon Coach', html: `<p>You play backgammon against <b>The computer</b>, a computer opponent. A coach watches every move you make and explains your mistakes, so you get better while you play.</p>
      <p>This short tour shows you around the screen. Use <b>Next</b> and <b>Back</b>, or close it at any time.</p>` },
    { title: 'The board', target: () => rectOf('#boardWrap'), html: `<p>You play the <b>light</b> checkers, the computer the <b>red</b> ones. You move from the top right, round the board, to your home board at the bottom right. The computer moves the other way.</p>` +
      (touch ? `<p>To move, tap a checker: it moves by the higher die. You can also drag it to one of the highlighted points.</p>`
        : `<p>To move, click a checker: it moves by the higher die. A right-click moves it by the lower die, and you can also drag it. Hover over a checker to see where it can go.</p>`) },
    { title: 'The doubling cube', target: () => boardRect(2, G.top - 4, 68, G.bot + 4), html: `<p>The cube on the left edge shows the stakes. Before you roll you can <b>double</b> them by clicking the cube: it lights up when you may. The rules explain how that works.</p>` },
    { title: 'Off the board, and pip counts', target: () => boardRect(G.tx - 4, G.top - 4, G.tx + G.tw + 4, G.bot + 4), html: `<p>Checkers you bear off go into this tray. The numbers are the <b>pip counts</b>: how far each side still has to move in total. Lower is better.</p>` },
    { title: 'How good was your move?', target: () => boardRect(G.bx - 40, G.mid - 46, G.bx + G.bw + 40, G.mid + 46), demo: '<span class="rating best"><span class="sym" aria-hidden="true">★</span>Best</span>', html: `<p>After each of your moves the coach puts a badge here: <b class="t-best">Best</b>, <b class="t-good">Good</b>, <b class="t-warn">Inaccuracy</b> or <b class="t-bad">Blunder</b>. ${touch ? 'Tap' : 'Hover over'} it to compare your move with the strongest one.</p>
      <p>When you blunder, the game stops and the coach explains what went wrong.</p>` },
    { title: 'Your buttons', target: () => rectOf(drawer ? '#controls' : '#dock'), html: `<p>This line says what to do next. <b>Done</b> finishes your move; <b>Undo</b> and <b>Hint</b> appear when you can use them. You roll with the gold <b>Roll</b> button on the board.</p>` +
      (drawer ? '<p>Below it you’ll see the coach’s verdict on your last move and, where there’s room, the latest moves.</p>' : '') +
      (touch ? '' : `<p>Keyboard: Space rolls and finishes a move, U undoes, H gives a hint, D doubles.</p>`) },
    { title: 'The score', target: () => rectOf(LAND.matches ? '#railTop' : '.score'), html: `<p>You play a match: the first to ${ST.matchLength} point${ST.matchLength > 1 ? 's' : ''} wins. A game is worth 1 point, or more with a gammon or when the cube was doubled.</p>` },
  ];
  if (drawer) st.push({ title: 'Coach & menu', target: () => rectOf('#btnDrawer'), html: `<p>Your level, the menu and the coach’s notes are behind this button. ${touch ? 'You can also swipe in from the right edge of the screen.' : ''}</p>` });
  st.push(
    { title: 'The coach', drawer: true, scroll: 'aside.coach > section', target: () => rectOf('aside.coach > section:first-child'), html: `<p>The coach writes its comments here: why a move was a mistake and which of the computer’s rolls punish it. After <b>Hint</b> it lists the strongest plays.</p>` },
    { title: 'Your progress and the moves', drawer: true, scroll: 'aside.coach > section:nth-of-type(3)', target: () => rectOf('aside.coach > section:nth-of-type(3)', 'aside.coach > section:nth-of-type(4)'), html: `<p>Your <b>error rate</b> shows how well you play: lower is better, under 5 is expert level. Click it to see other periods.</p>
      <p>Below it are all moves of the game, newest first, with a mark after each of yours.</p>` },
    { title: 'Your level', drawer: true, scroll: '.segwrap', target: () => rectOf('.segwrap'), html: levelTourText() },
    { title: 'The menu', drawer: true, scroll: '#btnNew', target: () => rectOf('#btnNew', '#btnPractice', '#btnResign', '#btnHelp', '#btnSet', '.tools #btnFull'), html: `<p><b>New match</b> starts over. <b>Practice</b> replays positions where you blundered, so you learn from them. <b>Resign</b> gives up the game.</p>
      <p>The <b>?</b> brings back this tour and the rules, the sliders open <b>Settings</b>, and the last button switches to full screen.</p>` },
    { title: 'Ready to play', html: `<p>Press <b>Roll</b> to start: you and the computer each roll one die, and the higher number moves first.</p><p>Good luck!</p>` });
  return st;
}
function startTour(first) {
  if (TOUR.open) return;
  const el = TOUR.el || (TOUR.el = buildTour());
  Object.assign(TOUR, { open: true, first, i: 0, steps: tourSteps() });
  el.hidden = false; tourShow();
}
function buildTour() {
  const el = document.createElement('div'); el.className = 'tour'; el.id = 'tour'; el.hidden = true;
  el.innerHTML = `<div class="hole"></div><div class="card" role="dialog" aria-modal="true" aria-labelledby="tourTitle">
    <button type="button" class="iconbtn x" id="tourClose" aria-label="Close the tour" title="Close the tour">✕</button>
    <h2 id="tourTitle"></h2><div id="tourText"></div>
    <div class="nav"><span class="dots" id="tourDots" aria-hidden="true"></span><span class="cnt" id="tourCnt"></span>
    <button type="button" class="btn" id="tourBack">Back</button><button type="button" class="btn primary" id="tourNext">Next</button></div></div>`;
  document.body.appendChild(el);
  el.querySelector('#tourClose').onclick = () => endTour();
  el.querySelector('#tourBack').onclick = () => tourGo(-1);
  el.querySelector('#tourNext').onclick = () => tourGo(1);
  addEventListener('resize', () => { if (TOUR.open) tourPlace(); });
  return el;
}
function tourGo(k) {
  if (TOUR.i + k >= TOUR.steps.length) { endTour(); return; }
  TOUR.i = Math.max(0, TOUR.i + k); tourShow();
  const b = $(k < 0 && TOUR.i > 0 ? 'tourBack' : 'tourNext'); b.focus({ preventScroll: true });
}
let tourT = 0;
function tourShow() {
  const s = TOUR.steps[TOUR.i], n = TOUR.steps.length;
  $('tourTitle').textContent = s.title; $('tourText').innerHTML = s.html;
  $('tourCnt').textContent = `${TOUR.i + 1} of ${n}`;
  $('tourDots').innerHTML = TOUR.steps.map((x, j) => `<i class="${j === TOUR.i ? 'on' : ''}"></i>`).join('');
  $('tourBack').disabled = TOUR.i === 0; $('tourNext').textContent = TOUR.i === n - 1 ? 'Finish' : 'Next';
  let wait = 0;
  if (landMode) {
    const open = $('drawer').classList.contains('open');
    if (s.drawer && !open) { openDrawer(); wait = 260; } else if (!s.drawer && open) { closeDrawer(); wait = 260; }
  }
  if (reduceMotion) wait = 0;
  clearTimeout(tourT);
  const go = () => { if (s.scroll) { const t = document.querySelector(s.scroll); if (t) t.scrollIntoView({ block: 'nearest' }); } tourPlace(); };
  if (wait) { TOUR.el.classList.add('moving'); tourT = setTimeout(() => { TOUR.el.classList.remove('moving'); go(); }, wait); } else go();
}
function tourPlace() {
  const s = TOUR.steps[TOUR.i], el = TOUR.el, hole = el.querySelector('.hole'), card = el.querySelector('.card');
  const vw = innerWidth, vh = innerHeight, m = 8, gap = 14, pad = 6;
  let r = s.target ? s.target() : null;
  card.style.width = '';
  el.classList.toggle('nohole', !r);
  if (!r) { const cw = card.offsetWidth, ch = card.offsetHeight; card.style.left = Math.round((vw - cw) / 2) + 'px'; card.style.top = Math.round(Math.max(m, (vh - ch) / 2)) + 'px'; return; }
  r = { left: Math.max(2, r.left - pad), top: Math.max(2, r.top - pad), right: Math.min(vw - 2, r.right + pad), bottom: Math.min(vh - 2, r.bottom + pad) };
  if (hole.dataset.demo !== (s.demo || '')) { hole.innerHTML = s.demo || ''; hole.dataset.demo = s.demo || ''; }
  Object.assign(hole.style, { left: r.left + 'px', top: r.top + 'px', width: (r.right - r.left) + 'px', height: (r.bottom - r.top) + 'px' });
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const fit = () => {
    const cw = card.offsetWidth, ch = card.offsetHeight, cx = clamp((r.left + r.right - cw) / 2, m, vw - cw - m), cy = clamp((r.top + r.bottom - ch) / 2, m, vh - ch - m);
    if (r.bottom + gap + ch <= vh - m) return [cx, r.bottom + gap];
    if (r.top - gap - ch >= m) return [cx, r.top - gap - ch];
    if (r.right + gap + cw <= vw - m) return [r.right + gap, cy];
    if (r.left - gap - cw >= m) return [r.left - gap - cw, cy];
    return null;
  };
  let at = fit();
  if (!at) {   // no room at the natural width: narrow the card into the wider side space
    const right = vw - r.right - gap - m, left = r.left - gap - m, w = Math.max(right, left);
    if (w >= 230) { card.style.width = Math.floor(w) + 'px'; at = fit(); }
  }
  if (!at) {   // still none: over the target, at the screen edge farthest from its middle
    card.style.width = '';
    const cw = card.offsetWidth, ch = card.offsetHeight, mid = (r.top + r.bottom) / 2;
    at = [(vw - cw) / 2, mid > vh / 2 ? m : vh - ch - m];
  }
  card.style.left = Math.round(at[0]) + 'px'; card.style.top = Math.round(at[1]) + 'px';
}
function endTour() {
  if (!TOUR.open) return;
  TOUR.open = false; clearTimeout(tourT); TOUR.el.hidden = true;
  if (landMode) closeDrawer();
  try { localStorage.setItem(IKEY, '1'); } catch (e) { /* ignore */ }
  if (TOUR.first) askRules();
}
function tourKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); endTour(); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); tourGo(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); if (TOUR.i > 0) tourGo(-1); }
  else if (e.key === 'Tab') {   // keep the focus inside the card
    const f = [...TOUR.el.querySelectorAll('button:not([disabled])')]; const i = f.indexOf(document.activeElement);
    e.preventDefault(); f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus();
  }
}
function levelTourText() {
  const locked = LEVEL_ORDER.slice(ST.unlocked + 1).map(v => `<b>${LEVEL_NAMES[v]}</b>`);
  const list = a => a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a[0];
  return `<p>Your level: <b>Beginner</b>, <b>Intermediate</b>, <b>Advanced</b> or <b>Expert</b>. It sets how well the computer plays and how strictly the coach rates your moves: a beginner gets more room before a move counts as a mistake.</p>` +
    (locked.length ? `<p>${list(locked)} ${locked.length > 1 ? 'are' : 'is'} locked for now (the lock symbol). Win ${UNLOCK_WINS} matches at a level to unlock the next one. You can always go back to a lower level.</p>`
      : `<p>All four levels are unlocked; you can change your level at any time.</p>`);
}
function firstVisit() {
  try {
    const v = localStorage.getItem(IKEY);
    if (v === 'tour') return true;   // reloaded during the first tour: show it again
    if (v) return false;
    if (['bgcoach.settings', 'bgcoach.game', 'bgcoach.stats', 'bgcoach.practice'].some(k => localStorage.getItem(k))) { localStorage.setItem(IKEY, '1'); return false; }   // played before this tour existed
    localStorage.setItem(IKEY, 'tour'); return true;
  } catch (e) { return false; }
}

/* ---------- wiring ---------- */
function init() {
  drawStatic();
  const svg = $('board');
  svg.addEventListener('pointerdown', onDown);
  svg.addEventListener('pointermove', onMove);
  svg.addEventListener('pointerup', onUp);
  svg.addEventListener('pointercancel', onCancel);
  svg.addEventListener('pointerleave', clearHover);
  svg.addEventListener('contextmenu', e => e.preventDefault());   // right-click moves by the lower die
  $('bRoll').onclick = onRoll;
  rollDice();
  $('bSkip').onclick = () => { if (S.noMove && S.skipTurn) S.skipTurn(); else skipClosedOut(); };
  $('bDouble').onclick = onDouble;
  $('btnUndo').onclick = onUndo;
  $('btnDone').onclick = () => { if (S.ts && S.ts.played.length === S.ts.maxUsed && !S.busy) finishHumanMove(false); };
  $('btnHint').onclick = onHint;
  // your rated moves in the move list: click (or Enter) to look at that position again with the coach
  $('log').addEventListener('click', e => { const li = e.target.closest && e.target.closest('li.review'); if (li) reviewMove(li); });
  $('log').addEventListener('keydown', e => { const li = (e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('li.review'); if (li) { e.preventDefault(); reviewMove(li); } });
  $('btnNew').onclick = confirmNew;
  $('btnResign').onclick = onResign;
  $('btnPractice').onclick = togglePractice;
  $('stPR').onclick = openErrorRates;
  updatePracticeBtn();
  $('btnSet').onclick = openSettings;
  $('btnHelp').onclick = openHelp;
  $('btnFull').onclick = toggleFull; $('btnFull2').onclick = toggleFull;
  document.addEventListener('fullscreenchange', updateFullBtn); document.addEventListener('webkitfullscreenchange', updateFullBtn);
  updateFullBtn();
  document.querySelectorAll('input[name=lvl]').forEach(r => {
    r.onchange = () => changeLevel(r.value);
    r.closest('label').addEventListener('click', e => { if (r.disabled) { e.preventDefault(); toast(`${LEVEL_NAMES[r.value]}: ${lockNote(r.value)}`); } });
  });
  if (!levelOpen(ST.level)) ST.level = LEVEL_ORDER[ST.unlocked];
  showLocks();
  document.addEventListener('keydown', e => {
    if (TOUR.open) { tourKey(e); return; }
    if (rulesNav && dlgOpen && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); rulesNav(e.key === 'ArrowRight' ? 1 : -1); return; }
    if (cfOpen) { if (e.key === 'Escape') cfOpen(); return; }
    if (dlgOpen) { if (e.key === 'Escape' && dlgResolve) dlgResolve(); return; }
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName))) { e.preventDefault(); toggleFull(); return; }
    // you can't move: Space, Enter or Escape skips the turn, whatever button has the focus
    if ((S.noMove && S.skipTurn || closedOutNow()) && (e.key === ' ' || e.key === 'Enter' || e.key === 'Escape') && !(e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName))) { e.preventDefault(); if (S.noMove) S.skipTurn(); else skipClosedOut(); return; }
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'BUTTON')) return;
    const g = S.g; if (!g) return;
    if (e.key === ' ' || e.key === 'Enter') {
      if (g.phase === 'opening' || g.phase === 'preroll') { e.preventDefault(); onRoll(); }
      else if (g.phase === 'move' && S.ts && S.ts.played.length === S.ts.maxUsed) { e.preventDefault(); finishHumanMove(false); }
    } else if (e.key === 'u' || e.key === 'Backspace') { if (g.phase === 'move') { e.preventDefault(); onUndo(); } }
    else if (e.key === 'h') { onHint(); }
    else if (e.key === 'd') { onDouble(); }
    else if (e.key === 'Escape') { if ($('drawer').classList.contains('open')) closeDrawer(); else if (S.sel != null) clearSel(); }
  });
  initDrawer();
  Calc.start();
  const first = firstVisit();
  if (!restoreGame()) newMatch();
  if (first) setTimeout(() => startTour(true), 300);
}
init();
window.__bg = { buildExplanation, explainBody, explainShort, tagFor, STRATEGY, rulesPos, LSTATSget: () => LSTATS, cubeLevel, beginHumanTurn, trendHTML, kindsHTML, PRget: () => PR, severity, endGame, setLevel, showLocks, LEVEL_ORDER, updateUI, TOUR, RULES, startTour, showRules, Calc, S, E, ST, destinations, slotXY, pointX, G, cpuTurn, startHumanMove, finishHumanMove, render };
})();
