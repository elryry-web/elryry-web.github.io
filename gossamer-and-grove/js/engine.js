// Gossamer & Grove: Spider rules. Pure, no DOM. Shared with the solver's replay check (tools/).
//
// State:
//   seed, mode
//   tableau: 10 arrays of cards, bottom first. Card = { id, suit, rank, up }.
//   stock:   remaining deals, next first; each is 10 cards (card c goes on column c).
//   done:    completed K..A runs removed from the table, oldest first (arrays of 13 cards, K first).
//   moves:   the move counter: +1 per card/run move, +1 per deal, +1 per undo.
//   history: undo entries, oldest first.
//
// Card ids are 0..103 in the order dealFromSeed lists them (tableau column by column, bottom first, then the stock
// deal by deal), so a seed + mode is enough to rebuild every card from its id.

import { dealFromSeed } from './deal.js';

export function newGame(seed, mode) {
  const d = dealFromSeed(seed, mode);
  let id = 0;
  const tableau = d.tableau.map(col => col.map(c => ({ id: id++, suit: c.suit, rank: c.rank, up: c.up })));
  const stock = d.stock.map(row => row.map(c => ({ id: id++, suit: c.suit, rank: c.rank, up: false })));
  return { seed, mode, tableau, stock, done: [], moves: 0, history: [] };
}

// Index of the lowest card of the movable run at the top of column col (a same-suit run descending by one).
// Returns -1 for an empty column.
export function runStart(state, col) {
  const c = state.tableau[col];
  if (!c.length) return -1;
  let i = c.length - 1;
  while (i > 0 && c[i - 1].up && c[i - 1].suit === c[i].suit && c[i - 1].rank === c[i].rank + 1) i--;
  return i;
}

// Can the cards from index to the top of column `from` be picked up?
export function canPick(state, from, index) {
  const c = state.tableau[from];
  if (!c || index < 0 || index >= c.length || !c[index].up) return false;
  return index >= runStart(state, from);
}

export function canMove(state, from, index, to) {
  if (from === to || to < 0 || to > 9 || !canPick(state, from, index)) return false;
  const dest = state.tableau[to];
  if (!dest.length) return true;
  const top = dest[dest.length - 1];
  return top.up && top.rank === state.tableau[from][index].rank + 1;
}

// Remove a finished K..A run of one suit from the top of column col, flipping what it uncovers.
// Returns the record for undo, or null.
function collect(state, col) {
  const c = state.tableau[col];
  if (c.length < 13) return null;
  const base = c.length - 13;
  const suit = c[base].suit;
  for (let k = 0; k < 13; k++) {
    const card = c[base + k];
    if (!card.up || card.suit !== suit || card.rank !== 13 - k) return null;
  }
  state.done.push(c.splice(base, 13));
  let flipped = false;
  if (c.length && !c[c.length - 1].up) { c[c.length - 1].up = true; flipped = true; }
  return { col, flipped };
}

export function applyMove(state, from, index, to) {
  if (!canMove(state, from, index, to)) return false;
  const src = state.tableau[from];
  const run = src.splice(index, src.length - index);
  state.tableau[to].push(...run);
  let flipped = false;
  if (src.length && !src[src.length - 1].up) { src[src.length - 1].up = true; flipped = true; }
  const removed = collect(state, to);
  state.history.push({ t: 'm', from, index, to, n: run.length, flipped, removed: removed ? [removed] : [] });
  state.moves++;
  return true;
}

export function canDeal(state) {
  return state.stock.length > 0 && state.tableau.every(c => c.length > 0);
}

export function deal(state) {
  if (!canDeal(state)) return false;
  const row = state.stock.shift();
  row.forEach((card, c) => { card.up = true; state.tableau[c].push(card); });
  const removed = [];
  for (let c = 0; c < 10; c++) { const r = collect(state, c); if (r) removed.push(r); }
  state.history.push({ t: 'd', removed });
  state.moves++;
  return true;
}

function unremove(state, removed) {
  for (let k = removed.length - 1; k >= 0; k--) {
    const r = removed[k];
    const c = state.tableau[r.col];
    if (r.flipped) c[c.length - 1].up = false;
    c.push(...state.done.pop());
  }
}

