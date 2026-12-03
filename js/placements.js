// Where each placed item shows, in output seconds: the desktop renderer's
// placement rules (text windows, picture windows, anchor times) and its
// narration anchor's word lookup, ported. Pure: no DOM, no media.
import {underBlur} from './marks.js';
import {isHold} from './remap.js';

const DEFAULT_DURATION = 4.0;

// How long an item shows by its own data (4 s when it names none), before
// any placement rule cuts it short.
export const itemDuration = item => Number(item.duration || DEFAULT_DURATION);

// The desktop's spoken-word match: only the leading and trailing characters
// of the set go, inner ones stay.
const EDGE_PUNCTUATION = '.,;:!?\u2026"\'()\\[\\]\u00ab\u00bb\u201c\u201d\u2018\u2019';
const EDGE = new RegExp(`^[${EDGE_PUNCTUATION}]+|[${EDGE_PUNCTUATION}]+$`, 'g');
const bareWord = text => String(text || '').replace(EDGE, '').toLowerCase();

// The word index a narration anchor resolves to NOW: the stored word
// looked up again when the line was rewritten (nearest occurrence).
function anchorWord(anchor, unit) {
  const words = String(unit.text || '').split(/\s+/).filter(Boolean);
  let index = Math.max(0, parseInt(anchor.word || 0, 10) || 0);
  if (!words.length) return index;
  index = Math.min(index, words.length - 1);
  const key = bareWord(anchor.spoken);
  if (!key || bareWord(words[index]) === key) return index;
  const hits = words.map((w, i) => [bareWord(w) === key, i]).filter(([hit]) => hit).map(([, i]) => i);
  if (!hits.length) return index;
  return hits.reduce((best, i) => Math.abs(i - index) < Math.abs(best - index) ? i : best, hits[0]);
}

// Seconds after the unit's window starts that second t of its voice is
// heard: later by every pause (a mark frozen mid-line) before it.
export function voiceOffset(unit, t) {
  return t + (unit.pauses || []).filter(([at]) => at <= t + 1e-6).reduce((sum, [, d]) => sum + d, 0);
}

export function anchorOutputTimes(anchor, doc, remap) {
  if ('source_time' in anchor) return remap.storyTimes(Number(anchor.source_time));
  const unit = (doc.narration || []).find(u => u.id === anchor.narration && !u.dropped);
  if (!unit) return [];
  const atempo = Number(unit.atempo || 1), base = Number(unit.window.start);
  const word = anchorWord(anchor, unit), after = !!anchor.after;
  const stamps = unit.word_timestamps;
  if (stamps && stamps.length) {
    const w = stamps[Math.min(word, stamps.length - 1)];
    return [base + voiceOffset(unit, Number(after ? w.end : w.start) / atempo)];
  }
  const words = String(unit.text || '').split(/\s+/).filter(Boolean);
  const played = Number(unit.audio_duration || 0) / atempo;
  if (!words.length || !played) return [base];
  return [base + voiceOffset(unit, played * (Math.min(word, words.length - 1) + (after ? 1 : 0)) / words.length)];
}

// A freeze highlight shows over its hold only; everything else follows its anchor.
function itemOutputTimes(item, doc, remap) {
  if (item.hold) {
    const index = remap.segments.findIndex(seg => seg.id === item.hold);
    return index < 0 ? [] : [remap.segmentOutputRange(index)[0]];
  }
  return anchorOutputTimes(item.anchor, doc, remap);
}

// Where an item placed at output second t shows before any other rule:
// [start, end, length], from t (no later than half a second before the
// end) for its duration (4 s when it names none), the end inside the video.
function placed(v, total) {
  const start = Math.min(v.t, Math.max(0, total - 0.5)), length = itemDuration(v.item);
  return [start, Math.min(start + length, total), length];
}

// One text at a time: the hook text keeps its time, a text due while it is
// up shows once it has gone, any other text is cut where the next starts.
function textWindows(visuals, total) {
  const spans = visuals.filter(v => v.kind === 'text').map(v => {
    const [start, end, duration] = placed(v, total);
    return {start, end, item: v.item, hook: !!v.item.hook, duration};
  });
  const titles = spans.filter(s => s.hook);
  for (const span of spans)
    for (const title of titles)
      if (!span.hook && span.start < title.end && span.end > title.start) {
        span.start = title.end;
        span.end = Math.min(title.end + span.duration, total);
      }
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  const windows = new Map();
  spans.forEach((span, k) => {
    let end = span.end;
    if (!span.hook && k + 1 < spans.length) end = Math.min(end, spans[k + 1].start);
    if (end - span.start >= 1.0) windows.set(span.item, [span.start, end]);
  });
  return windows;
}

