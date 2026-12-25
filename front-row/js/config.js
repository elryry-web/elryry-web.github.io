// Settings for the whole call. No secrets belong here.
export const CONFIG = {
  // STUN only. To add TURN later, this can also be a function that returns the list or a promise of it. It is asked again
  // for every new connection, so short-lived TURN credentials fit: [{ urls:'turn:host:3478', username:'...', credential:'...' }].
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  // Milliseconds. createRoom({ timing }) can override these (used by the tests).
  timing: {
    tick: 2000,            // heartbeat, stats exchange
    dead: 12000,           // nothing heard for this long = the other side is gone
    stale: 8000,           // quieter than this = check before telling someone else "busy"
    probe: 3000,           // how long that check waits
    handshake: 10000,
    dial: 14000,           // give up on one dial attempt
    redial: 3000,
    redialBusy: 2000,      // the next person should get in as soon as the first leaves
    listenRetry: 3000,
    join: 20000,           // a proven guest has this long to ask to come in
    rejoin: 30000,         // stay on "reconnecting" this long, then "waiting"
    mediaConnect: 20000,
    blip: 3000,            // ignore media hiccups shorter than this
    mediaRetry: 1000,
    iceRestart: 5000,      // an ICE restart gets this long, then a new media connection
    badRetry: 1000,        // between failed proofs
    badLink: 15000,        // the same once the guest has been told the link is wrong
    takeover: 15000,
    takeoverRetry: 400,    // the old host's id is about to come free
    claim: 5000,           // and must do so within this long, or it takes another tap
    muted: 3000,           // a device the system silenced for this long, while the page is showing, counts as lost
    unmute: 1500,          // after coming back to the page, the system gets this long to give a device back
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
  camTile: { short: 360, fps: 24, bitrate: 300_000 },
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
let lastIce = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];
export async function iceServers(source = CONFIG.iceServers, ms = 4000) {
  if (typeof source !== 'function') return source;
  let timer;
  try {
    const list = await Promise.race([source(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('slow')), ms); })]);
    if (Array.isArray(list) && list.length) lastIce = list;
  } catch {} finally { clearTimeout(timer); }
  return lastIce;
}
