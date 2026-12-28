// Numbers for the stats panel. Each side measures its half; merge() puts them together.
import { codecName } from './media.js';

export const EMPTY = Object.freeze({
  width: null, height: null, fps: null, mbps: null, codec: null, encoder: null, hardware: null, limitedBy: null, rttMs: null,
  jitterBufferMs: null, encodeMs: null, decodeMs: null, delayMs: null, delayKind: 'estimate', packetLossPct: null, path: null,
  availableMbps: null, targetMbps: null, capturedFps: null, soundBufferMs: null,
});
const NAMES = { av1: 'AV1', h265: 'HEVC', h264: 'H.264', vp9: 'VP9', vp8: 'VP8' };
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const round = (x, d = 1) => (num(x) === null ? null : Math.round(x * 10 ** d) / 10 ** d);
/** Change since last time, or null on the first look or after a counter restarted. */
const diff = (now, was, k) => (num(now?.[k]) !== null && num(was?.[k]) !== null && now[k] >= was[k] ? now[k] - was[k] : null);
const per = (a, b, scale = 1) => (a === null || !b ? null : (a / b) * scale);

/** One reader per consumer: rates are worked out between its own calls. */
export class Sampler {
  constructor(role) { this.role = role; this.pc = null; this.was = null; }

  /** pc: the media connection. screen: its screen video transceiver. sound: the one for its sound, if wanted. */
  async read(pc, screen, sound = null) {
    if (!pc || !screen) return null;
    if (pc !== this.pc) { this.pc = pc; this.was = this.wasSound = this.wasMade = null; }
    const all = [...(await pc.getStats()).values()];
    const byId = new Map(all.map((s) => [s.id, s]));
    const type = this.role === 'host' ? 'outbound-rtp' : 'inbound-rtp';
    const track = this.role === 'host' ? screen.sender.track : screen.receiver.track;
    const mine = all.filter((s) => s.type === type && (s.kind || s.mediaType) === 'video');
    let rtp = mine.find((s) => s.mid != null && s.mid === screen.mid) || mine.find((s) => track && s.trackIdentifier === track.id);
    if (!rtp) {                                                   // engines that report neither
      const own = [...(await (this.role === 'host' ? screen.sender : screen.receiver).getStats()).values()];
      rtp = own.find((s) => s.type === type);
    }
    const pair = byId.get(all.find((s) => s.type === 'transport' && s.selectedCandidatePairId)?.selectedCandidatePairId)
      || all.find((s) => s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded')));
    const ends = pair && [byId.get(pair.localCandidateId), byId.get(pair.remoteCandidateId)];
    const was = this.was;
    this.was = rtp || null;
    const secs = per(diff(rtp, was, 'timestamp'), 1000);
    const codec = NAMES[codecName(byId.get(rtp?.codecId)?.mimeType)] || null;
    const half = {
      width: num(rtp?.frameWidth), height: num(rtp?.frameHeight), codec,
      rttMs: pair && num(pair.currentRoundTripTime) !== null ? round(pair.currentRoundTripTime * 1000) : null,
      path: !ends || !ends[0] ? null : ends.some((c) => c?.candidateType === 'relay') ? 'relay' : 'direct',
    };
    const frames = diff(rtp, was, this.role === 'host' ? 'framesEncoded' : 'framesDecoded');
    // A rate over the interval; the browser's own figure only on the first read.
    half.fps = round(per(frames, secs) ?? num(rtp?.framesPerSecond));
    half.mbps = round(per(diff(rtp, was, this.role === 'host' ? 'bytesSent' : 'bytesReceived'), secs, 8e-6), 2);
    if (this.role === 'host') {
      half.targetMbps = round(per(num(rtp?.targetBitrate), 1e6), 2);
      half.availableMbps = round(per(num(pair?.availableOutgoingBitrate), 1e6), 2);
      const made = byId.get(rtp?.mediaSourceId) || null;             // what the capture itself delivered, before the encoder
      half.capturedFps = round(per(diff(made, this.wasMade, 'frames'), per(diff(made, this.wasMade, 'timestamp'), 1000)) ?? num(made?.framesPerSecond));
      this.wasMade = made;
      half.encodeMs = round(per(diff(rtp, was, 'totalEncodeTime'), frames, 1000));
      half.sendMs = round(per(diff(rtp, was, 'totalPacketSendDelay'), diff(rtp, was, 'packetsSent'), 1000));
      half.encoder = rtp?.encoderImplementation || null;
      half.hardware = typeof rtp?.powerEfficientEncoder === 'boolean' ? rtp.powerEfficientEncoder : null;
      half.limitedBy = rtp?.qualityLimitationReason && rtp.qualityLimitationReason !== 'none' ? rtp.qualityLimitationReason : null;
      const back = all.find((s) => s.type === 'remote-inbound-rtp' && s.id === rtp?.remoteId);
      if (half.rttMs === null && num(back?.roundTripTime) !== null) half.rttMs = round(back.roundTripTime * 1000);
    } else {
      half.decodeMs = round(per(diff(rtp, was, 'totalDecodeTime'), frames, 1000));
      half.jitterBufferMs = round(per(diff(rtp, was, 'jitterBufferDelay'), diff(rtp, was, 'jitterBufferEmittedCount'), 1000));
      const heard = sound && all.find((s) => s.type === type && s.mid != null && s.mid === sound.mid);
      if (heard) { half.soundBufferMs = round(per(diff(heard, this.wasSound, 'jitterBufferDelay'), diff(heard, this.wasSound, 'jitterBufferEmittedCount'), 1000)); this.wasSound = heard; }
      const lost = diff(rtp, was, 'packetsLost'), got = diff(rtp, was, 'packetsReceived');
      half.packetLossPct = got === null ? null : round(per(lost ?? 0, (lost ?? 0) + got, 100) ?? 0, 2);
      const dropped = diff(rtp, was, 'framesDropped'), came = diff(rtp, was, 'framesReceived');
      half.droppedPct = round(per(dropped, came, 100));
    }
    return half;
  }
}

/**
 * Measured delay on the guest: from the moment the host's browser captured a frame to the moment this browser
 * expects to show it. captureTime is a real timestamp from the host, moved onto this clock by the browser
 * (RTCP reports, or capture times carried in the packets). It leaves out the game's own delay and the monitor's.
 * Looks for whichever <video> the page is showing the screen in; the room does not own that element.
 */
export function measureDelay(stream) {
  return new Promise((res) => {
    let el = null;
    try { el = [...document.querySelectorAll('video')].find((v) => v.srcObject === stream && !v.paused); } catch {}
    if (!el || typeof el.requestVideoFrameCallback !== 'function') return res(null);
    const seen = [];
    let over = false;
    const end = () => { if (over) return; over = true; clearTimeout(timer); seen.sort((a, b) => a - b); res(seen.length ? round(seen[seen.length >> 1]) : null); };
    const timer = setTimeout(end, 400);
    const frame = (_, m) => {
      if (over) return;
      const d = m.expectedDisplayTime - m.captureTime;
      if (d > 0 && d < 10000) seen.push(d);
      if (seen.length >= 5 || !(d > 0)) return end();
      el.requestVideoFrameCallback(frame);
    };
    el.requestVideoFrameCallback(frame);
  });
}

/** Sum of the known parts, plus half a frame waiting for capture and half a frame waiting for the screen. */
export function estimateDelay(host, guest) {
  if (num(guest?.jitterBufferMs) === null || num(guest?.rttMs ?? host?.rttMs) === null) return null;
  const frame = 1000 / (guest.fps || 60);
  return round(frame + (host?.encodeMs || 0) + (host?.sendMs || 0) + (guest.rttMs ?? host.rttMs) / 2 + guest.jitterBufferMs + (guest.decodeMs || 0));
}

/** The full panel. What arrived beats what was sent; how it was made comes from the host. */
export function merge(host, guest) {
  const pick = (k, a, b) => a?.[k] ?? b?.[k] ?? null;
  const out = { ...EMPTY };
  for (const k of ['width', 'height', 'fps', 'mbps', 'rttMs', 'codec', 'path']) out[k] = pick(k, guest, host);
  if (guest?.path === 'relay' || host?.path === 'relay') out.path = 'relay';      // one end may not recognise the other's relay
  for (const k of ['jitterBufferMs', 'soundBufferMs', 'decodeMs', 'packetLossPct']) out[k] = guest?.[k] ?? null;
  for (const k of ['encoder', 'hardware', 'limitedBy', 'encodeMs', 'availableMbps', 'targetMbps', 'capturedFps']) out[k] = host?.[k] ?? null;
  if (num(guest?.delayMs) !== null) { out.delayMs = guest.delayMs; out.delayKind = guest.delayKind === 'measured' ? 'measured' : 'estimate'; }
  else out.delayMs = estimateDelay(host, guest);
  return out;
}

/** Only known fields with plain values survive the trip from the other side. */
export function cleanHalf(h) {
  if (!h || typeof h !== 'object') return null;
  const out = {};
  for (const k of [...Object.keys(EMPTY), 'sendMs', 'droppedPct', 'hidden']) {
    const v = h[k];
    if (num(v) !== null || typeof v === 'boolean' || v === null) out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 60);
  }
  return out;
}

