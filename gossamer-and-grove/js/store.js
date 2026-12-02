// localStorage under "gossamer.*", every access guarded. Never clear() — the origin is shared with other games.
const P = 'gossamer.';

export function load(key, fallback = null) {
  try {
    const raw = localStorage.getItem(P + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch (e) { return fallback; }
}

export function save(key, value) {
  try { localStorage.setItem(P + key, JSON.stringify(value)); return true; } catch (e) { return false; }
}

export function remove(key) {
  try { localStorage.removeItem(P + key); } catch (e) { /* ignore */ }
}
