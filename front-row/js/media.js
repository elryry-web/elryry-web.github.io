// Capture, codec choice and sender/receiver tuning. Every browser-specific step fails soft.
import { CONFIG, RUNGS, PRESETS, DEFAULT_PRESET } from './config.js';

export const presetIndex = (p) => PRESETS[Object.hasOwn(PRESETS, p) ? p : DEFAULT_PRESET];
const nav = () => globalThis.navigator;

/**
 * Can this browser put game sound into a screen share?
 * There is no direct test short of opening the picker. suppressLocalAudioPlayback (Chromium 109+) and
 * restrictOwnAudio (141+) are constraints that only make sense for captured audio, and a browser lists them in
 * getSupportedConstraints() only if it knows them. Firefox and Safari (no display audio) list neither.
 * It says the browser can; the person still has to turn on "Also share system audio".
 */
export function canCaptureSystemAudio() {
  try {
    const md = nav().mediaDevices, c = md.getSupportedConstraints();
    return typeof md.getDisplayMedia === 'function' && !!(c.suppressLocalAudioPlayback || c.restrictOwnAudio);
  } catch { return false; }
}

export function isPhone() {
  const n = nav() || {};
  return n.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod|Mobile/i.test(n.userAgent || '') || (/Macintosh/.test(n.userAgent || '') && n.maxTouchPoints > 1);
}
/** Android browsers used to have the function though it always failed, so there it proves nothing. iPhones have it from iOS 27. */
export function canShareScreen() { return typeof nav()?.mediaDevices?.getDisplayMedia === 'function' && !/Android/i.test(nav().userAgent || ''); }
export const isFirefox = () => /Firefox\//.test(nav()?.userAgent || '');
/** Firefox on a computer, which uses the graphics card for H.264 in calls since 154 but picks VP8, on the processor, when left to itself. */
export const askH264 = () => isFirefox() && !isPhone();
/** Firefox sends at most about 10 Mbps, too little for 1440p60. */
export const defaultPreset = () => (isFirefox() ? '1080p60' : DEFAULT_PRESET);

