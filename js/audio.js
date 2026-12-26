// The page's own sound: the mix plan (mixplan.js) played through Web Audio, and the
// audio clock the picture follows. One graph builder (`schedule`) serves the live
// player and the offline check; only how the samples arrive differs: live, the
// original sound comes from the proxy <video> through a media element source and music
// is decoded a section at a time; offline, everything is a decoded buffer.
//
// The graph: layers -> limiter (0.97) -> lift -> opening fade -> + sound effects -> limiter (true
// peak) -> opening fade -> output. The lift is one level (`lift_db`), or, when the plan has `lift_curve`, that curve. Each layer is scheduled earlier by the plan's `lead`, the delay of
// the limiters it passes, so everything lands where the document puts it.
import {clamp} from './geometry.js';
import {db, duckGain, gainCurve} from './soundrules.js';
import {LOOK_AHEAD_S} from './mixplan.js';
import {peakOffset, wavProblem} from './sfxplan.js';
import {readFile} from './store.js';
import {stretch} from './stretch.js';
import {yieldNow} from './yieldnow.js';

export const OFFLINE_MAX_S = 600;                  // the longest span the check renders
export const OFFLINE_MAX_BYTES = 400e6;            // the biggest proxy file the check decodes

// Why a video of `durationS` seconds with a proxy file of `proxyBytes` cannot be checked here, or null.
export const checkable = (durationS, proxyBytes) => durationS > OFFLINE_MAX_S || proxyBytes > OFFLINE_MAX_BYTES
  ? 'The check covers videos up to 10 minutes here; Produce levels the rest.' : null;
export const NO_AUDIO = 'The browser has no audio output here: playback is off.';
const LOOKAHEAD_S = 20;                            // narration and music are decoded this long before they start
const BEHIND_S = 1;                                // ...and let go this long after they end
const CHUNK_S = 4;                                 // what is scheduled at a time
const EXTEND_S = 2;                                // scheduled again when the heard time is this near its end
const START_MARGIN_S = 0.05;                       // scheduling begins this far ahead of the context's time
const MAX_LATENCY_S = 0.5;
const ORIGINAL_RATE = 200;                         // samples per second of the original's gain curve
const RIDE_RATE = 100;                             // ...and of a music section's ride
const MONO_TO_STEREO = Math.SQRT1_2;                 // a mono sound's share of each channel of a stereo mix
const PIECE_FADE_S = 0.01;                         // the original fades out and in at each piece edge
const RELEASE_S = 0.05;                            // a limiter's release (the desktop limiter's)
const OFFLINE_RATE = 48000;
const PROXY_RATE = 24000;                          // the check decodes the proxy sound at this rate
const WORKLET_URL = new URL('./limiter-worklet.js', import.meta.url).href;

const finite = x => (Number.isFinite(x) ? x : 0);

// The output time (seconds into the cut) heard now: the playhead `at` the sound began
// from, plus the context's time since `started` (its time at `at`), less the latency
// the sound takes to reach the ear. Before the context runs (`started` null) it is `at`.
export function heardTime(at, contextNow, started, latency) {
  if (started === null) return at;
  return Math.max(at, at + (contextNow - started) - clamp(latency, [0, MAX_LATENCY_S]));
}

// The original's gain at every sample of [from, to): its level, the narration, loud-stretch and
// picture-only dips, and the fade at each piece edge (0 over a hold). One curve for an audio parameter, its last
// sample at `to` exactly so consecutive spans never overlap.
export function originalCurve(plan, from, to) {
  const {pieces, base, duck, fade, quietFade} = plan.original;
  const n = Math.max(2, Math.ceil((to - from) * ORIGINAL_RATE) + 1), out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const t = from + (to - from) * k / (n - 1), piece = pieces.find(p => t >= p.from && t <= p.to);
    out[k] = !piece ? 0 : base * duckGain(duck.narration, fade, fade, t) * duckGain(duck.envelope, fade, fade, t)
      * duckGain(duck.quiet, quietFade, quietFade, t) * Math.min(1, (t - piece.from) / PIECE_FADE_S, (piece.to - t) / PIECE_FADE_S);
  }
  return out;
}

