// Seasons (table backgrounds) and card backs. Painted art listed in art/manifest.json wins; a missing season falls
// back to the code-drawn scene below, a missing back to a plain card in its colour (backImage).
//
// art/manifest.json:  { "seasons": { "winter": "season-winter.webp", ... },
//                       "backs":   { "frost": "back-frost.webp", ... } }
// A back may also be { "file": "back-frost.webp", "label": "Frost" }; otherwise the label comes from the name.
// The card faces' atlases (art/cards/deck.webp, and courts-simple.webp for Simple courts) are not listed here:
// js/faces.js loads them and handles their fallbacks.

export const SEASONS = ['spring', 'summer', 'fall', 'winter'];
export const SEASON_LABEL = { auto: 'Automatic', spring: 'Spring', summer: 'Summer', fall: 'Fall', winter: 'Winter' };

export function seasonFor(date = new Date()) {
  const m = date.getMonth(); // 0 = Jan
  if (m >= 2 && m <= 4) return 'spring';
  if (m >= 5 && m <= 7) return 'summer';
  if (m >= 8 && m <= 10) return 'fall';
  return 'winter';
}

let manifest = { seasons: {}, backs: {} };

export async function loadManifest() {
  try {
    const r = await fetch('art/manifest.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    const m = await r.json();
    manifest = { seasons: m.seasons || {}, backs: m.backs || {} };
  } catch (e) {
    manifest = { seasons: {}, backs: {} };
  }
  return manifest;
}

const svgURL = svg => 'url("data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) + '")';
// Painted files as absolute URLs. A relative url() inside the --back-img custom property would resolve against
// css/style.css (css/art/...), so build it from the page's own address, which also holds in a subfolder.
const artHref = file => new URL('art/' + file, document.baseURI).href;
const artURL = file => 'url("' + artHref(file) + '")';
const titleCase = s => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const f1 = n => Math.round(n * 10) / 10;

// ---- code-drawn seasons ------------------------------------------------------------------------------------------

const PAL = {
  spring: {
    sky: ['#f6c9c4', '#f8e3cf', '#e5efd2'], glow: ['#fff6dc', 1250, 230], mist: '#f7f0e2',
    hills: ['#c9dcb0', '#a9c98f', '#86b073', '#5f8f59'], trunk: '#6b4f3f',
    canopy: ['#7fae6a', '#94bf78', '#6a9a5c'], bloom: ['#f7b6c8', '#fbd3df', '#ffffff', '#f29ab3'],
    dots: ['#f7b6c8', '#fde3ea', '#a8b8f0'], dotKind: 'petal', seed: 11,
  },
  summer: {
    sky: ['#8cc4e3', '#cfe6e4', '#f6e7b4'], glow: ['#fff3c2', 1220, 260], mist: '#f8f1d8',
    hills: ['#b9d48a', '#94c06d', '#6fa653', '#4c8443'], trunk: '#5c4433',
    canopy: ['#4f8a3e', '#5f9c48', '#3f7535'], bloom: ['#f6d25a', '#ffffff', '#e98b6d'],
    dots: ['#fff3a8', '#ffe27a'], dotKind: 'firefly', seed: 23,
  },
  fall: {
    sky: ['#e9a77a', '#f3c99a', '#f5dfb9'], glow: ['#ffe2b0', 340, 220], mist: '#f6e5cc',
    hills: ['#d7a86e', '#c4834f', '#a9633b', '#7d4a2e'], trunk: '#4e3427',
    canopy: ['#d4672f', '#e39a3b', '#b8452b', '#c98a2e'], bloom: ['#f2c14e', '#a63a22'],
    dots: ['#d4672f', '#e8a23f', '#b8452b'], dotKind: 'leaf', seed: 37,
  },
  winter: {
    sky: ['#3a4a7a', '#7d8fb8', '#d9dfee'], glow: ['#fdf8e6', 1260, 120], mist: '#e9eef8',
    hills: ['#dfe6f2', '#c9d4ea', '#b4c2e0', '#9aaad3'], trunk: '#2f3a52',
    canopy: ['#2e4a56', '#36575f', '#284049'], bloom: ['#ffffff'],
    dots: ['#ffffff', '#f2f6ff'], dotKind: 'snow', seed: 53,
  },
};

function hillPath(r, base, amp, w = 1600, H = 1000) {
  const ph1 = r() * 6.28, ph2 = r() * 6.28, f1_ = 0.002 + r() * 0.002, f2 = 0.006 + r() * 0.004;
  let d = 'M-20 ' + H + 'L-20 ' + f1(base);
  for (let x = -20; x <= w + 20; x += 40) {
    const y = base + amp * Math.sin(x * f1_ + ph1) + amp * 0.35 * Math.sin(x * f2 + ph2);
    d += 'L' + x + ' ' + f1(y);
  }
  return d + 'L' + (w + 20) + ' ' + H + 'Z';
}

function pine(x, base, h, col, snow) {
  const w = h * 0.42;
  let s = `<rect x="${f1(x - h * 0.03)}" y="${f1(base - h * 0.12)}" width="${f1(h * 0.06)}" height="${f1(h * 0.14)}" fill="#2a2630"/>`;
  for (let k = 0; k < 4; k++) {
    const top = base - h + k * h * 0.2, bot = top + h * 0.38, ww = w * (0.45 + k * 0.2);
    s += `<path d="M${f1(x)} ${f1(top)}L${f1(x + ww)} ${f1(bot)}L${f1(x - ww)} ${f1(bot)}Z" fill="${col}"/>`;
    if (snow) s += `<path d="M${f1(x)} ${f1(top)}L${f1(x + ww * 0.45)} ${f1(top + h * 0.17)}Q${f1(x)} ${f1(top + h * 0.12)} ${f1(x - ww * 0.45)} ${f1(top + h * 0.17)}Z" fill="#f4f7ff"/>`;
  }
  return s;
}

function broadTree(r, x, base, h, p) {
  const tw = h * 0.06;
  let s = `<path d="M${f1(x - tw)} ${base}L${f1(x - tw * 0.5)} ${f1(base - h * 0.55)}L${f1(x + tw * 0.5)} ${f1(base - h * 0.55)}L${f1(x + tw)} ${base}Z" fill="${p.trunk}"/>`;
  const cx = x, cy = base - h * 0.68, R = h * 0.36;
  for (let k = 0; k < 9; k++) {
    const a = r() * 6.28, d = r() * R * 0.7;
    s += `<circle cx="${f1(cx + Math.cos(a) * d)}" cy="${f1(cy + Math.sin(a) * d * 0.75)}" r="${f1(R * (0.45 + r() * 0.3))}" fill="${p.canopy[k % p.canopy.length]}"/>`;
  }
  for (let k = 0; k < 26; k++) {
    const a = r() * 6.28, d = r() * R;
    s += `<circle cx="${f1(cx + Math.cos(a) * d)}" cy="${f1(cy + Math.sin(a) * d * 0.8)}" r="${f1(3 + r() * 5)}" fill="${p.bloom[k % p.bloom.length]}" opacity=".85"/>`;
  }
  return s;
}

// Hanging boughs along the top edge, with leaves/blossoms (or snow) on them.
function boughs(r, p, season, W = 1600) {
  let s = '';
  const sides = [[-30, 1], [W + 30, -1]];
  const reach = W / 1600;
  for (const [x0, dir] of sides) {
    for (let b = 0; b < 3; b++) {
      const y0 = 20 + b * 70 + r() * 30, len = (300 + r() * 220) * Math.max(reach, 0.75);
      const x1 = x0 + dir * len, y1 = y0 + 60 + r() * 90;
      const cx = x0 + dir * len * 0.5, cy = y0 - 40 + r() * 30;
      s += `<path d="M${x0} ${f1(y0)}Q${f1(cx)} ${f1(cy)} ${f1(x1)} ${f1(y1)}" stroke="${p.trunk}" stroke-width="${f1(9 - b * 2)}" fill="none" stroke-linecap="round"/>`;
      for (let k = 0; k < 22; k++) {
        const t = r(), u = 1 - t;
        const px = u * u * x0 + 2 * u * t * cx + t * t * x1, py = u * u * y0 + 2 * u * t * cy + t * t * y1;
        const col = season === 'winter' ? '#f4f7ff' : (k % 3 ? p.canopy[k % p.canopy.length] : p.bloom[k % p.bloom.length]);
        const rr = season === 'winter' ? 5 + r() * 6 : 7 + r() * 9;
        s += `<ellipse cx="${f1(px + (r() - 0.5) * 18)}" cy="${f1(py + 6 + r() * 10)}" rx="${f1(rr)}" ry="${f1(rr * 0.7)}" fill="${col}"/>`;
      }
    }
  }
  return s;
}

// A fine spider web in the top-left corner: the gossamer of the name.
function web(x, y, R, op) {
  let s = `<g stroke="#fffaf0" stroke-width="1.4" fill="none" opacity="${op}">`;
  const spokes = 9;
  for (let k = 0; k < spokes; k++) {
    const a = (k / (spokes - 1)) * Math.PI / 2;
    s += `<path d="M${x} ${y}L${f1(x + Math.cos(a) * R)} ${f1(y + Math.sin(a) * R)}"/>`;
  }
  for (let ring = 1; ring <= 7; ring++) {
    const rr = (R * ring) / 7.5;
    let d = '';
    for (let k = 0; k < spokes; k++) {
      const a = (k / (spokes - 1)) * Math.PI / 2;
      const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
      d += (k ? 'Q' + f1(x + Math.cos(a - 0.1) * rr * 0.9) + ' ' + f1(y + Math.sin(a - 0.1) * rr * 0.9) + ' ' : 'M') + f1(px) + ' ' + f1(py);
    }
    s += `<path d="${d}"/>`;
  }
  return s + '</g>';
}

function dots(r, p, W = 1600, H = 1000) {
  let s = '';
  for (let k = 0; k < 110; k++) {
    // keep the middle calm: most dots near the edges
    const e = W * 0.24;
    let x = r() * W;
    if (x > e && x < W - e && r() < 0.75) x = r() < 0.5 ? r() * e : W - e + r() * e;
    const y = r() * H, col = p.dots[k % p.dots.length];
    if (p.dotKind === 'snow') s += `<circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(1.5 + r() * 3.5)}" fill="${col}" opacity="${f1(0.5 + r() * 0.5)}"/>`;
    else if (p.dotKind === 'firefly') { if (y > H - 550) s += `<circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(2 + r() * 3)}" fill="${col}" opacity=".8"/><circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(8 + r() * 6)}" fill="${col}" opacity=".18"/>`; }
    else s += `<ellipse cx="${f1(x)}" cy="${f1(y)}" rx="${f1(4 + r() * 4)}" ry="${f1(2 + r() * 2)}" fill="${col}" opacity=".8" transform="rotate(${Math.round(r() * 180)} ${f1(x)} ${f1(y)})"/>`;
  }
  return s;
}

// Landscape scenes are 1600x1000; portrait screens get a 1000x1600 version so the edge trees stay in view.
function sceneSVG(season, portrait) {
  const p = PAL[season], r = rng(p.seed);
  const W = portrait ? 1000 : 1600, H = portrait ? 1600 : 1000, dy = H - 1000;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.sky[0]}"/><stop offset=".55" stop-color="${p.sky[1]}"/><stop offset="1" stop-color="${p.sky[2]}"/></linearGradient>
<radialGradient id="glow"><stop offset="0" stop-color="${p.glow[0]}" stop-opacity="1"/><stop offset=".25" stop-color="${p.glow[0]}" stop-opacity=".7"/><stop offset="1" stop-color="${p.glow[0]}" stop-opacity="0"/></radialGradient>
<radialGradient id="mist" cx=".5" cy=".55" r=".55"><stop offset="0" stop-color="${p.mist}" stop-opacity=".5"/><stop offset="1" stop-color="${p.mist}" stop-opacity="0"/></radialGradient>
<radialGradient id="vig" cx=".5" cy=".5" r=".75"><stop offset=".6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#1a0f08" stop-opacity=".35"/></radialGradient>
</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>
<circle cx="${f1(p.glow[1] * W / 1600)}" cy="170" r="${p.glow[2] * 2.2}" fill="url(#glow)"/>
<circle cx="${f1(p.glow[1] * W / 1600)}" cy="170" r="${f1(p.glow[2] * 0.28)}" fill="${p.glow[0]}"/>`;
  p.hills.forEach((col, i) => { s += `<path d="${hillPath(r, 470 + dy + i * 120, 40 + i * 12, W, H)}" fill="${col}"/>`; });
  s += `<rect width="${W}" height="${H}" fill="url(#mist)"/>`;
  // trees along the left and right edges, smaller toward the middle
  const xs = [40, 150, 260, W - 260, W - 150, W - 40];
  for (const x of xs) {
    const edge = Math.min(x, W - x);
    const h = 520 - edge * 0.9 + r() * 80, base = H - r() * 60;
    s += season === 'winter' ? pine(x, base, h, p.canopy[Math.floor(r() * 3)], true) : broadTree(r, x, base, h, p);
  }
  s += boughs(r, p, season, W);
  s += web(0, 0, 230, season === 'winter' ? 0.55 : 0.45);
  s += dots(r, p, W, H);
  s += `<rect width="${W}" height="${H}" fill="url(#vig)"/></svg>`;
  return s;
}

const sceneCache = {};
export function sceneImage(season, portrait = false) {
  const k = season + (portrait ? '-p' : '');
  if (!sceneCache[k]) sceneCache[k] = svgURL(sceneSVG(season, portrait));
  return sceneCache[k];
}

// ---- code-drawn card backs ---------------------------------------------------------------------------------------

const CODE_BACKS = [
  { name: 'lattice', label: 'Frost Lattice' },
  { name: 'bluebell', label: 'Bluebell' },
  { name: 'sunburst', label: 'Honey Sun' },
  { name: 'ember', label: 'Ember Leaf' },
];

function frame(base, inner, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 250 350"><rect width="250" height="350" rx="18" fill="${base}"/>${body}` +
    `<rect x="11" y="11" width="228" height="328" rx="12" fill="none" stroke="${inner}" stroke-width="4"/>` +
    `<rect x="19" y="19" width="212" height="312" rx="8" fill="none" stroke="${inner}" stroke-width="1.5" opacity=".7"/></svg>`;
}

