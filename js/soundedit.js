// Edits of the sound families, each refusing by name what the desktop's import would refuse. Pure: no DOM.
import {EditError} from './edits.js';
import {CLEAN_METHODS, soundProblem} from './rules.js';
import {TimeRemap, round3} from './remap.js';
import {freshId, takenIds} from './ids.js';
import {windowKey} from './soundrules.js';

const NOUNS = {music: 'music section', sfx: 'sound', narration: 'narration line'};
const find = (doc, family, id) => {
  const item = (doc[family] || []).find(x => x.id === id);
  if (!item) throw new EditError(`There is no ${NOUNS[family]} ${id}.`);
  return item;
};

// Every field of `fields` checked as `family`'s rules read it (`item`: what they read, `span` included) before any is set.
function check(family, item, fields) {
  for (const [key, value] of Object.entries(fields)) {
    const why = soundProblem(family, item, key, value);
    if (why) throw new EditError(why);
  }
}

// A music section's `gain`, `trim` and `ride`: all of the fields are checked before any is set.
export function setMusic(doc, id, fields) {
  const item = find(doc, 'music', id);
  check('music', {...item, span: item.end - item.start}, fields);
  Object.assign(item, fields);
}

export function removeMusic(doc, id) {
  find(doc, 'music', id);
  doc.music = doc.music.filter(m => m.id !== id);
}

// An uploaded file (`name`: `uploads.js`) in the section's place: it plays from its own file, so the old
// level (set for the old track) goes; the request for new music stays.
export function swapMusic(doc, id, name) {
  const item = find(doc, 'music', id);
  Object.assign(item, {path: name, source: 'upload'});
  delete item.gain;
}

// The section's file goes and its request stays: Produce makes music for it again.
export function makeMusicAgain(doc, id) {
  const item = find(doc, 'music', id);
  delete item.path;
  delete item.source;
}

// ---- sound effects ---
// The video's length, the span an effect may play in.
const videoSeconds = doc => round3(new TimeRemap(doc.timeline).outputDuration());

// An effect's `gain_db`, `off` and `time`: all of the fields are checked before any is set. A touched effect is
// the editor's (no `auto`) and keeps its `of` and `label`, so the plan that follows an edit skips the candidate
// it claims and never makes a duplicate.
export function setSfx(doc, id, fields) {
  const item = find(doc, 'sfx', id);
  check('sfx', {...item, span: videoSeconds(doc)}, fields);
  Object.assign(item, fields);
  delete item.auto;
}

// The effect plays from output second `time` (three decimals).
export const moveSfx = (doc, id, time) => setSfx(doc, id, {time: typeof time === 'number' ? round3(time) : time});

// The editor's own effect goes. An automatic one, or one that claims a candidate (it has an `of`), is switched
// off instead: the plan would make it again beside nothing.
export function removeSfx(doc, id) {
  const item = find(doc, 'sfx', id);
  if (item.auto || item.of) setSfx(doc, id, {off: true});
  else doc.sfx = doc.sfx.filter(other => other !== item);
}

// A new effect at output second `at`: a kit sound (`{role}`, at the role's own level) or an uploaded file
// (`{file}`, at the level of a real-world sound). `ctx`: {kit: {role: file}, rules: the job's sound rules}.
export function addSfx(doc, at, {role, file}, ctx) {
  if (role && !ctx.kit[role]) throw new EditError(`The kit has no '${role}' sound.`);
  const span = videoSeconds(doc), why = soundProblem('sfx', {span}, 'time', at);
  if (why) throw new EditError(why);
  doc.sfx = doc.sfx || [];
  doc.sfx.push({id: freshId(takenIds(doc), 's'), time: round3(at), ...(role ? {role} : {file}),
                gain_db: role ? ctx.rules.gain_db[role] : ctx.rules.diegetic.gain_db, label: `added ${role || file}`});
}

// ---- narration lines ---
// A line's `text`, `duck_db` and `revoice`: all of the fields are checked before any is set. New words make the take
// stale: the line is spoken again at Produce (`revoice`) and loses its word timings, so its captions are the even split
// of the new words over the old take's length until the new take is timed.
// `exported`: the job's document. A line whose words differ from the export has a stale take, so the mark to speak it
// again cannot be cleared (Produce would speak it anyway, unannounced).
export function setLine(doc, id, fields, exported) {
  const unit = find(doc, 'narration', id), {text, ...rest} = fields;
  check('line', unit, fields);
  const first = ((exported || {}).narration || []).find(other => other.id === id);
  if (rest.revoice === false && first && (text !== undefined ? text.trim() : unit.text) !== first.text)
    throw new EditError("This line's words changed, so its take is stale: it is spoken again at Produce.");
  if (text !== undefined && text.trim() !== unit.text) {
    Object.assign(unit, {text: text.trim(), revoice: true});
    for (const key of ['word_timestamps', 'timestamps_source', 'narrator_checksum']) delete unit[key];
  }
  Object.assign(unit, rest);
}

// Whether this page can play the line: the job measured its take (`sound.gains`, by file). A line the desktop dropped
// has no measured take, and is brought back by `restoreLine` instead.
const heard = (unit, sound) => !!unit.narrator_path && unit.narrator_path in sound.gains;

