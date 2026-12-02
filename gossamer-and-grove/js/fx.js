// Win celebration: one canvas in #fx, drawn with requestAnimationFrame only while it has particles.
//
// Each particle look is drawn once into a small sprite canvas per depth layer, at that layer's size and the
// screen's pixel ratio. A frame clears the canvas, then for each particle sets a transform and an alpha and draws
// its sprite. No paths, strings or objects are made per frame; the particles live in a fixed pool.
//
// celebrate(season, delayMs) starts it: after the delay the eight finished-run slots throw gold sparkles, left to
// right, then the season shower builds.
// It stays dense for DENSE seconds, then eases to a gentler flow until endCelebration() (or CAP_S seconds).
// After that nothing new spawns; the loop stops and the canvas is cleared once the last particle is gone.

const LAYERS = [                                  // far, mid, near; TOP (sparks, glints) is drawn last
  { scale: 0.55, speed: 0.6, alpha: 0.6, sway: 0.6 },
  { scale: 1, speed: 1, alpha: 0.95, sway: 1 },
  { scale: 1.7, speed: 1.7, alpha: 0.9, sway: 1.5, soft: true },
  { scale: 1, speed: 1, alpha: 1, sway: 1 },
];
const TOP = 3;
const BASE_N = 220, MAX_N = 300, BASE_AREA = 962 * 530;
const RAMP_AT = 0.35, RAMP = 1.5;                 // the shower builds from RAMP_AT over RAMP seconds
const DENSE = 8, EASE = 2, GENTLE = 0.45;         // dense for 8s, then eases over 2s to 45%
const CAP_S = 60;                                 // never spawn past this
const DRAIN = 8;                                  // seconds the last particles get once spawning stops
const SLOT_GAP = 0.12, SLOT_EMIT = 0.3;           // slot k fires at k * SLOT_GAP, over SLOT_EMIT
export const BURST_MS = Math.round((7 * SLOT_GAP + SLOT_EMIT) * 1000);   // the eight fountains, first to last
const SPARKS = 16, EXTRAS = 4;                    // per slot, at BASE_N
const PROBE = 40, SLOW_MS = 22;                   // frames per timing check; slower than this halves the count

let cv = null, ctx = null, fx = null, raf = 0;
let W = 0, H = 0, dpr = 1, hs = 1;
let season = 'winter', spr = null, sprKey = '';
let t = 0, last = 0, spawning = false, live = 0, gust = 0;
let limit = 0, reduced = false, glintAcc = 0;
let probeSum = 0, probeN = 0, probes = 0, skip = 3;
const pool = [], free = [];
const emitters = [];
let rays = [];
// for testing: frames drawn, live particles, the particle limit, measured frame intervals (ms). Set adapt to false
// to keep the full count where frames are throttled (a hidden browser pane).
// workMs is the average script time of a frame (update and draw calls), not the GPU's time.
export const fxStats = { frames: 0, running: false, live: 0, limit: 0, intervals: [], adapt: true, workMs: 0 };

const rnd = (a, b) => a + Math.random() * (b - a);
const smooth = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const pick = a => a[Math.floor(Math.random() * a.length)];

/* ---- sprites ---- */

// Draw a look centred in a w x h box (CSS px) at `scale` device px per CSS px.
function sprite(w, h, scale, draw, soft) {
  const pad = soft ? 4 : 1;
  const c = document.createElement('canvas');
  c.width = Math.ceil(w * scale) + pad * 2;
  c.height = Math.ceil(h * scale) + pad * 2;
  const x = c.getContext('2d');
  x.translate(c.width / 2, c.height / 2);
  x.scale(scale, scale);
  draw(x);
  const img = soft ? soften(c) : c;
  return { img, hw: img.width / 2, hh: img.height / 2 };
}

// A baked blur: shrink to a third, stretch back, then lay the sharp sprite faintly over it.
function soften(c) {
  const s = document.createElement('canvas');
  s.width = Math.max(1, Math.round(c.width / 3));
  s.height = Math.max(1, Math.round(c.height / 3));
  s.getContext('2d').drawImage(c, 0, 0, s.width, s.height);
  const o = document.createElement('canvas');
  o.width = c.width;
  o.height = c.height;
  const x = o.getContext('2d');
  x.drawImage(s, 0, 0, o.width, o.height);
  x.globalAlpha = 0.4;
  x.drawImage(c, 0, 0);
  return o;
}

