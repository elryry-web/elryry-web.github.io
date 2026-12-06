// Gossamer & Grove: game flow, header, dialogs, saving.
import * as E from './engine.js';
import * as store from './store.js';
import * as art from './art.js';
import { Board, isPhone, tableGeometry, UP } from './ui.js';
import { celebrate, endCelebration, stepCelebration, fxStats, BURST_MS } from './fx.js';
import { installFaceSprite, setSimple, faceHTML, fontReady } from './faces.js';
import { loadStats, recordGame, bestFor, resetStats, statsHTML } from './stats.js';
import { guardDoubleTap } from './taps.js';

const $ = id => document.getElementById(id);
const MODES = [1, 2, 4];
const SUITS_LABEL = { 1: '1 suit', 2: '2 suits', 4: '4 suits' };

let library = null;          // { 1: [seeds], 2: [...], 4: [...] }
let settings = { season: 'auto', back: null, mode: 1, simple: false, ...store.load('settings', {}) };
setSimple(settings.simple);  // Simple cards: a large index and one pip (js/faces.js)
let game = null;             // { state, dealNo, won, time } (time: ms of play before the clock last started)
let season = 'winter';

// ---- deals ----
async function loadLibrary() {
  try {
    const r = await fetch('data/deals.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    if (!MODES.every(m => Array.isArray(d[m]) && d[m].length)) throw new Error('missing modes');
    library = { 1: d[1], 2: d[2], 4: d[4] };
  } catch (e) {
    console.warn('Gossamer & Grove: data/deals.json not available (' + e.message + '); using seeds 1..500.');
    const seeds = Array.from({ length: 500 }, (_, i) => i + 1);
    library = { 1: seeds, 2: seeds, 4: seeds };
  }
}

const playedSeeds = mode => new Set((store.load('played', {})[mode]) || []);
function markPlayed(mode, seed) {
  const p = store.load('played', {});
  const list = p[mode] || (p[mode] = []);
  if (!list.includes(seed)) list.push(seed);
  store.save('played', p);
}

function pickDeal(mode) {
  const list = library[mode], played = playedSeeds(mode);
  let pool = list.map((seed, i) => i).filter(i => !played.has(list[i]));
  if (!pool.length) pool = list.map((_, i) => i);
  const i = pool[Math.floor(Math.random() * pool.length)];
  return { seed: list[i], dealNo: i + 1 };
}

// ---- game ----
function startGame(mode, seed, dealNo) {
  game = { state: E.newGame(seed, mode), dealNo, won: false, time: 0 };
  endCelebration();
  clock.since = 0;
  clearHintCycle();
  settings.mode = mode;
  store.save('settings', settings);
  hideNotice();
  board.setGame(game.state, true);
  saveGame();
  updateBar();
  syncClock();
}

function saveGame() {
  store.save('game', { ...E.serialize(game.state), dealNo: game.dealNo, won: game.won, time: Math.round(elapsed()) });
}

function restoreGame() {
  const d = store.load('game');
  if (!d) return false;
  try {
    const state = E.restore(d);
    if (d.won || E.isWon(state)) return false;
    const i = library[state.mode] ? library[state.mode].indexOf(state.seed) : -1;
    game = { state, dealNo: i >= 0 ? i + 1 : d.dealNo, won: false, time: typeof d.time === 'number' ? d.time : 0 };
    clock.since = 0;
    board.setGame(state);
    updateBar();
    syncClock();
    return true;
  } catch (e) {
    console.warn('Gossamer & Grove: could not restore the saved game', e);
    return false;
  }
}

const isPlayed = () => game && game.state.moves > 0;
const unfinished = () => isPlayed() && !game.won;

function afterChange() {
  const s = game.state;
  if (s.moves > 0) markPlayed(s.mode, s.seed);
  clearHintCycle();
  if (E.isWon(s) && !game.won) {
    syncClock();               // bank the last stretch of play before the clock stops
    game.won = true;
    syncClock();
    recordGame({ mode: s.mode, dealNo: game.dealNo, moves: s.moves, won: true });
    saveGame();
    board.render();
    updateBar();
    hideNotice();
    // the slots' fountains start once the last run is in its slot; the dialog waits for them
    const landed = Math.max(0, board.busyUntil - performance.now());
    celebrate(season, landed);
    setTimeout(showWin, Math.max(1500, landed + BURST_MS + 200));
    return;
  }
  syncClock();
  saveGame();
  board.render();
  updateBar();
  if (E.isStuck(s)) showStuck(); else hideNotice();
}

function doMove(from, index, to) {
  if (!game || game.won || !E.applyMove(game.state, from, index, to)) return false;
  afterChange();
  return true;
}

function doDeal() {
  if (!game || game.won || modalOpen() || board.busy()) return;
  const s = game.state;
  if (!s.stock.length) { notice('All the cards have been dealt.', 3000); return; }
  if (!E.canDeal(s)) {
    notice('Every column needs a card before you can deal. Move a card into the empty space first.', 4500);
    return;
  }
  E.deal(s);
  afterChange();
}

function doUndo() {
  if (!game || game.won || board.busy() || !E.undo(game.state)) return;
  afterChange();
}

async function doRestart() {
  if (!game || game.won || board.busy() || !E.canUndo(game.state)) return;
  if (!(await confirmBox('Start this deal over?', 'Each move taken back counts as a move, the same as Undo.', 'Start over', 'Keep playing'))) return;
  if (!game || game.won || board.busy()) return;
  E.restart(game.state);
  afterChange();
}

// ---- header ----
function updateBar() {
  const s = game.state;
  $('moves').textContent = s.moves;
  showTime();
  $('dealname').textContent = `Deal #${game.dealNo} · ${SUITS_LABEL[s.mode]}`;
  $('btn-undo').disabled = game.won || !E.canUndo(s);
  $('btn-restart').disabled = game.won || !E.canUndo(s);
  $('btn-hint').disabled = game.won;
}

// ---- clock: play time, counted from the first move while the page is in view and no dialog is open ----
const clock = { since: 0, timer: 0 };
const clockRuns = () => !!game && !game.won && game.state.moves > 0 && !document.hidden && !modalOpen();
const elapsed = () => game ? game.time + (clock.since ? performance.now() - clock.since : 0) : 0;
function fmtTime(ms) {
  const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60;
  const p = n => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}
function showTime() { $('time').textContent = fmtTime(elapsed()); }
// Bank the running stretch, then start or stop the clock to match the game and the page.
function syncClock() {
  if (!game) return;
  if (clock.since) { game.time += performance.now() - clock.since; clock.since = 0; }
  if (clockRuns()) {
    clock.since = performance.now();
    if (!clock.timer) clock.timer = setInterval(showTime, 1000);
  } else if (clock.timer) { clearInterval(clock.timer); clock.timer = 0; }
  showTime();
}

// ---- menu ----
function setMenu(open) {
  $('menu').hidden = !open;
  $('btn-menu').setAttribute('aria-expanded', String(open));
}
$('btn-menu').addEventListener('click', () => setMenu($('menu').hidden));
document.addEventListener('pointerdown', e => {
  if (!$('menu').hidden && !e.target.closest('#menu, #btn-menu')) setMenu(false);
}, true);
$('menu').addEventListener('click', e => { if (e.target.closest('.mitem')) setMenu(false); });

// ---- hints ----
// One useful move at a time, the best first: a move that turns a card over, then one onto its own suit, then one
// that clears a column. Pressing Hint again shows the next one. A hint changes nothing in the game.
let hintCycle = null;          // { key, list, i }
function clearHintCycle() { hintCycle = null; }
function hintMoves(s) {
  const seen = new Set(), out = [];
  for (const m of E.legalMoves(s)) {
    if (!E.isUseful(s, m)) continue;
    const src = s.tableau[m.from], dest = s.tableau[m.to];
    // one hint per run for all the empty columns it could go to
    const k = m.from + ':' + m.index + ':' + (dest.length ? m.to : 'e');
    if (seen.has(k)) continue;
    seen.add(k);
    let score = 0;
    if (m.index > 0 && !src[m.index - 1].up) score += 4;
    if (dest.length && dest[dest.length - 1].suit === src[m.index].suit) score += 3;
    if (m.index === 0 && dest.length) score += 2;
    if (!dest.length) score -= 2;
    out.push({ ...m, score });
  }
  // Nothing useful in one move and nothing to deal: the first move of the shortest plan that turns a card or
  // finishes a run (E.findProgress), such as a run into an empty column so the card under it can follow.
  if (!out.length && !s.stock.length) {
    const r = E.findProgress(s);
    if (r.path) out.push({ ...r.path[0], score: 0 });
  }
  return out.sort((a, b) => b.score - a.score);
}
function doHint() {
  if (!game || game.won || modalOpen() || board.busy()) return;
  const s = game.state;
  if (!hintCycle) hintCycle = { list: hintMoves(s), i: -1 };
  const h = hintCycle;
  if (h.list.length) {
    h.i = (h.i + 1) % h.list.length;
    board.showHint(h.list[h.i]);
  } else if (E.canDeal(s)) {
    board.pulseStock();
  } else if (s.stock.length) {
    notice('Every column needs a card before you can deal. Move a card into the empty space first.', 4500);
  } else if (E.isStuck(s)) {
    showStuck();
  } else {
    // the search ran out of time before finding a plan; the position may still be fine
    notice('The hint couldn’t find a helpful move here. Undo may help.', 4500);
  }
}

// ---- notices ----
let noticeTimer = 0;
function notice(html, ms) {
  const n = $('notice');
  n.innerHTML = html;
  n.hidden = false;
  clearTimeout(noticeTimer);
  if (ms) noticeTimer = setTimeout(hideNotice, ms);
}
function hideNotice() { clearTimeout(noticeTimer); $('notice').hidden = true; }
function showStuck() {
  notice(`<span>No more moves will help here. Every deal can be won, so try Undo, or Restart this deal.</span>` +
    `<span class="row"><button class="btn primary" data-n="undo">Undo</button><button class="btn" data-n="restart">Restart</button>` +
    `<button class="btn" data-n="close">Close</button></span>`);
}
$('notice').addEventListener('click', e => {
  const b = e.target.closest('[data-n]');
  if (!b) return;
  if (b.dataset.n === 'undo') doUndo();
  else if (b.dataset.n === 'restart') doRestart();
  else hideNotice();
});

// ---- dialogs ----
let modalClose = null;
const modalOpen = () => !$('modal').hidden;

// light: a paler backdrop (the win dialog, so the celebration shows); any other dialog ends the celebration
function openModal(html, { onClick, closable = true, cls = '', light = false } = {}) {
  const panel = $('panel');
  panel.className = 'panel ' + cls;
  $('modal').classList.toggle('light', light);
  if (!light) endCelebration();
  panel.innerHTML = (closable ? `<button class="close" data-act="close" aria-label="Close">×</button>` : '') + html;
  $('modal').hidden = false;
  panel.scrollTop = 0;   // after unhiding: a hidden box can't scroll, so setting it before kept the last dialog's scroll
  setMenu(false);
  syncClock();
  return new Promise(resolve => {
    modalClose = v => { $('modal').hidden = true; modalClose = null; panel.onclick = null; syncClock(); resolve(v); };
    panel.onclick = e => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'close') { modalClose(null); return; }
      if (onClick) onClick(b.dataset.act, b, modalClose);
    };
    $('modal').onclick = e => { if (e.target === $('modal') && closable) modalClose(null); };
    modalClosable = closable;
  });
}
let modalClosable = true;
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && modalClose && modalClosable) modalClose(null);
});

