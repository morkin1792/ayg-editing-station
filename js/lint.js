// The warnings a page edit can add to a document, by the desktop's own
// consistency checks (its lint): the desktop refuses a return that adds
// one, so the page refuses such an edit with the reason instead. The
// messages name items by id, never by position, and the desktop's check
// compares its warnings by item as well (not by index), so an edit that
// renumbers items neither hides an old warning nor makes it new. Pure: no DOM.
import {TimeRemap, TimelineError, isHold} from './remap.js';
import {continuingPieces} from './binding.js';

const TOLERANCE = 0.5;          // container rounding, as the desktop allows

function lintWarnings(doc, footageDuration) {
  const warnings = [], timeline = doc.timeline || [];
  let total = null;
  try {
    total = new TimeRemap(timeline).outputDuration();
  } catch (error) {
    if (!(error instanceof TimelineError)) throw error;
    warnings.push(`the timeline is invalid: ${error.message}`);
  }
  const seen = new Set(), plain = new Map();     // a clip's id: its index
  timeline.forEach((seg, i) => {
    if (seen.has(seg.id)) warnings.push(`two clips are called ${seg.id}`);
    seen.add(seg.id);
    if (seg.grade && !('filters' in seg.grade)) warnings.push(`clip ${seg.id}: grade ${seg.grade.name} has no filters`);
    if (isHold(seg)) {
      if (seg.opens && (timeline[i + 1] || {}).id !== seg.opens)
        warnings.push(`the hold ${seg.id} opens ${seg.opens}, which no longer follows it`);
      return;
    }
    plain.set(seg.id, i);
    if (seg.source_end > footageDuration + TOLERANCE) warnings.push(`clip ${seg.id} runs past the footage`);
    const band = seg.elastic, length = seg.source_end - seg.source_start;
    if (band && band.min != null && band.max != null
        && (band.min > band.max || length < band.min - 1e-6 || length > band.max + 1e-6))
      warnings.push(`clip ${seg.id} is outside its elastic band`);
  });
  for (const unit of doc.narration || []) {
    if (!('segment_id' in unit)) continue;
    const index = plain.get(unit.segment_id), span = unit.span;
    if (index === undefined) {
      warnings.push(`line ${unit.id} is bound to ${unit.segment_id}, which is gone`);
      continue;
    }
    // A line may run on into the pieces that play its clip's footage on.
    const seg = timeline[index], run = continuingPieces(timeline, index), reach = timeline[run[run.length - 1]].source_end;
    if (!(Array.isArray(span) && span.length === 2 && seg.source_start - 1e-6 <= span[0] && span[0] < span[1]
          && span[1] <= reach + 1e-6))
      warnings.push(`line ${unit.id} no longer fits inside clip ${seg.id}`);
  }
  let previous = null;
  for (const unit of [...(doc.narration || [])].sort((a, b) => ((a.window || {}).start || 0) - ((b.window || {}).start || 0))) {
    const w = unit.window || {};
    if (!(typeof w.start === 'number' && typeof w.end === 'number' && w.end > w.start)) {
      warnings.push(`line ${unit.id} has no time left`);
      continue;
    }
    if (total !== null && w.end > total + TOLERANCE) warnings.push(`line ${unit.id} would end after the video`);
    if (previous !== null && w.start < previous - 1e-6) warnings.push(`line ${unit.id} would overlap the line before it`);
    previous = w.end;
  }
  previous = null;
  for (const m of doc.music || []) {
    if (!(typeof m.start === 'number' && typeof m.end === 'number' && m.end > m.start)) {
      warnings.push(`music ${m.id} has no time left`);
      continue;
    }
    if (total !== null && m.end > total + TOLERANCE) warnings.push(`music ${m.id} would end after the video`);
    if (previous !== null && m.start < previous - 1e-6) warnings.push(`music ${m.id} would overlap the section before it`);
    previous = m.end;
  }
  for (const s of doc.silences || [])
    if (!(typeof s.window?.start === 'number' && typeof s.window?.end === 'number' && s.window.end > s.window.start))
      warnings.push(`a silence at ${s.window?.start} has no time left`);
  const lines = new Set((doc.narration || []).flatMap(unit => [unit.id, unit.gap_id]).filter(Boolean));
  const items = new Set([...timeline.map(seg => seg.id), ...lines]);
  for (const family of ['overlays', 'broll'])
    for (const item of doc[family] || []) {
      items.add(item.id);
      const anchor = item.anchor || {};
      if ('narration_id' in anchor && !lines.has(anchor.narration_id))
        warnings.push(`${item.id} is anchored to the line ${anchor.narration_id}, which is gone`);
      if (item.hold && !timeline.some(seg => seg.id === item.hold && isHold(seg)))
        warnings.push(`${item.id} lost its frozen frame ${item.hold}`);
    }
  for (const note of doc.directives || [])
    if (note.target_id && !items.has(note.target_id))
      warnings.push(`an editing note is pinned to ${note.target_id}, which is gone`);
  return warnings;
}

// What `after` warns about that `before` did not: the reason an edit is refused.
export function newWarnings(before, after, footageDuration) {
  const known = new Set(lintWarnings(before, footageDuration));
  return lintWarnings(after, footageDuration).filter(warning => !known.has(warning));
}

// What the page says when it refuses an edit for `warnings`: what would
// break, that nothing changed, and (for the narration, where most refusals
// come from) how to get the cut another way.
export function refusal(warnings) {
  return `Not done: ${warnings.join('; ')}, and the desktop refuses that on import. Nothing changed.`
    + (warnings.some(warning => warning.startsWith('line '))
      ? ' Narration lines travel with the footage they are said over: split the clip where the line ends, or try another place.'
      : '');
}
