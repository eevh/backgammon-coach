"""Plays real games in a headless browser and fails on any page error.

It clicks through everything a player can reach: rolling, moving checkers by click, right-click and drag
(checking that a click uses the higher die and a right-click the lower), undo, doubling,
taking and passing, blunder panels (including "Show stronger play" and "Take back"), game and match ends.
It also checks that the board, score and main buttons stay on screen and that the page never scrolls, at each viewport,
and walks through the first-visit tour, the rules and the Help button.

Setup once:  pip install playwright && python -m playwright install chromium
Run:         python tests/browser/playthrough.py                 (desktop, phone portrait, phone landscape)
             python tests/browser/playthrough.py --steps 1500 --level perfect --only desktop
"""
import argparse, os, pathlib, random, re, subprocess, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
# Tests the built single-file game; it is rebuilt from src/ first so it is never stale.
subprocess.run(['node', str(ROOT / 'tools' / 'build.mjs')], check=True)
PAGE = (ROOT / 'build' / 'backgammon.html').as_uri()

VIEWPORTS = {
    'desktop': dict(viewport={'width': 1320, 'height': 900}),
    'phone-portrait': dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True),
    'phone-landscape': dict(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True),
}

STATE = """(() => { const S = window.__bg.S, d = document.getElementById('dialog'), open = d.offsetParent !== null;
  return { ph: S.g.phase, busy: S.busy, open, title: open ? document.getElementById('dlgTitle').textContent : '',
           btns: open ? [...d.querySelectorAll('.acts button')].map(b => b.textContent) : [],
           banner: !document.getElementById('banner').hidden, game: S.match.game, score: S.match.score.slice(),
           dec: S.stats.dec }; })()"""

# What a reload must bring back: the position at the start of the turn, its dice, the score, cube and move list.
SNAP = """(() => { const S = window.__bg.S, g = S.g, t = S.ts;
  return { ph: g.phase, P: Array.from(t ? t.start : g.P), dice: t ? t.dice : null, score: S.match.score.slice(), game: S.match.game,
           len: S.match.length, cube: g.cube, owner: g.owner, dec: S.stats.dec, log: document.getElementById('log').children.length }; })()"""

# Elements that must be fully visible (when shown) without scrolling the page.
MAIN = {'board': '#board', 'status': '#status', 'roll': '#bRoll', 'done': '#btnDone'}
VISIBLE = """(sels) => { const out = {}; for (const [k, sel] of Object.entries(sels)) {
    const el = document.querySelector(sel); if (!el || el.offsetParent === null) continue;
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) out[k] = 'off screen'; }
  if (document.documentElement.scrollWidth > innerWidth + 1) out.page = 'scrolls sideways';
  if (document.documentElement.scrollHeight > innerHeight + 1) out.pageV = 'scrolls vertically';
  return out; }"""


SHOTS = pathlib.Path(os.environ['BG_SHOTS']) if os.environ.get('BG_SHOTS') else None   # save screenshots of december_check here


def run(name, opts, steps, level, seed):
    rng = random.Random(seed)
    stats = {'moves': 0, 'panels': {}, 'games_started': 0, 'layout_problems': set()}
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**opts)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append('console: ' + m.text) if m.type == 'error' else None)
        # The page is self-contained: anything other than the file itself, data: and blob: (the worker) is a leak.
        page.on('request', lambda r: errors.append('external request: ' + r.url)
                if r.url.split(':', 1)[0] not in ('file', 'data', 'blob') else None)
        page.goto(PAGE)
        page.evaluate("s => { localStorage.clear(); localStorage.setItem('bgcoach.settings', s); }",
                      f'{{"speed":"off","level":"{level}","matchLength":3}}')
        page.reload()
        page.wait_for_timeout(500)
        missing = page.evaluate("""async () => { await document.fonts.ready;
            const want = ['400 16px "Atkinson Hyperlegible"', '700 16px "Atkinson Hyperlegible"',
                          'italic 400 16px "Atkinson Hyperlegible"', '500 16px "Bricolage Grotesque"', '700 16px "Bricolage Grotesque"'];
            await Promise.all(want.map(f => document.fonts.load(f, 'Ab1')));
            return want.filter(f => ![...document.fonts].some(ff => ff.status === 'loaded' &&
              f.includes(ff.family.replace(/"/g, '')) && (ff.style === 'italic') === f.startsWith('italic'))); }""")
        errors += ['font not loaded: ' + f for f in missing]
        st = lambda: page.evaluate(STATE)

        def pt(x, y):
            b = page.locator('#board').bounding_box()
            return b['x'] + x / 1000 * b['width'], b['y'] + y / 690 * b['height']

        for _ in range(steps):
            s = st()
            for k, v in page.evaluate(VISIBLE, MAIN).items():
                stats['layout_problems'].add(f'{k}: {v}')
            if s['open']:
                t = s['title']; stats['panels'][t] = stats['panels'].get(t, 0) + 1
                # the panel's buttons must be on screen without scrolling (the panel space can reach past the fold)
                if page.evaluate("(() => { const a = document.querySelector('#dialog .acts'), d = document.getElementById('drawer');"
                                 " if (d && d.contains(a)) return false; const r = a.getBoundingClientRect();"
                                 " return r.height > 0 && (r.bottom > innerHeight + 1 || r.top < -1); })()"):
                    stats['layout_problems'].add(f'buttons of "{t}" off screen')
                bt = s['btns']
                # a reload must not undo a decision: the computer's double is asked again, a rated move stays rated
                if (t.startswith('The computer doubles') or t == 'That was a blunder' or t.startswith('Blunder')) and rng.random() < 0.3:
                    before = page.evaluate(SNAP)
                    page.reload()
                    page.wait_for_function("() => window.__bg && window.__bg.S.g && (!window.__bg.S.busy || document.getElementById('dialog').offsetParent)")
                    page.wait_for_timeout(300)
                    after = page.evaluate(SNAP); s2 = st()
                    stats['decision_reloads'] = stats.get('decision_reloads', 0) + 1
                    if t.startswith('The computer doubles'):
                        if s2['title'] != t or after['cube'] != before['cube'] or after['P'] != before['P']:
                            errors.append(f'reload during "{t}" lost the double: now "{s2["title"]}", cube {after["cube"]}')
                    elif after['dec'] != before['dec'] or after['score'] != before['score']:
                        errors.append(f'reload during "{t}" changed the rated decisions: {before["dec"]} -> {after["dec"]}')
                    continue
                if 'Show stronger play' in bt and rng.random() < 0.3:
                    page.locator('#dialog .acts button', has_text='Show stronger play').click()
                    page.wait_for_timeout(60)
                    page.locator('#dialog .acts button.primary').click()
                elif 'Take back' in bt and rng.random() < 0.15:
                    page.locator('#dialog .acts button', has_text='Take back').click()
                elif 'Take' in bt and 'Pass' in bt:
                    page.get_by_role('button', name=rng.choice(['Take', 'Pass']), exact=True).click()
                elif 'Roll anyway' in bt:
                    page.get_by_role('button', name='Roll anyway').click()
                elif t == 'You can’t move':
                    page.click('#bSkip')   # Skip turn is only on the board
                else:
                    page.locator('#dialog .acts button.primary').first.click()
                page.wait_for_timeout(40)
                continue
            if s['banner']:
                page.locator('#banner button.primary').first.click(); continue
            if page.is_visible('#bSkip'):   # you can't move: the status line says why, Skip turn is on the board
                stats['panels']['You can’t move'] = stats['panels'].get('You can’t move', 0) + 1
                page.wait_for_timeout(rng.choice([0, 300])); page.click('#bSkip'); page.wait_for_timeout(40); continue
            if s['busy']:
                page.wait_for_timeout(30); continue
            if s['ph'] in ('preroll', 'move') and rng.random() < 0.03:   # reload: the match must carry on where it was
                before = page.evaluate(SNAP)
                page.reload()
                page.wait_for_function("() => window.__bg && window.__bg.S.g && !window.__bg.S.busy")
                after = page.evaluate(SNAP)
                stats['reloads'] = stats.get('reloads', 0) + 1
                if after != before:
                    errors.append(f'reload changed the game: {before} -> {after}')
                continue
            if s['ph'] in ('opening', 'preroll'):
                dbl = page.locator('#bDouble')
                if dbl.is_visible() and rng.random() < 0.1:
                    dbl.click()
                elif page.is_visible('#bRoll'):
                    try: page.click('#bRoll', timeout=3000)
                    except Exception:   # a question (such as resigning a lost game) can open just before the click: answer it first
                        if not page.evaluate(STATE)['open']: raise
                else:
                    page.wait_for_timeout(30)
                page.wait_for_timeout(40); continue
            if s['ph'] == 'move':
                srcs = page.evaluate("""(() => { const B = window.__bg, P = B.S.g.P, o = [];
                    for (let s = 25; s >= 1; s--) if (P[s] > 0) { const d = B.destinations(s); if (d.size) o.push([s, [...d.keys()]]); }
                    return o; })()""")
                if not srcs:
                    page.wait_for_timeout(40); continue
                src, dests = rng.choice(srcs); dst = rng.choice(dests)
                sx, sy = (477, 400) if src == 25 else (page.evaluate(f'window.__bg.pointX({src})'), 70 if src >= 13 else 620)
                dx, dy = (938, 520) if dst == 0 else (page.evaluate(f'window.__bg.pointX({dst})'), 150 if dst >= 13 else 540)
                if rng.random() < 0.3:   # drag
                    page.mouse.move(*pt(sx, sy)); page.mouse.down()
                    page.mouse.move(*pt((sx + dx) / 2, (sy + dy) / 2), steps=4); page.mouse.move(*pt(dx, dy), steps=4)
                    page.mouse.up()
                else:                    # click moves by the higher die, right-click by the lower die
                    right = rng.random() < 0.4
                    ts0 = page.evaluate("(() => { const t = window.__bg.S.ts; return [t.rem.slice(), t.played.length, t.maxUsed]; })()")
                    page.mouse.click(*pt(sx, sy), button='right' if right else 'left')
                    stats['right_clicks'] = stats.get('right_clicks', 0) + right
                    rem, n0, mx = ts0; lo, hi = min(rem), max(rem)
                    # Checkable when both dice give a legal single step from this checker and the move isn't finished.
                    if lo != hi and n0 + 1 < mx and src - lo in dests and src - hi in dests and src - hi >= 1:
                        page.wait_for_function('() => !window.__bg.S.busy')
                        used = page.evaluate(f"(() => {{ const t = window.__bg.S.ts; return t && t.played.length > {n0} ? t.played[{n0}][3] : null; }})()")
                        want = lo if right else hi
                        k = 'right_checks' if right else 'left_checks'
                        stats[k] = stats.get(k, 0) + 1
                        if used != want:
                            errors.append(f"{'right' if right else 'left'}-click on point {src} with {rem} used die {used}, expected {want}")
                stats['moves'] += 1
                page.wait_for_timeout(20)
                undo = page.locator('#btnUndo')
                if undo.is_visible() and undo.is_enabled() and rng.random() < 0.05:
                    undo.click()
                done = page.locator('#btnDone')
                if done.is_visible() and done.is_enabled():
                    done.click()
                continue
            page.wait_for_timeout(40)
        final = st()
        browser.close()
    ok = not errors and not stats['layout_problems']
    print(f"{'PASS' if ok else 'FAIL'}  {name}: {stats['moves']} moves, game {final['game']}, score {final['score']}, "
          f"{final['dec']} decisions rated, {stats.get('reloads', 0)} + {stats.get('decision_reloads', 0)} reloads, {stats.get('right_clicks', 0)} right-clicks, "
          f"die checked {stats.get('left_checks', 0)} left / {stats.get('right_checks', 0)} right, panels seen: {stats['panels']}")
    for e in errors[:10]:
        print('      error:', e)
    for l in sorted(stats['layout_problems']):
        print('      layout:', l)
    return ok


