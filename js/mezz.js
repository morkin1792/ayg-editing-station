// The shipped full-quality footage: frames by source index, sound by clip
// second. Frame k of a clip (an index into its real frame times) is found in
// the range file that holds it by time, with a tolerance, never by equal
// times (the file's times are the clip's, shifted by a fraction of a
// millisecond): the query lands a quarter of a frame after the frame's own
// time, inside its own interval. Two frames sharing a timestamp in the clip
// lie a tick apart in the file (as the decoder times them): the query lands
// after both, and the earlier is the file's frame before the later.
import {secondsOf} from './framepick.js';
import {loadMedia} from './media.js';
import {readFile} from './store.js';

export const SOUND_RATE = 48000;      // the shipped sound's rate
const KEYFRAME_S = 1;                 // the shipped footage's keyframe interval: skipping ahead less than this is cheaper than restarting
const BEFORE_S = 1e-6;                // under the file's tick: a time this much before a frame's is the frame before's
const AGAIN = ' Ask for the project to be exported again.';       // the next step after a shipped file that lacks what the job says it holds

// Seconds [lo, hi) of audio track `track` (its own seconds; none: silence) at `rate` (a mono sound in both of two
// channels), read in order as one read: `take(first, last)` gives samples [first, last) counted from `lo` (`length`
// in all), each decoded piece placed by its timestamp in this read; a later take starts at or after an earlier one's
// start, and what comes before it is let go. One read, not one per take: a read begun elsewhere starts its decoder
// cold and can place the samples one apart (the library's timestamp after a seek is not always on the sound's own
// grid). `close()` ends the read. A track at another rate is refused naming `what`.
export function soundStream(mb, track, lo, hi, rate, what) {
  const length = Math.round((hi - lo) * rate), reader = track ? new mb.AudioBufferSink(track).buffers(lo, hi)[Symbol.asyncIterator]() : null;
  let start = 0, data = [new Float32Array(0), new Float32Array(0)], placed = 0, ended = !reader;
  // The window [start, ...) grown to hold every sample before `end`.
  const room = end => {
    if (start + data[0].length >= end) return;
    data = data.map(kept => {
      const grown = new Float32Array(2 * (end - start));
      grown.set(kept);
      return grown;
    });
  };
  return {
    length,
    get start() { return start; },
    async take(first, last) {
      if (first < start) throw new Error(`The ${what} was read on from sample ${start}, not ${first}.`);
      last = Math.min(last, length);
      room(last);
      while (!ended && placed < last) {
        const {value, done} = await reader.next();
        if (done) { ended = true; break; }
        const {buffer, timestamp} = value;
        if (buffer.sampleRate !== rate) throw new Error('The ' + what + ' is at ' + buffer.sampleRate + ' Hz, not ' + rate + '.');
        const at = Math.round((timestamp - lo) * rate), to = Math.min(length, at + buffer.length);
        room(to);
        for (let c = 0; c < 2; c++) {
          const source = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1));
          for (let i = Math.max(0, start - at); at + i < to; i++) data[c][at + i - start] = source[i];
        }
        placed = Math.max(placed, to);
      }
      const made = data.map(c => c.slice(first - start, last - start));
      data = data.map(c => c.slice(first - start));
      start = first;
      return made;
    },
    close: async () => { ended = true; await reader?.return?.(); },
  };
}

// The pieces (the desktop's, {clip: the job's clip, local, end} in clip-local seconds) that no shipped file holds whole
// (files that touch are merged by the export). `ranges`: the shipped files' {clip, from, to}; the job's list needs no open reader.
export function uncoveredPieces(job, ranges, pieces) {
  return pieces.filter(({clip, local, end}) => {
    const index = job.footage.clips.indexOf(clip);
    return !ranges.some(r => r.clip === index && r.from - 1e-9 <= local && end <= r.to + 1e-9);
  });
}

// [{clip, from, to}] (clip index, whole seconds, widened) of those pieces; pieces starting in the same second name one
// range, to the latest end.
export function stretchesOf(job, pieces) {
  const missing = new Map();
  for (const {clip, local, end} of pieces) {
    const index = job.footage.clips.indexOf(clip), key = index + ':' + Math.floor(local), seen = missing.get(key);
    missing.set(key, {clip: index, from: Math.floor(local), to: Math.max(Math.ceil(end), seen ? seen.to : 0)});
  }
  return [...missing.values()];
}

// Why a job exported without its full-quality footage (over the export's size cap) cannot render here; '' for one with it.
export const noFootage = job => job.footage.mezz ? '' : `This job was exported without the full-quality footage (over ${job.footage.mezz_cap_gb} GB):`
  + ' render on the desktop, or export again with a smaller margin.';

