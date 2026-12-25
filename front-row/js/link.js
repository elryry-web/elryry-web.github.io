// The introduction service (PeerJS broker) and the control channel. No media here.
import { CONFIG, iceServers } from './config.js';
import { hostPeerId, randomId } from './auth.js';

/**
 * Timers that keep their pace while the page is hidden behind a fullscreen game.
 * Browsers slow a hidden page's timers to once a minute, but not a worker's. Falls back to setTimeout.
 */
export function makeClock() {
  let w = null, n = 0;
  const jobs = new Map();
  try {
    const src = 'const t={};onmessage=e=>{const[i,ms]=e.data;if(ms<0){clearTimeout(t[i]);delete t[i]}else t[i]=setTimeout(()=>{delete t[i];postMessage(i)},ms)}';
    if (typeof Worker === 'function' && typeof document !== 'undefined') {
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      w = new Worker(url);
      w.onmessage = (e) => { const f = jobs.get(e.data); jobs.delete(e.data); f && f(); };
      // If the worker can't start, move what is waiting to ordinary timers.
      w.onerror = () => { w = null; for (const id of jobs.keys()) setTimeout(() => { const f = jobs.get(id); jobs.delete(id); f && f(); }, 1000); };
    }
  } catch { w = null; }
  return {
    after(ms, fn) {
      const id = ++n;
      jobs.set(id, fn);
      if (w) w.postMessage([id, ms]);
      else setTimeout(() => { const f = jobs.get(id); jobs.delete(id); f && f(); }, ms);
      return id;
    },
    cancel(id) { if (jobs.delete(id) && w) w.postMessage([id, -1]); },
    close() { jobs.clear(); w && w.terminate(); w = null; },
  };
}

let loading = null;
function loadPeerJS() {
  if (globalThis.Peer) return Promise.resolve(globalThis.Peer);
  return loading ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/peerjs.min.js', import.meta.url).href;
    s.onload = () => (globalThis.Peer ? res(globalThis.Peer) : rej(new Error('peerjs')));
    s.onerror = () => { s.remove(); rej(new Error('peerjs')); };
    document.head.append(s);
  }).catch((e) => { loading = null; throw e; });
}

/**
 * The one DTLS fingerprint in an SDP, or '' when there is none, more than one, or a line this doesn't fully understand:
 * a browser might accept what we'd overlook.
 */
export function soleFingerprint(sdp) {
  const text = String(sdp || ''), lines = text.match(/^[ \t]*a[ \t]*=[ \t]*fingerprint/gim) || [];
  const all = [...text.matchAll(/^a=fingerprint:(\S+) (\S+)[ \t]*$/gim)].map((m) => m[1].toLowerCase() + ' ' + m[2].toUpperCase());
  return all.length && all.length === lines.length && new Set(all).size === 1 ? all[0] : '';
}

class PeerChannel extends EventTarget {
  constructor(conn) {
    super();
    this.conn = conn; this.open = true;
    conn.on('data', (d) => {
      let m = null;
      try { m = JSON.parse(d); } catch { return; }
      if (m && typeof m === 'object') this.dispatchEvent(new CustomEvent('message', { detail: m }));
    });
    conn.on('close', () => this.ended());
    conn.on('error', () => {});
  }
  ended() { if (this.open) { this.open = false; this.dispatchEvent(new CustomEvent('close')); } }
  send(obj) { if (this.open) this.conn.send(JSON.stringify(obj)); }
  close() { try { this.conn.close(); } catch {} this.ended(); }
  /**
   * Who is really at each end. localDescription and remoteDescription would show a PENDING description, which a hostile broker
   * can put there while the connection itself runs to someone else. Empty = can't tell = refuse.
   */
  fingerprints() {
    const pc = this.conn.peerConnection;
    if (!pc || pc.signalingState !== 'stable') return { local: '', remote: '' };
    return { local: soleFingerprint(pc.currentLocalDescription?.sdp), remote: soleFingerprint(pc.currentRemoteDescription?.sdp) };
  }
  /**
   * The certificate the other end really showed, against the description. Where the browser can't show it (Firefox), the secure
   * connection must at least be up: one still being set up hasn't been checked against the description. Passes if it can tell neither.
   */
  async certificateFits() {
    let cert, state;
    try { state = this.conn.peerConnection?.sctp?.transport?.state; } catch {}
    if (typeof state === 'string' && state !== 'connected') return false;
    try { cert = this.conn.peerConnection?.sctp?.transport?.getRemoteCertificates?.()[0]; } catch {}
    const { remote } = this.fingerprints();
    if (!cert || !remote.startsWith('sha-256 ')) return !!remote;
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', cert));
    return remote === 'sha-256 ' + Array.from(d, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
  }
}

/**
 * The broker lets go of an address only for the token that claimed it, and hands it straight back to that token. So a new room
 * in this page, or this tab after a reload, never waits for its own old claim, and "taken" always means someone else.
 */
export const tokens = new Map();                                    // address -> token, for as long as this page lives

/**
 * Default transport. Each listen()/dial() is one attempt: on failure it emits 'error' and the room tries again.
 * Extra to the contract: event 'open' (the broker answered) and error type 'blocked'
 * (the broker found the other side, but no direct connection could be made).
 */
export class PeerTransport extends EventTarget {
  constructor(clock) {
    super();
    this.clock = clock; this.gen = 0; this.peer = null; this.pending = null; this.beating = false; this.ready = null; this.stale = false; this.knocks = new Set();
  }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  error(type) { this.emit('error', { type }); }

