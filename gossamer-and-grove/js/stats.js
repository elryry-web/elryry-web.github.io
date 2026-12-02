// Stats per mode (1, 2, 4 suits) and overall. A game is recorded once: when won, or when left unfinished after
// its first move.
import * as store from './store.js';

const KEYS = ['all', '1', '2', '4'];
const blank = () => ({ played: 0, won: 0, best: null, winMoves: 0, totalMoves: 0, streak: 0, bestStreak: 0 });

function fresh() {
  const modes = {};
  for (const k of KEYS) modes[k] = blank();
  return { v: 1, modes, recent: [] };
}

export function loadStats() {
  const s = store.load('stats');
  if (!s || s.v !== 1 || !s.modes) return fresh();
  for (const k of KEYS) s.modes[k] = { ...blank(), ...(s.modes[k] || {}) };
  if (!Array.isArray(s.recent)) s.recent = [];
  return s;
}

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

export function recordGame({ mode, dealNo, moves, won }) {
  const s = loadStats();
  for (const k of ['all', String(mode)]) {
    const a = s.modes[k];
    a.played++;
    a.totalMoves += moves;
    if (won) {
      a.won++;
      a.winMoves += moves;
      if (a.best == null || moves < a.best) a.best = moves;
      a.streak++;
      if (a.streak > a.bestStreak) a.bestStreak = a.streak;
    } else {
      a.streak = 0;
    }
  }
  s.recent.unshift({ n: dealNo, m: mode, mv: moves, w: !!won, d: today() });
  s.recent.length = Math.min(s.recent.length, 20);
  store.save('stats', s);
  return s;
}

export function bestFor(mode) { return loadStats().modes[String(mode)].best; }

export function resetStats() { store.remove('stats'); }

// ---- the stats screen ----
const LABEL = { all: 'All games', 1: '1 suit', 2: '2 suits', 4: '4 suits' };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function fmtDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[m - 1]} ${d}` + (y !== new Date().getFullYear() ? `, ${y}` : '');
}

export function statsHTML(tab) {
  const s = loadStats();
  const a = s.modes[tab];
  const pct = a.played ? Math.round((a.won / a.played) * 100) + '%' : '–';
  const avg = a.won ? Math.round(a.winMoves / a.won) : '–';
  const tile = (v, l) => `<div class="tile"><b>${v}</b><span>${l}</span></div>`;
  let h = `<div class="tabs" role="tablist">` +
    KEYS.map(k => `<button data-act="tab" data-tab="${k}" class="${k === tab ? 'on' : ''}">${LABEL[k]}</button>`).join('') + `</div>`;
  h += `<div class="grid">` +
    tile(a.played, 'Games played') + tile(a.won, 'Games won') + tile(pct, 'Won') +
    tile(a.best == null ? '–' : a.best, 'Fewest moves in a win') + tile(avg, 'Average moves per win') +
    tile(a.totalMoves, 'Total moves made') + tile(a.streak, 'Current win streak') + tile(a.bestStreak, 'Best win streak') +
    `</div>`;
  const rows = s.recent.filter(g => tab === 'all' || String(g.m) === tab);
  h += `<h3>${rows.length > 1 ? 'Last ' + rows.length + ' games' : rows.length ? 'Last game' : 'Recent games'}</h3>`;
  if (!rows.length) h += `<p class="muted">No games finished yet.</p>`;
  else {
    h += `<table class="recent"><tr><th>Date</th><th>Deal</th><th>Suits</th><th>Moves</th><th></th></tr>` +
      rows.map(g => `<tr><td>${esc(fmtDate(g.d))}</td><td>#${esc(g.n)}</td><td>${esc(g.m)}</td><td>${esc(g.mv)}</td>` +
        `<td class="${g.w ? 'won' : 'lost'}">${g.w ? 'Won' : 'Not won'}</td></tr>`).join('') + `</table>`;
  }
  return h;
}