function radial(x, r, stops) {
  const g = x.createRadialGradient(0, 0, 0, 0, 0, r);
  for (const [at, col] of stops) g.addColorStop(at, col);
  x.fillStyle = g;
  x.beginPath();
  x.arc(0, 0, r, 0, Math.PI * 2);
  x.fill();
}

function star(x, r, col) {
  x.fillStyle = col;
  x.beginPath();
  x.moveTo(0, -r);
  x.quadraticCurveTo(0, 0, r, 0);
  x.quadraticCurveTo(0, 0, 0, r);
  x.quadraticCurveTo(0, 0, -r, 0);
  x.quadraticCurveTo(0, 0, 0, -r);
  x.fill();
}

// a faint blue-grey rim lets a white flake read against a pale winter sky
const softFlake = r => x => radial(x, r, [[0, '#fff'], [0.48, 'rgba(255,255,255,.95)'], [0.7, 'rgba(165,185,218,.5)'], [1, 'rgba(150,172,208,0)']]);

function crystal(r, twigs) {
  return x => {
    radial(x, r, [[0, 'rgba(255,255,255,.55)'], [1, 'rgba(255,255,255,0)']]);
    x.lineCap = 'round';
    for (const [w, col] of [[2.2, 'rgba(100,130,180,.35)'], [1, '#fff']]) {
      x.strokeStyle = col;
      x.lineWidth = w;
      x.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = k * Math.PI / 3, ca = Math.cos(a), sa = Math.sin(a);
        x.moveTo(0, 0);
        x.lineTo(ca * r * 0.9, sa * r * 0.9);
        for (const [at, len] of twigs) {
          const bx = ca * r * at, by = sa * r * at;
          for (const side of [-1, 1]) {
            const b = a + side * Math.PI / 3;
            x.moveTo(bx, by);
            x.lineTo(bx + Math.cos(b) * r * len, by + Math.sin(b) * r * len);
          }
        }
      }
      x.stroke();
    }
  };
}

const glint = r => x => {
  radial(x, r * 0.6, [[0, 'rgba(255,255,255,.8)'], [1, 'rgba(220,235,255,0)']]);
  star(x, r, '#fff');
};

const spark = (r, glow, core) => x => {
  radial(x, r * 0.8, [[0, glow], [0.45, glow.replace(/[\d.]+\)$/, '.35)')], [1, 'rgba(255,190,60,0)']]);
  star(x, r, core);
  radial(x, r * 0.28, [[0, '#fffdf0'], [0.6, core], [1, 'rgba(255,230,150,0)']]);
};

// A cherry petal: round sides, a notch at the tip, deeper colour at the base.
function petal(base, tip) {
  const w = 5, h = 6.5;
  return x => {
    const g = x.createLinearGradient(0, h, 0, -h);
    g.addColorStop(0, base);
    g.addColorStop(1, tip);
    x.beginPath();
    x.moveTo(0, h);
    x.bezierCurveTo(w * 1.25, h * 0.45, w * 1.05, -h * 0.75, w * 0.42, -h);
    x.quadraticCurveTo(w * 0.16, -h * 0.98, 0, -h * 0.7);
    x.quadraticCurveTo(-w * 0.16, -h * 0.98, -w * 0.42, -h);
    x.bezierCurveTo(-w * 1.05, -h * 0.75, -w * 1.25, h * 0.45, 0, h);
    x.fillStyle = g;
    x.fill();
    x.strokeStyle = 'rgba(196,84,124,.4)';
    x.lineWidth = 0.6;
    x.stroke();
    x.strokeStyle = 'rgba(214,110,150,.3)';
    x.beginPath();
    x.moveTo(0, h * 0.8);
    x.lineTo(0, -h * 0.35);
    x.stroke();
  };
}

// Right half of a maple leaf in unit coordinates, tip at the top; the left half is its mirror.
const MAPLE = [[0, -1], [0.14, -0.64], [0.3, -0.7], [0.24, -0.34], [0.6, -0.56], [0.92, -0.5], [0.72, -0.26],
  [0.8, -0.06], [0.42, 0.04], [0.62, 0.34], [0.56, 0.5], [0.3, 0.32], [0.14, 0.42], [0.04, 0.5]];
