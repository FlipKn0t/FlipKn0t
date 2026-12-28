// Christmas Visualizer: lights, a tree and a snowflake that move with the music.
// Sound comes from the computer itself (screen/tab sharing with audio) or from the microphone.
// Audio is only analysed in the page: nothing is recorded or sent anywhere.
'use strict';

const $ = (id) => document.getElementById(id);
const canvas = $('stage');
const g = canvas.getContext('2d');
const startEl = $('start');
const controls = $('controls');
const hint = $('hint');
const systemBtn = $('systemBtn');
const micBtn = $('micBtn');
const modeBtns = [...document.querySelectorAll('[data-mode]')];

const MODES = ['lights', 'tree', 'flake'];
let mode = MODES.includes(localStorage.getItem('xmas-mode')) ? localStorage.getItem('xmas-mode') : 'lights';

const C = { red: '#ff3b3b', orange: '#ff8a1f', green: '#2fd66b', gold: '#ffc83d', blue: '#4aa8ff', white: '#fff3d6' };
const BULBS = ['red', 'gold', 'green', 'blue'];

// ---------- Audio ----------
const BANDS = 48, F_MIN = 35, F_MAX = 16000, RANGE_DB = 48;
let actx = null, analyser = null, stream = null, freq = null, bandBins = [];
const level = new Float32Array(BANDS);
let topDb = -60, bass = 0, bassSlow = 0, pulse = 0, energy = 0, quietFor = 0;

function buildBands(sampleRate, fftSize) {
  const binHz = sampleRate / fftSize, maxBin = fftSize / 2 - 1;
  bandBins = [];
  for (let i = 0; i < BANDS; i++) {
    const f0 = F_MIN * Math.pow(F_MAX / F_MIN, i / BANDS);
    const f1 = F_MIN * Math.pow(F_MAX / F_MIN, (i + 1) / BANDS);
    const lo = Math.min(maxBin, Math.max(1, Math.floor(f0 / binHz)));
    bandBins.push([lo, Math.min(maxBin, Math.max(lo, Math.ceil(f1 / binHz) - 1))]);
  }
}

const RAW_AUDIO = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

async function start(source) {
  systemBtn.disabled = micBtn.disabled = true;
  try {
    actx = actx || new AudioContext();
    let s;
    if (source === 'system') {
      // Chrome and Edge need video requested too; only the audio is used.
      s = await navigator.mediaDevices.getDisplayMedia({
        video: true, audio: RAW_AUDIO, systemAudio: 'include', selfBrowserSurface: 'exclude',
      });
      if (!s.getAudioTracks().length) {
        s.getTracks().forEach((t) => t.stop());
        throw Object.assign(new Error(), { name: 'NoAudio' });
      }
    } else {
      s = await navigator.mediaDevices.getUserMedia({ audio: RAW_AUDIO });
    }
    stopStream();
    stream = s;
    await actx.resume();
    analyser = actx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.6;
    actx.createMediaStreamSource(stream).connect(analyser); // not to the speakers: no echo
    freq = new Float32Array(analyser.frequencyBinCount);
    buildBands(actx.sampleRate, analyser.fftSize);

    // Ends when the person clicks the browser's "Stop sharing".
    stream.getAudioTracks()[0].addEventListener('ended', () => showStart('ended'));
    $('sourceName').textContent = source === 'system' ? 'This computer' : 'Microphone';
    $('sourceBtn').querySelector('svg').innerHTML = source === 'system'
      ? '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'
      : '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>';
    startEl.classList.add('gone');
    controls.hidden = false;
    poke();
    keepAwake();
  } catch (err) {
    showStart(err && err.name, source);
  } finally {
    systemBtn.disabled = !canShare;
    micBtn.disabled = !canMic;
  }
}

function stopStream() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  analyser = null;
}