// Where a layer whose sound spans output seconds [begin, end) plays inside [from, to): the context
// time it starts (earlier by `lead`), how far into the sound (in output seconds), how long; null when
// none of it falls inside.
function place(begin, end, from, to, when, lead) {
  const s = Math.max(begin, from), e = Math.min(end, to);
  return e - s > 1e-6 ? {when: when + (s - from) - lead, skip: s - begin, length: e - s} : null;
}

// A gain with a level that changes over time through piecewise-linear `points` ([output second, value]),
// cut to [from, to).
function ramps(gain, points, from, to, when) {
  const at = t => when + t - from;
  const value = t => {
    const k = points.findIndex(([x]) => x >= t);
    if (k < 0) return points.at(-1)[1];
    if (k === 0) return points[0][1];
    const [x0, y0] = points[k - 1], [x1, y1] = points[k];
    return y0 + (y1 - y0) * (t - x0) / (x1 - x0);
  };
  gain.setValueAtTime(value(from), at(from));
  for (const [t, v] of points) if (t > from && t < to) gain.linearRampToValueAtTime(v, at(t));
  gain.linearRampToValueAtTime(value(to), at(to));
}

// The graph of [from, to) of `plan`, its time `from` at context time `when`, into `out`
// ({layers, sfx}: where the two limiter stages begin). `sources`: {buffers: Map(file -> decoded
// buffer; a narration take is already at its line's tempo), peaks: Map(file -> seconds to the sound's loudest
// moment), element: the proxy video's source node (live) or proxy: its decoded sound (offline), with `stretched`:
// Map(piece -> {buffer: that piece's sound at the piece's speed, pitch kept, from output second `start` of the
// piece on; see `stretchPieces`}); without a proxy (the final's sound) `stretched` holds every piece that plays, each
// for the span it plays in}. A layer whose buffer is missing is
// not scheduled. Returns every node made, for the caller to stop and let go; when the graph cannot be
// built, what was made is let go at once and the error goes on.
export function schedule(ctx, plan, sources, from, to, when, out) {
  const made = [];
  try {
    build(ctx, plan, sources, from, to, when, out, made);
  } catch (error) {
    release(made, sources.element);
    throw error;
  }
  return made;
}

// Stops the nodes that play and disconnects every node, the proxy element's feed to them included.
function release(nodes, element) {
  for (const node of nodes) {
    if (node.stop) { try { node.stop(); } catch { /* not started yet */ } }
    if (element) { try { element.disconnect(node); } catch { /* not fed by the element */ } }
    node.disconnect();
  }
}