def progress_roundtrip(name, opts):
    """Settings > Export saves everything to a file; Import in an empty browser brings it all back."""
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(accept_downloads=True, **opts)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('request', lambda r: errors.append('external request: ' + r.url)
                if r.url.split(':', 1)[0] not in ('file', 'data', 'blob') else None)
        page.goto(PAGE)
        saved = {
            'bgcoach.settings': '{"speed":"off","level":"perfect","matchLength":7,"showPips":false}',
            'bgcoach.practice': '{"v":1,"counter":3,"items":[{"id":"x","type":"move","sev":"blunder","tag":"t","P":[0],"wrong":2}]}',
            'bgcoach.stats': '{"total":{"dec":40,"loss":1.2,"inacc":3,"blund":1},"days":{"2026-12-01":{"dec":40,"loss":1.2,"inacc":3,"blund":1}},"bestStreak":6}',
        }
        page.evaluate("s => { localStorage.clear(); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }", saved)
        page.reload(); page.wait_for_timeout(300)
        settings = lambda: (page.click('#btnDrawer') if page.locator('#btnDrawer').is_visible() else None, page.click('#btnSet'))
        settings()
        wide = page.evaluate("document.getElementById('dialog').scrollWidth > document.getElementById('dialog').clientWidth + 1")
        if wide: errors.append('settings panel scrolls sideways')
        with page.expect_download() as dl:
            page.click('#fExp')
        f = dl.value.path()
        page.locator('#dialog .acts button', has_text='Cancel').click()
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.settings', '{\"speed\":\"off\"}'); }")
        page.reload(); page.wait_for_timeout(300)
        settings()
        page.set_input_files('#fImp', f)
        page.locator('#cfBox button.primary', has_text='Replace').click()
        page.wait_for_timeout(200)
        got = page.evaluate("() => ({ open: document.getElementById('dialog').offsetParent !== null,"
                            " s: JSON.parse(localStorage.getItem('bgcoach.settings')), p: JSON.parse(localStorage.getItem('bgcoach.practice')),"
                            " t: JSON.parse(localStorage.getItem('bgcoach.stats')), lvl: document.querySelector('input[name=lvl]:checked').value })")
        want_p, want_t = __import__('json').loads(saved['bgcoach.practice']), __import__('json').loads(saved['bgcoach.stats'])
        if got['open']: errors.append('settings panel stayed open after import')
        if got['p'] != want_p: errors.append(f"practice not restored: {got['p']}")
        if got['t'] != want_t: errors.append(f"stats not restored: {got['t']}")
        if (got['s'].get('level'), got['s'].get('matchLength'), got['s'].get('showPips'), got['lvl']) != ('perfect', 7, False, 'perfect'):
            errors.append(f"settings not restored: {got['s']} (level button {got['lvl']})")
        settings()   # a file that isn't ours is refused and changes nothing
        bad = pathlib.Path(f).with_name('bad.json'); bad.write_text('{"hello": 1}')
        page.set_input_files('#fImp', str(bad))
        page.wait_for_timeout(200)
        if page.evaluate("localStorage.getItem('bgcoach.practice')") is None: errors.append('a foreign file wiped the progress')
        if 'isn’t a Backgammon Coach' not in page.locator('#toast').text_content(): errors.append('no message for a foreign file')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  {name}: export and import of saved progress")
    for e in errors: print('      error:', e)
    return not errors


def combined_move_check():
    """Moving one checker with both dice at once is offered only when the order doesn't matter."""
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**VIEWPORTS['desktop'])
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.settings', '{\"speed\":\"off\",\"autoForced\":false}'); }")
        page.reload(); page.wait_for_timeout(300)
        res = page.evaluate("""(blot) => { const B = window.__bg, S = B.S, P = new Int8Array(52);
            P[13] = 5; P[6] = 5; P[8] = 3; P[24] = 2;                       // mine
            P[26 + 6] = 5; P[26 + 8] = 3; P[26 + 24] = 2; P[26 + 11] = 4;   // the computer's
            if (blot) P[26 + 13] = 1; else P[26 + 11]++;                    // his blot on my 12-point, or not
            S.g.P = P; S.g.phase = 'move'; S.g.dice = { side: 0, vals: [6, 1], used: [false, false] };
            B.startHumanMove([6, 1]); const d = B.destinations(13);
            return { six: d.has(6), amb: [...d.amb] }; }""", True)
        if res['six'] or res['amb'] != [6]: errors.append(f'13/6 with a blot on the 12-point should need one die at a time: {res}')
        page.reload(); page.wait_for_timeout(300)
        res = page.evaluate("""() => { const B = window.__bg, S = B.S, P = new Int8Array(52);
            P[13] = 5; P[6] = 5; P[8] = 3; P[24] = 2; P[26 + 6] = 5; P[26 + 8] = 3; P[26 + 24] = 2; P[26 + 11] = 5;
            S.g.P = P; S.g.phase = 'move'; S.g.dice = { side: 0, vals: [6, 1], used: [false, false] };
            B.startHumanMove([6, 1]); const d = B.destinations(13); return { six: d.has(6), amb: [...d.amb] }; }""")
        if not res['six'] or res['amb']: errors.append(f'13/6 without a blot should be one move: {res}')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  desktop: one checker with both dice only when the order doesn't matter")
    for e in errors: print('      error:', e)
    return not errors


def resign_offer_check():
    """The computer's offer to resign says what it concedes: the kind in the title, the points, the cube and the new score."""
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**VIEWPORTS['desktop'])
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.settings', '{\"speed\":\"off\",\"matchLength\":7}'); }")
        # without the saved game, or the reloaded page plays on with the computer's turn while the position is swapped under it
        forget = lambda: page.evaluate("localStorage.removeItem('bgcoach.game')")
        for cube, score, want in [(1, [0, 0], ['a gammon', '2 points', 'You 2 – 0 Computer']), (2, [2, 1], ['a gammon', '4 points', 'cube 2', 'You 6 – 1 Computer'])]:
            forget(); page.reload(); page.wait_for_timeout(300)
            # you: 12 off and 3 left at home; the computer: all 15 on its 12-point, a race it can't win and a likely gammon
            page.evaluate("""([cube, score]) => { const B = window.__bg, S = B.S, P = new Int8Array(52);
                P[0] = 12; P[1] = 2; P[2] = 1; P[26 + 12] = 15;
                S.g.P = P; S.g.cube = cube; S.g.owner = cube > 1 ? 0 : -1; S.match.score = score; S.g.phase = 'cpu'; B.cpuTurn(); }""", [cube, score])
            try: page.wait_for_selector('#boardModal .dialog .rsn', timeout=5000)
            except Exception: errors.append(f'no resign offer with cube {cube}'); continue
            text = page.inner_text('#boardModal .dialog')
            title = page.inner_text('#boardModal .dialog h2')
            on = page.inner_text('#boardModal .rsnScale li.on')
            if 'gammon' not in title: errors.append(f'title should name the gammon: {title!r}')
            if not on.startswith('Gammon'): errors.append(f'the offer marked should be Gammon: {on!r}')
            for w in want:
                if w not in text: errors.append(f'cube {cube}: {w!r} missing from the offer')
        # declined: no new offer for 4 computer turns (nor after a reload), then it may offer again
        forget(); page.reload(); page.wait_for_timeout(300)
        setup = """() => { const B = window.__bg, S = B.S, P = new Int8Array(52);
            P[0] = 12; P[1] = 2; P[2] = 1; P[26 + 9] = 1; P[26 + 6] = 14;   // it may still save the gammon, so playing on can gain more
            B.ST.level = 'perfect'; S.g.P = P; S.g.cube = 1; S.g.owner = -1; S.match.score = [0, 0]; S.g.phase = 'cpu'; B.cpuTurn(); }"""
        def turn_offers():
            page.evaluate(setup)
            try:
                page.wait_for_function("() => document.querySelector('#boardModal .dialog .rsn') || window.__bg.S.g.phase !== 'cpu'", timeout=8000)
            except Exception: errors.append('the computer\'s turn did not finish'); return None
            return page.query_selector('#boardModal .dialog .rsn') is not None
        if not turn_offers(): errors.append('no first offer to decline')
        else:
            page.click('#boardModal button:has-text("Decline")')
            page.wait_for_function("() => window.__bg.S.g.phase !== 'cpu'", timeout=8000)
            page.reload(); page.wait_for_timeout(500)
            if page.query_selector('#boardModal .dialog .rsn'): errors.append('a reload brought the declined offer back')
            for t in range(1, 5):
                if turn_offers(): errors.append(f'offered again {t} turn(s) after the decline'); break
            if not turn_offers(): errors.append('no new offer 5 turns after the decline')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  desktop: the computer's resign offer names the gammon, points, cube and new score; after a decline it waits 4 turns")
    for e in errors: print('      error:', e)
    return not errors


