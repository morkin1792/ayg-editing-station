// Where the narration plays after a clip operation, by the desktop's rules.
// A line bound to a clip (`segment_id` and `span`, collection seconds)
// plays where that clip plays now and runs on into the pieces that play its
// footage on (a split, a frame held mid-line), pausing for each frame held
// mid-line; a vlog's lines are output seconds and move with the time an edit
// inserts or removes before them. Pure: no DOM.
import {TimeRemap, isHold, round3} from './remap.js';

// A cut binds its lines to clips; a vlog's lines float in output time.
export const isBound = doc => (doc.narration || []).some(unit => unit.segment_id);

// The clip at `index` and the pieces after it that play its footage on, in
// order (indexes): each starts within a millisecond of where the one before
// it ends, with at most one hold of that piece (`holds`) between them. A
// bound line's span may end anywhere in them.
export function continuingPieces(timeline, index) {
  const run = [index];
  for (;;) {
    const last = timeline[run[run.length - 1]];
    let next = run[run.length - 1] + 1;
    if (next < timeline.length && isHold(timeline[next]) && timeline[next].holds === last.id) next++;
    if (next >= timeline.length || isHold(timeline[next])
        || !(Math.abs((timeline[next].source_start ?? -1) - (last.source_end ?? 0)) < 1e-3)) return run;
    run.push(next);
  }
}

// Every bound line and silence ends where its footage stops playing on: an
// edit that deletes, moves or trims a piece a line ran on into, or puts a
// clip between, cuts the line there.
export function clampBoundSpans(doc) {
  const timeline = doc.timeline || [], index = new Map();
  timeline.forEach((seg, i) => { if (!isHold(seg)) index.set(seg.id, i); });
  for (const unit of [...(doc.narration || []), ...(doc.silences || [])]) {
    const idx = index.get(unit.segment_id);
    if (idx === undefined) continue;
    const run = continuingPieces(timeline, idx), reach = timeline[run[run.length - 1]].source_end;
    if (unit.span[1] > reach + 1e-6) unit.span = [unit.span[0], reach];
  }
}

export function refreshSummaryWindows(doc) {
  const timeline = doc.timeline || [];
  const indexById = new Map(timeline.map((seg, i) => [seg.id, i]));
  const remap = timeline.length ? new TimeRemap(timeline) : null;
  // Output second of collection second `t`, clamped to the piece at `k`.
  const outputAt = (k, t) => {
    const [k0, k1] = remap.segmentOutputRange(k), piece = timeline[k];
    return Math.min(k1, Math.max(k0, k0 + (t - piece.source_start) / Number(piece.rate ?? 1)));
  };
  const bound = [...(doc.narration || []).map(unit => [unit, true]), ...(doc.silences || []).map(s => [s, false])];
  for (const [unit, isLine] of bound) {
    const idx = indexById.get(unit.segment_id);
    if (idx === undefined || remap === null) continue;
    delete unit.pauses;
    const seg = timeline[idx], [spanStart, spanEnd] = unit.span, run = continuingPieces(timeline, idx);
    let start = outputAt(idx, spanStart), end, held = 0;
    const pauses = [];
    for (const k of run) {
      const piece = timeline[k];
      const hold = k + 1 < timeline.length && timeline[k + 1].holds === piece.id ? k + 1 : null;
      end = outputAt(k, spanEnd);
      if (spanEnd <= piece.source_end + 1e-6 || k === run[run.length - 1]) {
        // A frame held right after the piece the line ends with belongs to
        // the line: its window runs through it.
        if (hold !== null && spanEnd >= piece.source_end - 1e-6) end = remap.segmentOutputRange(hold)[1];
        break;
      }
      if (hold !== null && isLine && !timeline[hold].card_freeze) {
        // The voice waits while a frame is held mid-line (a name card's held
        // frame is talked over), never inside a word. `at` is seconds of the
        // voice played.
        const [h0, h1] = remap.segmentOutputRange(hold);
        const atempo = Number(unit.atempo || 1);
        let at = h0 - start - held;
        const word = (unit.word_timestamps || []).find(w => w.start / atempo < at && at < w.end / atempo);
        if (word) at = word.end / atempo;
        if (h1 - start - held - at > 0.05) {
          pauses.push([round3(at), round3(h1 - start - held - at)]);
          held = h1 - start - at;
        }
      }
    }
    // A frame frozen right before the clip opens the line the clip opens with.
    if (spanStart <= seg.source_start + 1e-6 && idx > 0 && timeline[idx - 1].opens === unit.segment_id)
      start = remap.segmentOutputRange(idx - 1)[0];
    if (pauses.length) unit.pauses = pauses;
    if (isLine) unit.window = {start: round3(start), end: round3(end)};
    else { unit.start = round3(start); unit.end = round3(end); }
  }
  return doc;
}