function showStart(reason, source) {
  const text = $('startText');
  if (reason === 'NoAudio') {
    text.textContent = 'No sound was shared. Try again and turn on “Also share tab audio” or “Also share system audio” in the share window.';
  } else if (reason === 'NotAllowedError' || reason === 'AbortError') {
    text.textContent = source === 'mic'
      ? 'Microphone access is blocked. Allow it from the icon in the address bar, then try again.'
      : 'Sharing was cancelled. Pick a tab or screen to share, with audio turned on.';
  } else if (reason === 'ended') {
    stopStream();
    text.textContent = 'Sharing stopped. Pick a sound source to start again.';
  } else if (reason) {
    text.textContent = 'That sound source didn’t work here. Try the other one.';
  }
  if (reason === 'ended' || !analyser) {
    controls.hidden = true;
    startEl.classList.remove('gone');
  }
}

function analyse(dt) {
  analyser.getFloatFrequencyData(freq);
  let frameMax = -Infinity;
  const raw = new Float32Array(BANDS);
  for (let i = 0; i < BANDS; i++) {
    const [lo, hi] = bandBins[i];
    let m = -Infinity;
    for (let b = lo; b <= hi; b++) if (freq[b] > m) m = freq[b];
    m += (i / (BANDS - 1)) * 14; // lift the highs, which carry less energy
    raw[i] = m;
    if (m > frameMax) frameMax = m;
  }
  // Auto-gain: follow the loudest band up at once, let it sink slowly; a floor keeps silence calm.
  topDb = Math.max(frameMax, topDb - 5 * dt, -62);
  const up = 1 - Math.exp(-dt / 0.035), down = 1 - Math.exp(-dt / 0.2);
  let sum = 0, bassSum = 0;
  for (let i = 0; i < BANDS; i++) {
    let v = (raw[i] - (topDb - RANGE_DB)) / RANGE_DB;
    v = Math.pow(Math.min(1, Math.max(0, v)), 1.6);
    level[i] += (v - level[i]) * (v > level[i] ? up : down);
    sum += level[i];
    if (i < 8) bassSum += level[i];
  }
  energy = sum / BANDS;
  bass = bassSum / 8;
  bassSlow += (bass - bassSlow) * (1 - Math.exp(-dt / 0.45));
  if (bass - bassSlow > 0.12 && bass > 0.35) pulse = 1;
  pulse = Math.max(0, pulse - dt * 3.5);
  quietFor = frameMax < -66 ? quietFor + dt : 0;
  hint.classList.toggle('show', quietFor > 2.5);
}

function idle(dt) {
  // With no sound source, let everything settle to its resting look.
  const k = 1 - Math.exp(-dt / 0.3);
  for (let i = 0; i < BANDS; i++) level[i] -= level[i] * k;
  energy -= energy * k; bass -= bass * k; pulse = Math.max(0, pulse - dt * 3);
}

const band = (a, b) => { // average level over a share (0..1) of the spectrum
  const i0 = Math.floor(a * BANDS), i1 = Math.max(i0 + 1, Math.floor(b * BANDS));
  let s = 0;
  for (let i = i0; i < i1; i++) s += level[i];
  return s / (i1 - i0);
};

// ---------- Scene ----------
let W = 0, H = 0, dpr = 1, S = 1, sky = null, stars = [], flakes = [];
const glows = {};

function makeGlow(hex) {
  const n = 128, c = document.createElement('canvas');
  c.width = c.height = n;
  const x = c.getContext('2d');
  const gr = x.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  gr.addColorStop(0, hex); gr.addColorStop(0.2, hex + 'aa'); gr.addColorStop(0.5, hex + '33'); gr.addColorStop(1, hex + '00');
  x.fillStyle = gr; x.fillRect(0, 0, n, n);
  return c;
}
for (const k in C) glows[k] = makeGlow(C[k]);

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  S = Math.min(W, H) / 900; // scale for sizes
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#050a22'); sky.addColorStop(0.6, '#0f1c48'); sky.addColorStop(1, '#1c2d63');
  stars = Array.from({ length: Math.round(W * H / 9000) }, () => ({
    x: Math.random() * W, y: Math.random() * H * 0.6, r: Math.random() * 1.2 + 0.3, ph: Math.random() * 6.28,
  }));
  const n = Math.round(Math.min(450, W * H / 4500));
  flakes = Array.from({ length: n }, () => ({
    x: Math.random() * W, y: Math.random() * H, r: 0.8 + Math.pow(Math.random(), 2) * 2.8, ph: Math.random() * 6.28,
  }));
}
window.addEventListener('resize', resize);
resize();

