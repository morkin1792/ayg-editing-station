// Collection time <-> output time, the desktop's remap ported. A
// footage timeline is an ordered list of segments: {source_start,
// source_end, rate?} plays footage, {freeze_at, duration} holds a frame.
// "Source" is COLLECTION time. The mapping is not monotonic: a hook replays
// footage, so sourceToOutput returns every output time an instant shows at.
const EPS = 1e-9;

export class TimelineError extends Error {}

// Python's round(): halves go to the even neighbour.
export function roundHalfEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r;
}

// Python's round(x, digits), which rounds the exact binary value. Ties exist
// only where x * 2^(digits + 1) is a whole number, and go to the even
// neighbour; toFixed rounds every other value the same way.
export function roundTo(x, digits) {
  x = Number(x);
  const scaled = Math.abs(x) * 10 ** digits;
  if (!(Number.isInteger(x * 2 ** (digits + 1)) && scaled % 1 === 0.5)) return Number(x.toFixed(digits));
  return Math.sign(x) * roundHalfEven(scaled) / 10 ** digits;
}

// Seconds as the desktop stores them.
export const round3 = x => roundTo(x, 3);

// Where the subtitle file puts a change of picture at output second t: half a
// frame before the output frame it rounds to, the one the picture changes on.
export const pictureEdge = (t, fps) => (roundHalfEven(t * fps) - 0.5) / fps;

// A held frame, not footage that plays.
export const isHold = seg => 'freeze_at' in seg;

// Whether two JSON values (documents, timelines, cue rows) are the same.
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function outputDuration(seg) {
  if (isHold(seg)) return Number(seg.duration);
  return (Number(seg.source_end) - Number(seg.source_start)) / Number(seg.rate ?? 1);
}

function validate(i, seg) {
  if (isHold(seg)) {
    if (!(Number(seg.duration ?? 0) > 0)) throw new TimelineError(`timeline[${i}]: freeze segment needs duration > 0`);
    if (Number(seg.freeze_at) < 0) throw new TimelineError(`timeline[${i}]: freeze_at must be >= 0`);
    return;
  }
  for (const key of ['source_start', 'source_end'])
    if (!(key in seg)) throw new TimelineError(`timeline[${i}]: missing ${key}`);
  const start = Number(seg.source_start), end = Number(seg.source_end);
  if (start < 0) throw new TimelineError(`timeline[${i}]: source_start must be >= 0`);
  if (!(end > start)) throw new TimelineError(`timeline[${i}]: source_end must be > source_start`);
  if (!(Number(seg.rate ?? 1) > 0)) throw new TimelineError(`timeline[${i}]: rate must be > 0`);
}

export class TimeRemap {
  constructor(timeline) {
    if (!timeline || !timeline.length) throw new TimelineError('timeline is empty');
    this.segments = [...timeline];
    this.outStarts = [];
    let acc = 0;
    this.segments.forEach((seg, i) => {
      validate(i, seg);
      this.outStarts.push(acc);
      acc += outputDuration(seg);
    });
    this.outEnd = acc;
  }

  outputDuration() { return this.outEnd; }

  segmentOutputRange(i) {
    const start = this.outStarts[i];
    return [start, start + outputDuration(this.segments[i])];
  }

  // [index, segment] holding output time t; the final end is inclusive.
  segmentAt(t) {
    if (t < -EPS || t > this.outEnd + EPS) throw new RangeError(`output time ${t} outside [0, ${this.outEnd}]`);
    t = Math.min(Math.max(t, 0), this.outEnd);
    for (let i = this.segments.length - 1; i >= 0; i--)
      if (t >= this.outStarts[i] - EPS) return [i, this.segments[i]];
    return [0, this.segments[0]];
  }

  outputToSource(t) {
    const [i, seg] = this.segmentAt(t);
    if (isHold(seg)) return Number(seg.freeze_at);
    const rate = Number(seg.rate ?? 1);
    return Math.min(Number(seg.source_start) + (t - this.outStarts[i]) * rate, Number(seg.source_end));
  }

  sourceToOutput(t) {
    const out = [];
    this.segments.forEach((seg, i) => {
      if (isHold(seg)) return;
      const start = Number(seg.source_start), end = Number(seg.source_end);
      if (start - EPS <= t && t < end - EPS) out.push(this.outStarts[i] + (t - start) / Number(seg.rate ?? 1));
    });
    return out;
  }

