// The table: card elements, layout, drag and tap, animations. Cards are DOM elements placed with transforms;
// nothing runs per frame unless a finger is dragging.
//
// Layout: ten columns under the top bar (or two rows of five on a phone in portrait); a bottom row with eight
// foundation slots (completed runs, King face up) and the stock, a fan of real card backs at the right. Bottom-row
// cards are the same elements, scaled down.
import * as E from './engine.js';
import { faceHTML, isSimple } from './faces.js';

const SLOP = 9;        // px a finger may wander before a tap becomes a drag
// Stacking. A settled card sits at 10 + its place in the column. A card that changes pile (a move, deal, undo or
// run removal) or slides back from a drop flies at Z_FLY and up, above every settled card, from the moment it
// leaves until its own flight has ended; a later departure flies above an earlier one. A dragged run sits at Z_DRAG.
const Z_FLY = 1000, Z_DRAG = 100000;
const FLY_MS = 850;    // longer than any card transition (MOVE_MS, DEAL_MS, RUN_MS); a departure delay comes on top
const MOVE_MS = 220, DEAL_MS = 300, RUN_MS = 380;
const DEAL_GAP = 36, STOCK_GAP = 70, RUN_GAP = 50, BACK_GAP = 40;   // ms between departures
const BEAT = 160;      // ms between the cards that finish a run landing and the run lifting off
const FLIP_MS = 320;   // the turn, .card.flip in style.css
const UNCOVER = 0.7;   // a card turns face up once the cards leaving it are this far through their flight
// Face-up spacing in a column, against the card width: the painted index shows in 0.38. The Simple cards' one-line
// index (faces.js BIG) is drawn from 4 to 26.4 down a 100-wide card (Tinos Bold's ink; the smaller court letters
// end higher, the Q's tail at 26), so SIMPLE_UP is 0.30: the index and a margin of about 3.6 units. When a
// Simple column squeezes, its face-down cards go to their thin band first; then the face-up step shrinks, and each
// covered face-up card's top-left index scales by the same ratio (--ix, css/cards.css), down to IX_MIN. A court's
// top-left patch scales with it; the cleaned and code courts' corner is plain paper. Only a court on deck.webp adds a block
// (faces.js PATCH.squeezed, 39 units tall before scaling) that runs the full height of the strip, since the painted
// pip beside it doesn't shrink.
export const UP = 0.38;
const SIMPLE_UP = 0.30, IX_MIN = 0.45;
// A tall, narrow screen lays the columns out in two rows of five when that makes the cards at least this much wider.
const TWO_GAIN = 1.3, PHONE_W = 500;
// On a phone (short side under PHONE_W, so landscape too) every column's card stays EDGE px in from each side of
// the screen (#table spans it), clear of Android's edge swipe for Back. The bottom row (taps only) isn't held to
// it: in one row it stays under the columns, in two rows it keeps one row's places without the margin.
const EDGE = 28;
// The clear space from the bottom of the top bar's buttons to the top of the columns, so a finger reaching for the top
// of a column doesn't catch a button: TOP_GAP on tablets and desktops, PHONE_TOP_GAP on phones. BAR_PAD of it is
// #bar's bottom padding (style.css), which takes no touches; the rest is the table's own top margin.
const TOP_GAP = 16, PHONE_TOP_GAP = 12, BAR_PAD = 3;
// (a hidden webview can report a 0x0 screen: that isn't a phone)
export const isPhone = () => {
  const m = typeof screen === 'undefined' ? 0 : Math.min(screen.width, screen.height);
  return m > 0 && m < PHONE_W;
};
// Narrows the gaps (and if need be the cards) so n columns of colW, their cards cw wide, span at most W less EDGE
// each side; unchanged unless they reach past it or this isn't a phone. Returns [cw, colW].
function edgeFit(W, n, cw, colW) {
  const span = W - 2 * EDGE;
  if (!isPhone() || (n - 1) * colW + cw <= span) return [cw, colW];
  cw = Math.max(30, Math.min(cw, Math.floor(span / ((n - 1) / 0.92 + 1))));   // a card is at most 0.92 of a column
  return [cw, Math.min(cw / 0.88, (span - cw) / (n - 1))];
}

