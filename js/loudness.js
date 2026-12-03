// ITU-R BS.1770-4 loudness: the K-weighting filters, gated integration and short-term windows.
// Pure: no DOM, no audio nodes (decoded samples in, numbers out).

// The filter pair for any sample rate (the standard's two biquads, as their analogue prototypes give).
function shelf(rate) {
  const G = 3.99984385397, Q = 0.7071752369554193, fc = 1681.9744509555319;
  const K = Math.tan(Math.PI * fc / rate), Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
  const a0 = 1 + K / Q + K * K;
  return [[(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0],
          [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]];
}
function highpass(rate) {
  const Q = 0.5003270373253953, fc = 38.13547087613982;
  const K = Math.tan(Math.PI * fc / rate), a0 = 1 + K / Q + K * K;
  return [[1, -2, 1], [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]];
}
// The two biquads' memories for one channel, and `kRun`: `samples` through both, the memory left in `state` so a
// stream can be run chunk by chunk.
const kState = () => ({shelf: [0, 0, 0, 0], high: [0, 0, 0, 0]});
function kRun(state, samples, rate) {
  const [[b0, b1, b2], [, a1, a2]] = shelf(rate), [[c0, c1, c2], [, d1, d2]] = highpass(rate);
  let [x1, x2, y1, y2] = state.shelf, [u1, u2, z1, z2] = state.high;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    const z = c0 * y + c1 * u1 + c2 * u2 - d1 * z1 - d2 * z2;
    u2 = u1; u1 = y; z2 = z1; z1 = z;
    out[i] = z;
  }
  state.shelf = [x1, x2, y1, y2]; state.high = [u1, u2, z1, z2];
  return out;
}

export const loudnessOf = energy => energy > 0 ? -0.691 + 10 * Math.log10(energy) : -Infinity;

// Hop energies in, blocks and windows derived from them: a hop is 100 ms (the mean square of the K-weighted samples
// of all channels, weighted as BS.1770 weights them: 1, 1, 1, 1.41, 1.41; the low-frequency channel is not part of
// the measure, so at most 5 channels), a block 4 hops (400 ms at 75% overlap), a short-term window 30 hops (3 s).
const WEIGHTS = [1, 1, 1, 1.41, 1.41];
const blocksOf = hops => Array.from({length: Math.max(0, hops.length - 3)}, (_, i) => (hops[i] + hops[i + 1] + hops[i + 2] + hops[i + 3]) / 4);

// The gated loudness of the 400 ms block energies: absolute gate -70 LUFS, then -10 LU below the loudness of what passed.
function gatedLoudness(blocks) {
  const above = (list, gate) => list.filter(e => loudnessOf(e) > gate);
  const first = above(blocks, -70);
  if (!first.length) return -Infinity;
  const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
  const second = above(first, loudnessOf(mean(first)) - 10);
  return second.length ? loudnessOf(mean(second)) : -Infinity;
}

// The 3 s ending at t, every `hop` seconds (a multiple of 0.1) from t = 3 (ungated).
function shortTermOf(hops, hop) {
  const out = [];
  for (let i = 0; ; i++) {
    const end = Math.round((3 + i * hop) * 10);
    if (end > hops.length) return out;
    let total = 0;
    for (let k = end - 30; k < end; k++) total += hops[k];
    out.push({t: end / 10, lufs: loudnessOf(total / 30)});
  }
}

