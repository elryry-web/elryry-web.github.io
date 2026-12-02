// The table: card elements, layout, drag and tap. Cards are DOM elements placed with transforms; nothing runs per
// frame unless a finger is dragging.
import * as E from './engine.js';

const RANK = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SLOP = 9;        // px a finger may wander before a tap becomes a drag
// Stacking. A settled card sits at 10 + its place in the column. A card that changes pile (a move, deal, undo or
// run removal) or slides back from a drop flies at Z_FLY and up, above every settled card, and stays raised until
// its own flight has ended. A dragged run sits at Z_DRAG, above everything.
const Z_FLY = 1000, Z_DRAG = 100000;
const FLY_MS = 850;    // longer than any transition in style.css (.22s; a run removal's .3s delay + .45s)

export class Board {
  constructor(table, stockBtn, runsEl, h) {
    this.table = table;
    this.stockBtn = stockBtn;
    this.runsEl = runsEl;
    this.h = h;                 // { getState, onMove(from, index, to) -> bool, onDeal(), onTapFail() }
    this.cards = [];            // DOM element by card id
    this.pos = [];              // last placed "x,y" by id
    this.where = [];            // pile of each card at the last render: 'c0'..'c9', 's' (stock) or 'd' (done)
    this.zTimer = 0;
    this.seq = 0;               // order of flights still in the air; the latest is on top
    this.drag = null;
    this.slots = [];
    for (let c = 0; c < 10; c++) {
      const s = document.createElement('div');
      s.className = 'slot';
      table.appendChild(s);
      this.slots.push(s);
    }
    table.addEventListener('pointerdown', e => this.down(e));
    table.addEventListener('pointermove', e => this.move(e));
    table.addEventListener('pointerup', e => this.up(e));
    table.addEventListener('pointercancel', e => this.cancel(e));
    table.addEventListener('contextmenu', e => e.preventDefault());
    stockBtn.addEventListener('click', () => this.h.onDeal());
    let rt = 0;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => this.render(true), 80); });
  }

  // Build the 104 card elements for a new state.
  setGame(state) {
    for (const el of this.cards) if (el) el.remove();
    this.cards = [];
    this.pos = [];
    this.where = [];
    const all = [...state.tableau.flat(), ...state.stock.flat(), ...state.done.flat()];
    const frag = document.createDocumentFragment();
    for (const c of all) {
      const el = document.createElement('div');
      const red = c.suit === 'H' || c.suit === 'D';
      el.className = 'card ' + (red ? 'red' : 'black') + (c.rank > 10 ? ' court' : '');
      el.dataset.id = c.id;
      const pip = `<svg viewBox="0 0 100 100"><use href="#s-${c.suit}"/></svg>`;
      el.innerHTML = `<div class="face"><span class="idx${c.rank === 10 ? ' ten' : ''}">${RANK[c.rank]}${pip}</span>` +
        `<svg class="big" viewBox="0 0 100 100"><use href="#s-${c.suit}"/></svg>` +
        (c.rank > 10 ? `<span class="letter">${RANK[c.rank]}</span>` : '') + `</div><div class="back"></div>`;
      this.cards[c.id] = el;
      frag.appendChild(el);
    }
    this.table.appendChild(frag);
    this.render(true);
  }

  geometry() {
    const W = this.table.clientWidth, H = this.table.clientHeight;
    const pad = Math.max(6, Math.round(W * 0.008));
    let colW = (W - 2 * pad) / 10;
    let cw = Math.min(colW * 0.92, (H * 0.27) / 1.4, 160);
    cw = Math.max(30, Math.floor(cw));
    colW = Math.min(colW, cw / 0.9);
    const ch = Math.round(cw * 1.4);
    const left = (W - colW * 10) / 2 + (colW - cw) / 2;
    return { W, H, pad, colW, cw, ch, left, top: pad };
  }

  // Where the run removal and the stock live, in table coordinates.
  anchor(el, g) {
    const t = this.table.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { x: r.left - t.left + r.width / 2 - g.cw / 2, y: r.top - t.top + r.height / 2 - g.ch / 2 };
  }

  // Card positions for one column: compress the fan so the column fits.
  fan(col, g) {
    const n = col.length;
    if (!n) return [];
    let down = g.ch * 0.1, up = g.cw * 0.38;
    const avail = g.H - g.top - g.pad - g.ch;
    let nd = 0, nu = 0;
    for (let i = 0; i < n - 1; i++) (col[i].up ? nu++ : nd++);
    const need = nd * down + nu * up;
    if (need > avail) {
      down = Math.max(g.ch * 0.045, down * Math.max(0.45, avail / need));
      up = nu ? Math.max(g.cw * 0.14, Math.min(up, (avail - nd * down) / nu)) : up;
    }
    const ys = [];
    let y = g.top;
    for (let i = 0; i < n; i++) { ys.push(y); y += col[i].up ? up : down; }
    return ys;
  }

  render(instant = false) {
    const s = this.h.getState();
    if (!s || !this.cards.length) return;
    if (this.drag) this.dropDrag();   // the state changed under a finger (undo or deal mid-drag): put the run back
    const g = this.g = this.geometry();
    this.table.style.setProperty('--cw', g.cw + 'px');
    this.table.style.setProperty('--ch', g.ch + 'px');
    document.documentElement.style.setProperty('--cw', g.cw + 'px');
    if (instant) this.table.classList.add('noanim');
    const now = performance.now();
    const fly = [];
    let dealt = 0;
    const place = (c, x, y, z, cls, pile) => {
      const el = this.cards[c.id];
      const delay = !instant && cls !== 'stocked' && el.classList.contains('stocked') ? dealt++ * 45 : 0;
      el.classList.toggle('up', !!c.up);
      el.classList.toggle('stocked', cls === 'stocked');
      el.classList.toggle('gone', cls === 'gone');
      const key = Math.round(x) + ',' + Math.round(y);
      // a card that changes pile, or was let go by a finger, crosses other columns: it flies above them
      const crossing = this.where[c.id] !== pile || this.pos[c.id] === '';
      this.where[c.id] = pile;
      el._z = z;
      if (this.pos[c.id] !== key) {
        this.pos[c.id] = key;
        el.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
        if (!instant) {
          el.style.transitionDelay = delay ? delay + 'ms' : '';
          if (crossing) fly.push([el, delay]);
        }
      }
      if (instant) el._fly = 0;
      // still in the air from an earlier move: keep it raised until it lands
      if (!(el._fly > now)) el.style.zIndex = z;
    };
    s.tableau.forEach((col, ci) => {
      const x = g.left + ci * g.colW;
      const ys = this.fan(col, g);
      this.slots[ci].style.transform = `translate3d(${Math.round(x)}px,${g.top}px,0)`;
      col.forEach((c, i) => place(c, x, ys[i], 10 + i, '', 'c' + ci));
    });
    const pile = this.anchor(this.stockBtn, g);
    s.stock.forEach(row => row.forEach(c => place(c, pile.x, pile.y, 5, 'stocked', 's')));
    const runs = this.anchor(this.runsEl, g);
    s.done.forEach(run => run.forEach((c, i) => place(c, runs.x, runs.y, 200 + i, 'gone', 'd')));

    if (instant) {
      clearTimeout(this.zTimer);
      this.seq = 0;
      for (const el of this.cards) if (el) el.style.transitionDelay = '';
      void this.table.offsetWidth;
      this.table.classList.remove('noanim');
    } else if (fly.length) {
      // in deal order and run order (each card of a run over the one it lies on), above earlier flights
      for (const [el, delay] of fly) {
        el.style.zIndex = Z_FLY + this.seq++;
        el._fly = now + FLY_MS + delay;
      }
      clearTimeout(this.zTimer);
      this.zTimer = setTimeout(() => this.settle(), FLY_MS + (dealt ? dealt * 45 : 0) + 20);
    }
    this.renderPile(s);
  }

  // Lower each card that has landed to its place in its column; check again later for any still in the air.
  settle() {
    const now = performance.now();
    let next = 0;
    for (const el of this.cards) {
      if (!el || !el._fly) continue;
      if (el._fly > now) { next = Math.max(next, el._fly); continue; }
      el._fly = 0;
      el.style.transitionDelay = '';
      if (!el.classList.contains('dragging')) el.style.zIndex = el._z;
    }
    clearTimeout(this.zTimer);
    if (next) this.zTimer = setTimeout(() => this.settle(), next - now + 20);
    else this.seq = 0;
  }

  renderPile(s) {
    const pile = this.stockBtn.querySelector('.pile');
    const n = s.stock.length;
    if (pile.childElementCount !== n) pile.innerHTML = Array.from({ length: n }, (_, k) => `<i style="left:${k * 5}px"></i>`).join('');
    this.stockBtn.classList.toggle('empty', n === 0);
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
    if (!el || this.h.isLocked()) return;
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
    d.cx = e.clientX;
    if (!d.active) {
      if (!d.can || Math.hypot(d.dx, d.dy) < SLOP) return;
      d.active = true;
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

  // The column under the dragged card's centre, else under the finger, else a neighbour it overlaps.
  dropTarget() {
    const d = this.drag, g = this.g, s = this.h.getState();
    const first = d.els[0];
    const cardX = first.x + d.dx + g.cw / 2;
    const tRect = this.table.getBoundingClientRect();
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

// ---- win celebration, in the season's spirit ----
export function celebrate(season) {
  const fx = document.getElementById('fx');
  fx.innerHTML = '';
  const W = window.innerWidth;
  const rnd = (a, b) => a + Math.random() * (b - a);
  let html = '';
  if (season === 'summer') {
    for (let k = 0; k < 5; k++) html += `<div class="ray" style="--a:${-40 + k * 20}deg;animation-delay:${k * 0.25}s"></div>`;
    for (let k = 0; k < 30; k++) {
      const s = rnd(6, 12);
      html += `<i class="rise" style="left:${rnd(0, W)}px;width:${s}px;height:${s}px;border-radius:50%;background:#ffe27a;--dx:${rnd(-60, 60)}px;animation-duration:${rnd(4, 7)}s;animation-delay:${rnd(0, 2.5)}s"></i>`;
    }
  } else {
    const n = season === 'winter' ? 60 : 40;
    for (let k = 0; k < n; k++) {
      let st;
      if (season === 'winter') { const s = rnd(6, 15); st = `width:${s}px;height:${s}px;border-radius:50%;background:#fff;opacity:${rnd(0.7, 1)}`; }
      else if (season === 'spring') { const s = rnd(11, 18); st = `width:${s}px;height:${s * 0.7}px;border-radius:50% 0 50% 0;background:${['#f7b6c8', '#fbd3df', '#f29ab3', '#fff'][k % 4]}`; }
      else { const s = rnd(14, 24); st = `width:${s}px;height:${s * 0.75}px;border-radius:0 70% 0 70%;background:${['#d4672f', '#e8a23f', '#b8452b', '#c98a2e'][k % 4]}`; }
      html += `<i style="left:${rnd(-20, W)}px;${st};--dx:${rnd(-120, 120)}px;--rot:${rnd(-300, 300)}deg;animation-duration:${rnd(4, 7.5)}s;animation-delay:${rnd(0, 3)}s"></i>`;
    }
  }
  fx.innerHTML = html;
  clearTimeout(celebrate.t);
  celebrate.t = setTimeout(() => { fx.innerHTML = ''; }, 11000);
}
