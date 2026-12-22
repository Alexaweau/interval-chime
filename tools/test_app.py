"""Headless verification for Interval Chime. Run: python3 tools/test_app.py [base_url]"""
import os, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8765/'
SCREENS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'screens')
os.makedirs(SCREENS, exist_ok=True)
CHROME = next(p for p in ('/usr/local/bin/google-chrome', '/usr/bin/google-chrome') if os.path.exists(p))
results = []
PHONES = [(320, 568), (375, 667), (390, 844), (430, 932)]

def check(name, ok, detail=''):
    results.append((name, bool(ok), detail))
    print(('PASS ' if ok else 'FAIL ') + name + (('  -- ' + str(detail)) if detail else ''), flush=True)

def logs(page, types=None):
    L = page.evaluate('window.__chime.log.slice()')
    return [e for e in L if types is None or e['type'] in types]

def clear_log(page):
    page.evaluate('window.__chime.log.length = 0')

def stop(page):
    page.click('#btn-stop'); page.click('#btn-stop')

def pick(page, col, sec):
    ok = page.evaluate("""([col, sec]) => {
      const el = document.querySelector('#' + col + ' .w-item[data-sec="' + sec + '"]');
      if (!el) return null;
      el.click();
      return true;
    }""", [col, sec])
    page.wait_for_timeout(40)
    return ok is True

def drag_column(page, sel, dy):
    box = page.locator(sel).bounding_box()
    x = box['x'] + box['width'] / 2
    y = box['y'] + box['height'] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    steps = 18
    for i in range(1, steps + 1):
        page.mouse.move(x, y + dy * i / steps)
        page.wait_for_timeout(16)
    page.mouse.up()
    page.wait_for_timeout(700)