function confirmBox(title, text, yes, no) {
  return openModal(`<h2>${title}</h2>${text ? `<p>${text}</p>` : ''}` +
    `<div class="row end"><button class="btn" data-act="no">${no}</button><button class="btn primary" data-act="yes">${yes}</button></div>`,
  { onClick: (act, b, done) => done(act === 'yes') }).then(v => v === true);
}

async function newGameDialog(first = false) {
  let mode = MODES.includes(settings.mode) ? settings.mode : 1;
  const render = () => {
    const n = library[mode].length;
    return `<h2>${first ? 'Welcome to Gossamer &amp; Grove' : 'New game'}</h2>` +
      `<p class="muted">How many suits? One is the gentlest, four the hardest.</p>` +
      `<div class="choice">${MODES.map(m => `<button data-act="mode" data-m="${m}" class="${m === mode ? 'on' : ''}">${SUITS_LABEL[m]}` +
        `<small>${m === 1 ? 'Gentle' : m === 2 ? 'Medium' : 'Hard'}</small></button>`).join('')}</div>` +
      `<button class="btn primary deal" data-act="deal">Deal a new game</button>` +
      `<div class="divider">Or play a deal by its number</div>` +
      `<div class="numrow"><input id="dealno" type="number" inputmode="numeric" min="1" max="${n}" placeholder="1–${n}">` +
      `<button class="btn" data-act="byno">Play this deal</button></div><div class="err" id="dealerr"></div>`;
  };
  const choice = await openModal(render(), {
    onClick: (act, b, done) => {
      if (act === 'mode') {
        mode = +b.dataset.m;
        const v = $('dealno').value;
        $('panel').querySelectorAll('.choice button').forEach(x => x.classList.toggle('on', +x.dataset.m === mode));
        $('dealno').max = library[mode].length;
        $('dealno').placeholder = '1–' + library[mode].length;
        $('dealno').value = v;
      } else if (act === 'deal') {
        done({ mode, ...pickDeal(mode) });
      } else if (act === 'byno') {
        const n = parseInt($('dealno').value, 10);
        const list = library[mode];
        if (!(n >= 1 && n <= list.length)) { $('dealerr').textContent = `Please type a number from 1 to ${list.length}.`; return; }
        done({ mode, seed: list[n - 1], dealNo: n });
      }
    },
  });
  if (!choice) return;
  if (unfinished()) {
    const ok = await confirmBox('Leave this deal unfinished?', 'It will count as a game not won.', 'Leave it', 'Keep playing');
    if (!ok) return;
    recordGame({ mode: game.state.mode, dealNo: game.dealNo, moves: game.state.moves, won: false });
  }
  // decode the back again before the deal: after a won game no back was on screen, and a browser may have dropped it
  await art.backReady(settings.back);
  startGame(choice.mode, choice.seed, choice.dealNo);
}