function backSVG(name) {
  if (name === 'lattice') {
    let flake = '';
    for (let k = 0; k < 6; k++) {
      const a = k * 60;
      flake += `<g transform="rotate(${a} 125 175)"><path d="M125 175V115M125 135l-12-12M125 135l12-12M125 152l-9-9M125 152l9-9" stroke="#f3f7ff" stroke-width="4" stroke-linecap="round" fill="none"/></g>`;
    }
    return frame('#2e4670', '#e9eefb',
      `<defs><pattern id="l" width="28" height="28" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0H28M0 0V28" stroke="#9fb6e0" stroke-width="1.6" opacity=".55"/><circle cx="14" cy="14" r="1.8" fill="#dfe8fb" opacity=".7"/></pattern></defs>` +
      `<rect x="19" y="19" width="212" height="312" rx="8" fill="url(#l)"/><circle cx="125" cy="175" r="72" fill="#2e4670" stroke="#c9d6f2" stroke-width="2"/>${flake}`);
  }
  if (name === 'bluebell') {
    const fl = (x, y, s, c) => {
      let p = '';
      for (let k = 0; k < 5; k++) { const a = k * 72 * Math.PI / 180; p += `<circle cx="${f1(x + Math.cos(a) * s)}" cy="${f1(y + Math.sin(a) * s)}" r="${f1(s * 0.75)}" fill="${c}"/>`; }
      return p + `<circle cx="${x}" cy="${y}" r="${f1(s * 0.55)}" fill="#f6e7a6"/>`;
    };
    let body = `<defs><pattern id="b" width="42" height="42" patternUnits="userSpaceOnUse">${fl(10, 10, 4, '#b9c6f2')}${fl(31, 31, 4, '#e3d1f0')}</pattern></defs><rect x="19" y="19" width="212" height="312" rx="8" fill="url(#b)" opacity=".85"/>`;
    body += `<ellipse cx="125" cy="175" rx="62" ry="80" fill="#55764f" stroke="#eef3df" stroke-width="2.5"/>`;
    body += `<path d="M125 240C120 205 118 180 125 140" stroke="#cfe0b8" stroke-width="3" fill="none"/>`;
    for (const [x, y] of [[106, 150], [138, 168], [110, 192], [140, 212], [122, 128]]) body += `<path d="M${x - 9} ${y}q9 22 18 0q-9-8-18 0z" fill="#9fb2ee" stroke="#e6ecfb" stroke-width="1"/>`;
    return frame('#5a7c58', '#f1f4e4', body);
  }
  if (name === 'sunburst') {
    let rays = '';
    for (let k = 0; k < 24; k++) rays += `<path d="M125 175L${f1(125 + Math.cos(k * Math.PI / 12) * 220)} ${f1(175 + Math.sin(k * Math.PI / 12) * 220)}L${f1(125 + Math.cos((k + 0.5) * Math.PI / 12) * 220)} ${f1(175 + Math.sin((k + 0.5) * Math.PI / 12) * 220)}Z" fill="${k % 2 ? '#e7a93c' : '#d38d2a'}"/>`;
    return frame('#c98a2c', '#fff3d2',
      `<defs><clipPath id="c"><rect x="19" y="19" width="212" height="312" rx="8"/></clipPath></defs><g clip-path="url(#c)">${rays}</g>` +
      `<circle cx="125" cy="175" r="46" fill="#fbe3a0" stroke="#fff6dc" stroke-width="4"/><circle cx="125" cy="175" r="30" fill="#f6c95c"/>`);
  }
  // ember
  const leaf = (x, y, s, a, c) => `<g transform="translate(${x} ${y}) rotate(${a}) scale(${s})"><path d="M0-20C12-12 12 8 0 20C-12 8-12-12 0-20z" fill="${c}"/><path d="M0-18V20" stroke="#5a2414" stroke-width="1.2"/></g>`;
  const r = rng(5);
  let body = '';
  for (let k = 0; k < 34; k++) body += leaf(f1(28 + r() * 194), f1(30 + r() * 290), f1(0.45 + r() * 0.35), Math.round(r() * 360), ['#e39a3b', '#c8582d', '#f0c15a'][k % 3]);
  body = `<g opacity=".75">${body}</g><circle cx="125" cy="175" r="58" fill="#8b3a22" stroke="#f6dfb8" stroke-width="2.5"/>` + leaf(125, 175, 2.3, 20, '#e8892f');
  return frame('#8b3a22', '#f6dfb8', body);
}