  // sourceToOutput without the times inside the opening teaser (leading
  // segments roled "hook") when the moment plays again later.
  storyTimes(t) {
    const times = this.sourceToOutput(t);
    let opening = 0;
    while (opening < this.segments.length && this.segments[opening].role === 'hook') opening++;
    if (!opening) return times;
    const story = opening < this.segments.length ? this.outStarts[opening] : Infinity;
    const later = times.filter(x => x >= story - EPS);
    return later.length ? later : times;
  }

  sourceRangeToOutput(start, end) {
    if (!(end > start)) throw new RangeError('source range end must be > start');
    const out = [];
    this.segments.forEach((seg, i) => {
      if (isHold(seg)) return;
      const s0 = Number(seg.source_start), s1 = Number(seg.source_end);
      const lo = Math.max(start, s0), hi = Math.min(end, s1);
      if (hi - lo <= EPS) return;
      const rate = Number(seg.rate ?? 1), base = this.outStarts[i];
      out.push([base + (lo - s0) / rate, base + (hi - s0) / rate]);
    });
    return out;
  }
}

// The index of the clip of the collection (`clips`: [{offset}]) that
// collection second s is in: a boundary second is the later clip's (its
// first frame), as the desktop resolves it.
export const clipIndex = (clips, s) => Math.max(0, clips.findLastIndex(c => c.offset <= s));

// A frame starting less than this before a stretch's end is past it, and a
// shot change less than this after a moment is the start of the shot the
// moment shows (times are whole milliseconds).
export const END_MARGIN_S = 0.0015;

// The part of [lo, hi] that shows the shot on screen at second `at`: up to
// the shot changes (`cuts`) on either side of it (END_MARGIN_S). One at `hi`
// itself is the next stretch's: at the end the last shot shows.
export const shotAround = (cuts, at, lo, hi) =>
  [Math.max(lo, ...cuts.filter(c => c <= at + END_MARGIN_S && c < hi)), Math.min(hi, ...cuts.filter(c => c > at + END_MARGIN_S))];

export const MIN_PIECE_S = 0.1;           // a sliver a snapped edge leaves at a clip boundary is no piece
const SWING_MIN_S = 0.3;                 // a back-and-forth hold with less of its shot to swing over is a stutter: held still

// How many seconds a back-and-forth hold at collection second `at` of `clip`
// may swing over without showing another shot (`cuts`): below zero, that far
// back; above zero, that far ahead, where the shot starts with the clip and
// there is too little to go back over; 0, too little: a still, as the desktop
// holds it.
function swingRoom(cuts, at, clip) {
  const start = clip.offset, end = clip.offset + clip.duration;
  at = Math.min(at, end);
  const [first, last] = shotAround(cuts, at, start, end);
  const back = at - first - END_MARGIN_S, ahead = last - at - END_MARGIN_S;
  if (back >= SWING_MIN_S) return -back;
  return first - start <= END_MARGIN_S && ahead >= SWING_MIN_S ? ahead : 0;
}

