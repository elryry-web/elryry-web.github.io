// P-256 public point from a private number. WebCrypto can sign with a chosen key but won't work out its public half.
// Only used on the host's own key, once per page, so it is written to be short, not constant-time.
const hex = (s) => BigInt('0x' + s.replace(/ /g, ''));
const P = hex('ffffffff 00000001 00000000 00000000 00000000 ffffffff ffffffff ffffffff');
export const ORDER = hex('ffffffff 00000000 ffffffff ffffffff bce6faad a7179e84 f3b9cac2 fc632551');
const GX = hex('6b17d1f2 e12c4247 f8bce6e5 63a440f2 77037d81 2deb33a0 f4a13945 d898c296');
const GY = hex('4fe342e2 fe1a7f9b 8ee7eb4a 7c0f9e16 2bce3357 6b315ece cbb64068 37bf51f5');
const n = BigInt, mod = (a) => { const r = a % P; return r < n(0) ? r + P : r; };

function inverse(a) {
  let [r, s, x, y] = [P, mod(a), n(0), n(1)];
  while (s) { const q = r / s; [r, s] = [s, r - q * s]; [x, y] = [y, x - q * y]; }
  return mod(x);
}
// Points are [X, Y, Z], standing for (X/Z^2, Y/Z^3). null is the point at infinity.
function double([X, Y, Z]) {
  const zz = mod(Z * Z), yy = mod(Y * Y), b = mod(X * yy), a = mod(n(3) * (X - zz) * (X + zz)), x = mod(a * a - n(8) * b);
  return [x, mod(a * (n(4) * b - x) - n(8) * yy * yy), mod(n(2) * Y * Z)];
}
function addG(p) {
  if (!p) return [GX, GY, n(1)];
  const [X, Y, Z] = p, zz = mod(Z * Z), h = mod(GX * zz - X), r = mod(GY * zz * Z - Y);
  if (!h) return r ? null : double(p);
  const hh = mod(h * h), hhh = mod(h * hh), v = mod(X * hh), x = mod(r * r - hhh - n(2) * v);
  return [x, mod(r * (v - x) - Y * hhh), mod(Z * h)];
}
/** d (1 to ORDER - 1) -> { x, y } */
export function publicPoint(d) {
  if (typeof d !== 'bigint' || d < n(1) || d >= ORDER) throw new RangeError('scalar');
  let p = null;
  for (const bit of d.toString(2)) { if (p) p = double(p); if (bit === '1') p = addG(p); }
  const i = inverse(p[2]), ii = mod(i * i);
  return { x: mod(p[0] * ii), y: mod(p[1] * ii * i) };
}
export const toBytes = (v) => Uint8Array.from(v.toString(16).padStart(64, '0').match(/../g), (b) => parseInt(b, 16));
export const fromBytes = (b) => n('0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''));