function statsDialog() {
  let tab = String(settings.mode || 'all');
  const render = () => `<h2>Your stats</h2>${statsHTML(tab)}` +
    `<div class="row end"><button class="btn" data-act="reset">Reset stats</button><button class="btn primary" data-act="close">Done</button></div>`;
  const open = () => openModal(render(), {
    onClick: async (act, b, done) => {
      if (act === 'tab') {
        tab = b.dataset.tab;
        const panel = $('panel'), sc = panel.scrollTop;
        panel.innerHTML = `<button class="close" data-act="close" aria-label="Close">×</button>` + render();
        panel.scrollTop = sc;
      } else if (act === 'reset') {
        done(null);
        if (await confirmBox('Reset all stats?', 'This clears every game played and won, and every best, for all suits. It cannot be undone.', 'Reset', 'Cancel')) resetStats();
        open();
      }
    },
  });
  open();
}

// Settings > Phone layout: this phone's table in portrait, in miniature, with its columns in two rows of five (rows 2)
// or one row of ten. The SVG is drawn in the phone's own pixels from the real geometry (tableGeometry), so the cards
// keep their true sizes; the season's scene is the frame's background and the face-down cards take the back's colour.
const BAR_H = 102;            // the top bar on a phone in portrait: the plaque (y 5 to 49) over the four buttons (55 to 99)
const PREVIEW_COLS = [[3, 5], [4, 2], [2, 7], [4, 3], [1, 8], [3, 4], [2, 2], [0, 6], [4, 1], [1, 5]];   // [down, up]
function layoutIcon(rows) {
  const W = Math.min(innerWidth, innerHeight), H = Math.max(innerWidth, innerHeight);
  const g = tableGeometry(W, H - BAR_H, rows);
  const { cw, ch, fw, fh } = g;
  const mode = game ? game.state.mode : 1;
  const n1 = v => Math.round(v * 10) / 10;
  const card = (x, y, w, h, cls) => `<rect class="${cls}" x="${n1(x)}" y="${n1(y)}" width="${w}" height="${h}" rx="${n1(w * 0.08)}"/>`;
  const ink = k => mode === 1 || k % 3 ? 'k' : 'r';          // the suit's colour: one-suit games are all spades
  const face = (x, y, w, h, k, top) => card(x, y, w, h, 'up') +
    `<rect class="${ink(k)}" x="${n1(x + w * 0.09)}" y="${n1(y + w * 0.07)}" width="${n1(w * 0.13)}" height="${n1(w * 0.2)}"/>` +
    (top ? `<circle class="${ink(k)}" cx="${n1(x + w / 2)}" cy="${n1(y + h / 2)}" r="${n1(w * 0.14)}"/>` : '');
  // the plaque over the four buttons
  let s = `<rect class="pl" x="8" y="5" width="${W - 16}" height="44" rx="7"/>`;
  const bw = (W - 40) / 4;
  for (let i = 0; i < 4; i++) s += `<rect class="pl" x="${n1(8 + i * (bw + 8))}" y="55" width="${n1(bw)}" height="44" rx="7"/>`;
  s += `<g transform="translate(0 ${BAR_H})">`;
  // the columns, a few cards turned in each
  PREVIEW_COLS.forEach(([nd, nu], ci) => {
    const box = Board.prototype.colBox(g, ci);
    let y = box.top;
    for (let i = 0; i < nd; i++, y += ch * 0.1) s += card(box.x, y, cw, ch, 'dn');
    for (let i = 0; i < nu; i++, y += cw * UP) s += face(box.x, y, cw, ch, ci * 7 + i, i === nu - 1);
  });
  // the bottom row: eight slots (one run already home) and the stock with four deals left
  const cw1 = g.two ? g.two.cw1 : cw;
  for (let k = 0; k < 8; k++) {
    const x = g.left + k * g.colW + (cw1 - fw) / 2;
    s += card(x, g.by, fw, fh, 'sl') + (k === 0 ? face(x, g.by, fw, fh, 1, true) : '');
  }
  for (let j = 3; j >= 0; j--) s += card(g.stockX + (3 - j) * g.fanOff, g.by, fw, fh, 'dn');
  const scene = art.seasonImage(season, true);
  return `<span class="ly" style='width:${Math.round(88 * W / H) + 2}px;background-image:${scene};--bk:${art.backColor(settings.back)}'>` +
    `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${s}</g></svg></span>`;
}