// Pictures and cutaways keep off the frozen frames: one finishes where a
// pause begins, one due during a pause waits for its end.
function pictureWindows(visuals, total, holds) {
  const windows = new Map();
  const sorted = [...holds].sort((a, b) => a[0] - b[0]);
  for (const v of visuals) {
    if (v.kind !== 'image' && v.kind !== 'broll') continue;
    let [start, end, length] = placed(v, total);
    for (const [lo, hi] of sorted) {
      if (lo <= start && start < hi) { start = hi; end = Math.min(hi + length, total); }
      else if (start < lo && lo < end) end = lo;
    }
    if (end - start >= 1.0) windows.set(v.item, [start, end]);
  }
  return windows;
}

const PAUSE_EXIT_S = 0.15;               // a picture a pause cuts short leaves this fast
const WINDOWED = new Set(['text', 'image', 'broll']);
export const MARKS = new Set(['highlight', 'zoom']);   // drawn under the push-in

// What the visual pass draws over the footage, in its drawing order: the
// marks first (they go under the push-in), then the cutaways, pictures
// and texts, each by when it is placed (at one time, cutaways first). Each
// shows once, at the first time its moment plays; a mark under a blur
// goes. [{kind, item, start, end, exit}] in output seconds, `exit` the
// quicker fade-out of a picture a pause cuts short (else null), and `at` the
// time the sound rules read: the window's start for a text, a picture or a
// cutaway, the time the moment plays for a mark. Sounds are `soundPlacements`.
export function placements(doc, remap, blurs = []) {
  const total = remap.outputDuration(), visuals = [];
  for (const item of doc.broll || [])
    if (item.path) for (const t of itemOutputTimes(item, doc, remap).slice(0, 1)) visuals.push({kind: 'broll', item, t});
  for (const item of doc.overlays || []) {
    const kind = item.kind || 'image';
    // a highlight drawn or moved here has its box and not yet its drawing: it is drawn from the
    // box here, and redrawn at Produce (no call)
    if (kind === 'sound' || (kind === 'image' && !item.path) || (kind === 'highlight' && !item.path && !item.bbox)
        || (kind === 'zoom' && !item.bbox)) continue;
    for (const t of itemOutputTimes(item, doc, remap).slice(0, 1)) visuals.push({kind, item, t});
  }
  visuals.sort((a, b) => a.t - b.t);
  const holds = remap.segments.map((seg, i) => isHold(seg) ? remap.segmentOutputRange(i) : null).filter(Boolean);
  const windows = new Map([...textWindows(visuals, total), ...pictureWindows(visuals, total, holds)]);
  const kept = visuals.filter(v => !WINDOWED.has(v.kind) || windows.has(v.item))
    .filter(v => !(MARKS.has(v.kind) && underBlur(v.item, v.t, blurs)));
  return [...kept.filter(v => MARKS.has(v.kind)), ...kept.filter(v => !MARKS.has(v.kind))].map(v => {
    const [start, end] = WINDOWED.has(v.kind) ? windows.get(v.item) : placed(v, total);
    return {kind: v.kind, item: v.item, start, end, at: WINDOWED.has(v.kind) ? start : v.t,
            exit: holds.some(([lo]) => Math.abs(lo - end) < 0.01) ? PAUSE_EXIT_S : null};
  });
}

// Every time a sound overlay plays, a moment that plays twice (a hook's
// preview) sounding at each: [{kind: 'sound', item, at}]. A sound is never
// cut short by a blur or a pause, so it has no window.
export function soundPlacements(doc, remap) {
  return (doc.overlays || []).filter(item => (item.kind || 'image') === 'sound' && item.path).flatMap(item => {
    const anchor = item.anchor || {};
    const times = 'source_time' in anchor ? remap.sourceToOutput(Number(anchor.source_time)) : itemOutputTimes(item, doc, remap);
    return times.map(at => ({kind: 'sound', item, at}));
  });
}

// A picture's entry at progress p (0 to 1 over the look's transition): its
// scale about its middle and how far below its place it is, as the
// desktop's overlay filter animates it.
export function entryAt(entry, p) {
  p = Math.min(Math.max(p, 0), 1);
  if (entry === 'pop') return {scale: 1 - 0.15 * (1 - p) ** 2, dy: 0};
  if (entry === 'pop_overshoot') return {scale: 0.8 + 0.2 * (1 + 2.70158 * (p - 1) ** 3 + 1.70158 * (p - 1) ** 2), dy: 0};
  if (entry === 'zoom_out') return {scale: 1 + 0.12 * (1 - p) ** 2, dy: 0};
  if (entry === 'rise') return {scale: 1, dy: 40 * (1 - p) ** 2};
  if (entry === 'drop') return {scale: 1, dy: -40 * (1 - p) ** 2};
  return {scale: 1, dy: 0};
}
