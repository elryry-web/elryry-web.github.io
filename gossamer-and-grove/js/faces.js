// Card faces in a classic style: ivory paper, a large serif index in two corners, standard pip layouts, an
// ornate Ace of Spades and double-ended court cards inside a rectangular frame.
//
// Painted deck (the default): every face is one cell of art/cards/deck.webp, an atlas of 13 columns (A, 2..10, J, Q,
// K) by 4 rows in the order Hearts, Diamonds, Clubs, Spades, each cell 200 x 280 px (5:7) with transparent corners.
// faceHTML() returns <div class="gf gf-paint"> showing that cell as a background. The atlas starts loading when the
// sprite installs; if it fails, every painted face in the document is swapped for the code-drawn face below and
// later calls return code faces. ?faces=code in the page URL, or opts.painted === false, forces the code faces.
// tools/cut-deck.html rebuilds the atlas from the sheets in art/src/deck/.
//
// Simple cards (setSimple(true), from Settings): A to 10 become plain stock with a large index and one big pip;
// J, Q and K keep their face, painted or code-drawn, with the large index on a patch of that stock over each
// corner. Both work with either deck. See BIG below. A painted Simple court comes from art/cards/courts-simple.webp
// (the 12 courts with their small corner indexes painted out by tools/make-simple-courts.py: 3 columns J, Q, K by
// the same 4 rows), fetched only once Simple is on; until it loads, or if it fails, the court is its deck.webp cell
// under the larger patch that hides the small index.
//
// Code-drawn faces (the fallback):
// faceHTML(card, opts) returns the inner HTML of a card's <div class="face">. Everything drawn in SVG comes from a
// sprite of <symbol>s that installFaceSprite() adds to the document once (faceHTML installs it on first use too;
// the code faces' own symbols join it with the first code face, installCodeSprite),
// so a card is one <svg> holding three <use>s: the art and the two corner indexes. The sprite has its own suit
// shapes (#gf-S, #gf-H, #gf-D, #gf-C) and does not need the sprite in index.html.
//
// Art coordinates are a 100 x 140 card. Court cards (J, Q, K) show the classic double-ended figures from Byron
// Knoll's Vector Playing Cards (CC0), rasterised to art/courts/<rank><suit>.webp (e.g. ks.webp) with the source's
// large corner pips removed. The image fills FRAME, nearly the full card, except a notch in the upper-left and
// lower-right corners where our corner index sits on plain paper; one clip path cuts both the image and the
// placeholder under it, and a single rule follows the notched outline (a Simple court has no notch). The placeholder (rank letter over a band of
// trim, drawn in code) shows only if the image fails to load. opts.court overrides the image URL; opts.court ===
// false draws the placeholder alone.

const RANKS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['S', 'H', 'D', 'C'];
const PAPER = '#fdfaf1';

const SUIT_PATHS = {
  S: 'M50 4C38 24 8 40 8 62c0 14 11 23 23 23 8 0 13-3 16-8-1 8-4 14-11 19h28c-7-5-10-11-11-19 3 5 8 8 16 8 12 0 23-9 23-23C92 40 62 24 50 4z',
  H: 'M50 92C36 78 6 58 6 33 6 18 17 7 31 7c9 0 15 5 19 12 4-7 10-12 19-12 14 0 25 11 25 26 0 25-30 45-44 59z',
  D: 'M50 3 86 50 50 97 14 50z',
  C: 'M50 4c-12 0-21 9-21 21 0 6 2 10 5 14-3-2-7-3-11-3C11 36 3 45 3 57s9 21 21 21c9 0 16-5 20-12-1 11-4 19-12 26h36c-8-7-11-15-12-26 4 7 11 12 20 12 12 0 21-9 21-21s-8-21-20-21c-4 0-8 1-11 3 3-4 5-8 5-14 0-12-9-21-21-21z',
};