const backCache = {};
function codeBackImage(name) {
  if (!backCache[name]) backCache[name] = svgURL(backSVG(name));
  return backCache[name];
}

// All backs on offer: painted ones from the manifest first, then the code-drawn ones.
export function listBacks() {
  const out = [];
  for (const [name, v] of Object.entries(manifest.backs)) {
    const file = typeof v === 'string' ? v : v && v.file;
    if (!file) continue;
    out.push({ name, label: (v && v.label) || titleCase(name), image: artURL(file), src: artHref(file), painted: true });
  }
  for (const b of CODE_BACKS) if (!manifest.backs[b.name]) out.push({ ...b, image: codeBackImage(b.name), painted: false });
  return out;
}

export function defaultBack() { return listBacks()[0].name; }

// Each back's main colour (painted ones sampled from their files), for the face-down cards in Settings > Phone layout
const BACK_COLOR = {
  blossom: '#94444c', oak: '#4a5230', harvest: '#73322a', frost: '#3d4f62', web: '#35314f', tree: '#b2a284',
  lattice: '#2e4670', bluebell: '#5a7c58', sunburst: '#c98a2c', ember: '#8b3a22',
};
export function backColor(name) {
  const b = listBacks().find(x => x.name === name) || listBacks()[0];
  return BACK_COLOR[b.name] || '#6b3a30';
}

