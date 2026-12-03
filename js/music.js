// The music sections of an edit, by the desktop's rule: boundaries at the
// edit's own clip starts, clips merged while they fit `maxS`, a clip
// longer than that split evenly, a trailing stub under `minS` absorbed by
// the section before it. After a cut the page re-plans them like Produce
// does: a section whose span did not move keeps its entry (and its music);
// a new span is a bare section Produce briefs and makes. Pure: no DOM.
import {TimeRemap, round3} from './remap.js';
import {freshId, takenIds} from './ids.js';

export function planMusicSections(timeline, maxS, minS) {
  const remap = new TimeRemap(timeline), spans = [];
  timeline.forEach((_, i) => {
    const [start, end] = remap.segmentOutputRange(i), length = end - start;
    if (length <= maxS) { spans.push([start, end]); return; }
    const parts = Math.max(1, Math.ceil(length / maxS)), step = length / parts;
    for (let k = 0; k < parts; k++) spans.push([start + k * step, start + (k + 1) * step]);
  });
  const sections = [];
  for (const [start, end] of spans) {
    const last = sections[sections.length - 1];
    if (last && end - last[0] <= maxS) last[1] = end;
    else sections.push([start, end]);
  }
  if (sections.length > 1 && sections[sections.length - 1][1] - sections[sections.length - 1][0] < minS) {
    const tail = sections.pop();
    sections[sections.length - 1][1] = tail[1];
  }
  return sections;
}

// Entries store 3 decimals (the desktop's rule): spans are compared on that rounding.
const span = (start, end) => `${round3(start)}|${round3(end)}`;

export function replanMusic(doc, rules) {
  if ([undefined, null, 'None', 'No music'].includes(doc.metadata.music_service)) return doc;
  const previous = new Map((doc.music || []).map(m => [span(m.start, m.end), m]));
  const sections = planMusicSections(doc.timeline, rules.music_section_max_s, rules.music_section_min_s);
  const kept = sections.map(([s, e]) => previous.get(span(s, e)) || null);
  // A new section takes an id no section of this document or its export
  // had (`ids.js`); the desktop's re-plan fills the gaps instead, which it
  // can afford: nothing matches its sections by id.
  const taken = takenIds(doc);
  doc.music = kept.map((m, i) => m || {id: freshId(taken, 'm'), start: round3(sections[i][0]), end: round3(sections[i][1])});
  return doc;
}