// Court frame in card units (100 x 140). The art is 86 x 132 (280 x 430 px images). The notch (nx, ny) is the
// upper-left corner kept clear for the index, which reaches about x = 26.5 (bold Q) and y = 41 (the Q's suit);
// its 180-degree twin is at the lower right.
export const FRAME = { x0: 7, x1: 93, y0: 4, y1: 136, mid: 70, nx: 28.5, ny: 43.5 };
const COURT_OUTLINE = (() => {
  const { x0, x1, y0, y1, nx, ny } = FRAME;
  return `M${nx} ${y0}H${x1}V${140 - ny}H${100 - nx}V${y1}H${x0}V${ny}H${nx}Z`;
})();
// The same frame without the notches, for a Simple court (its patch covers the corners).
const COURT_BOX = `M${FRAME.x0} ${FRAME.y0}H${FRAME.x1}V${FRAME.y1}H${FRAME.x0}Z`;

// Court images by suit and rank, resolved against this module so any page (the game, design sheets) finds them.
const COURT_KEY = { 11: 'j', 12: 'q', 13: 'k' };
const courtURL = (s, rank) => new URL(`../art/courts/${COURT_KEY[rank]}${s.toLowerCase()}.webp`, import.meta.url).href;

// Pip centres for 2..10; pips below the middle (y > 70) are drawn upside down, as on a real deck.
const L = 35, C = 50, R = 65;
const T = 36, B = 104, M = 70;
const Q1 = 58.67, Q3 = 81.33;           // inner rows of the 9 and 10
const PIPS = {
  2: [[C, T], [C, B]],
  3: [[C, T], [C, M], [C, B]],
  4: [[L, T], [R, T], [L, B], [R, B]],
  5: [[L, T], [R, T], [C, M], [L, B], [R, B]],
  6: [[L, T], [R, T], [L, M], [R, M], [L, B], [R, B]],
  7: [[L, T], [R, T], [C, 53], [L, M], [R, M], [L, B], [R, B]],
  8: [[L, T], [R, T], [C, 53], [L, M], [R, M], [C, 87], [L, B], [R, B]],
  9: [[L, T], [R, T], [L, Q1], [R, Q1], [C, M], [L, Q3], [R, Q3], [L, B], [R, B]],
  10: [[L, T], [R, T], [C, 47.3], [L, Q1], [R, Q1], [L, Q3], [R, Q3], [C, 92.7], [L, B], [R, B]],
};

const f = n => +n.toFixed(2);

function pip(s, cx, cy, size) {
  const at = `x="${f(cx - size / 2)}" y="${f(cy - size / 2)}" width="${size}" height="${size}"`;
  // Exactly on the middle line stays upright (the centre pip of 3, 5 and 9).
  const flip = cy > M + 0.5 ? ` transform="rotate(180 ${f(cx)} ${f(cy)})"` : '';
  return `<use href="#gf-${s}" ${at}${flip}/>`;
}

function pipsArt(s, rank) {
  const size = rank >= 9 ? 15 : 17.5;
  return PIPS[rank].map(([x, y]) => pip(s, x, y, size)).join('');
}

function aceArt(s) {
  if (s === 'S') return '<use href="#gf-aceS" x="17" y="37" width="66" height="66"/>';
  return pip(s, 50, 70, 40);
}

// The frame: a single dark rule along the notched outline, as on the source cards.
const frameArt = (d = COURT_OUTLINE) => `<path d="${d}" fill="none" stroke="#2b2622" stroke-width=".85"/>`;

// Placeholder half figure, shown only when the court image fails to load. Drawn in the top half and turned for the
// bottom: the rank letter, large and centred in the lower part, above a band of costume trim near the middle
// line, in the traditional court colours (red, blue, gold, black).
const GOLD = '#e7b43c', BLUE = '#27468f', CRED = '#c3232c';
function halfArt(s, rank) {
  const { x0, x1, mid } = FRAME;
  const red = s === 'H' || s === 'D';
  const bx0 = x0, bw = x1 - x0;                   // the frame's full width (the clip path trims it)
  const by = mid - 8.6;                           // top of the trim band
  let band = `<rect x="${bx0}" y="${by}" width="${f(bw)}" height="7.2" fill="${GOLD}"/>` +
    `<path d="M${bx0} ${by}h${f(bw)}M${bx0} ${f(by + 7.2)}h${f(bw)}" stroke="${BLUE}" stroke-width="1.1"/>`;
  const n = 9, step = bw / n;
  for (let i = 0; i < n; i++) {
    const cx = bx0 + step * (i + 0.5), cy = by + 3.6;
    band += `<path d="M${f(cx)} ${f(cy - 2.4)}l2.4 2.4-2.4 2.4-2.4-2.4z" fill="${i % 2 ? BLUE : CRED}"/>`;
  }
  // The Q's tail drops below the baseline, so the Q sits higher to keep it off the band.
  return band +
    `<text x="50" y="${f(mid - (rank === 12 ? 18.5 : 15))}" text-anchor="middle" font-family="${SERIF}" font-weight="700" font-size="42" fill="${red ? CRED : BLUE}">${RANKS[rank]}</text>`;
}