const MAPLE_VEINS = [[0, -0.95], [0.86, -0.48], [-0.86, -0.48], [0.52, 0.46], [-0.52, 0.46]];

function leafPath(x, shape, R) {
  x.beginPath();
  if (shape === 'maple') {
    x.moveTo(0, -R);
    for (const [px, py] of MAPLE) x.lineTo(px * R, py * R);
    for (let k = MAPLE.length - 1; k >= 0; k--) x.lineTo(-MAPLE[k][0] * R, MAPLE[k][1] * R);
  } else if (shape === 'oak') {
    const n = 28, pts = [];
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const env = Math.pow(Math.sin(Math.PI * f), 0.8) * 0.46;
      pts.push([env * (0.66 + 0.34 * Math.abs(Math.sin(f * Math.PI * 4.5))) * R, (-1 + 1.75 * f) * R]);
    }
    x.moveTo(pts[0][0], pts[0][1]);
    for (const [px, py] of pts) x.lineTo(px, py);
    for (let i = pts.length - 1; i >= 0; i--) x.lineTo(-pts[i][0], pts[i][1]);
  } else {
    x.moveTo(0, -R);
    x.quadraticCurveTo(R * 0.8, -R * 0.1, 0, R * 0.78);
    x.quadraticCurveTo(-R * 0.8, -R * 0.1, 0, -R);
  }
  x.closePath();
}

function leaf(shape, light, dark) {
  const R = 10;
  return x => {
    const g = x.createLinearGradient(-R, -R, R, R);
    g.addColorStop(0, light);
    g.addColorStop(1, dark);
    leafPath(x, shape, R);
    x.fillStyle = g;
    x.fill();
    x.strokeStyle = 'rgba(70,30,10,.3)';
    x.lineWidth = 0.5;
    x.stroke();
    x.strokeStyle = 'rgba(80,32,10,.5)';
    x.lineWidth = 0.7;
    x.lineCap = 'round';
    x.beginPath();
    if (shape === 'maple') {
      for (const [vx, vy] of MAPLE_VEINS) { x.moveTo(0, R * 0.45); x.lineTo(vx * R * 0.85, vy * R * 0.85); }
    } else {
      x.moveTo(0, -R * 0.9);
      x.lineTo(0, R * 0.7);
      for (const at of [-0.45, -0.1, 0.25]) {
        x.moveTo(0, at * R);
        x.lineTo(R * 0.28, (at - 0.22) * R);
        x.moveTo(0, at * R);
        x.lineTo(-R * 0.28, (at - 0.22) * R);
      }
    }
    x.moveTo(0, R * 0.45);
    x.lineTo(0, R);                               // stem
    x.stroke();
  };
}

const PETALS = [['#ec84a8', '#fddbe6'], ['#f4a2bf', '#fff0f5'], ['#e26f98', '#f8c2d4'], ['#f9c6d6', '#ffffff'],
  ['#fbe4ec', '#ffffff']];
const LEAF_COLS = [['#e2743c', '#a63a20'], ['#f2b44c', '#c47522'], ['#f2d260', '#c39a2c'], ['#ad7440', '#6a421f']];
const SPARK_LOOKS = [spark(11, 'rgba(255,205,90,.9)', '#fff4c8'), spark(8.5, 'rgba(255,175,50,.9)', '#ffe08a')];

// Each look: [w, h, draw] in CSS px at the mid layer's size.
function looks(s) {
  if (s === 'winter') return {
    soft: [10, 13, 16].map(d => [d, d, softFlake(d / 2)]),
    crystal: [[20, crystal(9.5, [[0.5, 0.3]])], [22, crystal(10.5, [[0.42, 0.26], [0.68, 0.2]])]].map(([d, f]) => [d, d, f]),
  };
  if (s === 'spring') return { petal: PETALS.map(([b, tp]) => [12, 14, petal(b, tp)]) };
  if (s === 'fall') {
    const out = [];
    for (const shape of ['maple', 'oak', 'plain']) for (const [l, d] of LEAF_COLS) out.push([22, 22, leaf(shape, l, d)]);
    return { leaf: out };
  }
  return {
    mote: [[18, 18, x => radial(x, 9, [[0, '#fffbe2'], [0.22, 'rgba(255,214,100,1)'], [0.5, 'rgba(250,190,60,.45)'], [1, 'rgba(240,170,40,0)']])]],
    fly: [[30, 30, x => radial(x, 15, [[0, '#fdffe0'], [0.14, 'rgba(235,255,140,1)'], [0.38, 'rgba(195,235,80,.45)'], [1, 'rgba(170,225,50,0)']])]],
  };
}

