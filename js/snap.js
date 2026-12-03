// Where a dragged clip edge lands, by the desktop's boundary rules: on a
// word's edge with its breath (a lead-in before a word that starts the
// clip, a tail after one that ends it) stopping short of the neighbouring
// word by WORD_GUARD, at most half the gap; or on a shot change. Shift
// drags freely. Collection seconds. Where a placed item's edge lands:
// `itemSnaps`, in output seconds. Pure: no DOM.
import {isHold} from './remap.js';

const WORD_GUARD = 0.08, LEAD_IN = 0.15, TAIL = 0.2;

export function tailEnd(wordEnd, following) {
  return Math.min(wordEnd + TAIL, following - Math.min(WORD_GUARD, (following - wordEnd) / 2));
}

function leadStart(wordStart, before) {
  return Math.max(0, wordStart - LEAD_IN, before + Math.min(WORD_GUARD, (wordStart - before) / 2));
}

function lastAtMost(sorted, x) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] <= x) lo = mid + 1; else hi = mid; }
  return lo ? sorted[lo - 1] : null;
}

function firstAtLeast(sorted, x) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < x) lo = mid + 1; else hi = mid; }
  return lo < sorted.length ? sorted[lo] : null;
}

// Every place an edge may snap to, sorted: before each word for a clip's
// start (`edge` 'start'), after each word for its end ('end'), and every
// shot change. `words`: [{word or text, start, end}].
export function edgeSnaps(words, cuts, edge) {
  const spans = words.filter(w => w.start != null && w.end != null).sort((a, b) => a.start - b.start);
  const starts = spans.map(w => w.start), ends = spans.map(w => w.end).sort((a, b) => a - b);
  const snaps = (cuts || []).map(t => ({t, label: 'shot change'}));
  for (const w of spans) {
    const label = `word: '${w.word ?? w.text}'`;
    if (edge === 'start') snaps.push({t: leadStart(w.start, lastAtMost(ends, w.start + 1e-6) ?? 0), label});
    else snaps.push({t: tailEnd(w.end, firstAtLeast(starts, w.end - 1e-6) ?? Infinity), label});
  }
  return snaps.sort((a, b) => a.t - b.t);
}

// The nearest snap within `tolerance` seconds of `t`, or null.
export function snapEdge(t, snaps, tolerance) {
  let best = null;
  for (const snap of snaps)
    if (Math.abs(snap.t - t) <= tolerance && (!best || Math.abs(snap.t - t) < Math.abs(best.t - t))) best = snap;
  return best;
}

// The noun the timeline and the status line name a placed item by.
export function itemNoun(kind, item) {
  if (kind === 'broll') return 'cutaway';
  if (kind === 'highlight') return item.shape === 'arrow' ? 'arrow' : 'circle';
  return {text: 'text', image: 'picture', zoom: 'zoom', sound: 'sound'}[kind] || 'item';
}

// Every place an item's edge may snap to on the timeline, in output
// seconds, sorted and named: each clip's and hold's start and end, each
// other placed item's start and end ("text ov3 start"), the edges of the
// words said (`words`, collection seconds, wherever they play) and the
// shot changes (`cuts`). `except`: the dragged item, never a target.
export function itemSnaps(remap, placements, except, words, cuts) {
  const snaps = [];
  remap.segments.forEach((seg, i) => {
    const [a, b] = remap.segmentOutputRange(i), name = `${isHold(seg) ? 'hold' : 'clip'} ${seg.id}`;
    snaps.push({t: a, label: `${name} start`}, {t: b, label: `${name} end`});
  });
  for (const p of placements) {
    if (p.item === except) continue;
    const name = `${itemNoun(p.kind, p.item)} ${p.item.id}`;
    snaps.push({t: p.start, label: `${name} start`}, {t: p.end, label: `${name} end`});
  }
  for (const w of words || [])
    for (const [edge, s] of [['start', w.start], ['end', w.end]])
      for (const t of remap.sourceToOutput(s)) snaps.push({t, label: `word: '${w.word ?? w.text}' ${edge}`});
  for (const c of cuts || []) for (const t of remap.sourceToOutput(c)) snaps.push({t, label: 'shot change'});
  return snaps.sort((x, y) => x.t - y.t);
}