function courtArt(s, rank) {
  const h = halfArt(s, rank);
  return `<g>${h}</g><g transform="rotate(180 50 70)">${h}</g>`;
}

// Ornate spade for the Ace of Spades: the spade, an inner rule and classic scrollwork cut out in paper colour.
const ACE_SPADE =
  `<path d="${SUIT_PATHS.S}"/>` +
  `<g fill="none" stroke="${PAPER}" stroke-linecap="round" stroke-linejoin="round">` +
  `<path d="${SUIT_PATHS.S}" transform="translate(50 52) scale(.84) translate(-50 -52)" stroke-width="1.3"/>` +
  `<path d="M50 19C45 30 41 38 41 47c0 7 4 11 9 16 5-5 9-9 9-16 0-9-4-17-9-28z" stroke-width="1.5"/>` +
  `<path d="M50 63c-6 3-15 3-20-2-4-4-1-10 4-8 3 1 3 5 0 5M50 63c6 3 15 3 20-2 4-4 1-10-4-8-3 1-3 5 0 5" stroke-width="1.5"/>` +
  `<path d="M50 63v12M45.5 70.5h9" stroke-width="1.4"/>` +
  `<path d="M50 27c-2.5 6-4 11-4 17 0 4 2 7 4 9 2-2 4-5 4-9 0-6-1.5-11-4-17z" fill="${PAPER}" stroke="none"/>` +
  `</g>`;

// Every index is set in one bundled font, Tinos Bold (fonts/tinos-bold-index.woff2: a subset holding only A, J, Q,
// K and the digits; @font-face GGIndex in css/cards.css), so every device draws the same letters at the same widths
// and the layout below can use the font's own metrics. Tinos has Times New Roman's widths, so the fallbacks keep
// the layout close if the font never arrives. fontReady() resolves once it has loaded, or after `ms` regardless;
// main.js waits for it before drawing the first card, so faces don't show in a fallback serif and then change.
const SERIF = `GGIndex,'Times New Roman',Times,serif`;
export const INDEX_FONT = '700 33px GGIndex';
let fontWait = null;
export function fontReady(ms = 1500) {
  if (fontWait) return fontWait;
  const fonts = typeof document !== 'undefined' ? document.fonts : null;
  if (!fonts || !fonts.load) return (fontWait = Promise.resolve(false));
  return (fontWait = Promise.race([
    fonts.load(INDEX_FONT, 'AJQK0123456789').then(list => list.length > 0, () => false),
    new Promise(done => setTimeout(() => done(false), ms)),
  ]));
}

// Corner index in card units: rank (font size 33 = 0.33 of the card width) placed by its baseline, and a small
// suit below it. 10 is squeezed to the width of a wide single letter with textLength.
export const INDEX = { cx: 13.5, size: 33, base: 26, suitY: 29.2, suit: 10.5, tenWidth: 23.5 };
function indexArt(s, rank) {
  const { cx, size, base, suitY, suit, tenWidth } = INDEX;
  const ten = rank === 10 ? ` textLength="${tenWidth}" lengthAdjust="spacingAndGlyphs"` : '';
  // The Q's tail sweeps down to the right of centre, so its suit steps left and down a little to clear it.
  const sx = cx - suit / 2 - (rank === 12 ? 4 : 0), sy = suitY + (rank === 12 ? 1 : 0);
  return `<text x="${cx}" y="${base}" text-anchor="middle" font-family="${SERIF}" font-weight="700" font-size="${size}"${ten}>${RANKS[rank]}</text>` +
    `<use href="#gf-${s}" x="${f(sx)}" y="${f(sy)}" width="${suit}" height="${suit}"/>`;
}

