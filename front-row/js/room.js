// The room: one host, one guest, everything the interface talks to. Contract: DESIGN.md.
//
// Shape: the transport hands over control channels. Each channel becomes a session object `s`; only this.s is live,
// and every callback checks that its session is still this.s, so a late 'close' from an old channel does nothing.
// The guest does all the dialling (and a device of the host's that is taking over: takeOver()). The host makes the media offer. Tracks live on the room and are put onto
// whatever media connection exists by _sync(), so they survive a reconnect.
import { CONFIG, RUNGS, PRESETS, iceServers } from './config.js';
import { Handshake, hostIdentity, keyBytes, linkPartsFrom, newHostSecret, newKey, randomId, roomKeyFrom } from './auth.js';
import { PeerTransport, makeClock } from './link.js';
import * as media from './media.js';
import { CamShare, Ceiling, Finder } from './rate.js';
import { RateReader, Sampler, cleanHalf, estimateDelay, measureDelay, merge, struggling } from './stats.js';

export { newKey, newHostSecret, roomKeyFrom, linkPartsFrom };
export { canCaptureSystemAudio, canShareScreen, camChoices, listDevices } from './media.js';
/** A host needs `hostSecret`; a guest needs `key` and `pin` from its link. Extras beyond the contract: `guestId` (who a returning guest is), `timing` (overrides CONFIG.timing, for tests). */
export function createRoom(options) { return new Room(options); }

const MIC = 0, CAM = 1, SCREEN = 2, SOUND = 3;
const cleanName = (n) => (typeof n === 'string' && n.trim() ? n.trim().slice(0, 60) : null);
const now = () => performance.now();
// Never sent or believed unless the control channel still runs between the two ends that were proven.
const PRIVATE = new Set(['offer', 'answer', 'ice', 'take']);
const stopAll = (stream) => stream?.getTracks().forEach((t) => t.stop());
const pageId = randomId(9);

function deviceId() {
  try {
    let id = localStorage.getItem('frontrow.device');
    if (!id) localStorage.setItem('frontrow.device', id = randomId(9));
    return id;
  } catch { return pageId; }
}
const realDevices = {
  getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
  getDisplayMedia: (o) => navigator.mediaDevices.getDisplayMedia(o),
  enumerateDevices: () => navigator.mediaDevices.enumerateDevices(),
};

class Room extends EventTarget {
  constructor({ role, key, pin, hostSecret, name, transport, devices, settings, guestId, timing }) {
    super();
    Object.assign(this, { role, key, pin, name: cleanName(name), devices: devices || realDevices });
    this.host = role === 'host';
    this.secret = this.host && hostSecret ? hostSecret : null;
    if (this.host) this.key = this.identity = null;                 // worked out from the secret in start()
    this.T = { ...CONFIG.timing, ...timing };
    this.given = transport || null;
    // An injected transport means a test, where several guests share one browser's storage.
    this.gid = guestId || (transport ? randomId(9) : null);
    this.sid = randomId(9);
    this.state = Object.freeze({
      phase: 'idle', error: null, peerName: null, mic: false, cam: false, sharing: false, shareAudio: false, ownAudioExcluded: false,
      peerMic: false, peerCam: false, preset: Object.hasOwn(PRESETS, settings?.preset) ? settings.preset : this.host ? media.defaultPreset() : '1440p60',
      facing: null, canFlip: false, lowered: null, micLost: false, camLost: false,
      // camGives and camFps: short side and frame rate the camera is really set to. micId and camId: the devices really in use.
      camQuality: media.camChoices().includes(settings?.camQuality) ? settings.camQuality : media.defaultCam(), camGives: null, camHeld: null, camFps: null, micId: null, camId: null,
    });
    this.pick = { mic: settings?.micId || '', cam: settings?.camId || '' };                       // the person's choice; '' = the default one
    this.streams = Object.freeze({ remoteVoice: null, remoteCam: null, screen: null, localCam: null, localMic: null });
    this.running = false; this.life = 0; this.s = null;
    this.mic = { want: false, track: null, lost: false, quiet: false, tried: false, chain: Promise.resolve(), kind: 'mic' };
    this.cam = { want: false, track: null, lost: false, quiet: false, tried: false, chain: Promise.resolve(), kind: 'cam' };
    this.share = null; this.shareSeq = 0; this.picking = false;
    this.fit = null; this.taking = null; this.standby = false; this.claiming = null; this.wish = {}; this.knocks = new Set(); this.facing = 'user'; this.badProofs = 0;
    this.panel = new Sampler(role); this.camOut = new Sampler('host'); this.camIn = new Sampler('guest'); this.log = [];
    this.onPage = this.onPage.bind(this);
  }

  // ---- small helpers ----
  _set(patch) {
    if (!Object.keys(patch).some((k) => this.state[k] !== patch[k])) return;
    this.state = Object.freeze({ ...this.state, ...patch });
    this.dispatchEvent(new CustomEvent('state', { detail: this.state }));
  }
  _streams(patch) {
    if (!Object.keys(patch).some((k) => this.streams[k] !== patch[k])) return;
    this.streams = Object.freeze({ ...this.streams, ...patch });
    this.dispatchEvent(new CustomEvent('streams', { detail: this.streams }));
  }
  _after(ms, fn) { const life = this.life; return this.clock.after(ms, () => { if (this.running && life === this.life) fn(); }); }
  _live(s) { return this.running && this.s === s; }
  _send(s, m) {
    if (PRIVATE.has(m.t) && !s.hs.still()) return this._lost(s, 'gone');
    try { s.ch.send(m); } catch {}
  }

