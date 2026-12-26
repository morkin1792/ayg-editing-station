// The sound effects: where a cut, a text, a picture, a mark or a hold sounds
// and which of them play, the desktop's rules ported, pinned by a fixture its
// tests share with the desktop's. Times are output seconds. Pure: no DOM.
// `rules` is the job's `rules.sound`; `sounds` is `{kit: {role: file},
// peaks: {file: seconds}, starts: {list, bigCutS}}`: the kit's files, where
// each diegetic file peaks (a file missing from it is missing) and the
// collection seconds where each clip after the first begins.
import {isHold, round3} from './remap.js';
import {bigCutStarts} from './push.js';
import {freshId, takenIds} from './ids.js';

const NOT_16_BIT = 'This WAV is not 16-bit PCM: export it as 16-bit';
const CUT_SHORT = 'This WAV file is cut short: export it again';
const BLOCK_S = 0.02;                       // the window the ear integrates over
const has = (map, key) => Object.prototype.hasOwnProperty.call(map, key);

// Seconds from a file's start to its loudest moment, where the sound hits:
// the middle of the first loudest 20 ms block of its `channels`, each
// sample the louder channel's. A silent file counts as its first block.
export function peakOffset(channels, rate) {
  const step = Math.max(1, Math.floor(rate * BLOCK_S)), count = channels[0].length;
  let loudest = 0, best = -1;
  for (let at = 0, block = 0; at < count; at += step, block++) {
    let sum = 0;
    for (let i = at; i < Math.min(at + step, count); i++) {
      let level = 0;
      for (const samples of channels) level = Math.max(level, Math.abs(samples[i]));
      sum += level * level;
    }
    if (sum / step > best) { best = sum / step; loudest = block; }
  }
  return best < 0 ? 0 : round3((loudest * step + step / 2) / rate);
}

// Why a file's peak cannot be found (the desktop reads 16-bit PCM only and
// would place any other WAV at its start), or null: bytes of another kind of
// file are not a WAV and are not this check's.
export function wavProblem(bytes) {
  const tag = at => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === 'fmt ') {
      const body = at + 8, wide = body + 16 <= bytes.length && view.getUint16(body, true) === 0xFFFE && size >= 26;
      if (body + (wide ? 26 : 16) > bytes.length) return CUT_SHORT;
      const code = view.getUint16(wide ? body + 24 : body, true);
      return code === 1 && view.getUint16(body + 14, true) === 16 ? null : NOT_16_BIT;
    }
    at += 8 + size + (size & 1);
  }
  return NOT_16_BIT;
}

// Events at one instant have one order, the desktop's: time, then label, then
// the id of the item they follow.
const byInstant = (a, b) => a.time - b.time || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0)
  || (a.of < b.of ? -1 : a.of > b.of ? 1 : 0);

// Inside any window shorter than `minGap` the highest priority wins (the
// earlier on a tie, then by label and id): {kept (by time), dropped}.
export function applyDensity(events, minGap) {
  const kept = [], dropped = [];
  for (const event of [...events].sort((a, b) => b.priority - a.priority || byInstant(a, b)))
    (kept.some(k => Math.abs(event.time - k.time) < minGap) ? dropped : kept).push(event);
  return {kept: kept.sort(byInstant), dropped};
}

// `add(role, time, label, of)` appends the kit sound, remembers a role the
// kit lacks, and skips a silenced role without calling it missing.
function kitCollector(sounds, rules, events, missing) {
  return (role, time, label, of = '') => {
    if (!role || rules.silent.includes(role)) return;
    if (!has(sounds.kit, role) || !sounds.kit[role]) missing.add(role);
    else events.push({time, role, gain_db: rules.gain_db[role], priority: rules.priority[role], label, of});
  };
}

// A real-world sound STARTS at `time`: its loudest moment lands on the
// event, so the event moves by the file's own peak.
function diegeticEvent(item, time, sounds, rules) {
  if (!item.path || !has(sounds.peaks, item.path)) return null;
  return {time: time + sounds.peaks[item.path], file: item.path, gain_db: rules.diegetic.gain_db,
          priority: rules.diegetic.priority, label: `sound: ${Array.from(String(item.prompt || '')).slice(0, 40).join('')}`,
          of: item.id ?? ''};
}

