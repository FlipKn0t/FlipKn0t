// Visualizer: listens through the microphone and draws the music.
// iOS lets no app read another app's audio output, so the mic is the one way that
// works with any speaker (phone speakers or Bluetooth). Audio never leaves the device.
'use strict';

const canvas = document.getElementById('stage');
const g = canvas.getContext('2d');
const startEl = document.getElementById('start');
const goBtn = document.getElementById('goBtn');
const startText = document.getElementById('startText');
const startFine = document.getElementById('startFine');
const controls = document.getElementById('controls');
const hint = document.getElementById('hint');
const paletteBtn = document.getElementById('paletteBtn');
const modeBtns = [...document.querySelectorAll('[data-mode]')];

// ---------- Settings ----------
const PALETTES = [
  { name: 'Aurora', swatch: 'conic-gradient(#36e0c8, #7c6cff, #c35bff, #36e0c8)', hue: (t) => 165 + t * 125, sat: 85 },
  { name: 'Sunset', swatch: 'conic-gradient(#ff8a3d, #ff3d7f, #b03dff, #ff8a3d)', hue: (t) => 30 - t * 95, sat: 95 },
  { name: 'Ocean', swatch: 'conic-gradient(#3dd8ff, #2f6bff, #3dd8ff)', hue: (t) => 190 + t * 45, sat: 90 },
  { name: 'Rainbow', swatch: 'conic-gradient(red, orange, yellow, lime, cyan, blue, magenta, red)', hue: (t) => t * 300, sat: 90 },
  { name: 'Mono', swatch: 'conic-gradient(#fff, #8a8f9e, #fff)', hue: () => 230, sat: 8 },
];
const MODES = ['bars', 'ring', 'wave'];

const saved = JSON.parse(localStorage.getItem('viz') || '{}');
let mode = MODES.includes(saved.mode) ? saved.mode : 'bars';
let paletteIdx = Number.isInteger(saved.palette) ? saved.palette % PALETTES.length : 0;
const save = () => localStorage.setItem('viz', JSON.stringify({ mode, palette: paletteIdx }));

function color(t, light = 60, alpha = 1) {
  const p = PALETTES[paletteIdx];
  return `hsla(${p.hue(Math.min(1, Math.max(0, t)))}, ${p.sat}%, ${light}%, ${alpha})`;
}

// ---------- Audio ----------
const BANDS = 48;
const F_MIN = 35;
const F_MAX = 16000;
const RANGE_DB = 48; // dynamic range shown from silence to full bar

let ctx = null;
let analyser = null;
let stream = null;
let freq = null;
let wave = null;
let bandBins = [];
const level = new Float32Array(BANDS); // smoothed 0..1 per band
const peak = new Float32Array(BANDS); // falling caps for bars
const peakVel = new Float32Array(BANDS);
let topDb = -60; // auto-gain: loudest recent band, decays slowly
let waveGain = 4;
let bass = 0;
let bassSlow = 0;
let pulse = 0; // beat flash, 0..1
let quietFor = 0;

function buildBands(sampleRate, fftSize) {
  const binHz = sampleRate / fftSize;
  const maxBin = fftSize / 2 - 1;
  bandBins = [];
  for (let i = 0; i < BANDS; i++) {
    const f0 = F_MIN * Math.pow(F_MAX / F_MIN, i / BANDS);
    const f1 = F_MIN * Math.pow(F_MAX / F_MIN, (i + 1) / BANDS);
    const lo = Math.min(maxBin, Math.max(1, Math.floor(f0 / binHz)));
    const hi = Math.min(maxBin, Math.max(lo, Math.ceil(f1 / binHz) - 1));
    bandBins.push([lo, hi]);
  }
}

