// The TURN relay, for networks that block direct calls. Off until CONFIG.relayUrl is set and this page has a relay pass (r).
// The pass and the credentials are never logged, and only ever go to our own Worker and to the browser's call engine.
import { CONFIG, STUN } from './config.js';

const PASS = /^[A-Za-z0-9_-]{22}$/;                                 // 128 random bits, made by randomId(16)
export const isRelayPass = (r) => typeof r === 'string' && PASS.test(r);
const WAIT = 3000;                                                  // a call waits this long for the Worker, then goes on without
const GIVE_UP = 10000;                                              // a slow answer up to here still serves the next connection
const AGAIN = 15000, AGAIN_REFUSED = 300000;                        // after a failure; after "wrong pass", which won't fix itself

// The pass goes in the body: an address can end up in logs. Plain text needs no permission request first, which saves a round trip.
const post = (fetch, url, r, signal) => fetch(url, { method: 'POST', body: r, headers: { 'Content-Type': 'text/plain' }, signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
/** https, or this computer while testing. */
function goodUrl(url) {
  try { const u = new URL(url); return u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)); } catch { return false; }
}

/**
 * One address each for UDP, TCP and TLS. Every extra one is another connection to try, and Firefox slows down from five servers.
 * Port 53 goes: browsers refuse it. If Cloudflare ever changes its ports, what it does offer is used.
 */
export function pickTurn(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (typeof s?.username !== 'string' || typeof s.credential !== 'string') continue;
    const all = [s.urls].flat().filter((u) => typeof u === 'string' && /^turns?:/.test(u) && !/:53(\?|$)/.test(u));
    const pick = (of, port) => of.find((u) => new RegExp(`:${port}(\\?|$)`).test(u)) || of[0];
    const tls = all.filter((u) => u.startsWith('turns:')), tcp = all.filter((u) => /^turn:.*transport=tcp/.test(u));
    const udp = all.filter((u) => !tls.includes(u) && !tcp.includes(u));
    const urls = [pick(udp, 3478), pick(tcp, 3478), pick(tls, 443)].filter(Boolean);
    if (urls.length) out.push({ urls, username: s.username, credential: s.credential });
  }
  return out;
}

/**
 * What CONFIG.iceServers should be for relay pass r: a function to ask before every new connection, or plain STUN when there is
 * no relay to use. It never throws and never takes longer than WAIT.
 * Credentials are renewed after half their life. A relayed call ends when they run out, so each one starts with plenty left.
 * The browser itself prefers a direct path: relayed ones have the lowest priority and are used only if nothing else connects.
 */
export function relayServers(r, { url = CONFIG.relayUrl, fetch = (...a) => globalThis.fetch(...a), now = () => Date.now(), wait = WAIT, giveUp = GIVE_UP } = {}) {
  if (!isRelayPass(r) || !url || !goodUrl(url)) return STUN;
  let have = null, asking = null, notBefore = 0;
  const alive = () => have && now() < have.ends;

  async function ask() {
    const t = now(), stop = new AbortController(), timer = setTimeout(() => stop.abort(), giveUp);
    let pause = AGAIN;
    try {
      const res = await post(fetch, url, r, stop.signal);
      if (res.status === 403) pause = AGAIN_REFUSED;
      const m = res.ok ? await res.json() : null, turn = pickTurn(m?.iceServers), life = Number(m?.ttl) * 1000;
      if (turn.length && life > 0) { have = { list: [STUN[0], ...turn], renew: t + life / 2, ends: t + life - Math.min(60000, life / 10) }; pause = 0; }
    } catch { /* the call goes on with what there is */ } finally { clearTimeout(timer); }
    notBefore = pause ? now() + pause : 0;
  }

  return async () => {
    if (have && now() < have.renew) return have.list;
    if (!asking && now() >= notBefore) asking = ask().finally(() => { asking = null; });
    if (asking) {
      let timer;
      await Promise.race([asking, new Promise((go) => { timer = setTimeout(go, wait); })]);
      clearTimeout(timer);
    }
    return alive() ? have.list : STUN;
  };
}

/**
 * For the setup dialog: is the relay ready for this pass? 'ok', 'off' (no address in config.js, or no pass), 'unreachable', or the
 * Worker's own code: 'pass', 'setup', 'key', 'upstream', 'slow', 'origin' (see relay/worker.js). It opens no relay connection.
 */
export async function checkRelay(r, { url = CONFIG.relayUrl, fetch = (...a) => globalThis.fetch(...a) } = {}) {
  if (!isRelayPass(r) || !url || !goodUrl(url)) return 'off';
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), GIVE_UP);
  try {
    const m = await (await post(fetch, url, r, stop.signal)).json();
    return pickTurn(m?.iceServers).length ? 'ok' : ['pass', 'setup', 'key', 'upstream', 'slow', 'origin'].includes(m?.error) ? m.error : 'unreachable';
  } catch { return 'unreachable'; } finally { clearTimeout(timer); }
}