const GROW = { winter: 1.15, spring: 1.35, summer: 1.2, fall: 1.45 };   // each season's looks, scaled up

// sprites[group][layer] = list of sprites; the burst's sparks and winter's glints are TOP only
function buildSprites() {
  const key = season + '@' + dpr;
  if (key === sprKey) return;
  sprKey = key;
  spr = {};
  const L = looks(season), k = GROW[season];
  for (const g in L) spr[g] = LAYERS.map(ly => L[g].map(([w, h, f]) => sprite(w, h, ly.scale * dpr * k, f, ly.soft)));
  spr.spark = SPARK_LOOKS.map(f => sprite(24, 24, dpr, f));
  spr.glint = [sprite(18, 18, dpr, glint(9))];
}

/* ---- particles ---- */

function makePool(n) {
  while (pool.length < n) {
    pool.push({ on: false, x: 0, y: 0, vx: 0, vy: 0, g: 0, vt: 0, drag: 0, age: 0, life: 0, fadeIn: 0, fadeOut: 0,
      spr: null, layer: 0, size: 1, alpha: 1, swA: 0, swF: 0, swP: 0, bobA: 0, rot: 0, vr: 0, spin: 0, vspin: 0,
      blink: 0, mode: 0, wind: 0 });
  }
  free.length = 0;
  for (let i = pool.length - 1; i >= 0; i--) { pool[i].on = false; free.push(i); }
  live = 0;
}

function take() {
  if (live >= limit || !free.length) return null;
  const p = pool[free.pop()];
  p.on = true;
  live++;
  p.x = p.y = p.vx = p.vy = p.g = p.drag = p.age = p.fadeIn = p.fadeOut = 0;
  p.vt = 1e4; p.life = 1e9; p.size = 1; p.swA = p.swF = p.swP = p.bobA = p.rot = p.vr = p.spin = p.vspin = 0;
  p.blink = 0; p.mode = 0; p.wind = 0;
  return p;
}

const layerPick = () => { const r = Math.random(); return r < 0.5 ? 0 : r < 0.85 ? 1 : 2; };

// A season particle somewhere sensible; the burst then relaunches some of these from a slot.
function spawnSeason(L) {
  const p = take();
  if (!p) return null;
  const ly = LAYERS[L];
  const building = t < RAMP_AT + RAMP;
  p.layer = L;
  p.alpha = ly.alpha;
  p.size = rnd(0.8, 1.15);
  p.swP = rnd(0, 6.28);
  p.wind = ly.speed;
  p.fadeIn = building ? 0.6 : 0.25;
  p.x = rnd(-20, W + 20);
  p.y = building ? rnd(-0.05, 0.8) * H : -30;
  const sp = hs * ly.speed;
  if (season === 'winter') {
    const crystalOne = Math.random() < 0.4;
    p.spr = pick(spr[crystalOne ? 'crystal' : 'soft'][L]);
    p.vy = p.vt = rnd(46, 74) * sp;
    p.swA = rnd(6, 18) * ly.sway; p.swF = rnd(0.8, 1.8);
    if (crystalOne) { p.rot = rnd(0, 6.28); p.vr = rnd(-0.7, 0.7); }
  } else if (season === 'spring') {
    p.spr = pick(spr.petal[L]);
    p.vy = p.vt = rnd(50, 80) * sp;
    p.swA = rnd(12, 30) * ly.sway; p.swF = rnd(1, 2.2);
    p.rot = rnd(0, 6.28); p.vr = rnd(-1.2, 1.2);
    p.spin = rnd(0, 6.28); p.vspin = rnd(2, 4.5);
  } else if (season === 'fall') {
    p.spr = pick(spr.leaf[L]);
    p.vy = p.vt = rnd(55, 90) * sp;
    p.swA = rnd(18, 40) * ly.sway; p.swF = rnd(0.7, 1.6);
    p.rot = rnd(0, 6.28); p.vr = rnd(-1.5, 1.5);
    p.spin = rnd(0, 6.28); p.vspin = rnd(1.5, 3.5);
    if (gust > 0.05) p.x = rnd(-0.6 * W * gust, W);
  } else if (Math.random() < 0.68) {             // summer: golden motes drifting up
    p.spr = spr.mote[L][0];
    p.vy = p.vt = -rnd(22, 50) * sp;
    p.y = rnd(0.4, 1.02) * H;
    p.swA = rnd(8, 20) * ly.sway; p.swF = rnd(0.6, 1.4);
    p.life = rnd(5, 9); p.fadeIn = 0.8; p.fadeOut = 1.6;
    p.wind = 0.3;
  } else {                                       // fireflies wander and blink
    p.spr = spr.fly[L][0];
    p.x = rnd(0, W); p.y = rnd(0.2, 0.95) * H;
    p.vx = rnd(-12, 12); p.vy = p.vt = rnd(-10, 6);
    p.swA = rnd(10, 25) * ly.sway; p.bobA = rnd(6, 14) * ly.sway; p.swF = rnd(0.5, 1.2);
    p.life = rnd(4, 8); p.fadeIn = 0.6; p.fadeOut = 1;
    p.mode = 2; p.blink = rnd(2, 4);
    p.wind = 0.3;
  }
  return p;
}