// Simple cards (Settings > Card faces): a larger index for small screens, rank and suit side by side on one line
// so a covered card shows both in a short strip. The painted index is about 13 units of rank over 10 of suit; this
// one is about 22 units of rank (1.65x) with a 16-unit suit just right of it, its centre level with the rank's,
// about 4 to 26 down the card. SIMPLE_UP in ui.js is that height plus a small margin; a squeezed column scales the
// top-left index down to fit (class gf-tl, --ix). J, Q and K are drawn at BIG.court (0.8) of that size, their cap
// tops level with the numbers' (so the baseline rises) and the suit, still 16, level with the letter's middle.
// Every rank's ink starts at the same x (BIG.x), so left edges line up down a stacked column, and its suit follows
// that rank's own advance width plus BIG.gap, so each suit hugs its rank (the suits of a column don't line up).
// The widths are Tinos Bold's own (TINOS), so nothing is measured at run time. A rank wider than BIG.ten (only the
// 10) is squeezed to it with textLength; none is stretched. A number card (A to 10) is plain stock with that index
// in two corners and one pip half the card wide, inside a thin edge (EDGE); a court keeps its face (painted or
// code-drawn) with the index on a patch of the same stock over each corner (CLEAN_PATCH on the cleaned and code
// courts, PATCH on a deck.webp court).
const BIG = { x: 5.5, size: 33, base: 26, gap: 1.5, suit: 16, court: 0.8, ten: 28 };
// Tinos Bold in font units (EM to the em): cap height, and each rank's advance width and left side bearing (where
// its ink starts). The 10 is two digits (no kerning: the subset has no layout features).
const EM = 2048, CAP = 1341;
const TINOS = {
  1: [1479, 20], 2: [1024, 86], 3: [1024, 77], 4: [1024, 28], 5: [1024, 82], 6: [1024, 70], 7: [1024, 117],
  8: [1024, 68], 9: [1024, 56], 10: [2048, 164], 11: [1024, 91], 12: [1593, 100], 13: [1593, 35],
};
// One rank's index in card units: font size, baseline, cap height, where its text starts (x), its advance width
// (adv) and, for a squeezed rank, the textLength it is squeezed to (fit).
function bigRank(rank) {
  const k = rank > 10 ? BIG.court : 1, size = BIG.size * k, u = size / EM;
  const capH = CAP * u, base = BIG.base - CAP * BIG.size / EM + capH;
  let adv = TINOS[rank][0] * u, lsb = TINOS[rank][1] * u, fit = 0;
  if (adv > BIG.ten) { lsb *= BIG.ten / adv; adv = fit = BIG.ten; }
  return { size: f(size), base: f(base), capH, x: BIG.x - lsb, adv, fit };
}
const bigText = (rank, size) =>
  `font-family="${SERIF}" font-weight="700" font-size="${size}">${RANKS[rank]}</text>`;

// The court patches (card units), fitted to the big index's ink in Tinos Bold (glyph outlines and suit paths) with
// a margin of about 2 on its right and below. The courts' ink: the J to 16.8 across and 21.9 down, its suit 19 to
// 34.6 across and to 20.6 down; the Q to 23.6 and its tail to 26, its suit to 41.8; the K to 25.4 and 21.7, its
// suit to 42.6.
// CLEAN_PATCH, on the cleaned courts (courts-simple.webp, no small index under it) and on the code-drawn courts
// (no small index or notch under Simple, codeHTML), one block per rank (the J's and K's rank and the Q's tail sit
// too little below the suit for a step to show):
//   J: 37 x 24.   Q: 44 x 28.   K: 45 x 24.
// In a squeezed column the top-left patch shrinks with its index (--ix); the corner it uncovers is plain paper.
// PATCH, on a deck.webp court (courts-simple.webp not loaded yet, or failed), must also hide the painted court's
// own corner index with about 1.5 to spare: a letter and suit (to 15 across, 35.5 down) and a larger pip beside
// them (to 34.5 across, 37 down), the same in all 12 atlas cells and in both corners. Only its band for the big
// suit follows the smaller court index. By rank:
//   Q, K: a band for the suit and, below it, a leg over the painted pip, which also holds the rank. The band is
//     45.5, the narrowest that leaves room for both rounded inner corners past the leg.
//   J: the suit ends at 34.6, level with the painted pip, so the band and leg are one block.
//   squeezed: a covered card in a squeezed column scales its top-left patch down (--ix), but the painted pip
//     beside it does not shrink, so the top of the pip would show in the strip right of the smaller patch. There
//     the top-left patch also shows this block (.gf-px), wider than the band and taller than any strip shows.
export const CLEAN_PATCH = {
  11: { w: 37, h: 24 },
  12: { w: 44, h: 28 },
  13: { w: 45, h: 24 },
};
export const PATCH = {
  11: { w: 37, h: 39 },
  12: { w: 45.5, h: 23, lw: 36.5, lh: 39 },
  13: { w: 45.5, h: 23, lw: 36.5, lh: 39 },
  squeezed: { w: 53, h: 39 },
};
let simple = false;
export const isSimple = () => simple;
export function setSimple(on) { simple = !!on; if (simple) loadClean(); }

