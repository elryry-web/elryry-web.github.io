// Stand-in for room.js, used with ?mock=1. No network, no real devices, no audible sound.
const q = new URLSearchParams(location.search);
const wait = ms => new Promise(r => setTimeout(r, ms));

export const newKey = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const newHostSecret = newKey;
export const roomKeyFrom = async h => {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('frontrow-room:' + h)));
  return btoa(String.fromCharCode(...d.slice(0, 16))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const linkPartsFrom = async h => ({ key: await roomKeyFrom(h), pin: await roomKeyFrom('pin:' + h) });   // looks right, proves nothing
// ?phone=1 acts like a phone, which can't share a screen.
export const canShareScreen = () => q.get('phone') !== '1';
// ?audio=0 acts like Firefox.
export const camChoices = () => q.get('phone') === '1' || q.get('ios') === '1' ? ['720p', '1080p'] : ['720p', '1080p', '1080p60', '1440p'];
export const listDevices = async () => [['videoinput', 'Webcam 1440p'], ['videoinput', 'Capture card'], ['audioinput', 'Desk microphone (USB Audio)'], ['audioinput', 'Headset'], ['audiooutput', 'Speakers'], ['audiooutput', 'Headset']].map(([kind, label]) => ({ kind, label, id: kind + label }));
export const canCaptureSystemAudio = () => q.get('audio') !== '0';

const share = { sharing: true, shareAudio: true, ownAudioExcluded: true }, cams = { cam: true, mic: true, facing: 'user', canFlip: true };
const live = { phase: 'connected', peerMic: true };
const G = 'guest', H = 'host';
export const STATES = [
  ['waiting', 'Waiting', { phase: 'waiting' }],
  ['connecting', 'Connecting', { phase: 'connecting' }],
  ['connected', 'Connected, nothing shared', live],
  ['mecam', 'Connected, only my camera on', { ...live, ...cams }],
  ['facecall', 'Connected, their camera on', { ...live, peerCam: true }],
  ['bothcams', 'Face to face', { ...live, ...cams, peerCam: true }],
  ['backcam', 'Face to face, my back camera', { ...live, ...cams, peerCam: true, facing: 'environment' }],
  ['camlost', 'My camera stopped', { ...live, mic: true, peerCam: true, camLost: true }],
  ['miclost', 'My microphone stopped', { ...live, ...cams, mic: false, peerCam: true, micLost: true }],
  ['bothlost', 'Both stopped', { ...live, mic: false, peerCam: true, micLost: true, camLost: true }],
  ['sharing', 'Sharing', { ...live, sharing: true, shareAudio: true, ownAudioExcluded: true }],
  ['sharingcam', 'Sharing, both cameras', { ...live, sharing: true, shareAudio: true, ownAudioExcluded: true, peerCam: true, ...cams }],
  ['lowered', 'Sharing, lowered to 1080p', { ...live, ...share, lowered: '1080p' }, H],
  ['lowered1440', 'Sharing, lowered to 1440p', { ...live, ...share, preset: '4k60', lowered: '1440p' }, H],
  ['lostsharing', 'Sharing, both stopped', { ...live, sharing: true, shareAudio: true, ownAudioExcluded: true, mic: false, peerCam: true, micLost: true, camLost: true }],
  ['lowered720', 'Sharing, lowered to 720p', { ...live, ...share, lowered: '720p' }, H],
  ['silent', 'Sharing, no game sound', { ...live, sharing: true }],
  ['echo', 'Sharing, own voice not left out', { ...live, sharing: true, shareAudio: true }, H],
  ['alone', 'Sharing to nobody yet', { phase: 'waiting', sharing: true, shareAudio: true, ownAudioExcluded: true }, H],
  ['reconnecting', 'Reconnecting while sharing', { ...live, phase: 'reconnecting', sharing: true, shareAudio: true, ownAudioExcluded: true }],
  ['busy', 'Room is busy', { phase: 'busy' }, G],
  ['broker', 'Failed: no introductions', { phase: 'failed', error: 'broker' }],
  ['brokerwait', 'Waiting, introductions down', { phase: 'waiting', error: 'broker' }],
  ['blocked', 'Failed: network blocks calls', { phase: 'failed', error: 'blocked' }],
  ['badkey', 'Failed: bad key', { phase: 'failed', error: 'badkey' }],
  ['duplicate', 'Failed: open in another tab', { phase: 'failed', error: 'duplicate-host' }, H],
  ['stranger', 'Failed: a stranger has the link', { phase: 'failed', error: 'stranger' }, H],
  ['blockedwait', 'Waiting, a guest was blocked', { phase: 'waiting', error: 'blocked' }, H],
  ['replaced', 'Opened somewhere else', { phase: 'idle' }, G],
  ['newlink', 'Link replaced', { phase: 'failed', error: 'newlink' }, G],
  ['moved', 'Call moved to another device', { phase: 'idle', error: 'moved' }, H],
  ['unsupported', 'Failed: unsupported browser', { phase: 'failed', error: 'unsupported' }],
];

function picture(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); let t = 0;
  const step = () => draw(g, w, h, t++);
  step(); setInterval(step, 66);
  return c.captureStream(15);
}
const game = (g, w, h, t) => {
  const s = g.createLinearGradient(0, 0, 0, h); s.addColorStop(0, '#26506e'); s.addColorStop(1, '#e3b98a');
  g.fillStyle = s; g.fillRect(0, 0, w, h);
  for (const [y, c, v] of [[.55, '#476a72', .4], [.68, '#2f4d4c', 1], [.82, '#1b302c', 2]]) {
    g.fillStyle = c; g.beginPath(); g.moveTo(0, h);
    for (let x = 0; x <= w; x += 20) g.lineTo(x, h * y + Math.sin((x + t * v * 3) / 130) * 45 + Math.sin((x + t * v * 3) / 47) * 14);
    g.lineTo(w, h); g.fill();
  }
  g.fillStyle = '#fff'; g.font = '600 34px system-ui'; g.fillText('Health 84', 36, 56); g.fillText('Frame ' + t, w - 220, h - 36);
};
const person = (coat, wall) => (g, w, h, t) => {
  g.fillStyle = wall; g.fillRect(0, 0, w, h); const x = w / 2 + Math.sin(t / 14) * 8, r = Math.min(w, h);
  g.fillStyle = coat; g.beginPath(); g.ellipse(x, h * .42 + r * .78, r * .5, r * .5, 0, 0, 7); g.rect(x - r * .5, h * .42 + r * .78, r, h); g.fill();
  g.fillStyle = '#b98465'; g.beginPath(); g.ellipse(x, h * .42, r * .19, r * .25, 0, 0, 7); g.fill();
  g.fillStyle = '#33231e'; g.beginPath(); g.ellipse(x, h * .42 - r * .15, r * .2, r * .14, 0, 0, 7); g.fill();
};
// Two people close to the edges, so any cropping shows at once.
const couple = (g, w, h, t) => {
  g.fillStyle = '#7d8a80'; g.fillRect(0, 0, w, h); const r = Math.min(w, h) * .17;
  for (const [x, coat, hair] of [[r * 1.15, '#6b4a63', '#c9c2b8'], [w - r * 1.15, '#3f5d7d', '#4a3a33']]) {
    const y = h * .42 + Math.sin(t / 14 + x) * 5;
    g.fillStyle = coat; g.beginPath(); g.ellipse(x, y + r * 2.9, r * 1.5, r * 2, 0, 0, 7); g.fill();
    g.fillStyle = hair; g.beginPath(); g.ellipse(x, y - r * .3, r * .95, r * 1.05, 0, 0, 7); g.fill();
    g.fillStyle = '#c4957a'; g.beginPath(); g.ellipse(x, y, r * .78, r, 0, 0, 7); g.fill();
  }
};
const upright = innerHeight > innerWidth;
// ?peercam=tall or wide sets the shape of the other side's camera.
const size = tall => tall ? [540, 960] : [960, 540];
const cache = {};
const once = (k, make) => cache[k] ??= make();
const silence = () => once('silence', () => new AudioContext().createMediaStreamDestination().stream);