function spawnSpark(e) {
  const p = take();
  if (!p) return;
  p.layer = TOP;
  p.spr = pick(spr.spark);
  p.x = e.x + rnd(-0.3, 0.3) * e.w; p.y = e.y;
  p.vx = rnd(-1, 1) * (50 + e.w * 1.3);
  p.vy = -rnd(430, 640) * hs; p.g = 900 * hs; p.vt = 420 * hs; p.drag = 0.8;
  p.life = rnd(1.3, 2.2); p.fadeOut = 0.6;
  p.size = rnd(0.7, 1.2); p.swP = rnd(0, 6.28);
  p.mode = 1;
}

function spawnExtra(e) {
  const p = spawnSeason(Math.random() < 0.6 ? 1 : 2);
  if (!p) return;
  const fall = p.vt;                             // the shower speed it settles back to (negative for motes)
  p.x = e.x + rnd(-0.3, 0.3) * e.w; p.y = e.y;
  p.vx = rnd(-1, 1) * (40 + e.w); p.drag = 0.9;
  p.vy = -rnd(320, 520) * hs; p.g = 800 * hs; p.vt = fall;
  p.fadeIn = 0.1;
  if (season === 'summer') { p.bobA = 0; p.vx *= 0.6; }
}

function spawnGlint() {
  const p = take();
  if (!p) return;
  p.layer = TOP;
  p.spr = spr.glint[0];
  p.x = rnd(0.03, 0.97) * W; p.y = rnd(0.05, 0.85) * H;
  p.life = rnd(0.5, 0.9); p.size = rnd(0.7, 1.3); p.rot = rnd(0, 0.8);
  p.mode = 3;
}

function kill(i) {
  pool[i].on = false;
  free.push(i);
  live--;
}

/* ---- the loop ---- */

function showerTarget() {
  if (!spawning) return 0;
  let k = smooth((t - RAMP_AT) / RAMP);
  if (t > DENSE) k *= 1 - (1 - GENTLE) * smooth((t - DENSE) / EASE);
  return Math.floor(k * limit);
}