function build(ctx, plan, sources, from, to, when, out, made) {
  const node = (kind, ...args) => { const created = ctx[kind](...args); made.push(created); return created; };
  const gainTo = (level, target) => {
    const gain = node('createGain');
    gain.gain.value = level;
    gain.connect(target);
    return gain;
  };
  // `length` seconds of `buffer`, `offset` seconds in, from context time `at` (a sound at another speed is
  // stretched beforehand, never played at another rate: that would shift its pitch).
  const play = (buffer, target, at, offset, length) => {
    const source = node('createBufferSource');
    source.buffer = buffer;
    // The desktop mixes a mono sound into its stereo mix at -3 dB a channel (the channel mixing that keeps its loudness);
    // a browser would copy it at full level to both.
    source.connect(buffer.numberOfChannels === 1 ? gainTo(MONO_TO_STEREO, target) : target);
    source.start(at, offset, length);
    return source;
  };
  const {original} = plan;
  if (plan.lift_curve) {
    // the final gain Produce measured, one value (dB) per step of the cut, held at the middle of its step
    const lift = out.lift.gain;
    // the lift sits after the first limiter, one look-ahead behind where the layers are scheduled
    lift.cancelScheduledValues(when - LOOK_AHEAD_S);
    ramps(lift, plan.lift_curve.map((x, k) => [(k + 0.5) * plan.lift_step, db(x)]), from, to, when - LOOK_AHEAD_S);
  }
  // The desktop fades in every mix it encodes, all its layers together: the levelled one (here after the lift, which
  // the layers reach one limiter's look-ahead early) and, when sound effects are mixed in, the final one. A fade of 0
  // (no master level on the desktop, so no fade there; or none wanted) is no ramp at all.
  for (const [gain, at, fade] of [[out.levelledFade.gain, when - LOOK_AHEAD_S, plan.levelled_fade], [out.finalFade.gain, when, plan.sfx.length > 0 ? plan.opening_fade : 0]]) {
    gain.cancelScheduledValues(at);
    ramps(gain, fade > 0 ? [[0, 0], [fade, 1]] : [[0, 1]], from, to, at);
  }

  if (original.pieces.length) {
    const level = gainTo(0, out.layers), curveAt = when - original.lead;
    level.gain.setValueCurveAtTime(originalCurve(plan, from, to), curveAt, to - from);
    level.gain.setValueAtTime(0, curveAt + (to - from));
    if (sources.element) sources.element.connect(level);
    else if (sources.proxy || sources.stretched) {
      for (const piece of original.pieces) {
        const at = place(piece.from, piece.to, from, to, when, original.lead), kept = at && sources.stretched?.get(piece);
        if (!at) continue;
        if (kept) play(kept.buffer, level, at.when, Math.max(0, at.skip - kept.start), at.length);
        else if (sources.proxy) play(sources.proxy, level, at.when, piece.source + at.skip, at.length);
        else throw new Error(`the sound of the piece at ${piece.from} s of the cut was not prepared`);
      }
    } else throw new Error('the original sound has no source to play');
  }

  for (const line of plan.narration) {
    const buffer = sources.buffers.get(takeKey(line.file, line.tempo));       // already at the line's tempo
    let level = null;
    for (const piece of buffer ? line.pieces : []) {
      const length = (piece.trimTo ?? buffer.duration) - piece.trimFrom;
      const at = place(piece.at, piece.at + length, from, to, when, line.lead);
      if (!at) continue;
      level = level || gainTo(db(line.gain_db), out.layers);
      play(buffer, level, at.when, piece.trimFrom + at.skip, at.length);
    }
  }

  for (const section of plan.music) {
    const buffer = sources.buffers.get(section.file), at = buffer && place(section.from, section.to, from, to, when, section.lead);
    if (!at) continue;
    const start = Math.max(section.from, from), end = Math.min(section.to, to), level = gainTo(db(section.gain_db), out.layers);
    // the desktop's bed levelling, one gain per step of the fit (its second 0 plays at the section's start), held at
    // the middle of its step as the lift is
    if (section.bed) ramps(level.gain, section.bed.map((x, k) => [section.from - section.offset + (k + 0.5) * plan.lift_step, db(x + section.gain_db)]),
                           start, end, at.when);
    const fade = gainTo(0, level);
    ramps(fade.gain, [[section.from, 0], [section.from + section.fade, 1], [section.to - section.fade, 1], [section.to, 0]],
          start, end, at.when);
    let head = fade;
    if (section.ride) {
      const {first, second, dip, rise} = section.ride, ride = gainTo(1, fade);
      const a = gainCurve(first, dip, rise, start, end, RIDE_RATE), b = gainCurve(second, dip, rise, start, end, RIDE_RATE);
      ride.gain.setValueCurveAtTime(a.map((x, k) => x * b[k]), at.when, at.length);
      head = ride;
    }
    play(buffer, head, at.when, section.offset + at.skip, at.length);
  }

  for (const effect of plan.sfx) {
    const buffer = sources.buffers.get(effect.file);
    if (!buffer) continue;
    const begin = effect.at - (sources.peaks.get(effect.file) || 0), at = place(begin, begin + buffer.duration, from, to, when, effect.lead);
    if (at) play(buffer, gainTo(db(effect.gain_db), out.sfx), at.when, at.skip, at.length);
  }
}

