// A brickwall look-ahead limiter, the one stage the page's mix uses twice: its output
// never exceeds `ceiling` (a linear level, an automatable parameter). The signal is
// delayed by the look-ahead; the gain needed for every moment is the smallest over the
// look-ahead window, then averaged over one look-ahead, so it is down before the peak
// arrives and never above what any sample in reach allows. It comes back up in a straight
// line: from the lowest gain of the stretch to unity in `release` seconds, whatever its depth
// (the desktop's limiter releases the same way). Both channels share one gain. With `truePeak`
// the level of every sample is the larger of its own and the peaks a windowed-sinc reading
// finds between it and the next, as a converter would reproduce them: read at sixteenths of a
// sample, where a wave cannot crest more than a few hundredths of a dB above the readings
// (at quarters it can crest up to 1 / cos(pi / 8), 0.69 dB, above them: a crackling mix
// limited at quarters left 0.4 dB over its ceiling). The quarters are read first; the other
// sixteenths only where the quarters come within those 0.69 dB of the ceiling.
// Loaded by `addModule` (a plain script of the audio thread: no imports).

const TAPS = 32;                                   // samples the between-sample readings look at
const ALIGN = TAPS / 2;                            // the true-peak reading knows a sample's level this many samples after it arrives
const QUARTERS = 3;                                // the first POINTS: the quarters
const POINTS = [4, 8, 12, 1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15].map(k => k / 16);
const NEAR = Math.cos(Math.PI / 8);                // the least share of the true peak the quarters read
const BETA = 9;                                    // the Kaiser window's shape (ffmpeg's resampler's)

const sinc = x => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
// The zeroth-order modified Bessel function of the first kind, the Kaiser window's (its series).
const bessel = x => { let sum = 1, term = 1; for (let k = 1; k < 30; k++) { term *= (x / (2 * k)) ** 2; sum += term; } return sum; };
// The weights reading the wave a fraction `at` past the sample TAPS / 2 - 1 back: a Kaiser-windowed sinc, summing to 1.
const weights = at => {
  const w = Array.from({length: TAPS}, (_, k) => {
    const d = at - (k - ALIGN + 1);
    return sinc(d) * bessel(BETA * Math.sqrt(1 - (d / (ALIGN + 0.5)) ** 2)) / bessel(BETA);
  });
  const total = w.reduce((a, b) => a + b, 0);
  return w.map(x => x / total);
};

class Limiter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name: 'ceiling', defaultValue: 1, minValue: 0.01, maxValue: 1, automationRate: 'k-rate'}];
  }

  constructor(options) {
    super();
    const {lookAhead, release, truePeak} = options.processorOptions;
    const n = Math.max(2 * ALIGN, Math.round(lookAhead * sampleRate));
    this.n = n;
    this.truePeak = truePeak;
    this.delay = [new Float32Array(n), new Float32Array(n)];
    this.recent = [new Float32Array(TAPS), new Float32Array(TAPS)];   // the last TAPS inputs of a channel, oldest first
    this.weights = Float64Array.from(POINTS.flatMap(weights));     // TAPS weights per point, one after another
    this.align = truePeak ? ALIGN : 0;                                // a sample's own level is known as it arrives
    this.window = n - this.align;                                     // look-ahead left once a sample's level is known
    this.at = 0;                                                      // the delay line's write position
    this.time = 0;                                                    // samples seen
    this.queue = {index: new Int32Array(this.window + 2), value: new Float32Array(this.window + 2), head: 0, size: 0};
    this.averaged = new Float32Array(this.window + 1).fill(1);
    this.slot = 0;
    this.sum = this.window + 1;
    this.gain = 1;
    this.release = release * sampleRate;                              // samples a gain takes to come back from its lowest
    this.lowest = 1;                                                  // the lowest gain since the gain was last at unity
  }

  // The largest of both channels' readings at POINTS[from] to POINTS[to - 1] and `peak`.
  between(from, to, peak) {
    const w = this.weights;
    for (const history of this.recent)
      for (let p = from * TAPS; p < to * TAPS; p += TAPS) {
        let sum = 0;
        for (let k = 0; k < TAPS; k++) sum += w[p + k] * history[k];
        peak = Math.max(peak, Math.abs(sum));
      }
    return peak;
  }

  // The gain the sample `align` back needs on its own: for its level and the peaks the wave has
  // between it and the next (as a converter reproduces it).
  need(ceiling) {
    const at = TAPS - 1 - this.align;
    let peak = Math.max(Math.abs(this.recent[0][at]), Math.abs(this.recent[1][at]));
    if (this.truePeak) {
      peak = this.between(0, QUARTERS, peak);
      if (peak > ceiling * NEAR) peak = this.between(QUARTERS, POINTS.length, peak);
    }
    return peak > ceiling ? ceiling / peak : 1;
  }

  // The smallest need over the last window + 1 samples: a window minimum kept as a queue of rising values.
  floor(value) {
    const q = this.queue, size = q.index.length;
    while (q.size && q.value[(q.head + q.size - 1) % size] >= value) q.size--;
    q.index[(q.head + q.size) % size] = this.time;
    q.value[(q.head + q.size) % size] = value;
    q.size++;
    while (q.index[q.head] < this.time - this.window) { q.head = (q.head + 1) % size; q.size--; }
    return q.value[q.head];
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0], output = outputs[0], ceiling = parameters.ceiling[0], frames = output[0].length;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < 2; c++) {
        const history = this.recent[c];
        history.copyWithin(0, 1);
        history[TAPS - 1] = (input[c] && input[c][i]) || 0;
      }
      const reach = this.floor(this.need(ceiling));
      this.sum += reach - this.averaged[this.slot];
      this.averaged[this.slot] = reach;
      this.slot = (this.slot + 1) % this.averaged.length;
      const target = this.sum / this.averaged.length;
      if (target < this.gain) {
        this.gain = target;
        this.lowest = Math.min(this.lowest, target);
      } else {
        this.gain = Math.min(target, this.gain + (1 - this.lowest) / this.release);
        if (this.gain >= 1) this.lowest = 1;
      }
      for (let c = 0; c < 2; c++) {
        const line = this.delay[c];
        output[c][i] = line[this.at] * this.gain;
        line[this.at] = this.recent[c][TAPS - 1];
      }
      this.at = (this.at + 1) % this.n;
      this.time++;
    }
    return true;
  }
}
registerProcessor('limiter', Limiter);
