// Gossamer & Grove: game flow, header, dialogs, saving.
import * as E from './engine.js';
import * as store from './store.js';
import * as art from './art.js';
import { Board, celebrate } from './ui.js';
import { loadStats, recordGame, bestFor, resetStats, statsHTML } from './stats.js';

const $ = id => document.getElementById(id);
const MODES = [1, 2, 4];
const SUITS_LABEL = { 1: '1 suit', 2: '2 suits', 4: '4 suits' };

let library = null;          // { 1: [seeds], 2: [...], 4: [...] }
let settings = { season: 'auto', back: null, mode: 1, ...store.load('settings', {}) };
let game = null;             // { state, dealNo, won }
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
  game = { state: E.newGame(seed, mode), dealNo, won: false };
  settings.mode = mode;
  store.save('settings', settings);
  hideNotice();
  board.setGame(game.state);
  saveGame();
  updateBar();
}

function saveGame() {
  store.save('game', { ...E.serialize(game.state), dealNo: game.dealNo, won: game.won });
}

function restoreGame() {
  const d = store.load('game');
  if (!d) return false;
  try {
    const state = E.restore(d);
    if (d.won || E.isWon(state)) return false;
    const i = library[state.mode] ? library[state.mode].indexOf(state.seed) : -1;
    game = { state, dealNo: i >= 0 ? i + 1 : d.dealNo, won: false };
    board.setGame(state);
    updateBar();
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
  if (E.isWon(s) && !game.won) {
    game.won = true;
    recordGame({ mode: s.mode, dealNo: game.dealNo, moves: s.moves, won: true });
    saveGame();
    board.render();
    updateBar();
    hideNotice();
    celebrate(season);
    setTimeout(showWin, 1500);
    return;
  }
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
  if (!game || game.won || modalOpen()) return;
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
  if (!game || game.won || !E.undo(game.state)) return;
  afterChange();
}

async function doRestart() {
  if (!game || game.won || !E.canUndo(game.state)) return;
  if (!(await confirmBox('Start this deal over?', 'Each move taken back counts as a move, the same as Undo.', 'Start over', 'Keep playing'))) return;
  E.restart(game.state);
  afterChange();
}

// ---- header ----
function updateBar() {
  const s = game.state;
  $('moves').textContent = s.moves;
  $('runs').textContent = s.done.length + '/8';
  $('dealsleft').textContent = s.stock.length;
  $('dealname').textContent = `Deal #${game.dealNo} · ${SUITS_LABEL[s.mode]}`;
  $('btn-undo').disabled = game.won || !E.canUndo(s);
  $('btn-restart').disabled = game.won || !E.canUndo(s);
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

function openModal(html, { onClick, closable = true, cls = '' } = {}) {
  const panel = $('panel');
  panel.className = 'panel ' + cls;
  panel.innerHTML = (closable ? `<button class="close" data-act="close" aria-label="Close">×</button>` : '') + html;
  panel.scrollTop = 0;
  $('modal').hidden = false;
  return new Promise(resolve => {
    modalClose = v => { $('modal').hidden = true; modalClose = null; panel.onclick = null; resolve(v); };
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
      `<div class="row end"><button class="btn primary" data-act="deal" style="font-size:20px;min-height:54px;padding:0 26px">Deal a new game</button></div>` +
      `<h3>Or play a deal by its number</h3>` +
      `<div class="row"><input id="dealno" type="number" inputmode="numeric" min="1" max="${n}" placeholder="1–${n}">` +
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

function settingsDialog() {
  const render = () => {
    const opts = ['auto', ...art.SEASONS].map(s => {
      const img = s === 'auto' ? art.sceneImage(art.seasonFor()) : art.sceneImage(s);
      const label = s === 'auto' ? `Automatic <small>(${art.SEASON_LABEL[art.seasonFor()]})</small>` : art.SEASON_LABEL[s];
      return `<button class="opt ${settings.season === s ? 'on' : ''}" data-act="season" data-v="${s}"><span class="sw" style='background-image:${img}'></span><span>${label}</span></button>`;
    }).join('');
    const backs = art.listBacks().map(b =>
      `<button class="opt ${settings.back === b.name ? 'on' : ''}" data-act="back" data-v="${b.name}"><span class="bk" style='background-image:${b.image}'></span><span>${b.label}</span></button>`).join('');
    return `<h2>Settings</h2><h3>Season</h3><div class="opts">${opts}</div><h3>Card back</h3><div class="opts">${backs}</div>` +
      `<div class="row end"><button class="btn primary" data-act="close">Done</button></div>`;
  };
  openModal(render(), {
    onClick: (act, b) => {
      if (act === 'season') settings.season = b.dataset.v;
      else if (act === 'back') settings.back = b.dataset.v;
      else return;
      store.save('settings', settings);
      season = art.applyArt(settings);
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
    `<p>Moves</p><div class="big-num">${s.moves}</div>` +
    `<p>${isBest ? `That's your best for ${SUITS_LABEL[s.mode]}!` : `Your best for ${SUITS_LABEL[s.mode]}: <b>${best}</b>`}</p>` +
    `<div class="row"><button class="btn primary" data-act="new" style="font-size:20px;min-height:54px;padding:0 26px">New game</button></div></div>`,
  { onClick: (act, b, done) => { if (act === 'new') { done(null); newGameDialog(); } } });
}

// ---- wiring ----
const board = new Board($('table'), $('stock'), $('runs'), {
  getState: () => game && game.state,
  onMove: doMove,
  onDeal: doDeal,
  isLocked: () => !game || game.won || modalOpen(),
});

$('btn-new').addEventListener('click', () => newGameDialog());
$('btn-undo').addEventListener('click', doUndo);
$('btn-restart').addEventListener('click', doRestart);
$('btn-stats').addEventListener('click', statsDialog);
$('btn-settings').addEventListener('click', settingsDialog);

// a quick redraw when the tablet wakes or turns
document.addEventListener('visibilitychange', () => { if (!document.hidden && game) board.render(true); });

async function init() {
  await Promise.all([loadLibrary(), art.loadManifest()]);
  if (!settings.back || !art.listBacks().some(b => b.name === settings.back)) settings.back = art.defaultBack();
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
  E, board,
  get game() { return game; },
  get library() { return library; },
  // Seven runs done, the eighth one card short: tap the ace to win.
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
    const last = runs.pop();
    s.done = runs;
    s.tableau = Array.from({ length: 10 }, () => []);
    s.tableau[0] = last.slice(0, 12);
    s.tableau[3] = [last[12]];
    s.stock = [];
    s.history = [];
    board.setGame(s);
    saveGame();
    updateBar();
  },
};
