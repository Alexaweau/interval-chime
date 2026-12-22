/* Interval Chime: plain JS, no dependencies, no tracking.
   Two independent dials set total time and work length. Rest is fixed.
   A chime marks every work/rest transition and the finish. */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var TEST = params.get('test') === '1';

  var ITEM = 48;
  var FIFTEEN = 15 * 60;
  var WHEEL_MAX = 60 * 60;
  var ABS_MAX = 600 * 60;
  var LOOKAHEAD_MS = 10 * 60 * 1000;
  var STORE_KEY = 'intervalChime.v3';
  var PROGRESS_KEY = 'intervalChime.circuitProgress.v1';
  var CIRCUIT_KEY = 'intervalChime.circuit.v1';
  var CIRCUIT_REST_S = TEST ? 3 : 30;
  var CIRCUIT_SINCE = '2026-12-22';
  var circuitMinutes = 15;
  var circuitTotalSec = 15 * 60;
  var MIN_INTERVAL_S = TEST ? 1 : 5;
  var PUSH_QUOTES = ['Go go go!', "Let's get it!", 'Push through!', 'Stay hard!'];
  var REST_CUE = 'Breathe and reset';

  var INTERVALS = [
    { v: '30', s: 30, label: '30<small>sec</small>' },
    { v: '60', s: 60, label: '1<small>min</small>' },
    { v: '120', s: 120, label: '2<small>min</small>' },
    { v: '180', s: 180, label: '3<small>min</small>' }
  ];
  var SESSIONS = [10, 15, 20, 30, 45, 60].map(function (m) {
    return { v: String(m * 60), s: m * 60, label: m + '<small>min</small>' };
  });
  if (TEST) {
    INTERVALS.unshift({ v: '2', s: 2, label: '2<small>sec (test)</small>' }, { v: '5', s: 5, label: '5<small>sec (test)</small>' });
    SESSIONS.unshift({ v: '10', s: 10, label: '10<small>sec (test)</small>' }, { v: '20', s: 20, label: '20<small>sec (test)</small>' }, { v: '30', s: 30, label: '30<small>sec (test)</small>' });
  }

  var DEFAULTS = {
    work: 60, rest: 30, total: 900, totalTouched: false, open: false,
    forceCustom: false, forceSessionCustom: false,
    ciMin: 1, ciSec: 0, csMin: 15,
    leadIn: false, override: true, volume: 0.9
  };

  function $(id) { return document.getElementById(id); }
  function clampInt(v, lo, hi, dflt) {
    var n = parseInt(v, 10);
    if (!isFinite(n)) return dflt;
    return Math.min(hi, Math.max(lo, n));
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmt(totalSec) {
    totalSec = Math.max(0, Math.floor(totalSec));
    var h = Math.floor(totalSec / 3600), m = Math.floor((totalSec % 3600) / 60), s = totalSec % 60;
    return h ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }
  function fmtWheel(totalSec) {
    totalSec = Math.max(0, Math.round(totalSec));
    return Math.floor(totalSec / 60) + ':' + pad(totalSec % 60);
  }
  function now() { return performance.now(); }
  function workPresets() { return INTERVALS.filter(function (i) { return i.v !== 'custom'; }).map(function (i) { return i.s; }); }
  function sessionPresets() { return SESSIONS.map(function (i) { return i.s; }); }

  // Nearest whole-round length to target. Ties go to the shorter session.
  function nearestRounds(round, target) {
    round = Math.max(1, round | 0);
    target = Math.max(round, target | 0);
    var lowerN = Math.floor(target / round);
    if (lowerN < 1) lowerN = 1;
    var upperN = lowerN + 1;
    var maxN = Math.max(1, Math.floor(ABS_MAX / round));
    if (lowerN >= maxN) return maxN * round;
    var lowerT = lowerN * round, upperT = upperN * round;
    if (Math.abs(target - lowerT) <= Math.abs(target - upperT)) return lowerT;
    return upperT;
  }

  var testLog = [];
  function log(ev) {
    ev.perf = Math.round(now());
    testLog.push(ev);
    if (testLog.length > 5000) testLog.shift();
  }

  var settings = load();
  function load() {
    var s = {};
    try { s = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { s = {}; }
    var out = {};
    for (var k in DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) {
        out[k] = (s && Object.prototype.hasOwnProperty.call(s, k)) ? s[k] : DEFAULTS[k];
      }
    }
    out.work = clampInt(out.work, TEST ? 1 : 5, 180 * 60, DEFAULTS.work);
    out.rest = CIRCUIT_REST_S;
    out.totalTouched = !!out.totalTouched;
    out.open = false;
    out.forceCustom = !!out.forceCustom;
    out.forceSessionCustom = !!out.forceSessionCustom;
    out.leadIn = !!out.leadIn;
    out.override = !!out.override;
    out.volume = Math.min(1, Math.max(0.1, Number(out.volume) || DEFAULTS.volume));
    out.ciMin = clampInt(out.ciMin, 0, 180, DEFAULTS.ciMin);
    out.ciSec = clampInt(out.ciSec, 0, 59, DEFAULTS.ciSec);
    out.csMin = clampInt(out.csMin, 1, 600, DEFAULTS.csMin);
    out.total = clampInt(out.total, TEST ? 1 : 60, 180 * 60, DEFAULTS.total);
    if (!TEST) out.total = Math.max(60, Math.round(out.total / 60) * 60);
    if (workChoices().indexOf(out.work) < 0) out.work = DEFAULTS.work;
    if (totalChoicesList().indexOf(out.total) < 0) out.total = DEFAULTS.total;
    return out;
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (e) { /* private mode */ }
  }
  function workChoices() { return TEST ? [2, 5, 30, 60, 90, 120, 180, 240, 300] : [30, 60, 90, 120, 180, 240, 300]; }
  function totalChoicesList() {
    var vals = [], m;
    if (TEST) vals.push(8, 10, 15, 20, 30);
    for (m = 1; m <= 60; m++) vals.push(m * 60);
    return vals;
  }
  function circuitWorkChoices() { return workChoices(); }
  function circuitWorkSec() {
    var choices = circuitWorkChoices();
    return choices.indexOf(settings.work) >= 0 ? settings.work : DEFAULTS.work;
  }
  function fmtTotalDial(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return fmt(sec);
    if (sec % 60 === 0) return (sec / 60) + ' min';
    return fmtWheel(sec);
  }
  function fmtWorkDial(sec) { return fmtWheel(sec); }
  function loadCircuitChoice() {
    var raw = {};
    try { raw = JSON.parse(localStorage.getItem(CIRCUIT_KEY) || '{}') || {}; } catch (e) { raw = {}; }
    var mins = clampInt(raw.minutes, 1, 180, 20);
    circuitMinutes = mins;
    circuitTotalSec = TEST && raw.totalSec > 0 ? clampInt(raw.totalSec, 1, 180 * 60, mins * 60) : mins * 60;
  }
  function saveCircuitChoice() {
    try { localStorage.setItem(CIRCUIT_KEY, JSON.stringify({ minutes: circuitMinutes, totalSec: circuitTotalSec })); } catch (e) { /* private mode */ }
  }
  function loadProgress() {
    var raw = [];
    try { raw = JSON.parse(localStorage.getItem(PROGRESS_KEY) || '[]') || []; } catch (e) { raw = []; }
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (row) {
      return row && (row.workSec === 60 || row.workSec === 120 || (TEST && (row.workSec === 2 || row.workSec === 5)))
        && row.rounds >= 1 && row.totalMin >= 1 && typeof row.date === 'string' && row.date >= CIRCUIT_SINCE;
    }).slice(-40);
  }
  function saveProgress(rows) {
    try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(rows.slice(-40))); } catch (e) { /* private mode */ }
  }
  function sessionsFor(workSec) {
    return loadProgress().filter(function (row) { return row.workSec === workSec; });
  }
  function bestRounds(workSec) {
    var rows = sessionsFor(workSec), best = 0;
    for (var i = 0; i < rows.length; i++) if (rows[i].rounds > best) best = rows[i].rounds;
    return best;
  }
  function progressionLine(workSec) {
    var rows = loadProgress();
    if (!rows.length) return 'No circuit yet. Target: finish ' + circuitMinutes + ' min.';
    var last = rows[rows.length - 1];
    var line = 'Last ' + last.rounds + ' rounds · ' + last.totalMin + ' min';
    if (last.completed && last.workSec === 60 && last.totalMin >= 20) return line + ' · Ready for 2 min';
    if (last.completed) return line + ' · Target ' + (last.totalMin + 5) + ' min';
    return line + ' · Target: finish ' + last.totalMin + ' min';
  }
  // Full work+rest cycles first. Leftover seconds become one final work
  // interval of exactly that length, so the session ends on the chosen total
  // and never runs past it. A leftover shorter than the work interval is a
  // short final work; a leftover longer than work (but shorter than a full
  // cycle) extends that final work.
  function buildCircuitSteps(workSec, restSec, totalSec) {
    var steps = [];
    var left = totalSec;
    if (!(workSec > 0) || !(restSec > 0) || !(totalSec > 0)) return steps;
    while (left >= workSec + restSec) {
      steps.push({ kind: 'work', seconds: workSec });
      steps.push({ kind: 'rest', seconds: restSec });
      left -= workSec + restSec;
    }
    if (left > 0) steps.push({ kind: 'work', seconds: left });
    var n = steps.length;
    for (var i = 0; i < n; i++) {
      var label = steps[i].kind === 'rest' ? 'REST · RECUPERATE' : 'PUSH';
      steps[i].block = label;
      steps[i].name = label + ', interval ' + (i + 1) + ' of ' + n;
      steps[i].cue = steps[i].kind === 'rest' ? REST_CUE : PUSH_QUOTES[0];
      steps[i].speak = steps[i].kind === 'rest' ? 'Rest' : 'Push';
    }
    return steps;
  }
  function circuitPlan(workSec, totalSec) {
    var steps = buildCircuitSteps(workSec, CIRCUIT_REST_S, totalSec);
    var sum = 0;
    for (var i = 0; i < steps.length; i++) sum += steps[i].seconds;
    return { steps: steps, totalSeconds: sum, intervals: steps.length };
  }
  function completedCircuitRounds(el) {
    var steps = run.steps || [];
    var t = 0, rounds = 0;
    for (var i = 0; i < steps.length; i++) {
      var end = t + steps[i].seconds * 1000;
      if (steps[i].kind !== 'rest' && el + 1 >= end) rounds++;
      t = end;
    }
    return rounds;
  }
  function logCircuitSession(done) {
    if (!run.circuit || run.circuitLogged || run.mode !== 'workout') return;
    var el = done ? run.totalMs : elapsedMs();
    var rounds = completedCircuitRounds(el);
    if (rounds < 1) return;
    var workSec = circuitWorkSec();
    var totalMin = Math.max(1, Math.round(run.totalMs / 60000));
    var workTime = 0, t = 0;
    for (var i = 0; i < run.steps.length; i++) {
      var end = t + run.steps[i].seconds * 1000;
      if (run.steps[i].kind !== 'rest') {
        var doneMs = Math.max(0, Math.min(el, end) - t);
        workTime += doneMs / 1000;
      }
      t = end;
    }
    var rows = loadProgress();
    rows.push({
      date: new Date().toISOString().slice(0, 10),
      workSec: workSec,
      totalMin: totalMin,
      rounds: rounds,
      workTimeSec: Math.round(workTime),
      completed: !!done
    });
    saveProgress(rows);
    run.circuitLogged = true;
    log({ type: 'circuit-log', workSec: workSec, totalMin: totalMin, rounds: rounds, completed: !!done });
  }
  function renderCircuit() {
    var work = circuitWorkSec();
    var buttons = document.querySelectorAll('#circuit-choice [data-circuit]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-pressed', Number(buttons[i].getAttribute('data-circuit')) === work ? 'true' : 'false');
    }
    var restEl = $('circuit-rest');
    if (restEl) restEl.textContent = 'Rest ' + fmt(CIRCUIT_REST_S);
    var minsEl = $('circuit-mins');
    if (minsEl) minsEl.textContent = (TEST && circuitTotalSec !== circuitMinutes * 60) ? (fmt(circuitTotalSec) + ' test') : (circuitMinutes + ' min');
    var presets = document.querySelectorAll('#circuit-presets [data-min]');
    for (var p = 0; p < presets.length; p++) {
      presets[p].setAttribute('aria-pressed', Number(presets[p].getAttribute('data-min')) === circuitMinutes && circuitTotalSec === circuitMinutes * 60 ? 'true' : 'false');
    }
    var plan = circuitPlan(work, circuitTotalSec);
    var planEl = $('circuit-plan');
    if (planEl) planEl.textContent = fmt(plan.totalSeconds) + ' · ' + plan.intervals + (plan.intervals === 1 ? ' interval' : ' intervals');
    var prog = $('circuit-progress');
    if (prog) prog.textContent = progressionLine(work);
  }
  function setCircuitMinutes(mins) {
    circuitMinutes = clampInt(mins, 1, 180, 20);
    circuitTotalSec = circuitMinutes * 60;
    saveCircuitChoice();
    renderCircuit();
  }
  function startCircuit() {
    settings.rest = CIRCUIT_REST_S;
    circuitMinutes = Math.max(1, Math.round(settings.total / 60));
    circuitTotalSec = settings.total;
    var plan = circuitPlan(circuitWorkSec(), settings.total);
    if (!plan.steps.length || plan.totalSeconds !== settings.total) return;
    if (run.state === 'running' || run.state === 'paused') return;
    unlockAudioFromGesture();
    run.circuit = true;
    run.circuitLogged = false;
    run.mode = 'workout';
    run.steps = plan.steps;
    run.workMs = plan.steps[0].seconds * 1000;
    run.restMs = CIRCUIT_REST_S * 1000;
    run.totalMs = plan.totalSeconds * 1000;
    run.leadIn = !!settings.leadIn;
    run.announcedStep = 0;
    buildWorkoutCues();
    run.firedIdx = 0;
    run.schedIdx = 0;
    run.pausedElapsed = 0;
    run.startPerf = now() + 60;
    run.lastTickPerf = now();
    run.lastTickWall = Date.now();
    run.state = 'running';
    cancelSounds(false);
    if (ctx) playChime(ctx.currentTime + 0.03);
    speak(plan.steps[0].speak);
    scheduleAhead();
    log({ type: 'start-circuit', steps: plan.steps.length, totalMs: run.totalMs, workSec: circuitWorkSec(), restSec: CIRCUIT_REST_S });
    showRun();
    requestWakeLock();
    updateMediaSession();
    loop();
  }

  function retargetTotal() {
    if (settings.open) return;
    var round = settings.work + settings.rest;
    if (!(round > 0)) return;
    var target = settings.totalTouched ? settings.total : FIFTEEN;
    settings.total = nearestRounds(round, target);
    settings.csMin = clampInt(Math.round(settings.total / 60), 1, 600, 15);
  }

  // ---------- audio ----------
  // Web Audio oscillators are muted by the iOS ringer switch. HTML <audio>
  // is not, and audioSession 'playback' (Safari 16.4+) routes the context
  // the same way. Both are started inside the Start tap, with no await
  // between resume() and play(): awaiting would leave the gesture.
  var ctx = null, master = null, comp = null, analyser = null;
  var events = [];
  var keepAlive = null;
  var lastSessionType = '';
  var htmlPlayCount = 0;
  var htmlPlayedInGesture = false;
  var chimeUrls = null;
  var chimeEls = {};
  var htmlTimers = [];

  function ensureAudio() {
    if (!ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { ctx = new AC(); }
      comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14; comp.knee.value = 8; comp.ratio.value = 4;
      comp.attack.value = 0.003; comp.release.value = 0.25;
      master = ctx.createGain();
      master.gain.value = settings.volume;
      master.connect(comp); comp.connect(ctx.destination);
      if (TEST) {
        analyser = ctx.createAnalyser(); analyser.fftSize = 512;
        comp.connect(analyser);
        startOnsetDetector();
      }
      ctx.onstatechange = onCtxState;
    }
    // resume() is invoked, not awaited, so the HTMLAudio.play() calls below
    // stay on the user-gesture stack.
    try { if (ctx.state !== 'running') ctx.resume(); } catch (e) { /* ignore */ }
    try {
      var b = ctx.createBuffer(1, 1, ctx.sampleRate);
      var src = ctx.createBufferSource(); src.buffer = b; src.connect(ctx.destination); src.start(0);
    } catch (e2) { /* ignore */ }
    return ctx;
  }
  function resumeAudioGraph() {
    setAudioSessionType(settings.override ? 'playback' : 'ambient');
    if (ctx && ctx.state !== 'running') {
      try { ctx.resume(); } catch (e) { /* ignore */ }
    }
    if (settings.override) startKeepAlive();
    else stopKeepAlive();
  }
  function unlockAudioFromGesture() {
    resumeAudioGraph();
    ensureAudio();
    if (settings.override) {
      primeChimeElements();
      startKeepAlive();
    }
    unlockSpeech();
  }

  function wavDataUri(samples, rate) {
    var n = samples.length, bytes = 44 + n * 2, buf = new ArrayBuffer(bytes), dv = new DataView(buf);
    function str(o, s) { for (var i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); dv.setUint32(4, bytes - 8, true); str(8, 'WAVE'); str(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    str(36, 'data'); dv.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) dv.setInt16(44 + i * 2, samples[i], true);
    var bin = '', u8 = new Uint8Array(buf);
    for (var j = 0; j < u8.length; j += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(j, j + 0x8000));
    return 'data:audio/wav;base64,' + btoa(bin);
  }
  function silentWavURI() {
    var rate = 8000, n = rate, samples = new Array(n);
    for (var i = 0; i < n; i++) samples[i] = i % 2 ? 1 : -1;
    return wavDataUri(samples, rate);
  }
  function toneWav(tones) {
    var rate = 16000, seconds = tones[tones.length - 1].t + tones[tones.length - 1].dur + 0.05;
    var n = Math.floor(rate * seconds), samples = new Array(n);
    for (var i = 0; i < n; i++) {
      var t = i / rate, s = 0;
      for (var k = 0; k < tones.length; k++) {
        var tone = tones[k];
        var dt = t - tone.t;
        if (dt < 0 || dt > tone.dur) continue;
        var env = Math.exp(-3.2 * dt / tone.dur);
        s += Math.sin(2 * Math.PI * tone.freq * dt) * env * tone.amp;
      }
      samples[i] = Math.max(-32767, Math.min(32767, Math.round(s * 32767)));
    }
    return wavDataUri(samples, rate);
  }
  function buildChimeUrls() {
    if (chimeUrls) return;
    chimeUrls = {
      chime: toneWav([{ t: 0, freq: 880, dur: 0.42, amp: 0.85 }]),
      start: toneWav([{ t: 0, freq: 1318, dur: 0.22, amp: 0.7 }]),
      beep: toneWav([{ t: 0, freq: 1320, dur: 0.12, amp: 0.55 }]),
      end: toneWav([
        { t: 0, freq: 659, dur: 0.55, amp: 0.7 },
        { t: 0.22, freq: 830, dur: 0.55, amp: 0.7 },
        { t: 0.44, freq: 988, dur: 0.7, amp: 0.75 }
      ])
    };
  }
  function ensureChimeElements() {
    buildChimeUrls();
    ['chime', 'start', 'beep', 'end'].forEach(function (kind) {
      if (chimeEls[kind]) return;
      var a = document.createElement('audio');
      a.setAttribute('playsinline', '');
      a.setAttribute('x-webkit-airplay', 'deny');
      a.preload = 'auto';
      a.src = chimeUrls[kind];
      chimeEls[kind] = a;
    });
  }
  function kickHtml(el) {
    if (!el) return;
    htmlPlayCount++;
    try {
      var p = el.play();
      if (p && p.catch) p.catch(function (e) { log({ type: 'html-audio-error', msg: String(e) }); });
    } catch (e2) { /* ignore */ }
  }
  function primeChimeElements() {
    ensureChimeElements();
    Object.keys(chimeEls).forEach(function (kind) {
      var el = chimeEls[kind];
      el.volume = 0.001;
      try { el.currentTime = 0; } catch (e) { /* ignore */ }
      kickHtml(el);
    });
    htmlPlayedInGesture = true;
  }
  function playHtmlCue(kind) {
    if (!settings.override) return;
    ensureChimeElements();
    var el = chimeEls[kind] || chimeEls.chime;
    el.volume = settings.volume;
    try { el.currentTime = 0; } catch (e) { /* ignore */ }
    kickHtml(el);
    log({ type: 'html-chime', kind: kind || 'chime' });
  }
  function armHtml(kind, audioTime) {
    if (!settings.override || !ctx) return;
    var delay = (audioTime - ctx.currentTime) * 1000;
    if (delay < 50) { playHtmlCue(kind); return; }
    var id = setTimeout(function () { playHtmlCue(kind); }, delay);
    htmlTimers.push(id);
  }
  function clearHtmlTimers() {
    for (var i = 0; i < htmlTimers.length; i++) clearTimeout(htmlTimers[i]);
    htmlTimers = [];
  }

  function setAudioSessionType(t) {
    lastSessionType = t;
    try { if (navigator.audioSession) navigator.audioSession.type = t; } catch (e) { /* ignore */ }
  }

  function startKeepAlive() {
    if (!settings.override) { setAudioSessionType('ambient'); stopKeepAlive(); return; }
    setAudioSessionType('playback');
    if (!keepAlive) {
      keepAlive = document.createElement('audio');
      keepAlive.setAttribute('playsinline', '');
      keepAlive.setAttribute('x-webkit-airplay', 'deny');
      keepAlive.loop = true; keepAlive.preload = 'auto';
      keepAlive.src = silentWavURI();
    }
    kickHtml(keepAlive);
  }
  function stopKeepAlive() { if (keepAlive) { try { keepAlive.pause(); } catch (e) {} } }

  function newEvent(t) {
    var g = ctx.createGain(); g.gain.value = 1; g.connect(master);
    var ev = { start: t, end: t, gain: g, nodes: [] };
    events.push(ev);
    return ev;
  }
  function addOsc(ev, type, freq, t, peak, attack, decay) {
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    o.connect(g); g.connect(ev.gain);
    o.start(t); o.stop(t + attack + decay + 0.05);
    ev.nodes.push(o);
    ev.end = Math.max(ev.end, t + attack + decay + 0.05);
  }
  var PARTIALS = [[0.5, 0.10, 1.3], [1, 1, 1], [1.0025, 0.35, 0.9], [2, 0.45, 0.62], [2.76, 0.26, 0.45], [4.07, 0.14, 0.3], [5.43, 0.07, 0.2]];
  function bell(ev, t, freq, decay, level) {
    for (var i = 0; i < PARTIALS.length; i++) {
      var p = PARTIALS[i];
      addOsc(ev, 'sine', freq * p[0], t, Math.max(0.0002, level * p[1] * 0.32), 0.004, decay * p[2]);
    }
  }
  function playChime(t) { var ev = newEvent(t); bell(ev, t, 880, 2.4, 1); armHtml('chime', t); return ev; }
  function playEnd(t) {
    var ev = newEvent(t);
    bell(ev, t, 659.25, 3.2, 1);
    bell(ev, t + 0.6, 830.61, 3.2, 1);
    bell(ev, t + 1.2, 987.77, 5.0, 1.05);
    armHtml('end', t);
    return ev;
  }
  function playBeep(t) { var ev = newEvent(t); addOsc(ev, 'triangle', 1318.5, t, 0.32, 0.005, 0.14); armHtml('beep', t); return ev; }
  function playStartCue(t) { var ev = newEvent(t); bell(ev, t, 1318.5, 0.6, 0.45); armHtml('start', t); return ev; }

  function cancelSounds(onlyFuture) {
    clearHtmlTimers();
    if (!ctx) return;
    var tnow = ctx.currentTime, keep = [];
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.end < tnow) { try { ev.gain.disconnect(); } catch (e) {} continue; }
      var started = ev.start <= tnow + 0.02;
      if (onlyFuture && started) { keep.push(ev); continue; }
      try {
        if (started) {
          ev.gain.gain.cancelScheduledValues(tnow);
          ev.gain.gain.setValueAtTime(ev.gain.gain.value, tnow);
          ev.gain.gain.setTargetAtTime(0, tnow, 0.03);
          ev.nodes.forEach(function (o) { try { o.stop(tnow + 0.25); } catch (e) {} });
        } else {
          ev.nodes.forEach(function (o) { try { o.stop(); } catch (e) {} });
          ev.gain.disconnect();
        }
      } catch (e) { /* ignore */ }
    }
    events = keep;
  }
  function pruneEvents() {
    if (!ctx) return;
    var tnow = ctx.currentTime;
    events = events.filter(function (ev) {
      if (ev.end < tnow) { try { ev.gain.disconnect(); } catch (e) {} return false; }
      return true;
    });
  }

  function audioTimeFor(tElapsedMs) {
    var targetPerf = run.startPerf + tElapsedMs;
    if (ctx.getOutputTimestamp) {
      var ts = ctx.getOutputTimestamp();
      if (ts && ts.performanceTime > 0 && ts.contextTime > 0) {
        return ts.contextTime + (targetPerf - ts.performanceTime) / 1000;
      }
    }
    return ctx.currentTime + (targetPerf - now()) / 1000;
  }

  function startOnsetDetector() {
    var data = new Float32Array(analyser.fftSize), hist = [], lastOn = -1e9;
    setInterval(function () {
      if (!analyser) return;
      analyser.getFloatTimeDomainData(data);
      var sum = 0; for (var i = 0; i < data.length; i++) sum += data[i] * data[i];
      var rms = Math.sqrt(sum / data.length);
      hist.push(rms); if (hist.length > 8) hist.shift();
      var ago = hist[0];
      if (rms > 0.05 && rms > ago * 1.6 + 0.01 && now() - lastOn > 250) {
        lastOn = now();
        log({ type: 'onset', elapsed: run.state === 'running' ? Math.round(elapsedMs()) : null, rms: +rms.toFixed(3) });
      }
    }, 5);
  }

  // ---------- pasted workout ----------
  var MAX_BLOCK_S = 6 * 3600;
  var DUR_BODY = '\\d+:\\d{1,2}(?::\\d{2})?|\\d+(?:\\.\\d+)?\\s*(?:hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)';
  var DUR_SRC = '(' + DUR_BODY + ')';
  // A rest of zero is still a rest: "0:00", "0s", or a bare "0".
  var OFF_SRC = '(' + DUR_BODY + '|0)';
  var NAME_DUR_RE = new RegExp('^(.+?)\\s*[,\\-]\\s*' + DUR_SRC + '\\s*$', 'i');
  var REST_PATTERNS = [
    /rest(?:ing)?\s+(.+?)\s+after\s+(?:each|every)\s+(.+?)(?=[.]|$)/i,
    /(.+?)\s+rest\s+after\s+(?:each|every)\s+(.+?)(?=[.]|$)/i
  ];
  var workoutPlan = { ok: false, blocks: [], steps: [], errors: [], totalSeconds: 0 };
  var activeUtterance = null;
  var speechPulse = 0;

  function parseDurationToken(raw) {
    if (raw == null) return null;
    var str = String(raw).trim().toLowerCase().replace(/\.\s*$/, '').replace(/\s+/g, ' ');
    if (!str) return null;
    var m = str.match(/^(\d+):(\d{1,2})(?::(\d{2}))?$/);
    if (m) {
      var a = +m[1], b = +m[2], c = m[3] != null ? +m[3] : null;
      if (b > 59 || (c != null && c > 59)) return null;
      var sec = c == null ? a * 60 + b : a * 3600 + b * 60 + c;
      return sec > 0 ? sec : null;
    }
    m = str.match(/^(\d+(?:\.\d+)?)\s*(hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)$/);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (!(n > 0) || !isFinite(n)) return null;
    var unit = m[2];
    var mult = /^h/.test(unit) ? 3600 : (/^m/.test(unit) ? 60 : 1);
    var out = Math.round(n * mult);
    return out > 0 ? out : null;
  }
  function parseOffDuration(raw) {
    var s = String(raw || '').trim().toLowerCase().replace(/\.\s*$/, '').replace(/\s+/g, ' ');
    if (!s) return null;
    if (/^0(?::00(?::00)?)?$/.test(s)) return 0;
    if (/^0(?:\.0+)?\s*(?:hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)$/.test(s)) return 0;
    return parseDurationToken(s);
  }
  function parseDurationLoose(raw) {
    var exact = parseDurationToken(raw);
    if (exact) return exact;
    var re = new RegExp(DUR_SRC + '\\s*$', 'i');
    var m = String(raw || '').trim().match(re);
    return m ? parseDurationToken(m[1]) : null;
  }
  function cleanLine(raw) {
    var line = String(raw || '').replace(/\u00A0/g, ' ').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').trim();
    if (!line) return '';
    line = line.replace(/^#+\s*/, '');
    line = line.replace(/^\d+\s*[.)]\s*/, '');
    line = line.replace(/^[•·‣∙]\s*/, '');
    line = line.replace(/^[-*]\s+/, '');
    line = line.replace(/\*\*|__/g, '').replace(/\*/g, '').trim();
    return line;
  }
  function indexOfCueColon(s, from) {
    for (var k = from; k < s.length; k++) {
      if (s.charAt(k) !== ':') continue;
      var prev = k > 0 ? s.charAt(k - 1) : '';
      var next = k + 1 < s.length ? s.charAt(k + 1) : '';
      if (/[0-9]/.test(prev) && /[0-9]/.test(next)) continue;
      return k;
    }
    return -1;
  }
  function splitHeaderCue(line) {
    var i = indexOfCueColon(line, 0);
    if (i < 0) return { header: line.trim(), cue: '' };
    return { header: line.slice(0, i).trim(), cue: line.slice(i + 1).trim() };
  }
  function headerHasDuration(header) {
    var h = String(header || '').replace(/[.]+$/g, '').trim();
    if (!h) return false;
    var split = stripTrailingParen(h);
    if (takeRounds(split.main, split.paren)) return true;
    if (parseSimple(split.main)) return true;
    var parenDur = split.paren ? parseDurationToken(split.paren) : null;
    var parenName = cleanName(split.main);
    return !!(parenDur && parenName && nameOk(parenName));
  }
  function splitDashCue(line) {
    var start = 0;
    var idx;
    while ((idx = line.indexOf(' - ', start)) !== -1) {
      var left = line.slice(0, idx).trim();
      var right = line.slice(idx + 3).trim();
      if (right && headerHasDuration(left)) return { header: left, cue: right };
      start = idx + 3;
    }
    return null;
  }
  function stripTrailingParen(s) {
    var m = s.match(/^(.*\S)\s*\(([^()]*)\)\s*$/);
    if (!m) return { main: s.trim(), paren: '' };
    return { main: m[1].trim(), paren: m[2].trim() };
  }
  function cleanName(name) {
    return String(name || '').replace(/[\s,;:-]+$/g, '').replace(/^\s*[-]\s*/, '').replace(/^["']+|["']+$/g, '').replace(/\s+for$/i, '').trim();
  }
  function nameOk(name) {
    var n = String(name || '').trim();
    if (!n) return false;
    if (/[.!?]/.test(n)) return false;
    if (n.length > 48) return false;
    if (n.split(/\s+/).length > 6) return false;
    return true;
  }
  function parseRounds(header) {
    var re = new RegExp(
      '^(.*?)(?:[,\\-]\\s*|\\s+)?(\\d+)\\s+rounds?(?:\\s+of)?\\s+' + DUR_SRC +
      '\\s+(?:on|work)(?:\\s*(?:/|,|and)\\s*|\\s+)' + OFF_SRC + '\\s+(?:off|rest)\\s*$',
      'i'
    );
    var m = header.match(re);
    if (!m) return null;
    var name = cleanName(m[1]);
    var n = parseInt(m[2], 10);
    var onSec = parseDurationToken(m[3]);
    var offSec = parseOffDuration(m[4]);
    if (!(n > 0) || n > 300 || !(onSec > 0) || offSec == null) return null;
    if (name && !nameOk(name)) return null;
    if (n * (onSec + offSec) > MAX_BLOCK_S) return null;
    return { name: name || 'Work', rounds: n, onSec: onSec, offSec: offSec };
  }
  function parseRepeat(header) {
    var re = new RegExp(
      '^(.*?)(?:[,\\-]\\s*|\\s+)?(\\d+)\\s*[x×]\\s*' + DUR_SRC +
      '\\s*(?:on|work)?\\s*(?:/|,|and)\\s*' + OFF_SRC + '\\s*(?:off|rest)?\\s*$',
      'i'
    );
    var m = header.match(re);
    if (!m) return null;
    var name = cleanName(m[1]);
    var n = parseInt(m[2], 10);
    var onSec = parseDurationToken(m[3]);
    var offSec = parseOffDuration(m[4]);
    if (!(n > 0) || n > 300 || !(onSec > 0) || offSec == null) return null;
    if (name && !nameOk(name)) return null;
    if (n * (onSec + offSec) > MAX_BLOCK_S) return null;
    return { name: name || 'Work', rounds: n, onSec: onSec, offSec: offSec };
  }
  function parseOnOffFor(header) {
    var re = new RegExp(
      '^(.*?)(?:[,\\-]\\s*|\\s+)?' + DUR_SRC +
      '\\s*(?:on|work)(?:\\s*(?:/|,|and)\\s*|\\s+)' + OFF_SRC +
      '\\s*(?:off|rest)?\\s+for\\s+' + DUR_SRC + '\\s*$',
      'i'
    );
    var m = header.match(re);
    if (!m) return null;
    var name = cleanName(m[1]);
    var onSec = parseDurationToken(m[2]);
    var offSec = parseOffDuration(m[3]);
    var total = parseDurationToken(m[4]);
    if (!(onSec > 0) || offSec == null || !(total > 0)) return null;
    if (name && !nameOk(name)) return null;
    if (total > MAX_BLOCK_S) return null;
    return { name: name || 'Work', seconds: total, workSec: onSec, restSec: offSec };
  }
  function parseSimple(header) {
    var re = new RegExp('^(.*\\S)\\s+' + DUR_SRC + '\\s*$', 'i');
    var m = header.match(re);
    if (!m) return null;
    var name = cleanName(m[1]);
    var seconds = parseDurationToken(m[2]);
    if (!name || !nameOk(name) || !seconds) return null;
    if (seconds > MAX_BLOCK_S) return null;
    return { name: name, seconds: seconds };
  }
  function roundList(raw) {
    var text = String(raw || '').toLowerCase().replace(/\band\b/g, ',').replace(/\bto\b/g, '-');
    var bits = text.split(',');
    var nums = [];
    var i, bit, range, a, b, n, one, tmp;
    for (i = 0; i < bits.length; i++) {
      bit = bits[i];
      range = bit.match(/(\d+)\s*-\s*(\d+)/);
      if (range) {
        a = parseInt(range[1], 10);
        b = parseInt(range[2], 10);
        if (a > b) { tmp = a; a = b; b = tmp; }
        if (b - a > 40) continue;
        for (n = a; n <= b; n++) nums.push(n);
      } else {
        one = bit.match(/(\d+)/);
        if (one) nums.push(parseInt(one[1], 10));
      }
    }
    return nums;
  }
  function roundNotes(cue) {
    var notes = {};
    var re = /(?:^|[.]\s*)(?:in\s+)?rounds?\s+([0-9][0-9,\s\-toand]*)[,:]?\s*([^.]*)/gi;
    var m, nums, note, i;
    while ((m = re.exec(String(cue || '')))) {
      nums = roundList(m[1]);
      note = tidyCue(m[2]).replace(/^[,\s]+|[.\s]+$/g, '');
      if (!note) continue;
      for (i = 0; i < nums.length; i++) notes[nums[i]] = note;
    }
    return notes;
  }
  function findOnOffPattern(text) {
    var re = new RegExp(
      DUR_SRC + '\\s*(?:on|work)(?:\\s*(?:/|,|and)\\s*|\\s+)' + OFF_SRC + '\\s*(?:off|rest)?',
      'i'
    );
    var m = String(text || '').match(re);
    if (!m) return null;
    var onSec = parseDurationToken(m[1]);
    var offSec = parseOffDuration(m[2]);
    if (!(onSec > 0) || offSec == null) return null;
    return { match: m[0], onSec: onSec, offSec: offSec };
  }
  function findRestPattern(text) {
    for (var i = 0; i < REST_PATTERNS.length; i++) {
      var m = text.match(REST_PATTERNS[i]);
      if (m) return { match: m[0], restRaw: m[1], everyRaw: m[2] };
    }
    return null;
  }
  function expandOnOff(total, work, rest) {
    var out = [];
    var left = total;
    if (!(rest > 0)) {
      if (total > 0 && work > 0) out.push({ kind: 'work', seconds: total });
      return out;
    }
    var guard = 0;
    while (left > 0 && guard++ < 500) {
      var w = Math.min(work, left);
      if (!(w > 0)) break;
      out.push({ kind: 'work', seconds: w });
      left -= w;
      if (!(left > 0)) break;
      var r = Math.min(rest, left);
      if (!(r > 0)) break;
      out.push({ kind: 'rest', seconds: r });
      left -= r;
    }
    return out;
  }
  function clipSpeech(text, seconds) {
    var maxChars = Math.max(24, Math.floor((seconds || 1) * 14));
    if (!text || text.length <= maxChars) return text;
    var cut = text.slice(0, maxChars);
    var sp = cut.lastIndexOf(' ');
    if (sp > 20) cut = cut.slice(0, sp);
    return cut.replace(/[.,;:\s]+$/g, '') + '.';
  }
  function speakFor(step) {
    if (step.kind === 'rest') return 'Rest';
    var head = step.name;
    if (step.block && step.block !== step.name && step.name.indexOf(step.block) !== 0) head = step.block + '. ' + step.name;
    var text = step.cue ? head + '. ' + step.cue : head;
    return clipSpeech(text, step.seconds);
  }
  function makeStep(block, name, cue, seconds, kind) {
    var step = { block: block, name: name, cue: cue || '', seconds: seconds, kind: kind };
    step.speak = speakFor(step);
    return step;
  }
  function tidyCue(cue) {
    return String(cue || '').replace(/\s+/g, ' ').replace(/\s+([.])/g, '$1').replace(/(?:[.] ?){2,}/g, '. ').replace(/^[\s.,;:-]+/, '').trim();
  }
  function titleLabel(name) {
    var n = String(name || '').replace(/\s+/g, ' ').trim();
    if (!n) return '';
    return n.charAt(0).toUpperCase() + n.slice(1);
  }
  function parseSequencePiece(piece) {
    var re = new RegExp('^' + DUR_SRC + '\\s+(.+?)$', 'i');
    var m = String(piece || '').trim().match(re);
    if (!m) return null;
    var seconds = parseOffDuration(m[1]);
    var label = titleLabel(m[2]);
    if (seconds == null || !label || !nameOk(label)) return null;
    var restName = /^rest(?:ing)?$/i.test(label);
    if (!(seconds > 0) && !restName) return null;
    return { seconds: seconds, name: restName ? 'Rest' : label, kind: restName ? 'rest' : 'work' };
  }
  // "N rounds of 0:30 swings, 0:15 rest, 0:30 bench, 0:45 rest"
  function parseSequenceRounds(header) {
    var re = /^(.*?)(?:,\s*|\s+)(\d+)\s+rounds?(?:\s+of)?\s+(.+)$/i;
    var m = String(header || '').trim().match(re);
    if (!m) return null;
    var name = cleanName(m[1]);
    var n = parseInt(m[2], 10);
    if (!(n > 0) || n > 300) return null;
    if (name && !nameOk(name)) return null;
    var parts = m[3].split(/\s*(?:,|\/)\s*/);
    if (parts.length < 2) return null;
    var pieces = [];
    for (var i = 0; i < parts.length; i++) {
      var piece = parseSequencePiece(parts[i]);
      if (!piece) return null;
      pieces.push(piece);
    }
    if (pieces.length === 1) return null;
    var per = 0;
    for (var j = 0; j < pieces.length; j++) per += pieces[j].seconds;
    if (!(per > 0) || n * per > MAX_BLOCK_S) return null;
    return { name: name || 'Work', rounds: n, sequence: pieces };
  }
  function takeRounds(header, paren) {
    var rounds = parseRounds(header);
    if (!rounds) rounds = parseRepeat(header);
    if (!rounds) rounds = parseSequenceRounds(header);
    if (!rounds) return null;
    var noted = paren ? parseDurationToken(paren) : null;
    var per = rounds.sequence ? 0 : (rounds.onSec + rounds.offSec);
    if (rounds.sequence) {
      for (var i = 0; i < rounds.sequence.length; i++) per += rounds.sequence[i].seconds;
    }
    var sum = rounds.rounds * per;
    var warning = '';
    if (noted && Math.abs(noted - sum) > 1) warning = 'Adds up to ' + fmt(sum) + ', the note says ' + fmt(noted) + '.';
    var out = {
      name: rounds.name, rounds: rounds.rounds, warning: warning
    };
    if (rounds.sequence) out.sequence = rounds.sequence;
    else { out.onSec = rounds.onSec; out.offSec = rounds.offSec; }
    return out;
  }
  function parseWorkoutLine(raw) {
    var line = cleanLine(raw);
    if (!line) return null;
    var parts = splitHeaderCue(line);
    if (!parts.cue) {
      var dashed = splitDashCue(line);
      if (dashed) parts = dashed;
    }
    var header = parts.header.replace(/[.]+$/g, '').trim();
    var cue = parts.cue;
    if (!header) return null;
    var split = stripTrailingParen(header);
    var rounds = takeRounds(split.main, split.paren);
    if (!rounds && !split.paren) rounds = takeRounds(header, '');
    if (rounds) {
      rounds.cue = tidyCue(cue);
      return rounds;
    }
    var timed = parseOnOffFor(split.main);
    if (!timed && !split.paren) timed = parseOnOffFor(header);
    if (timed) {
      timed.cue = tidyCue(cue);
      return timed;
    }
    if (/\d+\s+rounds?\b/i.test(header)) return null;
    var simple = parseSimple(split.main);
    var parenDur = split.paren ? parseDurationToken(split.paren) : null;
    var parenName = cleanName(split.main);
    if (!simple && parenDur && parenName && nameOk(parenName)) simple = { name: parenName, seconds: parenDur };
    if (!simple) return null;
    var restHit = findRestPattern(cue) || findRestPattern(header);
    var restSec = 0, everySec = 0;
    if (restHit) {
      restSec = parseDurationLoose(restHit.restRaw);
      everySec = parseDurationLoose(restHit.everyRaw);
      if (!restSec || !everySec) restHit = null;
    }
    if (restHit) {
      return {
        name: simple.name, cue: tidyCue(cue.replace(restHit.match, '')), seconds: simple.seconds,
        workSec: everySec, restSec: restSec
      };
    }
    var onOff = findOnOffPattern(cue);
    if (!onOff) onOff = findOnOffPattern(header);
    if (onOff) {
      var leftCue = cue.replace(onOff.match, '').replace(/^[\s.,;:-]+/, '');
      return {
        name: simple.name, cue: tidyCue(leftCue), seconds: simple.seconds,
        workSec: onOff.onSec, restSec: onOff.offSec
      };
    }
    return { name: simple.name, cue: tidyCue(cue), seconds: simple.seconds };
  }
  function expandParsed(parsed) {
    var steps = [];
    var i, j, seg, step, notes;
    if (parsed.sequence) {
      notes = roundNotes(parsed.cue);
      for (i = 1; i <= parsed.rounds; i++) {
        for (j = 0; j < parsed.sequence.length; j++) {
          seg = parsed.sequence[j];
          if (!(seg.seconds > 0)) continue;
          var label = seg.kind === 'rest' ? 'Rest' : seg.name;
          var stepName = label + ', round ' + i + ' of ' + parsed.rounds;
          var stepCue = seg.kind === 'rest' ? '' : (parsed.cue || '');
          step = makeStep(parsed.name, stepName, stepCue, seg.seconds, seg.kind);
          if (seg.kind === 'rest') step.speak = 'Rest';
          else if (notes[i]) step.speak = clipSpeech(seg.name + ', ' + notes[i], seg.seconds);
          else step.speak = clipSpeech(stepCue ? (seg.name + '. ' + stepCue) : seg.name, seg.seconds);
          steps.push(step);
        }
      }
    } else if (parsed.rounds) {
      notes = roundNotes(parsed.cue);
      for (i = 1; i <= parsed.rounds; i++) {
        step = makeStep(parsed.name, 'Round ' + i + ' of ' + parsed.rounds + ', work', parsed.cue, parsed.onSec, 'work');
        step.speak = notes[i] ? ('Round ' + i + ', ' + notes[i]) : ('Round ' + i);
        steps.push(step);
        if (parsed.offSec > 0) steps.push(makeStep(parsed.name, 'Rest', '', parsed.offSec, 'rest'));
      }
    } else if (parsed.workSec) {
      var segs = expandOnOff(parsed.seconds, parsed.workSec, parsed.restSec);
      for (j = 0; j < segs.length; j++) {
        seg = segs[j];
        if (seg.kind === 'rest') steps.push(makeStep(parsed.name, 'Rest', '', seg.seconds, 'rest'));
        else steps.push(makeStep(parsed.name, parsed.name, parsed.cue, seg.seconds, 'work'));
      }
    } else {
      steps.push(makeStep(parsed.name, parsed.name, parsed.cue, parsed.seconds, 'work'));
    }
    var seconds = 0;
    for (i = 0; i < steps.length; i++) seconds += steps[i].seconds;
    return { name: parsed.name, cue: parsed.cue, seconds: seconds, warning: parsed.warning || '', steps: steps };
  }
  function cleanedHeader(raw) {
    return cleanLine(raw).replace(/[.]+$/g, '').trim();
  }
  function hasSentencePunct(header) {
    return /[.!?]/.test(String(header || '').replace(/\d+\.\d+/g, ''));
  }
  function commaOrDashDuration(header) {
    var m = String(header || '').match(NAME_DUR_RE);
    if (!m) return false;
    var name = cleanName(m[1]);
    return !!(name && nameOk(name) && parseDurationToken(m[2]));
  }
  // A header we can see even in the middle of a sentence: "Name, 5 min",
  // "Name (5 min)", rounds, Nx, or on/off-for. Space-only "Name 5 min" is
  // included when it is already at a line start or right after .!? so a
  // collapsed paste still splits, without treating a duration inside a cue
  // ("20s on/10s off", "rest 10 seconds after each") as the next step.
  function strongStepHeader(header) {
    var split = stripTrailingParen(header);
    if (takeRounds(split.main, split.paren)) return true;
    if (!split.paren && takeRounds(header, '')) return true;
    if (parseOnOffFor(split.main)) return true;
    if (!split.paren && parseOnOffFor(header)) return true;
    if (split.paren && parseDurationToken(split.paren)) {
      var parenName = cleanName(split.main);
      if (parenName && nameOk(parenName)) return true;
    }
    return commaOrDashDuration(header);
  }
  function atWordStart(s, i) {
    if (i < 0 || i >= s.length) return false;
    var c = s.charAt(i);
    if (c === ' ' || c === '\t' || c === '\n') return false;
    if (i === 0) return true;
    return !/[A-Za-z0-9]/.test(s.charAt(i - 1));
  }
  function isAtLineStart(s, i) {
    var j = i;
    while (j > 0 && (s.charAt(j - 1) === ' ' || s.charAt(j - 1) === '\t')) j--;
    return j === 0 || s.charAt(j - 1) === '\n';
  }
  function followsSentenceEnd(s, i) {
    var j = i - 1;
    while (j >= 0 && (s.charAt(j) === ' ' || s.charAt(j) === '\t')) j--;
    if (j < 0) return false;
    var c = s.charAt(j);
    return c === '.' || c === '!' || c === '?';
  }
  function acceptsStepHeader(raw, s, i) {
    var header = cleanedHeader(raw);
    if (!header || header.length > 120 || hasSentencePunct(header)) return false;
    if (strongStepHeader(header)) return true;
    if (!(followsSentenceEnd(s, i) || isAtLineStart(s, i))) return false;
    return headerHasDuration(header);
  }
  function findStepHeader(s, from) {
    for (var i = from; i < s.length; i++) {
      if (!atWordStart(s, i)) continue;
      var colon = indexOfCueColon(s, i);
      if (colon < 0) return null;
      var raw = s.slice(i, colon);
      if (raw.indexOf('\n') !== -1 || raw.length > 160) continue;
      if (acceptsStepHeader(raw, s, i)) return { start: i, colon: colon };
    }
    return null;
  }
  // Pasted chat messages sometimes lose line breaks, including the space after
  // a period ("worse.Rings, 3 min:"). Break before each step header so the
  // next line's duration is not parsed as part of this step's cue.
  function breakBeforeStepHeaders(s) {
    var cuts = [];
    var i = 0;
    var guard = 0;
    var found, next, n, at;
    while (i < s.length && guard++ < 400) {
      found = findStepHeader(s, i);
      if (!found || found.start < i || found.colon < found.start) break;
      if (!isAtLineStart(s, found.start)) cuts.push(found.start);
      next = found.colon + 1;
      if (next <= i) break;
      i = next;
    }
    for (n = cuts.length - 1; n >= 0; n--) {
      at = cuts[n];
      s = s.slice(0, at) + '\n' + s.slice(at);
    }
    return s;
  }
  function prepareWorkoutText(text) {
    var s = String(text || '').replace(/^\uFEFF/, '');
    s = s.replace(/\u2028/g, '\n').replace(/\u2029/g, '\n');
    s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    s = s.replace(/\u00A0/g, ' ');
    return breakBeforeStepHeaders(s);
  }
  function lineLooksAttempted(raw) {
    var line = cleanLine(raw);
    if (!line) return false;
    if (/\d+\s+rounds?\b/i.test(line)) return true;
    if (/\d+\s*[x×]\s*\d/i.test(line)) return true;
    var header = splitHeaderCue(line).header.replace(/[.]+$/g, '').trim();
    if (!header) return false;
    if (commaOrDashDuration(header)) return true;
    var split = stripTrailingParen(header);
    if (split.paren && (parseDurationToken(split.paren) || parseOffDuration(split.paren) === 0)) return true;
    if (parseSimple(split.main) || parseSimple(header)) return true;
    return false;
  }
  function skippedLine(lineNo, raw, reason) {
    return { error: true, line: lineNo, text: cleanLine(raw), reason: reason };
  }
  function parseWorkout(text) {
    var blocks = [], steps = [], errors = [];
    var lines = prepareWorkoutText(text).split('\n');
    for (var i = 0; i < lines.length; i++) {
      var rawLine = String(lines[i] || '');
      if (!rawLine.trim()) continue;
      if (blocks.length >= 200) {
        var cap = skippedLine(i + 1, rawLine, 'Too many lines. This one and the rest were left out.');
        errors.push(cap);
        blocks.push(cap);
        break;
      }
      var parsed = parseWorkoutLine(rawLine);
      if (!parsed || parsed.error) {
        if (lineLooksAttempted(rawLine)) {
          var missed = skippedLine(i + 1, rawLine, 'Could not read this line, so it was left out.');
          errors.push(missed);
          blocks.push(missed);
        }
        continue;
      }
      var block = expandParsed(parsed);
      if (!block.steps.length || !(block.seconds > 0)) {
        var empty = skippedLine(i + 1, rawLine, 'This line has no time, so it was left out.');
        errors.push(empty);
        blocks.push(empty);
        continue;
      }
      blocks.push(block);
      for (var s = 0; s < block.steps.length; s++) steps.push(block.steps[s]);
    }
    var total = 0;
    for (var t = 0; t < steps.length; t++) total += steps[t].seconds;
    return { ok: steps.length > 0, blocks: blocks, steps: steps, errors: errors, totalSeconds: total };
  }
  function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function workoutSummaryText(plan) {
    var n = plan.steps.length;
    var parts = [n + (n === 1 ? ' step' : ' steps'), fmt(plan.totalSeconds || 0)];
    if (plan.errors.length) {
      var k = plan.errors.length;
      parts.push(k + (k === 1 ? ' line needs a fix' : ' lines need a fix'));
    }
    return parts.join(' · ');
  }
  function renderBlock(b) {
    var box = document.createElement('div');
    box.className = 'wk-block' + (b.error ? ' bad' : '');
    if (b.error) {
      var why = document.createElement('div');
      why.className = 'why';
      why.textContent = 'Line ' + b.line + ': ' + b.reason;
      var raw = document.createElement('div');
      raw.className = 'wk-cue';
      raw.textContent = b.text;
      box.appendChild(why);
      box.appendChild(raw);
      return box;
    }
    var head = document.createElement('div');
    head.className = 'wk-head';
    var nm = document.createElement('span');
    nm.textContent = b.name;
    var tm = document.createElement('span');
    tm.className = 'tm';
    tm.textContent = fmt(b.seconds);
    head.appendChild(nm);
    head.appendChild(tm);
    box.appendChild(head);
    if (b.steps.length > 1) {
      var ul = document.createElement('ul');
      ul.className = 'wk-sub';
      b.steps.forEach(function (s) {
        var li = document.createElement('li');
        var a = document.createElement('span');
        a.textContent = s.name;
        var c = document.createElement('span');
        c.className = 'tm';
        c.textContent = fmt(s.seconds);
        li.appendChild(a);
        li.appendChild(c);
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    if (b.cue) {
      var cue = document.createElement('div');
      cue.className = 'wk-cue';
      cue.textContent = b.cue;
      box.appendChild(cue);
    }
    if (b.warning) {
      var w = document.createElement('div');
      w.className = 'wk-warn';
      w.textContent = b.warning;
      box.appendChild(w);
    }
    return box;
  }
  function renderWorkoutPreview() {
    if (!ui.workoutPreview || !ui.workoutText || !ui.workoutStart) return;
    clearNode(ui.workoutPreview);
    ui.workoutStart.hidden = false;
    ui.workoutStart.textContent = 'Start';
    var plan = workoutPlan;
    if (!plan.steps.length && !(plan.errors && plan.errors.length)) {
      ui.workoutPreview.hidden = true;
      ui.workoutStart.disabled = true;
      return;
    }
    ui.workoutPreview.hidden = false;
    ui.workoutStart.disabled = !plan.steps.length;
    var totalLine = document.createElement('p');
    totalLine.className = 'summary workout-total';
    totalLine.textContent = workoutSummaryText(plan);
    ui.workoutPreview.appendChild(totalLine);
    plan.blocks.forEach(function (b) { ui.workoutPreview.appendChild(renderBlock(b)); });
  }
  function onWorkoutInput() {
    workoutPlan = parseWorkout(ui.workoutText.value);
    renderWorkoutPreview();
  }

  function ensureSpeechPulse() {
    if (speechPulse || !window.speechSynthesis) return;
    speechPulse = setInterval(function () {
      try {
        if (window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.resume();
      } catch (e) { /* ignore */ }
    }, 5000);
  }
  function unlockSpeech() {
    if (!window.speechSynthesis) return;
    try { window.speechSynthesis.getVoices(); } catch (e) { /* ignore */ }
    try { window.speechSynthesis.resume(); } catch (e) { /* ignore */ }
    ensureSpeechPulse();
  }
  function stopSpeech() {
    activeUtterance = null;
    try {
      if (window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel();
    } catch (e) { /* ignore */ }
  }
  function speak(text) {
    var synth = window.speechSynthesis;
    if (!synth || !window.SpeechSynthesisUtterance || !text) return;
    var u;
    try { u = new SpeechSynthesisUtterance(text); } catch (e) { log({ type: 'speech-error', msg: String(e) }); return; }
    u.lang = 'en-US';
    u.rate = 1;
    var vol = Number(settings.volume);
    if (!isFinite(vol)) vol = 0.9;
    u.volume = Math.min(1, Math.max(0.5, vol));
    activeUtterance = u;
    ensureSpeechPulse();
    try { synth.resume(); } catch (e) { /* ignore */ }
    try {
      if (synth.speaking || synth.pending) {
        try { synth.cancel(); } catch (e) { /* ignore */ }
        setTimeout(function () {
          if (activeUtterance !== u) return;
          try { synth.resume(); synth.speak(u); } catch (err) { log({ type: 'speech-error', msg: String(err) }); }
        }, 60);
      } else {
        synth.speak(u);
      }
      log({ type: 'speak', text: text });
    } catch (err) {
      log({ type: 'speech-error', msg: String(err) });
    }
  }

  // ---------- session engine ----------
  var run = {
    state: 'idle', mode: 'intervals', workMs: 60000, restMs: 30000, totalMs: 900000, leadIn: false,
    startPerf: 0, pausedElapsed: 0, firedIdx: 0, schedIdx: 0, cues: [], steps: [], announcedStep: -1,
    lastTickPerf: 0, lastTickWall: 0
  };
  function elapsedMs() { return run.state === 'running' ? now() - run.startPerf : run.pausedElapsed; }

  function cueFromIndex(i) {
    var w = run.workMs, r = run.restMs, round = w + r;
    var pair = Math.floor(i / 2);
    if (i % 2 === 0) return { t: pair * round + w, kind: 'chime', phase: 'work' };
    return { t: (pair + 1) * round, kind: 'chime', phase: 'rest' };
  }
  function buildCues() {
    run.cues = [];
    if (!isFinite(run.totalMs)) return;
    var w = run.workMs, r = run.restMs, round = w + r, T = run.totalMs;
    if (!(w > 0) || !(r > 0) || !(round > 0)) {
      run.cues.push({ t: T, kind: 'end', phase: 'end' });
      return;
    }
    var t = 0, guard = 0;
    while (t + w < T && guard++ < 100000) {
      run.cues.push({ t: t + w, kind: 'chime', phase: 'work' });
      if (t + round >= T) break;
      run.cues.push({ t: t + round, kind: 'chime', phase: 'rest' });
      t += round;
    }
    run.cues.push({ t: T, kind: 'end', phase: 'end' });
  }
  function extendCues(untilMs) {
    if (isFinite(run.totalMs)) return;
    var guard = 0;
    while (guard++ < 8000) {
      var cue = cueFromIndex(run.cues.length);
      if (cue.t > untilMs) break;
      run.cues.push(cue);
    }
  }

  function scheduleAhead() {
    if (!ctx || run.state !== 'running') return;
    var el = elapsedMs(), horizon = el + LOOKAHEAD_MS;
    extendCues(horizon);
    var tnow = ctx.currentTime;
    function at(tMs) {
      var a = audioTimeFor(tMs);
      if (a < tnow - 0.25) return null;
      return Math.max(a, tnow + 0.005);
    }
    function leadIns(tMs, prev) {
      if (!run.leadIn) return;
      for (var b = 3; b >= 1; b--) {
        var tb = tMs - b * 1000;
        if (tb <= prev + 150 || tb < el - 50) continue;
        var ab = at(tb);
        if (ab !== null) { playBeep(ab); log({ type: 'sched-beep', t: tb, audio: +ab.toFixed(3) }); }
      }
    }
    while (run.schedIdx < run.cues.length) {
      var cue = run.cues[run.schedIdx];
      if (cue.t > horizon) break;
      var idx = run.schedIdx;
      run.schedIdx++;
      if (cue.t < el - 250) continue;
      var prev = idx > 0 ? run.cues[idx - 1].t : 0;
      var silent = cue.kind === 'warn' || cue.noChime;
      if (!silent) leadIns(cue.t, prev);
      var a = at(cue.t);
      if (a === null) continue;
      if (cue.kind === 'end') {
        playEnd(a);
        log({ type: 'sched-end', t: cue.t, audio: +a.toFixed(3) });
      } else if (!silent) {
        playChime(a);
        log({ type: 'sched-chime', k: idx + 1, t: cue.t, phase: cue.phase, audio: +a.toFixed(3) });
      }
    }
  }
  function rewindSched(el) {
    extendCues(el + LOOKAHEAD_MS);
    run.schedIdx = 0;
    while (run.schedIdx < run.cues.length && run.cues[run.schedIdx].t < el - 250) run.schedIdx++;
  }
  function resync() {
    if (run.state !== 'running' || !ctx) return;
    cancelSounds(true);
    rewindSched(elapsedMs());
    scheduleAhead();
    log({ type: 'resync' });
  }

  function phaseAt(el) {
    var w = run.workMs, r = run.restMs, round = w + r;
    var T = run.totalMs;
    var capped = isFinite(T) ? Math.min(Math.max(0, el), T) : Math.max(0, el);
    var idx = round > 0 ? Math.floor(capped / round) : 0;
    var into = round > 0 ? capped - idx * round : 0;
    var inWork = into < w || !(r > 0);
    var segStart = inWork ? idx * round : idx * round + w;
    var phaseEnd = inWork ? idx * round + w : idx * round + round;
    if (isFinite(T) && phaseEnd > T) phaseEnd = T;
    var n = idx + 1;
    var M = (isFinite(T) && round > 0) ? Math.max(1, Math.round(T / round)) : Infinity;
    if (isFinite(M) && n > M) n = M;
    return { inWork: inWork, segStart: segStart, phaseEnd: phaseEnd, roundNum: n, rounds: M };
  }

  function startSession() {
    var W = settings.work, R = settings.rest;
    var T = settings.open ? Infinity : settings.total;
    if (!(W >= MIN_INTERVAL_S && R >= MIN_INTERVAL_S)) return;
    if (!settings.open && !(T >= W + R && T % (W + R) === 0)) return;
    unlockAudioFromGesture();
    run.mode = 'intervals';
    run.steps = [];
    run.announcedStep = -1;
    run.workMs = W * 1000;
    run.restMs = R * 1000;
    run.totalMs = isFinite(T) ? T * 1000 : Infinity;
    run.leadIn = settings.leadIn;
    run.cues = [];
    buildCues();
    run.firedIdx = 0;
    run.schedIdx = 0;
    run.pausedElapsed = 0;
    run.startPerf = now() + 60;
    run.lastTickPerf = now();
    run.lastTickWall = Date.now();
    run.state = 'running';
    cancelSounds(false);
    if (ctx) playStartCue(ctx.currentTime + 0.03);
    scheduleAhead();
    log({ type: 'start', workMs: run.workMs, restMs: run.restMs, totalMs: isFinite(run.totalMs) ? run.totalMs : null });
    showRun();
    requestWakeLock();
    updateMediaSession();
    loop();
  }
  function pauseSession() {
    if (run.state !== 'running') return;
    run.pausedElapsed = elapsedMs();
    run.state = 'paused';
    cancelSounds(false);
    stopSpeech();
    log({ type: 'pause', elapsed: Math.round(run.pausedElapsed) });
    render(); updateMediaSession();
  }
  function resumeSession() {
    if (run.state !== 'paused') return;
    unlockAudioFromGesture();
    run.startPerf = now() - run.pausedElapsed;
    run.lastTickPerf = now(); run.lastTickWall = Date.now();
    run.state = 'running';
    rewindSched(run.pausedElapsed);
    scheduleAhead();
    log({ type: 'resume', elapsed: Math.round(run.pausedElapsed) });
    requestWakeLock();
    render(); updateMediaSession(); loop();
  }
  function stopSession() {
    if (run.state === 'idle') return;
    logCircuitSession(false);
    log({ type: 'stop', elapsed: Math.round(elapsedMs()) });
    run.state = 'idle';
    run.mode = 'intervals';
    cancelSounds(false);
    stopSpeech();
    stopKeepAlive();
    releaseWakeLock();
    clearMediaSession();
    showSetup();
  }
  function finishSession() {
    var workout = run.mode === 'workout';
    logCircuitSession(true);
    run.pausedElapsed = run.totalMs;
    run.state = 'done';
    log({ type: 'end', elapsed: Math.round(run.totalMs) });
    flash(true);
    if (workout) speak('Done');
    releaseWakeLock();
    setTimeout(function () { if (run.state === 'done' || run.state === 'idle') stopKeepAlive(); }, 7000);
    clearMediaSession();
    render();
  }

  function cueRank(kind) {
    if (kind === 'step') return 0;
    if (kind === 'warn') return 2;
    if (kind === 'end') return 3;
    return 1;
  }
  function buildWorkoutCues() {
    run.cues = [];
    var t = 0;
    for (var i = 0; i < run.steps.length; i++) {
      var dur = run.steps[i].seconds * 1000;
      run.cues.push({ t: t, kind: 'step', step: i, phase: run.steps[i].kind, noChime: i === 0 });
      var m = 60000;
      while (m < dur - 250) {
        run.cues.push({ t: t + m, kind: 'minute', step: i, phase: 'minute' });
        m += 60000;
      }
      if (dur >= 20000) {
        var warnAt = dur - 10000;
        if (warnAt >= 8000) run.cues.push({ t: t + warnAt, kind: 'warn', step: i, phase: 'warn' });
      }
      t += dur;
    }
    run.cues.push({ t: t, kind: 'end', phase: 'end' });
    run.cues.sort(function (a, b) {
      if (a.t !== b.t) return a.t - b.t;
      return cueRank(a.kind) - cueRank(b.kind);
    });
  }
  function workoutAt(el) {
    var steps = run.steps || [];
    var t = 0;
    var clamped = Math.max(0, el);
    for (var i = 0; i < steps.length; i++) {
      var dur = steps[i].seconds * 1000;
      if (clamped < t + dur || i === steps.length - 1) {
        return { index: i, stepStart: t, stepEnd: t + dur, step: steps[i] };
      }
      t += dur;
    }
    return { index: 0, stepStart: 0, stepEnd: 0, step: null };
  }
  function fireWorkoutCues(el) {
    var flashed = false;
    while (run.firedIdx < run.cues.length) {
      var cue = run.cues[run.firedIdx];
      if (!cue || cue.kind === 'end' || cue.t > el) break;
      run.firedIdx++;
      if (cue.kind === 'step') {
        cue.noChime = true;
        flashed = true;
        if (run.announcedStep !== cue.step) {
          run.announcedStep = cue.step;
          speak(run.steps[cue.step].speak);
        }
        log({ type: 'chime', k: cue.step + 1, expected: cue.t, elapsed: Math.round(el), missed: 0, phase: run.steps[cue.step].kind });
      } else if (cue.kind === 'minute') {
        flashed = true;
        log({ type: 'chime', k: cue.step + 1, expected: cue.t, elapsed: Math.round(el), missed: 0, phase: 'minute' });
      } else if (cue.kind === 'warn') {
        speak('10 seconds');
        log({ type: 'warn', t: cue.t, elapsed: Math.round(el), text: '10 seconds' });
      }
    }
    if (flashed) {
      flash(false);
      if (navigator.vibrate) { try { navigator.vibrate(200); } catch (e) {} }
      updateMediaSession();
    }
  }
  function copyWorkoutSteps(source) {
    var steps = [];
    var totalSec = 0;
    for (var i = 0; i < source.length; i++) {
      var src = source[i];
      if (!(src.seconds > 0)) continue;
      steps.push({ block: src.block, name: src.name, cue: src.cue, seconds: src.seconds, kind: src.kind, speak: src.speak });
      totalSec += src.seconds;
    }
    if (!(totalSec > 0)) return null;
    return { steps: steps, totalSec: totalSec };
  }
  function startWorkout(again) {
    var source = again ? run.steps : (workoutPlan && workoutPlan.steps);
    if (!source || !source.length) return;
    if (!again && (!workoutPlan || !workoutPlan.ok)) return;
    if (run.state === 'running' || run.state === 'paused') return;
    var copied = copyWorkoutSteps(source);
    if (!copied) return;
    unlockAudioFromGesture();
    run.mode = 'workout';
    run.steps = copied.steps;
    run.workMs = copied.steps[0].seconds * 1000;
    run.restMs = 0;
    run.totalMs = copied.totalSec * 1000;
    run.leadIn = !!settings.leadIn;
    run.announcedStep = 0;
    buildWorkoutCues();
    run.firedIdx = 0;
    run.schedIdx = 0;
    run.pausedElapsed = 0;
    run.startPerf = now() + 60;
    run.lastTickPerf = now();
    run.lastTickWall = Date.now();
    run.state = 'running';
    cancelSounds(false);
    if (ctx) playChime(ctx.currentTime + 0.03);
    speak(copied.steps[0].speak);
    scheduleAhead();
    log({ type: 'start-workout', steps: copied.steps.length, totalMs: run.totalMs });
    showRun();
    requestWakeLock();
    updateMediaSession();
    loop();
  }
  function consumeCuesThrough(t) {
    while (run.firedIdx < run.cues.length) {
      var cue = run.cues[run.firedIdx];
      if (!cue || cue.kind === 'end' || cue.t > t) break;
      if (cue.kind === 'step') cue.noChime = true;
      run.firedIdx++;
    }
  }
  function endWorkoutNow() {
    if (run.mode !== 'workout' || run.state === 'done' || run.state === 'idle') return;
    cancelSounds(false);
    ensureAudio();
    if (ctx) playEnd(ctx.currentTime + 0.03);
    run.pausedElapsed = run.totalMs;
    run.startPerf = now() - run.totalMs;
    finishSession();
  }
  function skipStep() {
    if (run.mode !== 'workout') return;
    if (run.state !== 'running' && run.state !== 'paused') return;
    var info = workoutAt(elapsedMs());
    if (!info.step) return;
    if (info.index >= run.steps.length - 1 || info.stepEnd >= run.totalMs - 1) {
      endWorkoutNow();
      return;
    }
    var nextStart = info.stepEnd;
    var nextIndex = info.index + 1;
    if (run.state === 'running') run.startPerf = now() - nextStart;
    else run.pausedElapsed = nextStart;
    cancelSounds(false);
    consumeCuesThrough(nextStart);
    run.announcedStep = nextIndex;
    ensureAudio();
    if (run.state === 'running') startKeepAlive();
    if (ctx) playChime(ctx.currentTime + 0.03);
    speak(run.steps[nextIndex].speak);
    if (run.state === 'running') {
      rewindSched(nextStart);
      scheduleAhead();
    }
    flash(false);
    if (navigator.vibrate) { try { navigator.vibrate(120); } catch (e) {} }
    log({ type: 'skip', step: nextIndex, elapsed: Math.round(nextStart) });
    render();
    updateMediaSession();
  }

  var rafId = 0, timerId = 0;
  function loop() {
    cancelAnimationFrame(rafId);
    if (!timerId) timerId = setInterval(tick, 200);
    (function f() { tick(); if (run.state === 'running') rafId = requestAnimationFrame(f); })();
  }
  function tick() {
    if (run.state !== 'running') { if (timerId) { clearInterval(timerId); timerId = 0; } return; }
    var p = now(), w = Date.now();
    var gap = (w - run.lastTickWall) - (p - run.lastTickPerf);
    if (gap > 1500) { run.startPerf -= gap; log({ type: 'sleep-gap', ms: Math.round(gap) }); resync(); }
    run.lastTickPerf = p; run.lastTickWall = w;

    var el = elapsedMs();
    extendCues(el + 1000);
    if (run.mode === 'workout') {
      fireWorkoutCues(el);
    } else {
      var newly = 0, lastT = 0, lastPhase = '';
      while (run.firedIdx < run.cues.length) {
        var cue = run.cues[run.firedIdx];
        if (!cue || cue.kind === 'end' || cue.t > el) break;
        lastT = cue.t; lastPhase = cue.phase;
        run.firedIdx++;
        newly++;
      }
      if (newly) {
        log({ type: 'chime', k: run.firedIdx, expected: lastT, elapsed: Math.round(el), missed: newly - 1, phase: lastPhase });
        flash(false);
        if (navigator.vibrate) { try { navigator.vibrate(200); } catch (e) {} }
        updateMediaSession();
      }
    }
    scheduleAhead();
    if (isFinite(run.totalMs) && el >= run.totalMs) { finishSession(); return; }
    if (Math.random() < 0.02) pruneEvents();
    render();
  }

  // ---------- wheel ----------
  function rangeChoices(current) {
    var vals = [], max = 15 * 60, s;
    if (TEST) {
      for (s = 1; s <= 90; s++) vals.push(s);
      for (s = 95; s <= max; s += 5) vals.push(s);
    } else {
      for (s = MIN_INTERVAL_S; s <= max; s += 5) vals.push(s);
    }
    current = current | 0;
    if (current >= 0 && current <= 180 * 60 && vals.indexOf(current) < 0) {
      vals.push(current);
      vals.sort(function (a, b) { return a - b; });
    }
    return vals;
  }
  function totalChoices() {
    var round = Math.max(1, (settings.work | 0) + (settings.rest | 0));
    var limit = Math.max(WHEEL_MAX, settings.total || 0, round);
    var vals = [];
    for (var t = round; t <= limit + 0.001 && vals.length < 2000; t += round) vals.push(Math.round(t));
    if (!vals.length) vals.push(round);
    var cur = Math.round(settings.total);
    if (cur > 0 && vals.indexOf(cur) < 0) {
      vals.push(cur);
      vals.sort(function (a, b) { return a - b; });
    }
    return vals;
  }

  function sizePads(col) {
    var h = Math.max(0, (col.clientHeight - ITEM) / 2);
    var pads = col.querySelectorAll('.w-pad');
    for (var i = 0; i < pads.length; i++) pads[i].style.height = h + 'px';
  }
  function markItem(col, el) {
    var items = col.querySelectorAll('.w-item');
    var idx = 0;
    for (var i = 0; i < items.length; i++) if (items[i] === el) idx = i;
    for (var j = 0; j < items.length; j++) {
      var d = Math.abs(j - idx);
      items[j].classList.toggle('sel', d === 0);
      items[j].classList.toggle('near', d === 1);
      items[j].setAttribute('aria-selected', d === 0 ? 'true' : 'false');
    }
  }
  function nearestItem(col) {
    var items = col.querySelectorAll('.w-item');
    if (!items.length) return null;
    var mid = col.scrollTop + col.clientHeight / 2;
    var best = items[0], bestD = Infinity;
    for (var i = 0; i < items.length; i++) {
      var c = items[i].offsetTop + items[i].offsetHeight / 2;
      var d = Math.abs(c - mid);
      if (d < bestD) { bestD = d; best = items[i]; }
    }
    return best;
  }
  function layoutColumn(col, values, selectedSec, formatFn) {
    var sig = values.join(',') + '|' + (formatFn ? formatFn(values[0] || 0) : '');
    if (col._sig !== sig) {
      col._sig = sig;
      var html = '<div class="w-pad"></div>';
      for (var i = 0; i < values.length; i++) {
        html += '<div class="w-item" role="option" data-sec="' + values[i] + '">' + (formatFn ? formatFn(values[i]) : fmtWheel(values[i])) + '</div>';
      }
      html += '<div class="w-pad"></div>';
      col._prog = (col._prog || 0) + 1;
      col.innerHTML = html;
      setTimeout(function () { col._prog = Math.max(0, col._prog - 1); }, 60);
    }
    sizePads(col);
    var el = col.querySelector('.w-item[data-sec="' + (selectedSec | 0) + '"]') || col.querySelector('.w-item');
    if (!el || !col.clientHeight) return;
    var top = el.offsetTop - (col.clientHeight - el.offsetHeight) / 2;
    if (Math.abs(col.scrollTop - top) > 1) {
      col._prog = (col._prog || 0) + 1;
      col.scrollTop = top;
      setTimeout(function () { col._prog = Math.max(0, col._prog - 1); }, 60);
    }
    markItem(col, el);
  }

  function momentum(col, v) {
    var id = (col._mom = (col._mom || 0) + 1);
    var prev = now();
    function frame(t) {
      if (col._mom !== id) return;
      var dt = Math.min(34, t - prev);
      prev = t;
      v *= Math.pow(0.94, dt / 16);
      if (Math.abs(v) < 0.03) { settleColumn(col); return; }
      var max = Math.max(0, col.scrollHeight - col.clientHeight);
      var next = col.scrollTop + v * dt;
      if (next <= 0 || next >= max) {
        col.scrollTop = Math.max(0, Math.min(max, next));
        settleColumn(col);
        return;
      }
      col.scrollTop = next;
      col._raf = requestAnimationFrame(frame);
    }
    col._raf = requestAnimationFrame(frame);
  }
  function settleColumn(col) {
    var el = nearestItem(col);
    if (!el) return;
    var top = el.offsetTop - (col.clientHeight - el.offsetHeight) / 2;
    var reduce = false;
    try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { reduce = false; }
    col._prog = (col._prog || 0) + 1;
    if (Math.abs(col.scrollTop - top) > 1) col.scrollTo({ top: top, behavior: reduce ? 'auto' : 'smooth' });
    setTimeout(function () { col._prog = Math.max(0, (col._prog || 1) - 1); }, 260);
    commitColumn(col, Number(el.dataset.sec));
  }
  function commitColumn(col, sec) {
    if (col.dataset.col === 'work') setWork(sec, { wheel: true });
    else setTotal(sec, { touched: true });
  }
  function stepColumn(col, dir) {
    var items = col.querySelectorAll('.w-item');
    var el = nearestItem(col);
    var idx = 0;
    for (var i = 0; i < items.length; i++) if (items[i] === el) idx = i;
    var n = Math.max(0, Math.min(items.length - 1, idx + dir));
    commitColumn(col, Number(items[n].dataset.sec));
  }
  function bindWheel(col) {
    var drag = null;
    col._prog = 0;
    col.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      col._mom = (col._mom || 0) + 1;
      if (col._raf) cancelAnimationFrame(col._raf);
      drag = { id: e.pointerId, y: e.clientY, scroll: col.scrollTop, lastY: e.clientY, lastT: now(), vel: 0, moved: false };
      try { col.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    col.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var t = now();
      var dy = e.clientY - drag.lastY;
      var dt = Math.max(8, t - drag.lastT);
      drag.vel = dy / dt;
      drag.lastY = e.clientY;
      drag.lastT = t;
      if (Math.abs(e.clientY - drag.y) > 6) drag.moved = true;
      col.scrollTop = drag.scroll - (e.clientY - drag.y);
      if (drag.moved && e.cancelable) e.preventDefault();
    });
    function endDrag(e) {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      var moved = drag.moved;
      var vel = drag.vel;
      drag = null;
      if (!moved) return;
      col._suppressClick = true;
      momentum(col, -vel);
    }
    col.addEventListener('pointerup', endDrag);
    col.addEventListener('pointercancel', endDrag);
    col.addEventListener('wheel', function (e) {
      e.preventDefault();
      col._mom = (col._mom || 0) + 1;
      col.scrollTop += e.deltaY;
      clearTimeout(col._wheelT);
      col._wheelT = setTimeout(function () { settleColumn(col); }, 140);
    }, { passive: false });
    col.addEventListener('touchmove', function (e) { if (e.cancelable) e.preventDefault(); }, { passive: false });
    col.addEventListener('scroll', function () {
      if (col._prog) return;
      var el = nearestItem(col);
      if (el) markItem(col, el);
    }, { passive: true });
    col.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      stepColumn(col, e.key === 'ArrowDown' ? 1 : -1);
    });
    col.addEventListener('click', function (e) {
      if (col._suppressClick) { col._suppressClick = false; return; }
      var item = e.target.closest ? e.target.closest('.w-item') : null;
      if (!item || !col.contains(item)) return;
      commitColumn(col, Number(item.dataset.sec));
    });
  }

  // ---------- settings mutations ----------
  function setWork(sec, opts) {
    opts = opts || {};
    sec = Math.max(0, sec | 0);
    if (workChoices().indexOf(sec) < 0) return;
    settings.work = sec;
    settings.rest = CIRCUIT_REST_S;
    settings.ciMin = Math.floor(sec / 60);
    settings.ciSec = sec % 60;
    save();
    renderSetup();
  }
  function setRest(sec) {
    settings.rest = CIRCUIT_REST_S;
    save();
    renderSetup();
  }
  function setTotal(sec, opts) {
    opts = opts || {};
    var next = sec | 0;
    if (totalChoicesList().indexOf(next) < 0) return;
    settings.open = false;
    if (opts.touched !== false) settings.totalTouched = true;
    settings.total = next;
    settings.rest = CIRCUIT_REST_S;
    settings.csMin = clampInt(Math.round(next / 60) || 1, 1, 600, 15);
    circuitMinutes = settings.csMin;
    circuitTotalSec = next;
    save();
    renderSetup();
  }

  // ---------- UI ----------
  var ui = {};
  var lastText = {};
  function setText(el, key, txt) { if (lastText[key] !== txt) { el.textContent = txt; lastText[key] = txt; } }
  function setNext(text) {
    if (!ui.next) return;
    ui.next.hidden = !text;
    setText(ui.next, 'next', text || '');
  }
  function setWidth(el, key, pct) { var v = pct.toFixed(1) + '%'; if (lastText[key] !== v) { el.style.width = v; lastText[key] = v; } }

  function buildButtons(container, items, key, extra) {
    container.innerHTML = '';
    items.concat(extra).forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn opt' + (it.cls ? ' ' + it.cls : '');
      b.dataset.v = it.v;
      b.innerHTML = it.label;
      b.addEventListener('click', function () {
        if (key === 'interval') {
          if (it.v === 'custom') {
            setWork(settings.ciMin * 60 + settings.ciSec, { forceCustom: true });
            setTimeout(function () { ui.ciMin.focus(); if (ui.ciMin.select) ui.ciMin.select(); }, 30);
          } else {
            setWork(Number(it.v), { forceCustom: false });
          }
        } else if (it.v === 'open') {
          settings.open = true;
          settings.forceSessionCustom = false;
          save();
          renderSetup();
        } else if (it.v === 'custom') {
          setTotal(settings.csMin * 60, { touched: true, forceSessionCustom: true });
          setTimeout(function () { ui.csMin.focus(); if (ui.csMin.select) ui.csMin.select(); }, 30);
        } else {
          setTotal(Number(it.v), { touched: true, forceSessionCustom: false });
        }
      });
      container.appendChild(b);
    });
  }

  function renderWheels() {
    if (ui.setup.hidden) return;
    layoutColumn(ui.totalCol, totalChoicesList(), settings.total, fmtTotalDial);
    layoutColumn(ui.workCol, workChoices(), settings.work, fmtWorkDial);
  }

  function renderSetup() {
    settings.rest = CIRCUIT_REST_S;
    renderWheels();
  }

  function showSetup() {
    cancelAnimationFrame(rafId);
    ui.run.hidden = true;
    ui.setup.hidden = false;
    document.title = 'Interval Chime';
    renderSetup();
    window.scrollTo(0, 0);
    requestAnimationFrame(renderWheels);
  }
  function showRun() {
    ui.setup.hidden = true;
    ui.run.hidden = false;
    ui.stop.classList.remove('confirm');
    ui.stop.textContent = 'Stop';
    if (ui.controls) ui.controls.hidden = false;
    if (ui.doneControls) ui.doneControls.hidden = true;
    lastText = {};
    window.scrollTo(0, 0);
    render();
  }

  function isRestStep(step) {
    if (!step) return false;
    if (step.kind === 'rest') return true;
    return /^rest\b/i.test(String(step.name || '').trim());
  }
  function workoutKind(el) {
    var info = workoutAt(el);
    return info.step && isRestStep(info.step) ? 'rest' : 'work';
  }
  function roundBits(step) {
    var m = String(step && step.name || '').match(/round\s+(\d+)\s+of\s+(\d+)/i);
    return m ? { n: m[1], of: m[2] } : null;
  }
  function exerciseName(step) {
    if (!step) return '';
    var bits = roundBits(step);
    if (bits) {
      var stripped = String(step.name || '')
        .replace(/\bround\s+\d+\s+of\s+\d+\b/ig, ' ')
        .replace(/[,\s]+/g, ' ')
        .trim();
      if (stripped && !/^(work|rest)$/i.test(stripped)) return stripped;
      if (step.block) return step.block;
    }
    if (step.block && step.block !== step.name) return step.block;
    return step.name || '';
  }
  function workoutTitle(info) {
    var step = info.step;
    if (step && /interval\s+\d+\s+of\s+\d+/i.test(step.name || '')) return step.name;
    var bits = roundBits(step);
    if (isRestStep(step)) {
      if (!bits && info.index > 0) bits = roundBits(run.steps[info.index - 1]);
      return bits ? ('Rest, round ' + bits.n + ' of ' + bits.of) : 'Rest';
    }
    var exercise = exerciseName(step);
    if (bits) return exercise + ', round ' + bits.n + ' of ' + bits.of;
    return exercise || step.name;
  }
  // Display only. Every following step is named, including rests and the
  // exercise that comes after a rest (name, round, cue).
  function nextStepLine(step) {
    if (!step) return '';
    if (isRestStep(step)) {
      var restBits = roundBits(step);
      var restLine = step.seconds ? ('Next: Rest, ' + fmt(step.seconds)) : 'Next: Rest';
      if (restBits) restLine += ', round ' + restBits.n + ' of ' + restBits.of;
      return restLine;
    }
    var bits = roundBits(step);
    var parts = [];
    var exercise = exerciseName(step);
    if (exercise) parts.push(exercise);
    if (bits) parts.push('round ' + bits.n + ' of ' + bits.of);
    var line = 'Next: ' + parts.join(', ');
    var cue = String(step.cue || '').replace(/\s+/g, ' ').trim();
    if (cue) {
      if (!/[.!?]$/.test(line)) line += '.';
      line += ' ' + cue;
      if (!/[.!?]$/.test(cue)) line += '.';
    }
    return line.replace(/\s+/g, ' ').trim();
  }
  function renderWorkout(el, done) {
    ui.run.classList.toggle('paused', run.state === 'paused');
    ui.run.classList.toggle('done', done);
    ui.run.classList.toggle('phase-work', !done && workoutKind(el) !== 'rest');
    ui.run.classList.toggle('phase-rest', !done && workoutKind(el) === 'rest');
    if (done && ui.controls) ui.controls.hidden = true;
    ui.doneControls.hidden = !done;
    if (done) {
      if (ui.phase) setText(ui.phase, 'phase', 'DONE');
      setText(ui.interval, 'int', 'Workout complete');
      if (ui.coach) setText(ui.coach, 'coach', 'Mission complete');
      setText(ui.label, 'lbl', run.steps.length + (run.steps.length === 1 ? ' step' : ' steps'));
      setText(ui.every, 'every', fmt(run.totalMs / 1000));
      setText(ui.count, 'cnt', 'Done');
      setText(ui.elapsed, 'el', fmt(run.totalMs / 1000));
      setText(ui.remaining, 'rem', '0:00');
      setWidth(ui.ibar, 'ib', 100);
      setWidth(ui.tbar, 'tb', 100);
      ui.tbarWrap.hidden = false;
      setNext('');
      document.title = 'Done · Interval Chime';
      return;
    }
    var info = workoutAt(Math.min(el, Math.max(0, run.totalMs - 1)));
    var step = info.step;
    if (!step) return;
    var toNext = Math.max(0, info.stepEnd - el);
    var cdTxt = fmt(Math.ceil(toNext / 1000 - 1e-6));
    var sub = '';
    if (step.cue && step.block && step.block !== step.name) sub = step.block + ' · ' + step.cue;
    else if (step.cue) sub = step.cue;
    else if (step.block && step.block !== step.name) sub = step.block;
    setText(ui.count, 'cnt', cdTxt);
    setText(ui.elapsed, 'el', fmt(el / 1000));
    setText(ui.remaining, 'rem', fmt(Math.ceil(Math.max(0, run.totalMs - el) / 1000 - 1e-6)));
    var segLen = info.stepEnd - info.stepStart;
    setWidth(ui.ibar, 'ib', segLen > 0 ? Math.min(100, Math.max(0, (el - info.stepStart) / segLen * 100)) : 0);
    ui.tbarWrap.hidden = false;
    setWidth(ui.tbar, 'tb', run.totalMs > 0 ? Math.min(100, el / run.totalMs * 100) : 0);
    setText(ui.pause, 'pause', run.state === 'paused' ? 'Resume' : 'Pause');
    var nxt = run.steps[info.index + 1];
    var restPhase = isRestStep(step);
    var phaseLabel = restPhase ? 'REST · RECUPERATE' : 'PUSH';
    var intervalLabel = 'Interval ' + (info.index + 1) + ' of ' + run.steps.length;
    var coach = restPhase ? REST_CUE : pushQuote(info.index);
    if (ui.phase) setText(ui.phase, 'phase', phaseLabel);
    setText(ui.interval, 'int', intervalLabel);
    if (ui.coach) setText(ui.coach, 'coach', coach);
    setText(ui.label, 'lbl', restPhase ? 'Rest' : 'Work');
    setText(ui.every, 'every', sub);
    setNext(nextStepLine(nxt));
    document.title = cdTxt + ' · ' + phaseLabel;
  }
  function pushQuote(stepIndex) {
    var n = 0, i;
    for (i = 0; i <= stepIndex && i < run.steps.length; i++) {
      if (!isRestStep(run.steps[i])) n++;
    }
    return PUSH_QUOTES[Math.max(0, n - 1) % PUSH_QUOTES.length];
  }
  function render() {
    if (ui.run.hidden) return;
    var el = Math.max(0, elapsedMs());
    var done = run.state === 'done';
    var isWorkout = run.mode === 'workout';
    ui.run.classList.toggle('workout', isWorkout);
    if (isWorkout) { renderWorkout(el, done); return; }
    var info = phaseAt(done ? run.totalMs : el);
    ui.run.classList.toggle('paused', run.state === 'paused');
    ui.run.classList.toggle('done', done);
    ui.run.classList.toggle('phase-work', !done && info.inWork);
    ui.run.classList.toggle('phase-rest', !done && !info.inWork);
    if (done && ui.controls) ui.controls.hidden = true;
    ui.doneControls.hidden = !done;
    var pair = fmt(run.workMs / 1000) + ' · ' + fmt(run.restMs / 1000);
    setText(ui.every, 'every', pair);
    if (done) {
      var roundsDone = isFinite(info.rounds) ? info.rounds : info.roundNum;
      setText(ui.interval, 'int', 'Session complete');
      setText(ui.label, 'lbl', roundsDone + ' round' + (roundsDone === 1 ? '' : 's'));
      setText(ui.count, 'cnt', 'Done');
      setText(ui.elapsed, 'el', fmt(run.totalMs / 1000));
      setText(ui.remaining, 'rem', '0:00');
      setWidth(ui.ibar, 'ib', 100);
      setWidth(ui.tbar, 'tb', 100);
      setNext('');
      document.title = 'Done · Interval Chime';
      return;
    }
    var roundPart = isFinite(info.rounds) ? (info.roundNum + ' of ' + info.rounds) : String(info.roundNum);
    var phaseName = info.inWork ? 'Work' : 'Rest';
    var toNext = Math.max(0, info.phaseEnd - el);
    var cdTxt = fmt(Math.ceil(toNext / 1000 - 1e-6));
    setText(ui.interval, 'int', phaseName + ', round ' + roundPart);
    setText(ui.label, 'lbl', phaseName);
    setText(ui.count, 'cnt', cdTxt);
    setText(ui.elapsed, 'el', fmt(el / 1000));
    setText(ui.remaining, 'rem', isFinite(run.totalMs) ? fmt(Math.ceil((run.totalMs - el) / 1000 - 1e-6)) : '∞');
    var segLen = info.phaseEnd - info.segStart;
    setWidth(ui.ibar, 'ib', segLen > 0 ? Math.min(100, (el - info.segStart) / segLen * 100) : 0);
    ui.tbarWrap.hidden = !isFinite(run.totalMs);
    if (isFinite(run.totalMs)) setWidth(ui.tbar, 'tb', Math.min(100, el / run.totalMs * 100));
    setText(ui.pause, 'pause', run.state === 'paused' ? 'Resume' : 'Pause');
    var lastPhase = isFinite(run.totalMs) && info.phaseEnd >= run.totalMs - 1;
    var nxtRound = info.roundNum + (info.inWork ? 0 : 1);
    if (info.inWork) setNext('Next: Rest, ' + fmt(run.restMs / 1000));
    else if (!lastPhase && isFinite(info.rounds)) setNext('Next: Work, ' + fmt(run.workMs / 1000) + ', round ' + nxtRound + ' of ' + info.rounds);
    else if (!lastPhase) setNext('Next: Work, ' + fmt(run.workMs / 1000) + ', round ' + nxtRound);
    else setNext('');
    document.title = cdTxt + ' · ' + (info.inWork ? 'Work' : 'Rest');
  }

  var flashTimer = 0;
  function flash(end) {
    ui.flash.classList.toggle('end', !!end);
    ui.flash.classList.add('on');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { ui.flash.classList.remove('on'); }, 120);
  }

  var wakeLock = null;
  function setWake(txt) { ui.wake.textContent = 'Screen: ' + txt; }
  function requestWakeLock() {
    if (!('wakeLock' in navigator)) { setWake('auto-lock may turn it off (Wake Lock not supported)'); return; }
    if (wakeLock || document.visibilityState !== 'visible') return;
    navigator.wakeLock.request('screen').then(function (wl) {
      wakeLock = wl; setWake('kept awake ✓'); log({ type: 'wakelock', on: true });
      wl.addEventListener('release', function () {
        wakeLock = null; log({ type: 'wakelock', on: false });
        if (run.state === 'running' || run.state === 'paused') setWake('may sleep (will re-lock when visible)');
      });
    }).catch(function (e) { setWake('could not keep awake (' + (e && e.name || 'error') + ')'); log({ type: 'wakelock-error', msg: String(e) }); });
  }
  function releaseWakeLock() { if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; } }

  document.addEventListener('visibilitychange', function () {
    log({ type: 'visibility', state: document.visibilityState });
    if (document.visibilityState === 'visible') {
      if (run.state === 'running' || run.state === 'paused') {
        requestWakeLock();
        resumeAudioGraph();
      }
      if (run.state === 'running') { tick(); resync(); loop(); }
      checkAudioBanner();
    }
  });

  function onCtxState() {
    log({ type: 'ctx-state', state: ctx.state });
    if (ctx.state === 'interrupted' || ctx.state === 'suspended') {
      if (run.state === 'running' || run.state === 'paused') resumeAudioGraph();
    }
    if (ctx.state === 'running') resync();
    checkAudioBanner();
  }
  function checkAudioBanner() { /* The Start tap unlocks audio. There is no second tap. */ }

  function updateMediaSession() {
    if (!('mediaSession' in navigator) || !settings.override) return;
    try {
      var title, artist;
      if (run.mode === 'workout' && run.steps && run.steps.length) {
        var w = workoutAt(elapsedMs());
        title = w.step ? w.step.name : 'Workout';
        artist = (w.step && (w.step.cue || w.step.block)) || 'Interval Chime';
        if (artist.length > 120) artist = artist.slice(0, 117) + '...';
      } else {
        var info = phaseAt(elapsedMs());
        title = info.inWork ? 'Work' : 'Rest';
        artist = 'Round ' + info.roundNum + (isFinite(info.rounds) ? ' of ' + info.rounds : '') + ' · ' + fmt(run.workMs / 1000) + ' / ' + fmt(run.restMs / 1000);
      }
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title,
        artist: artist,
        artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }]
      });
      navigator.mediaSession.playbackState = run.state === 'running' ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', function () { resumeSession(); });
      navigator.mediaSession.setActionHandler('pause', function () { pauseSession(); });
      try {
        navigator.mediaSession.setActionHandler('nexttrack', run.mode === 'workout' ? function () { skipStep(); } : null);
      } catch (e2) { /* ignore */ }
    } catch (e) { /* ignore */ }
  }
  function clearMediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      navigator.mediaSession.setActionHandler('nexttrack', null);
    } catch (e) {}
  }

  function init() {
    ['setup', 'run', 'flash'].forEach(function (id) { ui[id] = $(id); });
    ui.workCol = $('col-work'); ui.totalCol = $('col-total');
    ui.start = $('btn-go');
    ui.phase = $('r-phase'); ui.coach = $('r-coach');
    ui.interval = $('r-interval'); ui.every = $('r-every'); ui.label = $('r-label'); ui.count = $('r-count');
    ui.next = $('r-next');
    ui.ibar = $('r-ibar'); ui.tbar = $('r-tbar'); ui.tbarWrap = $('r-tbar-wrap');
    ui.elapsed = $('r-elapsed'); ui.remaining = $('r-remaining');
    ui.pause = $('btn-pause'); ui.stop = $('btn-stop'); ui.controls = ui.pause.parentNode;
    ui.doneControls = $('done-controls'); ui.wake = $('r-wake');

    bindWheel(ui.workCol); bindWheel(ui.totalCol);
    ui.start.addEventListener('click', startCircuit);
    ui.pause.addEventListener('click', function () { run.state === 'paused' ? resumeSession() : pauseSession(); });
    var stopArm = 0;
    ui.stop.addEventListener('click', function () {
      if (ui.stop.classList.contains('confirm')) { clearTimeout(stopArm); ui.stop.classList.remove('confirm'); stopSession(); return; }
      ui.stop.classList.add('confirm'); ui.stop.textContent = 'Tap to stop';
      stopArm = setTimeout(function () { ui.stop.classList.remove('confirm'); ui.stop.textContent = 'Stop'; }, 3000);
    });
    $('btn-again').addEventListener('click', function () {
      run.state = 'idle';
      startCircuit();
    });
    $('btn-back').addEventListener('click', function () { run.state = 'done'; stopSession(); });

    window.addEventListener('resize', function () { if (!ui.setup.hidden) renderWheels(); });
    renderSetup();
    requestAnimationFrame(renderWheels);

    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      var hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        // The first claim (no previous worker) must not reload, or a fresh
        // visit loops. Replacing an installed worker does: the page that
        // painted under the old worker would otherwise keep running it.
        if (!hadController) { hadController = true; return; }
        if (window.__chimeReloading) return;
        window.__chimeReloading = true;
        location.reload();
      });
      navigator.serviceWorker.register('sw.js').then(function (reg) {
        log({ type: 'sw-registered', scope: reg.scope });
        function askSkip(worker) {
          if (worker && worker.state !== 'activated') {
            try { worker.postMessage({ type: 'skip-waiting' }); } catch (e) { /* ignore */ }
          }
        }
        if (reg.waiting) askSkip(reg.waiting);
        reg.addEventListener('updatefound', function () {
          var installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', function () {
            if (installing.state === 'installed') askSkip(installing);
          });
        });
      }).catch(function (e) { log({ type: 'sw-error', msg: String(e) }); });
    }
  }

  window.__chime = {
    log: testLog,
    state: function () {
      var el = elapsedMs();
      var info = run.mode === 'workout' ? null : phaseAt(el);
      var winfo = run.mode === 'workout' ? workoutAt(el) : null;
      return {
        state: run.state, elapsed: Math.round(el), firedIdx: run.firedIdx, schedIdx: run.schedIdx,
        workMs: run.workMs, restMs: run.restMs, totalMs: isFinite(run.totalMs) ? run.totalMs : null,
        phase: run.state === 'done' ? 'done' : (run.mode === 'workout'
          ? (winfo && winfo.step ? winfo.step.kind : 'work')
          : (info.inWork ? 'work' : 'rest')),
        mode: run.mode || 'intervals',
        stepIndex: winfo ? winfo.index : null,
        stepName: winfo && winfo.step ? winfo.step.name : null,
        stepCount: run.mode === 'workout' && run.steps ? run.steps.length : null,
        ctxState: ctx && ctx.state, ctxTime: ctx && ctx.currentTime, pendingEvents: events.length, wakeLock: !!wakeLock
      };
    },
    audio: function () {
      var sessionNow = '';
      try { sessionNow = (navigator.audioSession && navigator.audioSession.type) || ''; } catch (e) { sessionNow = ''; }
      return {
        sessionSet: lastSessionType,
        sessionNow: sessionNow,
        ctx: ctx ? ctx.state : '',
        htmlPlayedInGesture: htmlPlayedInGesture,
        htmlPlays: htmlPlayCount,
        chimeKinds: Object.keys(chimeEls),
        keepAlive: !!(keepAlive && keepAlive.src && !keepAlive.paused)
      };
    },
    resumeAudio: function () {
      resumeAudioGraph();
      return { htmlPlays: htmlPlayCount, sessionSet: lastSessionType, ctx: ctx ? ctx.state : '' };
    },
    settings: function () { return JSON.parse(JSON.stringify(settings)); },
    progress: function () {
      return { sessions: loadProgress(), line: progressionLine(circuitWorkSec()), workSec: circuitWorkSec(), restSec: CIRCUIT_REST_S, minutes: Math.round(settings.total / 60), totalSec: settings.total };
    },
    circuitPlan: function (workSec, totalSec) { return circuitPlan(workSec, totalSec); },
    parseWorkout: parseWorkout,
    workoutCues: function () {
      return (run.cues || []).map(function (c) {
        return { t: c.t, kind: c.kind, step: c.step == null ? null : c.step, noChime: !!c.noChime };
      });
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