// Take back the last move or deal (with its flip and run removal). Counts as a move.
export function undo(state) {
  const h = state.history.pop();
  if (!h) return false;
  unremove(state, h.removed);
  if (h.t === 'm') {
    const dest = state.tableau[h.to];
    const run = dest.splice(dest.length - h.n, h.n);
    const src = state.tableau[h.from];
    if (h.flipped) src[src.length - 1].up = false;
    src.push(...run);
  } else {
    const row = state.tableau.map(c => c.pop());
    row.forEach(card => { card.up = false; });
    state.stock.unshift(row);
  }
  state.moves++;
  return true;
}

// Back to the start of the deal. Restarting is many undos at once, and each one counts.
export function restart(state) {
  let n = 0;
  while (undo(state)) n++;
  return n;
}

export function canUndo(state) { return state.history.length > 0; }
export function isWon(state) { return state.done.length === 8; }
export function dealsLeft(state) { return state.stock.length; }

// Every legal move as { from, index, to }.
export function legalMoves(state) {
  const out = [];
  for (let from = 0; from < 10; from++) {
    const c = state.tableau[from];
    if (!c.length) continue;
    for (let index = runStart(state, from); index < c.length; index++) {
      for (let to = 0; to < 10; to++) if (canMove(state, from, index, to)) out.push({ from, index, to });
    }
  }
  return out;
}

// A move that changes something worth having: it flips a card, empties a column, frees a card from a place it
// already fitted, or joins a run to a card of its own suit. Moving a whole column into an empty one, or sliding a run
// from one fitting card to another equally fitting one, does not count.
export function isUseful(state, m) {
  const src = state.tableau[m.from];
  const card = src[m.index];
  const dest = state.tableau[m.to];
  if (m.index === 0) return dest.length > 0;          // empties a column
  const under = src[m.index - 1];
  if (!under.up) return true;                          // flips a card
  const fits = under.rank === card.rank + 1;
  if (!fits) return true;                              // takes the run off a card it doesn't fit
  if (!dest.length) return false;
  const top = dest[dest.length - 1];
  return top.suit === card.suit && under.suit !== card.suit;
}

// Nothing left to deal and no progress within reach. A single useful move (isUseful) is taken as proof enough; only
// when there is none does findProgress() look further. If that search runs out of time or states, the answer is
// "not stuck": a missing notice does no harm, a false one does.
export function isStuck(state) {
  if (isWon(state)) return false;
  if (state.stock.length) return false;
  if (legalMoves(state).some(m => isUseful(state, m))) return false;
  return findProgress(state).stuck === true;
}