// Whether a dropped line's saved take still serves it: the job lists it and the words are unchanged (reworded, it is
// spoken again, a voice call).
export const savedTake = (unit, sound) => sound.dropped_takes.includes(unit.id) && !unit.revoice;

// A line the page can hear silenced (`dropped`), or heard again.
export function dropLine(doc, id, on, sound) {
  const unit = find(doc, 'narration', id);
  if (!heard(unit, sound)) throw new EditError('This line has no take to hear on this page: restore it instead.');
  if (on) unit.dropped = true;
  else delete unit.dropped;
}

// A line the desktop dropped before the export is marked to come back at Produce (the page cannot hear it): from its
// saved take when the job has one on disk, else by a new voice call.
export function restoreLine(doc, id, on, sound) {
  const unit = find(doc, 'narration', id);
  if (!on) return void delete unit.restore;
  if (!unit.dropped) throw new EditError('This line is not dropped: only a dropped line is restored.');
  if (heard(unit, sound)) throw new EditError('This line is silenced on this page: switch it back on instead.');
  unit.restore = true;
}

// A line bound to no clip moves from output second `start`, keeping its length, inside the video and clear of the
// other lines that play.
export function moveLine(doc, id, start, remap) {
  const unit = find(doc, 'narration', id);
  if (unit.segment_id) throw new EditError('This line follows its clip: move the clip.');
  const from = round3(start), to = round3(from + unit.window.end - unit.window.start);
  if (!(from >= 0 && to <= round3(remap.outputDuration()))) throw new EditError('It would leave the video.');
  const clash = doc.narration.find(other => other !== unit && !other.dropped && other.window
    && other.window.start < to && other.window.end > from);
  if (clash) throw new EditError(`It would overlap the line ${clash.id}.`);
  unit.window = {...unit.window, start: from, end: to};
}

// ---- the original sound's dips and the music's ride ---
// `list` is 'envelope' (the original sound's dips) or 'ride' (the music's); each dip turns a sound down by `db`.
function windowsOf(doc, list) {
  if (!['envelope', 'ride'].includes(list)) throw new EditError(`There is no list of ${list} dips.`);
  if (!doc.audio) throw new EditError('This project has no stored sound yet: Produce again.');
  return doc.audio[list];
}
const inTime = items => items.sort((a, b) => a.start - b.start);

function findWindow(doc, list, id) {
  const item = windowsOf(doc, list).find(w => w.id === id);
  if (!item) throw new EditError(`There is no dip ${id}.`);
  return item;
}

// The editor's dip of 2 s at -6 dB from output second `at`, ended where the video ends.
export function addWindow(doc, list, at, remap) {
  const items = windowsOf(doc, list), length = round3(remap.outputDuration());
  if (!(Number.isFinite(at) && at >= 0 && at < length)) throw new EditError('A dip starts inside the video.');
  items.push({id: freshId(takenIds(doc), list === 'envelope' ? 'e' : 'r'), start: round3(at),
              end: round3(Math.min(at + 2, length)), db: -6, kind: 'manual'});
  inTime(items);
}

// A dip's `start`, `end` and `db`; the dip is the editor's from then on (the re-plan keeps it). A level typed must be
// in range; a planned dip deeper than the range (a deep dip under a moment worth hearing) keeps its depth when only moved
// or resized, as the import range-checks a window's level only when the editor set it.
export function setWindow(doc, list, id, fields) {
  const item = findWindow(doc, list, id), next = {...item, ...fields};
  check('window', {span: videoSeconds(doc)}, fields);
  if (!(next.end > next.start)) throw new EditError('A dip must end after it starts.');
  claim(item);
  Object.assign(item, fields);
  inTime(windowsOf(doc, list));
}

// A planned dip the editor touches is theirs from then on and keeps the key it was planned as (`of`), so a re-plan
// that plans it again does not add it beside theirs.
function claim(item) {
  if (item.auto && !item.of) item.of = windowKey(item);
  delete item.auto;
}

// The editor's own dip goes. A planned one, or one that claims a planned dip (it has an `of`), is switched off
// instead: the plan would make it again.
export function removeWindow(doc, list, id) {
  const item = findWindow(doc, list, id);
  if (item.auto || item.of) { claim(item); item.off = true; }
  else doc.audio[list] = doc.audio[list].filter(w => w.id !== id);
}

// ---- the project's sound settings ---
// The original sound's `base_db` (its level everywhere; none is 0) or `duck_db` (the dip under the narration).
export function setBase(doc, key, value) {
  check('original', {}, {[key]: value});
  const meta = doc.metadata, kept = {...meta.original_audio};
  if (key === 'base_db' && value === 0) delete kept.base_db;
  else kept[key] = value;
  if (Object.keys(kept).length) meta.original_audio = kept;
  else delete meta.original_audio;
}

// Voice cleaning at Produce: a method, or null for off (the key is absent).
export function setClean(doc, method) {
  if (method !== null && !CLEAN_METHODS.includes(method)) throw new EditError('Cleaned voices are off, denoise, deepfilter_full or isolate_guarded.');
  if (method === null) delete doc.metadata.clean_voices;
  else doc.metadata.clean_voices = method;
}