const groundY = (x) => H * 0.885 + Math.sin(x / W * 5.5 + 1) * H * 0.012 + Math.sin(x / W * 13) * H * 0.005;

function drawSky(t) {
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff';
  for (const s of stars) {
    g.globalAlpha = 0.35 + 0.35 * Math.sin(t * 1.5 + s.ph) + energy * 0.3;
    g.beginPath(); g.arc(s.x, s.y, s.r, 0, 6.283); g.fill();
  }
  g.globalAlpha = 1;
}

function drawGround() {
  g.beginPath(); g.moveTo(0, H);
  for (let x = 0; x <= W; x += 16) g.lineTo(x, groundY(x));
  g.lineTo(W, H); g.closePath();
  const gr = g.createLinearGradient(0, H * 0.87, 0, H);
  gr.addColorStop(0, '#eef4ff'); gr.addColorStop(1, '#9fb3dd');
  g.fillStyle = gr; g.fill();
}

function drawSnow(dt, t) {
  // Snow falls faster and swirls more as the music gets louder.
  const speed = 0.6 + energy * 2.2 + pulse * 1.2;
  const wind = Math.sin(t * 0.13) * 25 * S;
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.beginPath();
  for (const f of flakes) {
    f.y += (18 + f.r * 16) * S * speed * dt;
    f.x += (Math.sin(t * 0.7 + f.ph) * 10 * f.r * S + wind) * dt;
    if (f.y > H + 5) { f.y = -5; f.x = Math.random() * W; }
    if (f.x > W + 5) f.x = -5; else if (f.x < -5) f.x = W + 5;
    g.moveTo(f.x + f.r, f.y); g.arc(f.x, f.y, f.r, 0, 6.283);
  }
  g.fill();
}

function glow(key, x, y, size, alpha) {
  if (alpha <= 0.01) return;
  g.globalCompositeOperation = 'lighter';
  g.globalAlpha = Math.min(1, alpha);
  g.drawImage(glows[key], x - size / 2, y - size / 2, size, size);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
}

// --- Lights: two strings of C9 bulbs (modelled and rendered in Blender, see blender/bulbs.py);
// each bulb is one slice of the sound.
const BULB_SET = ['red', 'orange', 'gold', 'green', 'blue'];
const bulbImg = {};
for (const c of BULB_SET) {
  for (const st of ['on', 'off']) {
    const im = new Image();
    im.src = `bulbs/${c}-${st}.png?v=5`;
    bulbImg[`${c}-${st}`] = im;
  }
}
const BULB_ASPECT = 120 / 264;   // sprite width / height
const GLASS_CENTRE = 0.615;      // where the glass is widest, as a share of the sprite height

