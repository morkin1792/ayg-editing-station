// Which source frame each output frame of a cut piece shows, from the clip's
// REAL frame timestamps (`pts`: the container's integer ticks and its time
// base): ffmpeg's cut and resample in the same ticks: the cut starts at the
// first frame at or after the start (to the millisecond), frames are retimed
// from it by 1/rate and truncated to a tick (the retime filter casts to an
// integer, before the resample; truncating equals exact seconds whenever the
// time base divided by the rate is a whole number, so the tick form matters
// only on other time bases), and output frame j shows the last frame whose retimed time,
// in output frames, rounds half up to j or less (of two frames sharing a timestamp, as
// phone footage has, the later: the decoder times it one tick on), never one at the end of
// the stretch or past it (END_MARGIN_S: the next shot's), where the last one before it is
// held. Ties (x.5) are common (a double-speed clip on a steady grid is all ties): the epsilon
// covers the double product.
import {END_MARGIN_S, round3} from './remap.js';

const TIE = 1e-6;                     // of an output frame
const EPS = 1e-9;                     // of a second, around a frame's own time
const tick = Math.trunc;              // measured against ffmpeg: rounding mismatches slots whose retimed tick falls just below a boundary

export const roundHalfUp = x => Math.floor(x + 0.5 + TIE);
export const secondsOf = (pts, i) => pts.ticks[i] * pts.timebase[0] / pts.timebase[1];

// The first frame at or after t seconds: its index, or -1 past the last.
export function firstAtOrAfter(pts, t) {
  let lo = 0, hi = pts.ticks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (secondsOf(pts, mid) < t - EPS) lo = mid + 1; else hi = mid;
  }
  return lo < pts.ticks.length ? lo : -1;
}

// `local`, `end`: the piece's clip-local seconds. `clip`: the clip's index, for the refusal of a piece past its last frame.
export function pieceFrames(pts, local, end, rate, fps, count, clip) {
  const first = firstAtOrAfter(pts, round3(local)), [num, den] = pts.timebase, ticks = pts.ticks;
  if (first < 0) throw new Error(`Clip ${clip + 1} has no frame at or after ${round3(local)} s in this job's frame times. Ask for the project to be exported again.`);
  const out = new Array(count), before = k => k < ticks.length && secondsOf(pts, k) < end - END_MARGIN_S - EPS;
  let k = first;
  for (let j = 0; j < count; j++) {
    while (before(k + 1) && roundHalfUp(tick((ticks[k + 1] - ticks[first]) / rate) * num / den * fps) <= j) k++;
    out[j] = k;
  }
  return out;
}

// A hold shows the frame the cut would start on.
export function holdFrame(pts, local) {
  const k = firstAtOrAfter(pts, round3(local));
  return k < 0 ? pts.ticks.length - 1 : k;
}

// The frame current at clip second t (a video shows the frame whose time has come).
export function frameAt(pts, t) {
  let lo = 0, hi = pts.ticks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (secondsOf(pts, mid) <= t + EPS) lo = mid; else hi = mid - 1;
  }
  return lo;
}
