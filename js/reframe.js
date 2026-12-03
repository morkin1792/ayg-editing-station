// How footage of another shape than the video is framed, as the desktop
// frames it: a much wider clip cropped to a window that follows the main
// subject of each shot (the subject's boxes the desktop located, shipped in
// `data/reframe.json`), a much narrower one shown whole over its own
// colours (the wash), any other fitted. The window path is worked out over
// all of a shot that plays: a cut that plays more of a shot moves its
// samples, and a sample the desktop never located is named (`missing`):
// Produce locates it (paid). Pure: no DOM.
import {isHold, round3, roundHalfEven} from './remap.js';

const SAMPLE_S = 1.0;             // a subject sample every this many seconds of a shot...
const COARSE = 4;                        // ...every 4th located first, the ones between where it moved
const DEADZONE = 0.05;                   // of the frame width: a smaller move is held still
const MAX_SPEED = 0.35;                  // of the frame width per second
const TOO_WIDE = 2.0;                    // a subject this many windows wide cannot be followed
const MISMATCH = 1.3;                    // a clip this much wider or narrower than the video is reframed

// 'follow' when the clip is much wider than the video, 'wash' when much narrower, 'fit' otherwise.
export function frameMode([cw, ch], [w, h]) {
  const ratio = (cw / ch) / (w / h);
  return ratio > MISMATCH ? 'follow' : ratio < 1 / MISMATCH ? 'wash' : 'fit';
}

// Python's f"{t:.1f}": the key the desktop's locate cache names a sample
// by. A double is exactly halfway between two tenths only at a quarter
// (x.25, x.75), where Python goes to the even digit; toFixed rounds every
// other value as Python does.
export function sampleKey(t) {
  if (Number.isInteger(t * 4) && !Number.isInteger(t * 2)) {
    const r = Math.round(t * 10);
    return ((r % 2 ? r - 1 : r) / 10).toFixed(1);
  }
  return t.toFixed(1);
}

function glide(points) {
  const out = [];
  for (let [t, c] of points) {
    if (out.length) {
      const [pt, pc] = out[out.length - 1];
      if (Math.abs(c - pc) < DEADZONE) c = pc;
      const step = MAX_SPEED * (t - pt);
      c = Math.max(pc - step, Math.min(pc + step, c));
    }
    out.push([t, c]);
  }
  return out;
}

const moved = (a, b) => !(a && b) || Math.abs((a[0] + a[2]) - (b[0] + b[2])) / 2 > DEADZONE;

// The centre on `path` [[clip second, centre]] at t, held before the first point and after the last.
export function at(path, t) {
  if (t <= path[0][0]) return path[0][1];
  for (let i = 0; i + 1 < path.length; i++) {
    const [t0, c0] = path[i], [t1, c1] = path[i + 1];
    if (t < t1) return c0 + (c1 - c0) * (t - t0) / (t1 - t0);
  }
  return path[path.length - 1][1];
}