// The frames are decoded as the library decodes (it takes no decoder preference): a desktop browser may decode on its
// graphics card, where every parity limit was measured on software decoding (H.264 decodes the same pixels either way).
export class Mezz {
  static async open(job, dir, ptsData) {
    if (noFootage(job)) throw new Error(noFootage(job));
    const {mb} = await loadMedia(), ranges = [];
    try {
      for (const entry of job.footage.mezz) {
        let blob;
        try { blob = await readFile(dir, entry.file); } catch (error) {
          throw new Error('The shipped footage "' + entry.file + (error.name === 'NotFoundError' ? '" is missing from this job.' : '" could not be read: ' + error.message));
        }
        const input = new mb.Input({source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS});
        ranges.push({...entry, input, video: null, audioTrack: null, run: null});
        const track = await input.getPrimaryVideoTrack();
        if (!track) throw new Error('The shipped footage "' + entry.file + '" has no video track.');
        Object.assign(ranges.at(-1), {video: new mb.VideoSampleSink(track), audioTrack: entry.audio ? await input.getPrimaryAudioTrack() : null});
      }
    } catch (error) {
      for (const range of ranges) range.input.dispose();       // the files opened before the one that failed
      throw error;
    }
    return new Mezz(job, ranges, ptsData, mb);
  }
  constructor(job, ranges, pts, mb) { Object.assign(this, {job, ranges, pts, mb}); this.surfaces = new Map(); }

  // The range holding clip-local second t of clip `clip`, or undefined.
  range(clip, t) { return this.ranges.find(r => r.clip === clip && r.from - 1e-9 <= t && t <= r.to + 1e-9); }

  // [{clip, from, to}] of the pieces' stretches no file covers (whole seconds, widened): see `uncoveredPieces`.
  uncovered(pieces) { return stretchesOf(this.job, uncoveredPieces(this.job, this.ranges, pieces)); }

  // The clip's frame `index` drawn on a surface of the range's size, which looks like a video to the compositor.
  // The surface is the clip's one: it holds this frame until the next call for the clip (an index asked twice in a
  // row, as a hold or a slow motion does, costs no decoding).
  async frame(clip, index) {
    const held = this.surfaces.get(clip);
    if (held && held.index === index) return held;
    const pts = this.pts[clip], at = secondsOf(pts, index), range = this.range(clip, at);
    if (!range) throw new Error(`Frame at ${at.toFixed(2)} s of clip ${clip + 1} is not in the shipped footage.${AGAIN}`);
    let last = index;                                 // the last frame of this time (two frames can share one)
    while (last + 1 < pts.ticks.length && pts.ticks[last + 1] === pts.ticks[index]) last++;
    const next = last + 1 < pts.ticks.length ? secondsOf(pts, last + 1) : at + 1 / this.job.footage.fps;
    let sample = await this.sample(range, at - range.from + (next - at) / 4);
    for (let k = last; k > index && sample; k--) {    // an earlier frame of a shared time: the file's frame before
      const time = sample.timestamp;
      sample.close();
      sample = await this.sample(range, time - BEFORE_S);
    }
    if (!sample) throw new Error(`The shipped footage has no frame at ${at.toFixed(2)} s of clip ${clip + 1}.${AGAIN}`);
    const [w, h] = range.size, canvas = this.surfaces.get(clip) || this.surfaces.set(clip, new OffscreenCanvas(w, h)).get(clip);
    let image;
    try {
      image = sample.toVideoFrame();
      canvas.getContext('2d').drawImage(image, 0, 0, w, h);
    } finally { image?.close(); sample.close(); }
    canvas.index = index;
    canvas.videoWidth = w; canvas.videoHeight = h; canvas.seeking = false;
    canvas.currentTime = this.job.footage.clips[clip].offset + at;      // the collection second the compositor reads
    return canvas;
  }

  // The frame of a range covering `time` (the range file's own seconds). A read that continues the range's last
  // one (the iterator of `samples(time)`) goes on from it; a jump backwards or past a keyframe interval starts a new
  // iterator, since random access decodes from the previous keyframe each time. One read is live at a time: starting
  // one on a range lets go of every other range's (its decoder and the frames it decoded ahead).
  async sample(range, time) {
    const run = range.run;
    if (run && time >= run.time && time - run.time < KEYFRAME_S) {
      for (;;) {
        const {value, done} = await run.iterator.next();
        if (done) break;
        run.time = value.timestamp + value.duration;
        if (run.time > time) return value;
        value.close();
      }
    }
    await Promise.all(this.ranges.map(stop));
    const iterator = range.video.samples(time)[Symbol.asyncIterator](), first = await iterator.next();
    range.run = first.done ? null : {iterator, time: first.value.timestamp + first.value.duration};
    return first.done ? null : first.value;
  }

  // Clip-local [lo, hi) seconds of a range's sound, read in order (`soundStream`) at 48 kHz; silence for a clip without sound.
  sound(clip, lo, hi) {
    const range = this.range(clip, lo);
    if (!range || hi > range.to + 1e-9) throw new Error(`Sound at ${lo.toFixed(2)} to ${hi.toFixed(2)} s of clip ${clip + 1} is not in the shipped footage.${AGAIN}`);
    return soundStream(this.mb, range.audioTrack, lo - range.from, hi - range.from, SOUND_RATE, `shipped sound of clip ${clip + 1}`);
  }

  // Every range's read let go and its file closed.
  async close() {
    await Promise.all(this.ranges.map(async range => {
      await stop(range);
      range.input.dispose();
    }));
    this.surfaces.clear();
  }
}

// A range's read let go, once the iterator's own clean-up has finished.
async function stop(range) {
  const run = range.run;
  range.run = null;
  await run?.iterator.return?.();
}
