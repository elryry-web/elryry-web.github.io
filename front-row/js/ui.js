// The interface for both pages. Everything about the call itself lives in room.js.
import { qrSvg } from './qr.js';
import { detailsText } from './stats.js';
import { watchSecret, replaceSaved } from './secret-watch.js';
import { Level, SilenceWatch, barLength } from './levels.js';
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const MOCK = query.get('mock') === '1';
const STORE = MOCK ? 'frontrow.mock' : 'frontrow.v1';          // {h: Ryan's own secret, name, settings}
const GUEST_STORE = MOCK ? 'frontrow.guest.mock' : 'frontrow.guest'; // {game, voice} volumes
const SHARED = MOCK ? 'frontrow.sharing.mock' : 'frontrow.sharing'; // this tab was sharing, so a reload can say it stopped
const DEVICE_STORE = MOCK ? 'frontrow.devices.mock' : 'frontrow.devices'; // {camQuality, micId, camId, speakerId}, for this device only
const PRESETS = ['1440p60', '1080p60', '4k60'];
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) || (MOCK && query.get('ios') === '1');

// ---------- small helpers ----------
const show = (el, on) => { el.hidden = !on; };
const text = (el, s) => { if (el.textContent !== s) el.textContent = s; };
const clampVol = v => Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 100;
const load = k => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
// Names arrive from links and from the other side. Drop control and direction characters, keep it short.
const cleanName = s => Array.from(String(s ?? '').replace(/[\p{C}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 40).join('').trim();
const goodKey = k => typeof k === 'string' && /^[A-Za-z0-9_-]{22}$/.test(k);

function face(btn, icon, label, off = false) {
  const sig = icon + label;
  if (btn.dataset.sig !== sig) {
    btn.dataset.sig = sig;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + icon); svg.setAttribute('aria-hidden', 'true'); svg.append(use);
    const span = document.createElement('span'); span.textContent = label;
    btn.replaceChildren(svg, span);
  }
  btn.classList.toggle('off', off);
}
let toastTimer;
function toast(msg, ms = 6000) {
  text($('toast'), msg); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => text($('toast'), ''), ms);
}
async function copyText(value, input, done) {
  try { await navigator.clipboard.writeText(value); toast(done, 3000); }
  catch {
    let el = input, made = null;
    if (!el?.offsetParent) { made = el = document.createElement('input'); el.readOnly = true; el.value = value; (document.querySelector('dialog[open]') || document.body).append(el); }
    el.focus(); el.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { /* old browsers */ }
    made?.remove();
    toast(ok ? done : made ? 'Copying didn’t work in this browser.' : 'Press Ctrl and C to copy the selected text.', ok ? 3000 : 6000);
  }
}