function drawWire(wy) {
  // Two dark green strands twisted around each other, like real light-string wire.
  const len = W, steps = Math.ceil(len / 6);
  for (const [phase, col] of [[0, '#0a2414'], [Math.PI, '#143a22']]) {
    g.strokeStyle = col; g.lineWidth = 2.2 * S;
    g.beginPath();
    for (let k = 0; k <= steps; k++) {
      const u = k / steps, x = u * W;
      const y = wy(u) + Math.sin(x / (7 * S) + phase) * 1.3 * S;
      k ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
  }
}

function drawLights(t) {
  const per = W < 900 ? 16 : 24;
  const sh = 66 * S, sw = sh * BULB_ASPECT;
  const strands = [{ y: 0.2, sag: 0.11 }, { y: 0.5, sag: 0.13 }];
  strands.forEach((st, s) => {
    const y0 = H * st.y, sag = H * st.sag;
    const wy = (u) => y0 + sag * 4 * u * (1 - u);
    drawWire(wy);
    for (let j = 0; j < per; j++) {
      const u = (j + 0.5) / per;
      const x = u * W, y = wy(u);
      // Scatter low, middle and high notes along both strings so all of it twinkles.
      const slot = ((s * per + j) * 29) % (2 * per);
      const lv = level[Math.floor(slot / (2 * per) * BANDS)];
      const key = BULB_SET[(j + s * 3) % BULB_SET.length];
      const on = bulbImg[key + '-on'], off = bulbImg[key + '-off'];
      // Each bulb hangs at its own slight angle and sways a little with the music.
      const slope = Math.atan(sag * 4 * (1 - 2 * u) / W);
      const jitter = (((s * per + j) * 7919) % 13 - 6) * 0.03;
      const ang = slope * 0.6 + jitter + Math.sin(t * 0.9 + j * 1.7 + s) * (0.015 + energy * 0.05);
      const gx = x - Math.sin(ang) * sh * GLASS_CENTRE, gy = y + Math.cos(ang) * sh * GLASS_CENTRE;
      glow(key, gx, gy, (60 + lv * 200) * S, 0.08 + lv * 0.95);
      if (!off.complete || !on.complete) continue;
      g.save();
      g.translate(x, y); g.rotate(ang);
      g.drawImage(off, -sw / 2, -1, sw, sh);
      if (lv > 0.01) { g.globalAlpha = Math.min(1, lv * 1.25); g.drawImage(on, -sw / 2, -1, sw, sh); }
      g.restore();
    }
  });
}

// Pictures rendered in Blender (see blender/). VER changes with each release so browsers
// fetch new ones instead of reusing cached copies.
const VER = 5;
function picture(src) {
  const im = new Image();
  im.src = `${src}?v=${VER}`;
  return im;
}
const ready = (im) => im && im.complete && im.naturalWidth > 0;

// --- Tree: a fir modelled in Blender, rendered one tier at a time (blender/tree.py).
// Each tier widens with its slice of the sound (bass at the bottom), mini lights twinkle,
// baubles shimmer and swing, and the star flares on the beat.
let tree = null;
fetch(`tree/tree.json?v=${VER}`).then((r) => r.json()).then((j) => {
  j.layerImg = j.layers.map((_, k) => picture(`tree/layer-${k}.png`));
  j.trunkImg = picture('tree/trunk.png');
  j.starImg = picture('tree/star.png');
  j.baubleImg = Object.fromEntries(j.baubleColors.map((c) => [c, picture(`tree/bauble-${c}.png`)]));
  tree = j;
}).catch(() => {});
const BAUBLE_GLOW = { red: 'red', gold: 'gold', blue: 'blue', silver: 'white', green: 'green' };

function drawTree(t) {
  if (!tree || !tree.layerImg.every(ready) || !ready(tree.trunkImg)) return;
  const T = tree.layers.length;
  const top = tree.star.y, k = (H * 0.76) / (tree.baseY - top);
  const cx = W / 2, by = groundY(cx) + H * 0.012;
  const X = (fx, sx = 1) => cx + (fx - tree.axisX) * k * sx;
  const Y = (fy) => by + (fy - tree.baseY) * k;
  const tierLv = Array.from({ length: T }, (_, i) => band(i / T * 0.9, (i + 1) / T * 0.9));
  const tierSx = tierLv.map((lv) => 0.93 + 0.14 * lv);

  const tr = tree.trunk;
  g.drawImage(tree.trunkImg, X(tr.x), Y(tr.y), tr.w * k, tr.h * k);
  tree.layers.forEach((r, i) => {
    g.drawImage(tree.layerImg[i], X(r.x, tierSx[i]), Y(r.y), r.w * k * tierSx[i], r.h * k);
  });

  // Mini lights: warm white and gold, each on its own slice of the sound.
  tree.lights.forEach((l, i) => {
    const lv = level[(i * 17) % BANDS];
    const x = X(l.x, tierSx[l.tier]), y = Y(l.y);
    glow(i % 3 ? 'white' : 'gold', x, y, (22 + lv * 64) * k, 0.35 + lv * 0.9);
    g.fillStyle = `rgba(255, 246, 220, ${0.45 + lv * 0.55})`;
    g.beginPath(); g.arc(x, y, (2.2 + lv * 1.6) * k, 0, 6.283); g.fill();
  });

  // Baubles hang from their loop and swing a little more when the music is loud.
  tree.baubles.forEach((b, i) => {
    const c = tree.baubleColors[i % tree.baubleColors.length], im = tree.baubleImg[c];
    if (!ready(im)) return;
    const lv = level[(i * 11 + 5) % BANDS], size = 56 * k;
    const x = X(b.x, tierSx[b.tier]), y = Y(b.y) - size * 0.09;
    glow(BAUBLE_GLOW[c], x, y + size * 0.5, size * (1.2 + lv * 1.4), lv * 0.55);
    g.save();
    g.translate(x, y);
    g.rotate(Math.sin(t * 1.3 + i * 2.1) * (0.03 + energy * 0.12));
    g.drawImage(im, -size / 2, 0, size, size);
    g.restore();
  });

  // Star
  if (ready(tree.starImg)) {
    const s = tree.star, grow = 1 + bass * 0.14 + pulse * 0.12;
    const sx = X(s.x + s.w / 2), sy = Y(s.y + s.h / 2), w = s.w * k * grow, h = s.h * k * grow;
    glow('gold', sx, sy, (90 + bass * 170 + pulse * 140) * k, 0.45 + bass * 0.6 + pulse * 0.4);
    g.drawImage(tree.starImg, sx - w / 2, sy - h / 2, w, h);
  }
}

// --- Snowflake: six arms built from an ice-crystal rod rendered in Blender
// (blender/snowflake.py). Each pair of side branches grows with its slice of the sound.
const rodImg = picture('flake/rod.png'), plateImg = picture('flake/plate.png');
// Where the rod sits in its 512 x 64 picture: flat end, start of the point, tip.
const ROD = { start: 6, body: 40, tipStart: 440, end: 507, thick: 37, h: 64 };

function rod(x, y, ang, len, thick) {
  // Stretch only the middle of the rod, so the flat end and the point keep their shape.
  const sc = thick / ROD.thick, h = ROD.h * sc;
  const left = (ROD.body - ROD.start) * sc, tip = (ROD.end - ROD.tipStart) * sc;
  const mid = Math.max(0, len - left - tip);
  g.save();
  g.translate(x, y); g.rotate(ang);
  g.drawImage(rodImg, ROD.start, 0, ROD.body - ROD.start, ROD.h, 0, -h / 2, left, h);
  g.drawImage(rodImg, ROD.body, 0, ROD.tipStart - ROD.body, ROD.h, left, -h / 2, mid, h);
  g.drawImage(rodImg, ROD.tipStart, 0, ROD.end - ROD.tipStart, ROD.h, left + mid, -h / 2, tip, h);
  g.restore();
}

// One ice snowflake. `shift` moves which slice of the sound drives which branch, so no two
// flakes move alike; `opacity` lets the small, far-away ones sit back.
function crystal(cx, cy, R, ang0, { branches = 6, shift = 0, opacity = 1, tips = false, haze = 1 } = {}) {
  const B = branches, armLen = R * (0.62 + 0.38 * band(shift % 1, shift % 1 + 0.25 > 1 ? 1 : shift % 1 + 0.25));
  const thick = R * 0.05;
  glow('blue', cx, cy, R * 2.6, (0.16 + energy * 0.45 + pulse * 0.2) * haze);
  g.globalAlpha = opacity;
  for (let a = 0; a < 6; a++) {
    const ang = ang0 + a * Math.PI / 3, ca = Math.cos(ang), sa = Math.sin(ang);
    for (let b = 0; b < B; b++) {
      const pos = (b + 1.9) / (B + 1.6) * armLen;
      const f0 = (b / B + shift) % 1;
      const lv = band(f0, Math.min(1, f0 + 1 / B));
      const bl = R * 0.36 * (1 - (b + 1) / (B + 1) * 0.6) * (0.25 + 0.75 * lv);
      for (const side of [-1, 1]) rod(cx + ca * pos, cy + sa * pos, ang + side * Math.PI / 3, bl, thick * 0.62);
    }
    rod(cx, cy, ang, armLen, thick);
  }
  const ps = R * 0.3;
  g.save();
  g.translate(cx, cy); g.rotate(ang0);
  g.drawImage(plateImg, -ps / 2, -ps / 2, ps, ps);
  g.restore();
  g.globalAlpha = 1;
  if (tips) {
    for (let a = 0; a < 6; a++) {
      const ang = ang0 + a * Math.PI / 3;
      glow('white', cx + Math.cos(ang) * armLen, cy + Math.sin(ang) * armLen,
        R * (0.1 + pulse * 0.2 + bass * 0.12), 0.5 + pulse * 0.4);
    }
  }
}

// Smaller snowflakes drifting down behind the big one. Positions are shares of the screen,
// so they survive a resize. Sorted small to large: the smallest are furthest back.
const minis = Array.from({ length: 11 }, (_, i) => ({
  x: Math.random(), y: Math.random(),
  size: 0.045 + Math.random() * 0.085,
  ang: Math.random() * 6.28,
  turn: (Math.random() < 0.5 ? -1 : 1) * (0.08 + Math.random() * 0.15),
  fall: 0.012 + Math.random() * 0.02,
  sway: Math.random() * 6.28,
  shift: (i * 0.37) % 1,
})).sort((p, q) => p.size - q.size);

let spin = 0;
function drawFlake(dt, t) {
  spin += dt * (0.05 + energy * 0.25);
  if (!ready(rodImg) || !ready(plateImg)) return;
  const m = Math.min(W, H), beat = 1 + bass * 0.08 + pulse * 0.05;

  for (const f of minis) {
    // Bigger (nearer) flakes fall faster; loud music speeds them all up.
    f.y += f.fall * (0.6 + f.size * 6) * (1 + energy * 1.5) * dt;
    f.ang += f.turn * (1 + energy * 2) * dt;
    const R = m * f.size * beat;
    if (f.y * H - R > H) { f.y = -R / H; f.x = Math.random(); }
    const x = f.x * W + Math.sin(t * 0.3 + f.sway) * m * 0.03;
    crystal(x, f.y * H, R, f.ang, {
      branches: 4, shift: f.shift, opacity: 0.45 + f.size * 4, haze: 0.35,
    });
  }

  crystal(W / 2, H * 0.44, m * 0.43 * beat, spin, { tips: true });
}

// ---------- Loop ----------
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000), t = now / 1000;
  last = now;
  if (analyser) analyse(dt); else idle(dt);
  drawSky(t);
  if (mode === 'flake') drawFlake(dt, t); // open sky, no snowy ground
  else if (mode === 'tree') { drawGround(); drawTree(t); }
  else drawLights(t); // no snowy ground here: the lights hang in the open sky
  drawSnow(dt, t);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- Controls ----------