// A painted back's fallback: a plain card in that back's own colour inside the cream frame, no pattern. It shows if
// the file is missing, or for a moment before the file is decoded, and then reads as the same card.
const plainCache = {};
function plainBackImage(name) {
  const col = BACK_COLOR[name] || '#6b3a30';
  if (!plainCache[col]) plainCache[col] = svgURL(frame(col, '#f3e6c8', ''));
  return plainCache[col];
}

export function backImage(name) {
  const b = listBacks().find(x => x.name === name) || listBacks()[0];
  // a painted back sits over its plain fallback, so a missing file still shows a back
  return b.painted ? b.image + ', ' + plainBackImage(b.name) : b.image;
}

// Load and decode a painted back's file before cards show it, so a deal draws it from the first frame. Resolves
// true once decoded, false if the file fails or `ms` passes first, so a missing file never holds the game up.
// The Image objects stay here so the browser keeps the file in its memory cache; each call decodes again, because
// a browser may drop the decoded copy while no face-down card is on screen (the end of a game).
const backImgs = new Map();   // file URL -> Image
export function backReady(name, ms = 1500) {
  const b = listBacks().find(x => x.name === name) || listBacks()[0];
  if (!b || !b.painted) return Promise.resolve(true);
  let img = backImgs.get(b.src);
  if (!img) { img = new Image(); img.src = b.src; backImgs.set(b.src, img); }
  const loaded = img.decode ? img.decode()
    : img.complete && img.naturalWidth ? Promise.resolve()
    : new Promise((ok, no) => { img.addEventListener('load', ok, { once: true }); img.addEventListener('error', no, { once: true }); });
  return Promise.race([loaded.then(() => true, () => false), new Promise(done => setTimeout(() => done(false), ms))]);
}

export function seasonImage(season, portrait = false) {
  const v = manifest.seasons[season];
  const file = typeof v === 'string' ? v : v && v.file;
  return file ? `${artURL(file)}, ${sceneImage(season, portrait)}` : sceneImage(season, portrait);
}

export function resolveSeason(choice) { return SEASONS.includes(choice) ? choice : seasonFor(); }

const isPortrait = () => window.innerHeight > window.innerWidth * 1.1;
let lastSettings = null, lastPortrait = null;
window.addEventListener('resize', () => {
  if (lastSettings && isPortrait() !== lastPortrait) applyArt(lastSettings);
});

export function applyArt(settings) {
  const season = resolveSeason(settings.season);
  const scene = document.getElementById('scene');
  lastSettings = settings; lastPortrait = isPortrait();
  scene.style.backgroundImage = seasonImage(season, lastPortrait);
  document.documentElement.style.setProperty('--back-img', backImage(settings.back));
  return season;
}