// ---------- which page is this ----------
const rawHash = location.hash.replace(/^#/, '');
const hash = new URLSearchParams(rawHash);
// #h= is Ryan's own link and makes this device a host. Take the secret out of the address at once.
const ownLink = hash.has('h');
const role = rawHash && !ownLink ? 'guest' : 'host';
const hashKey = hash.get('k'), hashPin = hash.get('p');   // the room, and the mark of Ryan's own key: both are needed
const hostName = cleanName(hash.get('n'));
if (ownLink) history.replaceState(null, '', location.pathname + location.search);
const Host = hostName || 'Your host', hostMid = hostName || 'your host';
const [heIs, him] = hostName.toLowerCase() === 'ryan' ? ['he’s', 'him'] : ['they’re', 'them'];
const pageAddress = location.origin + location.pathname;
addEventListener('hashchange', () => location.reload());

let core, room, joined = false, guestStatsOpen = false, hostStatsOpen = false;
let phone = false;           // a host on a phone gets the call layout, never the PC control panel
const QUIET = { phase: 'idle', error: null, peerName: null, mic: false, cam: false, sharing: false, shareAudio: false, ownAudioExcluded: false, peerMic: false, peerCam: false, facing: null, canFlip: false, lowered: null, micLost: false, camLost: false, camGives: null, camFps: null, micId: null, camId: null };
let S = { ...QUIET, preset: '1440p60' };
// The other person: a name to start a sentence, and one for the middle of it.
const Them = () => role === 'guest' ? Host : cleanName(S.peerName) || 'Your guest';
const them = () => role === 'guest' ? hostMid : cleanName(S.peerName) || 'your guest';

let guardUntil = 0;           // presses before this moment are ignored
function view(name) {
  if (document.body.dataset.view === name) return;
  // The layout can change by itself. A press that was meant for the old one must not land on the new one.
  if (joined && (name === 'host' || document.body.dataset.view === 'host')) guardUntil = performance.now() + 350;
  document.body.dataset.view = name;
  show($('card'), name === 'card'); show($('setup'), name === 'setup');
  show($('host'), name === 'host'); show($('guest'), name === 'guest' || name === 'picture');
}
let cardAction = null, cardOther = null;
function card({ title, body = '', go, act, alt, other, fine = '', links = false }) {
  text($('cardTitle'), title); text($('cardText'), body); text($('cardFine'), fine);
  show($('cardText'), !!body); show($('cardFine'), !!fine); show($('cardGo'), !!go); show($('cardAlt'), !!alt); show($('cardLinks'), links);
  if (go) text($('cardGo'), go);
  if (alt) text($('cardAlt'), alt);
  cardAction = act; cardOther = other; view('card');
}
$('cardGo').onclick = () => cardAction?.();
$('cardAlt').onclick = () => cardOther?.();

// ---------- sound and pictures ----------
const vols = load(GUEST_STORE);
const sound = { game: { vol: clampVol(vols.game), muted: false }, voice: { vol: clampVol(vols.voice), muted: false } };
const screenEl = $('screen'), voiceEl = $('voice');
let needsTap = false;

function applySound() {
  for (const [el, s] of [[screenEl, sound.game], [voiceEl, sound.voice]]) {
    if (!IOS) el.volume = s.vol / 100;
    // The mock never makes a sound, whatever the buttons say.
    el.muted = MOCK || s.muted || (el === screenEl && needsTap);
  }
  const all = sound.voice.muted && (role === 'host' || sound.game.muted);
  show($('muted'), all && joined && $('soundPanel').hidden && !guestStatsOpen && $('devices').hidden);
  face($('gSound'), all ? 'sound-off' : 'sound', all ? 'Sound off' : 'Sound on', all); $('gSound').setAttribute('aria-label', `Sound ${all ? 'off' : 'on'}. Sound controls`);
  for (const [k, btns, sliders] of [['game', ['gameMute'], ['gameVol']], ['voice', ['voiceMute', 'hVoiceMute'], ['voiceVol', 'hVoiceVol']]]) {
    for (const b of btns) { const act = sound[k].muted ? 'Turn on' : 'Turn off'; text($(b), act); $(b).classList.toggle('off', sound[k].muted); $(b).setAttribute('aria-label', `${act} ${k === 'game' ? 'game sound' : 'their voice'}`); }
    for (const v of sliders) { $(v).value = sound[k].vol; show($(v), !IOS); }
  }
  show($('iosVol'), IOS);
}
function setMuted(k, on) { sound[k].muted = on; applySound(); if (!on) playAll(); }
for (const [id, k] of [['gameMute', 'game'], ['voiceMute', 'voice'], ['hVoiceMute', 'voice']]) $(id).onclick = () => setMuted(k, !sound[k].muted);
for (const [id, k] of [['gameVol', 'game'], ['voiceVol', 'voice'], ['hVoiceVol', 'voice']]) {
  $(id).oninput = e => { sound[k].vol = +e.target.value; sound[k].muted = false; applySound(); };
  $(id).onchange = () => save(GUEST_STORE, { game: sound.game.vol, voice: sound.voice.vol });
}
$('muted').onclick = () => { sound.game.muted = sound.voice.muted = false; applySound(); playAll(); };

const sameTracks = (a, b) => {
  const ids = s => s.getTracks().map(t => t.id).sort().join();
  return ids(a) === ids(b);
};
// Give an element a stream only when it is really a different one, so playback isn't restarted.
function attach(el, stream) {
  const now = el.srcObject;
  if (now === (stream || null)) { if (stream && el.paused) play(el); return; }
  if (now && stream && sameTracks(now, stream)) return;
  el.srcObject = stream || null;
  if (stream) play(el);
}
async function play(el) {
  try { await el.play(); }
  catch (e) {
    if (e.name !== 'NotAllowedError' || !el.srcObject) return; // AbortError: a newer stream replaced this one
    blocked();
    // Muted pictures may always play, so at least show the game while waiting for the tap.
    if (el === screenEl) el.play().catch(() => {});
  }
}
function blocked() { needsTap = true; applySound(); show($('tapSound'), true); }
function playAll() { for (const el of document.querySelectorAll('video,audio')) if (el.srcObject && el.paused) play(el); }
$('tapSound').onclick = () => { needsTap = false; show($('tapSound'), false); applySound(); playAll(); };

// Follow the shape of each picture, so upright phones get an upright tile.
function shapes() {
  for (const v of [$('face'), $('self'), $('hFace'), $('hSelf')]) if (v.videoWidth) v.classList.toggle('tall', v.videoHeight > v.videoWidth);
  tile.classList.toggle('tall', ($('face').hidden ? $('self') : $('face')).classList.contains('tall'));
  $('faces').classList.toggle('tall', !$('hFace').hidden && $('hFace').classList.contains('tall'));
}
for (const v of [$('face'), $('self'), $('hFace'), $('hSelf')]) for (const e of ['loadedmetadata', 'resize']) v.addEventListener(e, () => shapes());

function streams() {
  const s = room?.streams || {};
  attach(voiceEl, s.remoteVoice); pickLayout(); playerCheck(); emptyFull();
  // Only the layout on show gets pictures, so nothing is decoded twice.
  const big = inCallLayout(), solo = big && soloFace();
  attach($('hFace'), big ? null : s.remoteCam); attach($('hSelf'), big ? null : s.localCam);
  attach(screenEl, s.screen); attach($('self'), big ? s.localCam : null);
  attach($('solo'), solo ? s.remoteCam : null); attach($('face'), big && !solo ? s.remoteCam : null);
  render();
}

// ---------- the room ----------
function openRoom() {
  room = core.createRoom(role === 'guest' ? { role, key: hashKey, pin: hashPin, name: '', settings: gear } : { role, hostSecret: me.h, name: me.name, settings: { ...me.settings, ...gear } });
  joined = true; useSpeaker();
  const mine = room;
  room.addEventListener('state', e => {
    if (room !== mine) return;
    const was = S; S = e.detail || room.state;
    if (S.error === 'moved') return moved(was);
    if (S.error === 'newlink') return endCall({ title: 'This link was replaced', body: `${Host} made a new link, so this one no longer works. Ask ${him} to send you the new one.` });
    // The core stops by itself only when the same person opened the link somewhere else.
    if (role === 'guest' && joined && S.phase === 'idle' && was.phase !== 'idle') return endCall({ title: 'You’re on this call somewhere else', body: 'This link was opened in another tab or on another page.', go: 'Use this page', act: () => join(false) });
    if (S.mic) micUsed = true;
    if (role === 'host') hostChanged(was);
    streams(); wake();
  });
  room.addEventListener('streams', () => { if (room === mine) streams(); });
  if (MOCK) room.addEventListener('mock-blocked', blocked);
  S = room.state || S; micUsed = false;
  begun(mine);
}
// Starting a room that is already open means "try again now". It never closes the call or stops a share.
function begun(mine) {
  const oops = e => { console.error(e); if (room === mine) toast('Something went wrong while starting. Load the page again.', 12000); };
  try { Promise.resolve(mine.start()).catch(oops); } catch (e) { oops(e); }
}
const retry = () => { if (room) begun(room); };
function closeRoom(why) {
  const old = room; room = null; joined = false;
  try { old?.stop(why); } catch (e) { console.error(e); }
  for (const el of document.querySelectorAll('video,audio')) el.srcObject = null;
  S = { ...S, ...QUIET };
  needsTap = false; show($('tapSound'), false); clearTimeout(waitTimer); waitFrom = 0; listen();
}

const DEVICE = {
  mic: { denied: 'The microphone is blocked. You can allow it in the browser’s settings for this page.', missing: 'No microphone was found.', busy: 'Another app is using the microphone. Close it and try again.', error: 'The microphone could not start. Try again.' },
  cam: { denied: 'The camera is blocked. You can allow it in the browser’s settings for this page.', missing: 'No camera was found.', busy: 'Another app is using the camera. Close it and try again.', error: 'The camera could not start. Try again.' },
};
const FLIP = { denied: DEVICE.cam.denied, missing: 'This device has no other camera that works here.', busy: 'Another app is using that camera. Close it and try again.', error: 'The other camera could not start. Try again.' };
async function device(kind, on, btn, quiet = false) {
  const mine = room; if (!mine) return;
  btn.disabled = true;
  let r;
  try { r = await (kind === 'mic' ? mine.setMic(on) : mine.setCam(on)); } catch (e) { console.error(e); r = { ok: false, reason: 'error' }; }
  btn.disabled = false;
  if (room !== mine) return;
  if (r && !r.ok && !quiet) toast(DEVICE[kind][r.reason] || DEVICE[kind].error, 7000);
  render();
  return r;
}
/** Turn on what someone asked for when joining, then say once what didn't work. */
async function devices(mic, cam) {
  const mine = room, bad = [];
  if (mic && cam && mine) {                              // one question from the browser, not two
    const btns = [$('gMic'), $('gCam')]; for (const b of btns) b.disabled = true;
    let r; try { r = await mine.setMicAndCam(); } catch (e) { console.error(e); r = { mic: { ok: false, reason: 'error' }, cam: { ok: false, reason: 'error' } }; }
    for (const b of btns) b.disabled = false;
    for (const kind of ['mic', 'cam']) if (!r[kind].ok) bad.push([kind, r[kind].reason]);
  } else if (mic || cam) {
    const kind = mic ? 'mic' : 'cam', r = await device(kind, true, $(mic ? 'gMic' : 'gCam'), true);
    if (r && !r.ok) bad.push([kind, r.reason]);
  }
  if (room !== mine || !bad.length) return;
  const both = bad.length === 2 && bad.every(b => b[1] === 'denied');
  const what = both ? 'The camera and microphone are blocked. You can allow them in the browser’s settings for this page.' : bad.map(([k, why]) => DEVICE[k][why] || DEVICE[k].error).join(' ');
  const effect = bad.length === 2 ? 'see or hear you' : bad[0][0] === 'mic' ? 'hear you' : 'see you';
  toast(`${what} The call still works, but ${them()} can’t ${effect}.`, 10000);
}
const lostText = () => S.camLost && S.micLost ? 'Your camera and microphone stopped. Turn them on again' : S.camLost ? 'Your camera stopped. Turn it on again' : 'Your microphone stopped. Turn it on again';
async function restore(btn) {
  const { micLost, camLost } = S;
  btn.disabled = true;
  await devices(micLost, camLost);
  btn.disabled = false;
}
// The PC host's room opens with the microphone off, so the first time a face arrives, offer to turn it on. Muting later doesn't nag.
let micUsed = false;
const silentHost = () => role === 'host' && !phone && S.phase === 'connected' && !S.mic && !S.micLost && !S.camLost && !micUsed;
$('lost').onclick = () => silentHost() ? device('mic', true, $('lost')) : restore($('lost')); $('hLost').onclick = () => restore($('hLost'));

// ---------- stats ----------
const num = (v, d = 0, unit = '') => Number.isFinite(v) ? v.toFixed(d) + unit : null;
const LIMIT = { none: 'Nothing', bandwidth: 'Internet speed', cpu: 'Computer speed', other: 'Something else' };
function statRows(s) {
  if (!S.sharing) return [['Your camera limited by', S.cam ? s.camLimit == null ? 'Nothing reported' : LIMIT[s.camLimit] || String(s.camLimit) : null], ['Connection can send', num(s.availableMbps, 1, ' Mbps')], ['Round trip', num(s.rttMs, 0, ' ms')], ['Packet loss', num(s.packetLossPct, 2, '%')], ['Path', s.path === 'direct' ? 'Direct' : s.path === 'relay' ? 'Relay' : null]];
  const kind = s.delayKind === 'measured' ? 'measured' : 'estimate';
  return [
    ['Picture', s.width && s.height ? `${s.width} × ${s.height}` : null], ['Frames per second', num(s.fps)],
    ['Delay, ' + kind, num(s.delayMs, 0, ' ms')], ['Data rate', num(s.mbps, 1, ' Mbps')], ['Codec', s.codec], ['Encoder', s.encoder],
    ['Hardware encoding', s.hardware == null ? null : s.hardware ? 'Yes' : 'No'], ['Connection can send', num(s.availableMbps, 1, ' Mbps')], ['Picture may use', num(s.targetMbps, 1, ' Mbps')], ['Captured frames per second', num(s.capturedFps)],
    ['Limited by', s.limitedBy == null ? (s.fps == null ? null : 'Nothing reported') : LIMIT[s.limitedBy] || String(s.limitedBy)],
    ['Round trip', num(s.rttMs, 0, ' ms')], ['Picture buffer', num(s.jitterBufferMs, 0, ' ms')], ['Sound buffer', num(s.soundBufferMs, 0, ' ms')], ['Encode time', num(s.encodeMs, 1, ' ms')],
    ['Decode time', num(s.decodeMs, 1, ' ms')], ['Packet loss', num(s.packetLossPct, 2, '%')], ['Path', s.path === 'direct' ? 'Direct' : s.path === 'relay' ? 'Relay' : null],
  ];
}
const camRow = c => c && [c.width && c.height ? `${c.width} × ${c.height}` : null, num(c.fps, 0, ' fps'), num(c.mbps, 1, ' Mbps'), c.codec && c.codec + (c.hardware == null ? '' : c.hardware ? ' (hardware)' : ' (software)')].filter(Boolean).join(', ');
/** Everything at once: the shared screen, and both cameras. Without a share the connection's own numbers come from the cameras. */
async function readStats(mine) {
  const [s, { sent, got }] = await Promise.all([mine.getStats(), mine.getCamStats()]), line = got || sent, now = mine.getLog().at(-1)?.mine;
  return { ...s, rttMs: s.rttMs ?? line?.rttMs ?? null, path: s.path ?? line?.path ?? null, availableMbps: s.availableMbps ?? now?.availableMbps ?? null, packetLossPct: s.packetLossPct ?? now?.lossPct ?? null, camLimit: sent?.limitedBy ?? null, camSent: S.cam ? camRow(sent) || null : 'Off', camGot: S.peerCam ? camRow(got) || null : 'Off' };
}
function drawStats(dl, s) {
  const rows = [['Your camera, sent', s.camSent], ['Their camera, received', s.camGot], ...statRows(s)].filter(([, v]) => v != null);
  while (dl.children.length > rows.length * 2) dl.lastChild.remove();
  rows.forEach(([k, v], i) => {
    if (!dl.children[i * 2]) dl.append(document.createElement('dt'), document.createElement('dd'));
    text(dl.children[i * 2], k); text(dl.children[i * 2 + 1], String(v)); for (const x of [0, 1]) dl.children[i * 2 + x].classList.toggle('wide', i < 2);
  });
}
async function pollStats() {
  const big = inCallLayout(), open = big ? guestStatsOpen : hostStatsOpen;
  const line = !big && S.sharing && S.phase === 'connected';
  if (room && !document.hidden && (open || line)) {
    try {
      const mine = room, s = await readStats(mine);
      if (room === mine && s) {
        if (open) drawStats($(big ? 'guestStats' : 'hStats').querySelector('dl'), s);
        if (line) text($('live'), [s.width && s.height ? `${s.width} × ${s.height}` : null, num(s.fps, 0, ' fps'), num(s.mbps, 1, ' Mbps'), num(s.delayMs, 0, s.delayKind === 'measured' ? ' ms delay' : ' ms delay (estimate)')].filter(Boolean).join(', ') || 'Measuring quality');
      }
    } catch (e) { console.warn('stats', e); }
  }
  setTimeout(pollStats, open ? 1000 : 2000);
}

// ---------- camera, microphone and speaker ----------
let gear = load(DEVICE_STORE);
const keepGear = patch => { gear = { ...gear, ...patch }; if (!save(DEVICE_STORE, gear)) toast('This browser couldn’t save that choice. It will be lost when you reload this page.'); };
const SPEAKERS = 'setSinkId' in HTMLMediaElement.prototype;
const PICKS = [['pickCam', 'videoinput', 'camId', 'Camera'], ['pickMic', 'audioinput', 'micId', 'Microphone'], ...(SPEAKERS ? [['pickSpeaker', 'audiooutput', 'speakerId', 'Speaker']] : [])];
let opener = null, gearList = [];
async function drawDevices() {
  if ($('devices').hidden) return;
  gearList = await core.listDevices();
  for (const [id, kind, key, name] of PICKS) {
    const list = gearList.filter(d => d.kind === kind), el = $(id), sig = JSON.stringify(list);
    if (el.dataset.sig !== sig) { el.dataset.sig = sig; el.replaceChildren(new Option('Default', ''), ...list.map((d, i) => new Option(d.label || `${name} ${i + 1}`, d.id))); }
    el.value = list.some(d => d.id === gear[key]) ? gear[key] : '';
  }
  renderDevices();
}
function renderDevices() {
  if ($('devices').hidden) return;
  const can = core.camChoices(), asked = parseInt(S.camQuality), low = S.cam && S.camGives && S.camGives < asked * 0.95, slow = S.cam && S.camGives && S.camQuality.endsWith('p60') && S.camFps && S.camFps < 45;
  for (const r of document.querySelectorAll('[name=camQuality]')) { show(r.parentElement, can.includes(r.value)); r.checked = r.value === S.camQuality; }
  text($('camGives'), S.cam && S.sharing && S.camHeld ? `Sending ${S.camHeld}p for now, because your connection or their device is busy.` : low ? `Your camera gives ${S.camGives}p.` : slow ? `Your camera gives ${asked}p at ${S.camFps} fps.` : '');
  text($('voiceLevelName'), role === 'guest' && hostName || cleanName(S.peerName) || 'Them');
}
function setDevices(on, from) {
  if (on === !$('devices').hidden) return;
  if (on) { closePanels(); opener = from; }
  show($('devices'), on); show($('speakerBox'), SPEAKERS);
  for (const b of ['gGear', 'hDevices']) $(b).setAttribute('aria-expanded', on);
  if (on) { drawDevices(); $('devicesClose').focus({ preventScroll: true }); }
  else { const to = [opener, $('gSound'), $('hDevices')].find(b => b?.offsetParent); if (joined) to?.focus({ preventScroll: true }); }
  if (joined) applySound();
  if (inCallLayout()) poke();
  listen();
}
for (const id of ['gGear', 'hDevices', 'gDevices', 'noSound', 'hNoSound']) $(id).onclick = () => setDevices($('devices').hidden || !['gGear', 'hDevices'].includes(id), $(id));
$('devicesClose').onclick = () => setDevices(false);
navigator.mediaDevices?.addEventListener?.('devicechange', () => { drawDevices(); useSpeaker(true); });
const OTHER = { mic: 'That microphone didn’t open, so another one is on.', cam: 'That camera didn’t open, so another one is on.' };
for (const [id, kind, key] of [['pickCam', 'cam', 'camId'], ['pickMic', 'mic', 'micId']]) $(id).onchange = async e => {
  const mine = room, was = gear[key]; keepGear({ [key]: e.target.value }); if (!mine) return;
  let r; try { r = await mine.setDevice(kind, gear[key]); } catch (err) { console.error(err); r = { ok: false, reason: 'error' }; }
  if (room !== mine) return;
  if (!r.ok) { keepGear({ [key]: was }); toast(DEVICE[kind][r.reason] || DEVICE[kind].error, 7000); } else if (r.other) toast(OTHER[kind], 7000);
  drawDevices();
};
for (const r of document.querySelectorAll('[name=camQuality]')) r.onchange = async () => {
  const mine = room; keepGear({ camQuality: r.value }); if (!mine) return;
  let done; try { done = await mine.setCamQuality(r.value); } catch (e) { console.error(e); done = { ok: false, reason: 'error' }; }
  if (room === mine && !done.ok) toast(DEVICE.cam[done.reason] || DEVICE.cam.error, 7000);
};
/** Voice and game sound to the chosen speaker. If it's gone or refuses, the default one. */
let speakerNow = '';
async function useSpeaker(again) {
  const want = gear.speakerId || ''; if (!SPEAKERS || (want === speakerNow && !again)) return;
  try { await Promise.all([voiceEl, screenEl].map(el => el.setSinkId(want))); speakerNow = want; }
  catch {
    const told = speakerNow === null; speakerNow = null;
    await Promise.allSettled([voiceEl, screenEl].map(el => el.setSinkId('')));
    if (!told) toast('Your chosen speaker didn’t work, so the default one is on.', 8000);
  }
  playAll();
}
$('pickSpeaker').onchange = e => { keepGear({ speakerId: e.target.value }); if (speakerNow === null) speakerNow = ''; useSpeaker(true); };

// Level bars. My microphone is watched during the whole call, to notice one that gives nothing. On iPhones only while the panel is open.
const micMeter = new Level(), voiceMeter = new Level(), silence = new SilenceWatch(5000);
let levelTimer = 0, noSound = false;
function listen() {
  const open = !$('devices').hidden, on = !!room && (open || (S.mic && !IOS));
  micMeter.follow(on && S.mic ? room.streams.localMic : null); voiceMeter.follow(on && open ? room.streams.remoteVoice : null);
  if (on) levelTimer ||= setTimeout(measure, 0); else { clearTimeout(levelTimer); levelTimer = 0; tellSilence(false); }
}
function measure() {
  const open = !$('devices').hidden, mic = room.mockLevel?.('mic') ?? micMeter.read();
  tellSilence(silence.see(S.mic ? room.streams.localMic?.getAudioTracks()[0]?.id || null : null, mic, performance.now()));
  if (open) {
    const voice = room.mockLevel?.('voice') ?? voiceMeter.read();
    for (const [id, v] of [['micLevel', S.mic ? mic : 0], ['voiceLevel', voice]]) $(id).firstElementChild.style.transform = `scaleX(${barLength(v || 0).toFixed(3)})`;
    $('micLevel').setAttribute('aria-label', 'Your microphone level'); $('voiceLevel').setAttribute('aria-label', 'Their voice level');
    text($('micHint'), !S.mic ? 'Your microphone is off.' : noSound ? 'No sound from this microphone. Say something, or pick another one.' : '');
    text($('voiceHint'), S.phase !== 'connected' ? '' : !S.peerMic ? 'Their microphone is off.' : sound.voice.muted ? 'You have their voice turned off.' : '');
  }
  levelTimer = setTimeout(measure, open ? 60 : 250);
}
function tellSilence(on) {
  noSound = on;
  show($('noSound'), on && $('devices').hidden); show($('hNoSound'), on && $('devices').hidden);
}

// ---------- which layout ----------
// Everyone gets the call layout except the PC host, who gets the control panel until there is a face to show.
let hostBig = false, hostPick = null;  // hostPick: 'panel' or 'call', chosen by hand
let stopped = false;                   // sharing ended because this page restarted
const inCallLayout = () => joined && (role === 'guest' || phone || hostBig);
function pickLayout() {
  if (role === 'guest' || phone) return;
  const inCall = ['connected', 'reconnecting', 'connecting'].includes(S.phase), was = hostBig;
  if (!inCall) hostPick = back = null;
  hostBig = hostPick ? hostPick === 'call' : S.sharing || stopped ? false : was ? inCall : S.phase === 'connected' && S.peerCam;
  if (was && !hostBig) { leaveFull(); closePanels(); }
}
function setPick(p) { hostPick = p; back = null; streams(); wake(); }

// ---------- the call layout ----------
// Without a shared screen, the other person's face is the main picture.
const soloFace = () => !!(S.peerCam && !(S.sharing && role === 'guest') && S.phase === 'connected');
const hasPicture = () => inCallLayout() && ['connected', 'reconnecting'].includes(S.phase) && (soloFace() || (role === 'guest' && S.sharing && !!screenEl.srcObject));

const LONG_WAIT = MOCK && query.get('long') === '1' ? 1000 : 45000;
let waitFrom = 0, waitTimer;
function waitedLong() {
  if (S.phase !== 'waiting') { waitFrom = 0; clearTimeout(waitTimer); return false; }
  const now = performance.now(); waitFrom ||= now;
  const left = LONG_WAIT - (now - waitFrom);
  clearTimeout(waitTimer);
  if (left > 0) waitTimer = setTimeout(() => render(), left + 50);
  return left <= 0;
}
const AGAIN = ['Try again', retry];
const TAKE = ['Use this device instead', takeOver];
const OFFLINE = ['Can’t connect yet', 'Check that this device is online. It will keep trying by itself.'];
const TWICE = ['Front Row is open somewhere else', 'It’s open on your other device, or in another tab. You can move the call here.', TAKE];
const STRANGER = ['Something else is using your link', 'It isn’t one of your devices. Make a new link to fix this, then send it to your guest.', ['Make a new link', askNewLink]];
function callNote() {
  const guest = role === 'guest', long = waitedLong();
  switch (S.phase) {
    case 'waiting':
      if (S.error === 'broker') return OFFLINE;
      if (guest) return [`${Host} isn’t here yet`, 'This will start by itself.' + (long ? ` If ${hostName || 'your host'} says ${heIs} ready, ask ${him} to send the link again.` : '')];
      return ['Nobody is here yet', S.error === 'blocked' ? 'Someone tried to join, but a network blocked the call. Still trying.' : 'This page can’t ring their phone. Send a message and ask them to open your link.', ['Send your link', sendLink]];
    case 'connecting': return [guest ? `Connecting to ${hostMid}` : 'Someone is joining', 'This takes a few seconds.'];
    case 'reconnecting': return ['Reconnecting', 'The connection dropped. This will start again by itself.'];
    case 'busy': return ['The call is busy', 'Someone else is watching, or this link is open in another app on this device. This will start by itself when there is room.'];
    case 'failed': return {
      broker: ['Can’t connect', 'Check that this device is online, then try again.', AGAIN],
      blocked: ['This network blocks direct calls', 'Try a different Wi-Fi network, or turn Wi-Fi off and use mobile data. If you use a VPN, turn it off.', AGAIN],
      badkey: guest ? ['This link doesn’t work any more', `Ask ${hostMid} to send you the new link.`, AGAIN] : ['Someone tried an old link', 'Send them your current one.', ['Send your link', sendLink]],
      'duplicate-host': TWICE, stranger: STRANGER,
      unsupported: ['This browser can’t make the call', 'Update your browser, or open the link in a different one.'],
    }[S.error] || ['Something went wrong', 'Try again. If it keeps happening, load the page again.', AGAIN];
    case 'connected':
      if (guest && S.sharing) return screenEl.srcObject ? null : ['The picture is on its way', ''];
      if (S.peerCam) return null;
      return [guest ? 'You’re connected' : `${Them()} is here`, S.peerMic ? `You can talk now. ${guest ? Host + '’s' : 'Their'} camera is off.` : `${guest ? Host + '’s' : 'Their'} camera and microphone are off.`];
    default: return ['Getting ready', ''];
  }
}
let noteAct = null;
$('noteGo').onclick = () => noteAct?.();
function renderCall() {
  const pic = hasPicture(), n = callNote(), host = role === 'host';
  view(pic ? 'picture' : 'guest');
  $('guest').classList.toggle('has-screen', pic && !host && S.sharing);
  $('note').classList.toggle('off', !n); $('note').classList.toggle('over', pic);
  if (n) {
    text($('noteTitle'), n[0]); text($('noteText'), n[1]); show($('noteText'), !!n[1]);
    show($('noteGo'), !!n[2]); if (n[2]) { text($('noteGo'), n[2][0]); noteAct = n[2][1]; }
  }
  show($('solo'), soloFace());
  const inCall = ['connected', 'reconnecting'].includes(S.phase);
  const other = inCall && S.peerCam && !soloFace(), mine = S.cam;
  show($('face'), other); show($('self'), mine); show(tile, other || mine);
  mirror(); shapes();
  tile.setAttribute('aria-label', `${other ? Them() + '’s camera' : 'Your camera'}. Press to move to the next corner.`);
  $('solo').setAttribute('aria-label', `${Them()}’s camera`);
  text($('voiceLabel'), host ? 'Their voice' : hostName ? `${hostName}’s voice` : 'Voice'); show($('gameRow'), !host);
  const hush = silentHost();
  show($('lost'), hush || S.micLost || S.camLost); face($('lost'), S.camLost ? 'cam' : 'mic', hush ? `${Them()} can’t hear you. Turn on your microphone` : lostText());
  myButtons('gMic', 'gCam', !S.mic);
  show($('gFlip'), S.cam && S.canFlip); face($('gFlip'), 'flip', 'Flip'); $('gFlip').setAttribute('aria-label', S.facing === 'environment' ? 'Use the front camera' : 'Use the back camera');
  const pc = host && !phone;
  show($('gShare'), pc && canShare()); face($('gShare'), S.sharing ? 'stop' : 'screen', S.sharing ? 'Stop sharing' : 'Share screen');
  show($('gPanel'), pc); face($('gPanel'), 'panel', 'Controls'); $('gPanel').setAttribute('aria-label', 'Show all controls');
  // "Smaller" stays even when there is no picture for a moment, so there is always a way out.
  const full = isFull();
  show($('gSound'), inCall); show($('gFull'), full || (pic && canFull()));
  face($('gFull'), full ? 'small' : 'full', full ? 'Smaller' : 'Full screen'); $('gFull').classList.toggle('go', !full);
  face($('gGear'), 'gear', 'Settings'); $('gGear').setAttribute('aria-label', 'Settings: camera and microphone');
  if (!inCall) closePanels();
  applySound(); poke();
}
/** My microphone and camera. They say what is on now, as "Sound on" does, and never "Mute", which could mean either. */
function myButtons(mic, cam, alarm) {
  const say = (id, name, on) => $(id).setAttribute('aria-label', `${name} ${on ? 'on' : 'off'}. Turn it ${on ? 'off' : 'on'}`);
  face($(mic), S.mic ? 'mic' : 'mic-off', S.mic ? 'Mic on' : 'Mic off', alarm); say(mic, 'Mic', S.mic);
  face($(cam), S.cam ? 'cam' : 'cam-off', 'Camera'); say(cam, 'Camera', S.cam);
}
const mirror = () => { for (const id of ['self', 'hSelf']) $(id).classList.toggle('mirror', S.facing !== 'environment'); };
function join(cam) { openRoom(); applySound(); render(); wake(); devices(true, cam); }
$('gMic').onclick = () => device('mic', !S.mic, $('gMic'));
$('gCam').onclick = () => device('cam', !S.cam, $('gCam'));
$('gFlip').onclick = async () => {
  const mine = room; if (!mine) return;
  $('gFlip').disabled = true;
  let r; try { r = await mine.flipCam(); } catch (e) { console.error(e); r = { ok: false }; }
  $('gFlip').disabled = false;
  if (room === mine && r && !r.ok) toast(FLIP[r.reason] || FLIP.error, 7000);
};
$('gPanel').onclick = () => { setPick('panel'); $('share').focus({ preventScroll: true }); };
$('bigger').onclick = () => { if (!S.sharing) stopped = false; setPick('call'); $('gFull').focus({ preventScroll: true }); };
$('gShare').onclick = () => {
  if (S.sharing) return room?.stopShare();
  if (!canAudio()) return setPick('panel');            // the notice about sound is there
  me.settings.tipsSeen ? startShare() : $('tips').showModal();
};
function endCall(next, why) {
  leaveFull(); closeRoom(why); closePanels(); setDevices(false); hostBig = false; hostPick = back = null; markSharing(false); applySound(); wake();
  document.body.classList.remove('quietTime'); clearTimeout(idle);
  card(next);
  ($('cardGo').hidden ? $('cardTitle') : $('cardGo')).focus();
}
$('gLeave').onclick = () => endCall(role === 'host'
  ? { title: 'You left the call', body: 'Your camera and microphone are off.', go: 'Go back', act: hostPage }
  : { title: 'You left', body: 'You can come back at any time.', go: 'Join with camera', act: () => join(true), alt: 'Join with sound only', other: () => join(false) });

// Full screen: the whole page where possible, so the controls stay. iPhone only offers it for the video itself.
const root = document.documentElement;
const canFull = () => !!(root.requestFullscreen || root.webkitRequestFullscreen || screenEl.webkitEnterFullscreen);
const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
let back = null;                       // {pick}: full screen was opened from the control panel, so go back there
const leavePlayer = v => { if (v.webkitDisplayingFullscreen) try { v.webkitExitFullscreen(); } catch { /* it closes with the video */ } };
async function leaveFull() {
  leavePlayer(screenEl); leavePlayer($('solo'));
  const out = document.exitFullscreen || document.webkitExitFullscreen;
  if (isFull()) try { await out.call(document); } catch { /* already out */ }
}
/** Close the iPhone's player when its video has nothing more to show. The page behind it has the rest. */
function playerCheck() {
  if (!soloFace()) leavePlayer($('solo'));
  if (!S.sharing) leavePlayer(screenEl);
}
// The host leaves full screen when the other camera goes off. Not at once, because flipping a camera or reconnecting looks the same.
// A guest stays, because a shared screen may come next and a page can't open full screen by itself.
let emptyTimer = 0;
function emptyFull() {
  if (role === 'host' && isFull() && S.phase === 'connected' && !S.peerCam) emptyTimer ||= setTimeout(() => { emptyTimer = 0; leaveFull(); }, 2000);
  else { clearTimeout(emptyTimer); emptyTimer = 0; }
}
async function toggleFull() {
  if (isFull()) return leaveFull();
  if (!inCallLayout()) {                                 // from the control panel: the call layout is what fills the screen
    const from = hostPick, focused = document.activeElement === $('hFull');
    setPick('call'); back = { pick: from };
    if (focused) $('gFull').focus({ preventScroll: true });
  }
  try {
    if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' });
    else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen();
    else (soloFace() ? $('solo') : screenEl).webkitEnterFullscreen();
  } catch { back = null; toast(role === 'host' && !phone ? 'Full screen didn’t open. The picture fills this window instead.' : 'Full screen didn’t open. Turning the device sideways also makes the picture bigger.'); }
}
$('gFull').onclick = $('hFull').onclick = toggleFull;
// Double-click is for a mouse. On touch screens a tap shows or hides the controls.
let lastPointer = '';
addEventListener('pointerdown', e => { lastPointer = e.pointerType; }, true);
const fullReady = () => joined && (inCallLayout() ? !$('gFull').hidden : !$('hFull').hidden);
for (const v of [screenEl, $('solo'), $('hFace')]) v.addEventListener('dblclick', () => { if (lastPointer !== 'touch' && fullReady()) toggleFull(); });
addEventListener('keydown', e => {
  if (e.key.toLowerCase() !== 'f' || e.ctrlKey || e.altKey || e.metaKey || e.repeat || !fullReady()) return;
  if (document.querySelector('dialog[open]') || e.target.closest?.('input:not([type=range],[type=radio]),textarea,select')) return;
  e.preventDefault(); toggleFull();
});
for (const e of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(e, () => {
  if (isFull() || !back) return render();
  const { pick } = back, focused = $('guest').contains(document.activeElement);
  setPick(pick); if (focused && !$('hFull').hidden) $('hFull').focus({ preventScroll: true });
});
// Leaving the iPhone player pauses the video.
for (const v of [screenEl, $('solo')]) v.addEventListener('webkitendfullscreen', () => setTimeout(playAll, 300));

function panel(id, on) { show($(id), on); $('gSound').setAttribute('aria-expanded', on); applySound(); }
function setGuestStats(on) { guestStatsOpen = on; show($('guestStats'), on); $('guestStatsBtn').setAttribute('aria-expanded', on); applySound(); }
const closePanels = () => { if (!$('soundPanel').hidden) panel('soundPanel', false); if (guestStatsOpen) setGuestStats(false); };
$('gSound').onclick = () => { panel('soundPanel', $('soundPanel').hidden); poke(); };
$('guestStatsBtn').onclick = async () => { setGuestStats(!guestStatsOpen); if (guestStatsOpen) { panel('soundPanel', false); $('guestStatsClose').focus(); if (room) drawStats($('guestStats').querySelector('dl'), await readStats(room).catch(() => ({}))); } };
$('guestStatsClose').onclick = () => { setGuestStats(false); $('gSound').focus(); };

// Controls fade after a few idle seconds over a picture. Never while something in them has keyboard focus or a panel is open.
let idle;
const mouseOver = () => matchMedia('(hover: hover)').matches && !!document.querySelector('#bar:hover, #gLeave:hover');
const holdControls = () => !hasPicture() || !$('soundPanel').hidden || guestStatsOpen || !$('devices').hidden || !$('tapSound').hidden || !!document.querySelector('#guest :focus-visible, dialog[open]') || mouseOver();
function poke() {
  document.body.classList.remove('quietTime'); clearTimeout(idle);
  if (inCallLayout()) idle = setTimeout(rest, 4000);
}
function rest() {
  clearTimeout(idle);
  if (!inCallLayout()) return;
  if (holdControls()) idle = setTimeout(rest, 2000); else document.body.classList.add('quietTime');
}
addEventListener('pointermove', e => { if (e.pointerType === 'mouse' && inCallLayout()) poke(); }, { passive: true });
addEventListener('keydown', () => { if (inCallLayout()) poke(); }, true);
addEventListener('focusin', () => { if (inCallLayout()) poke(); });
let revealing = false;
addEventListener('pointerdown', e => {
  if (!inCallLayout()) return;
  const onPicture = !e.target.closest('button,input,.panel,#bar,#tile,#mock,dialog');
  // The tap that brings the controls back lands where a button is about to appear. It must not press it.
  if (onPicture && document.body.classList.contains('quietTime')) { revealing = true; guardUntil = Infinity; return poke(); }
  if (onPicture && !$('soundPanel').hidden) { panel('soundPanel', false); poke(); }
  else if (onPicture && e.pointerType !== 'mouse' && hasPicture()) { document.activeElement?.blur?.(); rest(); }
  else poke();
});
for (const n of ['pointerup', 'pointercancel']) addEventListener(n, () => { if (revealing) { revealing = false; guardUntil = performance.now() + 350; } }, true);
addEventListener('click', e => {
  if (performance.now() >= guardUntil || !e.target.closest('#guest button, #host button, #host label')) return;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);
addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !joined || document.querySelector('dialog[open]')) return;
  if (!$('devices').hidden) return void $('devicesClose').click();
  if (!inCallLayout()) return;
  if (guestStatsOpen) $('guestStatsClose').click(); else if (!$('soundPanel').hidden) { panel('soundPanel', false); $('gSound').focus(); }
});