// ---- progress search ------------------------------------------------------------------------------------------
// Progress is a face-down card turning up or a finished K..A run leaving the table. Play never takes either back
// (only Undo does), and a win needs eight runs removed, so with the stock empty a position from which no sequence of
// moves reaches progress is lost. findProgress() searches breadth first over the legal moves, on its own copy of
// the face-up cards (the game's state, history and move count are untouched), for the shortest such sequence.
//   { path: [{ from, index, to }, ...] }  the moves, the last of which turns a card or removes a run
//   { stuck: true }                       every reachable position was seen and none makes progress
//   { unknown: true }                     the cap (maxStates positions or maxMs) came first
// Face-down cards never change inside the search (turning one is the goal), so a column is its face-down count,
// fixed, and its face-up cards. Columns with nothing face down are interchangeable, so a position's key sorts
// them; the empty ones are tried as one destination, and a whole column is never moved into an empty one.
const SUIT_CODE = { S: 0, H: 1, D: 2, C: 3 };
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function findProgress(state, { maxStates = 5000, maxMs = 20 } = {}) {
  const t0 = now();
  const fd = [], start = [];
  for (const col of state.tableau) {
    let k = 0;
    while (k < col.length && !col[k].up) k++;
    fd.push(k);
    // a card is one character: 64 + suit * 16 + rank, so rank = code & 15 and suit = code >> 4
    start.push(col.slice(k).map(c => 64 + SUIT_CODE[c.suit] * 16 + c.rank));
  }
  const keyOf = cols => {
    let fixed = '';
    const free = [];
    for (let c = 0; c < 10; c++) {
      const s = String.fromCharCode.apply(null, cols[c]);
      if (fd[c]) fixed += s + '|'; else free.push(s);
    }
    return fixed + '/' + free.sort().join('|');
  };
  const pathTo = (node, last) => {
    const path = [last];
    for (let n = node; n.move; n = n.parent) path.push(n.move);
    return { path: path.reverse() };
  };
  // does column d, with run added on top, end in K..A of one suit?
  const finishes = (d, run) => {
    if (d.length + run.length < 13 || (run[run.length - 1] & 15) !== 1) return false;
    const all = d.concat(run), b = all.length - 13;
    for (let k = 0; k < 13; k++) if ((all[b + k] & 15) !== 13 - k || all[b + k] >> 4 !== all[b] >> 4) return false;
    return true;
  };
  const seen = new Set([keyOf(start)]);
  const queue = [{ cols: start, parent: null, move: null }];
  for (let head = 0; head < queue.length; head++) {
    if ((head & 7) === 7 && now() - t0 > maxMs) return { unknown: true };
    const node = queue[head], cols = node.cols;
    for (let from = 0; from < 10; from++) {
      const u = cols[from];
      if (!u.length) continue;
      let rs = u.length - 1;
      while (rs > 0 && u[rs - 1] >> 4 === u[rs] >> 4 && (u[rs - 1] & 15) === (u[rs] & 15) + 1) rs--;
      for (let i = rs; i < u.length; i++) {
        const rank = u[i] & 15, whole = i === 0 && !fd[from];
        let triedEmpty = false;
        for (let to = 0; to < 10; to++) {
          if (to === from) continue;
          const d = cols[to];
          if (!d.length) {
            if (fd[to] || whole || triedEmpty) continue;
            triedEmpty = true;
          } else if ((d[d.length - 1] & 15) !== rank + 1) continue;
          const move = { from, index: fd[from] + i, to };
          const run = u.slice(i);
          if ((i === 0 && fd[from]) || finishes(d, run)) return pathTo(node, move);
          const next = cols.slice();
          next[from] = u.slice(0, i);
          next[to] = d.concat(run);
          const key = keyOf(next);
          if (seen.has(key)) continue;
          if (seen.size >= maxStates) return { unknown: true };
          seen.add(key);
          queue.push({ cols: next, parent: node, move });
        }
      }
    }
  }
  return { stuck: true };
}

// Where a tap on (from, index) sends the run: a same-suit card one higher, then any card one higher, then an empty
// column (never a whole column into an empty one). Ties go to the nearest column to the right, wrapping. -1 if none.
export function bestDestination(state, from, index) {
  if (!canPick(state, from, index)) return -1;
  const card = state.tableau[from][index];
  let best = -1, bestScore = 0;
  for (let k = 1; k < 10; k++) {
    const to = (from + k) % 10;
    if (!canMove(state, from, index, to)) continue;
    const dest = state.tableau[to];
    let score;
    if (!dest.length) score = index === 0 ? 0 : 1;
    else score = dest[dest.length - 1].suit === card.suit ? 3 : 2;
    if (score > bestScore) { best = to; bestScore = score; }
  }
  return best;
}

// ---- save / restore -------------------------------------------------------------------------------------------
// Cards are stored as ids (face-down as -(id + 1)); the seed rebuilds suit and rank.

export function serialize(state) {
  const enc = c => (c.up ? c.id : -(c.id + 1));
  return {
    v: 1, seed: state.seed, mode: state.mode, moves: state.moves,
    tableau: state.tableau.map(col => col.map(enc)),
    stock: state.stock.map(row => row.map(c => c.id)),
    done: state.done.map(run => run.map(c => c.id)),
    history: state.history,
  };
}

export function restore(data) {
  if (!data || data.v !== 1) throw new Error('Unknown save');
  const fresh = newGame(data.seed, data.mode);
  const byId = [];
  for (const col of fresh.tableau) for (const c of col) byId[c.id] = c;
  for (const row of fresh.stock) for (const c of row) byId[c.id] = c;
  const seen = new Set();
  const get = (id, up) => {
    const c = byId[id];
    if (!c || seen.has(id)) throw new Error('Bad save');
    seen.add(id);
    c.up = up;
    return c;
  };
  const state = {
    seed: data.seed, mode: data.mode, moves: data.moves | 0,
    tableau: data.tableau.map(col => col.map(x => (x >= 0 ? get(x, true) : get(-x - 1, false)))),
    stock: data.stock.map(row => row.map(id => get(id, false))),
    done: data.done.map(run => run.map(id => get(id, true))),
    history: data.history || [],
  };
  if (seen.size !== 104 || state.tableau.length !== 10) throw new Error('Bad save');
  return state;
}