async function start() {
  goBtn.disabled = true;
  try {
    // Create the context inside the tap: iOS only allows audio to start from a gesture.
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    stream = await navigator.mediaDevices.getUserMedia({
      // Music, not speech: switch off the voice-call processing that flattens it.
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.6;
    analyser.minDecibels = -110;
    analyser.maxDecibels = -10;
    src.connect(analyser); // never to ctx.destination: that would feed back
    freq = new Float32Array(analyser.frequencyBinCount);
    wave = new Float32Array(analyser.fftSize);
    buildBands(ctx.sampleRate, analyser.fftSize);

    stream.getAudioTracks()[0].addEventListener('ended', () => showStart('resume'));
    startEl.classList.add('gone');
    controls.hidden = false;
    poke();
    keepAwake();
  } catch (err) {
    showStart(err && err.name === 'NotAllowedError' ? 'denied' : 'error', err);
  } finally {
    goBtn.disabled = false;
  }
}

function stopStream() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  analyser = null;
}

function showStart(reason, err) {
  stopStream();
  controls.hidden = true;
  startEl.classList.remove('gone');
  if (reason === 'denied') {
    startText.textContent = 'Microphone access is off, so the visualizer can’t hear the music.';
    startFine.textContent = 'In Safari, tap aA → Website Settings → Microphone → Allow. For the Home Screen app, check Settings → Apps → Safari → Microphone. Then tap Try again.';
    goBtn.textContent = 'Try again';
  } else if (reason === 'resume') {
    startText.textContent = 'Paused while you were away.';
    startFine.textContent = 'Nothing is recorded or sent anywhere.';
    goBtn.textContent = 'Resume';
  } else {
    startText.textContent = 'Couldn’t open the microphone.';
    startFine.textContent = (err && err.message) || 'Another app may be using it. Try again in a moment.';
    goBtn.textContent = 'Try again';
  }
}

function analyse(dt) {
  analyser.getFloatFrequencyData(freq);

  // Loudest bin in each band, with a tilt that lifts the highs (music has less energy up there).
  let frameMax = -Infinity;
  const raw = new Float32Array(BANDS);
  for (let i = 0; i < BANDS; i++) {
    const [lo, hi] = bandBins[i];
    let m = -Infinity;
    for (let b = lo; b <= hi; b++) if (freq[b] > m) m = freq[b];
    m += (i / (BANDS - 1)) * 14;
    raw[i] = m;
    if (m > frameMax) frameMax = m;
  }

  // Auto-gain in decibels: follow the loudest band up at once, let it sink slowly.
  // The floor keeps a silent room from being blown up into noise.
  topDb = Math.max(frameMax, topDb - 5 * dt, -62);

  const up = 1 - Math.exp(-dt / 0.035);
  const down = 1 - Math.exp(-dt / 0.2);
  let bassSum = 0;
  for (let i = 0; i < BANDS; i++) {
    let v = (raw[i] - (topDb - RANGE_DB)) / RANGE_DB;
    v = Math.pow(Math.min(1, Math.max(0, v)), 1.6);
    level[i] += (v - level[i]) * (v > level[i] ? up : down);
    if (i < 8) bassSum += level[i];

    if (level[i] >= peak[i]) { peak[i] = level[i]; peakVel[i] = 0; }
    else { peakVel[i] += 1.6 * dt; peak[i] = Math.max(level[i], peak[i] - peakVel[i] * dt); }
  }

  bass = bassSum / 8;
  bassSlow += (bass - bassSlow) * (1 - Math.exp(-dt / 0.45));
  if (bass - bassSlow > 0.12 && bass > 0.35) pulse = 1;
  pulse = Math.max(0, pulse - dt * 3.5);

  // "Play some music" when the room is quiet for a while.
  quietFor = frameMax < -66 ? quietFor + dt : 0;
  hint.classList.toggle('show', quietFor > 2.5);
}

// ---------- Drawing ----------
let W = 0, H = 0, dpr = 1;
function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 3);
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#05060a';
  g.fillRect(0, 0, W, H);
}
window.addEventListener('resize', resize);
resize();

function backdrop(fade = 1) {
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = `rgba(5, 6, 10, ${fade})`;
  g.fillRect(0, 0, W, H);
  // A soft glow from below that breathes with the bass.
  const glow = 0.1 + bass * 0.25 + pulse * 0.15;
  const grd = g.createRadialGradient(W / 2, H * 1.05, 0, W / 2, H * 1.05, Math.max(W, H) * 0.9);
  grd.addColorStop(0, color(0.5, 50, glow * fade));
  grd.addColorStop(1, color(0.5, 50, 0));
  g.fillStyle = grd;
  g.fillRect(0, 0, W, H);
}

function drawBars() {
  backdrop();
  const sideMargin = 16;
  const n = W < 500 ? 32 : BANDS; // fewer, wider bars in portrait
  const step = (W - sideMargin * 2) / n;
  const barW = step * 0.68;
  const base = H * 0.66;
  const maxH = H * 0.5;

  for (let k = 0; k < n; k++) {
    const i = Math.floor((k / n) * BANDS);
    const t = k / (n - 1);
    const v = level[i];
    const h = Math.max(3, v * maxH);
    const x = sideMargin + k * step + (step - barW) / 2;
    const r = Math.min(barW / 2, 6);

    g.fillStyle = color(t, 52 + v * 18);
    roundRect(x, base - h, barW, h, r);
    // Reflection
    g.fillStyle = color(t, 50, 0.18);
    roundRect(x, base + 6, barW, h * 0.35, r);
    // Falling cap
    const ph = peak[i] * maxH;
    if (ph > 6) {
      g.fillStyle = color(t, 85, 0.95);
      g.fillRect(x, base - ph - 8, barW, 3);
    }
  }
}