// ---- capture ----
const videoLimits = (r) => ({ width: { max: r.width }, height: { max: r.height }, frameRate: { ideal: r.fps, max: r.fps } });
export function displayOptions(rung) {
  return {
    video: { displaySurface: 'monitor', cursor: 'always', ...videoLimits(rung) },
    audio: { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    monitorTypeSurfaces: 'include', systemAudio: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'include',
  };
}
/** Opens the picker. A browser that chokes on the options gets asked again with none. */
export async function captureScreen(devices, rung) {
  try { return await devices.getDisplayMedia(displayOptions(rung)); }
  catch (e) {
    if (e?.name !== 'TypeError' && e?.name !== 'OverconstrainedError') throw e;
    return devices.getDisplayMedia({ video: true, audio: true });
  }
}
/** Ask the capturer itself for the smaller size. If it won't, the encoder scales instead (see scaleFor). */
export async function limitCapture(track, rung) {
  try { await track.applyConstraints(videoLimits(rung)); } catch {}
}
/** The guest would hear their own voice only if this tab's sound is inside the captured sound. */
export function ownAudioIsOut(video, audio) {
  if (!audio) return true;
  const surface = video.getSettings?.().displaySurface;
  return surface === 'browser' || audio.getSettings?.().restrictOwnAudio === true;
}
export const micConstraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 } } };
/** No aspect ratio, and no software crop where the browser lets us say so: heads stay in. Phones turn the picture by themselves. */
export const camConstraints = (facing = 'user', exact = false, quality = '720p', id = '', only = false) => ({ video: {
  ...camSize(quality), ...(id && !exact ? { deviceId: only ? { exact: id } : { ideal: id } } : { facingMode: exact ? { exact: facing } : { ideal: facing } }),
} });
/** only = that device or none. A mere wish isn't enough: Edge opened another one although the chosen one was there (2026-12-28). */
export const micFrom = (id, only = false) => (id ? { audio: { ...micConstraints.audio, deviceId: only ? { exact: id } : { ideal: id } } } : micConstraints);
/** What the person can choose for their own camera, least first. short = pixels on the short side, so upright counts the same. Phones aren't offered 60 or 1440p. */
export const CAM_SIZES = {
  '720p': { ...CONFIG.camMain, width: 1280, height: 720 },
  '1080p': { short: 1080, width: 1920, height: 1080, fps: 30, bitrate: 4_500_000 },
  '1080p60': { short: 1080, width: 1920, height: 1080, fps: 60, bitrate: 7_000_000 },
  '1440p': { short: 1440, width: 2560, height: 1440, fps: 30, bitrate: 8_000_000 },
};
export const camChoices = () => Object.keys(CAM_SIZES).slice(0, isPhone() ? 2 : 4);
export const defaultCam = () => (isPhone() ? '720p' : '1080p');
/** The largest camera picture worth sending to this device. */
export const camMost = () => (isPhone() ? 1080 : 1440);
/** Everything is `ideal`, so a camera that can't do it gives its nearest. A larger size at a crawl counts as further away than a smaller one at 30. */
const camSize = (quality) => { const z = CAM_SIZES[quality] || CAM_SIZES['720p']; return { width: { ideal: z.width }, height: { ideal: z.height }, frameRate: { ideal: z.fps, max: z.fps }, resizeMode: { ideal: 'none' } }; };
export const shortSide = (track) => { const { width, height } = track?.getSettings?.() || {}; return width && height ? Math.min(width, height) : 0; };
/** Frames a second the camera is set to, or 0 if it doesn't say. In dim light it may really give fewer. */
export const camRate = (track) => Math.round(track?.getSettings?.().frameRate || 0);
const camRange = (track) => { try { const { width, height, frameRate } = track.getCapabilities(); return width?.max && height?.max ? { w: width.max, h: height.max, fps: frameRate?.max || 0 } : null; } catch { return null; } };
/** After opening or resizing: a 4K camera with no 1440p of its own scales down to it, and a size that only runs at a few frames a second gives way. */
export async function settleCam(track, quality) {
  const z = CAM_SIZES[quality], most = camRange(track);
  // Asked for 60, a camera may pick a smaller size that has it. The size matters more.
  if (z.fps > 30 && shortSide(track) < z.short * 0.95 && most && most.w >= z.width && most.h >= z.height) {
    try { await track.applyConstraints({ ...camSize(quality), width: { ideal: z.width, min: z.width }, height: { ideal: z.height, min: z.height } }); } catch {}
  }
  if (shortSide(track) < z.short * 0.95 && most && most.w >= z.width && most.h >= z.height && Math.abs(most.w / most.h - 16 / 9) < 0.02) {
    try { await track.applyConstraints({ ...camSize(quality), resizeMode: 'crop-and-scale' }); } catch {}
  }
  for (const smaller of Object.keys(CAM_SIZES).reverse().filter((k) => CAM_SIZES[k].short < z.short && CAM_SIZES[k].fps <= 30)) {
    const { frameRate } = track.getSettings?.() || {};
    if (!(frameRate > 0 && frameRate < 20)) break;
    try { await track.applyConstraints(camSize(smaller)); } catch { break; }
  }
}
/** Change the size or rate of a camera that is running. -> false if only opening it again could give more. */
export async function resizeCam(track, quality) {
  try { await track.applyConstraints(camSize(quality)); } catch {}
  await settleCam(track, quality);
  const got = shortSide(track), most = camRange(track), enough = CAM_SIZES[quality].fps * 0.75;
  if (enough > 30 && camRate(track) < enough && !(most?.fps && most.fps < enough)) return false;
  return got >= CAM_SIZES[quality].short * 0.95 || !!most && got >= Math.min(most.w, most.h) * 0.95;
}
/**
 * Sender settings for the camera. most = the largest short side worth sending. The rate follows the size that is really there.
 * ask = true: H.264 even if the browser doesn't say it has hardware for it (askH264). false: that went badly, back to the browser's own choice.
 * hold = keep the size and drop frames instead. Firefox needs it: told to keep the rate, it sends 1080p as 720p with time and room to spare (162, measured 2026-12-28).
 * beside = what it gets beside a share: { tight, short } from CamShare in rate.js. The full rate stays allowed; the browser hands out what there is by priority.
 */