def december_check(name, opts):
    """Resigning the match, the coach on your answer, no waiting when playing on can't gain more, the suggestion to resign,
    the verdict in the end-of-game dialog, Double now not primary, new match = loss, progress tabs, strategy lessons."""
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**opts)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        def fresh(level='perfect', extra=''):
            page.evaluate("([l, x]) => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); localStorage.setItem('bgcoach.settings', JSON.stringify({ speed: 'off', unlocked: 3, level: l, matchLength: 5 })); if (x) localStorage.setItem('bgcoach.stats', x); }", [level, extra])
            page.reload(); page.wait_for_timeout(300)
        put = """([me, cpu, score, turn, cube]) => { const B = window.__bg, S = B.S, P = new Int8Array(52);
            for (const [k, n] of Object.entries(me)) P[+k] = n; for (const [k, n] of Object.entries(cpu)) P[26 + +k] = n;
            S.g.P = P; S.g.opening = null; S.g.cube = cube || 1; S.g.owner = cube > 1 ? 0 : -1; S.match.score = score; S.g.dice = null; S.g.phase = turn; S.busy = false;
            if (turn === 'cpu') B.cpuTurn(); else B.beginHumanTurn(); }"""
        won = {'0': 12, '1': 2, '2': 1}; lost = {'12': 15}
        shot = lambda t: page.screenshot(path=str(SHOTS / f'{name}-{t}.png')) if SHOTS else None
        def fits(what):
            r = page.evaluate("""() => { const d = document.getElementById('dialog'), a = d.querySelector('.acts').getBoundingClientRect();
                return [d.scrollWidth - d.clientWidth, a.bottom - innerHeight, document.documentElement.scrollHeight - innerHeight]; }""")
            if r[0] > 1 or r[1] > 1 or r[2] > 1: errors.append(f'{what}: does not fit {r}')
        # the match is at stake: it resigns the match, not a point
        fresh(); page.evaluate(put, [won, lost, [4, 0], 'cpu', 1]); page.wait_for_selector('#boardModal .rsn', timeout=8000)
        if page.inner_text('#boardModal h2') != 'The computer resigns the match': errors.append(f"match: {page.inner_text('#boardModal h2')!r}")
        shot('match'); fits('match resign')
        page.click('#boardModal .btn.primary'); page.wait_for_function("() => document.querySelector('#overlay #dialog h2')", timeout=8000)
        if 'You won the match' not in page.inner_text('#dialog'): errors.append('accepting did not win the match')
        if page.evaluate("JSON.stringify(window.__bg.LSTATSget().levels)") != '{"perfect":{"w":1,"l":0}}': errors.append('win not counted per level')
        # playing on can't win more (a certain gammon; or the computer has checkers off, so no gammon): a message, not a choice
        for level in ['easy', 'perfect']:
            for cpu, what, pts in [(lost, 'a gammon', 2), ({'0': 3, '6': 12}, 'a single game', 1)]:
                fresh(level); page.evaluate(put, [{'0': 14, '1': 1}, cpu, [0, 0], 'cpu', 1]); page.wait_for_selector('#boardModal .rsn', timeout=8000)
                title, acts = page.inner_text('#boardModal h2'), page.inner_text('#boardModal .acts').strip()
                if title != f'The computer resigns {what}' or acts != 'Continue': errors.append(f'{level}, no choice: {title!r}, {acts!r}')
                shot(f'message{pts}'); fits('resign message')
                page.click('#boardModal .btn.primary'); page.wait_for_selector('#overlay #dialog h2', timeout=8000)
                if page.evaluate('window.__bg.S.match.score[0]') != pts: errors.append(f'{level}: {what} did not score {pts}')
        # a single game accepted when a gammon was very likely: a mistake, shown to the player
        fresh('easy'); page.evaluate("() => { crypto.getRandomValues = a => { a[0] = 1; return a; }; }")   # its idea of the gammon chance is far too low
        page.evaluate(put, [{'0': 12, '1': 2, '2': 1}, {'11': 3, '6': 3, '5': 2, '4': 3, '3': 2, '1': 2}, [0, 0], 'cpu', 1]); page.wait_for_selector('#boardModal .rsn', timeout=8000)
        if 'a single game' not in page.inner_text('#boardModal h2'): errors.append(f"Beginner offer: {page.inner_text('#boardModal h2')!r}")
        page.click('#boardModal .btn.primary'); page.wait_for_function("() => /Accepted too little/.test(document.getElementById('dialog').textContent)", timeout=8000)
        shot('toolittle')
        # you can't win and can't avoid the gammon: suggest resigning two points
        fresh(); page.evaluate(put, [{'12': 15}, {'0': 12, '1': 2, '2': 1}, [0, 0], 'preroll', 1])
        page.wait_for_selector('#boardModal h2', state='visible', timeout=8000)
        if page.inner_text('#boardModal h2') != 'Resign a gammon?' or '2 points' not in page.inner_text('#boardModal .acts'): errors.append(f"suggestion: {page.inner_text('#boardModal')!r}")
        shot('suggest'); fits('suggestion')
        page.click('#boardModal button:has-text("Play on")'); page.wait_for_timeout(200)
        if not page.is_visible('#bRoll'): errors.append('Play on: no Roll button')
        page.evaluate("() => window.__bg.beginHumanTurn()"); page.wait_for_timeout(500)
        if page.is_visible('#boardModal'): errors.append('the suggestion came back in the same game')
        # the screenshot position: 5-5 and 6-6 still save it, so no suggestion
        fresh(); page.evaluate(put, [{'11': 3, '6': 3, '5': 2, '4': 3, '3': 2, '1': 2}, {'0': 14, '1': 1}, [0, 2], 'preroll', 1]); page.wait_for_timeout(700)
        if page.is_visible('#boardModal'): errors.append('suggested resigning although 5-5 and 6-6 save the gammon')
        # a missed double: Roll anyway is the primary button
        fresh(); race = {'6': 5, '5': 5, '4': 5}, {'8': 6, '6': 6, '5': 3}
        page.evaluate(put, [race[0], race[1], [0, 0], 'preroll', 1]); page.wait_for_timeout(300); page.click('#bRoll')
        page.wait_for_selector('#boardModal .acts', state='visible', timeout=8000)
        if page.inner_text('#boardModal .btn.primary') != 'Roll anyway': errors.append(f"missed double, primary: {page.inner_text('#boardModal .btn.primary')!r}")
        # doubling out: the coach's verdict is in the end-of-game dialog
        fresh(); page.evaluate(put, [race[0], race[1], [0, 0], 'preroll', 1]); page.wait_for_timeout(300); page.evaluate("document.getElementById('bDouble').click()")
        page.wait_for_selector('#overlay #dialog .endnote', timeout=10000)
        if 'Good double' not in page.inner_text('#dialog .endnote'): errors.append('no verdict on the double in the end-of-game dialog')
        shot('endnote'); fits('end of game')
        # the match's error rate on the scale of levels after the match; after a game only the verdict in words
        for score, pr, level in [([4, 0], 9.4, 'Intermediate'), ([4, 0], 1.0, 'World-class'), ([4, 0], 45.0, 'Beginner')]:
            fresh(); page.evaluate(put, [race[0], race[1], score, 'preroll', 1]); page.wait_for_timeout(200)
            page.evaluate("pr => { const S = window.__bg.S; Object.assign(S.stats, { dec: 50, loss: pr / 10, inacc: 4, blund: 2 }); Object.assign(S.gstats, { dec: 10, loss: 1.54 }); window.__bg.endGame(0, 1, 'resign'); }", pr)
            page.wait_for_selector('#overlay #dialog .rscale', timeout=8000)
            text = page.inner_text('#dialog'); on = page.inner_text('#dialog .rscale .on')
            if on != level or f'{pr:.1f}' not in text or '77.0' in text or 'This game' in text: errors.append(f'end of game, error rate {pr}: {on!r}, {text!r}')
            if page.evaluate("(() => { const r = document.querySelector('.rscale'); return r.scrollWidth - r.clientWidth; })()") > 1: errors.append('the scale of levels does not fit')
            shot(f'scale-{level}'); fits(f'scale {level}')
        fresh(); page.evaluate(put, [race[0], race[1], [0, 0], 'preroll', 1]); page.wait_for_timeout(200)
        page.evaluate("() => { const S = window.__bg.S; Object.assign(S.stats, { dec: 50, loss: 0.94, inacc: 4, blund: 2 }); window.__bg.endGame(0, 1, 'resign'); }")
        page.wait_for_selector('#overlay #dialog .played', timeout=8000); text = page.inner_text('#dialog')
        if 'Solid play so far' not in text or 'error rate' in text.lower() or page.query_selector('#dialog .rscale'): errors.append(f'after a game: {text!r}')
        shot('aftergame'); fits('after a game')
        fresh(); page.evaluate(put, [race[0], race[1], [0, 0], 'preroll', 1]); page.wait_for_timeout(300); page.evaluate("document.getElementById('bDouble').click()")
        page.wait_for_selector('#overlay #dialog .endnote', timeout=10000)
        # starting a new match halfway is a loss
        page.click('#dialog .btn.primary'); page.wait_for_timeout(200)
        page.evaluate("document.getElementById('btnNew').click()"); page.wait_for_timeout(200)
        if 'counts as a loss' not in page.inner_text('#cfBox'): errors.append('New match does not say it counts as a loss')
        page.click('#cfBox .primary'); page.wait_for_timeout(300)
        if page.evaluate("window.__bg.LSTATSget().levels.perfect.l") != 1: errors.append('new match not counted as a loss')
        page.evaluate("document.getElementById('btnNew').click()"); page.wait_for_timeout(200)
        if page.evaluate("window.__bg.LSTATSget().levels.perfect.l") != 1: errors.append('a match without a roll counted as a loss')
        # progress over time
        days = page.evaluate("""() => { const days = {}; for (let i = 0; i < 90; i += 3) { const d = new Date(Date.now() - i * 864e5), k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
            days[k] = { dec: 40, loss: 0.4 + i / 100, inacc: 3, blund: 2, tags: { hit: [i > 30 ? 4 : 2, 0.3], race: [1, 0.05] } }; }
            return JSON.stringify({ total: { dec: 1200, loss: 25, inacc: 90, blund: 60 }, days, levels: { perfect: { w: 2, l: 3 } } }); }""")
        fresh('perfect', days)
        if '40%' not in page.evaluate("document.getElementById('stLuck').textContent"): errors.append('win rate missing from the panel')
        page.evaluate("document.getElementById('stPR').click()"); page.wait_for_timeout(150)
        for tab, want in [('Trend', 'improving'), ('Mistakes', 'Leaving shots'), ('Matches', '40%')]:
            page.click(f'#dialog .ptabs button:has-text("{tab}")'); page.wait_for_timeout(150)
            if want not in page.inner_text('#dialog'): errors.append(f'{tab}: {want!r} missing')
            shot('tab-' + tab); fits(tab)
        page.click('#dialog .acts .btn'); page.wait_for_timeout(100)
        # strategy lessons
        bad = page.evaluate("""() => window.__bg.STRATEGY.filter(l => { if (!l.board) return false; const P = window.__bg.rulesPos(l.board); let a = 0, b = 0, clash = false;
            for (let i = 0; i < 26; i++) { a += P[i]; b += P[26 + i]; if (i && i < 25 && P[i] && P[51 - i]) clash = true; } return a !== 15 || b !== 15 || clash; }).map(l => l.title)""")
        if bad: errors.append(f'strategy boards without 15 checkers a side: {bad}')
        page.evaluate("document.getElementById('btnHelp').click()"); page.wait_for_timeout(150); shot('help'); fits('help')
        page.click('#dialog button:has-text("Strategy")')
        for i in range(page.evaluate('window.__bg.STRATEGY.length')):
            page.wait_for_timeout(80); shot(f'strategy{i}'); fits(f'strategy {i + 1}')
            page.click('#dialog .acts .primary')
        page.wait_for_timeout(150)
        if page.is_visible('#dialog'): errors.append('strategy did not close after the last lesson')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  {name}: resigning the match, verdicts, suggestions, win rate, trend, strategy")
    for e in errors: print('      error:', e)
    return not errors