class MockRoom extends EventTarget {
  constructor(o) {
    super(); this.o = o; this.answer = 'ok';
    this.streams = { remoteVoice: null, remoteCam: null, screen: null, localCam: null, localMic: null };
    this.base = { phase: 'idle', error: null, peerName: null, mic: false, cam: false, sharing: false, shareAudio: false, ownAudioExcluded: false, peerMic: false, peerCam: false, facing: null, canFlip: false, lowered: null, micLost: false, camLost: false, camQuality: o.settings?.camQuality || '1080p', camGives: null, micId: null, camId: null, preset: o.settings?.preset || (canCaptureSystemAudio() ? '1440p60' : '1080p60') };
    this.state = { ...this.base };
  }
  async start() { this.show(this.begun ? 'connected' : q.get('state') || 'sharing'); this.begun = true; }
  stop(why) { console.info('mock stop', why?.reason || ''); this.set({ ...this.base }); }
  show(id) {
    const s = STATES.find(x => x[0] === id); if (!s) return;
    const peerName = this.o.role === 'guest' ? this.o.name && 'Ryan' : q.get('peer');
    this.set({ ...this.base, mic: this.state.mic, preset: this.state.preset, peerName, ...s[2] });
  }
  set(p) {
    const s = this.state = { ...this.state, ...p }; s.camGives = s.cam ? Math.min(+q.get('camgives') || 1440, parseInt(s.camQuality)) : null; s.camFps = s.cam ? Math.min(+q.get('camfps') || 60, s.camQuality.endsWith('p60') ? 60 : 30) : null;
    const guest = this.o.role === 'guest';
    const n = {
      remoteVoice: s.peerMic ? silence() : null,
      remoteCam: s.peerCam ? once('peer', () => picture(...size(q.get('peercam') ? q.get('peercam') === 'tall' : upright), guest ? person('#3f5d7d', '#8a7566') : couple)) : null,
      localCam: s.cam ? once('me', () => picture(...size(upright), person('#5b6b45', '#59636f'))) : null,
      localMic: s.mic ? silence() : null,
      screen: guest && s.sharing ? once('game', () => picture(1280, 720, game)) : null,
    };
    const moved = Object.keys(n).some(k => n[k] !== this.streams[k]);
    this.streams = n;
    if (moved) this.dispatchEvent(new CustomEvent('streams', { detail: n }));
    this.dispatchEvent(new CustomEvent('state', { detail: { ...s } }));
  }
  async ask(ok, no = {}) {
    await wait(250); const a = this.answer; this.answer = 'ok'; const pick = document.querySelector('#mockAnswer'); if (pick) pick.value = 'ok';
    return ['denied', 'missing', 'busy', 'error', 'cancelled', 'refused', 'unreachable'].includes(a) ? { ok: false, reason: a, ...no } : (ok(a) || { ok: true });
  }
  setMic(on) { return on ? this.ask(() => this.set({ mic: true, micLost: false })) : (this.set({ mic: false }), Promise.resolve({ ok: true })); }
  setCam(on) { return on ? this.ask(() => this.set({ cam: true, camLost: false, canFlip: true, facing: 'user' })) : (this.set({ cam: false, facing: null }), Promise.resolve({ ok: true })); }
  async setMicAndCam() { const a = this.answer, mic = await this.setMic(true); this.answer = a; return { mic, cam: await this.setCam(true) }; }
  startShare(preset) {
    return this.ask(a => {
      const audio = a !== 'silent' && canCaptureSystemAudio(), ownAudioExcluded = audio && a !== 'echo';
      this.set({ sharing: true, shareAudio: audio, ownAudioExcluded, ...(preset ? { preset } : {}) }); return { ok: true, audio, ownAudioExcluded };
    }, { audio: false, ownAudioExcluded: false });
  }
  stopShare() { this.set({ sharing: false, shareAudio: false, ownAudioExcluded: false }); }
  flipCam() { return this.ask(() => this.set({ facing: this.state.facing === 'user' ? 'environment' : 'user' })); }
  tryFullQuality() { this.set({ lowered: null }); }
  async takeOver() {
    const no = this.answer === 'refused', r = await this.ask(() => this.set({ phase: 'waiting', error: null })); if (no) this.set({ phase: 'failed', error: 'stranger' }); if (r.ok) setTimeout(() => this.set({ ...live }), 1200); return r;
  }
  async setCamQuality(camQuality) { this.set({ camQuality }); return { ok: true }; }
  setDevice() { return this.ask(() => {}); }
  // A voice that comes and goes. &silent=1 = a microphone that gives nothing.
  mockLevel(k) { return k === 'mic' && (q.get('silent') === '1' || !this.state.mic) ? 0 : k === 'voice' && !this.state.peerMic ? 0 : 0.15 + 0.14 * Math.sin(performance.now() / 300); }
  async getCamStats() { const c = (on, mbps) => on ? { width: 1920, height: 1080, fps: 30, mbps, codec: 'H.264', hardware: true, rttMs: 21, path: 'direct' } : null; return { sent: c(this.state.cam, 4.4), got: c(this.state.peerCam, 4.1) }; }
  setPreset(preset) { this.set({ preset }); }
  getLog() { return []; }
  async getStats() {
    const on = this.state.phase === 'connected' && this.state.sharing, j = Math.random();
    return on ? { width: 2560, height: 1440, fps: 59 + Math.round(j), mbps: 18.7 + j, codec: 'AV1', encoder: 'NVENC', hardware: true, limitedBy: null, rttMs: 21 + j * 4, jitterBufferMs: 12.4, encodeMs: 3.1, decodeMs: 4.8, delayMs: 41 + j * 5, delayKind: 'estimate', packetLossPct: 0.02, path: 'direct' }
      : { width: null, height: null, fps: null, mbps: null, codec: null, encoder: null, hardware: null, limitedBy: null, rttMs: null, jitterBufferMs: null, encodeMs: null, decodeMs: null, delayMs: null, delayKind: 'estimate', packetLossPct: null, path: null };
  }
}