/** Is the guest's device falling behind? Its tab must be visible for the numbers to mean anything. */
export function struggling(guest, sentFps) {
  if (!guest || guest.hidden || !(sentFps > 10)) return false;
  if (guest.droppedPct > 25) return true;
  return guest.decodeMs > 0 && guest.decodeMs > 1200 / sentFps && guest.fps < sentFps * 0.75;
}

/** What this side sends, for sharing out the line: { availableMbps, rttMs, lossPct, screen, cam }. Each of the two: { sent, target, held, short, fps }, or null while it is off. */
export class RateReader {
  constructor() { this.pc = null; this.was = {}; }
  async read(pc, tx) {
    if (pc !== this.pc) { this.pc = pc; this.was = {}; }
    const all = [...(await pc.getStats()).values()], byId = new Map(all.map((s) => [s.id, s]));
    const pair = byId.get(all.find((s) => s.type === 'transport' && s.selectedCandidatePairId)?.selectedCandidatePairId) || all.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
    const lost = all.filter((s) => s.type === 'remote-inbound-rtp' && s.kind === 'video').map((s) => num(s.fractionLost) || 0);
    const one = (t) => {
      const r = t.sender.track && all.find((s) => s.type === 'outbound-rtp' && s.mid != null && s.mid === t.mid), was = this.was[t.mid];
      this.was[t.mid] = r;
      const secs = per(diff(r, was, 'timestamp'), 1000), sent = per(diff(r, was, 'bytesSent'), secs, 8e-6);
      if (!r || sent === null) return null;
      return { sent: round(sent, 2), target: round(per(num(r.targetBitrate), 1e6), 2), held: r.qualityLimitationReason === 'bandwidth', short: r.frameWidth && r.frameHeight ? Math.min(r.frameWidth, r.frameHeight) : null, fps: round(per(diff(r, was, 'framesEncoded'), secs), 0),
        qp: round(per(diff(r, was, 'qpSum'), diff(r, was, 'framesEncoded')), 0), h264: codecName(byId.get(r.codecId)?.mimeType) === 'h264' };
    };
    return { availableMbps: round(per(num(pair?.availableOutgoingBitrate), 1e6), 2), rttMs: num(pair?.currentRoundTripTime) === null ? null : round(pair.currentRoundTripTime * 1000, 0), lossPct: lost.length ? round(Math.max(...lost) * 100, 1) : 0, cam: one(tx[1]), screen: one(tx[2]) };
  }
}