// The geometry a W x H table would get in one row (rows 1) or two (forced), without a Board: Settings > Phone
// layout draws its previews from it
export function tableGeometry(W, H, rows) {
  const b = Object.create(Board.prototype);
  b.table = { clientWidth: W, clientHeight: H };
  return rows === 1 ? b.oneRow() : b.twoRows(b.oneRow(false), true);
}

export class Board {
  constructor(table, h) {
    this.table = table;
    this.h = h;                 // { getState, onMove(from, index, to) -> bool, onDeal(), isLocked() }
    this.cards = [];            // DOM element by card id
    this.pos = [];              // last placed "x,y,scale" by id
    this.where = [];            // pile of each card at the last render: 'c0'..'c9', 's' (stock) or 'd' (done)
    this.zTimer = 0;
    this.stageT = 0;            // a finished run waiting to lift off once the move that made it has landed
    this.seq = 0;               // order of flights still in the air; the latest is on top
    this.busyUntil = 0;         // input waits while a deal lands or a finished run goes to its slot
    this.drag = null;
    this.rows = 2;              // 1: a phone keeps one row (Settings > Phone layout); ignored off phones
    this.slots = [];
    for (let c = 0; c < 10; c++) this.slots.push(this.add('div', 'slot'));
    this.fslots = [];
    for (let k = 0; k < 8; k++) {
      const f = this.add('div', 'fslot');
      f.innerHTML = '<svg class="sf" viewBox="0 0 100 140" preserveAspectRatio="none"><use href="#i-slot"/></svg>' +
        '<svg class="sp" viewBox="0 0 100 120"><use href="#i-spider"/></svg>';
      this.fslots.push(f);
    }
    this.stockBtn = this.add('button', 'stock');
    this.stockBtn.innerHTML = '<span class="outline"></span><span class="tag"></span>';
    this.hl = [this.add('div', 'hl'), this.add('div', 'hl to')];
    this.hlTimer = 0;
    table.addEventListener('pointerdown', e => this.down(e));
    table.addEventListener('pointermove', e => this.move(e));
    table.addEventListener('pointerup', e => this.up(e));
    table.addEventListener('pointercancel', e => this.cancel(e));
    table.addEventListener('contextmenu', e => e.preventDefault());
    this.stockBtn.addEventListener('click', () => this.h.onDeal());
    let rt = 0;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => this.render(true), 80); });
  }

  add(tag, cls) {
    const el = document.createElement(tag);
    el.className = cls;
    this.table.appendChild(el);
    return el;
  }

  busy() { return performance.now() < this.busyUntil; }

  // Build the 104 card elements for a new state. With deal set, the 54 table cards fly out of the stock.
  setGame(state, deal = false) {
    for (const el of this.cards) if (el) { clearTimeout(el._flipT); clearTimeout(el._raiseT); clearTimeout(el._underT); el.remove(); }
    this.cards = [];
    this.pos = [];
    this.where = [];
    this.busyUntil = 0;
    clearTimeout(this.stageT);
    this.clearHint();
    const all = [...state.tableau.flat(), ...state.stock.flat(), ...state.done.flat()];
    const frag = document.createDocumentFragment();
    for (const c of all) {
      const el = document.createElement('div');
      el.className = 'card';
      el.dataset.id = c.id;
      el.innerHTML = `<div class="face">${faceHTML(c)}</div><div class="back"></div>`;
      // the turn ends with the face's own animation; the face and back show by which way they point, not a timer
      el.addEventListener('animationend', e => { if (e.animationName === 'turn-face') el.classList.remove('flip'); });
      this.cards[c.id] = el;
      frag.appendChild(el);
    }
    this.table.insertBefore(frag, this.stockBtn);
    this.render(true);
    if (!deal) return;
    // start every table card face down on top of the stock, then let render() send them out
    const g = this.g, sp = this.stockSpot(g, state.stock.length, 0);
    this.table.classList.add('noanim');
    for (const col of state.tableau) {
      for (const c of col) {
        const el = this.cards[c.id];
        el._up = false;
        el.classList.remove('up', 'under');
        el.style.zIndex = 9;
        el.style.transform = `translate3d(${sp.x}px,${sp.y}px,0) scale(${g.fs})`;
        this.pos[c.id] = sp.x + ',' + sp.y + ',' + g.fs;
        this.where[c.id] = 's';
      }
    }
    void this.table.offsetWidth;
    this.table.classList.remove('noanim');
    this.render();
  }

  // Redraw every face (Simple cards turned on or off) and lay the columns out again at once.
  refaces() {
    const s = this.h.getState();
    if (!s || !this.cards.length) return;
    for (const c of [...s.tableau.flat(), ...s.stock.flat(), ...s.done.flat()]) {
      const el = this.cards[c.id];
      if (el) el.firstChild.innerHTML = faceHTML(c);
    }
    this.render(true);
  }

  // Two rows are weighed against, and keep the bottom row of, one row without the phone's edge margin.
  geometry() {
    return ((this.rows !== 1 || !isPhone()) && this.twoRows(this.oneRow(false))) || this.oneRow();
  }

  // Ten columns in one row (edge: keep a phone's columns EDGE in from the sides).
  oneRow(edge = true) {
    const W = this.table.clientWidth, H = this.table.clientHeight;
    const pad = Math.max(4, Math.round(W * 0.006));
    // wide screens keep side margins so the scene's trees show; the Fire (962 or 600 wide) gives them to the cards
    const side = pad + Math.min(W * 0.11, Math.max(0, (W - 1000) * 0.4));
    const portrait = H > W * 1.1;
    const fs = portrait ? 0.88 : 0.78;            // bottom-row cards against table cards
    const gap = Math.max(6, Math.round(H * 0.014));
    const top = Math.max(pad, (isPhone() ? PHONE_TOP_GAP : TOP_GAP) - BAR_PAD);
    let colW = (W - 2 * side) / 10;
    const r = 0.34;                               // a table card's height against the height left for columns
    const chMax = r * (H - top - 2 * gap) / (1 + r * fs);
    let cw = Math.min(colW * 0.92, chMax / 1.4, 170);
    cw = Math.max(30, Math.floor(cw));
    colW = Math.min(colW, cw / 0.88);
    if (edge) [cw, colW] = edgeFit(W, 10, cw, colW);
    const ch = Math.round(cw * 1.4);
    const left = (W - colW * 10) / 2 + (colW - cw) / 2;
    const fw = Math.round(cw * fs), fh = Math.round(ch * fs);
    const by = H - gap - fh;                      // top of the bottom row
    const right = left + 9 * colW + cw;           // right edge of column 9
    const fanOff = Math.min(fw * 0.3, (right - left - 8 * colW - fw) / 4);
    const stockX = Math.round(right - fw - 4 * fanOff);
    return { W, H, pad, colW, cw, ch, left, top, fs, fw, fh, by, bottom: by - gap, fanOff, stockX };
  }

  // Columns 1-5 over 6-10, or null unless that makes the cards TWO_GAIN times as wide as one row (g) does (force:
  // return it anyway, for testing). The bottom row stays exactly where one row puts it (g's left, colW, fw, fh, by,
  // fanOff, stockX); the space above it splits into two equal rows. The card is sized so a column of 5 face-down and 13 face-up cards fits a row at the
  // full step, or failing that 4 and 9; either way a column of 25 fits at the tightest squeeze fan() allows.
  twoRows(g, force = false) {
    const { W, top, bottom } = g;
    if (W > PHONE_W && !force) return null;        // phones only: the Fire upright (600 wide) keeps one row
    const side = g.pad + Math.min(W * 0.11, Math.max(0, (W - 1000) * 0.4));
    const rowGap = Math.max(6, Math.round(g.H * 0.014));
    const rowH = Math.floor((bottom - top - rowGap) / 2);
    const want = TWO_GAIN * g.cw;
    const up = UP;      // painted spacing for both styles, so switching styles keeps the layout and the card size
    const tall = (nd, nu) => 1.4 + nd * 0.14 + (nu - 1) * up;     // in card widths, at the full steps
    let colW = (W - 2 * side) / 5;
    let fit = rowH / tall(5, 13);
    if (fit < want) fit = rowH / tall(4, 9);
    let cw = Math.floor(Math.min(colW * 0.92, fit, 170));
    // 25 face-up cards at the floor step (0.14 of the width; face-down bands are thinner), a pixel spare for rounding
    while (cw > 30 && Math.round(cw * 1.4) + 24 * cw * 0.14 + 1 > rowH) cw--;
    colW = Math.min(colW, cw / 0.88);
    [cw, colW] = edgeFit(W, 5, cw, colW);
    if (cw < want && !force) return null;
    const two = {
      cw1: g.cw, colW, left: (W - colW * 5) / 2 + (colW - cw) / 2,
      top: [top, bottom - rowH], bottom: [top + rowH, bottom],
    };
    return { ...g, cw, ch: Math.round(cw * 1.4), fs: g.fw / cw, two };
  }

  // Column ci's left edge and the top and bottom its cards stay between.
  colBox(g, ci) {
    if (!g.two) return { x: g.left + ci * g.colW, top: g.top, bottom: g.bottom };
    const t = g.two, r = ci < 5 ? 0 : 1;
    return { x: t.left + (ci % 5) * t.colW, top: t.top[r], bottom: t.bottom[r] };
  }

  // Top-left of deal j (0 = the next one) when n deals are left; the next deal is the right-hand back, on top.
  stockSpot(g, n, j) {
    return { x: Math.round(g.stockX + Math.max(0, n - 1 - j) * g.fanOff), y: Math.round(g.by) };
  }
  slotSpot(g, k) {
    const cw = g.two ? g.two.cw1 : g.cw;          // the bottom row is laid out for one row's cards
    return { x: Math.round(g.left + k * g.colW + (cw - g.fw) / 2), y: Math.round(g.by) };
  }

  // Card positions for one column: compress the fan so the column fits its row (box, from colBox) above the bottom
  // row or the row below. The array's ix is the scale for the covered face-up cards' top-left index (1 unless a
  // Simple column squeezes its face-up step).
  fan(col, g, box) {
    const n = col.length;
    if (!n) return [];
    const simple = isSimple(), full = g.cw * (simple ? SIMPLE_UP : UP), minDown = g.ch * 0.045;
    let down = g.ch * 0.1, up = full;
    const avail = box.bottom - box.top - g.ch;
    let nd = 0, nu = 0;
    for (let i = 0; i < n - 1; i++) (col[i].up ? nu++ : nd++);
    const need = nd * down + nu * up;
    if (need > avail && simple) {
      // face-down cards give up their space first, down to the thin band; only then do face-up steps shrink
      if (nd) down = Math.max(minDown, Math.min(down, (avail - nu * up) / nd));
      if (nu && nd * down + nu * up > avail) up = Math.max(g.cw * 0.14, (avail - nd * down) / nu);
    } else if (need > avail) {
      down = Math.max(minDown, down * Math.max(0.45, avail / need));
      up = nu ? Math.max(g.cw * 0.14, Math.min(up, (avail - nd * down) / nu)) : up;
    }
    const ys = [];
    let y = box.top;
    for (let i = 0; i < n; i++) { ys.push(y); y += col[i].up ? up : down; }
    // less a pixel, since each card's y is rounded when it is placed
    ys.ix = simple ? Math.max(IX_MIN, Math.min(1, (up - 1) / (full - 1))) : 1;
    return ys;
  }

  // The state as it was just before the last move or deal took its finished runs off: each run back on its column
  // and the card it uncovered still face down. Null unless a run has finished since the last render.
  beforeCollect(s) {
    if (!s.done.some(run => run.some(c => this.where[c.id] && this.where[c.id] !== 'd'))) return null;
    const h = s.history[s.history.length - 1];
    if (!h || !h.removed || !h.removed.length || h.removed.length > s.done.length) return null;
    const tableau = s.tableau.map(col => col.slice()), done = s.done.slice();
    for (let k = h.removed.length - 1; k >= 0; k--) {
      const r = h.removed[k], col = tableau[r.col];
      if (r.flipped) col[col.length - 1] = { ...col[col.length - 1], up: false };
      col.push(...done.pop());
    }
    return { ...s, tableau, done };
  }

  // Place every card. A move or deal that finishes a run is drawn in two steps: the cards land with the run still on
  // its column, then after a beat (collect = true) the run lifts off to its slot, King first, and the card it
  // uncovered turns over.
  render(instant = false, collect = false) {
    clearTimeout(this.stageT);
    const real = this.h.getState();
    if (!real || !this.cards.length) return;
    if (this.drag) this.dropDrag();   // the state changed under a finger (undo or deal mid-drag): put the run back
    this.clearHint();
    const s = (!instant && !collect && this.beforeCollect(real)) || real;
    const staged = s !== real;
    const g = this.g = this.geometry();
    for (const [k, v] of [['--cw', g.cw], ['--ch', g.ch], ['--fw', g.fw], ['--fh', g.fh]]) this.table.style.setProperty(k, v + 'px');
    document.documentElement.style.setProperty('--cw', g.cw + 'px');
    if (instant) this.table.classList.add('noanim');

    // where every card goes
    const spots = [];
    s.tableau.forEach((col, ci) => {
      const box = this.colBox(g, ci), x = box.x;
      const ys = this.fan(col, g, box);
      this.slots[ci].style.transform = `translate3d(${Math.round(x)}px,${box.top}px,0)`;
      col.forEach((c, i) => spots.push({ c, x, y: ys[i], z: 10 + i, sc: 1, pile: 'c' + ci, i, ci,
        ix: c.up && i < col.length - 1 ? ys.ix : 1 }));
    });
    const n = s.stock.length;
    s.stock.forEach((row, j) => {
      const p = this.stockSpot(g, n, j);
      row.forEach(c => spots.push({ c, x: p.x, y: p.y, z: 8 - j, sc: g.fs, pile: 's' }));
    });
    s.done.forEach((run, k) => {
      const p = this.slotSpot(g, k);
      run.forEach((c, i) => spots.push({ c, x: p.x, y: p.y, z: 200 + i, sc: g.fs, pile: 'd', i }));  // Ace on top
    });

    // timing: a deal leaves the stock one card at a time, columns 1 to 10 (the new game's deal row by row); a
    // finished run lifts off King first, so the Ace lands last, on top; an undone run goes back King first
    let dealEnd = 0, dealing = false;
    const leave = {};                 // per column: when the cards leaving it are far enough gone to show what was under
    if (!instant) {
      const dealt = spots.filter(p => this.where[p.c.id] === 's' && p.pile[0] === 'c');
      const rows = dealt.length > 10;
      dealt.sort((a, b) => (rows ? a.i - b.i : 0) || a.ci - b.ci);
      const gapMs = rows ? DEAL_GAP : STOCK_GAP;
      dealt.forEach((p, k) => { p.delay = k * gapMs; p.dur = DEAL_MS; });
      if (dealt.length) { dealing = true; dealEnd = (dealt.length - 1) * gapMs + DEAL_MS; }
      // a run collected in the second step of a render goes at once: the landing and the beat are behind it
      const base = collect ? 0 : dealing ? dealEnd + 60 : MOVE_MS + 30;
      for (const p of spots) {
        const was = this.where[p.c.id];
        if (p.pile === 'd' && was && was !== 'd') { p.delay = base + p.i * RUN_GAP; p.dur = RUN_MS; }
        else if (was === 'd' && p.pile[0] === 'c') { p.delay = (p.i % 13) * BACK_GAP; p.dur = RUN_MS; }
        else if (p.pile === 's' && was && was[0] === 'c') p.dur = DEAL_MS;
      }
      // cards a finger already lifted off (pos '') cover nothing
      for (const p of spots) {
        const was = this.where[p.c.id];
        if (!was || was[0] !== 'c' || was === p.pile || this.pos[p.c.id] === '') continue;
        leave[was] = Math.max(leave[was] || 0, (p.delay || 0) + UNCOVER * (p.dur || MOVE_MS));
      }
    }

    const now = performance.now();
    const fly = [];
    let last = 0, landEnd = 0, seqEnd = 0;
    for (const p of spots) {
      const { c } = p, el = this.cards[c.id];
      const x = Math.round(p.x), y = Math.round(p.y);
      const key = x + ',' + y + ',' + p.sc;
      // a card that changes pile, or was let go by a finger, crosses other cards: it flies above them
      const crossing = this.where[c.id] !== p.pile || this.pos[c.id] === '';
      this.where[c.id] = p.pile;
      el._z = p.z;
      // a Simple card covered in a squeezed column shrinks its top-left index to fit the strip that shows
      const ix = p.ix || 1;
      if (el._ix !== ix) {
        el._ix = ix;
        if (ix === 1) el.style.removeProperty('--ix'); else el.style.setProperty('--ix', ix.toFixed(3));
      }
      const delay = p.delay || 0, dur = p.dur || MOVE_MS;
      let moving = false;
      if (instant) {
        clearTimeout(el._raiseT);
        el._fly = 0;
        el.style.transition = '';
      }
      if (this.pos[c.id] !== key) {
        this.pos[c.id] = key;
        el.style.transform = `translate3d(${x}px,${y}px,0)` + (p.sc !== 1 ? ` scale(${p.sc})` : '');
        if (!instant) {
          moving = true;
          clearTimeout(el._raiseT);
          el.style.transition = `transform ${dur}ms ease-out ${delay}ms`;
          if (crossing) { fly.push({ el, delay }); last = Math.max(last, delay); }
          landEnd = Math.max(landEnd, delay + dur);
        }
      }
      // a card that lands face up turns as it comes down; one face up where it lies waits to be uncovered
      let at = -1;
      if (!instant) at = moving && crossing ? Math.max(0, delay + dur - FLIP_MS / 2) : leave[p.pile] || 0;
      if (!instant && c.up && !el._up) seqEnd = Math.max(seqEnd, at + FLIP_MS);
      this.turn(el, !!c.up, at);
      // a face-down card in a column is covered but for a strip, the real top of its back, given a dark edge and an
      // upward shadow (.under in style.css); one flying in from elsewhere goes without them until it lands
      clearTimeout(el._underT);
      const under = !c.up && p.pile[0] === 'c';
      if (under && moving && crossing) {
        el.classList.remove('under');
        el._underT = setTimeout(() => el.classList.add('under'), delay + dur);
      } else el.classList.toggle('under', under);
      // still in the air from an earlier move: keep it raised until it lands; waiting to leave: keep its place
      // in the pile it is leaving until it is raised
      const waiting = moving && crossing && delay > 0;
      if (!(el._fly > now) && !waiting) el.style.zIndex = p.z;
    }

    if (instant) {
      clearTimeout(this.zTimer);
      this.seq = 0;
      this.busyUntil = 0;
      void this.table.offsetWidth;
      this.table.classList.remove('noanim');
    } else if (fly.length) {
      // raised in order of departure: a card leaving later flies over one that left before it
      fly.sort((a, b) => a.delay - b.delay);
      for (const f of fly) {
        f.el._fly = now + FLY_MS + f.delay;
        if (!f.delay) f.el.style.zIndex = Z_FLY + this.seq++;
        else f.el._raiseT = setTimeout(() => { f.el.style.zIndex = Z_FLY + this.seq++; }, f.delay);
      }
      clearTimeout(this.zTimer);
      this.zTimer = setTimeout(() => this.settle(), FLY_MS + last + 20);
    }
    seqEnd = Math.max(seqEnd, landEnd);
    if (staged) {
      // the run waits for the landing, then a beat; input waits for the whole of it (the second step sets the end)
      const wait = landEnd + BEAT;
      this.stageT = setTimeout(() => this.render(false, true), wait);
      this.busyUntil = now + wait + 12 * RUN_GAP + Math.max(RUN_MS, UNCOVER * RUN_MS + FLIP_MS) + 40;
    } else if (collect || dealing) this.busyUntil = now + seqEnd + 40;
    this.renderBottom(s, g);
  }

  // Show a card face up or down. at >= 0: turn it face up, starting that many ms from now (a 3D turn in
  // style.css: the back and face are each hidden while they point away, so the face shows from the turn itself);
  // -1: at once, no animation. Turning face down is always at once.
  turn(el, up, at) {
    if (el._up === up && at !== -1) return;
    clearTimeout(el._flipT);
    el._up = up;
    if (at === -1 || !up) { el.classList.toggle('up', up); el.classList.remove('flip'); return; }
    const go = () => {
      // a turn still running restarts: take .flip off and reflow first. Otherwise no reflow, which forced a
      // layout of the table for each card turned in a deal
      if (el.classList.contains('flip')) { el.classList.remove('flip'); void el.offsetWidth; }
      el.classList.add('up', 'flip');      // .flip comes off on the face's animationend (setGame)
    };
    if (at > 0) el._flipT = setTimeout(go, at); else go();
  }

  // Lower each card that has landed to its place in its pile; check again later for any still in the air.
  settle() {
    const now = performance.now();
    let next = 0;
    for (const el of this.cards) {
      if (!el || !el._fly) continue;
      if (el._fly > now) { next = Math.max(next, el._fly); continue; }
      el._fly = 0;
      el.style.transition = '';
      if (!el.classList.contains('dragging')) el.style.zIndex = el._z;
    }
    clearTimeout(this.zTimer);
    if (next) this.zTimer = setTimeout(() => this.settle(), next - now + 20);
    else this.seq = 0;
  }

  // Foundation slots, the stock's tap area and its "Deals Left" tag.
  renderBottom(s, g) {
    this.fslots.forEach((f, k) => {
      const p = this.slotSpot(g, k);
      f.style.transform = `translate3d(${p.x}px,${p.y}px,0)`;
    });
    const n = s.stock.length;
    const w = Math.round(g.fw + 4 * g.fanOff);
    const b = this.stockBtn;
    b.style.transform = `translate3d(${g.stockX - 4}px,${Math.round(g.by) - 4}px,0)`;
    b.style.width = w + 8 + 'px';
    b.style.height = g.fh + 8 + 'px';
    const o = b.firstChild;
    o.style.cssText = `left:4px;top:4px;width:${g.fw}px;height:${g.fh}px`;
    const tag = b.lastChild;
    tag.textContent = n === 1 ? '1 Deal Left' : n + ' Deals Left';
    tag.hidden = n === 0;
    // right-aligned over the top back of the fan
    tag.style.right = Math.round(w + 4 - (this.stockSpot(g, n, 0).x - g.stockX + g.fw)) + 'px';
    b.classList.toggle('empty', n === 0);
    b.setAttribute('aria-label', n ? 'Deal a row of cards (' + tag.textContent + ')' : 'No deals left');
  }

  shake(ids) {
    for (const id of ids) {
      const el = this.cards[id];
      el.classList.remove('shake');
      void el.offsetWidth;
      el.classList.add('shake');
      setTimeout(() => el.classList.remove('shake'), 400);
    }
  }

  // ---- hints ----
  // Outline the run at (from, index) and the column `to` for about 1.5 s.
  showHint(m) {
    this.clearHint();
    const s = this.h.getState(), g = this.g;
    const box = (el, col, i0) => {
      const c = s.tableau[col], b = this.colBox(g, col);
      const x = Math.round(b.x) - 4;
      let y0 = b.top, y1 = b.top + g.ch;
      if (c.length) {
        const yAt = k => +this.pos[c[k].id].split(',')[1];
        y0 = yAt(Math.min(i0, c.length - 1));
        y1 = yAt(c.length - 1) + g.ch;
      }
      el.style.cssText = `transform:translate3d(${x}px,${y0 - 4}px,0);width:${g.cw + 8}px;height:${y1 - y0 + 8}px`;
      el.classList.add('on');
    };
    box(this.hl[0], m.from, m.index);
    box(this.hl[1], m.to, 0);
    this.hlTimer = setTimeout(() => this.clearHint(), 1500);
  }

  pulseStock() {
    this.clearHint();
    const b = this.stockBtn;
    void b.offsetWidth;
    b.classList.add('pulse');
    this.hlTimer = setTimeout(() => this.clearHint(), 2100);
  }

  clearHint() {
    clearTimeout(this.hlTimer);
    for (const el of this.hl) el.classList.remove('on');
    this.stockBtn.classList.remove('pulse');
  }

  // ---- pointer input ----
  locate(id) {
    const s = this.h.getState();
    for (let col = 0; col < 10; col++) {
      const i = s.tableau[col].findIndex(c => c.id === id);
      if (i >= 0) return { col, index: i };
    }
    return null;
  }

  down(e) {
    if (this.drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const el = e.target.closest('.card');
    if (!el || this.h.isLocked() || this.busy()) return;
    const at = this.locate(+el.dataset.id);
    if (!at) return;
    e.preventDefault();
    const s = this.h.getState();
    this.drag = {
      id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, at, active: false,
      can: E.canPick(s, at.col, at.index), els: null, raf: 0, target: -1,
    };
    try { this.table.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  }

  move(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    d.dx = e.clientX - d.x0; d.dy = e.clientY - d.y0;
    d.cx = e.clientX; d.cy = e.clientY;
    if (!d.active) {
      if (!d.can || Math.hypot(d.dx, d.dy) < SLOP) return;
      d.active = true;
      // the table's place, read once before the run's styles change: read in dropTarget() on each frame, just
      // after paintDrag() moved the cards, it forced a style recalc every frame. A resize mid-drag ends the drag.
      d.rect = this.table.getBoundingClientRect();
      this.clearHint();
      const col = this.h.getState().tableau[d.at.col];
      d.els = col.slice(d.at.index).map((c, k) => {
        const el = this.cards[c.id];
        const [x, y] = this.pos[c.id].split(',').map(Number);
        el.classList.add('dragging');
        el.style.zIndex = Z_DRAG + k;
        return { el, x, y };
      });
    }
    if (!d.raf) d.raf = requestAnimationFrame(() => { d.raf = 0; this.paintDrag(); });
  }

  paintDrag() {
    const d = this.drag;
    if (!d || !d.active) return;
    for (const p of d.els) p.el.style.transform = `translate3d(${Math.round(p.x + d.dx)}px,${Math.round(p.y + d.dy)}px,0)`;
    const t = this.dropTarget();
    if (t !== d.target) {
      this.mark(d.target, false);
      d.target = t;
      this.mark(t, true);
    }
  }

  mark(col, on) {
    if (col < 0) return;
    const c = this.h.getState().tableau[col];
    if (c.length) this.cards[c[c.length - 1].id].classList.toggle('hint', on);
    else this.slots[col].classList.toggle('target', on);
  }

  // The column under the dragged card's centre, else under the finger, else a neighbour it overlaps. In two rows a
  // column's area is its row: the split is halfway across the gap between them.
  dropTarget() {
    const d = this.drag, g = this.g, s = this.h.getState();
    const first = d.els[0];
    const cardX = first.x + d.dx + g.cw / 2;
    const tRect = d.rect;
    if (g.two) {
      const t = g.two, cardY = first.y + d.dy + g.ch / 2;
      const rowAt = y => (y < (t.bottom[0] + t.top[1]) / 2 ? 0 : 5);
      const at = x => Math.floor((x - t.left + (t.colW - g.cw) / 2) / t.colW);
      const k = Math.max(0, Math.min(4, at(cardX))), r = rowAt(cardY);
      const near = (cardX - t.left + (t.colW - g.cw) / 2) / t.colW % 1 < 0.5 ? k - 1 : k + 1;
      const cands = [r + k, rowAt(d.cy - tRect.top) + Math.max(0, Math.min(4, at(d.cx - tRect.left)))];
      if (near >= 0 && near <= 4) cands.push(r + near);
      for (const to of cands) if (E.canMove(s, d.at.col, d.at.index, to)) return to;
      return -1;
    }
    const colAt = x => Math.max(0, Math.min(9, Math.floor((x - g.left + (g.colW - g.cw) / 2) / g.colW)));
    const cands = [colAt(cardX), colAt(d.cx - tRect.left)];
    const frac = (cardX - g.left + (g.colW - g.cw) / 2) / g.colW;
    cands.push(frac % 1 < 0.5 ? colAt(cardX) - 1 : colAt(cardX) + 1);
    for (const to of cands) if (to >= 0 && to <= 9 && E.canMove(s, d.at.col, d.at.index, to)) return to;
    return -1;
  }

  up(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    if (d.raf) cancelAnimationFrame(d.raf);
    this.drag = null;
    if (d.active) {
      this.drag = d; const to = this.dropTarget(); this.drag = null;
      this.mark(d.target, false);
      for (const p of d.els) p.el.classList.remove('dragging');
      // force the slide from where the finger left it
      for (const p of d.els) this.pos[+p.el.dataset.id] = '';
      if (to < 0 || !this.h.onMove(d.at.col, d.at.index, to)) this.render();
      return;
    }
    if (Math.hypot(d.dx, d.dy) >= SLOP) return;
    this.tap(d.at);
  }

  cancel(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    if (this.dropDrag()) this.render();
  }

  // End a drag without a move; the next render slides the run back. True if a run was being dragged.
  dropDrag() {
    const d = this.drag;
    this.drag = null;
    if (!d || !d.active) return false;
    if (d.raf) cancelAnimationFrame(d.raf);
    // the columns may have changed since the outline went on, so clear every outline
    for (const el of this.table.querySelectorAll('.hint, .slot.target')) el.classList.remove('hint', 'target');
    for (const p of d.els) { p.el.classList.remove('dragging'); this.pos[+p.el.dataset.id] = ''; }
    return true;
  }

  tap(at) {
    const s = this.h.getState();
    const col = s.tableau[at.col];
    const to = E.bestDestination(s, at.col, at.index);
    if (to >= 0 && this.h.onMove(at.col, at.index, to)) return;
    const ids = E.canPick(s, at.col, at.index) ? col.slice(at.index).map(c => c.id) : [col[at.index].id];
    if (col[at.index].up) this.shake(ids);
  }
}