// The face tile: drag it, tap it, or use the arrow keys.
const tile = $('tile'), CORNERS = ['tr', 'br', 'bl', 'tl'];
let drag = null;
const nextCorner = () => { tile.dataset.corner = CORNERS[(CORNERS.indexOf(tile.dataset.corner) + 1) % 4]; };
tile.addEventListener('pointerdown', e => { if (e.button) return; drag = { x: e.clientX, y: e.clientY, far: false }; tile.setPointerCapture(e.pointerId); });
tile.addEventListener('pointermove', e => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.hypot(dx, dy) > 10) drag.far = true;
  if (drag.far) { tile.classList.add('drag'); tile.style.transform = `translate(${dx}px,${dy}px)`; }
});
const drop = e => {
  if (!drag) return;
  const far = drag.far, b = tile.getBoundingClientRect(); drag = null;
  tile.classList.remove('drag'); tile.style.transform = '';
  if (far) tile.dataset.corner = (b.top + b.height / 2 < innerHeight / 2 ? 't' : 'b') + (b.left + b.width / 2 < innerWidth / 2 ? 'l' : 'r');
  else if (e.type === 'pointerup') nextCorner();
};
tile.addEventListener('pointerup', drop); tile.addEventListener('pointercancel', drop);
tile.addEventListener('keydown', e => {
  const c = tile.dataset.corner, to = { ArrowUp: 't' + c[1], ArrowDown: 'b' + c[1], ArrowLeft: c[0] + 'l', ArrowRight: c[0] + 'r' }[e.key];
  if (to) tile.dataset.corner = to; else if (e.key === 'Enter' || e.key === ' ') nextCorner(); else return;
  e.preventDefault();
});

