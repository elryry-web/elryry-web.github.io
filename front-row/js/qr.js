// Draws a QR code on the page itself, so the link in it is never sent anywhere.
// Byte mode, error correction M, versions 1 to 20 (up to 666 bytes). Built from the ISO/IEC 18004 rules.
const PER_BLOCK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26]; // error correction bytes, level M
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];

const spots = v => {                                        // centres of the small alignment squares
  if (v === 1) return [];
  const n = Math.floor(v / 7) + 2, step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2, out = [6];
  for (let p = v * 4 + 10; out.length < n; p -= step) out.splice(1, 0, p);
  return out;
};
const capacity = v => {                                     // all bytes in the code, data and correction
  let bits = (16 * v + 128) * v + 64;
  if (v > 1) { const n = Math.floor(v / 7) + 2; bits -= (25 * n - 10) * n - 55; if (v > 6) bits -= 36; }
  return Math.floor(bits / 8);
};
const times = (a, b) => { let r = 0; for (let i = 7; i >= 0; i--) { r = (r << 1) ^ ((r >>> 7) * 0x11d); r ^= ((b >>> i) & 1) * a; } return r; };
function generator(n) {
  const g = new Uint8Array(n); g[n - 1] = 1;
  for (let i = 0, root = 1; i < n; i++, root = times(root, 2)) for (let j = 0; j < n; j++) { g[j] = times(g[j], root); if (j + 1 < n) g[j] ^= g[j + 1]; }
  return g;
}
function remainder(data, g) {
  const r = new Uint8Array(g.length);
  for (const b of data) { const f = b ^ r[0]; r.copyWithin(0, 1); r[r.length - 1] = 0; for (let i = 0; i < g.length; i++) r[i] ^= times(g[i], f); }
  return r;
}
function codewords(bytes) {
  let v = 1;
  const room = () => capacity(v) - PER_BLOCK[v - 1] * BLOCKS[v - 1], head = () => (v < 10 ? 12 : 20);
  while (v <= 20 && head() + bytes.length * 8 > room() * 8) v++;
  if (v > 20) throw new RangeError('too long for this QR code');
  const bits = [], put = (x, n) => { for (let i = n - 1; i >= 0; i--) bits.push((x >>> i) & 1); };
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16); for (const b of bytes) put(b, 8);
  put(0, Math.min(4, room() * 8 - bits.length)); put(0, (8 - bits.length % 8) % 8);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < room(); pad ^= 0xfd) data.push(pad);
  // Split into blocks, then weave them together so a smudge hurts each a little.
  const n = BLOCKS[v - 1], ec = PER_BLOCK[v - 1], total = capacity(v), short = n - total % n, len = Math.floor(total / n) - ec, g = generator(ec);
  const parts = []; let at = 0;
  for (let i = 0; i < n; i++) { const d = data.slice(at, at += len + (i < short ? 0 : 1)); parts.push({ d, e: remainder(d, g) }); }
  const out = [];
  for (let i = 0; i <= len; i++) for (const p of parts) if (i < p.d.length) out.push(p.d[i]);
  for (let i = 0; i < ec; i++) for (const p of parts) out.push(p.e[i]);
  return { v, out };
}
const MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2,
  (x, y) => x * y % 2 + x * y % 3, (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2];

/** The code as rows of true (dark) and false. */
export function qrMatrix(textIn) {
  const { v, out } = codewords(new TextEncoder().encode(textIn)), size = v * 4 + 17;
  const m = Array.from({ length: size }, () => Array(size).fill(false)), fixed = m.map(r => r.slice());
  const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < size && y < size) { m[y][x] = !!on; fixed[y][x] = true; } };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(cx + x, cy + y, d !== 2 && d !== 4); }
  const al = spots(v), last = al.length - 1;
  al.forEach((cx, i) => al.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  }));
  const format = mask => {                                  // level M is 00, so the data is just the mask number
    let r = mask; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
    const f = ((mask << 10) | r) ^ 0x5412, bit = i => (f >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (v > 6) {
    let r = v; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
    const f = (v << 12) | r;
    for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3); set(a, b, (f >>> i) & 1); set(b, a, (f >>> i) & 1); }
  }
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < size; k++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - k : k;
      if (!fixed[y][x] && i < out.length * 8) { m[y][x] = !!((out[i >>> 3] >>> (7 - (i & 7))) & 1); i++; }
    }
  }
  const flip = f => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && f(x, y) === 0) m[y][x] = !m[y][x]; };
  let best = 0, low = Infinity;
  MASKS.forEach((f, n) => { format(n); flip(f); const p = penalty(m, size); if (p < low) { low = p; best = n; } flip(f); });
  format(best); flip(MASKS[best]);
  return m;
}
/** How hard a pattern is to scan. Lower is better. */
function penalty(m, size) {
  let p = 0, dark = 0;
  const line = s => {
    for (const run of s.match(/0+|1+/g)) if (run.length >= 5) p += run.length - 2;
    for (const eye of ['10111010000', '00001011101']) for (let at = s.indexOf(eye); at >= 0; at = s.indexOf(eye, at + 1)) p += 40;
  };
  for (let y = 0; y < size; y++) {
    line(m[y].map(Number).join('')); line(m.map(r => +r[y]).join(''));
    for (let x = 0; x < size; x++) {
      dark += m[y][x];
      if (x && y && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) p += 3;
    }
  }
  return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}
/** The code as an SVG element, dark on white with the quiet border a scanner needs. */
export function qrSvg(textIn, label) {
  const m = qrMatrix(textIn), n = m.length + 8, ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'), back = document.createElementNS(ns, 'path'), front = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`); svg.setAttribute('shape-rendering', 'crispEdges'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label);
  back.setAttribute('d', `M0 0h${n}v${n}H0z`); back.setAttribute('fill', '#fff');
  front.setAttribute('d', m.flatMap((r, y) => r.map((on, x) => on ? `M${x + 4} ${y + 4}h1v1h-1z` : '')).join('')); front.setAttribute('fill', '#000');
  svg.append(back, front);
  return svg;
}