export function camTuning(track, beside = null, quality = '720p', most = 1440, encode = null, ask = null, hold = false) {
  const real = shortSide(track), rate = camRate(track), fps = rate && rate < 45 ? 30 : CAM_SIZES[quality].fps, limit = Math.min(CAM_SIZES[quality].short, most, real || Infinity);
  const p = Object.values(CAM_SIZES).reverse().find((z) => z.short <= limit && z.fps <= fps) || CAM_SIZES['720p'];
  // The graphics card does H.264, which leaves the processor to the game. With no hardware the browser's own choice stands.
  const hw = encode?.h264?.[Math.max(720, p.short) + 'p60'];
  // Chromium encodes anything under 360 lines in software, so 360 is worth holding. Beside a share we pick the size, or the browser would change it at every bump.
  const short = Math.min(p.short, beside?.short || Infinity);
  return { maxBitrate: p.bitrate, maxFramerate: p.fps, scaleResolutionDownBy: real ? Math.max(1, real / short) : 1, degradationPreference: beside || hold ? 'maintain-resolution' : 'maintain-framerate', priority: beside?.tight ? 'very-low' : 'high',
    ...(ask === false ? { plan: null } : hw?.s && hw.e || ask ? { plan: { codec: 'h264', fmtp: hw?.f || '' } } : {}) };
}
/** Start rate for a connection that carries a camera and no screen. Below the full rate, so a weak line isn't flooded at once: the voice shares it. */
export const camStartKbps = (quality) => Math.min(3000, Math.max(2000, CAM_SIZES[quality].bitrate * 0.0006));
/** Everything plugged in: [{ kind, id, label }]. Names are empty until the person has allowed a device. */
export async function listDevices(devices = nav().mediaDevices) {
  try { return (await devices.enumerateDevices()).filter((d) => d.deviceId && !['default', 'communications'].includes(d.deviceId)).map((d) => ({ kind: d.kind, id: d.deviceId, label: d.label })); }
  catch { return []; }
}
export function deviceReason(e) {
  switch (e?.name) {
    case 'NotAllowedError': case 'SecurityError': return 'denied';
    case 'NotFoundError': case 'OverconstrainedError': return 'missing';
    case 'NotReadableError': case 'AbortError': return 'busy';
    default: return 'error';
  }
}
export function shareReason(e) {
  // Chromium words an operating-system refusal as "Permission denied by system"; closing the picker has no "system".
  if (e?.name === 'NotAllowedError') return /system/i.test(e.message || '') ? 'denied' : 'cancelled';
  if (e?.name === 'AbortError') return 'cancelled';
  return e?.name === 'NotFoundError' ? 'missing' : e?.name === 'NotReadableError' ? 'busy' : 'error';
}

// ---- what can this device do ----
export const CODECS = ['av1', 'h265', 'h264', 'vp9', 'vp8'];
export const codecName = (mime) => String(mime || '').split('/').pop().toLowerCase();
/** Better H.264 variants first: packetization-mode 1, then High, Main, Baseline. */
export function h264Rank(fmtp = '') {
  const profile = /profile-level-id=([0-9a-f]{2})/i.exec(fmtp)?.[1].toLowerCase();
  return (/packetization-mode=1/.test(fmtp) ? 10 : 0) + ({ 64: 3, '4d': 2, 42: 1 }[profile] || 0);
}
const wait = (p, ms, other) => Promise.race([p, new Promise((r) => setTimeout(r, ms, other))]);

/**
 * { h264: { '1440p60': { s, m, e, f }, ... }, ... }  s supported, m smooth, e power efficient (= hardware), f fmtp line.
 * way is 'encode' or 'decode'. Codecs the browser doesn't list for WebRTC are left out.
 */
