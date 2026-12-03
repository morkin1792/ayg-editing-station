// SHA-256 of a rendered file (which can be gigabytes: no one-shot digest holds it in memory) and of a document.
// Below ONE_SHOT_BYTES the browser's own digest takes the whole file; above it a streaming implementation reads
// the file in slices.
import {sha256Hex} from './uploads.js';
import {returnCues} from './cues.js';

// The browser's digest reads the whole file into memory; it is kept because it is fast: 379 MB/s against the
// streamed one's 28 (measured on 256 MB, machine load 11). Above this size the file is streamed: the memory a check
// takes stays bounded.
export const ONE_SHOT_BYTES = 256 * 1024 * 1024;
const SLICE_BYTES = 8 * 1024 * 1024;

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

// An incremental SHA-256: `update(bytes)` any number of times, then `hex()`.
export class Sha256 {
  constructor() {
    this.h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    this.block = new Uint8Array(64);
    this.filled = 0;
    this.length = 0;
    this.w = new Uint32Array(64);
  }

  update(bytes) {
    this.length += bytes.length;
    let at = 0;
    if (this.filled) {
      const take = Math.min(64 - this.filled, bytes.length);
      this.block.set(bytes.subarray(0, take), this.filled);
      this.filled += take;
      at = take;
      if (this.filled < 64) return this;
      this.compress(this.block, 0);
      this.filled = 0;
    }
    for (; at + 64 <= bytes.length; at += 64) this.compress(bytes, at);
    this.block.set(bytes.subarray(at), 0);
    this.filled = bytes.length - at;
    return this;
  }

  compress(bytes, at) {
    const w = this.w, h = this.h, rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let i = 0; i < 16; i++) w[i] = (bytes[at + 4 * i] << 24) | (bytes[at + 4 * i + 1] << 16) | (bytes[at + 4 * i + 2] << 8) | bytes[at + 4 * i + 3];
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((value, i) => { h[i] = (h[i] + value) | 0; });
  }

  hex() {
    const bits = this.length * 8, pad = new Uint8Array((this.filled < 56 ? 64 : 128) - this.filled);
    pad[0] = 0x80;
    const view = new DataView(pad.buffer);
    view.setUint32(pad.length - 8, Math.floor(bits / 2 ** 32));
    view.setUint32(pad.length - 4, bits >>> 0);
    const length = this.length;
    this.update(pad);
    this.length = length;
    return [...this.h].map(word => (word >>> 0).toString(16).padStart(8, '0')).join('');
  }
}

// The SHA-256 (hex) of a file: in one digest while it is under `oneShot` bytes, else streamed in slices.
export async function fileSha256(file, oneShot = ONE_SHOT_BYTES) {
  if (file.size < oneShot) return sha256Hex(await file.arrayBuffer());
  const hash = new Sha256();
  for (let at = 0; at < file.size; at += SLICE_BYTES) hash.update(new Uint8Array(await file.slice(at, at + SLICE_BYTES).arrayBuffer()));
  return hash.hex();
}

// The SHA-256 of the document's JSON text: what a render remembers of the document it drew.
export const docHash = doc => sha256Hex(new TextEncoder().encode(JSON.stringify(doc)));

// `value` as canonical JSON: object keys sorted at every level, no spaces (the desktop writes the same text from the
// parsed return: keys sorted, compact separators, non-ASCII kept as UTF-8).
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);

// The SHA-256 of the cues a render burned, as the return carries them (`returnCues`), in canonical JSON, UTF-8: the
// render's settings state it and the desktop compares it with the return's own cues.
export const cuesHash = cues => sha256Hex(new TextEncoder().encode(canonical(returnCues(cues))));

// Whether the render `rendered` ({docHash, settings: {cues_sha256}}) is of the document `doc` with the cues `cues`
// (a caption fix changes what the video shows, not the document).
export async function sameRender(rendered, doc, cues) {
  return rendered.docHash === await docHash(doc) && rendered.settings.cues_sha256 === await cuesHash(cues);
}