def setup_only(page):
    return page.evaluate("""() => {
      const setup = document.getElementById('setup');
      const visible = [...setup.querySelectorAll('button, textarea, input, select, a, [role=listbox]')];
      const ids = visible.map(el => el.id || el.getAttribute('aria-label') || el.tagName);
      const text = setup.innerText.replace(/\\s+/g, ' ').trim();
      return {
        cols: document.querySelectorAll('#wheel .col').length,
        ids,
        text,
        go: document.getElementById('btn-go') && document.getElementById('btn-go').textContent.trim(),
        extra: ['circuit-choice','workout-text','below','col-rest','btn-start-circuit','circuit-progress','opt-leadin']
          .filter(id => document.getElementById(id)),
        total: document.querySelector('#col-total .sel') && document.querySelector('#col-total .sel').textContent,
        work: document.querySelector('#col-work .sel') && document.querySelector('#col-work .sel').textContent
      };
    }""")

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME, headless=True,
                                args=['--autoplay-policy=no-user-gesture-required'])
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                              user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1')
    page = ctx.new_page()
    errors = []
    page.on('console', lambda m: errors.append('console.' + m.type + ': ' + m.text) if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    failed_req = []
    page.on('requestfailed', lambda r: failed_req.append(r.url) if 'ERR_ABORTED' not in str(r.failure) else None)
    ext_req = []
    page.on('request', lambda r: ext_req.append(r.url) if not r.url.startswith(BASE.rstrip('/')) and not r.url.startswith('data:') else None)

    # ---------- 1. load, manifest, SW, main screen ----------
    page.goto(BASE, wait_until='load')
    page.evaluate("localStorage.clear()")
    page.reload(wait_until='load')
    page.wait_for_timeout(200)
    sw_scope = page.evaluate("navigator.serviceWorker.ready.then(r => r.scope)")
    check('service worker registered + ready', sw_scope.startswith(BASE), sw_scope)
    man = page.evaluate("fetch(document.querySelector('link[rel=manifest]').href).then(r => r.json())")
    check('manifest name/short_name/display', man['name'] == 'Interval Chime' and man['short_name'] == 'Chime' and man['display'] == 'standalone', man['name'] + ' / ' + man['short_name'] + ' / ' + man['display'])
    sizes = sorted(i['sizes'] for i in man['icons'])
    check('manifest icons 192 + 512', '192x192' in sizes and '512x512' in sizes, sizes)
    ati = page.evaluate("""(async () => { const l = document.querySelector('link[rel=apple-touch-icon]');
        const r = await fetch(l.href); const b = await r.blob(); const bm = await createImageBitmap(b); return [r.status, bm.width, bm.height]; })()""")
    check('apple-touch-icon 180x180', ati == [200, 180, 180], ati)
    for ic in man['icons']:
        st = page.evaluate("u => fetch(u).then(r => r.status)", ic['src'])
        check('icon fetch ' + ic['src'], st == 200)
    page.reload(wait_until='load')
    page.wait_for_timeout(150)
    controlled = page.evaluate("!!navigator.serviceWorker.controller")
    check('page controlled by SW after reload', controlled)
    sw_ver = page.evaluate("fetch('sw.js').then(r => r.text())")
    check('service worker cache is interval-chime-v14', "interval-chime-v14" in sw_ver, sw_ver.split('\n')[1] if sw_ver else '')

    s = page.evaluate('window.__chime.settings()')
    check('defaults total 15 min / work 1 min / rest 30 s',
          s['work'] == 60 and s['rest'] == 30 and s['total'] == 900, s)
    main = setup_only(page)
    check('main screen has two dials defaulting to 15 min and 1:00',
          main['cols'] == 2 and main['total'] == '15 min' and main['work'] == '1:00' and main['go'] == 'GO', main)
    check('main screen has literally only the two dials and GO',
          main['extra'] == [] and main['ids'] == ['col-total', 'col-work', 'btn-go']
          and 'paste' not in main['text'].lower() and 'rest' not in main['text'].lower()
          and 'progress' not in main['text'].lower(),
          main)
    hero = page.evaluate("""() => {
      const vh = window.innerHeight;
      const wheel = document.getElementById('wheel').getBoundingClientRect();
      const go = document.getElementById('btn-go').getBoundingClientRect();
      return { vh, wheelTop: wheel.top, wheelH: wheel.height, goTop: go.top, goH: go.height, goW: go.width,
               goBottom: go.bottom, gap: go.top - wheel.bottom, scroll: window.scrollY };
    }""")
    check('GO sits below the two dials and stays on screen',
          0 <= hero['gap'] <= 40 and hero['goH'] >= 56 and hero['goW'] >= 240 and hero['goBottom'] <= hero['vh'] + 1 and hero['scroll'] == 0,
          hero)
    page.screenshot(path=os.path.join(SCREENS, 'setup.png'), full_page=False)

    before = page.evaluate('window.__chime.settings()')
    check('pick total 20 min', pick(page, 'col-total', 1200))
    after_total = page.evaluate('window.__chime.settings()')
    check('changing total does not change work',
          after_total['total'] == 1200 and after_total['work'] == before['work'] and after_total['rest'] == 30, after_total)
    check('pick work 2:00', pick(page, 'col-work', 120))
    after_work = page.evaluate('window.__chime.settings()')
    check('changing work does not change total',
          after_work['work'] == 120 and after_work['total'] == 1200 and after_work['rest'] == 30, after_work)
    drag_column(page, '#col-work', -96)
    dragged = page.evaluate('window.__chime.settings()')
    check('thumb swipe changes work and leaves total alone',
          dragged['work'] != after_work['work'] and dragged['total'] == 1200, dragged)

    page.evaluate("localStorage.clear()")
    page.goto(BASE, wait_until='load')
    page.wait_for_timeout(120)
    s = page.evaluate('window.__chime.settings()')
    check('cleared storage restores 15 min / 1 min defaults', s['work'] == 60 and s['rest'] == 30 and s['total'] == 900, s)

    # ---------- 2. exact total cap ----------
    combo_fail = []
    for work in (30, 60, 90, 120, 180, 300):
        for mins in (5, 10, 15, 16, 20, 25, 30):
            plan = page.evaluate("([w, t]) => window.__chime.circuitPlan(w, t)", [work, mins * 60])
            rests = [st['seconds'] for st in plan['steps'] if st['kind'] == 'rest']
            summed = sum(st['seconds'] for st in plan['steps'])
            if plan['totalSeconds'] != mins * 60 or summed != mins * 60 or any(sec != 30 for sec in rests):
                combo_fail.append((work, mins, plan['totalSeconds'], summed, rests[:4]))
    check('every work/total combination sums to the exact total with 30 s rest', combo_fail == [], combo_fail)
    fifteen = page.evaluate("() => window.__chime.circuitPlan(60, 15 * 60)")
    check('15 min at 1 min is 10 full work/rest cycles ending on rest',
          fifteen['totalSeconds'] == 900 and len(fifteen['steps']) == 20
          and fifteen['steps'][-1]['kind'] == 'rest' and fifteen['steps'][-1]['seconds'] == 30, fifteen['steps'][-1])
    twenty = page.evaluate("() => window.__chime.circuitPlan(60, 20 * 60)")
    check('20 min at 1 min ends with a final work for the leftover 30 seconds',
          twenty['totalSeconds'] == 1200 and twenty['steps'][-1]['kind'] == 'work' and twenty['steps'][-1]['seconds'] == 30
          and all(st['seconds'] == 30 for st in twenty['steps'] if st['kind'] == 'rest'),
          (twenty['totalSeconds'], twenty['steps'][-1], len(twenty['steps'])))

    # ---------- 3. default run, audio, PUSH label ----------
    page.click('#btn-go')
    page.wait_for_timeout(800)
    st = page.evaluate('window.__chime.state()')
    check('GO starts a 15 min session with 1 min work and 30 s rest',
          st['state'] == 'running' and st['ctxState'] == 'running' and st['phase'] == 'work'
          and st['workMs'] == 60000 and st['restMs'] == 30000 and st['totalMs'] == 900000, st)
    phase = page.inner_text('#r-phase')
    coach = page.inner_text('#r-coach')
    iv = page.inner_text('#r-interval')
    cnt = page.inner_text('#r-count')
    check('PUSH label and coach statement appear on the first push round',
          phase == 'PUSH' and coach in ("Go go go!", "Let's get it!", "Push through!", "Stay hard!")
          and iv.upper() == 'INTERVAL 1 OF 20' and cnt in ('0:59', '1:00', '0:58'),
          (phase, coach, iv, cnt))
    check('pause and stop stay visible', page.is_visible('#btn-pause') and page.is_visible('#btn-stop')
          and page.inner_text('#btn-pause').upper() == 'PAUSE' and page.inner_text('#btn-stop').upper() == 'STOP')
    aud = page.evaluate('window.__chime.audio()')
    check('GO sets playback and plays html audio in the tap',
          aud['sessionSet'] == 'playback' and aud['htmlPlayedInGesture'] is True and aud['ctx'] == 'running'
          and aud['keepAlive'] is True and aud['htmlPlays'] >= 4
          and set(aud['chimeKinds']) >= set(['chime', 'start', 'beep', 'end']), aud)
    html_kinds = [e['kind'] for e in logs(page, ['html-chime'])]
    check('the GO tap plays an html chime', 'chime' in html_kinds or 'start' in html_kinds, html_kinds)
    cues = page.evaluate('window.__chime.workoutCues()')
    check('chimes are scheduled at rest start and session end',
          any(c['kind'] == 'step' and c['t'] == 60000 and not c['noChime'] for c in cues)
          and any(c['kind'] == 'end' and c['t'] == 900000 for c in cues),
          cues[:6])
    page.screenshot(path=os.path.join(SCREENS, 'running-push.png'))
    stop(page)
    page.wait_for_timeout(120)

    # ---------- 4. parser stays available as a unit, no paste UI ----------
    EXAMPLE = "\n".join([
        "1. **Rope, 3 min:** Keep it light. Stop if the Achilles feels sharp or worse.",
        "2. **Rings, 3 min:** Do the reverse-grip hang with a tennis ball in each hand.",
        "3. **Bag, 6 rounds of 2:00 on, 1:00 off (18 min):** Use jab-cross-hook. In rounds 5 and 6, push the pace.",
        "4. **Finisher, 2 min:** Fast straight punches. Rest 10 seconds after each 20 seconds.",
        "5. **Cool-down, 4 min:** Walk, then stretch your calves and hip flexors. Do not skip the cool-down.",
    ])
    parsed = page.evaluate("(t) => window.__chime.parseWorkout(t)", EXAMPLE)
    check("example parses with no leftover lines", parsed["ok"] is True and parsed["errors"] == [] and len(parsed["steps"]) == 23, parsed["errors"])
    check("example totals 30:00", parsed["totalSeconds"] == 1800, parsed["totalSeconds"])
    zero = page.evaluate("(t) => window.__chime.parseWorkout(t)", "Jump rope easy, 1 round of 2 sec on, 0:00 off")
    check("zero rest still parses", zero["ok"] is True and any(st["seconds"] == 2 for st in zero["steps"]), zero)
    skipped = page.evaluate("(t) => window.__chime.parseWorkout(t)", "Rope, 3 min: Easy.\njust stretch\n")
    check("a line with no duration is ignored rather than blocking the plan",
          skipped["ok"] is True and len(skipped["steps"]) == 1, skipped)

    # ---------- 5. viewports: setup, PUSH, REST ----------
    def layout_ok(page):
        return page.evaluate("""() => {
          const se = document.scrollingElement;
          const iw = window.innerWidth, ih = window.innerHeight;
          const wideMin = [];
          document.querySelectorAll('body *').forEach((el) => {
            const mw = getComputedStyle(el).minWidth;
            if (mw.endsWith('px') && parseFloat(mw) > iw + 1) wideMin.push((el.id || el.className || el.tagName) + ' ' + mw);
          });
          return { wide: se.scrollWidth <= iw + 1, tall: se.scrollHeight <= ih + 2, scrollW: se.scrollWidth, scrollH: se.scrollHeight, iw: iw, ih: ih, wideMin: wideMin.slice(0, 4) };
        }""")

    def in_view(page, sel):
        return page.evaluate("""(sel) => {
          const el = document.querySelector(sel);
          if (!el) return { ok: false, why: 'missing' };
          const r = el.getBoundingClientRect();
          const iw = window.innerWidth, ih = window.innerHeight;
          const style = getComputedStyle(el);
          const shown = style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0;
          return {
            ok: shown && r.height >= 44 && r.width >= 44 && r.top >= -1 && r.left >= -1 && r.bottom <= ih + 1 && r.right <= iw + 1,
            top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
            h: Math.round(r.height), w: Math.round(r.width), ih: ih, iw: iw, shown: shown
          };
        }""", sel)

    page.goto(BASE, wait_until='load')
    page.wait_for_timeout(80)
    for w, h in PHONES:
        page.set_viewport_size({'width': w, 'height': h})
        page.wait_for_timeout(40)
        fit = layout_ok(page)
        go = in_view(page, '#btn-go')
        main = setup_only(page)
        check('setup fits %dx%d with only two dials and GO' % (w, h),
              fit['wide'] and fit['tall'] and not fit['wideMin'] and go['ok'] and main['cols'] == 2 and main['extra'] == [],
              (fit, go, main['ids']))

    page.set_viewport_size({'width': 390, 'height': 844})
    page.goto(BASE + '?test=1', wait_until='load')
    page.evaluate("localStorage.clear()")
    page.reload(wait_until='load')
    page.wait_for_timeout(80)
    check('test mode can pick 2 s work', pick(page, 'col-work', 2))
    check('test mode can pick 8 s total', pick(page, 'col-total', 8))
    short = page.evaluate("() => window.__chime.circuitPlan(2, 8)")
    check('8 second test circuit sums to 8 and ends on a final work',
          short['totalSeconds'] == 8 and short['steps'][-1]['kind'] == 'work' and short['steps'][-1]['seconds'] == 3
          and short['steps'][1]['kind'] == 'rest' and short['steps'][1]['seconds'] == 3,
          short)
    page.click('#btn-go')
    page.wait_for_timeout(250)
    push1 = {'phase': page.inner_text('#r-phase'), 'coach': page.inner_text('#r-coach'), 'iv': page.inner_text('#r-interval')}
    check('first test push shows PUSH and a coach statement',
          push1['phase'] == 'PUSH' and push1['coach'] != '' and 'INTERVAL 1 OF 3' in push1['iv'].upper(), push1)
    page.wait_for_timeout(2200)
    rest_phase = page.evaluate('window.__chime.state()')
    rest_ui = {'phase': page.inner_text('#r-phase'), 'coach': page.inner_text('#r-coach'), 'iv': page.inner_text('#r-interval')}
    check('rest round shows REST · RECUPERATE and a calm cue',
          rest_phase['phase'] == 'rest' and rest_ui['phase'] == 'REST · RECUPERATE'
          and rest_ui['coach'] == 'Breathe and reset' and 'INTERVAL 2 OF 3' in rest_ui['iv'].upper(),
          (rest_phase, rest_ui))
    page.screenshot(path=os.path.join(SCREENS, 'running-rest.png'))
    for w, h in PHONES:
        page.set_viewport_size({'width': w, 'height': h})
        page.wait_for_timeout(30)
        run = page.evaluate("""() => {
          const se = document.scrollingElement;
          const iw = window.innerWidth, ih = window.innerHeight;
          const runEl = document.getElementById('run');
          const rr = runEl.getBoundingClientRect();
          function box(id) {
            const el = document.getElementById(id);
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, sw: el.scrollWidth, cw: el.clientWidth, text: el.textContent };
          }
          return {
            wide: se.scrollWidth <= iw + 1,
            tall: se.scrollHeight <= ih + 2 && rr.height <= ih + 2 && rr.bottom <= ih + 2,
            phase: box('r-phase'), interval: box('r-interval'), coach: box('r-coach'), count: box('r-count'),
            iw: iw, ih: ih
          };
        }""")
        pause = in_view(page, '#btn-pause')
        stopb = in_view(page, '#btn-stop')
        fitted = (run['wide'] and run['tall'] and pause['ok'] and stopb['ok']
                  and run['count']['sw'] <= run['count']['cw'] + 1
                  and run['phase']['right'] <= run['iw'] + 1 and run['coach']['bottom'] <= run['ih'] + 1)
        check('REST run screen fits %dx%d with Pause/Stop visible' % (w, h), fitted, {'run': run, 'pause': pause, 'stop': stopb})
    page.wait_for_timeout(3200)
    work2 = page.evaluate('window.__chime.state()')
    push2 = {'phase': page.inner_text('#r-phase'), 'coach': page.inner_text('#r-coach'), 'iv': page.inner_text('#r-interval')}
    check('every later push round still shows PUSH and a coach statement',
          work2['phase'] == 'work' and push2['phase'] == 'PUSH' and push2['coach'] != '' and 'INTERVAL 3 OF 3' in push2['iv'].upper(),
          (work2, push2))
    page.screenshot(path=os.path.join(SCREENS, 'running-push-final.png'))
    for w, h in PHONES:
        page.set_viewport_size({'width': w, 'height': h})
        page.wait_for_timeout(30)
        pause = in_view(page, '#btn-pause')
        stopb = in_view(page, '#btn-stop')
        tall = page.evaluate("document.scrollingElement.scrollHeight <= window.innerHeight + 2")
        check('PUSH run screen fits %dx%d with Pause/Stop visible' % (w, h), tall and pause['ok'] and stopb['ok'] and page.inner_text('#r-phase') == 'PUSH',
              (pause, stopb, page.inner_text('#r-coach')))
    page.wait_for_timeout(3400)
    done_state = page.evaluate('window.__chime.state()')
    check('session ends at the chosen total', done_state['state'] == 'done' and page.inner_text('#r-count') == 'Done', done_state)
    page.click('#btn-back')

    # pause / resume / stop on a short session
    page.set_viewport_size({'width': 390, 'height': 844})
    check('pick 2 s work for pause test', pick(page, 'col-work', 2))
    check('pick 20 s total for pause test', pick(page, 'col-total', 20))
    page.click('#btn-go')
    page.wait_for_timeout(400)
    page.click('#btn-pause')
    e1 = page.evaluate('window.__chime.state()')
    check('pause -> state paused, button says Resume', e1['state'] == 'paused' and page.inner_text('#btn-pause').upper() == 'RESUME', e1)
    page.wait_for_timeout(800)
    e2 = page.evaluate('window.__chime.state()')
    check('elapsed frozen while paused', abs(e1['elapsed'] - e2['elapsed']) <= 1, (e1['elapsed'], e2['elapsed']))
    page.click('#btn-pause')
    page.wait_for_timeout(200)
    check('resume returns to running', page.evaluate('window.__chime.state().state') == 'running')
    page.click('#btn-stop')
    check('first Stop tap only arms (Tap to stop)', page.inner_text('#btn-stop').upper() == 'TAP TO STOP' and page.evaluate('window.__chime.state().state') == 'running')
    page.click('#btn-stop')
    check('second tap stops -> setup screen', page.is_visible('#setup') and page.evaluate('window.__chime.state().state') == 'idle')

    # colors: red is the only accent
    colors = page.evaluate("""() => {
      const css = getComputedStyle(document.documentElement);
      return {
        accent: css.getPropertyValue('--accent').trim(),
        rest: css.getPropertyValue('--rest').trim(),
        olive: css.getPropertyValue('--olive').trim(),
        bg: css.getPropertyValue('--bg').trim()
      };
    }""")
    check('accent palette is red on a dark tactical base',
          colors['accent'].lower() in ('#e10600', '#e10600') and colors['bg'].lower() == '#0c0d0b', colors)

    # ---------- 6. offline ----------
    page.goto(BASE, wait_until='load')
    page.wait_for_timeout(120)
    ctx.set_offline(True)
    page.reload(wait_until='load')
    check('loads offline from SW cache', page.is_visible('#btn-go') and page.title() == 'Interval Chime')
    ctx.set_offline(False)

    real_errors = [e for e in errors if 'was interrupted by a new load request' not in e]
    check('no console errors / page errors', not real_errors, real_errors)
    check('no failed requests', not failed_req, failed_req)
    check('no external (non-origin) requests', not ext_req, ext_req)
    browser.close()

print('\nSUMMARY: %d/%d passed' % (sum(r[1] for r in results), len(results)))
sys.exit(0 if all(r[1] for r in results) else 1)