const roleFor = (table, key, none) => has(table, key) ? table[key] : none;

// The sounds a footage video asks for, by time: an image follows its entry,
// a text its style (a paused one is the freeze's), a highlight pings, a zoom
// whooshes, a cutaway is silent, a sound overlay plays its file; the
// timeline adds a freeze at each held frame (a boomerang hold moves: none),
// a zoom at each speed ramp and a cut at each big cut. `placements` are
// `placements()` and `soundPlacements()` together, in any order. {events, missing roles}.
export function footageEvents(remap, placements, sounds, rules) {
  const events = [], missing = new Set(), add = kitCollector(sounds, rules, events, missing);
  for (const {kind, item, at} of placements) {
    const id = item.id ?? '';
    if (kind === 'image') add(roleFor(rules.role_for_entry, item.entry, 'pop'), at, `overlay ${id}`, id);
    else if (kind === 'text' && !item.hold) add(roleFor(rules.role_for_text_style, item.style || 'annotation', null), at, `text ${id}`, id);
    else if (kind === 'highlight') add('ping', at, `highlight ${id}`, id);
    else if (kind === 'zoom') add('zoom', at, `zoom ${id}`, id);
    else if (kind === 'sound') {
      const event = diegeticEvent(item, at, sounds, rules);
      if (event) events.push(event);
    }
  }
  const big = new Set(bigCutStarts(remap.segments, sounds.starts));
  remap.segments.forEach((seg, i) => {
    const start = remap.segmentOutputRange(i)[0], name = seg.id ?? i, of = seg.id ?? '';
    if (isHold(seg)) { if (seg.motion !== 'boomerang') add('freeze', start, `freeze ${name}`, of); return; }
    if (Number(seg.rate ?? 1) > 1) add('zoom', start, `speed ramp ${name}`, of);
    if (big.has(i)) add('cut', start, `cut into ${name}`, of);
  });
  return {events: events.sort(byInstant), missing};
}

// The new `doc.sfx` (the document is not changed): the editor's items kept,
// the automatic ones planned again from what the cut asks for. An item the
// editor touched and left linked (`of`) CLAIMS its candidate (same sound
// and label): its level changed, it moved or it is off, and the candidate
// does not come back beside it. One whose `of` names nothing now loses its
// `of` (it claims nothing; `orphans` names those items). The editor's items bypass the density guard; an
// automatic item that did not change keeps its id, a new one's comes from
// `freshId`.
export function planSfx(doc, remap, placements, sounds, rules) {
  const {events, missing} = rules.enabled ? footageEvents(remap, placements, sounds, rules) : {events: [], missing: new Set()};
  const alive = new Set(['timeline', 'overlays', 'broll'].flatMap(family => (doc[family] || []).map(x => x.id)));
  const orphans = [];
  const manual = (doc.sfx || []).filter(item => !item.auto).map(item => {
    if (!('of' in item) || alive.has(item.of)) return item;
    orphans.push(item.id);
    return (({of, ...rest}) => rest)(item);
  });
  const claimed = new Set(manual.filter(item => item.of).map(item => `${item.role || item.file}|${item.label}`));
  const {kept} = applyDensity(events, rules.min_gap_s);
  const taken = takenIds(doc);
  const previous = new Map((doc.sfx || []).filter(item => item.auto).map(item => [`${item.role || item.file}|${item.label}|${item.time}`, item.id]));
  const planned = kept.filter(e => !claimed.has(`${e.role || e.file}|${e.label}`)).map(e => ({
    id: previous.get(`${e.role || e.file}|${e.label}|${round3(e.time)}`) || freshId(taken, 's', 0),
    time: round3(e.time), ...(e.role ? {role: e.role} : {file: e.file}), gain_db: e.gain_db, label: e.label,
    ...(e.of ? {of: e.of} : {}), auto: true}));
  return {items: [...manual, ...planned], missing, orphans};
}