function frame(now) {
  raf = 0;
  if (document.hidden) return;                    // visibilitychange starts it again
  const ms = now - last;
  last = now;
  const dt = Math.min(0.05, Math.max(0, ms / 1000));
  t += dt;
  fxStats.frames++;
  probe(ms);
  const t0 = performance.now();

  if (spawning && t >= CAP_S) stopSpawning();
  if (season === 'fall') {
    const e = (t - 2.7) / 3.8;                    // one gust: in fast around 3s, then easing off
    const b = e > 0 && e < 1 ? Math.sin(Math.PI * Math.pow(e, 0.55)) : 0;
    gust = b * b;
  } else gust = 0;
  const wind = season === 'fall' ? (18 + 240 * gust) * (W / 962) : 0;

  if (spawning) {
    for (const e of emitters) {
      if (!e.n || t < e.at) continue;
      const f = Math.min(1, (t - e.at) / SLOT_EMIT);
      while (e.ds < Math.round(f * e.sparks)) { e.ds++; spawnSpark(e); }
      while (e.de < Math.round(f * e.extras)) { e.de++; spawnExtra(e); }
      if (f >= 1) e.n = 0;
    }
    const want = showerTarget();
    let n = Math.min(want - live, Math.ceil(limit * dt / (t < RAMP_AT + RAMP ? 0.8 : 2)));
    for (; n > 0; n--) if (!spawnSeason(layerPick())) break;
    if (season === 'winter' && t > RAMP_AT) {
      glintAcc += dt * (t < DENSE ? 3 : 1.2) * limit / BASE_N;
      for (; glintAcc >= 1; glintAcc--) spawnGlint();
    }
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  const spinUp = 1 + 1.5 * gust;
  for (let L = 0; L < 4; L++) {
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (!p.on || p.layer !== L) continue;
      p.age += dt;
      if (p.age >= p.life) { kill(i); continue; }
      p.vy += p.g * dt;
      if (p.vy > p.vt) p.vy = p.vt;
      if (p.drag) p.vx -= p.vx * Math.min(1, p.drag * dt);
      p.x += (p.vx + wind * p.wind) * dt;
      p.y += p.vy * dt;
      p.swP += p.swF * dt;
      p.rot += p.vr * dt * spinUp;
      p.spin += p.vspin * dt * spinUp;
      const x = p.x + p.swA * Math.sin(p.swP);
      const y = p.y + p.bobA * Math.cos(p.swP * 1.3);
      if (y > H + 60 || y < -60 || x > W + 120 || x < -0.6 * W - 120) { kill(i); continue; }
      let a = p.alpha, s = p.size;
      if (p.age < p.fadeIn) a *= p.age / p.fadeIn;
      const left = p.life - p.age;
      if (left < p.fadeOut) a *= left / p.fadeOut;
      if (p.mode === 1) a *= 0.6 + 0.4 * Math.sin(p.age * 22 + p.swP);
      else if (p.mode === 2) { const b = Math.sin(p.age * p.blink + p.swP); a *= b > 0 ? 0.12 + 0.88 * b * b : 0.12; }
      else if (p.mode === 3) { const q = Math.sin(Math.PI * p.age / p.life); a *= q; s *= 0.4 + 0.8 * q; }
      if (a <= 0.01) continue;
      const sx = p.vspin ? Math.cos(p.spin) : 1;
      const c = Math.cos(p.rot) * s, sn = Math.sin(p.rot) * s;
      ctx.globalAlpha = a > 1 ? 1 : a;
      ctx.setTransform(c * sx, sn * sx, -sn, c, x * dpr, y * dpr);
      ctx.drawImage(p.spr.img, -p.spr.hw, -p.spr.hh);
    }
  }
  ctx.globalAlpha = 1;
  fxStats.live = live;
  fxStats.workMs += (performance.now() - t0 - fxStats.workMs) * 0.05;

  if (!spawning && live === 0) { finish(); return; }
  raf = requestAnimationFrame(frame);
}

// Testing: run the loop by hand at 60fps, for a preview pane that throttles requestAnimationFrame.
export function stepCelebration(sec) {
  for (let i = Math.round(sec * 60); i > 0 && fxStats.running; i--) {
    if (raf) cancelAnimationFrame(raf);
    frame(last + 1000 / 60);
  }
}

// Average the frame interval over PROBE frames; a slow device gets half the particles, checked once more.
function probe(ms) {
  if (probes >= 2 || skip-- > 0 || ms > 250 || fxStats.adapt === false) return;
  probeSum += ms;
  if (++probeN < PROBE) return;
  const avg = probeSum / probeN;
  fxStats.intervals.push(Math.round(avg * 10) / 10);
  probeSum = probeN = 0;
  probes++;
  if (avg > SLOW_MS) {
    limit = Math.max(20, Math.floor(limit / 2));
    fxStats.limit = limit;
    for (const e of emitters) { e.sparks = Math.ceil(e.sparks / 2); e.extras = Math.ceil(e.extras / 2); }
  } else probes = 2;                              // fast enough: stop checking
}

