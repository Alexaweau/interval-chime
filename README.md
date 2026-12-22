# Interval Chime

<p align="center">
  <img src="promo/poster.png" alt="Interval Chime on an iPhone during a bag round, with the spoken cue Round 1" width="400">
</p>
<p align="center">
  <img src="promo/demo.gif" alt="A coach's workout is pasted in, Start is tapped, and the timer chimes through Rope, Rings, Bag, and Cool-down" width="400">
</p>

A tiny, dependency-free interval timer for workouts. It's an installable PWA (works offline, no tracking). The main screen is two independent dials and one GO button: total time (default 15 min) and work length (default 1 min). Rest is always 30 seconds.

Rounds are packed into the chosen total. Full work+rest cycles come first. Leftover seconds become one final work interval so the session ends on the exact total and never runs past it.

- A chime at the start of work, the start of rest, and the finish.
- The run screen shows PUSH or REST · RECUPERATE, the interval number, a coach line, and a large countdown. Pause and Stop stay at the bottom. Tap Stop twice to confirm.
- Timing is computed from `performance.now()` (with a wall-clock correction after device sleep). Chimes are pre-scheduled on the Web Audio clock up to 10 minutes ahead.
- Screen Wake Lock while running, re-acquired when the app becomes visible again.
- Settings are saved in localStorage.

## Files
`index.html`, `styles.css`, `app.js`, `sw.js`, `manifest.webmanifest`, `icons/` hold the whole app. No build step. `promo/` is a separate Stageshow page with its own build; the service worker does not cache it.
`tools/` has the icon generator, the headless test (`python3 tools/test_app.py http://127.0.0.1:8765/`) and the deploy script.
`?test=1` adds 2 s / 5 s work values and short totals so a session can be checked quickly. Test rest is 3 seconds.

## iPhone notes
- **Silent switch:** with "Ring with silent switch on" enabled (default), the Start tap sets `navigator.audioSession.type = 'playback'`
  (Safari 16.4+) and plays the chime through an HTML audio element as well as Web Audio. The ringer switch mutes Web Audio oscillators, but not `<audio>` playback. A silent loop keeps that media session alive, and the context is resumed if iOS marks it `interrupted`. Side effect: iOS treats the app like a music player, so it **pauses music or podcasts from other apps**. Turn the
  option off to mix with your music; chimes then follow the silent switch.
