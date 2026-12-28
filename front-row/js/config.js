// Settings for the whole call. No secrets belong here.
/** Finds a direct path. Carries no media. */
export const STUN = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
];
export const CONFIG = {
  // A list, or a function that returns one or a promise of it. A function is asked again for every new connection and ICE
  // restart, so short-lived credentials fit. For the relay, the page sets this to relayServers(r) from relay.js.
  iceServers: STUN,
  // Address of the Cloudflare Worker in relay/worker.js, like 'https://name.account.workers.dev'. Empty = no relay. Not a secret.
  relayUrl: '',
  // Milliseconds. createRoom({ timing }) can override these (used by the tests).
  timing: {
    tick: 2000,            // heartbeat, stats exchange
    dead: 12000,           // nothing heard for this long = the other side is gone
    stale: 8000,           // quieter than this = check before telling someone else "busy"
    probe: 3000,           // how long that check waits
    handshake: 10000,
    dial: 26000,           // give up on one dial attempt. Longer than its parts: relay 3 s, broker 10 s, connecting 12 s
    redial: 3000,
    redialBusy: 2000,      // the next person should get in as soon as the first leaves
    listenRetry: 3000,
    join: 20000,           // a proven guest has this long to ask to come in
    rejoin: 30000,         // stay on "reconnecting" this long, then "waiting"
    mediaConnect: 20000,
    blip: 3000,            // ignore media hiccups shorter than this
    mediaRetry: 1000,
    iceRestart: 8000,      // an ICE restart gets this long, then a new media connection. Both sides may first fetch relay credentials
    badRetry: 1000,        // between failed proofs
    badLink: 15000,        // the same once the guest has been told the link is wrong
    takeover: 15000,
    takeoverRetry: 400,    // the old host's id is about to come free
    claim: 5000,           // and must do so within this long, or it takes another tap
    muted: 3000,           // a device the system silenced for this long, while the page is showing, counts as lost
    unmute: 1500,          // after coming back to the page, the system gets this long to give a device back
    steer: 1000,           // how often the line is looked at, see rate.js
    sharpen: 10000,        // least time between two tries at getting full size back, see _sharpen in room.js
    sharpenTrial: 20000,   // small again this soon = wait twice as long before the next try
    raise: 180000,         // after a step down, this much smooth playing earns another try at the bigger size
    raiseTrial: 60000,     // failing again this soon doubles that wait
  },
  micBitrate: 48_000,
  maxKnocks: 8,            // visitors who haven't joined yet, at once
  badProofs: 3,            // in a row, before a guest is told the link is wrong
  // short = pixels on the short side, so it means the same held upright or sideways.
  camMain: { short: 720, fps: 30, bitrate: 2_000_000 },
  screenAudioBitrate: 192_000,
};

// Sizes from largest to smallest. A guest who can't manage one gets a later one.
export const RUNGS = [
  { id: '2160p60', width: 3840, height: 2160, fps: 60, bitrate: 24_000_000 },
  { id: '1440p60', width: 2560, height: 1440, fps: 60, bitrate: 20_000_000 },
  { id: '1080p60', width: 1920, height: 1080, fps: 60, bitrate: 12_000_000 },
  { id: '720p60', width: 1280, height: 720, fps: 60, bitrate: 6_000_000 },
  { id: '720p30', width: 1280, height: 720, fps: 30, bitrate: 4_000_000 },
];
export const PRESETS = { '4k60': 0, '1440p60': 1, '1080p60': 2 };   // preset -> index in RUNGS
export const DEFAULT_PRESET = '1440p60';

/** The ICE server list for one new connection. A slow or broken source falls back to the last good list, or STUN. */
let lastIce = [{ urls: STUN[0].urls[0] }, STUN[1]];
export async function iceServers(source = CONFIG.iceServers, ms = 4000) {
  if (typeof source !== 'function') return source;
  let timer;
  try {
    const list = await Promise.race([source(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('slow')), ms); })]);
    if (Array.isArray(list) && list.length) lastIce = list;
  } catch {} finally { clearTimeout(timer); }
  return lastIce;
}