function drawRing() {
  backdrop();
  const cx = W / 2, cy = H * 0.46;
  const m = Math.min(W, H);
  const R = m * 0.2 * (1 + bass * 0.1 + pulse * 0.05);
  const len = m * 0.24;
  const spin = performance.now() / 20000;

  // Core
  const core = g.createRadialGradient(cx, cy, 0, cx, cy, R);
  core.addColorStop(0, color(0.2, 70, 0.25 + bass * 0.5));
  core.addColorStop(1, color(0.8, 40, 0.05));
  g.fillStyle = core;
  g.beginPath(); g.arc(cx, cy, R * 0.92, 0, Math.PI * 2); g.fill();

  g.lineCap = 'round';
  g.lineWidth = Math.max(2.5, (Math.PI * R) / BANDS * 0.6);
  for (let i = 0; i < BANDS; i++) {
    const v = level[i];
    const t = i / (BANDS - 1);
    const l = 4 + v * len;
    g.strokeStyle = color(t, 55 + v * 20);
    // Mirror the spectrum on both halves so the ring is symmetric.
    for (const side of [1, -1]) {
      const a = -Math.PI / 2 + side * ((i + 0.5) / BANDS) * Math.PI + spin;
      const cos = Math.cos(a), sin = Math.sin(a);
      g.beginPath();
      g.moveTo(cx + cos * (R + 4), cy + sin * (R + 4));
      g.lineTo(cx + cos * (R + 4 + l), cy + sin * (R + 4 + l));
      g.stroke();
    }
  }

  // Thin outline that flashes on the beat
  g.strokeStyle = color(0.5, 80, 0.25 + pulse * 0.6);
  g.lineWidth = 2;
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
}

function drawWave() {
  backdrop(0.4); // translucent clear leaves short trails
  analyser.getFloatTimeDomainData(wave);

  // Trigger on a rising zero crossing so the line holds still instead of jittering.
  const span = 1024;
  let s0 = 0;
  for (let i = 1; i < wave.length - span; i++) {
    if (wave[i - 1] < 0 && wave[i] >= 0) { s0 = i; break; }
  }
  let amp = 0;
  for (let i = s0; i < s0 + span; i++) amp = Math.max(amp, Math.abs(wave[i]));
  amp *= 0.7; // averaging below lowers the peaks
  const want = amp > 0.002 ? Math.min(40, 0.9 / amp) : waveGain;
  waveGain += (want - waveGain) * 0.08;

  const mid = H * 0.48;
  const scale = H * 0.22 * waveGain;
  const lines = [
    { off: 0, lw: 3.5, t: 0.15, a: 1 },
    { off: -0.35, lw: 2, t: 0.6, a: 0.7 },
    { off: 0.35, lw: 1.5, t: 1, a: 0.5 },
  ];
  g.lineJoin = 'round';
  for (const ln of lines) {
    g.strokeStyle = color(ln.t, 62, ln.a);
    g.lineWidth = ln.lw;
    g.beginPath();
    const pts = 160, per = Math.floor(span / pts);
    for (let k = 0; k <= pts; k++) {
      // Average a few samples per point: a smooth line, not hiss.
      const i0 = s0 + Math.min(k, pts - 1) * per;
      let s = 0;
      for (let j = 0; j < per; j++) s += wave[i0 + j];
      const x = (k / pts) * W;
      // Taper the ends so the line fades into the edges.
      const env = Math.sin((k / pts) * Math.PI);
      const y = mid + ((s / per) * scale * (1 + ln.off) + ln.off * 40 * bass) * env;
      k ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
  }
}

function roundRect(x, y, w, h, r) {
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r);
  else g.rect(x, y, w, h);
  g.fill();
}

// ---------- Loop ----------
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (analyser) {
    analyse(dt);
    if (mode === 'bars') drawBars();
    else if (mode === 'ring') drawRing();
    else drawWave();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- Controls ----------
function applyMode() {
  modeBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === mode)));
  resize(); // clears trails from the previous style
}
function applyPalette() {
  document.documentElement.style.setProperty('--swatch', PALETTES[paletteIdx].swatch);
  paletteBtn.setAttribute('aria-label', `Colors: ${PALETTES[paletteIdx].name}. Tap to change.`);
}

modeBtns.forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation();
  mode = b.dataset.mode; save(); applyMode(); poke();
}));
paletteBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  paletteIdx = (paletteIdx + 1) % PALETTES.length; save(); applyPalette(); poke();
});
goBtn.addEventListener('click', start);

// Controls fade after a few seconds; a tap anywhere brings them back.
let hideTimer = 0;
function poke() {
  controls.classList.remove('away');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => controls.classList.add('away'), 3500);
}
canvas.addEventListener('click', () => {
  if (controls.classList.contains('away')) poke();
  else { clearTimeout(hideTimer); controls.classList.add('away'); }
});

// Keep the screen on while it's showing.
let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch { /* not supported or refused: fine */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !analyser) return;
  const track = stream && stream.getAudioTracks()[0];
  if (!track || track.readyState === 'ended') { showStart('resume'); return; }
  if (ctx.state !== 'running') ctx.resume().catch(() => showStart('resume'));
  keepAwake();
});

// iOS can leave the context "interrupted" (a call, Siri): a tap resumes it.
document.addEventListener('touchend', () => {
  if (ctx && analyser && ctx.state !== 'running') ctx.resume().catch(() => {});
}, { passive: true });

if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
  startText.textContent = 'This browser can’t use the microphone here.';
  startFine.textContent = 'Open the page in Safari over https.';
  goBtn.disabled = true;
}

applyMode();
applyPalette();
