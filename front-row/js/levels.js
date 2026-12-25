// How loud a stream is, for the level bars. The analyser is never connected to anything, so nothing here can be heard.
let ctx = null;
export class Level {
  constructor() { this.track = null; this.source = null; this.node = null; this.buf = null; }
  /** Follow this stream's sound, or null to let go. Cheap to call again with the same one. */
  follow(stream) {
    const track = stream?.getAudioTracks()[0] || null;
    if (track === this.track) return;
    this.source?.disconnect(); this.source = null; this.track = track;
    if (!track) return;
    try {
      ctx ||= new AudioContext();
      this.node ||= new AnalyserNode(ctx, { fftSize: 2048 });
      this.buf ||= new Float32Array(this.node.fftSize);
      this.source = ctx.createMediaStreamSource(new MediaStream([track]));
      this.source.connect(this.node);
    } catch { this.source = null; }
  }
  /** Loudest moment of the last 40 ms or so, 0 to 1. null when it can't be measured yet, which is not the same as silence. */
  read() {
    if (!this.source) return null;
    if (ctx.state !== 'running') { ctx.resume().catch(() => {}); return null; }
    this.node.getFloatTimeDomainData(this.buf);
    let top = 0; for (const v of this.buf) top = Math.max(top, Math.abs(v));
    return top;
  }
}
/** Loudness to bar length, 0 to 1, over the 60 dB that matter. */
export const barLength = (peak) => peak > 0.001 ? Math.min(1, 1 + Math.log10(peak) / 3) : 0;
/** Has a microphone that is on given nothing at all since it was opened? One sound settles it, so listening quietly never nags. */
export class SilenceWatch {
  constructor(ms = 5000) { this.ms = ms; this.id = null; }
  /** id: which microphone, or null while it is off. -> true when the hint should show */
  see(id, peak, now) {
    if (id !== this.id) { this.id = id; this.heard = false; this.quiet = 0; this.last = now; }
    if (!id || this.heard || peak === null) { this.last = now; return false; }
    if (peak > 0.0015) { this.heard = true; return false; }
    this.quiet += Math.min(now - this.last, 1000); this.last = now;
    return this.quiet >= this.ms;
  }
}