function settingsDialog() {
  const render = () => {
    const opts = ['auto', ...art.SEASONS].map(s => {
      const img = art.seasonImage(s === 'auto' ? art.seasonFor() : s);
      const label = s === 'auto' ? `Automatic <small>(${art.SEASON_LABEL[art.seasonFor()]})</small>` : art.SEASON_LABEL[s];
      return `<button class="opt ${settings.season === s ? 'on' : ''}" data-act="season" data-v="${s}"><span class="sw" style='background-image:${img}'></span><span>${label}</span></button>`;
    }).join('');
    const backs = art.listBacks().map(b =>
      `<button class="opt ${settings.back === b.name ? 'on' : ''}" data-act="back" data-v="${b.name}"><span class="bk" style='background-image:${b.image}'></span><span>${b.label}</span></button>`).join('');
    // Card faces: painted, or Simple cards (a large index and one pip), each shown on the Seven of Hearts
    const seven = { suit: 'H', rank: 7 };
    const faces = [['painted', 'Painted', false], ['simple', 'Simple', true]].map(([v, label, on]) =>
      `<button class="opt ${!!settings.simple === on ? 'on' : ''}" data-act="faces" data-v="${v}"><span class="fc">${faceHTML(seven, { simple: on })}</span><span>${label}</span></button>`).join('');
    // Phone layout (phones only; elsewhere it changes nothing): two rows of five columns in portrait, or one row
    const rows = !isPhone() ? '' : '<h3>Phone layout</h3><div class="opts">' + [[2, 'Two rows'], [1, 'One row']].map(([v, label]) =>
      `<button class="opt ${(settings.rows === 1 ? 1 : 2) === v ? 'on' : ''}" data-act="rows" data-v="${v}">${layoutIcon(v)}<span>${label}</span></button>`).join('') + '</div>';
    return `<h2>Settings</h2><h3>Season</h3><div class="opts">${opts}</div><h3>Card faces</h3><div class="opts">${faces}</div>${rows}` +
      `<h3>Card back</h3><div class="opts">${backs}</div>` +
      `<div class="row end"><button class="btn primary" data-act="close">Done</button></div>`;
  };
  openModal(render(), {
    onClick: (act, b) => {
      if (act === 'season') settings.season = b.dataset.v;
      else if (act === 'back') settings.back = b.dataset.v;
      else if (act === 'rows') {
        settings.rows = board.rows = b.dataset.v === '1' ? 1 : 2;
        board.render();              // the cards slide to the new layout behind the dialog
      } else if (act !== 'faces') return;
      if (act === 'faces') {
        settings.simple = b.dataset.v === 'simple';
        setSimple(settings.simple);
        board.refaces();
      }
      store.save('settings', settings);
      const apply = () => {
        season = art.applyArt(settings);
        $('panel').querySelectorAll('[data-act="rows"] .ly').forEach(el => { el.outerHTML = layoutIcon(+el.parentNode.dataset.v); });
      };
      if (act === 'season') apply();
      else if (act === 'back') {
        // the cards change once the new back is decoded (its swatch here has usually loaded it already)
        const v = settings.back;
        art.backReady(v, 1000).then(() => { if (settings.back === v) apply(); });
      }
      $('panel').querySelectorAll(`[data-act="${act}"]`).forEach(x => x.classList.toggle('on', x === b));
    },
  });
}

