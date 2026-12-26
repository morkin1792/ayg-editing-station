// How footage is framed in the video, as the desktop frames it. One scale
// says how much of a picture shows (`viewPixels`): zoom 0 is the whole
// picture, over its own colours (the wash) where it leaves the frame empty;
// zoom 1 is the picture just covering the whole frame; more is closer. The
// view has a centre, which may glide. A clip with a zoom of its own (the
// editor's `seg.zoom`) shows at it, round its own point (`seg.at`) or
// following its subject. Any other is framed the project's way
// (`metadata.wide_footage`): a much wider clip always zoomed, 'fill' at
// zoom 1 round the main subject of each shot (the subject's boxes the
// desktop located, shipped in `data/reframe.json`) and round its middle
// where no subject can be followed, 'part' its sides cut a bit, 'smart'
// following where it can and cutting the sides where it cannot; a much
// narrower one whole over the wash; any other fitted. The window path is worked out over
// all of a shot that plays: a cut that plays more of a shot moves its
// samples, and a sample the desktop never located is named (`missing`):
// Produce locates it (paid). Pure: no DOM.
import {END_MARGIN_S, isHold, round3, roundHalfEven, shotAround} from './remap.js';

const SAMPLE_S = 1.0;             // a subject sample every this many seconds of a shot...
const COARSE = 4;                        // ...every 4th located first, the ones between where it moved
const DEADZONE = 0.05;                   // of the frame width: a smaller move is held still
const MAX_SPEED = 0.35;                  // of the frame width per second
const TOO_WIDE = 2.0;                    // a subject this many windows wide cannot be followed
const MISMATCH = 1.3;                    // a clip this much wider or narrower than the video is reframed
const PART_HEIGHT = 0.60;                // of the frame's height: what a wider picture cut at the sides covers

// 'follow' when the clip is much wider than the video, 'wash' when much narrower, 'fit' otherwise.
export function frameMode([cw, ch], [w, h]) {
  const ratio = (cw / ch) / (w / h);
  return ratio > MISMATCH ? 'follow' : ratio < 1 / MISMATCH ? 'wash' : 'fit';
}

// A clip's own zoom (`seg.zoom`, the editor's): 0 to this.
export const ZOOM_MAX = 4;
const even = value => Math.trunc(value / 2 + 1e-6) * 2;        // down to an even whole number, a float's dust aside

// How a picture of `clip` [w, h] shows in a frame `out` [w, h] at `zoom`:
// [[kept width, kept height] of the picture in its own pixels, [width,
// height, left, top] of the frame it covers], whole even pixels as the
// desktop crops and lays it (its size in the frame to the nearest one).
export function viewPixels([cw, ch], [w, h], zoom) {
  const fit = Math.min(w / cw, h / ch), fill = Math.max(w / cw, h / ch);
  const scale = zoom <= 1 ? fit + zoom * (fill - fit) : fill * zoom;
  const rw = Math.min(w, Math.trunc(cw * scale / 2 + 0.5) * 2), rh = Math.min(h, Math.trunc(ch * scale / 2 + 0.5) * 2);
  return [[Math.min(cw, even(w / scale)), Math.min(ch, even(h / scale))], [rw, rh, even((w - rw) / 2), even((h - rh) / 2)]];
}

// The zoom of a wider picture "cut at the sides a bit": the one at which it
// covers PART_HEIGHT of the frame's height; 0 when the whole picture already covers that much, or has the frame's shape.
export function partZoom([cw, ch], [w, h]) {
  const fit = Math.min(w / cw, h / ch), fill = Math.max(w / cw, h / ch);
  return fill - fit > 1e-9 ? Math.max(0, (even(PART_HEIGHT * h) / ch - fit) / (fill - fit)) : 0;
}

