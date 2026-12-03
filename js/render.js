// The final video: every output frame drawn by the compositor from the
// shipped footage, converted to tv-range I420, encoded, with the mixed sound,
// into one MP4 written straight to a file.
import {Compositor, setupCompositor} from './compositor.js';
import {finalFrames, stretchList} from './finalplan.js';
import {CHUNK_S, chunks, finalSources, renderFinalAudio} from './finalaudio.js';
import {toBuffer} from './audio.js';
import {CONTEXT_LOST, showsLook} from './glfx.js';
import {CANNOT_RENDER, ENCODER, cannotRender, encodingOf, loadMedia, renderCaps} from './media.js';
import {desktopPieces} from './remap.js';
import {mixPlan, producedPlan} from './mixplan.js';
import {producesFirst} from './pending.js';
import {removeFile} from './store.js';
import {cuesHash} from './sha256.js';
import {rgbaToI420} from './yuv.js';
import {yieldNow} from './yieldnow.js';

export const FINAL_FILE = 'render/final.mp4';
// Why a browser without WebGL2 cannot render a project that grades (the Render button says it too).
export const NEEDS_WEBGL2 = CANNOT_RENDER + 'WebGL2 (this project grades its footage)';
const TV_BT709 = {primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false};
const YIELD_EVERY = 8;

// The sentence for stretches the shipped footage does not hold, [{clip, from, to}] (the Render button says it too).
export const describe = (missing, margin) => (missing.length === 1 ? 'This stretch is' : 'These stretches are') + ' not in the shipped footage: '
  + stretchList(missing) + `. Ask for the project to be exported again with more than ${margin} s of footage around the cuts.`;

// A wake-up for one side of a hand-over.
function gate() {
  let wake = null;
  return {wait: () => new Promise(resolve => { wake = resolve; }), open: () => { wake?.(); wake = null; }};
}

// The AAC encoder starts its output with this many samples of priming, and the file's writer keeps them as real sound
// (it writes no edit list), so a player hears the mix that long late. The mix is handed over that many samples ahead
// instead: its first samples are dropped and as many of silence close it, so the decoded sound meets the picture.
const AAC_PRIMING_SAMPLES = 1024;

// The final's sound, handed over chunk by chunk (`size` seconds each): the measuring pass runs in full at the start
// (`measured()`: it needs the whole mix), then `next(k)` has chunk k mixed with the lift and added to the audio source,
// so each chunk of sound follows the frames of the same seconds. `onStage` hears the stages the sound goes through.
// `stop()` ends it (the render failed or was cancelled) and waits.
function soundByChunk({plan, sources, duration, size, rate, target, signal, audio, onStage}) {
  const toMain = gate(), toSound = gate(), own = new AbortController();
  let wanted = -1, added = 0, width = 2, mixing = false, ended = null;
  const run = renderFinalAudio({plan, sources, duration, size, rate, target, signal: AbortSignal.any([signal, own.signal]),
    onStage: stage => { mixing = stage === 'Mixing the sound'; onStage(stage); toMain.open(); },
    onChunk: async channels => {
      width = channels.length;
      await audio.add(toBuffer(added === 0 ? channels.map(data => data.subarray(AAC_PRIMING_SAMPLES)) : channels, rate));
      added++;
      toMain.open();
      while (wanted < added) await toSound.wait();         // the next chunk is mixed when its frames are done
    }}).then(done => ended = {done}, error => ended = {error}).then(() => toMain.open());
  const until = async condition => {
    while (!condition()) {
      if (ended?.error) throw ended.error;
      if (ended) throw new Error('The sound ended before the video did.');
      await toMain.wait();
    }
  };
  return {
    measured: () => until(() => mixing),
    next: async k => { wanted = k; toSound.open(); await until(() => added > k); },
    // After the last chunk: the lift and the loudness measured.
    async finish() {
      wanted = Infinity;
      toSound.open();
      await run;
      if (ended.error) throw ended.error;
      await audio.add(toBuffer(Array.from({length: width}, () => new Float32Array(AAC_PRIMING_SAMPLES)), rate));
      return ended.done;
    },
    async stop() {
      own.abort();
      wanted = Infinity;
      toSound.open();
      await run;
    },
  };
}

