// The final's sound: the mix graph (audio.js) rendered offline in chunks at the
// project's audio rate, levelled to the channel's target the way the desktop's
// levelling does (after the first limiter, before the sound effects), then
// rendered again for the encoder. A 20-minute video never holds its sound at once.
import {Meter} from './loudness.js';
import {dynamicGains, integratedOf, linearFits, measured, twoPlaces} from './loudnorm.js';
import {decodePlanFiles, newSounds, renderOffline, toBuffer} from './audio.js';
import {TimeRemap, desktopPieces, isHold} from './remap.js';
import {cleanedSlice, uncleanedSentence} from './finalplan.js';
import {SOUND_RATE, soundStream} from './mezz.js';
import {loadMedia} from './media.js';
import {readFile} from './store.js';
import {Stretcher} from './stretch.js';
import {yieldNow} from './yieldnow.js';

export const CHUNK_S = 30, LEAD_S = 0.5, MIN_TAIL_S = 1, MAX_LIFT_DB = 30;
const YIELD_WINDOWS = 32;             // a stretch gives the event loop its turn after this many windows (about 0.7 s of sound)

// [from, to] of each `size` seconds of [0, duration]; a tail under MIN_TAIL_S joins the chunk before it.
export function chunks(duration, size = CHUNK_S) {
  const out = [];
  for (let a = 0; a < duration; a += size) out.push([a, Math.min(duration, a + size)]);
  if (out.length > 1 && out.at(-1)[1] - out.at(-1)[0] < MIN_TAIL_S) { const [, end] = out.pop(); out.at(-1)[1] = end; }
  return out;
}

// The plan the levelling meters: the mix without its sound effects and before its opening fade (the desktop measures
// before the fade, which is no part of the levelling; the fade could hide a peak in the first 20 ms).
const forMeasuring = mix => ({...mix, sfx: [], levelled_fade: 0});

// The gain (dB) that brings a mix measured at `integrated` LUFS to `target`, within the lift's range; none without a
// target, or for silence, which has no loudness.
export const liftFor = (target, integrated) =>
  target === null || integrated === -Infinity ? 0 : Math.max(-MAX_LIFT_DB, Math.min(MAX_LIFT_DB, target - integrated));

// [a, b) of the mix, rendered from LEAD_S earlier so the limiters have settled by `a`.
async function chunk(plan, sources, a, b, rate) {
  const from = Math.max(0, a - LEAD_S);
  await sources.prepare(plan, from, b);
  const {channels} = await renderOffline(plan, sources, from, b, rate);
  const skip = Math.round((a - from) * rate);
  return channels.map(c => c.subarray(skip));
}

// The levels of the final (`lift_db`, or `lift_curve`: dB per `plan.lift_step`), as the desktop's two-pass loudnorm
// sets them from the first pass's measurement: one gain when it fits under the true-peak ceiling and the loudness
// range allows it (and on a mix under 3 s, too short for the dynamic mode, or a silent one, which no gain changes),
// else the dynamic mode's gain per step, whose offset is what a first dynamic pass, mixed here, falls short of the
// target by. `meter`: the mix before the levelling and before its last limiter (loudnorm measures the peaks as they are);
// `count`: the steps of the cut; `measure(plan)`: a meter of the mix of `plan` without its sound effects. The linear
// gain is found on the mix as the final limiter leaves it (Produce's measuring pass), as `integrated` says.
export async function levels(plan, meter, target, count, measure) {
  const rules = {target, tp: plan.limiters.final_db, lra: plan.lra_lu}, first = measured(meter.hops, meter.peak);
  if (target === null || meter.hops.length < 30 || !Number.isFinite(first.i) || linearFits(first, rules)) {
    const held = target !== null && first.tp > rules.tp ? await measure({...plan, lift_db: 0}) : meter;
    return {levelling: 'linear', lift_db: liftFor(target, held.integrated()), lift_curve: null, integrated: held.integrated()};
  }
  const gains = pass => dynamicGains(meter, count, plan.lift_step, {...rules, ...pass});
  const trial = await measure({...plan, lift_curve: gains({i: 0, thresh: -70, offset: 0})});
  const offset = twoPlaces(target - integratedOf(trial.hops));
  return {levelling: 'dynamic', lift_db: null, lift_curve: gains({i: first.i, thresh: first.thresh, offset}), integrated: meter.integrated()};
}

