// The rules a viral cut's opening teaser keeps, as the desktop's planner
// checks them, shown on the page as warnings while the editor cuts (never
// as refusals): a teaser over OPENER_MAX_S, the teaser replayed later
// without what leads into it, brought back too soon, or (a cliffhanger)
// never played past where it stopped. Measured on the plan the timeline
// still is (`planSegments`: a teaser cut into pieces of one take is the one
// segment the planner judged), clamped to the story's range. Pure: no DOM.
const MIN_SEG = 1.0;                     // a clip shorter than this after clamping is left out
const OPENER_MAX_S = 4.5;
const HOOK_LEAD_S = 2.0;
const HOOK_AFTER_S = 1.5;
const HOOK_RETURN_SHARE = 0.4;
const ADDED = new Set(['recap', 'endcard']);      // a part's clips the planner never planned

// The timeline as the planner planned it: holds and a part's recap and end
// card left out, the pieces of one take (pauses cut out of one planned
// segment) one segment again.
function planSegments(timeline) {
  const out = [];
  for (const seg of timeline) {
    if (ADDED.has(seg.id) || 'freeze_at' in seg) continue;
    const last = out[out.length - 1];
    if (last && seg.take != null && last.take === seg.take) { last.source_end = seg.source_end; continue; }
    out.push({source_start: seg.source_start, source_end: seg.source_end, take: seg.take});
  }
  return out;
}

// How many leading clips are the opening teaser: those roled "hook" and
// the pieces of the first clip's take (at least one; none of an empty timeline).
export function teaserCount(timeline) {
  if (!timeline.length) return 0;
  const take = timeline[0].take;
  let n = 0;
  while (n < timeline.length && (timeline[n].role === 'hook' || (take != null && timeline[n].take === take))) n++;
  return Math.max(1, n);
}

// The teaser's kind: a cliffhanger unless the document says reaction (as
// the planner reads a plan that names none).
export const hookKind = doc => (doc.metadata.hook || {}).kind ?? 'cliffhanger';

// The warnings for `doc`, [] for a cut that is not viral. `range`: the
// story's [lo, hi] collection seconds.
export function hookProblems(doc, range) {
  if ((doc.metadata.goal || {}).cut_mode !== 'viral') return [];
  const [lo, hi] = range, spans = [];
  for (const seg of planSegments(doc.timeline)) {
    const start = Math.max(lo, Number(seg.source_start)), end = Math.min(hi, Number(seg.source_end));
    if (end - start >= MIN_SEG) spans.push([start, end]);
  }
  if (!spans.length) return [];
  const [[hookStart, hookEnd]] = spans, problems = [];
  if (hookEnd - hookStart > OPENER_MAX_S) problems.push(`the opening teaser runs over ${OPENER_MAX_S}s: check the hook`);
  if (spans.slice(1).some(([start, end]) => start <= hookStart + 0.5 && end >= hookEnd - 0.5 && start > hookStart - HOOK_LEAD_S))
    problems.push('the hook is replayed later without what leads into it: the same clip twice');
  const total = spans.reduce((sum, [start, end]) => sum + end - start, 0);
  let played = 0;
  for (const [start, end] of spans) {
    if (start < hookEnd && end > hookStart && played > 0) {
      if (played < HOOK_RETURN_SHARE * total) problems.push('the opening teaser comes back too soon: it just repeats');
      break;
    }
    played += end - start;
  }
  const after = spans.slice(1).reduce((sum, [start, end]) => sum + Math.max(0, Math.min(end, hookEnd + HOOK_AFTER_S) - Math.max(start, hookEnd)), 0);
  if (hookKind(doc) !== 'reaction' && after < HOOK_AFTER_S - 0.5)
    problems.push('the story never shows what the opening teaser held back');
  return problems;
}