def explanation_levels_check():
    """The coach explains the same blunder differently per level: Beginner in plain words with a tip, Intermediate with
    what the computer can do next and the win and gammon chances, Advanced with shot counts and the top 3 plays, Expert
    with numbers only. Cube mistakes too: Beginner in games out of 10, Expert in match winning chances per choice."""
    errors = []
    blunder = """() => { const B = window.__bg, S = B.S, E = B.E, P = new Int8Array(52);
        const me = {24: 2, 13: 4, 8: 3, 6: 5, 1: 1}, cpu = {24: 1, 23: 1, 13: 5, 8: 3, 6: 5};
        for (const [k, n] of Object.entries(me)) P[+k] = n; for (const [k, n] of Object.entries(cpu)) P[26 + +k] = n;
        S.g.P = P; S.g.opening = null; S.g.dice = { side: 0, vals: [6, 4], used: [false, false] }; B.startHumanMove([6, 4]);
        const c = S.ts.cands.find(c => E.fmtMove(c.steps) === '8/2* 8/4');   // leaves blots on 4 and 2: about 0.47 worse
        S.g.P = Int8Array.from(c.pos); S.ts.played = c.steps.slice(); B.finishHumanMove(); }"""
    want = {   # level: (title starts with, must contain, must not contain)
        'easy': ('That was a blunder', ['.coachTip', 'Better was', 'Your chance to win this game'], ['table.rank', '.rollchip', 'equity']),
        'medium': ('That was a blunder', ['What the computer can do next', '.cmp', '.rollchip', 'General principle', 'match winning chances'], ['table.rank', '.coachTip', 'equity']),
        'hard': ('Blunder: −0.4', ['Return shots', 'table.rank', '.rollchip', 'best'], ['General principle', '.cmp', 'BG']),
        'perfect': ('Blunder −0.4', ['table.rank', 'BG', 'MWC', 'Shots'], ['General principle', '.rollchip', 'What the computer']),
    }
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for lvl, (title, has, hasnt) in want.items():
            page = browser.new_page(**VIEWPORTS['desktop'])
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(PAGE)
            page.evaluate("([l]) => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); localStorage.setItem('bgcoach.settings', JSON.stringify({ speed: 'off', unlocked: 3, level: l, alerts: 'all' })); }", [lvl])
            page.reload(); page.wait_for_timeout(300)
            page.evaluate(blunder)
            try: page.wait_for_selector('#boardModal .dialog', state='visible', timeout=15000)
            except Exception: errors.append(f'{lvl}: no blunder dialog'); page.close(); continue
            got = page.inner_text('#boardModal .dialog h2')
            if not got.startswith(title): errors.append(f'{lvl}: title {got!r}, expected {title!r}…')
            for w in has + hasnt:
                found = page.query_selector(f'#boardModal .dialog {w}') is not None if w[0] in '.t' and ' ' not in w and (w[0] == '.' or w.startswith('table')) else w in page.inner_text('#boardModal .dialog')
                if found != (w in has): errors.append(f"{lvl}: {w!r} {'missing' if w in has else 'should not be there'}")
            if lvl in ('hard', 'perfect'):   # the ranked list ends with your play, marked
                rows = page.evaluate("[...document.querySelectorAll('#boardModal table.rank tbody tr')].map(r => r.className)")
                if len(rows) != (4 if lvl == 'hard' else 6) or rows[-1] != 'you': errors.append(f'{lvl}: ranked rows {rows}')
            # doubling far behind (the computer is nearly home): the cube explanation at this level
            page.evaluate("localStorage.removeItem('bgcoach.game')"); page.reload(); page.wait_for_timeout(400)
            page.evaluate("""() => { const B = window.__bg, S = B.S, P = new Int8Array(52);
                P[24] = 2; P[13] = 5; P[8] = 3; P[6] = 5; P[26 + 2] = 5; P[26 + 3] = 5; P[26 + 4] = 5; S.g.P = P; S.g.cube = 1; S.g.owner = -1; S.g.turn = 0; S.g.phase = 'preroll';
                S.ts = null; S.busy = false; S.preview = null; B.updateUI(); }""")
            page.wait_for_timeout(200)
            page.evaluate("document.getElementById('bDouble').click()")
            try: page.wait_for_selector('#boardModal .dialog', state='visible', timeout=10000)
            except Exception: errors.append(f'{lvl}: no cube dialog for a double far behind'); page.close(); continue
            text = page.inner_text('#boardModal .dialog')
            cube_want = {'easy': 'You aren’t ahead', 'perfect': 'double/take', 'medium': 'easy take', 'hard': 'easy take'}[lvl]
            if cube_want not in text: errors.append(f'{lvl}: cube explanation lacks {cube_want!r}: {text[:200]!r}')
            if lvl == 'easy' and '%' in text: errors.append(f'easy: cube explanation has percentages: {text[:200]!r}')
            page.close()
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  desktop: explanations by level (Beginner plain, Intermediate stories, Advanced shots and top 3, Expert numbers), plays and cube")
    for e in errors: print('      error:', e)
    return not errors


def prime_explanation_check():
    """Breaking a 6-point prime (a computer checker right behind it gets out with 11 rolls instead of none): the coach gives the
    prime as the reason, in the words of each level, in the dialog and in the coach panel, and files it under its own kind."""
    errors = []
    blunder = """() => { const B = window.__bg, S = B.S, E = B.E;
        S.g.P = Int8Array.from([0,0,2,0,2,2,2,2,2,2,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2,2,2,2,2,0,1,1,0,0,1,1,0,0,0,0,0,0,0,0,0,1,0,0,0]);
        S.g.opening = null; S.g.dice = { side: 0, vals: [5, 1], used: [false, false] }; B.startHumanMove([5, 1]);
        const c = S.ts.cands.find(c => E.fmtMove(c.steps) === '9/4 9/8');
        S.g.P = Int8Array.from(c.pos); S.ts.played = c.steps.slice(); B.finishHumanMove(); }"""
    want = {   # level: (in the dialog, in the coach panel, not in the dialog)
        'easy': (['You had 6 points in a row', '11 of its 36 rolls', 'Tip: Points in a row'], 'You had 6 points in a row', ['prime', 'builds']),
        'medium': (['Keep your prime: your 9- to 4-points', 'the stronger play keeps it whole', '11 of the computer’s 36 rolls'], 'Keep your prime', ['builds a', 'Your move breaks your']),
        'hard': (['Prime 5 long, stronger play 6; escapes 11/36, stronger play 0/36'], 'Prime 5 long', ['Keep your prime']),
        'perfect': (['Prime 5 vs 6, escapes 11/36 vs 0/36'], 'Prime 5 vs 6', ['Keep your prime']),
    }
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for lvl, (has, panel, hasnt) in want.items():
            page = browser.new_page(**VIEWPORTS['desktop'])
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(PAGE)
            page.evaluate("([l]) => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); localStorage.setItem('bgcoach.settings', JSON.stringify({ speed: 'off', unlocked: 3, level: l, alerts: 'all' })); }", [lvl])
            page.reload(); page.wait_for_timeout(300)
            page.evaluate(blunder)
            try: page.wait_for_selector('#boardModal .dialog', state='visible', timeout=15000)
            except Exception: errors.append(f'{lvl}: no blunder dialog'); page.close(); continue
            text = page.inner_text('#boardModal .dialog')
            if SHOTS: page.screenshot(path=str(SHOTS / f'prime-{lvl}.png'))
            for w in has:
                if w not in text: errors.append(f'{lvl}: {w!r} missing: {text[:300]!r}')
            for w in hasnt:
                if w in text: errors.append(f'{lvl}: {w!r} should not be there')
            coach = page.evaluate("document.querySelector('.coach').textContent")
            if panel not in coach: errors.append(f'{lvl}: coach panel lacks {panel!r}')
            tags = page.evaluate("window.__bg.PRget().items.map(i => i.tag)")
            if tags not in ([], ['keepprime']) or (lvl == 'perfect' and not tags): errors.append(f'{lvl}: saved for practice as {tags}')
            page.close()
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  desktop: breaking a prime is explained as such at every level, and saved for practice under its own kind")
    for e in errors: print('      error:', e)
    return not errors


def why_explanation_check():
    """A mistake that no roll of the computer's explains (24/16 or bar/20 gets the back checkers moving, the play made doesn't): the
    coach names a concrete reason with numbers, in the words of each level, not just "positional", and files it under its own kind."""
    errors = []
    blunder = """() => { const B = window.__bg, S = B.S, E = B.E, P = new Int8Array(52);
        for (const [k, n] of Object.entries({3:2,5:2,6:4,8:2,13:2,24:2,25:1})) P[+k] = n;
        for (const [k, n] of Object.entries({3:2,4:2,6:5,8:2,13:2,23:1,24:1})) P[26 + +k] = n;
        S.g.P = P; S.g.opening = null; S.g.dice = { side: 0, vals: [5, 1], used: [false, false] }; B.startHumanMove([5, 1]);
        const c = S.ts.cands.find(c => E.fmtMove(c.steps) === 'bar/24 13/8');
        S.g.P = Int8Array.from(c.pos); S.ts.played = c.steps.slice(); B.finishHumanMove(); }"""
    want = {   # level: (in the dialog, in the coach panel)
        'easy': (['Your back checkers need to get away', '32 of your 36 possible rolls', 'only 18', 'Tip: Start moving your back checkers early'], 'Your back checkers need to get away'),
        'medium': (['Think of your next roll', '32 of your 36 rolls can bring a back checker out', 'after yours 18'], 'Think of your next roll'),
        'hard': (['Next roll gets a back checker out 18/36, stronger play 32/36'], 'Next roll gets a back checker out 18/36'),
        'perfect': (['Next roll gets a back checker out 18/36 vs 32/36'], 'Next roll gets a back checker out 18/36 vs 32/36'),
    }
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for lvl, (has, panel) in want.items():
            page = browser.new_page(**VIEWPORTS['desktop'])
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(PAGE)
            page.evaluate("([l]) => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); localStorage.setItem('bgcoach.settings', JSON.stringify({ speed: 'off', unlocked: 3, level: l, alerts: 'all' })); }", [lvl])
            page.reload(); page.wait_for_timeout(300)
            page.evaluate(blunder)
            try: page.wait_for_selector('#boardModal .dialog', state='visible', timeout=15000)
            except Exception: errors.append(f'{lvl}: no dialog'); page.close(); continue
            text = page.inner_text('#boardModal .dialog')
            if SHOTS: page.screenshot(path=str(SHOTS / f'why-{lvl}.png'))
            for w in has:
                if w not in text: errors.append(f'{lvl}: {w!r} missing: {text[:400]!r}')
            if 'positional' in text: errors.append(f'{lvl}: still calls it positional')
            if panel not in page.evaluate("document.querySelector('.coach').textContent"): errors.append(f'{lvl}: coach panel lacks {panel!r}')
            tags = page.evaluate("window.__bg.PRget().items.map(i => i.tag)")
            if tags not in ([], ['back']) or (lvl == 'perfect' and not tags): errors.append(f'{lvl}: saved for practice as {tags}')
            page.close()
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  desktop: a mistake without a punishing roll gets a concrete reason at every level, and its own kind of practice")
    for e in errors: print('      error:', e)
    return not errors