function merged(spans) {
  const out = [];
  for (const [lo, hi] of [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (out.length && lo <= out[out.length - 1][1] + 1e-3) out[out.length - 1][1] = Math.max(out[out.length - 1][1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

// The clip second a shot is framed at while the desktop's `piece` (remap.js'
// desktopPiece: {seg, clip, local, end}) plays and the footage shows
// collection second `t`: a hold's own frame; else `t` kept inside the
// piece (playing, the footage runs a little ahead of the clock or behind
// it, past the stretch whose subject the desktop located, or into the next
// clip of the collection).
export const framedAt = ({seg, clip, local, end}, t) => isHold(seg) ? local
  : Math.min(Math.max(t - clip.offset, local), end);

// One project's framing. `clips`: [{offset, duration, resolution}] of the
// collection; `boxes`: {clip index: {sample key: box | null}} (the desktop's
// locates); `cuts`: the shot changes (collection seconds); `out`: the
// video's [w, h]; `timeline`: what plays; `fixed`: the editor's crops
// [{source_start, source_end, centre}], a shot held at one centre whatever
// its subject does.
export class Framer {
  constructor(clips, boxes, cuts, out, timeline, fixed = []) {
    this.fixed = fixed;
    this.clips = clips;
    this.boxes = boxes;
    this.cuts = cuts || [];
    this.out = out;
    this.played = merged(timeline.filter(seg => !isHold(seg)).map(seg => [Number(seg.source_start), Number(seg.source_end)]));
    this.paths = new Map();
    this.missing = new Set();          // `${clip}@${key}` of every sample the page lacked
    this.shots = new Map();            // the shot stretches those samples belong to (one Produce locates each): [clip, from, to] in clip seconds
  }

  mode(clip) {
    const res = this.clips[clip].resolution;
    return res ? frameMode(res, this.out) : 'fit';
  }

  // The stretches [[lo, hi]] (clip seconds) the desktop cuts one piece of
  // clip `clip` into at `rate`: a followed clip split at its shot changes,
  // each split moved onto the video's frame grid (`fps`) counted from `lo`,
  // one within 0.2 s of the piece's ends or of the split before not made.
  ranges(clip, lo, hi, rate, fps) {
    if (this.mode(clip) !== 'follow') return [[lo, hi]];
    const offset = this.clips[clip].offset, frame = rate / fps, bounds = [lo];
    for (let cut of this.cuts.map(c => c - offset).sort((a, b) => a - b)) {
      cut = lo + roundHalfEven((cut - lo) / frame) * frame;
      if (bounds[bounds.length - 1] + 0.2 < cut && cut < hi - 0.2) bounds.push(cut);
    }
    bounds.push(hi);
    return bounds.slice(1).map((b, k) => [bounds[k], b]);
  }

  // The follow crop's centre at clip second `t` of clip `clip`, or null where it is fitted or washed.
  centre(clip, t) {
    if (this.mode(clip) !== 'follow') return null;
    const path = this.path(clip, t, t);
    return path ? at(path, t) : null;
  }

  // The shot around clip second t of clip `clip`, in collection seconds:
  // between the shot changes on either side, inside the clip.
  shotAt(clip, t) {
    const {offset, duration} = this.clips[clip], at = offset + t;
    return [Math.max(offset, ...this.cuts.filter(c => c <= at)), Math.min(offset + duration, ...this.cuts.filter(c => c > at))];
  }

  path(clip, a, b) {
    const {offset, duration} = this.clips[clip], mid = offset + (a + b) / 2;
    const override = this.fixed.find(f => f.source_start - 1e-3 <= mid && mid <= f.source_end + 1e-3);
    if (override) return [[a, override.centre]];
    let [lo, hi] = this.played.find(([s, e]) => s - 1e-3 <= mid && mid <= e + 1e-3) || [offset + a, offset + b];
    lo = Math.max(lo, offset, ...this.cuts.filter(c => c <= mid)) - offset;
    hi = Math.min(hi, offset + duration, ...this.cuts.filter(c => c > mid)) - offset;
    const key = `${clip}|${round3(lo)}|${round3(hi)}`;
    if (!this.paths.has(key)) {
      const before = this.missing.size;
      this.paths.set(key, this.follow(clip, lo, hi));
      if (this.missing.size > before) this.shots.set(key, [clip, lo, hi]);
    }
    return this.paths.get(key);
  }

  sample(clip, t) {
    const found = (this.boxes[clip] || {})[sampleKey(t)];
    if (found === undefined) { this.missing.add(`${clip}@${sampleKey(t)}`); return null; }
    return found;
  }

  follow(clip, lo, hi) {
    const steps = Math.max(1, roundHalfEven((hi - lo) / SAMPLE_S));
    const grid = Array.from({length: steps}, (_, i) => lo + (hi - lo) * (i + 0.5) / steps);
    const coarse = [...new Set([...Array.from({length: Math.ceil(steps / COARSE)}, (_, k) => k * COARSE), steps - 1])].sort((a, b) => a - b);
    const found = new Map(coarse.map(i => [i, this.sample(clip, grid[i])]));
    for (let k = 0; k + 1 < coarse.length; k++)
      if (moved(found.get(coarse[k]), found.get(coarse[k + 1])))
        for (let i = coarse[k] + 1; i < coarse[k + 1]; i++) found.set(i, this.sample(clip, grid[i]));
    const [cw, ch] = this.clips[clip].resolution, window = (this.out[0] / this.out[1]) / (cw / ch);
    const located = [...found.keys()].sort((a, b) => a - b).filter(i => found.get(i)).map(i => [grid[i], found.get(i)]);
    const every = Array.from({length: steps}, (_, i) => found.has(i) ? found.get(i) : found.get(Math.max(...coarse.filter(c => c < i))));
    const followable = every.filter(box => box && box[2] - box[0] <= window * TOO_WIDE);
    if (followable.length * 2 < steps) return null;
    return glide(located.map(([t, box]) => [t, (box[0] + box[2]) / 2]));
  }
}