export async function probe(way) {
  const out = {};
  const api = way === 'encode' ? globalThis.RTCRtpSender : globalThis.RTCRtpReceiver;
  const mc = nav()?.mediaCapabilities;
  const info = way === 'encode' ? 'encodingInfo' : 'decodingInfo';
  let list = [];
  try { list = api.getCapabilities('video').codecs; } catch {}
  await wait(Promise.all(CODECS.map(async (name) => {
    const mine = list.filter((c) => codecName(c.mimeType) === name);
    if (!mine.length) return;
    let lines = [...new Set(mine.map((c) => c.sdpFmtpLine || ''))];
    if (name === 'h264') lines.sort((a, b) => h264Rank(b) - h264Rank(a));
    lines = [...new Set([...lines.slice(0, 3), ''])];
    const rungs = {};
    await Promise.all(RUNGS.map(async (r) => {
      let best = null;
      for (const f of lines) {
        const video = { contentType: mine[0].mimeType + (f ? ';' + f : ''), width: r.width, height: r.height, framerate: r.fps, bitrate: r.bitrate };
        let a = null;
        try { a = await mc[info]({ type: 'webrtc', video }); } catch {}
        const v = a && { s: !!a.supported, m: !!a.smooth, e: !!a.powerEfficient, f };
        if (v && (!best || v.s + v.m + v.e > best.s + best.m + best.e)) best = v;
        if (best?.s && best.m && best.e) break;
      }
      // "Not smooth" from a software codec is a guess from past playback and can change from one moment to the next. Ask twice.
      if (best?.s && !best.m && !best.e) {
        await new Promise((r) => setTimeout(r, 300));
        const f = best.f;
        try {
          const a = await mc[info]({ type: 'webrtc', video: { contentType: mine[0].mimeType + (f ? ';' + f : ''), width: r.width, height: r.height, framerate: r.fps, bitrate: r.bitrate } });
          if (a.supported && (a.smooth || a.powerEfficient)) best = { s: true, m: !!a.smooth, e: !!a.powerEfficient, f };
        } catch {}
      }
      // Firefox before 153 has no 'webrtc' type. Its answer for files comes from the same H.264 decoders.
      if (!best && name === 'h264' && way === 'decode') {
        try {
          const a = await mc[info]({ type: 'file', video: { contentType: 'video/mp4; codecs="avc1.42E034"', width: r.width, height: r.height, framerate: r.fps, bitrate: r.bitrate } });
          best = { s: true, m: !!a.smooth, e: false, f: '' };
        } catch {}
      }
      // Nothing can tell us: trust it with 1080p and below, never call it hardware.
      rungs[r.id] = best || { s: true, m: r.height <= 1080, e: false, f: '' };
    }));
    out[name] = rungs;
  })), 4000);
  return out;
}

/** The guest's report. Small touch screens don't get more pixels than they can show. */
export async function guestCaps() {
  const decode = await probe('decode');
  let first = 0;
  try {
    if (matchMedia('(pointer: coarse)').matches) {
      const d = devicePixelRatio || 1, a = screen.width * d, b = screen.height * d;
      const fit = Math.min(Math.min(a, b), Math.max(a, b) * 9 / 16);          // height of a 16:9 picture held sideways
      first = largestRungFor(fit);
    }
  } catch {}
  return { decode, first };
}
/** Smallest 60 fps size that still covers the screen (10% short is fine). */
export function largestRungFor(height) {
  for (let i = 3; i >= 0; i--) if (RUNGS[i].height >= height * 0.9) return i;
  return 0;
}

/**
 * Pick codec and size. AV1 and HEVC only when hardware does it on both sides; otherwise H.264 if both keep up;
 * otherwise the next size down. from = index in RUNGS of the largest size allowed.
 * Hardware counts as keeping up even when the browser says "not smooth", which is only its guess from past playback.
 * trust = from this index on, don't believe the guest's "not smooth" for H.264: it is being tried out, with a step down as the net.
 */