// The true peak's reading between two samples: a windowed sinc over TAPS samples, at a quarter, a half and three
// quarters of the way (the standard's four times oversampling). `tails` carries each channel's last TAPS samples
// across pushes. The wave is read only on each side of a sample that is a peak of its neighbours and within 6 dB of
// the peak so far (where the wave between samples can rise above them), so a long render pays for a few readings a cycle.
const TAPS = 16, HALF = TAPS / 2;
const READINGS = [0.25, 0.5, 0.75].map(at => Array.from({length: TAPS}, (_, k) => {
  const x = at - (k - HALF + 1);
  return (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos(Math.PI * x / (HALF + 0.5)));
}));
// The largest reading of `wave` around its peaks at samples [from, to) (each read on both sides).
function readPeaks(wave, from, to, peak) {
  const between = i => {
    for (const w of READINGS) {
      let sum = 0;
      for (let k = 0; k < TAPS; k++) sum += w[k] * wave[i - HALF + 1 + k];
      peak = Math.max(peak, Math.abs(sum));
    }
  };
  for (let i = from; i < to; i++) {
    const x = Math.abs(wave[i]);
    if (x * 2 >= peak && x >= Math.abs(wave[i - 1]) && x >= Math.abs(wave[i + 1])) { between(i - 1); between(i); }
  }
  return peak;
}
// The true peak after `samples`, the previous push's `tail` before them; and the tail to keep.
function truePeak(samples, tail, peak) {
  for (const x of samples) peak = Math.max(peak, Math.abs(x));
  const head = new Float32Array(tail.length + Math.min(samples.length, 2 * HALF));          // the samples read across the seam
  head.set(tail);
  head.set(samples.subarray(0, 2 * HALF), tail.length);
  peak = readPeaks(head, HALF, Math.min(tail.length + HALF, head.length - HALF), peak);
  peak = readPeaks(samples, HALF, samples.length - HALF, peak);
  const keep = Math.min(TAPS, tail.length + samples.length);                                 // the last TAPS of the two
  return {peak, tail: Float32Array.from({length: keep}, (_, k) => {
    const j = samples.length - keep + k;
    return j >= 0 ? samples[j] : tail[tail.length + j];
  })};
}

// A stream of samples (push chunks of any size): only the filter memory and one energy per hop are kept, so a long
// render never holds all its audio. Equal to the whole-array functions below on any chunking. `peak`: the true peak
// of all channels so far; `peaks`: each whole hop's sample peak (linear).
export class Meter {
  constructor(rate) {
    this.rate = rate;
    this.hopSize = Math.round(0.1 * rate);
    this.states = null;                 // per channel: kState()
    this.hops = [];                     // the energy of each whole hop
    this.peaks = [];
    this.partial = {sum: 0, count: 0, peak: 0};
    this.peak = 0;
    this.tails = null;                  // per channel: the last samples, read between with the next push's first
  }
  push(channels) {
    if (!channels.length || channels.length > WEIGHTS.length) throw new Error('loudness takes 1 to 5 channels');
    if (channels.some(c => c.length !== channels[0].length)) throw new Error('loudness takes channels of equal length');
    this.states = this.states || channels.map(() => kState());
    this.tails = this.tails || channels.map(() => new Float32Array(0));
    channels.forEach((c, k) => ({peak: this.peak, tail: this.tails[k]} = truePeak(c, this.tails[k], this.peak)));
    const filtered = channels.map((c, k) => kRun(this.states[k], c, this.rate));
    for (let i = 0; i < channels[0].length; i++) {
      for (let k = 0; k < filtered.length; k++) {
        this.partial.sum += WEIGHTS[k] * filtered[k][i] * filtered[k][i];
        this.partial.peak = Math.max(this.partial.peak, Math.abs(channels[k][i]));
      }
      if (++this.partial.count === this.hopSize) {
        this.hops.push(this.partial.sum / this.hopSize);
        this.peaks.push(this.partial.peak);
        this.partial = {sum: 0, count: 0, peak: 0};
      }
    }
  }
  integrated() { return gatedLoudness(blocksOf(this.hops)); }
  shortTerm(hop = 1) { return shortTermOf(this.hops, hop); }
}

// The hop energies of whole channels (the optional last argument of integrated() and shortTerm(), so one pass serves both).
// Pushed a second at a time, so no buffer of weighted samples as long as the channels is ever held.
export function measure(channels, rate) {
  const meter = new Meter(rate);
  for (let from = 0; from < channels[0].length || from === 0; from += rate) meter.push(channels.map(c => c.subarray(from, from + rate)));
  return meter.hops;
}

export const integrated = (channels, rate, measured = measure(channels, rate)) => gatedLoudness(blocksOf(measured));
export const shortTerm = (channels, rate, hop = 1, measured = measure(channels, rate)) => shortTermOf(measured, hop);