/** The last minute as text to paste somewhere. Numbers and codec names only: no names, links, keys or addresses. rows: [{ ago, mine, share, peerMbps }] */
export function detailsText(role, rows) {
  const v = (x) => (num(x) !== null ? String(x) : typeof x === 'boolean' ? (x ? 'yes' : 'no') : '-'), last = rows.at(-1)?.share || {}, word = (x) => String(x ?? '-').replace(/[^\w .()/+-]/g, '').slice(0, 40);
  const pic = (x) => (x ? `${v(x.short)}p ${v(x.fps)}fps ${v(x.sent)}/${v(x.target)}${x.held ? ' held' : ''}` : 'off');
  return [`Front Row details, ${role}, last ${rows.at(0)?.ago ?? 0} s`, `Codec ${word(last.codec)}, encoder ${word(last.encoder)}, hardware ${v(last.hardware)}, path ${word(last.path)}`,
    'seconds ago | room to send, Mbps | screen sent/target | camera sent/target | round trip ms | loss % | fps captured > shown | picture, sound buffer ms | delay ms | encode, decode ms | their room to send, Mbps',
    ...rows.map(({ ago, mine: m, share, peerMbps }) => { const s = share || {}; return [ago, v(m.availableMbps), pic(m.screen), pic(m.cam), v(m.rttMs), v(m.lossPct), `${v(s.capturedFps)} > ${v(s.fps)}`, `${v(s.jitterBufferMs)}, ${v(s.soundBufferMs)}`, v(s.delayMs), `${v(s.encodeMs)}, ${v(s.decodeMs)}`, v(peerMbps)].join(' | '); })].join('\n');
}