function bigIndexArt(s, rank) {
  const { gap, suit } = BIG, { size, base, capH, x, adv, fit } = bigRank(rank);
  const len = fit ? ` textLength="${f(fit)}" lengthAdjust="spacingAndGlyphs"` : '';
  const sx = x + adv + gap, sy = base - capH / 2 - suit / 2;
  return `<text x="${f(x)}" y="${base}"${len} ${bigText(rank, size)}` +
    `<use href="#gf-${s}" x="${f(sx)}" y="${f(sy)}" width="${suit}" height="${suit}"/>`;
}

// A court's corner patch (one shape of PATCH): card stock inset just inside the painted edge, the outer corner
// following the card's rounded corner, no outline. An L (band w x h, leg lw x lh) or, without lw, a block w x h;
// the inner corners are rounded (ri convex, rc where the band meets the leg). It is filled with #gf-stock, the
// number cards' shading in card units, so each point of the patch is the colour a Simple number card has there.
function patchArt({ w, h, lw, lh }) {
  const i = 1.1, r = 6.9, ri = 5, rc = 4;
  const inner = lw === undefined ? `V${h - ri}A${ri} ${ri} 0 0 1 ${w - ri} ${h}H${i}`
    : `V${h - ri}A${ri} ${ri} 0 0 1 ${w - ri} ${h}H${lw + rc}A${rc} ${rc} 0 0 0 ${lw} ${h + rc}` +
      `V${lh - ri}A${ri} ${ri} 0 0 1 ${lw - ri} ${lh}H${i}`;
  return `<path d="M${i} ${i + r}A${r} ${r} 0 0 1 ${i + r} ${i}H${w}${inner}Z" fill="url(#gf-stock)"/>`;
}

// The number cards' stock, as css/cards.css draws it on .gf-simple: radial-gradient(closest-side, ...) on the
// 100 x 140 card is an ellipse about (50, 70) with radii 50 and 70, so a circle of r 50 stretched 1.4 in y.
const STOCK = `<radialGradient id="gf-stock" gradientUnits="userSpaceOnUse" cx="50" cy="70" r="50" ` +
  `gradientTransform="matrix(1 0 0 1.4 0 -28)"><stop offset="0" stop-color="#fbf7ec"/>` +
  `<stop offset=".6" stop-color="#f9f4e6"/><stop offset="1" stop-color="#f6eedb"/></radialGradient>`;

// A Simple number card's edge, in card units so it scales like the painted deck's (part of deck.webp). The painted
// courts' edge is about one atlas pixel (0.5 unit) of warm tan; this stroke carries the same amount of ink. It is
// inset by half its width and follows the card's rounded corner (8 units, .card > div in style.css).
const EDGE = { w: 0.55, r: 8, color: '#b09679' };
function edgeArt() {
  const { w, r, color } = EDGE, o = w / 2;
  return `<rect x="${o}" y="${o}" width="${f(100 - w)}" height="${f(140 - w)}" rx="${f(r - o)}" fill="none" ` +
    `stroke="${color}" stroke-width="${w}"/>`;
}

let installed = false, codeInstalled = false;

