// A pitch-preserving time stretch by waveform-similarity overlap-add: Hann
// windows of N samples at half overlap, each taken from where the input would
// be at `rate` times the speed, moved by up to S samples to the spot that
// best continues the previous window. `rate` above 1 is faster.
//
// It runs as a stream (`Stretcher`): the input fed in order, the output taken
// in order, only the samples a later window still reads kept. A stream gives
// the very samples of one whole run (`stretch`), however it is fed and taken.
export class Stretcher {
  // `n` input samples of `width` channels, at `rate` times the speed.
  constructor(n, width, rate, N = 2048, S = 256) {
    Object.assign(this, {n, rate, N, S, H: N >> 1, outLen: Math.round(n / rate), k: 0, natural: 0});
    this.win = Float32Array.from({length: N}, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));   // sums to 1 at half overlap
    const empty = () => ({start: 0, data: Array.from({length: width}, () => new Float32Array(0))});
    this.input = empty();
    this.output = empty();
  }

  // The input fed so far (its end), and the end of the input the next window reads.
  get fed() { return this.input.start + this.input.data[0].length; }
  get wanted() { return Math.min(this.n, Math.round(this.k * this.H * this.rate) + this.S + this.N); }
  // The input the output before `to` needs, all of it (one read for a take).
  inputFor(to) { return Math.min(this.n, Math.ceil(to * this.rate) + this.S + this.N); }
  // The output before `done` is final (no later window adds to it); `finished` once every window is in.
  get done() { return Math.min(this.k * this.H, this.outLen); }
  get finished() { return this.k * this.H >= this.outLen; }

  // The next input samples, in order.
  feed(channels) {
    this.input.data = this.input.data.map((kept, c) => {
      const joined = new Float32Array(kept.length + channels[c].length);
      joined.set(kept);
      joined.set(channels[c], kept.length);
      return joined;
    });
  }

  // Adds the next window (its input fed up to `wanted`).
  step() {
    const {n, H, N, S, rate, win, k} = this, nominal = Math.round(k * H * rate), {start, data} = this.input;
    if (this.fed < this.wanted) throw new Error('The stretch was not fed the input its next window reads.');
    const mono = i => data.reduce((sum, c) => sum + c[i - start], 0);
    let best = Math.min(nominal, Math.max(0, n - N));
    if (k > 0) {
      let top = -Infinity;
      for (let d = -S; d <= S; d += 1) {
        const p = nominal + d;
        if (p < 0 || p + H > n || this.natural + H > n) continue;
        let score = 0;
        for (let i = 0; i < H; i += 4) score += mono(this.natural + i) * mono(p + i);
        if (score > top) { top = score; best = p; }
      }
    }
    const at = k * H, out = this.room(at + N);
    for (let c = 0; c < data.length; c++)
      for (let i = 0; i < N && best + i < n; i++) out[c][at + i - this.output.start] += win[i] * data[c][best + i - start];
    this.natural = best + H;                              // where this window's input would carry on
    this.k++;
  }

  // The output arrays, grown to hold every sample before `end`.
  room(end) {
    const {start, data} = this.output;
    if (start + data[0].length < end)
      this.output.data = data.map(kept => {
        const grown = new Float32Array(2 * (end - start));                // twice what is needed: a few copies per take
        grown.set(kept);
        return grown;
      });
    return this.output.data;
  }

  // Output samples [from, to) (final: `to` at most `done`), copied; what comes before `from`, of the output and of
  // the input no later window reads, is let go.
  take(from, to) {
    const {start, data} = this.output;
    if (from < start || to > this.done) throw new Error(`The stretch holds output samples ${start} to ${this.done}, not ${from} to ${to}.`);
    this.room(to);
    const made = this.output.data.map(c => c.slice(from - start, to - start));
    this.output = {start: from, data: this.output.data.map(c => c.slice(from - start))};
    const nominal = Math.round(this.k * this.H * this.rate);
    const keep = Math.max(this.input.start, Math.min(this.natural, nominal - this.S, Math.max(0, this.n - this.N)));
    this.input = {start: keep, data: this.input.data.map(c => c.slice(keep - this.input.start))};
    return made;
  }
}

// The whole of `channels` stretched in one run (the input itself at rate 1).
export function stretch(channels, rate, N, S) {
  if (rate === 1) return channels;
  const stream = new Stretcher(channels[0].length, channels.length, rate, N, S);
  stream.feed(channels);
  stream.room(stream.outLen + stream.N);
  while (!stream.finished) stream.step();
  return stream.take(0, stream.outLen);
}