  // ---- start and stop ----
  /**
   * Also "try again now" on a live or failed room, which never stops a track or a share. Also starts again after stop().
   * Does not ask for the microphone: call setMic(true).
   */
  start() {
    if (this.running) return this._retry();
    if (this.host ? !keyBytes(this.secret) : !keyBytes(this.key) || !keyBytes(this.pin)) return this._set({ phase: 'failed', error: 'badkey' });
    if (typeof RTCPeerConnection !== 'function' || !globalThis.crypto?.subtle) return this._set({ phase: 'failed', error: 'unsupported' });
    if (this.host && !this.identity) {                                             // a moment's work, then for real
      const turn = this.deriving = {};
      this._set({ phase: 'waiting', error: null });
      hostIdentity(this.secret).then((id) => { this.identity = id; this.key ||= id.key; if (this.deriving === turn) this.start(); },
        () => this.deriving === turn && this._set({ phase: 'failed', error: 'unsupported' }));
      return;
    }
    this.deriving = null;
    this.running = true;
    const life = ++this.life;
    this.clock = makeClock();
    this.gid ||= deviceId();
    const t = this.transport = this.given || new PeerTransport(this.clock);
    this.wires = {
      channel: (e) => this.life === life && (this.taking && this.given ? this.taking.channel(e.detail) : this._channel(e.detail)),
      error: (e) => this.life === life && (this.taking ? this.given && e.detail?.type !== 'duplicate-host' && this.taking.miss() : this._linkError(e.detail?.type)),
      open: () => this.life === life && this._linkOk(),
    };
    for (const k in this.wires) t.addEventListener(k, this.wires[k]);
    Object.assign(this, { dialTimer: 0, blocked: 0, offline: 0, standby: false, claimUntil: 0, wish: {}, rejoinUntil: 0, lastTick: now(), badProofs: 0, encode: null });
    this._set({ phase: this.host ? 'waiting' : 'connecting', error: null });
    if (this.host) { t.listen(this.key); this.encodeReady = media.probe('encode').then((e) => { if (this.life === life) this.encode = e; }, () => {}); }
    else {
      this.capsReady = media.guestCaps().catch(() => ({ decode: {}, first: 0 })); this._dial();
      media.probe('encode').then((e) => { if (this.life === life) { this.encode = e; this._tuneCam(); } }, () => {});
    }
    this._after(this.T.tick, () => this._tick()); this._after(this.T.steer, () => this._steer());
    if (typeof window !== 'undefined') for (const k of ['pagehide', 'pageshow', 'online']) window.addEventListener(k, this.onPage);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onPage);
    this.net = globalThis.navigator?.connection;                    // Chrome on Android
    this.netType = this.net?.type;
    this.net?.addEventListener?.('change', this.onPage);
  }
  /** Try again now. Local tracks and the share are left alone. */
  _retry() {
    if (this.taking) return;
    const s = this.s, failed = this.state.phase === 'failed';
    if (s?.authed) {
      if (this.state.phase === 'connected') return this._prove(s);
      s.fails = 0;
      if (failed) this._set({ phase: 'reconnecting', error: null });
      if (!this.host) this._send(s, { t: 'need', g: s.g });
      else if (s.pc && ['failed', 'disconnected', 'closed'].includes(s.pc.connectionState)) { s.failedPc = null; this._mediaFailed(s, s.pc); }
      return this._prove(s);
    }
    if (s) return;                                                  // a proof is under way
    if (this.standby) return void this._claim();
    this.blocked = this.badProofs = 0;
    if (this.host) {
      this.offline = Math.min(this.offline, 1);                     // still down = say so at once, not after another two misses
      if (failed) this._set({ phase: this._idlePhase(), error: null });
      this._listenLater(0);
    } else {
      this.offline = 0;
      if (failed) this._set({ phase: 'connecting', error: null });
      this._redial(0);
    }
  }

  /** reason 'newlink' tells a connected guest that this link is finished. */
  stop({ reason } = {}) { this._end(reason === 'newlink' ? 'newlink' : 'left'); }
  /** Leave and turn everything off. */
  _end(why, shown = { phase: 'idle', error: null }) {
    this.deriving = null;
    this._halt(why);
    this._release(shown);
  }
  /** Camera, microphone and screen off, and say so. */
  _release(shown) {
    this.shareSeq++;
    this._endShare();
    for (const d of [this.mic, this.cam]) { d.want = d.lost = d.quiet = false; d.track?.stop(); d.track = null; }
    this._streams({ localCam: null, localMic: null });
    this._set({ ...shown, camGives: null, camHeld: null, camFps: null, micId: null, camId: null, facing: null, canFlip: false, micLost: false, camLost: false, peerName: null, mic: false, cam: false, sharing: false, shareAudio: false, ownAudioExcluded: false });
  }
  /** Leave the network but keep the local tracks. */
  _halt(why) {
    if (!this.running) return;
    this.taking?.done('unreachable');
    this.claiming?.(false);
    this.knocks.clear();
    const s = this.s;
    this.s = null; this.running = false; this.life++;
    this.net?.removeEventListener?.('change', this.onPage);
    if (typeof window !== 'undefined') for (const k of ['pagehide', 'pageshow', 'online']) window.removeEventListener(k, this.onPage);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onPage);
    if (s) { this._send(s, { t: 'bye', why }); this._dispose(s, true); }
    const { transport: t, wires, clock } = this;
    for (const k in wires) t.removeEventListener(k, wires[k]);
    clock.close();
    // Give the goodbye a moment to leave before the connection goes. (An injected transport may be reused at once.)
    if (!this.given) setTimeout(() => t.close(), 250);
    else t.close();
    this._clearPeer();
  }
  onPage(e) {
    if (e.type === 'pagehide') {
      if (this.s) this._send(this.s, { t: 'bye', why: 'gone' });
    } else if (e.type === 'pageshow') {
      if (!e.persisted) return;                                     // back from the browser's page cache: connections are dead
      this.transport.refresh?.();
      if (this.s) this._lost(this.s, 'gone');
      else this._wake(true);
    } else if (e.type === 'change') {
      const type = this.net?.type;                                  // this event also fires for mere speed changes
      if (type && type !== this.netType) { this.netType = type; if (type !== 'none') this._wake(true); }
    } else if (e.type === 'online') this._wake(true);
    else if (document.visibilityState === 'visible') {
      this._wake(now() - this.lastTick > this.T.tick * 3);          // no ticks = the phone had put this page to sleep
      this._restore();
    }
  }
  /** Something may have happened to the network. Find out now instead of waiting for the heartbeat. */
  _wake(moved) {
    if (moved) this.transport.refresh?.();
    const s = this.s;
    if (s?.authed) {
      this._prove(s);
      if (moved) this.host ? this._restartIce(s) : this._send(s, { t: 'restart', g: s.g });
    } else if (this.taking || s) return;
    else if (!this.host) { if (this.redialAt) this._redial(0); }
    else if (moved) this._listenLater(0);
  }
  /** Ask for a sign of life. None = this session is dead, and a new one is quicker than waiting. */
  _prove(s) {
    if (s.proving) return;
    s.proving = true;
    const asked = now();
    this._send(s, { t: 'ping' });
    this._after(this.T.probe, () => {
      s.proving = false;
      if (!this._live(s) || s.lastSeen > asked) return;
      this.transport.refresh?.();                                   // whatever killed the call may have killed the broker's socket
      this._lost(s, 'gone');
    });
  }

  // ---- finding each other ----
  _dial() {
    if (this.s || !this.running) return;
    this.redialAt = 0;
    this.clock.cancel(this.dialTimer);
    this.dialTimer = this._after(this.T.dial, () => this._linkError('no-host'));
    try { this.transport.dial(this.key); } catch { this._linkError('broker'); }
  }
  _redial(ms) {
    this.clock.cancel(this.dialTimer);
    this.redialAt = now() + ms + 1;
    this.dialTimer = this._after(ms, () => this._dial());
  }
  _linkOk() {
    this.offline = 0;
    if (this.standby) return;
    if (['broker', 'duplicate-host', 'stranger'].includes(this.state.error)) this._set({ phase: this._idlePhase(), error: null });
    this.claiming?.(true);
  }
  // 'failed' with 'broker', 'blocked' or 'badkey' is only what is shown: it keeps trying underneath and recovers by itself.
  // One miss is not shown, so a short hiccup doesn't alarm anyone. 'duplicate-host' waits for the person: see _standDown().
  _linkError(type) {
    this.offline = type === 'broker' ? this.offline + 1 : 0;
    if (this.host) {
      if (type === 'blocked') {
        if (++this.blocked < 2 || this.s) return;
        this._set({ phase: 'failed', error: 'blocked' });
        this.clock.cancel(this.blockTimer);
        this.blockTimer = this._after(this.T.rejoin, () => { this.blocked = 0; if (this.state.error === 'blocked' && !this.s) this._set({ phase: 'waiting', error: null }); });
        return;
      }
      if (type === 'duplicate-host') {
        if (now() < this.claimUntil) return this._listenLater(this.T.takeoverRetry);       // it just let go for us, on proof
        return this._standDown();
      }
      if (this.claiming) return this._standDown();                  // the tap got no answer, so it is used up
      if (!this.s && this.offline >= 2) this._set({ phase: 'failed', error: 'broker' });
      return this._listenLater(this.T.listenRetry);
    }
    if (this.s) return;                                             // the call itself doesn't need the broker
    this.blocked = type === 'blocked' ? this.blocked + 1 : 0;
    if (this.blocked >= 2) this._set({ phase: 'failed', error: 'blocked' });
    else if (this.offline >= 2) this._set({ phase: 'failed', error: 'broker' });
    else this._set({ phase: this._idlePhase(), error: null });
    this._redial(this.T.redial);
  }
  _listenLater(ms) {
    this.clock.cancel(this.listenTimer);
    if (this.standby) return;
    this.listenTimer = this._after(ms, () => {
      this.transport.listen(this.key);
      // The contract has no "listening" event, so for an injected transport no news is good news.
      if (this.given) this.listenTimer = this._after(this.T.listenRetry, () => this._linkOk());
    });
  }
  /**
   * Host: someone else has this address, so stop asking for it until the person taps. Asking on would bring a replaced link
   * back to life here the moment another device made a new one. Nothing of ours is ever in the way: see `tokens` in link.js.
   * A call that is already running carries on, since it doesn't need the address.
   */
  _standDown(error = 'duplicate-host') {
    this.standby = true;
    this.clock.cancel(this.listenTimer);
    this.claiming?.(false);
    if (this.s) return;
    const on = (d) => d.want || d.lost;
    if (on(this.mic) || on(this.cam)) this.wish = { mic: on(this.mic), cam: on(this.cam) };
    this._release({ phase: 'failed', error });
  }
  /** One try at the address, because the person asked. -> Promise<bool> */
  async _claim() {
    if (this.claiming) return false;
    const life = this.life, mine = await new Promise((r) => { this.claiming = r; this.standby = false; this._listenLater(0); });
    if (life !== this.life) return false;
    this.claiming = null;
    if (mine) this._regain();
    return mine;
  }
  /** This is the host now: turn on again what was on, or asked for, before it had to wait. */
  _regain() {
    const { mic, cam } = this.wish;
    this.wish = {};
    if (mic && cam) this.setMicAndCam(); else if (mic || cam) this._device(mic ? this.mic : this.cam, true);
  }
  _aside() { return this.standby && !this.s; }
  /** What to show while the other side isn't here. */
  _idlePhase() { return now() < this.rejoinUntil ? 'reconnecting' : 'waiting'; }

  // ---- sessions ----
  _channel(ch) {
    if (!this.host) { this.clock.cancel(this.dialTimer); if (this.s) return ch.close(); }
    const s = { ch, authed: false, early: [], lastSeen: now(), g: 0, r: 0, rIn: 0, pc: null, tx: null, ice: [], fails: 0, over: 0, half: null, sampler: new Sampler(this.role), chain: Promise.resolve(), nego: Promise.resolve() };
    s.hs = new Handshake(ch, this.role, this.key, this);
    if (!this.host) this.s = s;
    else {
      // Anyone can knock. The oldest who hasn't come in makes room, so a crowd can't keep the real guest out for long.
      this.knocks.add(s);
      if (this.knocks.size > CONFIG.maxKnocks) this._dispose(this.knocks.values().next().value);
    }
    ch.addEventListener('message', (e) => {
      const m = e.detail;
      if (!m || typeof m !== 'object' || s.gone) return;
      s.lastSeen = now();
      if (s.authed) return this._message(s, m);
      if (m.t === 'bye') return this._refused(s, m.why === 'badkey' ? 'badkey' : 'closed');
      if (m.t === 'hello' || m.t === 'proof') s.hs.feed(m);
      else if (s.early.length < 50) s.early.push(m);                // sent right after their proof, while we still check it
    });
    ch.addEventListener('close', () => {
      if (s.gone) return;
      if (!s.authed) this._refused(s, 'closed');
      else if (this.s === s) this._lost(s, 'gone');
      else this._dispose(s);
    });
    const timer = this._after(this.T.handshake, () => !s.authed && this._refused(s, 'closed'));
    s.hs.done.then(() => {
      this.clock.cancel(timer);
      if (s.gone || !this.running) return;
      if (!s.hs.still()) return this._refused(s, 'badkey');
      s.authed = true;
      s.heir = s.hs.heir;
      if (s.heir) this._after(this.T.handshake, () => this._dispose(s));
      else { if (this.host) this._after(this.T.join, () => s.joining || this._dispose(s)); this._authed(s); }
      for (const m of s.early.splice(0)) this._message(s, m);
    }, () => { this.clock.cancel(timer); this._refused(s, 'badkey'); });
    try { s.hs.start(); } catch { this._refused(s, 'closed'); }
  }
  /** The handshake didn't pass. A host just waits on; a guest with a wrong key has to be told. */
  _refused(s, why) {
    if (s.gone) return;
    if (why === 'badkey') this._send(s, { t: 'bye', why: 'badkey' });
    const mine = this.s === s;
    if (mine) this.s = null;
    this._dispose(s, true);
    if (this.host || !mine || !this.running) return;
    if (why === 'badkey') {
      // One failed proof can be a hiccup or a stranger at the host's address. Several in a row probably mean the link is wrong,
      // so say so. Go on trying, slowly: whoever answered has proven nothing, and must not be able to end the wait.
      if (++this.badProofs >= CONFIG.badProofs) { this._set({ phase: 'failed', error: 'badkey' }); this._redial(this.T.badLink); }
      else this._redial(Math.min(this.T.badRetry, this.T.redial));
    } else this._linkError('no-host');
  }
  async _authed(s) {
    if (this.host) return;                                          // the guest speaks first: 'join'
    this.badProofs = 0;
    this.blocked = 0;                                               // a direct connection just worked
    // While "busy" we only learn from the welcome that there is room now.
    if (!['reconnecting', 'busy'].includes(this.state.phase)) this._set({ phase: 'connecting' });
    this._set({ error: null });
    const caps = await this.capsReady;
    if (this._live(s)) { this._send(s, { t: 'join', gid: this.gid, sid: this.sid, name: this.name, caps }); this._status(s); }
  }

  /** Host: someone with the right key wants in. */
  async _join(s, m) {
    if (s.joining) return;
    s.joining = true;
    this.knocks.delete(s);
    s.gid = String(m.gid).slice(0, 64); s.sid = String(m.sid).slice(0, 64); s.name = cleanName(m.name);
    s.caps = m.caps && typeof m.caps === 'object' ? m.caps : {};
    const cur = this.s;
    if (cur && cur.gid !== s.gid) {
      let there = now() - cur.lastSeen < this.T.stale;
      if (!there) {                                                 // quiet for a while: knock before deciding
        const asked = now();
        this._send(cur, { t: 'ping' });
        await new Promise((r) => this._after(this.T.probe, r));
        if (!this.running || s.gone) return;
        there = this.s && this.s !== s && this.s.gid !== s.gid && (this.s !== cur || cur.lastSeen > asked);
      }
      if (there) { this._send(s, { t: 'bye', why: 'busy' }); return this._dispose(s, true); }
    }
    const old = this.s;
    if (old) {
      // Same person again: refreshed, reconnected, or opened the link twice. The newest one wins.
      if (old.sid !== s.sid) this._send(old, { t: 'bye', why: 'replaced' });
      this._dispose(old, true);
    }
    this.s = s;
    this.blocked = 0;
    this._clearPeer();
    const back = this.lastGid === s.gid && this.state.phase === 'reconnecting' || (this.lastGid === s.gid && this.state.phase === 'connected');
    this.lastGid = s.gid;
    this._set({ phase: back ? 'reconnecting' : 'connecting', error: null, peerName: s.name });
    if (s.status) this._peerStatus(s, s.status);
    this._send(s, { t: 'welcome', name: this.name });
    this._status(s);
    await this.encodeReady;
    if (this._live(s)) this._offer(s);
  }

  _message(s, m) {
    if (s.gone) return;
    if (PRIVATE.has(m.t) && !s.hs.still()) return this._lost(s, 'gone');
    if (s.heir) { if (m.t === 'take') this._handOver(s); return; }  // another of the host's own devices
    if (m.t === 'bye') return this._bye(s, m.why);
    if (this.host && m.t === 'join') return void this._join(s, m);
    if (this.host && this.s !== s) { if (m.t === 'status') s.status = m; return; }
    switch (m.t) {
      case 'ping': return this._send(s, { t: 'pong' });
      case 'welcome': if (!this.host) this._set({ peerName: cleanName(m.name), ...(this.state.phase === 'busy' ? { phase: 'connecting' } : {}) }); return;
      case 'status': return this._peerStatus(s, m);
      case 'offer': if (!this.host) this._answer(s, m); return;
      case 'answer': if (this.host) this._answered(s, m); return;
      case 'ice': return this._ice(s, m);
      case 'restart': if (this.host && m.g === s.g) this._restartIce(s); return;
      case 'need': if (this.host && m.g === s.g) this._mediaFailed(s, s.pc); return;
      case 'stats':
        s.half = cleanHalf(m.half);
        if (this.host) this._watchGuest(s);
    }
  }
  _bye(s, why) {
    if (this.s !== s) return this._dispose(s);
    if (!this.host && why === 'newlink') return this._end('gone', { phase: 'failed', error: 'newlink' });
    if (this.host || why === 'left' || why === 'gone') return this._lost(s, why);
    this.s = null; this._dispose(s); this._clearPeer();
    if (why === 'busy') { this._set({ phase: 'busy', error: null }); this._redial(this.T.redialBusy); }
    else if (why === 'replaced') { this.stop(); }                   // the same person opened the link somewhere else
    else this._linkError('no-host');
  }
  /** A session that was real is over. */
  _lost(s, why) {
    if (this.s !== s) return this._dispose(s);
    this.s = null;
    this._dispose(s);
    this._clearPeer();
    const left = why === 'left';
    this.rejoinUntil = left ? 0 : now() + this.T.rejoin;
    if (this.standby) return this._standDown();                     // the address went to someone else during the call
    this._set({ phase: left ? 'waiting' : 'reconnecting', error: null, ...(left && this.host ? { peerName: null } : {}) });
    if (!this.host) this._redial(left ? this.T.redial : Math.min(700, this.T.redial));
  }
  _dispose(s, gently) {
    if (s.gone) return;
    s.gone = true;
    this.knocks.delete(s);
    this._closePc(s);
    const close = () => { try { s.ch.close(); } catch {} };
    gently ? setTimeout(close, 200) : close();                      // let a last message out first
  }
  _clearPeer() {
    this._streams({ remoteVoice: null, remoteCam: null, screen: null });
    this._set({ peerMic: false, peerCam: false, ...(this.host ? { lowered: null } : { sharing: false, shareAudio: false, ownAudioExcluded: false }) });
  }

  // ---- moving the call to another of the host's devices ----
  /**
   * This device wants to be the host, but another one is. Prove the host secret to it (it proves it back), and it lets go.
   * If nobody answers, the other one is gone, so ask for the address once.
   * reason 'refused': whoever answered doesn't hold the secret, so it is none of the host's devices (state error 'stranger').
   * 'unreachable': nobody answered, and the address is still taken or the broker can't be reached.
   */
  async takeOver() {
    if (!this.host || !this.running || this.taking || this.claiming) return { ok: false, reason: 'refused' };
    if (!this.standby) return { ok: true };                         // nothing to take: this is the host
    const own = !this.given, t = this.given || new PeerTransport(this.clock);
    this.clock.cancel(this.listenTimer);
    const reason = await new Promise((done) => {
      let ch = null, asked = false;
      const taking = this.taking = {
        done,
        miss: () => done('unreachable'),
        channel: (c) => {
          if (ch) return c.close();
          ch = taking.ch = c;
          const hs = new Handshake(c, 'heir', this.secret);
          let verified = false;
          c.addEventListener('message', (e) => {
            const m = e.detail;
            if (verified) { if (m?.t === 'released') done(null); }
            else if (m?.t === 'bye') done(m.why === 'badkey' ? 'refused' : 'unreachable');
            else if (m?.t === 'hello' || m?.t === 'proof') hs.feed(m);
          });
          c.addEventListener('close', () => done(asked ? null : 'unreachable'));   // gone right after we asked = it let go
          hs.done.then(() => {
            if (!hs.still()) return done('refused');
            verified = asked = true;
            this._send({ ch: c, hs }, { t: 'take' });
          }, () => done('refused'));
          try { hs.start(); } catch { done('unreachable'); }
        },
      };
      if (own) { t.addEventListener('channel', (e) => taking.channel(e.detail)); t.addEventListener('error', () => taking.miss()); }
      this._after(this.T.takeover, () => done('unreachable'));
      try { t.dial(this.key); } catch { done('unreachable'); }
    });
    const { ch } = this.taking;
    this.taking = null;
    try { ch?.close(); } catch {}
    if (own) t.close();
    if (!this.running) return { ok: false, reason: 'unreachable' };
    if (reason === 'refused') { this._standDown('stranger'); return { ok: false, reason }; }
    if (reason) return await this._claim() ? { ok: true } : { ok: false, reason };
    this.standby = false;
    this.claimUntil = now() + this.T.claim;
    this._set({ phase: 'waiting', error: null });
    this._listenLater(this.T.takeoverRetry);
    this._regain();
    return { ok: true };
  }
  /** The other device proved it holds the secret. Its guest is told 'gone', so it reconnects by itself. */
  _handOver(s) {
    this._send(s, { t: 'released' });
    this._end('gone', { phase: 'idle', error: 'moved' });
  }

  // ---- heartbeat ----
  _tick() {
    this._after(this.T.tick, () => this._tick());
    const t = now(), gap = t - this.lastTick, s = this.s;
    this.lastTick = t;
    if (s?.authed) {
      // This page was asleep or slowed: the silence was ours, so give the other side time to answer.
      if (gap > this.T.tick * 3) s.lastSeen = Math.max(s.lastSeen, t - this.T.tick);
      if (t - s.lastSeen > this.T.dead) { this.transport.refresh?.(); return this._lost(s, 'gone'); }
      this._send(s, { t: 'ping' });
      this._exchange(s);
    }
    if (!s && this.state.phase === 'reconnecting' && t >= this.rejoinUntil) this._set({ phase: 'waiting', ...(this.host ? { peerName: null } : {}) });
  }
  /** Every second: get the browser to look for more room when its guess is low, and settle what the camera gets beside a share. See rate.js. */
  _steer() {
    this._after(this.T.steer, () => this._steer());
    const s = this.s, pc = s?.pc;
    if (!pc || !s.tx || !this.streams.remoteVoice || pc.connectionState !== 'connected' || s.reading) return;
    s.reading = true;
    (s.rates ||= new RateReader()).read(pc, s.tx).then((r) => {
      if (!this._live(s) || s.pc !== pc) return;
      const cap = (on, i) => (on ? (s.tx[i].sender.getParameters().encodings?.[0]?.maxBitrate || 0) / 1e6 : 0), { sharing } = this.state, t = now();
      const screen = cap(this.share, SCREEN), cam = cap(this.cam.want && this.cam.track, CAM), want = screen + cam, est = r.availableMbps;
      this.log.push({ t, mine: r, share: sharing ? merge(...(this.host ? [s.mine, s.half] : [s.half, s.mine])) : null, peerMbps: s.half?.availableMbps ?? null });
      if (this.log.length > 60) this.log.shift();
      if (cam && media.askH264()) this._watchFirefox(s, r.cam);
      if (!(est > 0)) return;                                         // this browser doesn't say: leave everything to it
      const sent = (r.screen?.sent || 0) + (r.cam?.sent || 0), more = (s.finder ||= new Finder()).see(t, { est, want, sent, rttMs: r.rttMs, lossPct: r.lossPct });
      if (this.host && this.share) {
        const top = (s.ceiling ||= new Ceiling()).see(t, { est, sent });
        if (top !== (s.top ?? Infinity)) { s.top = top; this._tuneScreen(s); this._tuneCam(s); }
      }
      if (more === 'look') this._look(s, screen ? SCREEN : CAM); else if (more) this._rate(s, pc, more);
      if (!sharing || !cam) return;
      const full = Math.min(media.shortSide(this.cam.track) || Infinity, media.CAM_SIZES[this.state.camQuality].short, s.camMost || 1440);
      if ((s.beside ||= new CamShare()).see({ est, want, screen: this.host ? r.screen : null, cam: r.cam && { target: r.cam.target, max: s.camFull || cam, short: full } })) this._tuneCam(s);
      this._set({ camHeld: r.cam?.short && r.cam.short < full * 0.95 ? r.cam.short : null });
    }).catch(() => {}).finally(() => { s.reading = false; });
  }
  /**
   * Desktop Firefox only, once a second while the camera is on. It doesn't say how much room there is, so we go by what comes out.
   * Weak line: few frames, or a coarse picture (QP), for 5 s -> it may shrink the picture for 30 s, then twice as long each time.
   * H.264 that stalls or stays much too small: the browser chooses again, for the rest of the visit.
   */
  _watchFirefox(s, cam, t = now()) {
    const f = s.fox ||= { dead: 0, small: 0, weak: 0, until: 0, wait: 30_000 }, full = Math.min(media.shortSide(this.cam.track) || Infinity, media.CAM_SIZES[this.state.camQuality].short, s.camMost || 1440);
    if (f.until && t >= f.until) { f.until = 0; this._tuneCam(s); return; }
    f.dead = cam?.fps >= 1 ? 0 : f.dead + 1; f.small = !f.until && !this.state.sharing && cam?.short && cam.short < full * 0.6 ? f.small + 1 : 0;
    f.weak = !f.until && !this.state.sharing && cam && (cam.fps < 8 || cam.h264 && cam.qp > 42) ? f.weak + 1 : 0;
    if (!this.h264Bad && (f.dead >= 8 || f.small >= 20)) { this.h264Bad = true; f.dead = f.small = f.weak = 0; this._tuneCam(s); }
    else if (f.weak >= 5 && !f.dead) { f.weak = 0; f.until = t + f.wait; f.wait = Math.min(f.wait * 2, 240_000); this._tuneCam(s); }
  }
  /** A maxBitrate that goes up makes Chromium test the line for more. Down a little and up again changes nothing else. */
  _look(s, i) {
    s.chain = s.chain.then(async () => {
      const sender = !s.gone && s.tx?.[i].sender, full = sender && sender.getParameters().encodings?.[0]?.maxBitrate;
      if (full) try { await media.tuneSender(sender, { maxBitrate: Math.round(full * 0.9) }); } finally { await media.tuneSender(sender, { maxBitrate: full }); }
    }).catch(() => {});
  }
  /**
   * Chromium takes a new starting guess (Mbps) only from a description. So both descriptions are put back as they are with that number changed.
   * The other side isn't involved and the path stays. The guest got an offer: it reads as an answer once the DTLS role is settled.
   */
  _rate(s, pc, mbps) {
    s.nego = s.nego.then(async () => {
      if (!this._live(s) || s.pc !== pc || pc.signalingState !== 'stable' || s.restarting || pc.connectionState !== 'connected') return;
      const was = pc.remoteDescription, active = /a=setup:active/.test(pc.localDescription.sdp);
      const answer = { type: 'answer', sdp: was.sdp.replace(/a=setup:actpass/g, `a=setup:${active ? 'passive' : 'active'}`) };
      await media.setTuned(pc, 'setLocalDescription', await pc.createOffer(), this.host ? (x) => x : media.tuneOwnAnswer);
      await pc.setRemoteDescription({ type: 'answer', sdp: media.withStart(answer.sdp, mbps * 1000) }).catch(() => pc.setRemoteDescription(answer));
    }).catch(() => { if (this._live(s) && s.pc === pc && pc.signalingState !== 'stable') this._mediaFailed(s, pc); });
  }
  /** The last minute, for "Copy details": [{ ago, mine, share, peerMbps }]. Numbers and codec names only. */
  getLog() { const t = now(); return this.log.map(({ t: at, ...x }) => ({ ago: Math.round((t - at) / 1000), ...x })); }
  async _exchange(s) {
    if (!s.pc || !this.state.sharing || this.state.phase !== 'connected') return;
    try {
      if (this.host && media.scaleFor(this.share?.video, s.plan.rung) !== s.scale) this._tuneScreen(s);
      const half = await this._half(s, s.sampler);
      s.mine = half;
      if (this.host) this._sharpen(s, half);
      if (half && this._live(s)) this._send(s, { t: 'stats', half });
    } catch {}
  }
  async _half(s, sampler) {
    const half = await sampler.read(s.pc, s.tx?.[SCREEN], s.tx?.[SOUND]);
    if (half && !this.host) {
      half.availableMbps = this.log.at(-1)?.mine.availableMbps ?? null;
      half.hidden = typeof document !== 'undefined' && document.hidden;
      const measured = half.hidden ? null : await measureDelay(this.streams.screen);
      half.delayMs = measured ?? estimateDelay(s.half, half);
      half.delayKind = measured === null ? 'estimate' : 'measured';
    }
    return half;
  }
  async getStats() {
    const s = this.s;
    let mine = null;
    if (s?.pc && this.state.sharing) try { mine = await this._half(s, this.panel); } catch {}
    const theirs = mine ? s.half : null;
    return this.host ? merge(mine, theirs) : merge(theirs, mine);
  }
  /** The two cameras as they really are now: { sent, got }, each null while that camera is off. */
  async getCamStats() {
    const s = this.s, read = async (on, sampler) => { try { return on && s?.pc && s.tx ? await sampler.read(s.pc, s.tx[CAM]) : null; } catch { return null; } };
    return { sent: await read(this.state.cam, this.camOut), got: await read(this.state.peerCam, this.camIn) };
  }
  /**
   * Host: get full size back after a weak start. Chromium's first bandwidth estimate is far too low, so H.264 blurs, and its
   * quality scaler drops 1440p to 1080p within 2 s. It then stayed there even with 33 Mbps free (measured 2026-12-24,
   * Chromium 156, software H.264). Switching the preference over and back clears that. Only done once the bitrate is there.
   */
  _sharpen(s, half) {
    const t = now(), full = this.share?.video?.getSettings?.().height / (s.scale || 1), z = s.sharp ||= { at: -Infinity, wait: this.T.sharpen, seen: 0 };
    const small = half?.limitedBy === 'bandwidth' && half.height < full * 0.9;
    if (small && t - z.at > this.T.tick * 1.5 && t - z.at < this.T.sharpenTrial) z.fell = true;
    // Two thirds of the rate: at once, sooner it wouldn't hold. A third is enough on a line that stays there, and a tiny picture is worth a try with less.
    const part = small ? half.targetMbps * 1e6 / s.plan.rung.bitrate : 0;
    z.seen = part >= (half?.height < full * 0.55 ? 0.12 : 0.35) ? z.seen + 1 : 0;
    if (z.seen < (part >= 0.65 || half?.height < full * 0.55 ? 2 : 6) || t - z.at < z.wait) return;
    // Held for a while since the last try = a fresh dip. Fell back soon = this picture needs more than the line gives.
    z.wait = z.fell ? Math.min(z.wait * 2, this.T.sharpen * 6) : this.T.sharpen;
    z.at = t; z.seen = 0; z.fell = false;
    const sender = s.tx[SCREEN].sender;
    s.chain = s.chain.then(() => (s.gone ? null : media.tuneSender(sender, { degradationPreference: 'maintain-resolution' }))).catch(() => {});
    this._tuneScreen(s);
  }
  /** What we have learned about one guest's device. Kept across reconnects, forgotten for a different guest. */
  _fit(s) {
    if (this.fit?.gid !== s.gid) this.fit = { gid: s.gid, cam: null, min: 0, trust: Infinity, good: 0, wait: this.T.raise, raisedAt: -Infinity };
    return this.fit;
  }
  /** Host: a guest whose device can't keep up gets the next size down, not a slideshow. After a good while, try again. */
  _watchGuest(s) {
    if (!s.plan || !this.state.sharing) return;
    const f = this._fit(s), t = now(), bad = struggling(s.half, s.mine?.fps);
    s.over = bad ? s.over + 1 : 0;
    if (bad || !s.half || s.half.hidden || !(s.mine?.fps > 10)) f.good = 0;       // says nothing about playing well
    else f.good ||= t;
    // The camera costs their device too, and it gives way first.
    if (s.over >= 3 && !f.cam && this.cam.want && this.cam.track && media.shortSide(this.cam.track) > 540) {
      s.over = 0; f.good = 0;
      if (t - f.raisedAt < this.T.raiseTrial) f.wait = Math.min(f.wait * 2, this.T.raise * 10);
      f.cam = 540; this._tuneCam(s);
    } else if (s.over >= 3 && s.plan.index < RUNGS.length - 1) {
      s.over = 0; f.good = 0;
      if (t - f.raisedAt < this.T.raiseTrial) f.wait = Math.min(f.wait * 2, this.T.raise * 10);
      f.min = s.plan.index + 1; f.trust = Infinity;
      this._replan(s);
    } else if (this.state.lowered && f.good && t - f.good >= f.wait) this._raise(s, s.plan.index - 1);
    else if (f.cam && f.good && t - f.good >= f.wait) { f.good = 0; f.raisedAt = t; f.cam = null; this._tuneCam(s); }
  }
  _raise(s, index) {
    const f = this._fit(s);
    f.good = 0; f.raisedAt = now(); f.min = Math.min(f.min, index); f.trust = index;
    s.over = 0;
    this._replan(s);
  }
  /** Host: undo an automatic step down. If the guest's device really can't, it steps down again. */
  tryFullQuality() {
    const s = this.s;
    if (!this.host || !s?.plan) return;
    this._fit(s).wait = this.T.raise; this._fit(s).cam = null; this._tuneCam(s);
    this._raise(s, 0);
  }

  // ---- media connection ----
  _plan(s) {
    const top = Math.max(media.presetIndex(this.state.preset), Number.isInteger(s.caps.first) ? s.caps.first : 0);
    const encode = this.encode || {}, decode = s.caps.decode && typeof s.caps.decode === 'object' ? s.caps.decode : {}, f = this._fit(s);
    s.plan = media.choosePlan({ encode, decode, from: Math.max(top, f.min), trust: f.trust });
    // Only what the guest's device costs counts as lowered: not a small screen, and not what this PC can't do itself.
    const best = media.choosePlan({ encode, decode: encode, from: top }).index;
    this._set({ lowered: s.plan.index > Math.max(top, best) ? s.plan.rung.height + 'p' : null });
  }
  _newPc(s, iceServers) {
    this._closePc(s);
    s.r = s.rIn = 0; s.restarting = null;
    const pc = s.pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
    const g = s.g;
    const mine = () => this._live(s) && s.pc === pc;
    pc.addEventListener('icecandidate', (e) => { if (e.candidate && mine()) this._send(s, { t: 'ice', g, r: s.r, c: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate }); });
    pc.addEventListener('connectionstatechange', () => {
      if (!mine()) return;
      const c = pc.connectionState;
      if (c === 'connected') { s.fails = 0; this.blocked = 0; this.rejoinUntil = 0; this._set({ phase: 'connected', error: null }); s.restarting = null; this._tuneCam(s); if (this.host) { this._tuneScreen(s); } }
      else if (c === 'failed' || c === 'closed') this._mediaFailed(s, pc);         // Firefox can go straight to 'closed' when offline
      else if (c === 'disconnected') {
        this._prove(s);                                             // the control channel died too = start over, quickly
        this._after(this.T.blip, () => {
          if (!mine() || pc.connectionState !== 'disconnected') return;
          this._set({ phase: 'reconnecting' });
          this.host ? this._restartIce(s) : this._send(s, { t: 'restart', g });
        });
      }
    });
    this._after(this.T.mediaConnect, () => { if (mine() && !['connected', 'disconnected'].includes(pc.connectionState)) this._mediaFailed(s, pc); });
    return pc;
  }
  /** Before an ICE restart: relay credentials the connection was made with may have run out. */
  async _freshIce(pc) {
    const list = await iceServers();
    try { if (pc.signalingState !== 'closed') pc.setConfiguration?.({ iceServers: list, bundlePolicy: 'max-bundle' }); } catch {}
  }
  _closePc(s) { const pc = s.pc; s.pc = null; s.tx = null; s.ice = []; try { pc?.close(); } catch {} }
  /** The control channel is fine but media isn't: make a new media connection, more slowly each time. */
  _mediaFailed(s, pc) {
    if (!this._live(s) || !pc || s.pc !== pc || s.failedPc === pc) return;
    s.failedPc = pc;
    s.fails++;
    this._set(s.fails >= 2 ? { phase: 'failed', error: 'blocked' } : { phase: 'reconnecting' });
    if (!this.host) return this._send(s, { t: 'need', g: s.g });
    this._after(Math.min(this.T.mediaRetry * s.fails, 10000), () => { if (this._live(s) && s.pc === pc) this._offer(s); });
  }

  /** Host: same media connection, new network path. Voice and picture carry on where they were. */
  _restartIce(s) {
    const pc = s.pc;
    if (!this._live(s) || !pc || s.restarting === pc || !pc.remoteDescription) return;
    const ok = () => this._live(s) && s.pc === pc;
    s.restarting = pc;
    s.nego = s.nego.then(async () => {
      if (!ok() || pc.signalingState !== 'stable') return;
      try {
        await this._freshIce(pc);
        if (!ok() || pc.signalingState !== 'stable') return;
        const offer = await pc.createOffer({ iceRestart: true });
        if (!ok()) return;
        s.r++;
        await pc.setLocalDescription(offer);
        if (ok()) this._send(s, { t: 'offer', g: s.g, r: s.r, sdp: pc.localDescription.sdp });
      } catch { if (ok()) this._mediaFailed(s, pc); }
    });
    this._after(this.T.iceRestart, () => {
      if (!ok()) return;
      s.restarting = null;
      if (pc.connectionState !== 'connected' || pc.signalingState !== 'stable') this._mediaFailed(s, pc);
    });
  }

  async _offer(s) {
    const g = ++s.g;
    this._closePc(s);
    const ice = await iceServers();
    if (!this._live(s) || s.g !== g) return;
    this._plan(s);
    this._limit(s.plan.rung);                                       // the last guest may have needed a smaller picture
    const pc = this._newPc(s, ice);
    const ok = () => this._live(s) && s.pc === pc;
    try {
      // The game sound gets a stream of its own. Sharing one makes the browser hold the picture back to match the sound:
      // measured 2026-12-24, that crept from 0.1 s to 1.7 s and stayed. Apart, both simply play as early as they can.
      const voice = new MediaStream(), screen = new MediaStream(), sound = new MediaStream();
      const first = { maxBitrate: s.plan.rung.bitrate, maxFramerate: s.plan.rung.fps };
      s.tx = [
        pc.addTransceiver('audio', { direction: 'sendrecv', streams: [voice], sendEncodings: [{ maxBitrate: CONFIG.micBitrate }] }),
        pc.addTransceiver('video', { direction: 'sendrecv', streams: [voice], sendEncodings: [{ maxBitrate: CONFIG.camMain.bitrate }] }),
        pc.addTransceiver('video', { direction: 'sendonly', streams: [screen], sendEncodings: [first] }),
        pc.addTransceiver('audio', { direction: 'sendonly', streams: [sound], sendEncodings: [{ maxBitrate: CONFIG.screenAudioBitrate }] }),
      ];
      media.preferCodecs(s.tx[SCREEN], s.plan);
      media.askCaptureTime(s.tx[SCREEN]);
      await this._sync(s);
      if (!ok()) return;
      const offer = await pc.createOffer();
      if (!ok()) return;
      // Candidates may start flowing before this resolves; the guest holds them until the offer arrives.
      await pc.setLocalDescription(offer);
      if (!ok()) return;
      this._send(s, { t: 'offer', g: s.g, sdp: pc.localDescription.sdp });
      this._wireStreams(s);
    } catch { if (ok()) this._mediaFailed(s, pc); }
  }
  async _answer(s, m) {
    if (m.r) return this._answerRestart(s, m);
    if (!Number.isInteger(m.g) || m.g <= s.g || typeof m.sdp !== 'string') return;
    const early = s.ice.filter((x) => x.g === m.g);
    s.g = m.g;
    this._closePc(s);
    s.ice = early;
    const ice = await iceServers();
    if (!this._live(s) || s.g !== m.g) return;
    const held = s.ice, pc = this._newPc(s, ice);
    s.ice = held;
    const ok = () => this._live(s) && s.pc === pc;
    try {
      await media.setTuned(pc, 'setRemoteDescription', { type: 'offer', sdp: m.sdp }, (x) => media.tuneTheirOffer(x, media.camStartKbps(this.state.camQuality)));
      if (!ok()) return;
      const tx = pc.getTransceivers();
      if (tx.length < 4) throw new Error('offer');
      tx[MIC].direction = tx[CAM].direction = 'sendrecv';
      const voice = new MediaStream();
      for (const i of [MIC, CAM]) try { tx[i].sender.setStreams?.(voice); } catch {}
      s.tx = tx;
      media.lowDelay(tx[SCREEN].receiver); media.lowDelay(tx[SOUND].receiver);
      await this._flushIce(s, pc);
      await this._sync(s);
      if (!ok()) return;
      const answer = await pc.createAnswer();
      if (!ok()) return;
      await media.setTuned(pc, 'setLocalDescription', answer, media.tuneOwnAnswer);
      if (!ok()) return;
      this._send(s, { t: 'answer', g: s.g, sdp: pc.localDescription.sdp });
      this._wireStreams(s);
      media.tuneSender(tx[MIC].sender, { maxBitrate: CONFIG.micBitrate });
      this._tuneCam(s);
    } catch { if (ok()) this._mediaFailed(s, pc); }
  }
  async _answerRestart(s, m) {
    const pc = s.pc;
    if (m.g !== s.g || !pc || !(m.r > s.r) || typeof m.sdp !== 'string') return;
    const ok = () => this._live(s) && s.pc === pc;
    s.r = m.r;
    s.nego = s.nego.then(async () => { try {
      await this._freshIce(pc);
      if (!ok() || s.r !== m.r) return;
      await media.setTuned(pc, 'setRemoteDescription', { type: 'offer', sdp: m.sdp }, (x) => media.tuneTheirOffer(x, media.camStartKbps(this.state.camQuality)));
      if (!ok()) return;
      s.rIn = m.r;
      await this._flushIce(s, pc);
      const answer = await pc.createAnswer();
      if (!ok()) return;
      await media.setTuned(pc, 'setLocalDescription', answer, media.tuneOwnAnswer);
      if (ok()) this._send(s, { t: 'answer', g: s.g, r: m.r, sdp: pc.localDescription.sdp });
    } catch { if (ok()) this._mediaFailed(s, pc); } });
  }
  async _answered(s, m) {
    const pc = s.pc, r = m.r || 0, turn = m.g + '.' + r;
    if (m.g !== s.g || r !== s.r || !pc || typeof m.sdp !== 'string' || pc.signalingState !== 'have-local-offer' || s.answering === turn) return;
    s.answering = turn;
    try {
      if (!r) {
        s.start = this.share ? media.startKbps(s.plan.rung) : media.camStartKbps(this.state.camQuality);
      }
      await this._setAnswer(s, pc, m.sdp);
      if (!this._live(s) || s.pc !== pc) return;
      s.rIn = r;
      await this._flushIce(s, pc);
      this._tuneCam(s);
      this._tuneScreen(s);
    } catch { if (this._live(s) && s.pc === pc) this._mediaFailed(s, pc); }
  }
  _setAnswer(s, pc, sdp) { return media.setTuned(pc, 'setRemoteDescription', { type: 'answer', sdp }, (x) => media.tuneTheirAnswer(x, s.start)); }

  async _ice(s, m) {
    if (!m.c || !Number.isInteger(m.g) || m.g < s.g) return;
    if (m.g === s.g && (m.r || 0) <= s.rIn && s.pc?.remoteDescription) { try { await s.pc.addIceCandidate(m.c); } catch {} }
    else if (s.ice.length < 200) s.ice.push(m);
  }
  async _flushIce(s, pc) {
    for (const m of s.ice.splice(0)) { if (s.pc !== pc) return; try { await pc.addIceCandidate(m.c); } catch {} }
  }

  // ---- putting tracks on the connection ----
  _wanted() {
    const on = (d) => (d.want ? d.track : null);
    // The mic track stays attached while muted (it sends silence), so unmuting is instant.
    return this.host ? [this.mic.track, on(this.cam), this.share?.video || null, this.share?.audio || null] : [this.mic.track, on(this.cam)];
  }
  /** Make the senders match what is on now. Runs one at a time and re-reads the wish each time, so quick toggles settle right. */
  _sync(s = this.s) {
    if (!s) return Promise.resolve();
    return s.chain = s.chain.then(async () => {
      const tx = s.tx;
      if (!tx || s.gone) return;
      for (let i = 0; i < (this.host ? 4 : 2); i++) {
        const track = this._wanted()[i];
        if (tx[i].sender.track !== track) try { await tx[i].sender.replaceTrack(track); } catch {}
      }
    });
  }
  _tuneScreen(s = this.s) {
    if (!this.host || !s?.tx || !s.plan) return;
    s.scale = media.scaleFor(this.share?.video, s.plan.rung);
    s.chain = s.chain.then(async () => {
      if (!s.tx || s.gone) return;
      const { plan } = s, { rung } = plan;
      await media.tuneSender(s.tx[SCREEN].sender, {
        maxBitrate: Math.round(Math.min(rung.bitrate, (s.top ?? Infinity) * 0.85e6)), maxFramerate: rung.fps, scaleResolutionDownBy: media.scaleFor(this.share?.video, rung), priority: 'high',
        plan, degradationPreference: 'maintain-framerate',
      });
      if (s.tx) await media.tuneSender(s.tx[SOUND].sender, { maxBitrate: CONFIG.screenAudioBitrate });
    }).catch(() => {});
  }
  /** The camera always goes out at the chosen size. Beside a share it is the first to give way, see CamShare in rate.js. */
  _tuneCam(s = this.s) {
    if (!s?.tx) return;
    s.chain = s.chain.then(async () => {
      if (!s.tx || s.gone || !this.cam.track) return;
      if (!this.state.sharing) { s.beside = null; this._set({ camHeld: null }); }
      const beside = this.state.sharing ? s.beside ||= new CamShare() : null, fit = this.host && this._fit(s).cam;
      const p = media.camTuning(this.cam.track, beside && { tight: this.host && beside.tight, short: Math.min(beside.short || Infinity, fit || Infinity) }, this.state.camQuality, s.camMost, this.encode, media.askH264() ? !this.h264Bad : null, media.askH264() && !s.fox?.until);
      s.camFull = p.maxBitrate / 1e6;
      if (beside && this.host && s.top < Infinity) p.maxBitrate = Math.round(Math.min(p.maxBitrate, s.top * 0.15e6));   // see Ceiling
      await media.tuneSender(s.tx[CAM].sender, p);
    }).catch(() => {});
  }
  _limit(rung) {
    const share = this.share;
    if (!share || share.limit === rung.id) return;
    share.limit = rung.id;
    media.limitCapture(share.video, rung).then(() => { if (this.share === share) this._tuneScreen(); });
  }
  /** Host: preset, guest or share changed. */
  _replan(s = this.s) {
    if (s?.pc) this._plan(s);
    const rung = s?.plan?.rung || RUNGS[media.presetIndex(this.state.preset)];
    this._limit(rung);
    this._tuneScreen(s);
  }

  // ---- telling each other what is on ----
  _status(s = this.s) {
    if (!s?.authed) return;
    const { mic, cam, sharing, shareAudio, ownAudioExcluded, preset } = this.state;
    // Silenced by the system (phone locked, another app in front): off as far as the other side can tell.
    this._send(s, { t: 'status', mic: mic && !this.mic.quiet, cam: cam && !this.cam.quiet, camMost: media.camMost(), ...(this.host ? { sharing, shareAudio, ownAudioExcluded, preset, big: true } : {}) });       // big: a guest on the version before 0.6 sends 720p instead of 360p
  }
  _peerStatus(s, m) {
    const patch = { peerMic: !!m.mic, peerCam: !!m.cam };
    if (!this.host) Object.assign(patch, { sharing: !!m.sharing, shareAudio: !!m.shareAudio, ownAudioExcluded: !!m.ownAudioExcluded, preset: Object.hasOwn(PRESETS, m.preset) ? m.preset : this.state.preset });
    const was = this.state.sharing, { camMost } = s;
    s.camMost = m.camMost === 1080 ? 1080 : 1440;
    this._set(patch);
    if (this.state.sharing !== was || s.camMost !== camMost) this._tuneCam(s);
    this._wireStreams(s);
  }
  /** Stream objects are made once per connection; null while the other side has that thing switched off. */
  _wireStreams(s) {
    if (!this._live(s) || !s.tx) return;
    if (s.boxFor !== s.pc) {
      s.boxFor = s.pc;
      const box = (...i) => new MediaStream(i.map((n) => s.tx[n].receiver.track));
      s.box = { voice: box(MIC), cam: box(CAM), screen: this.host ? null : box(SCREEN, SOUND) };
    }
    this._streams({ remoteVoice: s.box.voice, remoteCam: this.state.peerCam ? s.box.cam : null, screen: !this.host && this.state.sharing ? s.box.screen : null });
  }

  // ---- microphone and camera ----
  /** Works at any time. A camera that is on changes size, or is opened again if it won't. One that is off stays off. */
  setCamQuality(quality) {
    if (!media.camChoices().includes(quality)) return Promise.resolve({ ok: false, reason: 'error' });
    this._set({ camQuality: quality });
    const d = this.cam;
    return d.chain = d.chain.then(async () => {
      const track = d.track;
      if (!d.want || !track) return { ok: true };
      const fine = await media.resizeCam(track, this.state.camQuality);
      if (d.track !== track) return { ok: true };                   // unplugged or stopped meanwhile
      if (!fine) return this._reopen(d);
      this._deviceState(d);
      return { ok: true };
    });
  }
  /** kind 'mic' or 'cam', id from listDevices() or '' for the default. -> { ok, reason?, other? }; other = that one isn't here, so another is on. */
  setDevice(kind, id) {
    const d = this[kind === 'mic' ? 'mic' : 'cam'], was = this.pick[d.kind];
    this.pick[d.kind] = id || '';
    return d.chain = d.chain.then(async () => {
      if (!d.track) return { ok: true };
      if (!d.want) { this._drop(d); this._deviceState(d); return { ok: true }; }        // a mic that is off: the next "on" opens the new one
      const result = await this._reopen(d, () => { this.pick[d.kind] = was; }), got = d.track?.getSettings?.().deviceId;
      return id && result.ok && got && got !== id ? { ok: true, other: true } : result;
    });
  }
  /** Let the device go and open it again as it should be now. If that fails, undo and get the old one back. */
  async _reopen(d, undo) {
    const facing = d.kind === 'cam' ? this.facing : null;
    let result = { ok: true };
    this._drop(d);
    try { await this._acquire(d, facing); }
    catch (e) {
      result = { ok: false, reason: media.deviceReason(e) };
      undo?.();
      if (d.want) try { await this._acquire(d, facing); } catch { d.want = false; d.lost = true; }
    }
    if (d.track && !d.want) d.kind === 'mic' ? d.track.enabled = false : this._drop(d);           // switched off meanwhile
    this._deviceState(d);
    return result;
  }
  setMic(on) { return this._device(this.mic, on); }
  setCam(on) { return this._device(this.cam, on); }
  /**
   * Both at once, so the browser asks one question instead of two. That request fails as a whole when either is refused, missing
   * or busy, so then each is asked for alone. -> Promise<{ mic: {ok, reason?}, cam: {ok, reason?} }>
   */
  setMicAndCam() {
    if (this._aside()) { this.wish = { mic: true, cam: true }; return Promise.resolve({ mic: { ok: true }, cam: { ok: true } }); }
    const { mic, cam } = this, idle = Promise.all([mic.chain, cam.chain]), needs = (d) => d.want && (!d.track || d.lost || d.quiet);
    mic.want = cam.want = true;
    mic.chain = idle.then(async () => {
      if (!needs(mic) || !needs(cam)) return;
      try {
        const stream = await this.devices.getUserMedia({ ...this._wish(mic, null, false, true), ...this._wish(cam, this.facing, false, true) });
        [mic.given] = stream.getAudioTracks(); [cam.given] = stream.getVideoTracks();
      } catch {}
    });
    const heard = this._device(mic, true);
    cam.chain = heard;                                              // one question at a time
    return Promise.all([heard, this._device(cam, true)]).then(([m, c]) => ({ mic: m, cam: c }));
  }
  _device(d, on) {
    if (this._aside()) { this.wish[d.kind] = !!on; return Promise.resolve({ ok: true }); }     // not while another device has the call
    d.want = !!on;
    // One at a time; each turn acts on the newest wish, so on-off-on opens the device once.
    return d.chain = d.chain.then(async () => {
      let result = { ok: true };
      const given = d.given;                                        // from setMicAndCam
      d.given = null;
      if (!d.want) d.lost = false;
      else if (d.track && (d.lost || d.quiet)) this._drop(d);       // the system silenced it: only a new one helps
      if (d.want && !d.track) {
        try { await this._acquire(d, d.kind === 'cam' ? this.facing : null, false, given); }
        catch (e) { d.want = false; result = { ok: false, reason: media.deviceReason(e) }; }
      }
      if (given && d.track !== given) given.stop();                 // switched off again while the prompt was open
      if (d.track) {
        if (d.kind === 'mic') d.track.enabled = d.want;
        else if (!d.want) this._drop(d);                            // the camera light must go out
        if (d.track && this._aside()) this._drop(d);                // had to stand down while the prompt was open
      }
      this._deviceState(d);
      return result;
    });
  }
  _drop(d) { const t = d.track; d.track = null; d.quiet = false; t?.stop(); }
  _wish(d, facing, exact, only) { return d.kind === 'mic' ? media.micFrom(this.pick.mic, only) : media.camConstraints(facing, exact, this.state.camQuality, this.pick.cam, only); }
  /** The chosen device and no other. Only if it isn't there at all, whatever there is. */
  async _ask(d, facing, exact) {
    try { return await this.devices.getUserMedia(this._wish(d, facing, exact, true)); }
    catch (e) {
      if (!this.pick[d.kind] || exact || !['OverconstrainedError', 'NotFoundError'].includes(e?.name)) throw e;
      return this.devices.getUserMedia(this._wish(d, facing, exact));
    }
  }
  /** Open the device and watch it. Throws what getUserMedia throws. */
  async _acquire(d, facing, exact, given) {
    const life = this.life;
    let stream = null;
    if (!given) try { stream = await this._ask(d, facing, exact); }
    catch (e) {
      // Android cameras need a moment after the last one was let go (Firefox: "Starting videoinput failed").
      if (d.kind !== 'cam' || !['AbortError', 'NotReadableError'].includes(e?.name) || !d.want) throw e;
      await new Promise((r) => setTimeout(r, 400));
      stream = await this._ask(d, facing, exact);
    }
    const track = given || (d.kind === 'mic' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0]);
    if (!track) throw Object.assign(new Error('no track'), { name: 'NotFoundError' });
    if (life !== this.life && !d.want) return track.stop();         // stop() came while the prompt was open
    d.track = track; d.lost = d.quiet = d.tried = false;
    const mine = () => d.track === track;
    track.addEventListener('ended', () => {                         // unplugged, permission taken away, or the phone needed it
      if (!mine()) return;
      d.lost = d.want; d.track = null; d.want = d.quiet = false;
      this._deviceState(d);
    });
    track.addEventListener('mute', () => {
      if (!mine()) return;
      d.quiet = true;                                               // also while switched off: then switching on opens a new one
      if (!d.want) return;
      this._status();
      if (this.running) this._after(this.T.muted, () => this._stillQuiet(d, track));
    });
    track.addEventListener('unmute', () => {
      if (!mine() || !d.quiet) return;
      d.quiet = d.lost = false;
      this._deviceState(d);
    });
    if (d.kind !== 'cam') return;
    await media.settleCam(track, this.state.camQuality);
    if (!mine()) return;
    const says = track.getSettings?.().facingMode;
    d.facing = says === 'user' || says === 'environment' ? says : exact || media.isPhone() ? facing : null;
    if (d.facing) this.facing = d.facing;
    d.canFlip = false;
    if (d.facing) try { d.canFlip = (await this.devices.enumerateDevices()).filter((x) => x.kind === 'videoinput').length > 1; } catch {}
  }
  /** Silenced while the page is showing (a phone call, a privacy switch): the person has to know. */
  _stillQuiet(d, track) {
    if (d.track !== track || !d.quiet || !d.want || d.lost || (typeof document !== 'undefined' && document.hidden)) return;
    d.lost = true;
    this._deviceState(d);
  }
  /** Back on the page: get back what the phone took. One try per loss, then it is up to the button (setMic or setCam). */
  _restore() {
    const again = (d) => { if (!d.tried) { d.tried = true; this._device(d, true); } };
    for (const d of [this.mic, this.cam]) if (d.lost && !d.track) again(d);
    const waiting = [this.mic, this.cam].filter((d) => d.quiet && d.want).map((d) => [d, d.track]);
    if (!waiting.length) return;
    // Usually the system gives them back by itself in a moment. On iPhones, not always after a phone call.
    this._after(this.T.unmute, () => {
      if (document.visibilityState !== 'visible') return;
      for (const [d, track] of waiting) if (d.quiet && d.want && d.track === track) { d.lost = true; this._deviceState(d); again(d); }
    });
  }
  /** Front camera to back, or back again. The old one is let go first: many phones can't open both. */
  flipCam() {
    const d = this.cam;
    return d.chain = d.chain.then(async () => {
      if (!d.want || !d.track || !this.state.canFlip) return { ok: false, reason: 'missing' };
      const was = d.facing, next = was === 'user' ? 'environment' : 'user';
      this.pick.cam = '';                                           // flipping is the newer choice
      let result = { ok: true };
      this._drop(d);
      try { await this._acquire(d, next, true); }
      catch (e) {
        result = { ok: false, reason: media.deviceReason(e) };
        if (d.want) try { await this._acquire(d, was); } catch { d.want = false; d.lost = true; }
      }
      if (!d.want && d.track) this._drop(d);
      this._deviceState(d);
      return result;
    });
  }
  _deviceState(d) {
    const on = !!(d.want && d.track && !d.lost), cam = d.kind === 'cam';
    if (cam) this._streams({ localCam: !on ? null : this.streams.localCam?.getVideoTracks()[0] === d.track ? this.streams.localCam : new MediaStream([d.track]) });
    else { const t = d.track; this._streams({ localMic: !t ? null : this.streams.localMic?.getAudioTracks()[0] === t ? this.streams.localMic : new MediaStream([t]) }); }
    this._set({ [d.kind + 'Id']: d.track?.getSettings?.().deviceId || null, ...(cam ? { camGives: on ? media.shortSide(d.track) || null : null, camFps: on ? media.camRate(d.track) || null : null } : {}), [d.kind]: on, [d.kind + 'Lost']: d.lost, ...(cam ? { facing: on ? d.facing : null, canFlip: on && !!d.canFlip } : {}) });
    this._sync();
    if (cam) { this._tuneCam(); if (on && !this.state.camGives) this._sizeLater(d.track, 10); }
    this._status();
  }
  /** Some cameras don't say their size until the first picture. */
  _sizeLater(track, tries) {
    setTimeout(() => {
      if (this.cam.track !== track || !this.state.cam || this.state.camGives) return;
      const size = media.shortSide(track);
      if (size) { this._set({ camGives: size, camFps: media.camRate(track) || null }); this._tuneCam(); } else if (tries > 1) this._sizeLater(track, tries - 1);
    }, 300);
  }

  // ---- screen sharing (host) ----
  /** Must be called straight from a click: the picker needs it. Works before a guest is here. */
  async startShare(preset) {
    const no = (reason) => ({ ok: false, reason, audio: false, ownAudioExcluded: false });
    const open = () => this.running || this.deriving;                // the first moments of start() count
    if (!this.host || !open() || this._aside()) return no('error');
    if (this.picking) return no('busy');
    if (Object.hasOwn(PRESETS, preset)) this._set({ preset });
    const seq = ++this.shareSeq;
    const rung = RUNGS[media.presetIndex(this.state.preset)];
    let stream;
    this.picking = true;
    try { stream = await media.captureScreen(this.devices, rung); }
    catch (e) { return no(e?.name === 'TypeError' ? 'missing' : media.shareReason(e)); }
    finally { this.picking = false; }
    const video = stream.getVideoTracks()[0], audio = stream.getAudioTracks()[0] || null;
    if (!video) { stopAll(stream); return no('error'); }
    if (seq !== this.shareSeq || !open() || video.readyState === 'ended') { stopAll(stream); return no('cancelled'); }
    try { video.contentHint = 'motion'; } catch {}                  // games: smooth motion and the hardware encoder
    if (audio) try { audio.contentHint = 'music'; } catch {}
    const old = this.share;
    const share = this.share = { stream, video, audio, limit: rung.id };
    old && stopAll(old.stream);
    // The browser's own "Stop sharing" button ends the tracks.
    video.addEventListener('ended', () => { if (this.share === share) this.stopShare(); });
    audio?.addEventListener('ended', () => { if (this.share === share && share.audio) { share.audio = null; this._set({ shareAudio: false }); this._sync(); this._status(); } });
    const out = media.ownAudioIsOut(video, audio);
    this._set({ sharing: true, shareAudio: !!audio, ownAudioExcluded: out });
    this._sync();
    this._replan();
    this._tuneCam();
    this._status();
    return { ok: true, audio: !!audio, ownAudioExcluded: out };
  }
  stopShare() {
    if (!this.host) return;
    this.shareSeq++;                                                // also cancels a picker that is still open
    if (!this.share) return;
    this._endShare();
    this._set({ sharing: false, shareAudio: false, ownAudioExcluded: false });
    this._sync();
    this._tuneCam();
    this._status();
  }
  _endShare() { const sh = this.share; this.share = null; stopAll(sh?.stream); }
  setPreset(preset) {
    if (!this.host || !Object.hasOwn(PRESETS, preset)) return;
    this._set({ preset });
    if (this.fit) { this.fit.min = 0; this.fit.trust = Infinity; }
    if (this.s) this.s.over = 0;
    this._replan();
    this._status();
  }
}