// `pending` is what the project still has to produce, as `renderBlockers` lists it (kept in the settings). `produced`:
// whether the document's sound is the job's produced one (the sound chip's test), whose final gain per step Produce
// measured: the sound then rides it, else it is levelled here. `allowUncleaned`: the Render dialog's answer for
// stretches outside the cleaned voices. Resolves with {frames, duration, loudness, settings}; on any failure (and on
// cancel, the signal's reason) nothing is left in `dir` at FINAL_FILE.
export async function renderFinal({job, dir, doc, data, cues, uploads, mezz, writable, pending, produced, allowUncleaned = false, onProgress, signal}) {
  let comp = null, sources = null, output = null, sound = null;
  try {
    if (!Array.isArray(pending)) throw new Error('A render needs the list of what the project still has to produce.');
    if (pending.length) throw new Error(producesFirst(pending));
    // A Cancel is looked at after every step of the setup: the sound's first pass is long and must not start after one.
    signal.throwIfAborted();
    const caps = await renderCaps(encodingOf(doc, job));
    if (!caps.ok) throw new Error(cannotRender(caps));
    const {mb} = await loadMedia(), [W, H] = doc.metadata.resolution, fps = doc.metadata.fps, rules = job.rules.render;
    signal.throwIfAborted();
    doc = structuredClone(doc);                       // the render draws the document as it was when it began
    cues = structuredClone(cues);
    comp = new Compositor(new OffscreenCanvas(W, H), job, dir, data, {forFinal: true});
    let lost = false;
    const grading = await setupCompositor(comp, {job, dir, doc}, {uploads, looks: {lost: () => { lost = true; }, restored: () => {}}});
    if (!grading && showsLook(doc, job)) throw new Error(NEEDS_WEBGL2);
    signal.throwIfAborted();
    comp.setScale(1);
    comp.setDoc(doc, cues);
    const clips = job.footage.clips, missing = mezz.uncovered(desktopPieces(comp.remap, clips, fps, comp.framer));
    if (missing.length) throw new Error(describe(missing, rules.margin_s));
    const frames = finalFrames(comp.remap, clips, fps, comp.framer, clip => data.pts[clip]), duration = frames.length / fps;
    sources = finalSources({job, dir, mezz, doc, framer: comp.framer, allowUncleaned});          // refuses with the dialog's list first
    output = new mb.Output({format: new mb.Mp4OutputFormat({fastStart: false}), target: new mb.StreamTarget(writable)});
    // The other encoder options were measured on grainy footage in a headless Chromium: the latency and bitrate modes
    // and the profile code the same picture, the quantizer mode is refused, a content hint or another keyframe spacing
    // does worse on the worst frames. So only the encoder (ENCODER), the bitrate and the keyframes are set.
    let codec = null;                                 // the codec string the encoder is configured with
    const video = new mb.VideoSampleSource({...ENCODER, bitrate: rules.video_bps, keyFrameInterval: rules.keyframe_s,
      onEncoderConfig: config => { codec = config.codec; }});
    const audio = new mb.AudioBufferSource({codec: 'aac', bitrate: rules.audio_kbps * 1000});
    output.addVideoTrack(video, {frameRate: fps});
    output.addAudioTrack(audio);
    await output.start();
    signal.throwIfAborted();
    const mix = mixPlan(doc, job, comp.remap, comp.framer);
    sound = soundByChunk({plan: produced ? producedPlan(mix, job) : mix, sources, duration, size: CHUNK_S, rate: rules.audio_rate,
      target: job.rules.sound.master_lufs ?? null, signal, audio, onStage: stage => { if (stage === 'Measuring the sound') onProgress({stage}); }});
    await sound.measured();
    const micros = Math.round(1e6 / fps), parts = chunks(duration, CHUNK_S), i420 = new Uint8Array(W * H * 3 / 2);     // a frame copies its data
    let part = 0;
    for (const f of frames) {
      signal.throwIfAborted();
      const surface = await mezz.frame(f.clip, f.index);
      const pixels = await comp.finalFrame((f.j + 0.5) / fps, surface);
      if (lost) throw new Error('The render stopped. ' + CONTEXT_LOST);
      const frame = new VideoFrame(rgbaToI420(pixels.data, W, H, i420), {format: 'I420', codedWidth: W, codedHeight: H,
        timestamp: Math.round(f.j * 1e6 / fps), duration: micros, colorSpace: TV_BT709});
      const sample = new mb.VideoSample(frame);
      try { await video.add(sample); } finally { sample.close(); frame.close(); }
      if (f.j % YIELD_EVERY === 0) { onProgress({stage: 'Frames', done: f.j, of: frames.length}); await yieldNow(); }
      while (part < parts.length - 1 && f.j + 1 >= Math.round(parts[part][1] * fps)) await sound.next(part++);     // the sound of the same seconds
    }
    while (part < parts.length) await sound.next(part++);
    const loudness = await sound.finish();
    onProgress({stage: 'Writing'});
    await output.finalize();
    return {frames: frames.length, duration, loudness,
            settings: {resolution: [W, H], fps, frames: frames.length, duration,
                       video: {codec, bitrate: rules.video_bps, encoder: 'software'}, audio: {codec: 'aac', rate: rules.audio_rate, kbps: rules.audio_kbps},
                       pending, uncleaned: sources.uncleaned, cues_sha256: await cuesHash(cues)}};
  } catch (error) {
    try {
      await sound?.stop();
      if (output) await output.cancel();                // closes the stream it was given
      else await writable.abort();
    } catch (cleanup) {
      console.warn('Render clean-up failed:', cleanup);
    } finally {
      await removeFile(dir, FINAL_FILE).catch(removal => console.warn('The render could not remove its unfinished file:', removal));
    }
    throw error;
  } finally {
    try {
      await sources?.close();
    } catch (close) {
      console.warn('The render could not close its sound sources:', close);      // the render's own outcome stands
    } finally {
      comp?.release();
    }
  }
}
