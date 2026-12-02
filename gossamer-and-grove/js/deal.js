// Gossamer & Grove: seeded deal. Shared by the game and the offline solver (tools/).
// Implements DESIGN.md "Deals" exactly; changing anything here invalidates data/deals.json.

export const SUITS = { 1: ['S'], 2: ['S', 'H'], 4: ['S', 'H', 'D', 'C'] };

export function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// The 104 cards, shuffled: [{suit, rank}], rank 1 (A) .. 13 (K).
export function shuffledDeck(seed, mode) {
  const suits = SUITS[mode];
  if (!suits) throw new Error('Unknown mode: ' + mode);
  const cards = [];
  for (let i = 0; i < 8; i++) {
    const suit = suits[i % suits.length];
    for (let r = 1; r <= 13; r++) cards.push({ suit, rank: r });
  }
  const rng = mulberry32(seed >>> 0);
  for (let i = 103; i >= 1; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = cards[i]; cards[i] = cards[j]; cards[j] = t;
  }
  return cards;
}

// { tableau: 10 columns of {suit, rank, up} (bottom first), stock: 5 deals of 10 cards }
// stock[d][c] goes onto column c at deal d.
export function dealFromSeed(seed, mode) {
  const cards = shuffledDeck(seed, mode);
  const tableau = [];
  for (let c = 0; c < 10; c++) tableau.push([]);
  let k = 0;
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 10; col++) {
      if (row < (col < 4 ? 6 : 5)) {
        const card = cards[k++];
        tableau[col].push({ suit: card.suit, rank: card.rank, up: false });
      }
    }
  }
  for (const col of tableau) col[col.length - 1].up = true;
  const stock = [];
  for (let d = 0; d < 5; d++) {
    const row = [];
    for (let c = 0; c < 10; c++) {
      const card = cards[54 + 10 * d + c];
      row.push({ suit: card.suit, rank: card.rank, up: true });
    }
    stock.push(row);
  }
  return { tableau, stock };
}