// A vlog's line windows and silences, with what owns each.
function floating(doc) {
  return [...(doc.narration || []).filter(unit => unit.window).map(unit => [unit, unit.window]),
          ...(doc.silences || []).map(silence => [silence, silence])];
}

// Vlog: `seconds` of output inserted at output second `at`: what starts
// there or later moves on, what runs across it grows.
export function insertTime(doc, at, seconds) {
  for (const [, span] of floating(doc)) {
    if (span.start >= at - 1e-6) { span.start = round3(span.start + seconds); span.end = round3(span.end + seconds); }
    else if (span.end >= at - 1e-6) span.end = round3(span.end + seconds);
  }
}

// Vlog: output seconds [a, b) removed. What follows moves back, what runs
// across an edge is cut there, a line or silence inside the stretch goes
// (it was about what is gone). Returns the lines that went (the caller
// takes along what was anchored or pinned to them).
export function removeTime(doc, a, b) {
  const cut = b - a, map = (t, slack = 0) => t <= a ? t : t >= b - slack ? t - cut : a, gone = new Set();
  for (const [owner, span] of floating(doc)) {
    const start = map(span.start), end = map(span.end, 1e-3);   // an end stored to the millisecond may fall just short of b
    if (end - start < 0.05 && span.end > a && span.start < b) { gone.add(owner); continue; }
    span.start = round3(start);
    span.end = round3(end);
  }
  if (doc.narration) doc.narration = doc.narration.filter(unit => !gone.has(unit));
  if (doc.silences) doc.silences = doc.silences.filter(silence => !gone.has(silence));
  return [...gone].filter(owner => 'window' in owner);
}

// Lines are stored to the millisecond but a clip's edges after a speed change
// are not, and every edit rounds again: a line that starts with its clip can
// sit a tick or two off the clip's exact edge. Edges are compared with this
// slack (moveTime and scaleTime alike) and moved by their exact lengths (rounding only the stored times), so
// chained moves keep a line on its footage.
const EDGE_TOLERANCE = 0.0015;

// Vlog: the output stretch [a, b) (a clip and its holds) now plays at the
// gap whose output time, before the move, is `at` (outside [a, b]). A line
// or silence that starts inside the stretch moves with it; one starting in
// what the stretch passes moves the other way by the stretch's length; each
// keeps its length.
export function moveTime(doc, a, b, at) {
  if (a + EDGE_TOLERANCE < at && at < b - EDGE_TOLERANCE) throw new Error(`moveTime: the gap ${at} lies inside the moved stretch ${a}-${b}`);
  const length = b - a, shift = at <= a ? at - a : at - b;
  for (const [, span] of floating(doc)) {
    const s = span.start;
    let delta = 0;
    if (a - EDGE_TOLERANCE <= s && s < b - EDGE_TOLERANCE) delta = shift;
    else if (at <= a && at - EDGE_TOLERANCE <= s && s < a - EDGE_TOLERANCE) delta = length;
    else if (at >= b && b - EDGE_TOLERANCE <= s && s < at - EDGE_TOLERANCE) delta = -length;
    if (delta) { span.start = round3(span.start + delta); span.end = round3(span.end + delta); }
  }
}

// Vlog: the clip playing output [o0, o1) now lasts `factor` times as long
// (a speed change): what lies inside it scales around o0 (a line keeps its
// moment of the footage), what follows moves by the change.
export function scaleTime(doc, o0, o1, factor) {
  const change = (o1 - o0) * (factor - 1);
  const map = t => t <= o0 + EDGE_TOLERANCE ? t : t >= o1 - EDGE_TOLERANCE ? t + change : o0 + (t - o0) * factor;
  for (const [, span] of floating(doc)) {
    span.start = round3(map(span.start));
    span.end = round3(map(span.end));
  }
}