// The two limiter stages around the lift: layers -> limiter -> lift -> (+ effects) -> true-peak limiter -> destination.
function limiter(ctx, truePeak) {
  return new AudioWorkletNode(ctx, 'limiter', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2,
    channelCountMode: 'explicit', processorOptions: {lookAhead: LOOK_AHEAD_S, release: RELEASE_S, truePeak}});
}
export function buildChain(ctx, destination) {
  const layers = ctx.createGain(), sfx = ctx.createGain(), lift = ctx.createGain(), sum = ctx.createGain();
  const levelledFade = ctx.createGain(), finalFade = ctx.createGain(), pre = limiter(ctx, false), final = limiter(ctx, true);
  for (const [from, to] of [[layers, pre], [pre, lift], [lift, levelledFade], [levelledFade, sum], [sfx, sum], [sum, final],
                            [final, finalFade], [finalFade, destination]]) from.connect(to);
  return {layers, sfx, lift, pre, final, levelledFade, finalFade};
}
// The plan's levels onto the chain: the lift and the two ceilings.
export function tuneChain(chain, plan) {
  chain.lift.gain.value = db(plan.lift_db);
  chain.pre.parameters.get('ceiling').value = plan.limiters.pre;
  chain.final.parameters.get('ceiling').value = db(plan.limiters.final_db);
}

// ---- decoding ---
let decoder = null;
const decode = bytes => (decoder = decoder || new OfflineAudioContext(2, 1, OFFLINE_RATE)).decodeAudioData(bytes);
const channelsOf = buffer => Array.from({length: buffer.numberOfChannels}, (_, c) => buffer.getChannelData(c));

// Where the job keeps a sound a plan names: its asset, the kit's or the fit's file, or an upload.
export function fileLocation(job, file) {
  return job.assets[file] ? job.assets[file].file : /^(media|kit)\//.test(file) ? file : 'uploads/' + file;
}

// Decodes sound `bytes` (which the browser takes over) of the file called `name`; a 16-bit WAV also gives the second its loudest moment is at
// (the desktop aligns a sound by it; another kind of file aligns at its start).
async function decodeBytes(bytes, name, onFail) {
  const wav = /\.wav$/i.test(name) && wavProblem(bytes) === null;
  const buffer = await decode(bytes.buffer).catch(() => { throw new Error(onFail); });
  return {buffer, peak: wav ? peakOffset(channelsOf(buffer), buffer.sampleRate) : 0};
}

async function decodeFile(job, dir, file) {
  const bytes = new Uint8Array(await (await readFile(dir, fileLocation(job, file))).arrayBuffer());
  return decodeBytes(bytes, file, `This browser cannot decode the sound ${file}.`);
}

// A take's sound shape for the timeline: the loudest sample of each 1/SHAPE_RATE s of its first channel, the take's
// loudest at 1. Decoded once per take file, the sound let go.
export const SHAPE_RATE = 25;
export async function takeShape(job, dir, file) {
  const {buffer} = await decodeFile(job, dir, file);
  const data = buffer.getChannelData(0), step = buffer.sampleRate / SHAPE_RATE;
  const shape = new Float32Array(Math.ceil(data.length / step));
  for (let k = 0; k < shape.length; k++)
    for (let i = Math.floor(k * step), end = Math.min(data.length, Math.floor((k + 1) * step)); i < end; i++)
      shape[k] = Math.max(shape[k], Math.abs(data[i]));
  const loudest = shape.reduce((a, b) => Math.max(a, b), 0);
  return loudest ? shape.map(v => v / loudest) : shape;
}

// How long a file the editor chose plays and where it peaks, measured once as it is taken in; refused when this
// browser cannot play it.
export async function measureSound(bytes, ext) {
  const {buffer, peak} = await decodeBytes(new Uint8Array(bytes.slice(0)), `x.${ext}`, 'This browser cannot play that file.');
  return {seconds: buffer.duration, peak};
}