// onChunk(channels) takes each finished chunk in order; onStage names what is under way. A plan riding a lift curve
// (the unedited cut's, as Produce measured it) is mixed with it; any other is measured and levelled first.
export async function renderFinalAudio({plan, sources, duration, rate, target, size = CHUNK_S, signal, onChunk, onStage}) {
  const measure = async mix => {
    const meter = new Meter(rate);
    for (const [a, b] of chunks(duration, size)) {
      signal.throwIfAborted();
      meter.push(await chunk(forMeasuring(mix), sources, a, b, rate));
    }
    return meter;
  };
  let set = {levelling: 'produced', lift_db: null, lift_curve: plan.lift_curve, integrated: null};
  if (!plan.lift_curve) {
    onStage('Measuring the sound');
    // without its last limiter, which would take the true peak loudnorm measures down to the ceiling
    const meter = await measure({...plan, lift_db: 0, limiters: {...plan.limiters, final_db: 0}});
    set = await levels(plan, meter, target, Math.ceil(duration / plan.lift_step - 1e-9), measure);
  }
  onStage('Mixing the sound');
  for (const [a, b] of chunks(duration, size)) {
    signal.throwIfAborted();
    await onChunk(await chunk({...plan, lift_db: set.lift_db ?? 0, lift_curve: set.lift_curve}, sources, a, b, rate));
  }
  return {levelling: set.levelling, lift_db: set.lift_db, integrated: set.integrated};
}

const inSpan = (begin, end, from, to) => end > from && begin < to;

// Output samples [first, last) of `stream` (a Stretcher), its input taken from `sound` (a soundStream) as its windows
// want it, the event loop given its turn every YIELD_WINDOWS windows (a stretch is the long synchronous work of the sound).
async function stretchedSamples(stream, sound, first, last) {
  for (let steps = 0; stream.done < last && !stream.finished;) {
    if (stream.wanted > stream.fed) stream.feed(await sound.take(stream.fed, Math.max(stream.wanted, stream.inputFor(last))));
    else {
      stream.step();
      if (++steps % YIELD_WINDOWS === 0) await yieldNow();
    }
  }
  return stream.take(first, last);
}