function size() {
  const d = Math.min(2, window.devicePixelRatio || 1);
  W = window.innerWidth;
  H = window.innerHeight;
  hs = H / 530;
  if (d !== dpr) { dpr = d; if (spr) buildSprites(); }
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
}

function setup() {
  if (cv) return;
  fx = document.getElementById('fx');
  cv = document.createElement('canvas');
  fx.appendChild(cv);
  ctx = cv.getContext('2d');
  window.addEventListener('resize', () => { if (fxStats.running) size(); });
  document.addEventListener('visibilitychange', () => {
    if (!fxStats.running) return;
    if (document.hidden) { if (raf) cancelAnimationFrame(raf); raf = 0; }
    else if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  });
}

function slotPoints() {
  const out = [];
  for (const el of document.querySelectorAll('#table .fslot')) {
    const r = el.getBoundingClientRect();
    if (r.width > 0) out.push({ x: r.left + r.width / 2, y: r.top + r.height * 0.3, w: r.width });
  }
  if (out.length) return out;
  for (let k = 0; k < 8; k++) out.push({ x: W * (0.08 + k * 0.1), y: H * 0.85, w: W * 0.07 });
  return out;
}

// What is on screen keeps falling; anything still up after DRAIN seconds (the slow far layer) fades out.
function stopSpawning() {
  spawning = false;
  for (const p of pool) if (p.on && p.life - p.age > DRAIN) { p.life = p.age + rnd(DRAIN - 2, DRAIN); p.fadeOut = 1.5; }
  for (const r of rays) { r.classList.remove('on'); r.classList.add('out'); }
}

function finish() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  spawning = false;
  fxStats.running = false;
  fxStats.live = live = 0;
  for (const p of pool) p.on = false;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  cv.width = cv.height = 0;                       // give the backing store back while idle
  cv.style.display = 'none';
  for (const r of rays) r.remove();
  rays = [];
}

// delayMs holds the burst and the shower back (the last run still flying to its slot); the clock starts below 0.
export function celebrate(s, delayMs = 0) {
  setup();
  if (fxStats.running) finish();
  season = ['winter', 'spring', 'summer', 'fall'].includes(s) ? s : 'winter';
  reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  cv.style.display = '';
  size();
  buildSprites();
  const area = W * H;
  limit = Math.max(40, Math.min(MAX_N, Math.round(BASE_N * area / BASE_AREA)));
  if (reduced) limit = Math.round(limit / 4);
  makePool(limit);
  fxStats.limit = limit;
  fxStats.intervals = [];
  fxStats.workMs = 0;
  fxStats.running = true;
  probeSum = probeN = probes = 0;
  skip = 3;
  glintAcc = gust = 0;
  t = -Math.max(0, delayMs) / 1000;
  emitters.length = 0;
  if (!reduced) {
    const k = limit / BASE_N;
    slotPoints().forEach((pt, i) => emitters.push({ ...pt, at: i * SLOT_GAP, n: 1, ds: 0, de: 0,
      sparks: Math.max(3, Math.round(SPARKS * k)), extras: Math.max(1, Math.round(EXTRAS * k)) }));
  }
  if (season === 'summer') {
    for (let k = 0; k < 5; k++) {             // shafts of sun from the top left, fanning down to the right
      const r = document.createElement('div');
      r.className = 'ray';
      r.style.cssText = `--a:${-58 + k * 12}deg;--w:${[18, 12, 22, 14, 20][k]}vw;animation-delay:${-k * 1.7}s`;
      fx.insertBefore(r, cv);
      rays.push(r);
    }
    void fx.offsetWidth;
    for (const r of rays) r.classList.add('on');
  }
  spawning = true;
  last = performance.now();
  if (!raf && !document.hidden) raf = requestAnimationFrame(frame);
}

// Stop spawning; what is on screen finishes falling, then the loop stops. With now set, clear at once.
export function endCelebration(now = false) {
  if (!fxStats.running) return;
  if (now) finish(); else stopSpawning();
}