// The decoded sounds of a plan: {buffers, peaks} for its narration takes and sound effects (and, with
// `music`, every section's track: all of them in memory, for a render of the whole cut). Files already in
// `into` are not read again, nor one still being decoded for it (`into.loading`: file -> decode under way); a decode
// whose file was taken out of `loading` meanwhile (no longer wanted) is not kept.
export const newSounds = () => ({buffers: new Map(), peaks: new Map(), loading: new Map()});
export async function decodePlanFiles(job, dir, plan, {music = false, into = newSounds()} = {}) {
  const files = [...plan.narration.map(l => l.file), ...plan.sfx.map(e => e.file), ...(music ? plan.music.map(m => m.file) : [])];
  const decoding = [...new Set(files)].filter(file => !into.buffers.has(file)).map(file => {
    if (!into.loading.has(file)) {
      const done = decodeFile(job, dir, file).then(({buffer, peak}) => {
        if (into.loading.get(file) !== done) return;
        into.buffers.set(file, buffer);
        into.peaks.set(file, peak);
        into.loading.delete(file);
      }, error => {
        if (into.loading.get(file) === done) into.loading.delete(file);
        throw error;
      });
      into.loading.set(file, done);
    }
    return into.loading.get(file);
  });
  await Promise.all(decoding);
  return into;
}

// The mix the desktop produced, decoded at the render's rate: {channels, rate}, each channel a copy the caller owns (the decoded buffer is let go).
export async function decodeProducedMix(job, dir) {
  const bytes = await (await readFile(dir, job.mix)).arrayBuffer();
  const buffer = await decode(bytes).catch(() => { throw new Error('This browser cannot decode the produced mix.'); });
  return {channels: channelsOf(buffer).map(data => data.slice()), rate: buffer.sampleRate};
}

// The proxy file's own sound decoded at a low rate, for the offline check (the caller has checked its size).
export async function decodeProxy(file) {
  return new OfflineAudioContext(2, 1, PROXY_RATE).decodeAudioData(await file.arrayBuffer())
    .catch(() => { throw new Error('This browser cannot decode the footage sound for the check.'); });
}

// An AudioBuffer of `channels` (Float32Arrays) at `rate`.
export function toBuffer(channels, rate) {
  const buffer = new AudioBuffer({length: channels[0].length, numberOfChannels: channels.length, sampleRate: rate});
  channels.forEach((data, c) => buffer.copyToChannel(data, c));
  return buffer;
}

// Samples [first, last) of `buffer` at `rate` times the speed, the pitch kept: the way the final changes a speed.
export function stretched(buffer, first, last, rate) {
  const channels = channelsOf(buffer).map(data => data.subarray(first, last));
  return toBuffer(stretch(channels, rate), buffer.sampleRate);
}

const stretchedPieces = new Map();                 // proxy + source range + rate -> the stretched sound, kept between renders

// Each speed-changed piece of the original's sound that plays within [from, to), cut from the decoded `proxy` and
// stretched once (kept for the next render of the same proxy; what that render does not use is let go):
// Map(piece -> {buffer: the piece's whole output, start: 0}). A piece past the end of the sound is refused by name.
export function stretchPieces(plan, {proxy, proxyKey}, from, to) {
  if (!proxyKey) throw new Error('A speed-changed piece needs to know which footage file its sound is from (proxyKey).');
  const made = new Map(), used = new Set(), rate = proxy.sampleRate;
  for (const piece of plan.original.pieces.filter(p => p.rate !== 1 && p.to > from && p.from < to)) {
    const first = Math.round(piece.source * rate), last = Math.min(proxy.length, Math.round((piece.source + (piece.to - piece.from) * piece.rate) * rate));
    if (last - first < 1) throw new Error(`The footage sound ends before ${piece.source} s, where the piece at ${piece.from} s of the cut starts.`);
    const key = `${proxyKey}|${first}|${last}|${piece.rate}`;
    if (!stretchedPieces.has(key)) stretchedPieces.set(key, stretched(proxy, first, last, piece.rate));
    used.add(key);
    made.set(piece, {buffer: stretchedPieces.get(key), start: 0});
  }
  for (const key of [...stretchedPieces.keys()].filter(k => !used.has(k))) stretchedPieces.delete(key);
  return made;
}