GLANCE = """() => { const vis = e => !!e && e.offsetParent !== null, r = e => e.getBoundingClientRect(), $ = id => document.getElementById(id);
    const g = $('glance'), card = g.firstElementChild, rows = [...$('glLog').children].filter(vis);
    return { on: vis(card), verdict: vis($('glVerdict')) ? $('glVerdict').innerText : '', rows: rows.map(l => l.innerText.replace(/\\s+/g, ' ')), top: Math.round(r(card).top),
      cut: vis(card) && (r(card).bottom > r(g).bottom + 1 || r(card).bottom > r($('btnDrawer')).top || r(card).right > innerWidth || rows.some(l => r(l).bottom > r(card).bottom || l.scrollWidth > l.clientWidth + 1)) }; }"""


def glance_check(name, opts):
    """Phones and other narrow screens: below the board the coach's verdict on your last move (with the stronger play one tap away)
    and the latest moves of this game, only whole rows and only as many as fit; on a small phone just the verdict. It stays put when
    Undo and Hint appear, survives a reload and gives way to panels and practice. Not on wide screens, which have the coach column."""
    errors = []
    sizes = {'': opts} if name != 'phone-portrait' else {'': opts, 'small ': dict(opts, viewport={'width': 360, 'height': 640}), 'tiny ': dict(opts, viewport={'width': 320, 'height': 568}),
                                                         'tablet ': dict(opts, viewport={'width': 768, 'height': 1024})}
    turn = """([dice, pick]) => { const B = window.__bg, S = B.S, E = B.E, q = dice.map(d => (d - 0.5) / 6);
        if (pick) { S.g.P = E.startPos(); S.g.opening = null; S.g.phase = 'preroll'; S.g.turn = 0; S.g.cube = 2; S.g.owner = 0; B.updateUI(); }   // your cube: the computer can't double
        const real = crypto.getRandomValues.bind(crypto); crypto.getRandomValues = a => { if (!q.length) return real(a); a[0] = Math.floor(q.shift() * 4294967296); return a; };
        document.getElementById('bRoll').click(); }"""
    play = """worst => { const B = window.__bg, S = B.S, E = B.E, l = S.ts.cands, m = c => E.evalAfter(c.pos)[0];
        const c = l.slice().sort((a, b) => worst ? m(a) - m(b) : m(b) - m(a))[0]; S.g.P = Int8Array.from(c.pos); S.ts.played = c.steps.slice(); B.finishHumanMove(); return E.fmtMove(c.steps); }"""
    ready = "() => window.__bg.S.g.phase === 'preroll' && !window.__bg.S.busy"
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for size, o in sizes.items():
            err = lambda t: errors.append(f'{size}{t}')
            page = browser.new_page(**o)
            page.on('pageerror', lambda e: err(str(e)))
            page.goto(PAGE)
            page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); localStorage.setItem('bgcoach.settings', JSON.stringify({ speed: 'off', unlocked: 3, level: 'medium', alerts: 'off', autoDone: false })); }")
            page.reload(); page.wait_for_timeout(300)
            look = lambda: (page.wait_for_timeout(120), page.evaluate(GLANCE))[1]
            if look()['on']: err('panel shown before any move')
            page.evaluate(turn, [[3, 1], True])
            page.wait_for_function("() => window.__bg.S.g.phase === 'move' && window.__bg.S.ts", timeout=10000)
            moving = look()
            um = page.evaluate(play, True)   # the worst way to play 3-1: a blunder
            page.wait_for_function(ready, timeout=30000)
            g = look()
            if SHOTS: page.screenshot(path=str(SHOTS / f'glance-{name}-{size.strip() or "normal"}.png'))
            if name == 'desktop':
                if g['on'] or moving['on']: err('panel shown beside the coach column')
                page.close(); continue
            if size == 'tiny ' and not g['on']: page.close(); continue   # no room at all is fine there
            if not g['verdict'].startswith('Blunder') or f'You played {um}' not in g['verdict'] or 'Stronger is' not in g['verdict']: err(f"verdict {g['verdict']!r}")
            if g['cut']: err(f'does not fit: {g}')
            want = {'': 2, 'small ': 0, 'tiny ': 0, 'tablet ': 2}[size]
            if len(g['rows']) != want: err(f"{len(g['rows'])} moves shown, expected {want}: {g['rows']}")
            if want and (um not in g['rows'][1] or '??' not in g['rows'][1]): err(f"your move and its mark missing: {g['rows']}")
            # the stronger play on the board, and back
            page.click('#glVerdict [data-gl=best]'); page.wait_for_timeout(150)
            if not page.evaluate('!!window.__bg.S.preview'): err('Show stronger play showed nothing')
            if look()['on']: err('panel still there while the stronger play is shown')
            page.locator('#banner button.primary').click()
            if not look()['on'] or not page.is_visible('#bRoll'): err('panel or Roll not back after the stronger play')
            if want:   # tapping your move looks back at it
                page.click('#glLog li.review')
                try: page.wait_for_selector('#dock .dialog.review', state='visible', timeout=10000)
                except Exception: err('tapping your move did not open the review')
                if look()['on']: err('panel still there during the review')
                page.keyboard.press('Escape')
            page.reload(); page.wait_for_timeout(500)
            if look()['verdict'] != g['verdict']: err(f"after a reload: {look()['verdict']!r}")
            page.evaluate(turn, [[2, 1], False])
            page.wait_for_function("() => window.__bg.S.noMove || !window.__bg.S.busy && ['move', 'preroll'].includes(window.__bg.S.g.phase)", timeout=30000)
            mv = look()
            if page.evaluate("window.__bg.S.g.phase === 'move' && !window.__bg.S.noMove"):   # or, rarely, held on the bar
                if mv['top'] != g['top']: err(f"the panel moved from {g['top']} to {mv['top']} when Undo and Hint appeared")
                if mv['cut']: err(f'does not fit during your move: {mv}')
                if want and (um not in ' '.join(mv['rows']) or any(r.strip().endswith('2-1') for r in mv['rows'])): err(f"during your move: {mv['rows']}")
                page.evaluate(play, False); page.wait_for_function(ready, timeout=30000)
                b = look()
                if not b['verdict'].startswith(('Best move', 'Good move', 'Inaccuracy', 'Blunder', 'The coach')) or b['verdict'] == g['verdict']: err(f"next verdict {b['verdict']!r}")
                if b['cut']: err(f'does not fit after the second move: {b}')
                if size == '' and name == 'phone-portrait' and len(b['rows']) < 4: err(f"only {len(b['rows'])} moves on a normal phone")
            fits = page.evaluate(VISIBLE, MAIN)
            if fits: err(f'layout: {fits}')
            page.evaluate("document.getElementById('btnNew').click()"); page.wait_for_timeout(150)
            page.locator('#cfOverlay button.primary').first.click(); page.wait_for_timeout(300)
            if look()['on']: err('the old verdict is still there after New match')
            page.close()
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  {name}: " + ('no verdict panel below the board beside the coach column' if name == 'desktop' else 'the verdict and the latest moves below the board, as many as fit'))
    for e in errors: print('      error:', e)
    return not errors


def review_check(name, opts):
    """Your rated moves in the move list can be clicked: the board goes back to that position with its dice, the coach's
    verdict shows below it, and Back to the game (or Escape) returns without changing the game. It works after a reload,
    and not while the computer is moving."""
    errors = []
    roll64 = """() => { const B = window.__bg, S = B.S, P = new Int8Array(52);
        const me = {24: 2, 13: 4, 8: 3, 6: 5, 1: 1}, cpu = {24: 1, 23: 1, 13: 5, 8: 3, 6: 5};
        for (const [k, n] of Object.entries(me)) P[+k] = n; for (const [k, n] of Object.entries(cpu)) P[26 + +k] = n;
        S.g.P = P; S.g.opening = null; S.g.phase = 'preroll'; S.g.turn = 0; B.updateUI();
        const q = [5.5 / 6, 3.5 / 6]; crypto.getRandomValues = a => { a[0] = Math.floor((q.length ? q.shift() : Math.random()) * 4294967296); return a; };
        document.getElementById('bRoll').click(); }"""
    play = """() => { const B = window.__bg, S = B.S, E = B.E, c = S.ts.cands.find(c => E.fmtMove(c.steps) === '8/2* 8/4');
        S.g.P = Int8Array.from(c.pos); S.ts.played = c.steps.slice(); B.finishHumanMove(); return Array.from(S.ts.start).join(','); }"""
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**opts)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); localStorage.setItem('bgcoach.settings', JSON.stringify({ speed: 'off', unlocked: 3, level: 'hard' })); }")
        page.reload(); page.wait_for_timeout(300)
        page.evaluate(roll64)
        page.wait_for_function("() => window.__bg.S.g.phase === 'move' && window.__bg.S.ts", timeout=10000)
        start = page.evaluate(play)
        page.wait_for_selector('#boardModal .dialog', state='visible', timeout=15000)
        page.click('#boardModal .acts .btn.primary')   # Continue: the explanation is dismissed
        # while the computer moves, a click only says to wait
        page.evaluate("document.querySelector('#log li.review').click()")
        if page.is_visible('#dock .dialog.review'): errors.append('review opened during the computer\'s turn')
        page.wait_for_function("() => window.__bg.S.g.phase === 'preroll' && !window.__bg.S.busy", timeout=30000)
        page.wait_for_timeout(300)
        # the coach panel's "Show the stronger play" while you wait to roll: Roll must come back afterwards
        page.evaluate("document.querySelector('[data-show-best]').click()"); page.wait_for_timeout(200)
        if page.is_visible('#bRoll'): errors.append('Roll shown while the coach shows the stronger play')
        page.locator('#banner button.primary').click(); page.wait_for_timeout(200)
        if not page.is_visible('#bRoll'): errors.append('Roll gone after Back to the game from the coach\'s stronger play')
        page.reload(); page.wait_for_timeout(500)
        before = page.evaluate("[Array.from(window.__bg.S.g.P).join(','), window.__bg.S.g.phase, document.getElementById('log').children.length]")
        rows = page.evaluate("[...document.querySelectorAll('#log li.review')].map(l => l.textContent)")
        if len(rows) != 1 or '8/2* 8/4' not in rows[0]: errors.append(f'reviewable rows after a reload: {rows}')
        page.evaluate("document.querySelector('#log li.review').click()")
        try: page.wait_for_selector('#dock .dialog.review', state='visible', timeout=10000)
        except Exception: errors.append('clicking your move did not open the review'); browser.close(); return False
        st = page.evaluate("""() => { const S = window.__bg.S; return { P: S.preview && Array.from(S.preview.P).join(','), dice: S.preview && S.preview.dice,
            title: document.querySelector('#dock .dialog.review h2').textContent, rank: !!document.querySelector('#dock .dialog.review table.rank'),
            roll: !document.getElementById('bRoll').hidden }; }""")
        if st['P'] != start: errors.append('the board does not show the position before the move')
        if st['dice'] != [6, 4]: errors.append(f"dice shown: {st['dice']}")
        if not st['title'].startswith('Blunder: −0.4') or not st['rank']: errors.append(f"review content: {st}")
        if st['roll']: errors.append('Roll button shown during the review')
        page.click('#dock .dialog.review .acts button >> nth=1')   # the stronger play, drawn on the board
        if page.evaluate("window.__bg.S.preview.steps.length") == 0: errors.append('Show stronger play did not show it')
        page.keyboard.press('Escape'); page.wait_for_timeout(300)
        after = page.evaluate("[Array.from(window.__bg.S.g.P).join(','), window.__bg.S.g.phase, document.getElementById('log').children.length]")
        if page.evaluate("!!window.__bg.S.preview") or page.is_visible('#dock .dialog.review'): errors.append('review still open after Escape')
        if after != before: errors.append(f'the review changed the game: {before} -> {after}')
        if not page.is_visible('#bRoll'): errors.append('Roll button not back after the review')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  {name}: a move in the move list reopens its position with the coach, also after a reload")
    for e in errors: print('      error:', e)
    return not errors