// Keep the screen awake during a call. Not for the PC control panel, which sits behind a game. The lock is lost whenever the page is hidden.
let lock = null, locking = false;
async function wake() {
  const want = inCallLayout();
  if (!want) { lock?.release().catch(() => {}); lock = null; return; }
  if (lock || locking || document.hidden || !navigator.wakeLock) return;
  locking = true;
  try { const l = await navigator.wakeLock.request('screen'); lock = l; l.addEventListener('release', () => { if (lock === l) lock = null; }); if (!inCallLayout()) wake(); }
  catch { /* low battery or not allowed: the call still works */ }
  locking = false;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { wake(); playAll(); } });

// ---------- host ----------
let me = role === 'host' ? load(STORE) : {};
const canAudio = () => { try { return core.canCaptureSystemAudio ? !!core.canCaptureSystemAudio() : true; } catch { return true; } };
const canShare = () => { try { return !!core.canShareScreen(); } catch { return false; } };
let parts = { key: '', pin: '' };   // what guests hold. Worked out from me.h, which never leaves Ryan's devices.
const guestHash = () => `#k=${parts.key}&p=${parts.pin}&n=${encodeURIComponent(me.name)}`;
const guestLink = () => pageAddress + guestHash();
const myLink = () => `${pageAddress}#h=${me.h}&n=${encodeURIComponent(me.name)}`;
let retired = '';                   // the old secret, if it may still be saved because the new one couldn't be
const savedSecret = () => { const h = load(STORE).h; return h === retired ? undefined : h; };
const UNSAVED = {
  lost: 'The new link couldn’t be saved on this device. It will be lost when you reload or close this page.',
  old: 'The new link couldn’t be saved on this device. Reloading this page, or another open tab, may bring the old link back.',
};
/** Save name and settings. False, with a message, if the browser wouldn't. */
function keep() {
  if (save(STORE, me)) { retired = ''; return true; }
  const h = load(STORE).h;
  toast(h && h === me.h ? 'This browser couldn’t save that change. It will be lost when you reload this page.' : h ? UNSAVED.old
    : 'This browser isn’t saving data for this page, so your link will change next time.', 10000);
  return false;
}
/** Use and save another secret. Returns what to tell Ryan if it couldn't be saved, or ''. */
function keepSecret(h, name = me.name) {
  const old = me.h; me = { ...me, h, name };
  const how = replaceSaved(() => localStorage, STORE, me);
  retired = how === 'saved' ? '' : load(STORE).h || retired || old || '';
  return UNSAVED[how] || '';
}