// Where a take at `tempo` is held in a `buffers` map (a file taken at two tempos is two sounds).
const takeKey = (file, tempo) => tempo === 1 ? file : `${file}@${tempo}`;

// `buffers` with the take of each narration line that plays within [from, to) at its tempo (pitch kept), each stretched
// once while `takes` (takeKey -> its stretched take) keeps it; the event loop gets its turn after each stretch.
async function atTempo(plan, buffers, from, to, takes) {
  const out = new Map(buffers);
  for (const line of plan.narration.filter(l => l.tempo !== 1 && l.end > from && l.start < to)) {
    const key = takeKey(line.file, line.tempo), buffer = buffers.get(line.file);
    if (!takes.has(key) && buffer) {
      takes.set(key, stretched(buffer, 0, buffer.length, line.tempo));
      await yieldNow();
    }
    if (takes.has(key)) out.set(key, takes.get(key));
  }
  return out;
}

// The mix of [from, to) rendered offline from the same graph: {channels: [left, right], rate}. `sources`
// as `schedule` takes them, with `proxy` for the original (and `proxyKey`, which file it is), and `takes` (a Map kept
// by the caller across its calls: see `atTempo`); the speed-changed pieces and the narration lines at another tempo
// are stretched here. `rate`: the context's, and the result's.
export async function renderOffline(plan, sources, from, to, rate = OFFLINE_RATE) {
  const refused = checkable(to - from, 0);
  if (refused) throw new Error(refused);
  sources = {...sources, buffers: await atTempo(plan, sources.buffers, from, to, sources.takes || new Map())};
  if (sources.proxy) sources.stretched = stretchPieces(plan, sources, from, to);
  const lead = 2 * LOOK_AHEAD_S, count = Math.round((to - from) * rate);
  const ctx = new OfflineAudioContext(2, count + Math.round(lead * rate), rate);
  await ctx.audioWorklet.addModule(WORKLET_URL);
  const chain = buildChain(ctx, ctx.destination);
  tuneChain(chain, plan);
  schedule(ctx, plan, sources, from, to, lead, chain);
  const rendered = await ctx.startRendering(), skip = Math.round(lead * rate);
  return {channels: [0, 1].map(c => rendered.getChannelData(c).slice(skip, skip + count)), rate};
}

// ---- the live engine ---
// What is decoded and held is only what plays within BEHIND_S behind the heard time and LOOKAHEAD_S ahead:
// the plan says where each narration line and music section begins and ends.

export class Engine {
  constructor(job, dir, onProblem) {
    Object.assign(this, {job, dir, onProblem, onStop: () => {}, plan: null, planKey: null, ctx: null, chain: null,
                         element: null, silent: false, at: 0, started: null, playing: false, scheduledTo: null,
                         chunks: [], run: 0, effects: newSounds(), loadingEffects: Promise.resolve(),
                         voices: new Map(), said: new Set(), fixedLatency: null, reference: null});
  }

  // A browser that cannot run the audio graph (no AudioWorklet, an insecure page, a blocked module) leaves the
  // engine silent: the job still opens, the reason is said once here and `play` says playback is off.
  async open() {
    try {
      this.ctx = new AudioContext({latencyHint: 'interactive'});
      await this.ctx.audioWorklet.addModule(WORKLET_URL);
      this.chain = buildChain(this.ctx, this.ctx.destination);
    } catch (error) {
      this.silent = true;
      this.onProblem(`${NO_AUDIO} (${error.message})`);
    }
  }
  close() {
    this.pause();                                          // a play still waiting on the context ends there
    return this.ctx && this.ctx.close().catch(() => {});
  }

  // The proxy video's sound enters the graph (once): the element's own output goes silent.
  attach(video) { if (!this.silent) this.element = this.ctx.createMediaElementSource(video); }