// The provider the graph reads. `prepare(plan, from, to)` fills, for the pieces of the span, `stretched` (piece ->
// {buffer, start}: that piece's sound at its speed for the span it plays in, from output second `start` of the piece:
// the cleaned slice of the exported cut at that piece's place, or the shipped footage's own sound, stretched when its
// speed changed) and the decoded narration, music and sound files the span plays (the rest let go). Only the span's
// sound is read: a speed-changed piece is stretched as one stream over the chunks of a pass, kept while they play it
// (a pass that starts again, or a chunk that no longer plays it, lets it go), so its sound joins at the chunks' seams
// as one stretch of it would. `uncleaned`: the pieces of a cut whose voices are cleaned that the exported cleaned
// layer does not hold, [{clip, from, to}]; they are refused unless `allowUncleaned`, and then play the footage's own
// sound. `close()` ends the reads and lets go of the cleaned file.
export function finalSources({job, dir, mezz, doc, framer, allowUncleaned = false}) {
  const clips = job.footage.clips, cleaned = job.sound.cleaned || null, want = doc.metadata.clean_voices;
  const layer = cleaned && cleaned.method === want ? cleaned : null;       // a layer of another method, or none, cleans nothing
  const fps = doc.metadata.fps, sliceOf = (clip, local, length, rate) => layer && cleanedSlice(layer.stretches, clip, local, length, rate);
  const uncleaned = want ? desktopPieces(new TimeRemap(doc.timeline), clips, fps, framer)
    .filter(p => !isHold(p.seg) && !sliceOf(clips.indexOf(p.clip), p.local, (p.to - p.from) / fps, p.rate))
    .map(p => ({clip: clips.indexOf(p.clip), from: p.local, to: p.end})) : [];
  if (uncleaned.length && !allowUncleaned) throw new Error(uncleanedSentence(uncleaned));
  let voices = null;                                                        // the cleaned file's input and audio track, opened by the first slice
  const openVoices = async () => {
    if (!voices) {
      const {mb} = await loadMedia(), input = new mb.Input({source: new mb.BlobSource(await readFile(dir, layer.file)), formats: mb.ALL_FORMATS});
      const track = await input.getPrimaryAudioTrack();
      if (!track) throw new Error('The cleaned voices "' + layer.file + '" have no sound.');
      voices = {mb, input, track, rate: track.sampleRate};
    }
    return voices;
  };
  // piece -> {rate, sound: its sound read from its start (soundStream), stretch: a Stretcher of it at another speed},
  // while the chunks of a pass play it
  const reads = new Map();
  const openRead = async piece => {
    const slice = sliceOf(piece.clip, piece.local, piece.to - piece.from, piece.rate);
    if (slice) {
      const {mb, track, rate} = await openVoices();
      return {rate, sound: soundStream(mb, track, slice.at, slice.at + slice.length, rate, 'cleaned voices'), stretch: null};
    }
    const sound = mezz.sound(piece.clip, piece.local, piece.end);
    return {rate: SOUND_RATE, sound, stretch: piece.rate === 1 ? null : new Stretcher(sound.length, 2, piece.rate)};
  };
  // The piece's sound for output seconds [start, start + length) of it, from its first whole sample: {buffer, start}.
  // A read behind where the piece's read has got to (the next pass) starts it again.
  const pieceSound = async (piece, start, length) => {
    let read = reads.get(piece);
    const at = held => Math.floor(start * held.rate), behind = held => at(held) < (held.stretch ? held.stretch.output.start : held.sound.start);
    if (!read || behind(read)) {
      await read?.sound.close();
      reads.set(piece, read = await openRead(piece));
    }
    const first = at(read), end = Math.ceil((start + length) * read.rate) + 1;
    const channels = read.stretch ? await stretchedSamples(read.stretch, read.sound, first, Math.min(end, read.stretch.outLen))
      : await read.sound.take(first, Math.min(end, read.sound.length));
    return {buffer: toBuffer(channels, read.rate), start: first / read.rate};
  };
  // `takes`: every narration take at another tempo stays stretched for the whole render (each pass reads it again). The
  // ceiling: a 20-minute cut whose every line was sped up holds about 10 minutes of sound here; drop a take after the
  // last pass's chunks if that ever weighs.
  const sounds = newSounds(), sources = {stretched: new Map(), peaks: sounds.peaks, buffers: sounds.buffers, takes: new Map(), uncleaned,
    async prepare(plan, from, to) {
      const stretchedNow = new Map();
      for (const piece of plan.original.pieces) {
        if (!inSpan(piece.from, piece.to, from, to)) continue;
        const start = Math.max(from, piece.from) - piece.from;
        stretchedNow.set(piece, await pieceSound(piece, start, Math.min(to, piece.to) - piece.from - start));
      }
      for (const piece of [...reads.keys()].filter(p => !stretchedNow.has(p))) {
        await reads.get(piece).sound.close();
        reads.delete(piece);
      }
      sources.stretched = stretchedNow;
      // Narration and music of the span only; the sound effects are short and kept.
      const here = {narration: plan.narration.filter(l => inSpan(l.start, l.end, from, to)), music: plan.music.filter(m => inSpan(m.from, m.to, from, to)), sfx: plan.sfx};
      const files = new Set(Object.values(here).flat().map(x => x.file));
      for (const file of [...sounds.buffers.keys()].filter(f => !files.has(f))) { sounds.buffers.delete(file); sounds.peaks.delete(file); }
      await decodePlanFiles(job, dir, here, {music: true, into: sounds});
    },
    async close() {
      await Promise.all([...reads.values()].map(read => read.sound.close()));
      reads.clear();
      voices?.input.dispose();
      voices = null;
      sources.stretched = new Map();
      sources.takes.clear();
      sounds.buffers.clear();
      sounds.peaks.clear();
    }};
  return sources;
}