// The hidden sprite's symbols for code-drawn faces only (pips, aces, court placeholders, small indexes, the court
// frames and clips): about 750 of its 940 elements. They go in the first time a code face is drawn (codeHTML), so a
// painted deck, Simple or not, never carries them; every element in the document adds to a full style recalc.
function codeSymbols() {
  let sym = `<symbol id="gf-aceS" viewBox="0 0 100 100">${ACE_SPADE}</symbol>`;
  for (const s of SUITS) {
    sym += `<symbol id="gf-${s}1" viewBox="0 0 100 140">${aceArt(s)}</symbol>`;
    for (let r = 2; r <= 10; r++) sym += `<symbol id="gf-${s}${r}" viewBox="0 0 100 140">${pipsArt(s, r)}</symbol>`;
    for (let r = 11; r <= 13; r++) sym += `<symbol id="gf-${s}${r}" viewBox="0 0 100 140">${courtArt(s, r)}</symbol>`;
    for (let r = 1; r <= 13; r++) sym += `<symbol id="gf-i-${s}${r}" viewBox="0 0 100 140">${indexArt(s, r)}</symbol>`;
  }
  return sym + `<symbol id="gf-fr" viewBox="0 0 100 140">${frameArt()}</symbol>` +
    `<clipPath id="gf-cclip" clipPathUnits="userSpaceOnUse"><path d="${COURT_OUTLINE}"/></clipPath>` +
    `<symbol id="gf-fr-r" viewBox="0 0 100 140">${frameArt(COURT_BOX)}</symbol>` +
    `<clipPath id="gf-cclip-r" clipPathUnits="userSpaceOnUse"><path d="${COURT_BOX}"/></clipPath>`;
}
function installCodeSprite(doc = typeof document !== 'undefined' ? document : null) {
  if (codeInstalled || !doc) return;
  if (!installed) installFaceSprite(doc);
  const sprite = doc.getElementById('gf-sprite');
  if (!sprite) return;
  codeInstalled = true;
  if (doc.getElementById('gf-aceS')) return;      // a sprite already holding them
  const wrap = doc.createElement('div');
  wrap.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg">${codeSymbols()}</svg>`;
  sprite.append(...wrap.firstChild.childNodes);
}

// Adds the hidden sprite of suit shapes and per-card art to the document. Safe to call more than once.
export function installFaceSprite(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || installed || doc.getElementById('gf-sprite')) { installed = !!doc; return; }
  let sym = '';
  for (const s of SUITS) sym += `<symbol id="gf-${s}" viewBox="0 0 100 100"><path d="${SUIT_PATHS[s]}"/></symbol>`;
  for (const s of SUITS) {
    for (let r = 1; r <= 13; r++) sym += `<symbol id="gf-I-${s}${r}" viewBox="0 0 100 140">${bigIndexArt(s, r)}</symbol>`;
  }
  sym += `<defs>${STOCK}</defs>`;
  for (const [k, p] of Object.entries(PATCH)) sym += `<symbol id="gf-patch-${k}" viewBox="0 0 100 140">${patchArt(p)}</symbol>`;
  for (const [k, p] of Object.entries(CLEAN_PATCH)) sym += `<symbol id="gf-patch-c${k}" viewBox="0 0 100 140">${patchArt(p)}</symbol>`;
  sym += `<symbol id="gf-edge" viewBox="0 0 100 140">${edgeArt()}</symbol>`;
  const wrap = doc.createElement('div');
  wrap.innerHTML = `<svg id="gf-sprite" xmlns="http://www.w3.org/2000/svg" width="0" height="0" ` +
    `style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true">${sym}</svg>`;
  doc.body.insertBefore(wrap.firstChild, doc.body.firstChild);
  installed = true;
  if (!PAINTED) installCodeSprite(doc);
  if (typeof Image === 'undefined') return;
  if (PAINTED) {
    // Fetch the atlas now; the court images are fetched only if it fails (then by the code faces themselves).
    const img = new Image(); img.decoding = 'async';
    img.onload = () => { paint = 'ok'; };
    img.onerror = () => fallBack(doc);
    img.src = DECK_URL; preload.push(img);
  } else {
    // Fetch the twelve court images now (about 460 KB), so a court rarely shows its placeholder while loading.
    for (const s of SUITS) for (let r = 11; r <= 13; r++) {
      const img = new Image(); img.decoding = 'async'; img.src = courtURL(s, r); preload.push(img);
    }
  }
}
const preload = [];