export function choosePlan({ encode = {}, decode = {}, from = 1, trust = Infinity }) {
  const has = (x, k) => !!(x?.[k] || (k === 'm' && x?.e));
  const both = (c, id, k) => has(encode[c]?.[id], k) && has(decode[c]?.[id], k);
  const last = RUNGS.length - 1;
  const plan = (codec, i) => ({ codec, index: i, rung: RUNGS[i], fmtp: encode[codec]?.[RUNGS[i].id]?.f || '' });
  for (let i = Math.min(Math.max(from, 0), last); i <= last; i++) {
    const { id } = RUNGS[i];
    for (const c of ['av1', 'h265']) if (both(c, id, 's') && both(c, id, 'm') && both(c, id, 'e')) return plan(c, i);
    if (both('h264', id, 's') && (both('h264', id, 'm') || (i >= trust && has(encode.h264[id], 'm')))) return plan('h264', i);
    if (!encode.h264 || !decode.h264) for (const c of ['vp9', 'vp8']) if (both(c, id, 's') && both(c, id, 'm')) return plan(c, i);
  }
  return plan(['h264', 'vp8', 'vp9'].find((c) => encode[c] && decode[c]) || 'h264', last);
}

// ---- tuning ----
function rankCodecs(codecs, plan) {
  const profile = (f) => /profile-level-id=([0-9a-f]{4})/i.exec(f || '')?.[1].toLowerCase();
  const want = profile(plan.fmtp);
  const score = (c) => {
    const name = codecName(c.mimeType);
    let s = name === plan.codec ? 1000 : { h264: 400, vp8: 300, vp9: 200, av1: 100, h265: 50 }[name] || 0;
    if (name === 'h264') s += h264Rank(c.sdpFmtpLine) + (want && profile(c.sdpFmtpLine) === want && /packetization-mode=1/.test(c.sdpFmtpLine) ? 20 : 0);
    return s;
  };
  return [...codecs].sort((a, b) => score(b) - score(a));     // stable, so rtx/red/fec keep their order at the end
}
/** Offer every codec, best first. Works in all three engines; before the offer only. */
export function preferCodecs(transceiver, plan) {
  try { transceiver.setCodecPreferences(rankCodecs(RTCRtpReceiver.getCapabilities('video').codecs, plan)); }
  catch {
    try { transceiver.setCodecPreferences(rankCodecs(RTCRtpSender.getCapabilities('video').codecs, plan)); } catch {}
  }
}
/** Never above 1, so never upscaled. */
export function scaleFor(track, rung) {
  const { width, height } = track?.getSettings?.() || {};
  return width && height ? Math.max(1, width / rung.width, height / rung.height) : 1;
}
/**
 * want: { maxBitrate, maxFramerate?, scaleResolutionDownBy?, plan?, degradationPreference? }
 * encodings[].codec (Chromium 119+, Firefox 142+) switches codec without renegotiating; elsewhere the offer's order stands.
 * Tries everything, then drops the optional parts.
 */
export async function tuneSender(sender, want) {
  const { plan, degradationPreference, ...enc } = want;
  const attempt = async (level) => {
    const p = sender.getParameters();
    if (!p.encodings?.length) return false;                    // not negotiated yet
    Object.assign(p.encodings[0], enc);
    if (level < 2 && degradationPreference) p.degradationPreference = degradationPreference;
    if (level < 1 && plan === null) delete p.encodings[0].codec;
    if (level < 1 && plan) {
      const c = rankCodecs(p.codecs?.length ? p.codecs : RTCRtpSender.getCapabilities('video').codecs, plan)[0];
      if (c && codecName(c.mimeType) === plan.codec) {
        p.encodings[0].codec = { mimeType: c.mimeType, clockRate: c.clockRate, ...(c.sdpFmtpLine ? { sdpFmtpLine: c.sdpFmtpLine } : {}) };
      } else delete p.encodings[0].codec;
    }
    await sender.setParameters(p);
    return true;
  };
  for (let level = 0; level < 3; level++) { try { return await attempt(level); } catch {} }
  return false;
}
/** 0 = as little buffering as the network allows. playoutDelayHint is the older Chromium name, in seconds. */
export function lowDelay(receiver) {
  try { if ('jitterBufferTarget' in receiver) { receiver.jitterBufferTarget = 0; return; } } catch {}
  try { if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = 0; } catch {}
}
/** Ask for real capture times in the video packets, where the browser lets us (used to measure delay). */
export function askCaptureTime(transceiver) {
  try {
    const ext = transceiver.getHeaderExtensionsToNegotiate();
    const e = ext.find((x) => /abs-capture-time/.test(x.uri));
    if (e && e.direction === 'stopped') { e.direction = 'sendrecv'; transceiver.setHeaderExtensionsToNegotiate(ext); }
  } catch {}
}