def level_change_check():
    """The level can't change during a match: choosing another asks to start a new match at it (Keep playing leaves
    everything as it was). Before the first roll of a match it just changes, without asking."""
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**VIEWPORTS['desktop'])
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); localStorage.setItem('bgcoach.settings', JSON.stringify({ speed: 'off', unlocked: 3 })); }")
        page.reload(); page.wait_for_timeout(300)
        lv = lambda: page.evaluate("[window.__bg.ST.level, document.querySelector('input[name=lvl]:checked').value]")
        pick = lambda v: page.click(f'label:has(input[name=lvl][value={v}])')
        pick('medium'); page.wait_for_timeout(200)
        if page.is_visible('#cfOverlay'): errors.append('asked before the first roll of the match')
        if lv() != ['medium', 'medium']: errors.append(f'before the first roll the level did not change: {lv()}')
        page.click('#bRoll')
        page.wait_for_function("() => window.__bg.S.g.phase !== 'opening'", timeout=8000)
        page.wait_for_function("() => !window.__bg.S.busy", timeout=30000)
        game = page.evaluate("[Array.from(window.__bg.S.g.P).join(','), window.__bg.S.g.phase, document.getElementById('log').children.length]")
        pick('hard'); page.wait_for_timeout(200)
        if not page.is_visible('#cfOverlay'): errors.append('no question when changing the level during a match')
        elif 'Start a new match at Advanced?' not in page.inner_text('#cfBox'): errors.append(f"question: {page.inner_text('#cfBox')!r}")
        if lv() != ['medium', 'medium']: errors.append(f'the level changed before the answer: {lv()}')
        page.locator('#cfBox button', has_text='Keep playing').click(); page.wait_for_timeout(200)
        if lv() != ['medium', 'medium']: errors.append(f'Keep playing changed the level: {lv()}')
        if page.evaluate("[Array.from(window.__bg.S.g.P).join(','), window.__bg.S.g.phase, document.getElementById('log').children.length]") != game: errors.append('Keep playing changed the game')
        pick('hard'); page.wait_for_timeout(200)
        page.locator('#cfBox button', has_text='Start new match').click(); page.wait_for_timeout(300)
        if lv() != ['hard', 'hard']: errors.append(f'Start new match did not set the level: {lv()}')
        if page.evaluate("window.__bg.S.g.phase") != 'opening': errors.append('no new match after the level change')
        pick('perfect'); page.wait_for_timeout(200)   # a new match, no roll yet: no question
        if page.is_visible('#cfOverlay') or lv() != ['perfect', 'perfect']: errors.append(f'asked (or did not change) right after the new match: {lv()}')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  desktop: changing the level during a match asks to start a new match; not before the first roll")
    for e in errors: print('      error:', e)
    return not errors


def closed_out_check(name, opts):
    """On the bar against a closed board: no Roll, no Double, only Skip turn in Roll's place. Skipping rolls unseen
    dice for the move list ('cannot move') and hands the turn to the computer; Space skips too."""
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**opts)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); localStorage.setItem('bgcoach.settings', JSON.stringify({ speed: 'off' })); }")
        page.reload(); page.wait_for_timeout(300)
        setup = """() => { const B = window.__bg, S = B.S, P = new Int8Array(52); P[25] = 1; P[6] = 5; P[8] = 3; P[13] = 4; P[24] = 2;
            for (let j = 1; j <= 6; j++) P[26 + j] = 2; P[26 + 13] = 3;
            S.g.P = P; S.g.opening = null; S.g.turn = 0; S.g.phase = 'preroll'; S.g.cube = 2; S.g.owner = 0; S.busy = false; B.render(); B.updateUI(); }"""   # you own the cube: the computer can't double
        for how in ('click', 'space'):
            if how == 'space': page.wait_for_timeout(3600)   # the computer's "Your turn" status holds for 3.5 s
            page.evaluate(setup); page.wait_for_timeout(200)
            rows = page.evaluate("document.getElementById('log').children.length")
            if page.is_visible('#bRoll'): errors.append(f'{how}: Roll shown while closed out')
            if page.is_visible('#bDouble'): errors.append(f'{how}: Double shown while closed out')
            if not page.is_visible('#bSkip'): errors.append(f'{how}: no Skip turn while closed out'); break
            st = page.inner_text('#status')
            if 'You can’t move.' not in st or 'closed' not in st: errors.append(f'{how}: status {st!r}')
            sk, rl = page.evaluate("""() => { const r = e => e.getBoundingClientRect(), s = r(document.getElementById('bSkip'));
                const b = r(document.querySelector('#board svg') || document.getElementById('board')); return [[s.x + s.width / 2, s.y + s.height / 2], [b.x + b.width * 0.75, b.y + b.height / 2]]; }""")
            if abs(sk[1] - rl[1]) > 12: errors.append(f'{how}: Skip turn not in the middle of the board ({sk} vs {rl})')
            if how == 'click': page.click('#bSkip')
            else: page.focus('#btnNew'); page.keyboard.press(' ')
            page.wait_for_timeout(300)
            if page.is_visible('#cfOverlay'): errors.append(f'{how}: Space pressed the focused button')
            row = page.evaluate("(() => { const l = document.querySelector('#log li.me'); return l ? l.textContent : ''; })()")
            if page.evaluate("document.getElementById('log').children.length") <= rows or 'cannot move' not in row or not re.search(r'[1-6]-[1-6]', row):
                errors.append(f'{how}: no "cannot move" row with dice in the move list ({row!r})')
            if page.evaluate("window.__bg.S.g.phase") == 'preroll' and page.evaluate("window.__bg.S.g.turn") == 0 and page.is_visible('#bSkip'):
                errors.append(f'{how}: the turn did not pass to the computer')
            try: page.wait_for_function("() => !window.__bg.S.busy && window.__bg.S.g.phase !== 'cpu'", timeout=30000)
            except Exception: errors.append(f"{how}: the computer's turn did not end: {page.evaluate('[window.__bg.S.g.phase, window.__bg.S.busy]')}, {page.inner_text('#status')!r}, dialog {page.inner_text('#boardModal') if page.is_visible('#boardModal') else ''!r}"); break
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  {name}: closed out: Skip turn in Roll's place, the dice rolled unseen for the move list")
    for e in errors: print('      error:', e)
    return not errors


def level_check():
    """The level buttons read Beginner to Expert, and the coach rates moves more leniently at lower levels."""
    errors = []
    want = {  # equity lost -> rating, per level (Expert uses the usual 0.04 / 0.08, Beginner three times that)
        'perfect': ['best', 'inaccuracy', 'blunder', 'blunder', 'blunder'],
        'hard': ['best', 'good', 'inaccuracy', 'blunder', 'blunder'],
        'medium': ['best', 'good', 'inaccuracy', 'blunder', 'blunder'],
        'easy': ['best', 'good', 'good', 'inaccuracy', 'blunder'],
    }
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**VIEWPORTS['desktop'])
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.settings', '{\"speed\":\"off\",\"unlocked\":3}'); }"); page.reload(); page.wait_for_timeout(300)
        names = page.evaluate("[...document.querySelectorAll('.seg label span')].map(s => s.textContent)")
        if names != ['Beginner', 'Intermediate', 'Advanced', 'Expert']: errors.append(f'level names {names}')
        for lvl, exp in want.items():
            page.click(f'input[name=lvl][value={lvl}]', force=True)
            got = page.evaluate("() => [0.003, 0.05, 0.1, 0.2, 0.3].map(x => window.__bg.severity(x))")
            if got != exp: errors.append(f'{lvl}: {got}, expected {exp}')
        if page.evaluate("JSON.parse(localStorage.getItem('bgcoach.settings')).level") != 'easy': errors.append('level not saved')
        # the move list keeps a normal row height with only a few moves (it used to stretch them over the free space)
        rows = page.evaluate("""() => { const ol = document.getElementById('log');
            for (let i = 0; i < 3; i++) { const li = document.createElement('li'); li.className = 'me'; li.innerHTML = '<span class="who">You</span><span class="dice">3-1</span><span class="what">8/5 6/5</span><span class="mk"></span>'; ol.prepend(li); }
            return [...ol.querySelectorAll('li.me')].map(l => Math.round(l.getBoundingClientRect().height)); }""")
        if max(rows) > 40: errors.append(f'move rows stretched: heights {rows}')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  desktop: levels Beginner to Expert, ratings scaled by level; move rows keep their height")
    for e in errors: print('      error:', e)
    return not errors