// The painted deck: on unless the page URL has ?faces=code. paint is 'pending' until the atlas loads ('ok') or
// fails ('fail'); a failure redraws every painted face already in the document as a code face.
export const DECK_URL = new URL('../art/cards/deck.webp', import.meta.url).href;
const ATLAS_ROW = { H: 0, D: 1, C: 2, S: 3 };
const PAINTED = !(typeof location !== 'undefined' && new URLSearchParams(location.search).get('faces') === 'code');
let paint = 'pending';
function fallBack(doc) {
  paint = 'fail';
  console.warn('Gossamer & Grove: art/cards/deck.webp failed to load; drawing the card faces in code.');
  for (const el of doc.querySelectorAll('.gf-paint')) {
    const next = el.nextElementSibling, over = !!next && next.classList.contains('gf-over');
    const card = { suit: el.dataset.s, rank: +el.dataset.r };
    // a code court has no small index to hide, so it takes the small patch, as with ?faces=code
    if (over && !next.classList.contains('gf-overc')) next.outerHTML = patchHTML(card, true);
    el.outerHTML = codeHTML(card, { noIndex: over });
  }
}

// The cleaned courts for Simple cards (tools/make-simple-courts.py): fetched the first time Simple is on (or a
// Settings preview asks for it). clean is 'idle', then 'pending' until it loads ('ok') or fails ('fail'). A court
// drawn before then is its deck.webp cell under the PATCH shapes; once the file loads, every such court in the
// document is redrawn from it. A failure leaves them as they are.
export const COURTS_URL = new URL('../art/cards/courts-simple.webp', import.meta.url).href;
let clean = 'idle';
function loadClean(doc = typeof document !== 'undefined' ? document : null) {
  if (clean !== 'idle' || !PAINTED || !doc || typeof Image === 'undefined') return;
  clean = 'pending';
  const img = new Image(); img.decoding = 'async';
  img.onload = () => { clean = 'ok'; if (paint !== 'fail') upgrade(doc); };
  img.onerror = () => {
    clean = 'fail';
    console.warn('Gossamer & Grove: art/cards/courts-simple.webp failed to load; Simple courts keep the larger patch.');
  };
  img.src = COURTS_URL; preload.push(img);
}
function upgrade(doc) {
  for (const over of doc.querySelectorAll('.gf-paint:not(.gf-clean) + .gf-over')) {
    const el = over.previousElementSibling, card = { suit: el.dataset.s, rank: +el.dataset.r };
    over.outerHTML = patchHTML(card, true);
    el.outerHTML = paintHTML(card.suit, card.rank, true);
  }
}

// One atlas cell as a background. The images themselves are set in css/cards.css (the same folder as DECK_URL and
// COURTS_URL), so each card carries only its position: deck.webp is 13 x 4 cells, courts-simple.webp (.gf-clean)
// 3 x 4.
function paintHTML(s, rank, cleaned = false) {
  const x = cleaned ? (rank - 11) * 50 : f((rank - 1) * 100 / 12), y = f(ATLAS_ROW[s] * 100 / 3);
  return `<div class="gf gf-paint${cleaned ? ' gf-clean' : ''}" data-s="${s}" data-r="${rank}" ` +
    `style="background-position:${x}% ${y}%"></div>`;
}

const esc = u => String(u).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// card: { id, suit: 'S'|'H'|'D'|'C', rank: 1..13, up }. opts.painted: false for the code-drawn face (true or
// undefined: painted unless ?faces=code or the atlas failed). Code faces only: opts.court (J, Q, K) is another
// image URL for the frame, or false for the code-drawn placeholder alone.
// opts.simple: true or false overrides the Simple cards setting (the Settings previews use it).
export function faceHTML(card, opts = {}) {
  if (!installed) installFaceSprite();
  const simpleOn = opts.simple === undefined ? simple : opts.simple;
  if (simpleOn) loadClean();
  if (simpleOn && card.rank <= 10) return simpleHTML(card);
  const painted = opts.painted !== false && PAINTED && paint !== 'fail';
  if (!simpleOn) return painted ? paintHTML(card.suit, card.rank) : codeHTML(card, opts);
  // a Simple court: the cleaned cell and its small patch once courts-simple.webp is in, else the larger patch; a
  // code court has no small index, so the small patch
  const cleaned = painted && clean === 'ok';
  const html = painted ? paintHTML(card.suit, card.rank, cleaned) : codeHTML(card, { ...opts, noIndex: true });
  return html + patchHTML(card, cleaned || !painted);
}