function setMode(m) {
  mode = m;
  localStorage.setItem('xmas-mode', m);
  modeBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
}
modeBtns.forEach((b) => b.addEventListener('click', () => { setMode(b.dataset.mode); poke(); }));
systemBtn.addEventListener('click', () => start('system'));
micBtn.addEventListener('click', () => start('mic'));
$('sourceBtn').addEventListener('click', () => {
  $('startText').textContent = 'Pick a sound source.';
  controls.hidden = true;
  startEl.classList.remove('gone');
});
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
$('fsBtn').addEventListener('click', toggleFullscreen);
canvas.addEventListener('dblclick', toggleFullscreen);

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const n = ['1', '2', '3'].indexOf(e.key);
  if (n >= 0) { setMode(MODES[n]); poke(); }
  else if (e.key === 'f' || e.key === 'F') toggleFullscreen();
});

// Controls and cursor hide after a few seconds of no mouse movement.
let hideTimer = 0;
function poke() {
  controls.classList.remove('away');
  document.body.classList.remove('idle');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (!analyser || controls.matches(':hover')) return;
    controls.classList.add('away');
    document.body.classList.add('idle');
  }, 3000);
}
window.addEventListener('mousemove', poke);
window.addEventListener('touchstart', poke, { passive: true });

let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch { /* fine */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && analyser) { actx.resume().catch(() => {}); keepAwake(); }
});

const canShare = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
const canMic = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
if (!canShare) {
  systemBtn.disabled = true;
  micBtn.classList.add('primary');
  $('startFine').innerHTML = 'This browser can’t share the computer’s sound. Use the microphone, or open this page in Chrome or Edge.<br>Nothing is recorded or sent anywhere.';
}
if (!canMic) micBtn.disabled = true;

setMode(mode);