let room;
export function createRoom(o) { room = new MockRoom(o); return room; }

export function mountSwitcher(role) {
  const box = document.createElement('details'); box.id = 'mock';
  const sum = document.createElement('summary'); sum.textContent = 'Mock'; box.append(sum);
  const pick = (label, list, fn, id) => {
    const s = document.createElement('select'); s.setAttribute('aria-label', label); if (id) s.id = id;
    for (const [v, t] of list) s.add(new Option(t, v)); s.onchange = () => fn(s.value); box.append(label, s); return s;
  };
  const st = pick('State', STATES.filter(s => !s[3] || s[3] === role), v => room?.show(v)); st.value = q.get('state') || 'sharing';
  pick('Next permission or share answer', [['ok', 'Works'], ['denied', 'denied'], ['missing', 'missing'], ['busy', 'busy'], ['error', 'error'], ['cancelled', 'cancelled'], ['refused', 'move: refused'], ['unreachable', 'move: no answer'], ['silent', 'share: no sound'], ['echo', 'share: own voice kept']], v => { if (room) room.answer = v; }, 'mockAnswer');
  const b = document.createElement('button'); b.textContent = 'Block playback'; b.onclick = () => room?.dispatchEvent(new Event('mock-blocked')); box.append(b);
  for (const [t, u] of [['Host page', '?mock=1'], ['Host, like Firefox', '?mock=1&audio=0'], ['Host on a phone', '?mock=1&phone=1'], ['Own link', '?mock=1&phone=1#h=BBBBBBBBBBBBBBBBBBBBBA&n=Ryan'], ['Guest page', '?mock=1#k=AAAAAAAAAAAAAAAAAAAAAA&p=AAAAAAAAAAAAAAAAAAAAAA&n=Ryan'], ['Guest, muted', '?mock=1&x=m#k=AAAAAAAAAAAAAAAAAAAAAA&p=AAAAAAAAAAAAAAAAAAAAAA&n=Ryan&mute=1'], ['Guest, like iPhone', '?mock=1&ios=1#k=AAAAAAAAAAAAAAAAAAAAAA&p=AAAAAAAAAAAAAAAAAAAAAA&n=Ryan'], ['Broken link', '?mock=1#k=oops']]) {
    const a = document.createElement('a'); a.textContent = t; a.href = location.pathname + u; box.append(a);
  }
  document.body.append(box);
}