// Remember across a reload that this tab was sharing. The browser never lets a page restart a share by itself.
function markSharing(on) { try { on ? sessionStorage.setItem(SHARED, '1') : sessionStorage.removeItem(SHARED); } catch { /* only the reminder is lost */ } if (!on) stopped = false; }
function hostChanged(was) {
  if (S.sharing && !was.sharing) { markSharing(true); stopped = false; hostPick = back = null; }
  else if (!S.sharing && was.sharing) markSharing(false);
  if (S.sharing && $('phoneBox').open) drawPhoneBox();
  if (S.phase === 'connected') takeWhenAsked = 0;
  if (S.error === 'duplicate-host' && takeWhenAsked) { const soon = performance.now() < takeWhenAsked; takeWhenAsked = 0; if (soon) takeOver(); }
}

// ---------- moving the call between Ryan's own devices ----------
let taking = false, takeWhenAsked = 0;
const MOVE = {
  refused: 'What answered isn’t one of your devices. Make a new link to fix this.',
  unreachable: 'The other device didn’t answer. If you just closed it, wait a minute and try again.',
};
async function takeOver() {
  const mine = room; if (!mine || taking) return;
  taking = true; for (const id of ['noteGo', 'hRetry']) $(id).disabled = true;
  toast('Moving the call here.', 15000);
  let r; try { r = await mine.takeOver(); } catch (e) { console.error(e); r = { ok: false, reason: 'unreachable' }; }
  taking = false; for (const id of ['noteGo', 'hRetry']) $(id).disabled = false;
  if (room !== mine) return;
  toast(r?.ok ? 'The call is on this device now.' : MOVE[r?.reason] || MOVE.unreachable, r?.ok ? 4000 : 10000);
  render();
}
function moved(was) {
  endCall({ title: 'The call moved', body: `Your other device has it now. The camera${phone ? ' and' : ','} microphone${phone ? '' : ' and screen sharing'} are off here.`, go: 'Use this device instead', act: () => { hostPage(true); takeWhenAsked = performance.now() + 15000; devices(was.mic, was.cam); } });
}