// The desktop's pieces of `remap`'s timeline over the collection's `clips`
// ([{offset, duration}]) at `fps`, as it cuts them: one per hold, one per
// clip a stretch crosses (a sliver under MIN_PIECE_S dropped unless it is
// all there is), split at the shot changes where `framer` (reframe.js's
// Framer) follows the clip (never a clip turned a quarter: it is shown
// whole); each {seg, clip, local, end, rate, swing, from, to} with its clip-local
// start and end, how far a back-and-forth hold swings (`swingRoom`; 0: none)
// and its output frames [from, to): whole frames on the output clock, from
// where its exact start rounds to where its exact end does (halves to even,
// as Python rounds, on the same sums); a stretch with no frame of its own is
// no piece. Worked out once per remap.
const piecesOf = new WeakMap();
export function desktopPieces(remap, clips, fps, framer) {
  const kept = piecesOf.get(remap);
  if (kept && kept.clips === clips && kept.fps === fps && kept.framer === framer) return kept.list;
  const list = [];
  let clock = 0;
  const add = (seg, clip, local, end, rate, length, swing = 0) => {
    const from = roundHalfEven(clock * fps), to = roundHalfEven((clock + length) * fps);
    if (to > from) list.push({seg, clip, local, end, rate, swing, from, to});
    clock += length;
  };
  for (const seg of remap.segments) {
    if (isHold(seg)) {
      const at = Number(seg.freeze_at), clip = clips[clipIndex(clips, at)], local = Math.min(at - clip.offset, clip.duration);
      add(seg, clip, local, local, 1, Number(seg.duration),
        seg.motion === 'boomerang' ? swingRoom(framer ? framer.cuts : [], at, clip) : 0);
      continue;
    }
    const rate = Number(seg.rate ?? 1), start = Number(seg.source_start), end = Number(seg.source_end);
    const parts = clips.map(clip => [clip, Math.max(start, clip.offset) - clip.offset, Math.min(end, clip.offset + clip.duration) - clip.offset])
      .filter(([, lo, hi]) => hi - lo > 1e-9);
    const whole = parts.filter(([, lo, hi]) => hi - lo >= MIN_PIECE_S);
    const turned = Number(seg.rotate || 0) % 180 === 90;
    for (const [clip, lo, hi] of whole.length ? whole : [parts.reduce((a, b) => b[2] - b[1] > a[2] - a[1] ? b : a)])
      for (const [a, b] of framer && !turned ? framer.ranges(clips.indexOf(clip), lo, hi) : [[lo, hi]])
        add(seg, clip, a, b, rate, (b - a) / rate);
  }
  piecesOf.set(remap, {clips, fps, framer, list});
  return list;
}

// The desktop's piece that output second t falls in (by its output frame:
// a piece starts up to half a frame before or after its exact start), and
// how many frames into it that frame is: [piece, slot]. Past the end, the
// last frame. `framer`: the project's framing, which splits followed clips.
export function desktopPiece(remap, t, clips, fps, framer = null) {
  const pieces = desktopPieces(remap, clips, fps, framer), j = Math.max(0, Math.floor(t * fps + 1e-6));
  const piece = pieces.find(p => j < p.to) || pieces[pieces.length - 1];
  return [piece, Math.min(j, piece.to - 1) - piece.from];
}

// The collection second whose frame the desktop's render shows at output
// second t, aimed a quarter frame in (a video shows the frame current at
// its time): the frame `desktopPiece` falls in. A piece seeks to its
// clip-local start in whole milliseconds, which keeps the first frame at or
// after it; a hold shows that frame. A piece at rate r retimes its frames
// from its first one by 1/r, and the frame rate filter fills output frame j
// with the last of them whose retimed time rounds to j or before, held on
// the last one before the stretch's end (a hold ends where it starts). A
// back-and-forth hold shows its swing at the middle of each of its own
// frames (the middle of the source frame the swing's legs play there).
export function desktopFrameTime(remap, t, clips, fps, framer = null) {
  const [piece, slot] = desktopPiece(remap, t, clips, fps, framer), {clip, local, end, rate} = piece;
  if (piece.swing) return clip.offset + swingTime(piece, slot, fps);
  const first = Math.ceil(round3(local) * fps - 1e-6), last = Math.max(first, Math.ceil((end - END_MARGIN_S) * fps - 1e-6) - 1);
  return clip.offset + (Math.min(last, first + Math.ceil(rate * (slot + 0.5) - 1e-9) - 1) + 0.25) / fps;
}

// The clip second frame `slot` of a back-and-forth hold's `piece` shows: the
// swing at the frame's middle, over the piece's whole frames (the hold's own
// length can be up to half a frame more or less, and turned elsewhere).
export const swingTime = ({local, swing, from, to}, slot, fps) => boomerangTime(local, (to - from) / fps, swing, (slot + 0.5) / fps);

// The clip second a back-and-forth hold of `hold` seconds at clip second
// `at` shows `u` seconds in: legs of one length played back and forth,
// ending on `at`, back from it first or forward first, as far as `room` says
// (`swingRoom`), as the desktop renders it.
export function boomerangTime(at, hold, room, u) {
  const backFirst = room < 0;
  const legs = 2 * Math.ceil(hold / (2 * Math.min(hold / 2, Math.abs(room))));
  const swing = hold / legs, lo = backFirst ? at - swing : at;
  const leg = Math.min(legs - 1, Math.max(0, Math.floor(u / swing))), into = u - leg * swing;
  return (leg % 2 === 0) === backFirst ? lo + swing - into : lo + into;
}