function showWin() {
  if (!game || !game.won) return;
  const s = game.state;
  const best = bestFor(s.mode);
  const isBest = best === s.moves && loadStats().modes[s.mode].won > 0;
  openModal(`<div class="win"><h2>You won!</h2><p class="muted">Deal #${game.dealNo} · ${SUITS_LABEL[s.mode]}</p>` +
    `<div class="row" style="justify-content:center;gap:40px"><div><p>Moves</p><div class="big-num">${s.moves}</div></div>` +
    `<div><p>Time</p><div class="big-num">${fmtTime(game.time)}</div></div></div>` +
    `<p>${isBest ? `That's your best for ${SUITS_LABEL[s.mode]}!` : `Your best for ${SUITS_LABEL[s.mode]}: <b>${best}</b>`}</p>` +
    `<div class="row"><button class="btn primary" data-act="new" style="font-size:20px;min-height:54px;padding:0 26px">New game</button></div></div>`,
  { light: true, onClick: (act, b, done) => { if (act === 'new') { done(null); newGameDialog(); } } })
    .then(() => endCelebration());   // the shower runs while this dialog is open
}

// ---- wiring ----
guardDoubleTap();            // iOS Safari double-tap zooms despite the CSS; see js/taps.js
const board = new Board($('table'), {
  getState: () => game && game.state,
  onMove: doMove,
  onDeal: doDeal,
  isLocked: () => !game || game.won || modalOpen() || board.busy(),
});
board.rows = settings.rows === 1 ? 1 : 2;   // Settings > Phone layout; a save without the key keeps two rows