def level_offer_check():
    """Levels unlock one by one: a new player has Beginner only; 3 matches won at a level open the next, with an offer
    to move up. Three matches in a row won offer the next level up (if open), three lost the next level down; Stay resets
    the count. Games inside a match don't count. Locked levels can't be chosen. The counts survive a reload."""
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**VIEWPORTS['desktop'])
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); }")
        page.reload(); page.wait_for_timeout(300)
        page.evaluate("() => { const s = window.__bg.ST; s.speed = 'off'; s.matchLength = 1; localStorage.setItem('bgcoach.settings', JSON.stringify(s)); }")
        page.click('#btnNew'); page.wait_for_timeout(150)
        if page.evaluate("document.getElementById('dialog').offsetParent !== null"): page.click('#dialog .acts .btn.primary'); page.wait_for_timeout(200)

        def title():
            return page.evaluate("(() => { const d = document.getElementById('dialog'); return d.offsetParent ? d.querySelector('h2').textContent : ''; })()")

        def match(winner, answer=None):
            """End a 1-point match for `winner` (0 you, 1 the computer), press Play another match, then return the level
            offer's title (or '') and answer it with the button whose text starts with `answer`."""
            page.evaluate(f"() => {{ window.__bg.endGame({winner}, 1, 'single'); }}")   # don't wait: it settles only after the dialogs
            page.wait_for_timeout(150)
            t = title()
            if 'won the match' not in t: errors.append(f'expected the end-of-match dialog, got {t!r}'); return ''
            page.click('#dialog .acts .btn.primary'); page.wait_for_timeout(150)
            offer = title()
            if offer and answer:
                page.locator('#dialog .acts button', has_text=answer).click(); page.wait_for_timeout(150)
            return offer

        level = lambda: page.evaluate('window.__bg.ST.level')
        locked = lambda: page.evaluate("[...document.querySelectorAll('input[name=lvl]')].filter(r => r.disabled).map(r => r.value)")
        def click_level(v):
            bx = page.locator(f'label:has(input[value={v}])').bounding_box()
            page.mouse.click(bx['x'] + bx['width'] / 2, bx['y'] + bx['height'] / 2); page.wait_for_timeout(150)
        # a new player: Beginner only; a locked level says why and isn't chosen
        if level() != 'easy' or locked() != ['medium', 'hard', 'perfect']: errors.append(f'new player: {level()}, locked {locked()}')
        click_level('medium')
        if level() != 'easy' or 'Win 3 matches at Beginner' not in page.inner_text('#toast'): errors.append(f'clicking a locked level: {level()}, toast {page.inner_text("#toast")!r}')
        # a game won inside a longer match doesn't count: only the end of a match does
        page.evaluate("() => { window.__bg.S.match.length = 3; }")
        page.evaluate("() => { window.__bg.endGame(0, 1, 'single'); }"); page.wait_for_timeout(150)
        page.click('#dialog .acts .btn.primary'); page.wait_for_timeout(200)
        if page.evaluate("window.__bg.ST.wins.easy || 0") != 0: errors.append('a game inside a match counted as a match')
        page.evaluate("() => { window.__bg.S.match.length = 1; }")
        # Beginner: 2 wins offer nothing (Intermediate still locked); 3 unlock it (a reload in between); Stay
        for i in range(2):
            if match(0): errors.append(f'offer after {i + 1} match win(s) at Beginner: {title()!r}')
            if i == 0: page.reload(); page.wait_for_timeout(300)
        offer = match(0, 'Stay')
        if offer != 'Intermediate unlocked': errors.append(f'after 3 match wins at Beginner: {offer!r}')
        if level() != 'easy' or locked() != ['hard', 'perfect']: errors.append(f'after unlocking, staying: {level()}, locked {locked()}')
        # Stay restarted the count: three more wins in a row offer the move up
        for i in range(2):
            if match(0): errors.append(f'offer {i + 1} match(es) after Stay')
        offer = match(0, 'Move up')
        if offer != 'Move up to Intermediate?': errors.append(f'after 3 match wins at Beginner: {offer!r}')
        if level() != 'medium': errors.append(f'level after moving up: {level()}')
        # Intermediate: three losses offer the move down; Stay keeps the level and starts counting again
        for i in range(2):
            if match(1): errors.append(f'offer after {i + 1} match loss(es)')
        offer = match(1, 'Stay')
        if offer != 'Move down to Beginner?': errors.append(f'after 3 match losses at Intermediate: {offer!r}')
        if level() != 'medium': errors.append(f'level changed after Stay: {level()}')
        if match(1): errors.append('offer right after Stay: the count should start again')
        # Intermediate: 2 wins offer nothing (Advanced locked), 3 unlock Advanced; move up
        for i in range(2):
            if match(0): errors.append(f'offer after {i + 1} match win(s) at Intermediate: {title()!r}')
        offer = match(0, 'Move up')
        if offer != 'Advanced unlocked' or level() != 'hard': errors.append(f'after 3 match wins at Intermediate: {offer!r}, level {level()}')
        if locked() != ['perfect']: errors.append(f'locked after unlocking Advanced: {locked()}')
        click_level('perfect')
        if level() != 'hard': errors.append('chose the locked Expert level')
        click_level('easy')   # a lower level stays open
        if level() != 'easy': errors.append(f'could not go back to Beginner: {level()}')
        for i in range(3):
            if match(1): errors.append(f'Beginner, loss {i + 1}: offered {title()!r}, but there is no level below Beginner')
        # wins saved when unlocking took 5: 4 at Beginner and 3 at Intermediate now open up to Advanced
        page.evaluate("""() => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1');
            localStorage.setItem('bgcoach.settings', JSON.stringify({ speed: 'off', level: 'easy', unlocked: 0, wins: { easy: 4, medium: 3 } })); }""")
        page.reload(); page.wait_for_timeout(300)
        if locked() != ['perfect']: errors.append(f'saved wins (4 Beginner, 3 Intermediate) should open Advanced: locked {locked()}')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  desktop: levels unlock after 3 match wins; 3 matches in a row offer a level up or down")
    for e in errors: print('      error:', e)
    return not errors


def double_button_check(name, opts):
    """No Roll or Double below the board: you roll with the board's Roll button and double by clicking the cube, which
    shows "Double" beside it on hover (always on touch screens). Tapping the label doubles too."""
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**opts)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.intro', '1'); localStorage.setItem('bgcoach.settings', '{\"speed\":\"off\"}'); }")
        page.reload(); page.wait_for_timeout(300)
        if page.evaluate("[...document.querySelectorAll('#controls .actions button')].some(b => /^(Roll|Double)/.test(b.textContent))"):
            errors.append('Roll or Double still below the board')
        if page.is_visible('#bDouble'): errors.append('Double shown before the opening roll')
        page.evaluate("() => { const B = window.__bg; B.S.g.phase = 'preroll'; B.S.g.opening = null; B.S.g.dice = null; B.updateUI(); }")
        if not page.is_visible('#bDouble'): errors.append('no Double on the cube when you may double')
        else:
            cube = page.evaluate("(() => { const b = document.getElementById('bDouble').getBoundingClientRect(), s = document.getElementById('board').getBoundingClientRect(), G = window.__bg.G; return [(b.left - s.left) / s.width * G.W, (b.top - s.top) / s.height * G.H]; })()")
            if abs(cube[0] - 9) > 2 or abs(cube[1] - 319) > 2: errors.append(f'Double button not on the cube: {cube}')
            opacity = lambda: page.evaluate("+getComputedStyle(document.querySelector('#bDouble .lbl')).opacity")
            touch = bool(opts.get('has_touch'))
            if touch and opacity() < 0.99: errors.append('the Double label is hidden on a touch screen')
            if not touch:
                if opacity() > 0.01: errors.append('the Double label shows without hover')
                page.hover('#bDouble'); page.wait_for_timeout(300)
                if opacity() < 0.99: errors.append('the Double label does not show on hover')
            page.click('#bDouble .lbl'); page.wait_for_timeout(1500)
            if page.evaluate("window.__bg.S.g.cube === 1 && !document.getElementById('dialog').offsetParent"): errors.append('clicking Double did nothing')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  {name}: no Roll or Double below the board; Double on the cube, labelled on hover")
    for e in errors: print('      error:', e)
    return not errors