async function sendLink() {
  const url = guestLink();
  if (navigator.share) {
    try { await navigator.share({ title: 'Front Row', url }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  copyText(url, $('link'), 'Link copied. Paste it into a message.');
}
$('cardSend').onclick = sendLink;

function hostStatus() {
  const who = cleanName(S.peerName) || 'Your guest';
  switch (S.phase) {
    case 'waiting': return {
      broker: 'Can’t get online. Still trying.',
      blocked: 'Someone tried to join, but a network blocked the call. Still trying.',
    }[S.error] || 'Nobody is here yet';
    case 'connecting': return 'Someone is joining';
    case 'connected': return `${who} is here`;
    case 'reconnecting': return 'The connection dropped. Reconnecting';
    case 'busy': return 'This room is already in use';
    case 'failed': return {
      broker: 'Can’t get online. Check your internet connection.',
      blocked: 'This network, or your guest’s, blocks direct calls. A different network may work.',
      badkey: 'Someone tried an old link. Send them your current one.',
      'duplicate-host': 'Front Row is open on your other device, or in another tab.',
      stranger: 'Something else is using your link. It isn’t one of your devices. Make a new link to fix this.',
      unsupported: 'This browser can’t make the call. Open this page in Edge.',
    }[S.error] || 'Something went wrong';
    default: return 'Getting ready';
  }
}
function warningList() {
  if (!S.sharing) return [];
  if (!S.shareAudio) return [canAudio() ? 'There is no game sound. Stop sharing, share again, and turn on “Also share system audio”.' : 'You are sharing without game sound.'];
  if (!S.ownAudioExcluded) return ['Your guest may hear their own voice repeated. Updating Edge can fix this. For now, turn off “Their voice” on this page.'];
  return [];
}
function renderPanel() {
  view('host'); document.body.classList.remove('quietTime'); clearTimeout(idle);
  text($('hStatus'), hostStatus()); $('hStatus').classList.toggle('here', S.phase === 'connected');
  const twice = S.error === 'duplicate-host', stranger = S.error === 'stranger', aside = twice || stranger;
  show($('hRetry'), twice || (S.phase === 'failed' && S.error !== 'unsupported')); text($('hRetry'), twice ? TAKE[0] : stranger ? STRANGER[2][0] : AGAIN[0]);
  const on = S.sharing, audio = canAudio(), able = canShare(), here = S.phase === 'connected';
  $('show').classList.toggle('on', on);
  text($('shareTitle'), on ? 'Your screen is on' : stopped ? 'Sharing stopped' : 'Show your screen');
  text($('shareText'), !able ? 'This browser can’t share a screen. Open this page on a computer.'
    : on ? (here ? 'Your guest sees everything on it.' : 'It will appear for your guest as soon as they join.')
    : stopped ? 'Your side of the call restarted, so your guest can’t see your screen now.'
    : here ? 'Your guest is ready to watch.' : 'You can start now or wait for your guest.');
  face($('share'), on ? 'stop' : 'screen', on ? 'Stop sharing' : audio ? (stopped ? 'Share my screen again' : 'Share my screen') : stopped ? 'Share again without game sound' : 'Share without game sound');
  $('share').classList.toggle('on', on);
  if (!sharing) $('share').disabled = !able || aside;
  if (aside !== setAside) { setAside = aside; $('hMic').disabled = $('hCam').disabled = aside; }
  show($('noAudio'), !audio && !on && able); show($('ownSound'), audio && able); show($('tipAudio'), audio); show($('tipOwn'), audio); show($('tipsGo'), !on && able);
  show($('live'), on && here);
  show($('lowered'), on && !!S.lowered); text($('loweredText'), `Lowered to ${S.lowered} for your guest’s device.`);
  text($('note1440'), audio ? 'Best for most' : 'Better in Edge'); text($('note1080'), audio ? 'Slower internet' : 'Best in this browser');
  const w = warningList(), box = $('warnings');
  if (box.dataset.sig !== w.join()) { box.dataset.sig = w.join(); box.replaceChildren(...w.map(t => { const p = document.createElement('p'); p.className = 'notice'; p.textContent = t; return p; })); }
  const preset = PRESETS.includes(S.preset) ? S.preset : '1440p60';
  for (const r of document.querySelectorAll('[name=preset]')) r.checked = r.value === preset;
  const seen = here && S.peerCam;
  show($('hFace'), seen); show($('hSelf'), S.cam); show($('facesText'), !seen && !S.cam); $('faces').classList.toggle('none', !seen && !S.cam); mirror(); shapes();
  faceFirst(seen && !on); show($('hFull'), seen && canFull());
  show($('bigger'), seen); text($('bigger'), on ? 'Make their picture bigger' : 'Fill this window'); show($('hVol'), here || S.sharing);
  $('hFace').setAttribute('aria-label', 'Your guest’s camera'); $('hSelf').setAttribute('aria-label', 'Your camera');
  text($('facesText'), here ? (S.peerMic ? 'Your guest’s camera is off' : 'Your guest’s camera and microphone are off') : 'Your guest’s camera will show here');
  myButtons('hMic', 'hCam', here && !S.mic);
  show($('hLost'), S.micLost || S.camLost); text($('hLost'), lostText());
  show($('nudge'), here && !S.mic && !S.micLost); text($('nudge'), 'Your guest can’t hear you. Your microphone is off.');
  const l = guestLink(); if ($('link').value !== l) $('link').value = l;
}
/** With a face and no share, the picture is the main thing on the panel. The order on the page follows, for the Tab key. */
function faceFirst(on) {
  if ($('host').classList.contains('face-first') === on) return;
  $('host').classList.toggle('face-first', on);
  const held = $('show').contains(document.activeElement) && document.activeElement;
  $('call')[on ? 'after' : 'before']($('show'));        // moving the videos instead would interrupt them
  if (held) held.focus({ preventScroll: true });
}
let sharing = false; // a share request is open
let setAside = false;  // another device has the call, so nothing can be turned on here
async function startShare() {
  if (sharing || !room) return;
  const mine = room; sharing = true; $('share').disabled = true;
  // Out of full screen first. Otherwise it would cover the question about which screen, and then be what the guest sees.
  if (isFull()) await leaveFull();
  let r;
  try { r = await mine.startShare(me.settings.preset); } catch (e) { console.error(e); r = { ok: false, reason: 'error' }; }
  sharing = false; $('share').disabled = setAside;
  if (room !== mine) return;
  if (r && !r.ok) toast({ cancelled: 'Nothing was shared.', denied: 'Sharing was blocked. Check that this browser is allowed to share your screen.', missing: 'No screen was found to share.', busy: 'The screen is in use by another app. Close it and try again.' }[r.reason] || 'Sharing could not start. Try again.');
  render(); // warnings about sound come from the room's state
  if (S.sharing && !inCallLayout() && !document.activeElement?.offsetParent) $('share').focus({ preventScroll: true });   // the button that was pressed is gone
}
$('tryFull').onclick = () => room?.tryFullQuality();
$('share').onclick = () => {
  if (S.sharing) return room?.stopShare();
  if (!me.settings.tipsSeen) return $('tips').showModal();
  startShare();
};
$('tipsBtn').onclick = () => $('tips').showModal();
$('tipsGo').onclick = () => { me.settings.tipsSeen = true; keep(); $('tips').close(); startShare(); };
$('tipsClose').onclick = () => $('tips').close();
for (const r of document.querySelectorAll('[name=preset]')) r.onchange = () => { me.settings.preset = r.value; keep(); room?.setPreset(r.value); };
$('hMic').onclick = () => device('mic', !S.mic, $('hMic'));
$('hCam').onclick = () => device('cam', !S.cam, $('hCam'));
$('hStatsBtn').onclick = async () => {
  hostStatsOpen = !hostStatsOpen; show($('hStats'), hostStatsOpen); $('hStatsBtn').setAttribute('aria-expanded', hostStatsOpen);
  if (hostStatsOpen && room) drawStats($('hStats').querySelector('dl'), await readStats(room).catch(() => ({})));
};
$('dStats').onclick = () => {
  setDevices(false);
  if (inCallLayout()) { if (!guestStatsOpen) $('guestStatsBtn').click(); return; }
  if (!hostStatsOpen) $('hStatsBtn').click();
  $('hStats').scrollIntoView({ block: 'nearest' }); $('hStatsBtn').focus({ preventScroll: true });
};
$('copy').onclick = () => copyText(guestLink(), $('link'), 'Link copied.');
for (const [k, who] of [['guestStatsCopy', 'guest'], ['hStatsCopy', 'host']]) $(k).onclick = () => copyText(detailsText(who, room.getLog()), null, 'Details copied. Numbers only, no names or links.');
$('edgeCopy').onclick = () => copyText(pageAddress, $('edgeAddress'), 'Address copied. Paste it into Edge.');
$('setupCopy').onclick = () => copyText(pageAddress, $('setupAddress'), 'Address copied. Paste it into Edge.');
for (const i of document.querySelectorAll('.address')) i.onfocus = () => i.select();
function askNewLink() { $('confirmNew').showModal(); }
$('hRetry').onclick = () => S.error === 'duplicate-host' ? takeOver() : S.error === 'stranger' ? askNewLink() : retry();
$('newLink').onclick = askNewLink;
$('newNo').onclick = () => $('confirmNew').close();
$('newYes').onclick = async () => {
  $('confirmNew').close(); const problem = keepSecret(core.newHostSecret());
  await restartHost({ reason: 'newlink' }); problem ? toast(problem, 30000) : toast('Your new link is ready to send.');
};
// The code holds Ryan's secret, so it is drawn only while it's on show, and never while the screen is being shared.
function drawPhoneBox() {
  const safe = !S.sharing;
  show($('phoneHide'), !safe); show($('phoneShow'), safe); show($('phoneCopy'), safe);
  $('qr').replaceChildren(...(safe ? [qrSvg(myLink(), 'QR code with your own link')] : []));
  show($('phoneLocal'), LOCAL);
}
$('phoneBtn').onclick = () => { drawPhoneBox(); $('phoneBox').showModal(); };
$('phoneClose').onclick = () => $('phoneBox').close();
$('phoneBox').onclose = () => $('qr').replaceChildren();
$('phoneCopy').onclick = () => copyText(myLink(), null, 'Your own link is copied. Keep it to yourself.');
$('rename').onclick = $('cardName').onclick = () => { $('nameInput').value = me.name; $('nameBox').showModal(); $('nameInput').select(); };
$('nameNo').onclick = () => $('nameBox').close();
$('nameForm').onsubmit = e => {
  e.preventDefault(); const n = cleanName($('nameInput').value); if (!n) return $('nameInput').focus();
  $('nameBox').close(); if (n !== me.name) { me.name = n; keep(); if (room) restartHost(); }
};
$('setupAnyway').onclick = () => { show($('setupEdge'), false); show($('setupForm'), true); $('setupName').focus(); };
$('setupPhoneNew').onclick = () => { show($('setupPhone'), false); show($('setupForm'), true); $('setupName').focus(); };
$('setupForm').onsubmit = async e => {
  e.preventDefault(); const n = cleanName($('setupName').value); if (!n) return $('setupName').focus();
  const h = savedSecret();                              // another tab may have made the room meanwhile
  me = { h: goodKey(h) ? h : goodKey(me.h) ? me.h : core.newHostSecret(), name: n, settings: me.settings || {} }; keep();
  parts = await core.linkPartsFrom(me.h); hostPage();
};
async function restartHost(why) {
  const mic = S.mic || S.micLost, cam = S.cam || S.camLost, was = S.sharing;
  closeRoom(why); stopped ||= was; hostBig = false; hostPick = back = null;
  parts = await core.linkPartsFrom(me.h);
  hostPage(true); devices(mic, cam);
}
const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
/** The PC opens its room at once. A phone waits for a tap, and nothing turns on before it. */
function hostPage(now = false) {
  if (phone && now !== true) return card({
    title: 'Ready to call?', body: 'Send your link in a message, then start here.', go: 'Start with camera', act: () => startHost(true),
    alt: 'Start with sound only', other: () => startHost(false), links: true,
  });
  openRoom();
  show($('localNote'), LOCAL); $('localTest').href = `${location.pathname}${MOCK ? '?mock=1' : ''}${guestHash()}&mute=1`;
  applySound(); streams(); wake();
}
function startHost(cam) { hostPage(true); devices(true, cam); }

function render() { if (joined) { inCallLayout() ? renderCall() : renderPanel(); renderDevices(); listen(); } }

// ---------- begin ----------
const guestKnock = () => ({ go: 'Join with camera', act: () => join(true), alt: 'Join with sound only', other: () => join(false) });
async function begin() {
  const broken = role === 'guest' ? !goodKey(hashKey) || !goodKey(hashPin) : ownLink && !goodKey(hash.get('h'));
  if (broken) {
    if (MOCK) (await import('./mock-room.js')).mountSwitcher(role);
    return card({ title: 'This link isn’t complete', body: 'Part of it may have been lost on the way. Open it again from the message it came in, or ask for a new one.' });
  }
  try { core = await (MOCK ? import('./mock-room.js') : import('./room.js')); }
  catch (e) { console.error(e); return card({ title: 'The page didn’t load', body: 'Check that this device is online, then try again.', go: 'Try again', act: () => location.reload() }); }
  if (MOCK) core.mountSwitcher(role);
  if (!window.RTCPeerConnection || !window.crypto?.subtle) return card({ title: 'This browser can’t show the call', body: 'Update your browser, or open the link in a different one.' });
  for (const id of ['edgeAddress', 'setupAddress']) $(id).value = pageAddress;
  pollStats();
  phone = role === 'host' && (!canShare() || (MOCK && query.get('phone') === '1'));
  if (role === 'guest') {
    document.title = hostName ? `Call with ${hostName}` : 'Front Row';
    const saved = load(STORE), own = goodKey(saved.h) && await core.roomKeyFrom(saved.h) === hashKey;
    // On the PC that is sharing, its own sound would be captured again, so begin silent.
    const quiet = hash.get('mute') === '1' || own;
    if (quiet) sound.game.muted = sound.voice.muted = true;
    applySound();
    if (own && hash.get('mute') !== '1') return card({
      title: 'This is your own link', body: 'It’s the one you send to other people. To make a call, open your side.',
      go: 'Open my side', act: () => location.assign(pageAddress + location.search), alt: 'Join as a guest, sound off', other: () => join(false),
    });
    return card({ title: hostName ? `Call with ${hostName}` : 'Join the call', ...guestKnock(), fine: 'Your browser will ask to use your camera and microphone. If you say no, you can still watch and listen.' });
  }
  if (ownLink) {
    const h = hash.get('h');
    if (me.h === h) return openHost();                   // this device's own link already
    // Someone else's "own link" would quietly make this device answer their calls, so always ask.
    const has = goodKey(me.h);
    return card({
      title: has ? 'Replace the link on this device?' : 'Set up this device?',
      body: (has ? 'This device already has a Front Row link of its own. ' : 'This link lets this device answer your calls. ') + 'Only go on if you made this code yourself.',
      go: has ? 'Replace it' : 'Set it up', act: () => adopt(h), alt: has ? 'Keep what’s here' : 'Don’t use this link', other: openHost,
    });
  }
  openHost();
}
async function adopt(h) {
  const problem = keepSecret(h, hostName || me.name);
  await openHost(); if (problem) toast(problem, 30000);
}
/** Another tab in this browser saved a different link. Let go of the old one, or it would go on working here. */
function linkReplaced() {
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  endCall({ title: 'Your link changed', body: 'You made or added a new link in another tab, so this tab stopped using the old one.', go: 'Use the new link here', act: useSaved }, { reason: 'newlink' });
  me = {}; parts = { key: '', pin: '' };
}
function useSaved() {
  if (goodKey(load(STORE).h)) { me = load(STORE); return openHost(); }
  card({ title: 'The new link isn’t saved', body: 'This browser couldn’t save it, so it only works in the tab where you made it. Use that tab for your call.', go: 'Check again', act: useSaved });
}
if (role === 'host') watchSecret({ page: window, storeKey: STORE, read: savedSecret, held: () => me.h, gone: linkReplaced });
async function openHost() {
  me.name = cleanName(me.name);
  me.settings = { ...(me.settings || {}) }; if (!PRESETS.includes(me.settings.preset)) delete me.settings.preset; // the core knows the best start for this browser
  if (goodKey(me.h) && me.name) {
    try { stopped = !phone && sessionStorage.getItem(SHARED) === '1'; } catch { /* no reminder then */ }
    parts = await core.linkPartsFrom(me.h);
    return hostPage();
  }
  const fresh = !goodKey(me.h), edgeFirst = fresh && canShare() && !canAudio(), onPhone = fresh && phone;
  $('setupName').value = me.name;
  show($('setupEdge'), edgeFirst); show($('setupPhone'), onPhone); show($('setupForm'), !edgeFirst && !onPhone); view('setup');
  if (!edgeFirst && !onPhone) $('setupName').focus();
}
begin();