$('btn-new').addEventListener('click', () => newGameDialog());
$('btn-undo').addEventListener('click', doUndo);
$('btn-hint').addEventListener('click', doHint);
$('btn-restart').addEventListener('click', doRestart);
$('btn-stats').addEventListener('click', statsDialog);
$('btn-settings').addEventListener('click', settingsDialog);

// a quick redraw when the tablet wakes or turns
// the clock pauses while the page is hidden; the game is saved on the way out
document.addEventListener('visibilitychange', () => {
  if (!game) return;
  syncClock();
  if (document.hidden) saveGame(); else board.render(true);
});
window.addEventListener('pagehide', () => { if (game) { syncClock(); saveGame(); } });

async function init() {
  installFaceSprite();       // card-face shapes, and the court images start loading
  // the index font too (at most 1.5s), so the first cards drawn are already in it, and the painted back decoded
  // (at most 1.5s), so the opening deal shows it from the first frame
  const backed = art.loadManifest().then(() => {
    if (!settings.back || !art.listBacks().some(b => b.name === settings.back)) settings.back = art.defaultBack();
    return art.backReady(settings.back);
  });
  await Promise.all([loadLibrary(), backed, fontReady()]);
  season = art.applyArt(settings);
  if (!restoreGame()) {
    const mode = MODES.includes(settings.mode) ? settings.mode : 1;
    const { seed, dealNo } = pickDeal(mode);
    startGame(mode, seed, dealNo);
    if (!store.load('seen')) { store.save('seen', 1); newGameDialog(true); }
  }
}
init();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// testing handle
window.__gg = {
  E, board, fx: fxStats,
  get game() { return game; },
  // Preview the win effect without winning ('winter', 'spring', 'summer' or 'fall'; default the current season).
  // stopCelebrate() stops spawning and lets it fall away; stopCelebrate(true) clears it at once.
  celebrate(s) { celebrate(s || season); },
  stopCelebrate(now) { endCelebration(now); },
  // Run the effect by hand at 60fps for a preview pane that throttles requestAnimationFrame.
  stepCelebrate(sec) { stepCelebration(sec); },
  get library() { return library; },
  // Six runs done and two each one card short: tap the ace in column 4 to finish a run (Undo can take it back),
  // then the ace in column 8 to win.
  nearWin() {
    const s = game.state;
    const all = [...s.tableau.flat(), ...s.stock.flat(), ...s.done.flat()];
    const runs = [];
    const bySuit = {};
    for (const c of all) (bySuit[c.suit] = bySuit[c.suit] || []).push(c);
    for (const list of Object.values(bySuit)) {
      list.sort((a, b) => b.rank - a.rank);
      const n = list.length / 13;
      for (let k = 0; k < n; k++) runs.push(Array.from({ length: 13 }, (_, r) => list[r * n + k]));
    }
    runs.forEach(run => run.forEach(c => { c.up = true; }));
    const last = runs.pop(), next = runs.pop();
    s.done = runs;
    s.tableau = Array.from({ length: 10 }, () => []);
    s.tableau[0] = next.slice(0, 12);
    s.tableau[3] = [next[12]];
    s.tableau[5] = last.slice(0, 12);
    s.tableau[7] = [last[12]];
    s.stock = [];
    s.history = [];
    clearHintCycle();
    board.setGame(s);
    saveGame();
    updateBar();
  },
};