// Simple number card: plain stock inside its edge (#gf-edge), the large index top left and turned bottom right,
// one pip in the middle. The top-left index (.gf-tl) shrinks by --ix when its column squeezes (css/cards.css, ui.js
// fan()).
function simpleHTML(card) {
  const s = card.suit, id = `gf-I-${s}${card.rank}`;
  const tone = s === 'H' || s === 'D' ? 'gf-sred' : 'gf-sblack';
  return `<div class="gf gf-simple ${tone}"><svg class="gf-art" viewBox="0 0 100 140"><use href="#gf-edge"/><use class="gf-tl" href="#${id}"/>` +
    `<use href="#${id}" transform="rotate(180 50 70)"/><use href="#gf-${s}" x="27" y="50" width="46" height="46"/></svg></div>`;
}

// Simple court: the large index on a patch of stock over both corners of the court's own face. It sits beside the
// face's .gf, so the atlas fallback (which swaps .gf-paint for a code face) can find and keep it. The top-left patch
// and index shrink together (.gf-tl).
//   small (a courts-simple.webp cell or a code court, .gf-overc): the CLEAN_PATCH shape for the rank, nothing more.
//   otherwise (a deck.webp cell): the rank's PATCH shape, and the squeezed block (.gf-px) that fades in under the
//   top-left patch while --ix is below 1.
function patchHTML(card, small) {
  const s = card.suit, id = `gf-I-${s}${card.rank}`;
  const tone = s === 'H' || s === 'D' ? 'gf-sred' : 'gf-sblack';
  const shape = small ? `c${card.rank}` : card.rank;
  const one = `<use href="#gf-patch-${shape}"/><use href="#${id}"/>`;
  const px = small ? '' : '<use class="gf-px" href="#gf-patch-squeezed"/>';
  return `<svg class="gf-over${small ? ' gf-overc' : ''} ${tone}" viewBox="0 0 100 140"><g class="gf-tl">${px}${one}</g>` +
    `<g transform="rotate(180 50 70)">${one}</g></svg>`;
}

// opts.noIndex leaves out the small corner indexes (a Simple court, whose patch covers the corners). A court then
// has no notch either: its frame and clip are the plain rectangle, and the image's own corner is blank paper.
function codeHTML(card, opts) {
  installCodeSprite();
  const s = card.suit, rank = card.rank;
  const red = s === 'H' || s === 'D';
  const court = rank > 10;
  const ix = opts.noIndex ? '' : `<use href="#gf-i-${s}${rank}"/><use href="#gf-i-${s}${rank}" transform="rotate(180 50 70)"/>`;
  let html = `<div class="gf gf-code gf-${red ? 'red' : 'black'}${court ? ' gf-court' : ''}">`;
  if (court) {
    // The image is opaque and covers the placeholder; if it fails to load, the placeholder shows instead.
    const { x0, x1, y0, y1 } = FRAME;
    const src = opts.court === false ? '' : esc(opts.court || courtURL(s, rank));
    const img = src ? `<image href="${src}" x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" preserveAspectRatio="none"/>` : '';
    const box = opts.noIndex ? '-r' : '';
    html += `<svg class="gf-art" viewBox="0 0 100 140"><g clip-path="url(#gf-cclip${box})"><use href="#gf-${s}${rank}"/>${img}</g>` +
      `<use href="#gf-fr${box}"/>${ix}</svg>`;
  } else {
    html += `<svg class="gf-art" viewBox="0 0 100 140"><use href="#gf-${s}${rank}"/>${ix}</svg>`;
  }
  return html + '</div>';
}