// ---- SDP ----
/** Add fmtp parameters to every payload of the named codecs. Existing values win. */
export function addFmtp(sdp, codecs, params) {
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  return sdp.split(/(?=^m=)/m).map((sec) => {
    const lines = sec.split(/\r?\n/);
    for (const m of sec.matchAll(/^a=rtpmap:(\d+) ([^/\s]+)\//gm)) {
      if (!codecs.includes(m[2].toLowerCase())) continue;
      const at = lines.findIndex((l) => l.startsWith(`a=fmtp:${m[1]} `));
      const old = at < 0 ? '' : lines[at].slice(`a=fmtp:${m[1]} `.length);
      const have = new Set(old.split(';').map((x) => x.trim().split('=')[0]));
      const add = Object.entries(params).filter(([k]) => !have.has(k)).map(([k, v]) => `${k}=${v}`);
      if (!add.length) continue;
      const line = `a=fmtp:${m[1]} ` + [old, ...add].filter(Boolean).join(';');
      if (at < 0) lines.splice(lines.findIndex((l) => l.startsWith(`a=rtpmap:${m[1]} `)) + 1, 0, line);
      else lines[at] = line;
    }
    return lines.join(eol);
  }).join('');
}
// Both edits go on every section, not just the screen's: sections share payload numbers in one bundle, and
// Chromium is moving to reject the same number with different parameters.
/** Guest, own answer: decode Opus in stereo (Chromium plays mono unless its own description says stereo). */
export const tuneOwnAnswer = (sdp) => addFmtp(sdp, ['opus'], { stereo: 1 });
const raise = (sdp) => (askH264() ? sdp.replace(/(profile-level-id=[0-9a-f]{4})1f/gi, '$133') : sdp);      // H.264 level 5.1 instead of 3.1, which stands for 720p. Firefox goes by it.
/** Host, received answer: Chromium reads send settings from here. Without a start rate it opens at 300 kbps, blurry. */
export const tuneTheirAnswer = (sdp, startKbps) => addFmtp(
  addFmtp(raise(sdp), ['opus'], { stereo: 1, maxaveragebitrate: CONFIG.screenAudioBitrate }),
  CODECS, { 'x-google-start-bitrate': Math.round(startKbps) });
/** Guest, received offer: the same for the guest's camera. Without it a face opened at 180p and took up to 34 s to
 * reach 720p; with it, 540p and about 10 s (Chromium 156, 2026-12-25). */
export const tuneTheirOffer = (sdp, startKbps = 2000) => addFmtp(raise(sdp), CODECS, { 'x-google-start-bitrate': Math.round(startKbps) });
/** The same description with another start rate. The same number again would do nothing, so then it is one more. */
export const withStart = (sdp, kbps) => sdp.replace(/x-google-start-bitrate=(\d+)/g, (_, was) => `x-google-start-bitrate=${Math.round(kbps) + (Math.round(kbps) === +was)}`);
export const startKbps = (rung) => Math.min(rung.bitrate * 0.6, 10_000_000) / 1000;

/** Set a description, edited if the browser allows it, untouched if not. */
export async function setTuned(pc, where, desc, edit) {
  const type = desc.type;
  let sdp = desc.sdp;
  try { sdp = edit(desc.sdp); } catch {}
  if (sdp !== desc.sdp) try { return await pc[where]({ type, sdp }); } catch {}
  return pc[where]({ type, sdp: desc.sdp });
}