  /**
   * Extra to the contract: the network changed or the page was asleep, so the broker's socket may be dead without
   * saying so. The next listen() or dial() makes a fresh one. A live call is kept.
   */
  refresh() { this.stale = true; }

  /** Broker connection for `id`, reused while it is healthy. A Peer that carries a live call is never destroyed. */
  server(id, token) {
    const p = this.peer;
    if (this.stale && !this.ready) {
      this.stale = false;
      if (p && !p.destroyed && p.open) {
        this.hush = true;                                           // our own doing, not broker trouble
        try { this.onIncoming ? p.disconnect() : p.destroy(); } catch {}
        this.hush = false;
      }
    }
    if (p && !p.destroyed && p.open) { this.emit('open'); return Promise.resolve(p); }
    if (this.ready) return this.ready;
    const gen = this.gen;
    const attempt = (async () => {
      const Peer = await loadPeerJS();
      const ice = await iceServers();
      if (gen !== this.gen) throw { type: 'stopped' };
      let peer = this.peer;
      if (!peer || peer.destroyed) {
        this.rtc = { iceServers: ice };
        peer = this.peer = new Peer(id, { debug: 0, token, config: this.rtc });
        peer.on('connection', (c) => (this.onIncoming && gen === this.gen ? this.watch(c, true) : c.close()));
        peer.on('error', (e) => gen === this.gen && this.brokerError(e));
        peer.on('disconnected', () => {
          if (gen !== this.gen || this.ready || this.hush || peer !== this.peer) return;
          this.error('broker');
        });
      } else {
        this.rtc.iceServers = ice;
        if (peer.disconnected) peer.reconnect();
      }
      await new Promise((res, rej) => {
        const timer = this.clock.after(10000, () => end(rej, { type: 'timeout' }));
        const end = (f, v) => { this.clock.cancel(timer); peer.off('open', ok); peer.off('error', no); peer.off('close', shut); f(v); };
        const ok = () => end(res), no = (e) => end(rej, e), shut = () => end(rej, { type: 'network' });
        peer.on('open', ok); peer.on('error', no); peer.on('close', shut);
        if (peer.open) ok();
      }).catch((e) => {
        // Leave it in a state the next attempt can pick up: reconnect() if it ever worked, else a new Peer.
        try { if (e.type === 'timeout') peer._lastServerId ? peer.disconnect() : peer.destroy(); } catch {}
        throw e;
      });
      if (gen !== this.gen) throw { type: 'stopped' };
      this.beat();
      this.emit('open');
      return peer;
    })();
    this.ready = attempt;
    const clear = () => { if (this.ready === attempt) this.ready = null; };
    attempt.then(clear, clear);
    return attempt;
  }
  /** PeerJS reads this object again for every connection, so a page open for days still gives new ones working relay credentials. */
  async freshen() {
    const rtc = this.rtc, ice = await iceServers();
    if (rtc) rtc.iceServers = ice;
  }
  // PeerJS beats with page timers, which a hidden page slows past the broker's 60 s limit.
  beat() {
    if (this.beating) return;
    this.beating = true;
    const gen = this.gen;
    const step = () => {
      if (gen !== this.gen) return;
      try { if (this.peer?.open) this.peer.socket.send({ type: 'HEARTBEAT' }); } catch {}
      this.freshen();                                               // PeerJS can't wait for them when someone knocks
      this.clock.after(15000, step);
    };
    this.clock.after(15000, step);
  }
  brokerError(e) {
    if (e?.type === 'peer-unavailable' && this.pending) this.settle(this.pending, 'no-host');
  }
  /**
   * The token outlives a reload in sessionStorage, but is only there while the page is being left, so "Duplicate tab" can't
   * copy a live one.
   */
  hostToken(id) {
    if (this.token) return this.token;
    const k = 'frontrow.tok.' + id.slice(3, 11);
    let kept = null;
    try { kept = sessionStorage.getItem(k); sessionStorage.removeItem(k); } catch {}
    this.token = tokens.get(id) || kept || randomId(12);
    tokens.set(id, this.token);
    this.leaving = () => { try { sessionStorage.setItem(k, this.token); } catch {} };
    globalThis.addEventListener?.('pagehide', this.leaving);
    return this.token;
  }
  listen(key) {
    const gen = this.gen, job = this.listening = {};                // only the newest attempt reports
    this.onIncoming = true;
    this.keepAwake();
    (async () => {
      const id = await hostPeerId(key);
      if (gen === this.gen) await this.server(id, this.hostToken(id));
    })().catch((e) => {
      if (gen === this.gen && this.listening === job && e.type !== 'stopped') this.error(e.type === 'unavailable-id' ? 'duplicate-host' : 'broker');
    });
  }
  dial(key) {
    const gen = this.gen;
    if (this.pending) { const old = this.pending; this.pending = null; old.conn?.close(); }
    const job = this.pending = { conn: null };
    (async () => {
      const id = await hostPeerId(key);
      if (gen !== this.gen || this.pending !== job) return;
      const peer = await this.server('frg-' + randomId(16).replace(/[^A-Za-z0-9]/g, 'x') + 'z', randomId(12));
      await this.freshen();
      if (gen !== this.gen || this.pending !== job) return;
      job.conn = peer.connect(id, { reliable: true, serialization: 'raw' });
      if (!job.conn) throw { type: 'network' };
      this.watch(job.conn, false, job);
    })().catch((e) => {
      if (gen === this.gen && this.pending === job && e.type !== 'stopped') {
        this.pending = null;
        if (e.type === 'unavailable-id') try { this.peer?.destroy(); } catch {}   // no call is live while dialling
        this.error('broker');
      }
    });
  }
  /** End a dial attempt with an error. */
  settle(job, type) {
    if (this.pending !== job) return;
    this.pending = null;
    try { job.conn?.close(); } catch {}
    this.error(type);
  }
  /** Wait for a control connection to open, or say why it didn't. */
  watch(conn, incoming, job) {
    const gen = this.gen, pc = conn.peerConnection;
    let over = false;
    const finish = () => { over = true; this.clock.cancel(timer); this.knocks.delete(drop); };
    const drop = () => { if (!over) { finish(); try { conn.close(); } catch {} } };
    const failed = (late) => {
      if (over) return;
      finish();
      if (!incoming && late) this.stale = true;                     // no answer at all, not even from the broker
      const met = incoming || !!pc?.remoteDescription;       // the other side did answer
      try { conn.close(); } catch {}
      if (gen !== this.gen) return;
      if (incoming) this.error('blocked');
      else this.settle(job, met ? 'blocked' : 'no-host');
    };
    const timer = this.clock.after(12000, () => failed(true));
    if (incoming) {
      // Anyone can knock through the broker, and each knock costs a connection. The oldest unanswered one makes room.
      this.knocks.add(drop);
      if (this.knocks.size > CONFIG.maxKnocks) this.knocks.values().next().value();
    }
    conn.on('error', () => failed(false));
    conn.on('open', () => {
      if (over) return;
      finish();
      if (gen !== this.gen || (!incoming && this.pending !== job)) return conn.close();
      if (!incoming) this.pending = null;
      this.emit('channel', new PeerChannel(conn));
    });
  }
  // Holding a web lock asks the browser not to freeze this tab while it waits in the background.
  keepAwake() {
    if (this.unlock || !globalThis.navigator?.locks) return;
    let free;
    const held = new Promise((r) => { free = r; });
    this.unlock = free;
    navigator.locks.request('frontrow-awake', { mode: 'shared' }, () => held).catch(() => {});
  }
  close() {
    this.gen++;
    this.pending = null; this.onIncoming = false; this.knocks.clear(); this.beating = false; this.ready = null;
    this.unlock?.(); this.unlock = null;
    if (this.leaving) globalThis.removeEventListener?.('pagehide', this.leaving);
    this.token = this.leaving = null;
    try { this.peer?.destroy(); } catch {}
    this.peer = null;
  }
}