def no_move_check(name, opts):
    """When you can't move, the status line says why (bar entry closed, or every landing point held), with no panel,
    and waits for Skip turn, which is on the board just below the dice, unfocused (it looks like Roll). Before that: the large Roll button on the board, centred on its right half."""
    errors = []
    cases = [  # your position (index: count), the computer's (its own numbering), dice, words the explanation must contain
        ({25: 1, 6: 5, 8: 3, 13: 4, 24: 2}, {6: 4, 3: 2, 12: 5, 8: 4}, [6, 3], ['on the bar', '19-point', '22-point']),
        ({10: 13, 9: 2}, {17: 3, 18: 3, 24: 5, 23: 4}, [2, 2], ['no 2 can be played']),   # 10 -> 8 and 9 -> 7: both held
    ]
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**opts)
        page.on('pageerror', lambda e: errors.append(str(e)))
        # every load starts a fresh match: the computer's turn still running after a skip can save the game again just before a reload,
        # and that game would then play on through the next position
        page.add_init_script("try { localStorage.removeItem('bgcoach.game'); } catch (e) {}")
        page.goto(PAGE)
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.settings', '{\"speed\":\"off\"}'); }"); page.reload(); page.wait_for_timeout(300)
        # the board's Roll: visible before the opening roll, in the middle of the right half (x 512-884 of 1000), and it rolls
        geo = page.evaluate("""() => { const b = document.getElementById('board').getBoundingClientRect(), e = document.getElementById('bRoll'), r = e.getBoundingClientRect();
            return { vis: !e.hidden && r.width > 0, text: e.textContent, x: ((r.left + r.right) / 2 - b.left) / b.width * 1000, y: ((r.top + r.bottom) / 2 - b.top) / b.height * 690,
                     l: (r.left - b.left) / b.width * 1000, r: (r.right - b.left) / b.width * 1000, h: r.height }; }""")
        if not geo['vis'] or geo['text'] != 'Roll': errors.append(f'board Roll button: {geo}')
        elif not (690 < geo['x'] < 706 and 335 < geo['y'] < 355 and geo['l'] > 574 and geo['r'] < 822 and geo['h'] >= 40):
            errors.append(f'board Roll button not centred on the right half or too small: {geo}')
        # its two dice stay still until hovered; then they take turns to turn onto a new side every 0.5 s, keeping the
        # turn they land with (no snap back): within 1.5 s both must have changed
        face = "[...document.querySelectorAll('#bRoll .dz')].map(d => d.querySelectorAll('circle').length)"
        idle = page.evaluate(face); page.wait_for_timeout(1200)
        if page.evaluate(face) != idle: errors.append("board Roll button's dice moved without hover")
        page.hover('#bRoll')
        seen = []
        for _ in range(15):
            seen.append(page.evaluate("[...document.querySelectorAll('#bRoll .dz')].map(d => d.querySelectorAll('circle').length)"))
            page.wait_for_timeout(100)
        if any(len(f) != 2 for f in seen) or len({f[0] for f in seen}) < 2 or len({f[1] for f in seen}) < 2:
            errors.append(f"board Roll button's dice didn't both turn onto a new side on hover: {seen}")
        tilt = page.evaluate("[...document.querySelectorAll('#bRoll .dz')].map(d => d.style.transform)")
        page.wait_for_timeout(500)   # after a hop the die keeps the quarter turn it landed with
        if not all('rotate' in t for t in tilt): errors.append(f"board Roll button's dice have no landed turn: {tilt}")
        page.mouse.move(2, 2); page.wait_for_timeout(600)
        a0 = page.evaluate(face); page.wait_for_timeout(1100)
        if page.evaluate(face) != a0: errors.append("board Roll button's dice kept moving after the pointer left")
        page.click('#bRoll')
        try: page.wait_for_function("() => window.__bg.S.g.phase !== 'opening'", timeout=8000)
        except Exception: errors.append('the board Roll button did not roll')
        page.wait_for_function("() => !window.__bg.S.busy || document.getElementById('dialog').offsetParent", timeout=30000)
        if page.evaluate("window.__bg.S.g.phase === 'move'") and page.is_visible('#bRoll'):
            errors.append('board Roll button still shown while moving')
        page.evaluate("localStorage.removeItem('bgcoach.game')"); page.reload(); page.wait_for_timeout(300)
        for k, (me, cpu, dice, words) in enumerate(cases):
            board0 = page.evaluate("(() => { const r = document.getElementById('board').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()")
            page.evaluate("""([me, cpu, dice]) => { const B = window.__bg, S = B.S, P = new Int8Array(52);
                for (const [k, n] of Object.entries(me)) P[+k] = n; for (const [k, n] of Object.entries(cpu)) P[26 + +k] = n;
                let a = 0, b = 0; for (let i = 0; i < 26; i++) { a += P[i]; b += P[26 + i]; } P[0] += 15 - a; P[26] += 15 - b;
                S.g.P = P; S.g.opening = null; S.g.dice = { side: 0, vals: dice, used: dice.map(() => false) }; B.startHumanMove(dice); }""", [me, cpu, dice])
            try: page.wait_for_function("() => document.getElementById('status').textContent.startsWith('You can’t move.')", timeout=3000)
            except Exception: errors.append(f'{dice}: the status line does not say you can’t move: {page.inner_text("#status")!r}'); continue
            text = page.inner_text('#status')
            if page.is_visible('#dock .dialog'): errors.append(f'{dice}: a panel opened below the board')
            if page.evaluate("(() => { const r = document.getElementById('board').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()") != board0: errors.append(f'{dice}: the board changed size')
            if page.evaluate("(() => { const d = document.getElementById('status'), r = d.getBoundingClientRect(); return d.scrollHeight > d.clientHeight + 1 || r.bottom > innerHeight; })()"):
                errors.append(f'{dice}: the status text does not fit')
            for w in words:
                if w not in text: errors.append(f'{dice}: {w!r} missing from {text!r}')
            if page.evaluate("document.activeElement && document.activeElement.id") == 'bSkip': errors.append(f"{dice}: Skip turn has the focus (its focus ring makes it look unlike Roll)")
            # Skip turn on the board, just below the dice so they stay readable (the dice span y 318-372 of the board's 690)
            sk = page.evaluate("""() => { const b = document.getElementById('board').getBoundingClientRect(), e = document.getElementById('bSkip'), r = e.getBoundingClientRect();
                return { vis: !e.hidden && r.width > 0, x: ((r.left + r.right) / 2 - b.left) / b.width * 1000, top: (r.top - b.top) / b.height * 690, lines: Math.round(r.height / parseFloat(getComputedStyle(e).lineHeight || 20)) }; }""")
            if not sk['vis'] or not (680 < sk['x'] < 716 and 372 <= sk['top'] < 400): errors.append(f'{dice}: Skip turn not just below the dice on the board: {sk}')
            if page.is_visible('#bRoll'): errors.append(f"{dice}: board Roll button shown while the player can't move")
            page.wait_for_timeout(1800)   # it waits for the player, it doesn't move on by itself
            if page.evaluate('window.__bg.S.g.phase') != 'move': errors.append(f'{dice}: the turn ended without Skip turn')
            if k % 2: page.click('#bSkip')
            else: page.focus('#btnNew'); page.keyboard.press(' ')   # Space skips too, even with another button focused
            page.wait_for_timeout(200)
            if page.is_visible('#bSkip'): errors.append(f'{dice}: board Skip turn still shown after skipping')
            if page.is_visible('#cfOverlay'): errors.append(f'{dice}: Space pressed the focused button instead of skipping')
            page.wait_for_timeout(200)
            if 'can’t move' in page.inner_text('#status'): errors.append(f'{dice}: status still says you can’t move after Skip turn')
            ph = page.evaluate('window.__bg.S.g.phase')
            if ph == 'move': errors.append(f"{dice}: still the player's turn after Skip turn")
            page.evaluate("localStorage.removeItem('bgcoach.game')"); page.reload(); page.wait_for_timeout(500)
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  {name}: board Roll button; no legal move: explained in the status line, Skip turn on the board")
    for e in errors: print('      error:', e)
    return not errors


def onboarding_check(name, opts):
    """A first visit shows the tour (forwards, backwards, closable), then asks about the rules, which step through
    with a board picture; a returning player sees neither, and Help brings both back."""
    errors = []
    FITS = """(sels) => { const out = []; for (const sel of sels) for (const el of document.querySelectorAll(sel)) {
        if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue;
        const r = el.getBoundingClientRect(); if (!r.width) continue;
        if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) out.push(sel); }
      if (document.documentElement.scrollHeight > innerHeight + 1) out.push('page scrolls');
      return out; }"""
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(**opts)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(PAGE)
        page.evaluate('localStorage.clear()'); page.reload()
        try: page.wait_for_selector('#tour .card', state='visible', timeout=3000)
        except Exception: errors.append('no tour on a first visit')
        n = page.evaluate('window.__bg.TOUR.steps.length') if not errors else 0
        titles = []
        for i in range(n):
            page.wait_for_timeout(330)   # the drawer slides in for some steps
            st = page.evaluate("() => ({ i: window.__bg.TOUR.i, t: document.getElementById('tourTitle').textContent, hole: !document.getElementById('tour').classList.contains('nohole') })")
            if st['i'] != i: errors.append(f'tour step {i + 1}: at step {st["i"] + 1}')
            titles.append(st['t'])
            bad = page.evaluate(FITS, ['#tour .card', '#tour .card .btn', '#tour .hole'] if st['hole'] else ['#tour .card', '#tour .card .btn'])
            if bad: errors.append(f'tour step {i + 1} ({st["t"]}): off screen: {bad}')
            if i == 2:   # one step back and forwards again
                page.click('#tourBack'); page.wait_for_timeout(330)
                if page.evaluate('window.__bg.TOUR.i') != 1: errors.append('Back did not go back')
                page.click('#tourNext'); page.wait_for_timeout(330)
            page.click('#tourNext')
        page.wait_for_timeout(200)
        if page.is_visible('#tour'): errors.append('tour still open after Finish')
        if page.evaluate("localStorage.getItem('bgcoach.intro')") != '1': errors.append('tour not remembered')
        if 'learn the rules' not in (page.inner_text('#dlgTitle') if page.is_visible('#dialog') else ''): errors.append('no rules question after the tour')
        else:
            page.click('#dialog .acts >> text=Explain the rules')
            rn = page.evaluate('window.__bg.RULES.length')
            for i in range(rn):
                page.wait_for_timeout(60)
                want = page.evaluate(f'window.__bg.RULES[{i}]')
                if page.inner_text('#dlgTitle') != want['title']: errors.append(f'rules step {i + 1}: title {page.inner_text("#dlgTitle")!r}')
                if bool(want['board']) != (page.locator('#dialog svg.mini').count() == 1): errors.append(f'rules step {i + 1}: board picture missing')
                bad = page.evaluate(FITS, ['#dialog .acts .btn'])
                if bad: errors.append(f'rules step {i + 1}: buttons off screen')
                if i == 1:
                    page.keyboard.press('ArrowLeft'); page.wait_for_timeout(60)
                    if page.inner_text('#dlgTitle') != page.evaluate('window.__bg.RULES[0].title'): errors.append('ArrowLeft did not go back in the rules')
                    page.keyboard.press('ArrowRight'); page.wait_for_timeout(60)
                last = page.inner_text('#dialog .acts .btn.primary')
                if (i == rn - 1) != (last == 'Start playing'): errors.append(f'rules step {i + 1}: button {last!r}')
                page.click('#dialog .acts .btn.primary')
            page.wait_for_timeout(100)
            if page.is_visible('#dialog'): errors.append('rules still open after Start playing')
        page.reload(); page.wait_for_timeout(700)
        if page.is_visible('#tour') or page.is_visible('#dialog'): errors.append('tour or question shown again after a reload')
        # closing the tour with the cross also asks about the rules; Help brings the tour back without the question
        page.evaluate('localStorage.clear()'); page.reload()
        page.wait_for_selector('#tour .card', state='visible', timeout=3000)
        page.click('#tourNext'); page.wait_for_timeout(330); page.click('#tourClose'); page.wait_for_timeout(200)
        if page.is_visible('#tour'): errors.append('the cross did not close the tour')
        if not page.is_visible('#dialog') or 'learn the rules' not in page.inner_text('#dlgTitle'): errors.append('no rules question after closing the tour')
        else: page.click('#dialog .acts >> text=No, thanks')
        if page.is_visible('#btnDrawer'): page.click('#btnDrawer'); page.wait_for_timeout(300)
        page.click('#btnHelp'); page.wait_for_timeout(150)
        page.click('#dialog .acts >> text=Tour of the screen'); page.wait_for_timeout(400)
        if not page.is_visible('#tour .card') or page.evaluate('window.__bg.TOUR.i') != 0: errors.append('Help did not start the tour')
        page.keyboard.press('Escape'); page.wait_for_timeout(200)
        if page.is_visible('#tour') or page.is_visible('#dialog'): errors.append('Escape: tour still open, or the rules question came after a tour from Help')
        # someone who played before the tour existed doesn't get it
        page.evaluate("() => { localStorage.clear(); localStorage.setItem('bgcoach.settings', '{\"level\":\"hard\"}'); }"); page.reload(); page.wait_for_timeout(700)
        if page.is_visible('#tour'): errors.append('tour shown to a returning player')
        browser.close()
    print(f"{'PASS' if not errors else 'FAIL'}  {name}: first-visit tour ({len(titles)} steps), rules question and rules, Help")
    for e in errors: print('      error:', e)
    return not errors


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--steps', type=int, default=600)
    ap.add_argument('--level', default='hard', choices=['easy', 'medium', 'hard', 'perfect'])
    ap.add_argument('--only', choices=list(VIEWPORTS))
    ap.add_argument('--seed', type=int, default=1)
    a = ap.parse_args()
    names = [a.only] if a.only else list(VIEWPORTS)
    results = [combined_move_check(), resign_offer_check(), level_check(), level_change_check(), explanation_levels_check(), prime_explanation_check(), why_explanation_check()] + [progress_roundtrip(n, VIEWPORTS[n]) for n in names]
    results += [onboarding_check(n, VIEWPORTS[n]) for n in names]
    results += [no_move_check(n, VIEWPORTS[n]) for n in names]
    results += [double_button_check(n, VIEWPORTS[n]) for n in names]
    results += [review_check(n, VIEWPORTS[n]) for n in names]
    results += [glance_check(n, VIEWPORTS[n]) for n in names]
    results += [closed_out_check(n, VIEWPORTS[n]) for n in names]
    results += [december_check(n, VIEWPORTS[n]) for n in names]
    if 'desktop' in names: results.append(level_offer_check())
    results += [run(n, VIEWPORTS[n], a.steps, a.level, a.seed) for n in names]
    sys.exit(0 if all(results) else 1)