  // Seconds the sound takes from the graph to the ear; a test may set it.
  get latency() {
    return this.fixedLatency ?? clamp(finite(this.ctx.outputLatency) + finite(this.ctx.baseLatency), [0, MAX_LATENCY_S]);
  }
  set latency(seconds) { this.fixedLatency = seconds; }

  time() { return this.playing ? heardTime(this.at, this.ctx.currentTime, this.started, this.latency) : this.at; }

  // What is heard: this page's mix, or the produced mix (a decoded file) played through the same context from the
  // same clock, the page's mix muted meanwhile. The produced mix is for comparing by ear only: it runs past no
  // limiter or lift of the plan's.
  get source() { return this.reference ? 'produced' : 'page'; }
  async playReference(blob) {
    if (this.silent) throw new Error(NO_AUDIO);
    this.reference = await decode(await blob.arrayBuffer()).catch(() => { throw new Error('This browser cannot decode the produced mix.'); });
    return this.switched();
  }
  stopReference() {
    this.reference = null;
    return this.switched();
  }
  // The other source from the second that plays once it can start, the clock running on.
  switched() { return this.playing && this.started !== null ? this.reschedule() : Promise.resolve(); }

  // The plan changed. The same content changes nothing; otherwise the effect sounds are decoded (once each)
  // and, while playing, what is scheduled is replaced from where the sound can next start, the clock
  // running on. Resolves once that is done.
  setPlan(plan) {
    const key = JSON.stringify(plan);
    if (key === this.planKey) return Promise.resolve();
    this.planKey = key;
    this.plan = plan;
    if (this.silent) return Promise.resolve();
    tuneChain(this.chain, plan);
    const wanted = new Set(plan.sfx.map(e => e.file));
    for (const sounds of Object.values(this.effects))
      for (const file of [...sounds.keys()].filter(f => !wanted.has(f))) sounds.delete(file);
    this.loadingEffects = decodePlanFiles(this.job, this.dir, {narration: [], music: [], sfx: plan.sfx}, {into: this.effects})
      .catch(error => this.onProblem(error.message));
    return this.playing && this.started !== null ? this.reschedule() : Promise.resolve();
  }

  // Playing from output second `at`. A browser that will not run its audio, or any failure while
  // scheduling, stops playback with the reason (`onStop`).
  async play(at) {
    const run = ++this.run;
    this.stopSound();
    if (this.silent) {
      this.at = at;
      return this.onStop(NO_AUDIO);
    }
    Object.assign(this, {playing: true, at, started: null});
    this.said.clear();
    try {
      if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
      if (this.ctx.state !== 'running') return this.fail(NO_AUDIO);
      let key;
      do {
        key = this.planKey;
        await Promise.all([this.loadingEffects, this.fetch(at, at + CHUNK_S)]);
      } while (key !== this.planKey && run === this.run);
      if (run !== this.run) return;                     // paused or played elsewhere meanwhile
      this.started = this.ctx.currentTime + START_MARGIN_S;
      this.scheduledTo = at;
      this.extend();
    } catch (error) {
      if (run === this.run) this.fail(error.message);
    }
  }

  // The sound of a changed plan, from the second that plays once it can start; `started` is not touched, so the
  // heard time goes on.
  async reschedule() {
    const run = ++this.run;
    try {
      if (this.ctx.state !== 'running') return this.fail(NO_AUDIO);
      const ahead = this.time() + START_MARGIN_S;
      await Promise.all([this.loadingEffects, this.fetch(ahead, ahead + CHUNK_S)]);
      if (run !== this.run) return;
      this.stopSound();
      const from = this.at + (this.ctx.currentTime + START_MARGIN_S - this.started);
      this.scheduledTo = from;
      this.extend();
    } catch (error) {
      if (run === this.run) this.fail(error.message);
    }
  }

  pause() {
    this.run++;
    this.at = this.time();
    this.playing = false;
    this.started = null;
    this.stopSound();
  }
  // Playback stops where it is and the player is told why.
  fail(message) {
    if (!this.playing) return;
    this.pause();
    this.onStop(message);
  }
  // Moves the playhead; playing, the sound starts again there.
  seek(t) {
    if (this.playing) return this.play(t);
    this.at = t;
    return Promise.resolve();
  }

