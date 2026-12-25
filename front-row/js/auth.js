// The room key, the host's signing key, and the proof both sides give. No key or secret is ever sent or logged.
import { ORDER, publicPoint, toBytes, fromBytes } from './p256.js';
const te = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const randomId = (bytes = 16) => b64u(crypto.getRandomValues(new Uint8Array(bytes)));
export const newKey = () => randomId(16);
/** H: only Ryan's own devices hold it. The room key comes from it, never the other way round. */
export const newHostSecret = () => randomId(16);
export async function roomKeyFrom(H) {
  if (!keyBytes(H)) throw new TypeError('bad host secret');
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode('frontrow-room:' + H))).slice(0, 16));
}

const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const EC = { name: 'ECDSA', namedCurve: 'P-256' }, SIG = { name: 'ECDSA', hash: 'SHA-256' };
/** What a guest link says about the host's public key: 128 bits of its hash. */
async function pinOf(point) { return b64u((await sha256(new Uint8Array([...te.encode('frontrow-host-point:'), ...point]))).slice(0, 16)); }

/**
 * Everything a host works out from H. key and pin go into the guest link. The signing key is what makes it the host: guests
 * hold key and pin, and neither leads to it.
 */
export async function hostIdentity(H) {
  const key = await roomKeyFrom(H);
  let d, i = 0;
  do d = fromBytes(await sha256(te.encode(`frontrow-host-sign:${i++}:${H}`))); while (!d || d >= ORDER);
  const { x, y } = publicPoint(d), point = new Uint8Array([4, ...toBytes(x), ...toBytes(y)]);
  const jwk = { kty: 'EC', crv: 'P-256', d: b64u(toBytes(d)), x: b64u(toBytes(x)), y: b64u(toBytes(y)) };
  return { key, pin: await pinOf(point), point: b64u(point), signer: await crypto.subtle.importKey('jwk', jwk, EC, false, ['sign']) };
}
/** The two parts of a guest link: k and p. */
export async function linkPartsFrom(H) { const { key, pin } = await hostIdentity(H); return { key, pin }; }

/** 16 raw bytes, or null if this is not a room key. */
export function keyBytes(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(key)) return null;
  const b = unb64u(key);
  return b.length === 16 ? b : null;
}

/** The host's id at the broker. One way: the key can't be worked out from it. */
export async function hostPeerId(key) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(key + ':host')));
  return 'fr-' + Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

const isNonce = (n) => typeof n === 'string' && /^[A-Za-z0-9_-]{22}$/.test(n);
const fail = (code) => Object.assign(new Error(code), { code });

/**
 * One handshake on one channel. feed() it every message until `done` settles.
 * The proof covers role, both nonces and both DTLS fingerprints, so a proof can't be
 * reflected, replayed, or carried across by someone sitting in the middle.
 * `done` rejects with .code 'badkey'. The caller handles timeout and close.
 *
 * Roles 'host' and 'guest' prove the room key. The host also signs the same words with its own key, and the guest checks that
 * key against the `pin` from its link: other guests know the room key too, and must not pass for the host.
 * Role 'heir' is another device of the host's taking over: it and the host prove the host secret instead, under a different
 * label. A guest doesn't hold that, and no proof fits both uses. For 'heir', `key` is the host secret.
 * A host passes { secret, identity }, a guest { pin }.
 */
export class Handshake {
  constructor(channel, role, key, { secret = null, identity = null, pin = null } = {}) {
    Object.assign(this, { ch: channel, role, secret, identity, pin, heir: role === 'heir', nonce: randomId(16), prints: null, peerNonce: null });
    this.done = new Promise((res, rej) => { this.ok = res; this.no = rej; });
    this.done.catch(() => {});
    this.use(key);
  }
  use(key) {
    this.ready = crypto.subtle.importKey('raw', keyBytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    this.ready.catch(() => {});
  }
  start() { this.ch.send({ t: 'hello', v: 2, role: this.role, nonce: this.nonce }); }
  async feed(m) {
    try {
      if (m.t === 'hello') {
        if (this.peerNonce || m.v !== 2 || !isNonce(m.nonce)) throw fail('badkey');
        if (this.role !== 'host') { if (m.role !== 'host') throw fail('badkey'); }
        else if (m.role === 'heir' && this.secret) { this.heir = true; this.use(this.secret); }
        else if (m.role !== 'guest') throw fail('badkey');
        this.peerNonce = m.nonce;
        this.prints = this.ch.fingerprints();
        const words = this.text(this.role), proof = { t: 'proof', mac: b64u(new Uint8Array(await crypto.subtle.sign('HMAC', await this.ready, words))) };
        if (this.role === 'host' && !this.heir) {
          proof.point = this.identity.point;
          proof.sig = b64u(new Uint8Array(await crypto.subtle.sign(SIG, this.identity.signer, words)));
        }
        this.ch.send(proof);
      } else if (m.t === 'proof') {
        if (!this.peerNonce || typeof m.mac !== 'string' || m.mac.length > 64) throw fail('badkey');
        const words = this.text(this.role !== 'host' ? 'host' : this.heir ? 'heir' : 'guest');
        const good = await crypto.subtle.verify('HMAC', await this.ready, unb64u(m.mac), words)
          && (this.role !== 'guest' || await this.isHost(m, words))
          && (!this.ch.certificateFits || await this.ch.certificateFits());
        // Last of all, and with nothing awaited after it: the connection is still the one the proof was about.
        good && this.still() ? this.ok() : this.no(fail('badkey'));
      } else throw fail('badkey');
    } catch (e) { this.no(e.code === 'badkey' ? e : fail('badkey')); }
  }
  /** Guest: the signature is good, and made by the key this link was made for. */
  async isHost({ point, sig }, words) {
    if (!keyBytes(this.pin) || typeof point !== 'string' || point.length !== 87 || typeof sig !== 'string' || sig.length !== 86) return false;
    const raw = unb64u(point);
    if (raw.length !== 65 || raw[0] !== 4 || await pinOf(raw) !== this.pin) return false;
    return crypto.subtle.verify(SIG, await crypto.subtle.importKey('raw', raw, EC, false, ['verify']), unb64u(sig), words);
  }
  /** The channel still runs between the two ends the proof named. Asked again before anything private is sent. */
  still() {
    const was = this.prints, is = this.ch.fingerprints();
    return !!(was && is && is.local && is.remote && was.local === is.local && was.remote === is.remote);
  }
  text(role) {
    const f = this.prints, host = this.role === 'host';
    if (!f || !f.local || !f.remote) throw fail('badkey');
    return te.encode(JSON.stringify([this.heir ? 'front-row-takeover' : 'front-row', 2, role,
      host ? this.nonce : this.peerNonce, host ? this.peerNonce : this.nonce,
      host ? f.local : f.remote, host ? f.remote : f.local]));
  }
}