// [window, rect] of a picture shown at `zoom` round (cx, cy) (shares of
// its width and height, kept inside it): the part of the picture shown
// (x0, y0, x1, y1 shares of it) over the part of the frame it covers (shares of the frame); its corner where ffmpeg's
// crop puts it on 4:2:0 footage: the nearest pixel (half to even, as its lrint), then down to an even one.
export function viewFrame(clip, out, zoom, cx, cy) {
  const [[kw, kh], [rw, rh, left, top]] = viewPixels(clip, out, zoom), [cw, ch] = clip, [w, h] = out;
  const corner = (c, side, kept) => even(roundHalfEven(Math.min(Math.max(c * side - kept / 2, 0), side - kept)));
  const x0 = corner(cx, cw, kw) / cw, y0 = corner(cy, ch, kh) / ch;
  return [[x0, y0, x0 + kw / cw, y0 + kh / ch], [left / w, top / h, (left + rw) / w, (top + rh) / h]];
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
// video's [w, h]; `timeline`: what plays; `wide`: how a much wider clip is
// framed ('fill', 'part' or 'smart') where it has no zoom of its own; `fixed`: the editor's crops
// [{source_start, source_end, centre}], a shot held at one centre whatever
// its subject does.
export class Framer {
  constructor(clips, boxes, cuts, out, timeline, wide, fixed = []) {
    this.wide = wide;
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
  // clip `clip` into: a followed clip split at its shot changes, one within
  // 0.2 s of the piece's ends or of the split before not made.
  ranges(clip, lo, hi) {
    if (this.mode(clip) !== 'follow') return [[lo, hi]];
    const offset = this.clips[clip].offset, bounds = [lo];
    for (const cut of this.cuts.map(c => c - offset).sort((a, b) => a - b))
      if (bounds[bounds.length - 1] + 0.2 < cut && cut < hi - 0.2) bounds.push(cut);
    bounds.push(hi);
    return bounds.slice(1).map((b, k) => [bounds[k], b]);
  }

  // Whether clip `clip` is plainly fitted in segment `seg`: close to the video's shape, no zoom of its own.
  fitted(clip, seg) { return (seg || {}).zoom == null && this.mode(clip) === 'fit'; }

  // How the stretch [a, b] of clip `clip` (or the frame a === b) is framed in
  // segment `seg`: [zoom, [[clip second, centre x]], centre y], or null when
  // it is plainly fitted (as the desktop plans it).
  plan(clip, a, b, seg) {
    if (this.fitted(clip, seg)) return null;
    seg = seg || {};
    const mode = this.mode(clip), middle = [[a, 0.5]];
    if (seg.zoom != null) {
      if (seg.at) return [Number(seg.zoom), [[a, Number(seg.at[0])]], Number(seg.at[1])];
      return [Number(seg.zoom), (mode === 'follow' ? this.path(clip, a, b) : null) || middle, 0.5];
    }
    if (mode === 'wash') return [0, middle, 0.5];
    const path = this.path(clip, a, b, this.wide !== 'part');
    if (path !== null || this.wide === 'fill') return [1, path || middle, 0.5];
    return [partZoom(this.clips[clip].resolution, this.out), middle, 0.5];
  }

  // The one of its `ranges` in which segment `seg` plays clip second `t` of
  // clip `clip`; the frame alone for a hold, or with no segment.
  stretch(clip, t, seg) {
    if ((seg || {}).source_start == null) return [t, t];
    const {offset, duration} = this.clips[clip];
    const parts = this.ranges(clip, Math.max(Number(seg.source_start) - offset, 0), Math.min(Number(seg.source_end) - offset, duration));
    return parts.find(([, b]) => t < b - END_MARGIN_S) || parts[parts.length - 1];
  }

  // [zoom, centre x, centre y] of what clip `clip` shows at clip second `t`
  // in segment `seg`, or null when it is plainly fitted: the framing of the
  // whole stretch [a, b] it plays in, as the desktop cuts it (a shot change
  // too near a stretch's end to split it shows in the stretch's own crop).
  view(clip, t, seg, [a, b] = this.stretch(clip, t, seg)) {
    const plan = this.plan(clip, a, b, seg);
    return plan && [plan[0], at(plan[1], t), plan[2]];
  }

  // The shot around clip second t of clip `clip`, in collection seconds:
  // between the shot changes on either side, inside the clip.
  shotAt(clip, t) {
    const {offset, duration} = this.clips[clip];
    return shotAround(this.cuts, offset + t, offset, offset + duration);
  }

  // Clip second `t` of clip `clip`, in collection seconds, off its shot's
  // edges: a time on a shot change is in both shots' crops and stretches,
  // and shows the new shot.
  inShot(clip, t) {
    const [first, last] = this.shotAt(clip, t);
    return Math.min(Math.max(this.clips[clip].offset + t, first + END_MARGIN_S), last - END_MARGIN_S);
  }

  // The window path [[clip second, centre]] through the shot stretch that
  // [a, b] plays in: the editor's crop of the shot, else (with `locate`) the
  // located subject's; null when the subject cannot be followed in most of it.
  path(clip, a, b, locate = true) {
    const {offset} = this.clips[clip], [first, last] = this.shotAt(clip, (a + b) / 2);
    const mid = this.inShot(clip, (a + b) / 2);
    const override = this.fixed.find(f => f.source_start - 1e-3 <= mid && mid <= f.source_end + 1e-3);
    if (override) return [[a, override.centre]];
    if (!locate) return null;
    let [lo, hi] = this.played.find(([s, e]) => s - 1e-3 <= mid && mid <= e + 1e-3) || [offset + a, offset + b];
    [lo, hi] = [Math.max(lo, first) - offset, Math.min(hi, last) - offset];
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