  // Once per animation frame: schedules the next stretch when the heard time nears the end of what is
  // scheduled, starts decoding what is about to play, lets go of what has played.
  follow() {
    if (!this.playing || this.started === null) return;
    try {
      if (this.ctx.state !== 'running') return this.fail(NO_AUDIO);
      const heard = this.time();
      if (heard + EXTEND_S > this.scheduledTo && this.scheduledTo < this.plan.duration) this.extend();
      this.fetch(heard, heard + LOOKAHEAD_S);
      for (const chunk of this.chunks.filter(c => c.to < heard - 1)) this.drop(chunk);
    } catch (error) {
      this.fail(error.message);
    }
  }

  extend() {
    const from = this.scheduledTo, to = Math.min(from + CHUNK_S, this.plan.duration);
    if (to - from < 1e-6) return;
    if (this.reference) return this.extendReference(from);
    const buffers = new Map(this.effects.buffers);
    for (const item of this.voiceItems()) {
      const held = this.voices.get(item.key);
      if (held && held.buffer) buffers.set(item.key, held.buffer);
      else if (!(held && held.failed) && item.end > from && item.begin < to && !this.said.has(item.id)) {
        this.said.add(item.id);
        this.onProblem(`${item.kind} ${item.id} was not ready: it starts late`);
      }
    }
    const made = schedule(this.ctx, this.plan, {buffers, peaks: this.effects.peaks, element: this.element}, from,
                          to, this.started + (from - this.at), this.chain);
    this.chunks.push({to, made});
    this.scheduledTo = to;
  }

  // The produced mix from output second `from` to its end, in one go.
  extendReference(from) {
    const node = this.ctx.createBufferSource(), when = this.started + (from - this.at), now = this.ctx.currentTime;
    node.buffer = this.reference;
    node.connect(this.ctx.destination);
    node.start(Math.max(when, now), from + Math.max(0, now - when));
    this.chunks.push({to: this.plan.duration, made: [node]});
    this.scheduledTo = this.plan.duration;
  }

  // The narration takes and music tracks with where they play.
  voiceItems() {
    return [...this.plan.narration.map(line => ({kind: 'narration', id: line.id, file: line.file, begin: line.start, end: line.end, tempo: line.tempo})),
            ...this.plan.music.map(m => ({kind: 'music', id: m.id, file: m.file, begin: m.from, end: m.to, tempo: 1}))]
      .map(item => ({...item, key: takeKey(item.file, item.tempo)}));
  }

  // Decodes what plays within [from, to) and is not decoded, and resolves once all of it is (a decode already
  // under way is waited for); lets go of what ended before `from`.
  fetch(from, to) {
    if (this.reference) return Promise.resolve();                // the produced mix is one buffer: nothing to decode
    const items = this.voiceItems().filter(item => item.end > from - BEHIND_S), keep = new Set(items.map(item => item.key));
    for (const key of [...this.voices.keys()].filter(k => !keep.has(k))) this.voices.delete(key);
    return Promise.all(items.filter(item => item.begin < to).map(item => {
      if (!this.voices.has(item.key)) {
        const held = {buffer: null};
        held.loading = decodeFile(this.job, this.dir, item.file).then(({buffer}) => { held.buffer = item.tempo === 1 ? buffer : stretched(buffer, 0, buffer.length, item.tempo); },
          error => { held.failed = true; this.onProblem(error.message); });          // kept empty: not tried again until it is out of reach
        this.voices.set(item.key, held);
      }
      return this.voices.get(item.key).loading;
    }));
  }

  drop(chunk) {
    release(chunk.made, this.element);
    this.chunks.splice(this.chunks.indexOf(chunk), 1);
  }
  stopSound() {
    for (const chunk of [...this.chunks]) this.drop(chunk);
    this.scheduledTo = null;
  }
}
