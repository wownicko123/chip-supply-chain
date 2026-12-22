/* Background music, working the same way as on wownicko123.github.io and the Hire/Fire index.
   A playlist plays through and repeats. The music starts on the visitor's first
   click, tap or key press, because browsers only allow sound after that. The Sound
   button is always the visitor's own choice, and switching it off is remembered on
   this device. The bass drives the galaxies in the background.

   This page and the main site share an address, so they share two things in storage:
   the on/off choice, and a note of which open page is playing. Only one page plays at
   a time: when another starts, this one goes quiet. */
(() => {
  const btn = document.getElementById('soundBtn'), label = document.getElementById('soundLabel');
  if (!btn) return;
  const PLAYLIST = ['/layoff-index/audio/summit-shexpir-remix.mp3', '/layoff-index/audio/shexpir-id-4.mp3']   /* the same two tracks the Hire/Fire page plays, read from where they already sit on this address */
  , KEY = 'ng-sound', LIVE = 'ng-sound-playing', ME = Math.random().toString(36).slice(2), GESTURES = ['pointerup', 'touchend', 'click', 'keydown'];
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let queue = PLAYLIST.slice(), at = 0, audio = null, ctx = null, analyser = null, bins = null, on = false, level = 0, slow = 0, lastBeat = 0, fade = 0, chose = false;

  const setState = (pressed, text, title) => { btn.setAttribute('aria-pressed', String(pressed)); label.textContent = text; btn.title = title; };
  function start(refused) {
    const p = audio.play();
    if (p && p.catch) p.catch(e => { if (e && e.name === 'NotAllowedError') { on = false; setState(false, 'Sound off', 'Play background music'); if (refused) refused(); } });
  }
  function load(i) { at = i; audio.src = queue[at]; if (on) start(); }
  function missing() {                      // a track that is not there is dropped; with none left the button goes
    queue.splice(at, 1);
    if (!queue.length) { on = false; disarm(); btn.hidden = true; return; }
    load(at % queue.length);
  }
  function next() { if (queue.length === 1) { audio.currentTime = 0; start(); } else load((at + 1) % queue.length); }
  function fadeTo(target, done) {
    clearInterval(fade);
    fade = setInterval(() => {
      const v = audio.volume + (target > audio.volume ? 0.05 : -0.05);
      if ((target > audio.volume && v >= target) || (target <= audio.volume && v <= target)) { audio.volume = target; clearInterval(fade); if (done) done(); }
      else audio.volume = Math.max(0, Math.min(1, v));
    }, 40);
  }
  function wire() {                         // lets the background hear the bass
    if (ctx || !/^https?:$/.test(location.protocol)) return;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaElementSource(audio);
      analyser = ctx.createAnalyser(); analyser.fftSize = 256; analyser.smoothingTimeConstant = 0.75;
      src.connect(analyser); analyser.connect(ctx.destination);
      bins = new Uint8Array(analyser.frequencyBinCount);
    } catch (e) { analyser = null; }
  }
  function ensure() {
    if (audio) return;
    audio = new Audio(); audio.preload = 'metadata'; audio.src = queue[at];
    audio.addEventListener('error', missing); audio.addEventListener('ended', next);
  }
  function turnOff() { on = false; setState(false, 'Sound off', 'Play background music'); fadeTo(0, () => audio.pause()); }
  function turnOn(refused) {
    ensure(); wire();
    if (ctx && ctx.state === 'suspended') ctx.resume();
    audio.volume = 0; on = true;
    setState(true, 'Sound on', 'Pause background music');
    start(refused); fadeTo(0.7); announce();
  }
  function announce() { try { localStorage.setItem(LIVE, ME + ':' + Date.now()); } catch (e) { /* storage may be unavailable */ } }
  function giveWay() {
    if (!on) return;
    on = false; setState(false, 'Sound off', 'Music is playing in another tab. Press to play it here instead'); fadeTo(0, () => audio.pause());
  }
  addEventListener('storage', e => {
    if (e.key === LIVE && e.newValue && !e.newValue.startsWith(ME + ':')) giveWay();
    if (e.key === KEY && e.newValue === 'off' && on) turnOff();
  });
  /* Leaving for another page stops the music; coming back with the Back button picks it up again. */
  addEventListener('pagehide', () => { if (audio) audio.pause(); });
  addEventListener('pageshow', e => { if (!e.persisted || !on) return; if (wanted()) { start(); announce(); } else turnOff(); });
  try { if (localStorage.getItem('layoff-index-sound') === 'off') localStorage.setItem(KEY, 'off'); localStorage.removeItem('layoff-index-sound'); } catch (e) { /* an earlier version kept its own switch */ }
  const wanted = () => { try { return localStorage.getItem(KEY) !== 'off'; } catch (e) { return true; } };
  const remember = v => { try { if (v) localStorage.removeItem(KEY); else localStorage.setItem(KEY, 'off'); } catch (e) { /* storage may be unavailable */ } };
  function arm() { GESTURES.forEach(g => addEventListener(g, onGesture, true)); }
  function disarm() { GESTURES.forEach(g => removeEventListener(g, onGesture, true)); }
  function onGesture(e) {
    if (e.target && btn.contains(e.target)) return;      // the Sound button speaks for itself
    disarm();
    if (chose || btn.hidden) return;
    if (on) { wire(); if (ctx && ctx.state === 'suspended') ctx.resume(); return; }
    turnOn(arm);                                         // refused again: wait for the next touch
  }
  function autoStart() {
    if (!wanted()) return;
    ensure();
    audio.volume = 0;
    const p = audio.play();
    if (p && p.then) p.then(() => {
      if (chose) { if (!on) audio.pause(); return; }
      if (on) return;
      on = true; setState(true, 'Sound on', 'Pause background music'); fadeTo(0.7); announce();
    }).catch(() => {});
    btn.title = 'Music starts with your first click, tap or key press';
    arm();
  }
  btn.addEventListener('click', () => { chose = true; disarm(); if (on) { remember(false); turnOff(); } else { remember(true); turnOn(); } });
  autoStart();

  /* Called by the background on every frame: returns the bass level and kicks on a beat. */
  window.soundLevel = now => {
    if (!on || !analyser) { level *= 0.94; return level; }
    analyser.getByteFrequencyData(bins);
    let bass = 0; for (let i = 1; i < 8; i++) bass += bins[i];
    bass /= 7 * 255;
    level += (bass - level) * 0.3; slow += (bass - slow) * 0.03;
    if (bass > slow * 1.22 && bass > 0.42 && now - lastBeat > 420 && !still.matches) { lastBeat = now; if (window.Sky) Sky.kick(); }
    return level * 0.9;
  };
})();
