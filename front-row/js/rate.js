// Sharing out the line: when to get the browser to look for more room, and what the camera gets beside a share.
// Chromium guesses how much the line can carry. After one burst of delay it drops to a little under what was being sent at that moment, then climbs by
// about 20 kbps a second, and never climbs while little is being sent. On mobile data that left a 20 Mbps line at 0.4 Mbps (measured 2026-12-27).
// Two ways out. 'look': raising a sender's maxBitrate makes it test for twice the rate with a few packets, but only while it isn't busy sending.
// A number: tell it what to start from again (x-google-start-bitrate). That always takes, but the picture starts again at full size: on a slow line
// that is some 20 s of few frames, so a line that never carried more is asked only every few minutes.
const at = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];

/** Decides when to do which. Never while the line shows trouble, and every try that brings nothing makes the wait longer, so a slow line is left alone. */
export class Finder {
  constructor({ first = 4000, most = 300000, enough = 10 } = {}) { this.first = first; this.most = most; this.enough = enough; this.wait = first; this.t = -Infinity; this.from = null; this.looked = false; this.best = this.fails = 0; this.ests = []; this.usable = []; this.given = 0; this.rtts = []; this.run = []; }
  /** est: what the browser thinks it can send, want: what we would send if we could, sent: what goes out, all Mbps.
   * -> null, 'look' or Mbps: from under 1 at least 2.5, about what every call opens with. There is little to lose, so it keeps trying for a minute or two. */
  see(t, { est, want, sent = 0, rttMs = null, lossPct = 0 }) {
    if (rttMs !== null) { this.rtts.push(rttMs); if (this.rtts.length > 60) this.rtts.shift(); }
    if (!(est > 0) || !(want > 0)) return null;
    const usual = this.rtts.length > 4 ? at(this.rtts, 0.25) : null, ill = lossPct > 2 || (usual !== null && rttMs > usual * 1.5 + 50);
    this.ests.push(est); if (this.ests.length > 4) this.ests.shift();
    this.run.push(ill ? 0 : sent); if (this.run.length > 4) this.run.shift();
    if (this.run.length === 4) this.best = Math.max(this.best * 0.999, Math.min(...this.run));               // what it really carried for 4 s
    if (est >= Math.min(want * 0.85, this.enough)) { this.wait = this.first; this.from = null; this.looked = false; this.fails = this.given = 0; return null; }
    if (this.from !== null && t - this.t >= 2500 && est > this.from * 1.5) { this.from = null; this.looked = false; this.wait = this.first; }   // it worked: go on at once
    if (t - this.t < (this.looked ? Math.min(this.wait, 2500) : this.wait)) return null;
    if (this.from !== null) {                                       // did the last try help?
      const up = est > this.from * 1.2;
      this.from = null;
      if (up) { this.wait = this.first; this.looked = false; }
      else if (!this.looked) { this.wait = est >= 1 && this.best <= est * 1.5 ? Math.min(Math.max(this.wait * 2.2, 60000), this.most) : Math.min(this.wait * 2.2, ++this.fails < 8 && est < 1 ? 12000 : this.best > est * 2 ? 20000 : this.most); this.best *= 0.85; return null; }
    }
    if (ill || (this.ests.length === 4 && est > this.ests[0] * 1.3)) return null;                              // trouble, or climbing fast by itself (its slow climb is 20 kbps a second)
    this.usable = this.usable.filter((x) => t - x < 300000);            // on a line that keeps falling back, a picture that is good enough to use is left alone longer and longer
    if (est >= 3 && this.usable.length > 2 && t - this.usable.at(-1) < Math.min(30000 * 2 ** (this.usable.length - 3), 240000)) return null;
    this.t = t; this.from = est;
    const deep = est < Math.max(0.4, Math.min(1, this.best * 0.25));   // fell through the floor: no time for a gentle try
    if (!this.looked && !deep) { this.looked = true; return 'look'; }
    this.looked = false; if (est >= 3) this.usable.push(t);        // a line that never carried more only gets a small nudge
    // The first try goes most of the way back. Each one after it asks for half as much: too much on a busy line crowds out the voice.
    return Math.round(Math.min(want, this.enough * 1.2, est < 1 || this.best > est * 1.5 ? Math.max(2.5, est * 2, this.best * 0.7 / 2 ** this.given++) : est * 1.5) * 10) / 10;
  }
}

/**
 * On some lines the delay only comes with load. Then every climb ends in the next fall, and a steady 6 Mbps beats 15 that keeps breaking off.
 * A fall while little was going out says nothing about load (someone else is using the line), so it doesn't count.
 * So after a second fall within five minutes everything together stays under three quarters of what went out before it, and goes up a quarter at a time.
 */
export class Ceiling {
  constructor({ least = 4, hold = 60000 } = {}) { this.least = least; this.hold = this.first = hold; this.now = Infinity; this.t = this.fell = -Infinity; this.falls = 0; this.past = []; }
  /** -> the most to send in all, Mbps */
  see(t, { est, sent }) {
    if (!(est > 0)) return this.now;
    const top = Math.max(0, ...this.past.map((x) => x.est)), carried = Math.max(0, ...this.past.map((x) => x.sent));
    this.past.push({ est, sent }); if (this.past.length > 8) this.past.shift();
    if (top > 2.5 && carried > this.least / 0.75 && est < top * 0.4) {
      const again = t - this.fell < 300000; this.falls++; this.fell = this.t = t; this.past = [];
      if (again) { this.hold = this.now < Infinity ? Math.min(this.hold * 2, 300000) : this.first; this.now = Math.max(this.least, Math.min(this.now, carried) * 0.75); }
    } else if (this.now < Infinity && t - this.t > this.hold && est >= this.now * 0.8) { this.now *= 1.25; this.t = t; if (this.now > 24) { this.now = Infinity; this.hold = this.first; } }
    return this.now;
  }
}

/** Short sides the camera can step down to beside a share, and the Mbps each needs to look right. The full size needs a third of its own rate. */
const STEPS = [[720, 0.7], [540, 0.4], [360, 0.2], [270, 0]];
/** What the camera gets beside a share. Its rate gives way at once, its size only if that lasts, and it grows back when the room has been there for a while. */
export class CamShare {
  constructor() { this.tight = true; this.calm = 0; this.short = null; this.low = []; this.high = []; }
  /** screen: { sent, target, held } and cam: { target, max, short }, Mbps; null = off. short = its full size. -> true if something changed */
  see({ est, want, screen, cam }) {
    const was = this.tight + '/' + this.short;
    // The share only needs the line to itself while it uses what it gets.
    const busy = !!screen && (screen.held || screen.sent > screen.target * 0.6);
    this.calm = busy && est < want * 0.98 ? 0 : this.calm + 1;
    if (this.calm === 0) this.tight = true; else if (this.calm >= 5) this.tight = false;
    if (cam?.target > 0 && cam.short) {
      const fit = (slack) => (cam.target * slack >= cam.max / 3 ? Infinity : STEPS.find(([s, need]) => s < cam.short && cam.target * slack >= need)?.[0] ?? 270);
      const now = this.short ?? Infinity, keep = (list, x, n) => { list.push(x); if (list.length > n) list.shift(); return list.length === n; };
      const less = keep(this.low, fit(1), 3) && Math.max(...this.low), more = keep(this.high, fit(0.8), 8) && Math.min(...this.high);
      const next = less !== false && less < now ? less : more !== false && more > now ? more : now;
      if (next !== now) { this.short = next === Infinity ? null : next; this.low = []; this.high = []; }
    }
    return was !== this.tight + '/' + this.short;
  }
}
