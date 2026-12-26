// The clip and item operations of the editing station, on the copy of the document
// the caller hands in: each mutates `doc` and returns it, or throws an
// EditError saying why nothing changed. The rules are the desktop's,
// ported: a split moves the lines that start after it to the second part
// (a line across it runs on into it), a deleted clip takes the frozen
// frames made from its own seconds (and the lines bound to it) along, an
// edit that breaks the footage a line runs on over ends the line where it
// stops, a vlog's lines move with the time an edit inserts or removes
// before them, a hand-cut clip loses its elastic band. Pure: no DOM.
import {MIN_PIECE_S, TimeRemap, isHold, round3, same} from './remap.js';
import {clampBoundSpans, continuingPieces, insertTime, isBound, moveTime, refreshSummaryWindows, removeTime, scaleTime} from './binding.js';
import {endsSentence} from './cues.js';
import {freshId, takenIds} from './ids.js';
import {itemNoun, tailEnd} from './snap.js';
import {ZOOM_MAX} from './reframe.js';
import {anchorOutputTimes, itemDuration} from './placements.js';
import {isPlaced} from './textlayout.js';
import {CAPTION_HEIGHT, HEX, HOOK_KINDS, RANGES, fieldProblem, hasTarget, lookRange, templateOf} from './rules.js';

export const CLIP_MIN_S = 0.5;        // the shortest clip an edit may leave
const SHARP_REACH_S = 0.5;           // a clip's holds freeze frames within this of its seconds
export class EditError extends Error {}

const plain = seg => !isHold(seg);
const outRange = (doc, index) => new TimeRemap(doc.timeline).segmentOutputRange(index);

// A new clip's or hold's id, n from the timeline's length as the desktop
// names a split's tail `<id>.<n>` and a hold `<id>.hold<n>`, never an id
// the document or its export has (`ids.js`).
const newId = (doc, prefix) => freshId(takenIds(doc), prefix, doc.timeline.length);

function clipAt(doc, index, what) {
  const seg = doc.timeline[index];
  if (!seg || !plain(seg)) throw new EditError(`Only a clip of footage can be ${what}.`);
  return seg;
}

// The lines and silences bound to a clip.
const boundTo = (doc, id) => [...(doc.narration || []), ...(doc.silences || [])].filter(u => u.segment_id === id);

// An editing note pinned to something gone is dropped, as the desktop
// drops one when it removes an item; its target moves into the note (lint
// flags a pinned note whose target is gone, dropped or not).
function dropNotes(doc, ids) {
  for (const note of doc.directives || []) {
    if (!ids.has(note.target_id)) continue;
    if (note.status !== 'dropped') {
      note.status = 'dropped';
      note.note = (note.note || '') + ` (its item ${note.target_id} was removed in the editing station)`;
    }
    delete note.target_id;
  }
}

// The desktop's removal of an item: the item goes, with the hold it froze
// and the notes pinned to it.
function dropItem(doc, family, item) {
  doc[family] = doc[family].filter(other => other !== item);
  if (item.hold) {
    const index = doc.timeline.findIndex(seg => seg.id === item.hold);
    if (index >= 0) removeHold(doc, index);
  }
  dropNotes(doc, new Set([item.id]));
}

const ITEM_MIN_S = 1.0;               // the shortest window the desktop draws an item for (shorter ones it drops)
export const TEXT_COPIES_ONLY = 'Only a text is copied by dragging.';

// Where a new item starting at output second `at` shows from: moved back so
// ITEM_MIN_S of the video is left (refused when the video is shorter).
function startFor(at, remap) {
  const total = remap.outputDuration(), start = Math.min(at, total - ITEM_MIN_S);
  if (start < 0) throw new EditError(`An item shows at least ${ITEM_MIN_S} s.`);
  return {total, start};
}

function itemOf(doc, family, id) {
  const item = (doc[family] || []).find(other => other.id === id);
  if (!item) throw new EditError(`There is no item ${id} any more.`);
  return item;
}
// An item by its noun and id ("picture ov1").
export const nameOf = (family, item) => `${itemNoun(family === 'broll' ? 'broll' : item.kind || 'image', item)} ${item.id}`;

// The item `id` of `family` goes, with the hold it froze and the notes pinned to it.
export function removeItem(doc, family, id) {
  dropItem(doc, family, itemOf(doc, family, id));
  return doc;
}

// The item shows from output second `start` to `end`: anchored to the
// collection second its start shows (a word anchor is replaced), for that
// long; `end` null (a move) keeps its own duration (the window it shows
// over may be cut shorter by the next text or the video's end: that is the
// placement's, never saved). Refused when the footage at `start` would not show the item there
// (a held frame, a moment the story plays again later, the hook's replay),
// when it shows with its pause (its time is the pause's), when it is a
// mark that freezes once its line names it (a footage anchor has no "once
// its line names it": it would freeze as an opener), or when it would
// show under ITEM_MIN_S.
export function moveItem(doc, family, id, start, end, remap) {
  const item = itemOf(doc, family, id);
  if (!Number.isFinite(start) || (end !== null && !Number.isFinite(end))) throw new EditError('A time is a number of seconds.');
  if (end === null) end = start + itemDuration(item);
  if (item.hold) throw new EditError(`The ${nameOf(family, item)} shows with its pause: turn the pause off to move it.`);
  if (item.freeze && (item.anchor || {}).after)
    throw new EditError(`The ${nameOf(family, item)} freezes once its line names it: turn its freeze off to move it.`);
  const sound = (item.kind || 'image') === 'sound';           // a sound has a length of its own, never a window
  if (!sound && end - start < ITEM_MIN_S - 1e-9) throw new EditError(`An item shows at least ${ITEM_MIN_S} s.`);
  const [, seg] = remap.segmentAt(start);
  if (isHold(seg)) throw new EditError(`The ${nameOf(family, item)} cannot start on a held frame: drop it on the footage.`);
  const at = round3(remap.outputToSource(start)), shown = remap.storyTimes(at);
  const slack = 0.0015 / Math.min(1, Number(seg.rate ?? 1) || 1) + 1e-6;
  if (!shown.length || Math.abs(shown[0] - start) > slack)
    throw new EditError(`The ${nameOf(family, item)} cannot start there: that moment of the footage shows at `
      + `${shown.length ? shown[0].toFixed(2) : '?'} s in the video, and the item shows with it.`);
  item.anchor = {source_time: at};
  if (!sound) item.duration = round3(end - start);
  return doc;
}

// A copy of the text `id` shown from output second `start`, as long as the
// text: a new id `<id>.copy<n>`, never a hold (a copy shows over the
// footage). The title (`hook`) is not copied: two titles would both keep
// their time over every other text.
export function copyText(doc, id, start, remap) {
  const item = itemOf(doc, 'overlays', id);
  if (item.kind !== 'text') throw new EditError(TEXT_COPIES_ONLY);
  if (item.hook) throw new EditError('The title is not copied: add a new text instead.');
  const copy = {...structuredClone(item), id: freshId(takenIds(doc), `${id}.copy`, 1)};
  delete copy.hold;
  delete copy.pause;          // a copy is not asked to pause
  doc.overlays.push(copy);
  return moveItem(doc, 'overlays', copy.id, start, null, remap);
}

// How finely an edit keeps a field: shares and seconds to the millisecond,
// degrees to a tenth.
const NEEDED = new Set(['text', 'style']);         // a text's fields an edit never removes
const round4 = v => Math.round(v * 1e4) / 1e4;      // a box, to the desktop's four decimals
const KEEP = {size: round3, tilt: v => Math.round(v * 10) / 10, bbox: box => Array.isArray(box) ? box.map(round4) : box,
              position: v => isPlaced(v) ? {x: round3(v.x), y: round3(v.y)} : v};

// The item's `fields` set as one edit, every one checked first (all or
// none): null removes a field (back to the look's or the planner's), but a
// text's words and style are never removed. A text left without a template
// (by its template, its style or its pin) drops its tilt (a classic text
// cannot turn); a tilt asked of one is refused. `ctx`: what the fields are
// checked against (`fieldProblem`).
export function setItem(doc, family, id, fields, ctx) {
  const item = itemOf(doc, family, id), next = {...item};
  for (const [key, value] of Object.entries(fields)) {
    if (value === null || value === undefined) delete next[key];
    else next[key] = KEEP[key] ? KEEP[key](value) : value;
  }
  // a highlight aimed or boxed anew is redrawn from its box at Produce
  if (next.kind === 'highlight' && 'shape' in fields && next.shape !== 'arrow') { delete next.approach; delete next.tilt; }   // only an arrow comes in and tilts
  if (next.kind === 'highlight' && ['bbox', 'shape', 'approach', 'tilt'].some(key => !same(next[key], item[key]))) delete next.path;
  if (next.kind === 'text' && fields.tilt == null && !templateOf(next, ctx.templates)) delete next.tilt;
  for (const key of Object.keys(fields)) {
    const why = key in next || NEEDED.has(key) ? fieldProblem(next, key, next[key], ctx) : null;
    if (why) throw new EditError(why);
  }
  for (const key of Object.keys(item)) delete item[key];
  Object.assign(item, next);
  return doc;
}

const NEW_TEXT_S = 3.0;            // a new text's length

// What an item edit says when it dropped the tilt a classic text cannot keep.
export function tiltNote(before, after, family, id, fields) {
  const tilt = doc => doc[family].find(item => item.id === id)?.tilt;
  return tilt(before) && !tilt(after) && !('tilt' in fields) ? ' (tilt dropped: a classic text cannot turn)' : '';
}

// ---- the caption look and height ---
// The look's values stay what the desktop's import takes.
export function setCaptionLook(doc, fields) {
  const look = fields.captions || {};
  for (const [key, value] of Object.entries(look)) {
    const why = lookRange(key, value);
    if (why) throw new EditError(why);
  }
  Object.assign(doc.metadata.style.captions, look);
  if ('font' in fields) doc.metadata.style.fonts.captions = fields.font;
  return doc;
}

// The caption look and font back to `exported`'s (the style the job came with).
export function resetCaptionLook(doc, exported) {
  doc.metadata.style.captions = structuredClone(exported.captions);
  doc.metadata.style.fonts.captions = exported.fonts.captions;
  return doc;
}

// The caption block's bottom, a share of the height.
export function setCaptionHeight(doc, bottom) {
  if (!(bottom >= CAPTION_HEIGHT[0] && bottom <= CAPTION_HEIGHT[1]))
    throw new EditError(`A caption height is ${CAPTION_HEIGHT[0] * 100} to ${CAPTION_HEIGHT[1] * 100} percent of the height.`);
  doc.caption_height = {bottom: round3(bottom), auto: false};
  return doc;
}

// The caption height left to the desktop.
export function autoCaptionHeight(doc) {
  doc.caption_height = {bottom: doc.caption_height.bottom, auto: true};
  return doc;
}

// A new text shown from output second `at` (moved back so at least
// ITEM_MIN_S of the video is left), anchored to the footage there, for
// NEW_TEXT_S or what is left: `fields` its words, style and optional place.
export function addText(doc, at, fields, remap, ctx) {
  const {total, start} = startFor(at, remap);
  doc.overlays = doc.overlays || [];
  const item = {id: freshId(takenIds(doc), 'ov', doc.overlays.length), kind: 'text', text: fields.text, style: fields.style,
                ...(fields.position ? {position: KEEP.position(fields.position)} : {}), anchor: {source_time: 0}, duration: NEW_TEXT_S};
  for (const key of ['text', 'style', ...(fields.position ? ['position'] : [])]) {
    const why = fieldProblem(item, key, item[key], ctx);
    if (why) throw new EditError(why);
  }
  doc.overlays.push(item);
  return moveItem(doc, 'overlays', item.id, start, Math.min(total, start + NEW_TEXT_S), remap);
}

// The footage pauses while the text `id` shows (`on`: asked of Produce,
// which pauses it at the next break in the speech), or no longer (its
// hold goes now, with the time it took).
export function setPause(doc, id, on, ctx) {
  const item = itemOf(doc, 'overlays', id);
  const why = fieldProblem(item, 'pause', on, ctx);
  if (why) throw new EditError(why);
  if (on) { item.pause = true; return doc; }
  delete item.pause;
  const index = doc.timeline.findIndex(seg => seg.id === item.hold);
  if (index >= 0) removeHold(doc, index);
  delete item.hold;
  return doc;
}

const MARK_S = 2.5;                 // a drawn mark's length

// A circle, an arrow or a zoom on `box` (shares of the frame before the
// push-in), shown from output second `at`: Produce draws its clip from the
// box, nothing is located.
export function drawMark(doc, kind, box, at, remap) {
  if (!['circle', 'arrow', 'zoom'].includes(kind)) throw new EditError(`${kind} is not a mark.`);
  const {total, start} = startFor(at, remap);
  doc.overlays = doc.overlays || [];
  const id = freshId(takenIds(doc), 'ov', doc.overlays.length), bbox = box.map(round4);
  const why = fieldProblem({kind: kind === 'zoom' ? 'zoom' : 'highlight'}, 'bbox', bbox, {});
  if (why) throw new EditError(why);
  doc.overlays.push(kind === 'zoom' ? {id, kind: 'zoom', bbox, anchor: {source_time: 0}, duration: MARK_S}
    : {id, kind: 'highlight', shape: kind, bbox, anchor: {source_time: 0}, duration: MARK_S});
  return moveItem(doc, 'overlays', id, start, Math.min(total, start + MARK_S), remap);
}

const BLUR_S = 2.0;                 // a drawn blur's length of footage
const BLUR_MIN_S = 0.5;             // the least a blur is set to

// A box in order with some area: four shares of the clip's frame, left < right and top < bottom.
const boxProblem = box => box.length === 4 && box.every(v => v >= 0 && v <= 1) && box[0] < box[2] && box[1] < box[3]
  ? null : 'That box is outside the picture: draw it over the footage, not over the empty bars.';

// A blur on `box` (shares of the clip's frame as filmed: the preview maps
// the drawn box through `underPush` and `unplaced`) over the footage the
// playhead's clip shows from output second `at`, BLUR_S of it or to the
// clip's end: kept in footage seconds and footage space, it covers the
// same screen wherever that footage plays, whatever the cut or the crop.
export function drawBlur(doc, box, at, remap) {
  const [, seg] = remap.segmentAt(at);
  if (isHold(seg)) throw new EditError('A blur is drawn on moving footage: move the playhead off the held frame.');
  const kept = box.map(round4), why = boxProblem(kept);
  if (why) throw new EditError(why);
  const from = round3(remap.outputToSource(at)), to = round3(Math.min(Number(seg.source_end), from + BLUR_S));
  if (to - from < 0.1) throw new EditError('Too close to the end of the clip: move the playhead back.');
  doc.manual_blurs = [...(doc.manual_blurs || []), {source_start: from, source_end: to, box: kept}];
  return doc;
}

const blurOf = (doc, index) => {
  const blur = (doc.manual_blurs || [])[index];
  if (!blur) throw new EditError('That blur is gone.');
  return blur;
};

// A blur the creator drew, by its index: its box (in the clip's frame) or
// how many seconds of footage it covers from where it starts (at least BLUR_MIN_S).
export function setBlur(doc, index, {box, seconds}) {
  const blur = blurOf(doc, index);
  if (box !== undefined) {
    const kept = box.map(round4), why = boxProblem(kept);
    if (why) throw new EditError(why);
    blur.box = kept;
  }
  if (seconds !== undefined) {
    if (!(seconds >= BLUR_MIN_S)) throw new EditError(`A blur covers at least ${BLUR_MIN_S} s of footage.`);
    blur.source_end = round3(blur.source_start + seconds);
  }
  return doc;
}

export function removeBlur(doc, index) {
  blurOf(doc, index);
  doc.manual_blurs = doc.manual_blurs.filter((_, k) => k !== index);
  if (!doc.manual_blurs.length) delete doc.manual_blurs;
  return doc;
}

// A found blur (the private-screen check's, by its index) off or on again.
export function toggleFoundBlur(doc, index, off) {
  const blur = ((doc.privacy || {}).blurs || [])[index];
  if (!blur) throw new EditError('That blur is gone.');
  if (off) blur.off = true; else delete blur.off;
  return doc;
}

// The mark is found again at Produce by its target (one call): its box
// and drawing go. A mark drawn here has no target: nothing to find.
export function findAgain(doc, id) {
  const item = itemOf(doc, 'overlays', id);
  if (!hasTarget(item))
    throw new EditError(`The ${nameOf('overlays', item)} was drawn here: it has nothing to find. Move its box instead.`);
  forgetPlacement(item);
  return doc;
}

const forgetPlacement = item => { for (const key of ['bbox', 'path', 'verified']) delete item[key]; };

// Every mark with a target whose window shows footage of the shot forgets
// its placement: its box was found on the old crop, so Produce finds it
// again (one call each). A mark drawn here keeps its box: the editor sees it
// on the new crop.
function forgetMarksIn(doc, start, end, remap) {
  const shown = remap.sourceRangeToOutput(start, end), total = remap.outputDuration();
  const forgotten = (doc.overlays || []).filter(item => (item.kind === 'highlight' || item.kind === 'zoom') && hasTarget(item)
    && anchorOutputTimes(item.anchor, doc, remap).some(t => shown.some(([lo, hi]) => t < hi && Math.min(total, t + itemDuration(item)) > lo)));
  forgotten.forEach(forgetPlacement);
  return forgotten.length;
}

// The crop of a followed shot, the editor's (`doc.reframe`: [{source_start,
// source_end, centre}], the shot's collection seconds and a share of the
// clip's width). It replaces any crop overlapping the shot.
export function setReframe(doc, start, end, centre, remap) {
  if (!(end > start)) throw new EditError('A crop covers a stretch of footage.');
  if (!(centre >= 0 && centre <= 1)) throw new EditError('The crop is outside the footage.');
  doc.reframe = [...(doc.reframe || []).filter(crop => crop.source_end <= start + 1e-3 || crop.source_start >= end - 1e-3),
                 {source_start: round3(start), source_end: round3(end), centre: round4(centre)}]
    .sort((a, b) => a.source_start - b.source_start);
  forgetMarksIn(doc, start, end, remap);
  return doc;
}

// The crop the editor set over the shot holding collection second `at`, given back to the subject.
export function clearReframe(doc, at, remap) {
  const crop = (doc.reframe || []).find(c => c.source_start - 1e-3 <= at && at <= c.source_end + 1e-3);
  if (!crop) throw new EditError('That shot follows its subject already.');
  doc.reframe = doc.reframe.filter(other => other !== crop);
  if (!doc.reframe.length) delete doc.reframe;
  forgetMarksIn(doc, crop.source_start, crop.source_end, remap);
  return doc;
}

// A highlight freezes the footage for `seconds` while it shows (Produce
// holds the frame; a mark with a target has it checked there, one call; one
// drawn here is held on its box, no call), or no longer (null: its hold goes now).
export function setFreeze(doc, id, seconds) {
  const item = itemOf(doc, 'overlays', id);
  if (seconds !== null) {
    const why = fieldProblem(item, 'freeze', seconds, {});
    if (why) throw new EditError(why);
    item.freeze = round3(seconds);
    // A hold Produce already made goes on lasting as long as asked.
    const held = doc.timeline.findIndex(seg => seg.id === item.hold);
    if (held >= 0) setHold(doc, held, {duration: item.freeze});
    return doc;
  }
  delete item.freeze;
  const index = doc.timeline.findIndex(seg => seg.id === item.hold);
  if (index >= 0) removeHold(doc, index);
  delete item.hold;
  return doc;
}

// The part labels of a story in parts. `fields`: `part`, `profile`,
// `previously` (the words; null: the language's), `label_top` (a share of
// the height; null: the rule's), `colour` (the stickers'), `tapes` (the two
// washi tapes' colours). Every field is checked before anything changes.
const LABEL_WORDS = ['part', 'profile', 'previously'];
export function setLabels(doc, fields) {
  const meta = doc.metadata, story = (meta.series || {}).story || {};
  if ((story.parts || 1) < 2) throw new EditError('Only a story in parts has part labels.');
  const look = (meta.style || {}).series || {};
  for (const key of LABEL_WORDS)
    if (fields[key] != null && !(typeof fields[key] === 'string' && fields[key].trim()))
      throw new EditError(`The ${key} label needs words.`);
  const top = fields.label_top;
  if (top != null && !(typeof top === 'number' && top >= RANGES.labelTop[0] && top <= RANGES.labelTop[1]))
    throw new EditError(`The labels sit between ${RANGES.labelTop[0]} and ${RANGES.labelTop[1]} of the height.`);
  if (fields.colour !== undefined && !(typeof fields.colour === 'string' && HEX.test(fields.colour)))
    throw new EditError('The sticker colour needs a #rrggbb colour.');
  const tapes = fields.tapes;
  if (tapes !== undefined) {
    if (look.look !== 'tape') throw new EditError('This look has no tape labels.');
    if (!(Array.isArray(tapes) && tapes.length === 2 && tapes.every(c => HEX.test(c))))
      throw new EditError('The tapes are two #rrggbb colours.');
  }
  const series = meta.series, own = {...(series.labels || {})};
  for (const key of LABEL_WORDS) if (key in fields) { if (fields[key] == null) delete own[key]; else own[key] = fields[key].trim(); }
  if (Object.keys(own).length) series.labels = own; else delete series.labels;
  if ('label_top' in fields) { if (top == null) delete series.label_top; else series.label_top = round4(top); }
  if (fields.colour !== undefined) look.colour = fields.colour;
  if (tapes !== undefined) look.tapes = tapes;
  return doc;
}

// What sourcing made and learned about a picture or cutaway (the
// desktop's "search again" list).
const SOURCED = ['path', 'verified', 'source_image_url', 'actual_depicts', 'source', 'bbox', 'image_model',
                 'source_channel', 'source_video_id', 'source_video_timestamp', 'clip_anchor_offset'];

// Another picture, or cutaway, for the item `id`: what sourcing made and
// learned goes; its request (search terms, prompt) stays; the import
// archives the old file and Produce sources a new one (a search, or an AI
// picture: paid). Only a picture or a cutaway is sourced.
export function anotherPicture(doc, family, id) {
  const item = itemOf(doc, family, id);
  if (family === 'overlays' && (item.kind || 'image') !== 'image')
    throw new EditError(`The ${nameOf(family, item)} is not sourced: only a picture or a cutaway is.`);
  for (const key of SOURCED) delete item[key];
  return doc;
}

// An uploaded picture takes the place of the picture or still cutaway `id`
// (a new file, named `name`: `uploads.js`): its request stays, what sourcing
// made and learned goes, and the desktop retires the old file at import. A
// video cutaway is not a picture.
export function replacePicture(doc, family, id, name) {
  const item = itemOf(doc, family, id);
  if (family === 'overlays' && (item.kind || 'image') !== 'image')
    throw new EditError(`The ${nameOf(family, item)} is not a picture.`);
  if (family === 'broll' && item.type === 'video') throw new EditError('A video cutaway is replaced by a clip, not a picture.');
  for (const key of SOURCED) delete item[key];
  Object.assign(item, {path: name, source: 'upload'});
  return doc;
}

// An uploaded sound (a new file, named `name`) in place of the sound overlay `id`'s: its request and length
// stay, and it plays from the file's own loudest moment (measured when it was taken in).
export function replaceSound(doc, id, name) {
  const item = soundOverlay(doc, id);
  Object.assign(item, {path: name, source: 'upload'});
  return doc;
}

// Another sound for the sound overlay `id`: its file goes and its request stays, so Produce asks for a new one
// (a sound-effect call).
export function anotherSound(doc, id) {
  const item = soundOverlay(doc, id);
  delete item.path;
  delete item.source;
  return doc;
}

function soundOverlay(doc, id) {
  const item = itemOf(doc, 'overlays', id);
  if ((item.kind || 'image') !== 'sound') throw new EditError(`The ${nameOf('overlays', item)} is not a sound.`);
  return item;
}

const NEW_PICTURE = {size: 0.4, position: 'top_right', entry: 'pop'};

// An uploaded picture shown from output second `at` (moved back so at
// least ITEM_MIN_S of the video is left), anchored to the footage there,
// for NEW_TEXT_S or what is left.
export function addPicture(doc, at, name, remap) {
  const {total, start} = startFor(at, remap);
  doc.overlays = doc.overlays || [];
  const item = {id: freshId(takenIds(doc), 'ov', doc.overlays.length), kind: 'image', path: name, source: 'upload', ...NEW_PICTURE,
                anchor: {source_time: 0}, duration: NEW_TEXT_S};
  doc.overlays.push(item);
  return moveItem(doc, 'overlays', item.id, start, Math.min(total, start + NEW_TEXT_S), remap);
}

// What hangs on lines that are gone goes too: an item anchored to one (by
// its id), a note pinned to one (by its id or the gap it was written for),
// the caption fixes of one.
function takeAlong(doc, lines) {
  const fixes = (doc.caption_edits || {}).narration;
  for (const unit of lines) if (fixes) delete fixes[unit.id];      // its caption fixes
  const stillUsed = new Set((doc.narration || []).map(unit => unit.gap_id).filter(Boolean));   // lines can share a gap
  const names = new Set(lines.flatMap(unit => [unit.id, unit.gap_id]).filter(name => name && !stillUsed.has(name)));
  if (!names.size) return;
  for (const family of ['overlays', 'broll'])
    for (const item of [...(doc[family] || [])])
      if (names.has((item.anchor || {}).narration_id) && doc[family].includes(item)) dropItem(doc, family, item);
  dropNotes(doc, names);
}

// Lines and silences that lost their footage go, with what hangs on them.
function dropLines(doc, gone) {
  if (!gone.length) return;
  const set = new Set(gone);
  if (doc.narration) doc.narration = doc.narration.filter(unit => !set.has(unit));
  if (doc.silences) doc.silences = doc.silences.filter(silence => !set.has(silence));
  takeAlong(doc, gone.filter(unit => 'window' in unit));
}

// Everything an edit removed from `before` to make `after`, by
// name for the status line: lines, cutaways, texts, pictures and marks,
// holds, silences, and the editing notes it dropped. `own` lists the ids
// the edit itself names (the hold a removal removes); a clip is never
// named (a split's or a rejoin's ids come and go with the footage kept).
const OVERLAY_NOUNS = {text: 'text', image: 'picture', sound: 'sound'};
export function removedBy(before, after, own) {
  const names = [], holds = doc => doc.timeline.filter(isHold);
  for (const [items, noun] of [[doc => doc.narration, () => 'narration'], [doc => doc.broll, () => 'cutaway'],
                               [doc => doc.overlays, item => OVERLAY_NOUNS[item.kind || 'image'] || 'mark'],
                               [holds, () => 'hold']]) {
    const kept = new Set((items(after) || []).map(item => item.id));
    for (const item of items(before) || [])
      if (!kept.has(item.id) && !own.includes(item.id)) names.push(`${noun(item)} ${item.id}`);
  }
  const silences = (before.silences || []).length - (after.silences || []).length;
  if (silences) names.push(`${silences} silence${silences > 1 ? 's' : ''}`);
  const notes = (after.directives || []).filter((note, i) =>
    note.status === 'dropped' && before.directives[i].status !== 'dropped').length;
  if (notes) names.push(`${notes} editing note${notes > 1 ? 's' : ''}`);
  return names;
}

// The lines an edit cut short (the footage they ran on over went, moved or
// changed), by name for the status line.
export function shortenedBy(before, after) {
  const length = unit => unit.span ? unit.span[1] - unit.span[0] : Infinity;
  const was = new Map((before.narration || []).map(unit => [unit.id, length(unit)]));
  return (after.narration || []).filter(unit => length(unit) < (was.get(unit.id) ?? -Infinity) - 1e-6)
    .map(unit => `narration ${unit.id}`);
}

export function splitClip(doc, index, sourceT) {
  const seg = clipAt(doc, index, 'split');
  sourceT = round3(sourceT);
  if (sourceT - seg.source_start < CLIP_MIN_S || seg.source_end - sourceT < CLIP_MIN_S)
    throw new EditError(`Too close to the clip's edge: both parts must last ${CLIP_MIN_S} s.`);
  return cut(doc, index, sourceT);
}

// The clip at `index` in two at collection second `sourceT` (three
// decimals): what starts from there on moves to the second part, a line
// across it runs on into it.
function cut(doc, index, sourceT) {
  const seg = doc.timeline[index], tailId = newId(doc, `${seg.id}.`);
  const tail = {...structuredClone(seg), id: tailId, source_start: sourceT};
  delete tail.elastic;
  delete seg.elastic;
  seg.source_end = sourceT;
  doc.timeline.splice(index + 1, 0, tail);
  const after = doc.timeline[index + 2];
  if (after && after.holds === seg.id) after.holds = tailId;
  for (const unit of boundTo(doc, seg.id)) if (unit.span[0] >= sourceT - 1e-6) unit.segment_id = tailId;
  refreshSummaryWindows(doc);
  return doc;
}

// Split the clip under output second `t` there, unless `t` is on a hold or
// leaves a part that stays shorter than CLIP_MIN_S (the clip's edge is the
// cut). `stays`: 'both' parts, or only the 'head' or the 'tail' (the other
// goes, so it may be any length).
export function splitAtOutput(doc, t, stays = 'both') {
  const remap = new TimeRemap(doc.timeline);
  const [index, seg] = remap.segmentAt(Math.min(Math.max(t, 0), remap.outputDuration()));
  if (!plain(seg)) return doc;
  const sourceT = round3(seg.source_start + (t - remap.segmentOutputRange(index)[0]) * Number(seg.rate ?? 1));
  const least = part => stays === 'both' || stays === part ? CLIP_MIN_S : 0.001;   // a part that goes need only exist
  if (sourceT - seg.source_start < least('head') || seg.source_end - sourceT < least('tail')) return doc;
  return cut(doc, index, sourceT);
}

export function deleteClip(doc, index) {
  const timeline = doc.timeline, seg = clipAt(doc, index, 'deleted');
  if (timeline.filter(plain).length === 1) throw new EditError('The video needs at least one clip.');
  const vlog = !isBound(doc);
  const lo = seg.source_start - SHARP_REACH_S, hi = seg.source_end + SHARP_REACH_S, gone = new Set([index]);
  for (const step of [-1, 1])
    for (let i = index + step; i >= 0 && i < timeline.length && !plain(timeline[i]); i += step)
      if (lo <= timeline[i].freeze_at && timeline[i].freeze_at <= hi) gone.add(i);
  const stretches = [...gone].sort((a, b) => b - a).map(i => outRange(doc, i));
  const ids = new Set([...gone].map(i => timeline[i].id));
  doc.timeline = timeline.filter((_, i) => !gone.has(i));
  for (const item of doc.overlays || []) if (ids.has(item.hold)) delete item.hold;
  dropLines(doc, [...(doc.narration || []), ...(doc.silences || [])].filter(u => ids.has(u.segment_id)));
  clampBoundSpans(doc);
  if (vlog) takeAlong(doc, stretches.flatMap(([a, b]) => removeTime(doc, a, b)));   // all times first: the cascade may shift them
  dropNotes(doc, ids);
  refreshSummaryWindows(doc);
  return doc;
}

// Ends the clip at `index` at collection second `end`; the frame held at its
// end moves as far, or the picture would jump into the hold.
function moveEnd(timeline, index, end) {
  const seg = timeline[index], hold = timeline[index + 1], moved = end - seg.source_end;
  seg.source_end = round3(end);
  if (hold && isHold(hold) && hold.holds === seg.id)
    hold.freeze_at = round3(Math.min(seg.source_end, Math.max(seg.source_start, hold.freeze_at + moved)));
}

// The bound lines and quiet stretches that end where the clip at `index`
// does: a frame held at its end is theirs.
function endingWith(doc, index) {
  const timeline = doc.timeline, end = timeline[index].source_end;
  return [...(doc.narration || []), ...(doc.silences || [])].filter(unit => {
    const clip = unit.segment_id ? timeline.findIndex(seg => seg.id === unit.segment_id) : -1;
    return clip >= 0 && Math.abs(unit.span[1] - end) < 1e-3 && continuingPieces(timeline, clip).includes(index);
  });
}

// What the desktop held under a line its clip was too short for goes: its own
// picture played back and forth, or the seconds it added to another hold.
function releaseHold(doc, index) {
  const hold = doc.timeline[index];
  if ('own_duration' in hold) {
    hold.duration = hold.own_duration;
    delete hold.own_duration;
  } else if (hold.role === 'hold' && hold.motion === 'boomerang') removeHold(doc, index);
}

export function trimClip(doc, index, start, end, footageDuration) {
  const seg = clipAt(doc, index, 'trimmed');
  start = round3(Math.max(0, start));
  end = round3(Math.min(footageDuration, end));
  if (end - start < CLIP_MIN_S) throw new EditError(`A clip lasts at least ${CLIP_MIN_S} s.`);
  const vlog = !isBound(doc), rate = Number(seg.rate ?? 1), [o0, o1] = outRange(doc, index);
  const head = (seg.source_start - start) / rate, tail = (end - seg.source_end) / rate, oldStart = seg.source_start;
  const longer = end > seg.source_end + 1e-3;
  const along = doc.timeline[index + 1]?.holds === seg.id || !longer ? endingWith(doc, index) : [];
  seg.source_start = start;
  moveEnd(doc.timeline, index, end);
  // A line that ended with the clip ends with it still, at a later end only when it ran on through a
  // frame held there: the footage shown now takes the place of what was held for it.
  for (const unit of along) unit.span = [unit.span[0], end];
  if (longer && along.length) releaseHold(doc, index + 1);
  delete seg.elastic;
  if (start !== oldStart)          // a line starting before the new start starts there...
    for (const unit of boundTo(doc, seg.id)) unit.span = [Math.max(unit.span[0], start), unit.span[1]];
  clampBoundSpans(doc);           // ...and one running past where its footage stops now ends there
  dropLines(doc, boundTo(doc, seg.id).filter(unit => unit.span[1] - unit.span[0] < 0.05));
  if (vlog) {        // the later edge first, so the earlier times stay valid
    const removed = [];
    if (tail < 0) removed.push(...removeTime(doc, o1 + tail, o1)); else if (tail > 0) insertTime(doc, o1, tail);
    if (head < 0) removed.push(...removeTime(doc, o0, o0 - head)); else if (head > 0) insertTime(doc, o0, head);
    takeAlong(doc, removed);
  }
  refreshSummaryWindows(doc);
  return doc;
}

// The items that belong together around the clip at `index`: the hold that
// opens it and the holds that hold its end, as [first, last].
function blockOf(timeline, index) {
  const id = timeline[index].id;
  let first = index, last = index;
  if (first > 0 && timeline[first - 1].opens === id) first--;
  while (last + 1 < timeline.length && timeline[last + 1].holds === id) last++;
  return [first, last];
}

// Where an item may go near the gap `at`: never between a clip and its
// holds (before the clip's own opener, or after its last hold).
export function gapAt(doc, at) {
  const timeline = doc.timeline;
  timeline.forEach((seg, i) => {
    if (!plain(seg)) return;
    const [first, last] = blockOf(timeline, i);
    if (at > first && at <= last) at = at <= i ? first : last + 1;
  });
  return at;
}

// The clip at `from` with its own holds moves to play before the item now at
// `to` (the end: `doc.timeline.length`); a vlog's lines over it move with it.
export function moveClip(doc, from, to) {
  clipAt(doc, from, 'moved');
  const timeline = doc.timeline, [first, last] = blockOf(timeline, from);
  to = gapAt(doc, to);
  if (to >= first && to <= last + 1) return doc;
  if (!isBound(doc)) {
    const remap = new TimeRemap(timeline);
    moveTime(doc, remap.segmentOutputRange(first)[0], remap.segmentOutputRange(last)[1],
             to < timeline.length ? remap.segmentOutputRange(to)[0] : remap.outputDuration());
  }
  const block = timeline.splice(first, last - first + 1);
  timeline.splice(to > last ? to - block.length : to, 0, ...block);
  clampBoundSpans(doc);
  refreshSummaryWindows(doc);
  return doc;
}

// A clip of collection seconds [start, end) played before the item at `at`.
export function addClip(doc, at, start, end, footageDuration) {
  start = round3(Math.max(0, start));
  end = round3(Math.min(footageDuration, end));
  if (end - start < CLIP_MIN_S) throw new EditError(`A clip lasts at least ${CLIP_MIN_S} s.`);
  at = gapAt(doc, Math.min(Math.max(at, 0), doc.timeline.length));
  const outAt = at < doc.timeline.length ? outRange(doc, at)[0] : new TimeRemap(doc.timeline).outputDuration();
  doc.timeline.splice(at, 0, {id: newId(doc, 'seg'), source_start: start, source_end: end, role: 'context',
                              why: 'added in the editing station'});
  if (!isBound(doc)) insertTime(doc, outAt, end - start);
  clampBoundSpans(doc);
  refreshSummaryWindows(doc);
  return doc;
}

// Output seconds [a, b) split free at both ends (`going`: the part inside
// goes, so only the parts outside must last CLIP_MIN_S): the ids of the
// clips and holds whose middle lies inside. A range with none inside (an
// end fell on a cut within CLIP_MIN_S of the other) is refused with `why`.
function rangeItems(doc, a, b, going, why) {
  if (b - a < 0.05) throw new EditError('Mark a range with I and O first.');
  splitAtOutput(doc, b, going ? 'tail' : 'both');
  splitAtOutput(doc, a, going ? 'head' : 'both');
  const remap = new TimeRemap(doc.timeline);
  const inside = doc.timeline.map((seg, i) => [seg.id, ...remap.segmentOutputRange(i)])
    .filter(([, o0, o1]) => a <= (o0 + o1) / 2 && (o0 + o1) / 2 < b).map(([id]) => id);
  if (!inside.length) throw new EditError(why);
  return inside;
}

// S with a range: the range becomes clips of its own.
export function splitRange(doc, a, b) {
  rangeItems(doc, a, b, false, `Not split: the range is too short to be a clip of its own (a clip lasts at least ${CLIP_MIN_S} s).`);
  return doc;
}

// Output seconds [a, b) cut out: every clip and hold inside goes.
export function deleteRange(doc, a, b) {
  const inside = rangeItems(doc, a, b, true, `Nothing deleted: the range lies within ${CLIP_MIN_S} s of a cut, and the `
    + `clip left between them would be shorter than that. Mark the range from the cut.`);
  if (doc.timeline.filter(plain).every(seg => inside.includes(seg.id)))
    throw new EditError('That range is the whole video.');
  for (const id of inside.reverse()) {
    const index = doc.timeline.findIndex(seg => seg.id === id);
    if (index < 0) continue;                                 // a hold that went with its clip
    if (plain(doc.timeline[index])) deleteClip(doc, index);
    else removeHold(doc, index);
  }
  return doc;
}

const TURNS = [0, 90, 180, 270];
const SENTENCE_REACH_S = 4.0;            // how far a clip may run on to finish its sentence

const setOrDrop = (target, key, value) => { if (value) target[key] = value; else delete target[key]; };

// The holds that belong to the clip at `index`: one that opens it, the ones holding its end.
const ownHolds = (doc, index) => {
  const [first, last] = blockOf(doc.timeline, index);
  return doc.timeline.slice(first, last + 1).filter((_, i) => first + i !== index);
};

function holdSeconds(seconds) {
  seconds = round3(seconds);
  if (!(seconds >= RANGES.hold[0] && seconds <= RANGES.hold[1])) throw new EditError(`A hold lasts ${RANGES.hold[0]} to ${RANGES.hold[1]} s.`);
  return seconds;
}

// A vlog's lines after a hold that went from `old` to `length` seconds at
// `start`: time added or removed at its end (a held frame shows nothing to
// keep a line on).
function resized(doc, start, old, length) {
  if (isBound(doc) || length === old) return;
  if (length < old) takeAlong(doc, removeTime(doc, start + length, start + old));
  else insertTime(doc, start + old, length - old);
}

export function setClip(doc, index, fields) {
  const seg = clipAt(doc, index, 'changed');
  // Every field is checked before anything changes.
  const rate = 'rate' in fields ? Number(fields.rate) : null;
  if (rate !== null && !(rate >= RANGES.speed[0] && rate <= RANGES.speed[1])) throw new EditError(`A speed is ${RANGES.speed[0]}x to ${RANGES.speed[1]}x.`);
  if ('rotate' in fields && !TURNS.includes(Number(fields.rotate))) throw new EditError('A clip turns by quarter turns.');
  // A clip's own zoom (0: the whole picture, 1: it fills the frame, more: closer; null: as the video, its point
  // going with it) and the point it shows round ([x, y] shares of the picture; null: it follows its subject).
  const zoom = 'zoom' in fields && fields.zoom !== null ? Number(fields.zoom) : null;
  if (zoom !== null && !(zoom >= 0 && zoom <= ZOOM_MAX)) throw new EditError(`A zoom is 0 to ${ZOOM_MAX * 100}%.`);
  const point = fields.at ?? null;
  if (point !== null && !(Array.isArray(point) && point.length === 2 && point.every(v => typeof v === 'number' && v >= 0 && v <= 1)))
    throw new EditError('A clip is placed inside its picture.');
  if (point !== null && (zoom ?? ('zoom' in fields ? null : seg.zoom ?? null)) === null) throw new EditError('A clip placed by hand has its own zoom.');
  const [o0, o1] = outRange(doc, index);
  if (rate !== null) {
    setOrDrop(seg, 'rate', rate === 1 ? 0 : rate);
    // A vlog's lines inside the clip keep their moment of the footage.
    if (!isBound(doc)) scaleTime(doc, o0, o1, (seg.source_end - seg.source_start) / rate / (o1 - o0));
  }
  for (const target of [seg, ...ownHolds(doc, index)]) {
    if ('rotate' in fields) setOrDrop(target, 'rotate', Number(fields.rotate));
    if ('mirror' in fields) setOrDrop(target, 'mirror', !!fields.mirror);
    if ('zoom' in fields) {
      if (zoom === null) { delete target.zoom; delete target.at; } else target.zoom = round4(zoom);
    }
    if ('at' in fields) {
      if (point === null) delete target.at; else target.at = point.map(round4);
    }
  }
  // What was located on the clip's old view is found again at Produce.
  if ('zoom' in fields || 'at' in fields) forgetMarksIn(doc, seg.source_start, seg.source_end, new TimeRemap(doc.timeline));
  if ('picture_only' in fields) setOrDrop(seg, 'picture_only', !!fields.picture_only);
  refreshSummaryWindows(doc);
  return doc;
}

// The clip's grade (null: none, a preset of the project's grades or the
// preview look) set on it and copied to its own holds; a pause hold keeps
// its "tip pause" dimming, composed on the new grade.
export function setClipLook(doc, index, look, rules) {
  const seg = clipAt(doc, index, 'changed');
  for (const target of [seg, ...ownHolds(doc, index)]) {
    if (target.role === 'pause')
      target.grade = {name: 'tip pause', filters: look ? `${look.filters},${rules.tip_pause_look}` : rules.tip_pause_look};
    else setOrDrop(target, 'grade', look && {name: look.name, filters: look.filters});
  }
  return doc;
}

// The kind of the opening teaser, which the planner's rules read.
export function setHookKind(doc, kind) {
  if (!HOOK_KINDS.includes(kind)) throw new EditError('A teaser is a cliffhanger or a reaction.');
  doc.metadata.hook = kind;
  return doc;
}

// A still hold of `seconds` right after the clip, on the frame the page
// picked (`freezeAt`, kept inside the clip), tagged as the clip's own so
// the line ending with the clip runs through it.
export function holdAfter(doc, index, seconds, freezeAt) {
  const seg = clipAt(doc, index, 'held');
  seconds = holdSeconds(seconds);
  const next = doc.timeline[index + 1];
  if (next && next.holds === seg.id) throw new EditError('This clip already ends on a hold: select the hold to change it.');
  const end = outRange(doc, index)[1];
  doc.timeline.splice(index + 1, 0, {
    id: newId(doc, `${seg.id}.hold`), holds: seg.id,
    freeze_at: round3(Math.min(seg.source_end, Math.max(seg.source_start, freezeAt))),
    duration: seconds, role: 'hold', sharp: true,
    ...(seg.grade ? {grade: seg.grade} : {}), ...(seg.rotate ? {rotate: seg.rotate} : {}),
    ...(seg.mirror ? {mirror: true} : {}), ...(seg.zoom != null ? {zoom: seg.zoom} : {}), ...(seg.at ? {at: seg.at} : {})});
  if (!isBound(doc)) insertTime(doc, end, seconds);
  refreshSummaryWindows(doc);
  return doc;
}

// The clip a hold belongs to (the one it holds the end of, or opens), or undefined.
export const holdClip = (doc, hold) => doc.timeline.find(seg => plain(seg) && (seg.id === hold.holds || seg.id === hold.opens));

export function setHold(doc, index, fields) {
  const hold = doc.timeline[index];
  if (!hold || plain(hold)) throw new EditError('That is not a hold.');
  // Every field is checked before anything changes.
  const seconds = 'duration' in fields ? holdSeconds(fields.duration) : null;
  const at = 'freeze_at' in fields ? round3(Number(fields.freeze_at)) : null;
  const clip = holdClip(doc, hold);
  if (at !== null && (!Number.isFinite(at) || (clip && !(clip.source_start <= at && at <= clip.source_end))))
    throw new EditError('A hold freezes a frame of its own clip.');
  if (seconds !== null) {
    resized(doc, outRange(doc, index)[0], hold.duration, seconds);
    hold.duration = seconds;
    delete hold.own_duration;       // its own from now on, whatever a line's take had added
  }
  if (at !== null) {
    hold.freeze_at = at;
    hold.sharp = true;
  }
  refreshSummaryWindows(doc);
  return doc;
}

// How a clip plays: what two parts must share to be one clip again, as
// stored (a missing field is not its explicit default: no rate is not rate 1).
const playing = seg => ['rate', 'rotate', 'mirror', 'picture_only', 'grade', 'zoom', 'at'].map(key => seg[key] ?? null);

// Whether `hold` is what split `tail` off `head`, by the desktop's rule:
// an opener, a mid-line freeze its line plays on over, or the narration's
// shot played back and forth under a line that ended inside the clip (its
// tail is named after the head). A hold of a clip's end split nothing.
const splitBy = (hold, head, tail) => hold.opens === tail.id || (hold.holds === head.id
  && (['freeze', 'pause'].includes(hold.role) || (hold.motion === 'boomerang' && String(tail.id).startsWith(`${head.id}.`))));

// How far from the hold at `index` a vlog's line it was made for may end, in
// output seconds: the desktop puts a hold a sliver (MIN_PIECE_S) of footage
// from a clip's edge at that edge, and a slowed clip plays it for longer.
const sliverBeside = (timeline, index) => MIN_PIECE_S / Math.min(1,
  ...[timeline.slice(0, index).reverse(), timeline.slice(index + 1)].map(side => side.find(plain)?.rate ?? 1)) + 1e-6;

export function removeHold(doc, index) {
  const hold = doc.timeline[index];
  if (!hold || plain(hold)) throw new EditError('That is not a hold.');
  const [start, end] = outRange(doc, index), sliver = sliverBeside(doc.timeline, index);
  doc.timeline.splice(index, 1);
  for (const item of doc.overlays || []) if (item.hold === hold.id) { delete item.hold; delete item.pause; }   // no pause asked again
  dropNotes(doc, new Set([hold.id]));
  if (!isBound(doc)) {
    takeAlong(doc, removeTime(doc, start, end, sliver));
    return doc;
  }
  // The two parts of a clip the hold split join again, by the desktop's own
  // rule, when the tail's footage starts within a millisecond of the head's
  // end (wherever the hold's frame was re-picked since) and both store the
  // same speed, turn, mirror, sound and grade; the lines it moved get their
  // start back, the clip its elastic band (under a name card's frame, the one
  // it had). Parts that differ keep their own settings: only the hold goes.
  const head = index > 0 ? doc.timeline[index - 1] : null, tail = doc.timeline[index] || null;
  const units = [...(doc.narration || []), ...(doc.silences || [])].filter(u => u.segment_id);
  const playsOn = head && tail && plain(head) && plain(tail) && Math.abs(head.source_end - tail.source_start) < 1e-3;
  if (hold.card_freeze && playsOn) {       // a name card's held frame took its time from its clip's end,
    const last = continuingPieces(doc.timeline, index).at(-1), part = doc.timeline[last];   // split again since or not
    const cut = part.source_end, ending = endingWith(doc, last);
    moveEnd(doc.timeline, last, cut + round3((hold.own_duration ?? hold.duration) * (part.rate ?? 1)));
    for (const unit of ending) unit.span[1] = part.source_end;       // and from what ran to it
  }
  if (playsOn && splitBy(hold, head, tail) && same(playing(head), playing(tail))) {
    head.source_end = tail.source_end;
    for (const unit of units) {
      if (unit.segment_id === tail.id) unit.segment_id = head.id;
      if (unit.id !== undefined && hold.lines_from && unit.id in hold.lines_from) unit.span[0] = hold.lines_from[unit.id];
    }
    for (const seg of doc.timeline) if (seg.holds === tail.id) seg.holds = head.id;
    for (const note of doc.directives || []) if (note.target_id === tail.id) note.target_id = head.id;
    doc.timeline.splice(index, 1);
    const length = head.source_end - head.source_start;
    const band = hold.card_freeze ? hold.elastic : {min: round3(length), max: round3(length * 1.5)};
    if (band) head.elastic = band;
  }
  refreshSummaryWindows(doc);
  return doc;
}

// The clip runs on to the end of the next statement within
// SENTENCE_REACH_S (a question is no ending: its answer is).
export function extendToSentenceEnd(doc, index, words, footageDuration) {
  const seg = clipAt(doc, index, 'extended');
  const final = word => endsSentence(word) && !String(word).trimEnd().replace(/["'”’»)]+$/, '').endsWith('?');
  const spoken = words.filter(w => w.start != null && w.end != null).sort((a, b) => a.start - b.start);
  const inside = spoken.filter(w => seg.source_start <= w.start && w.start < seg.source_end);
  if (!inside.length) throw new EditError('Nobody speaks in this clip.');
  if (final(inside[inside.length - 1].word)) throw new EditError('This clip already ends on a sentence.');
  const after = spoken.filter(w => w.start >= seg.source_end);
  for (let i = 0; i < after.length; i++) {
    const w = after[i];
    if (w.end - seg.source_end > SENTENCE_REACH_S || w.end > footageDuration) break;
    if (final(w.word)) {
      const following = i + 1 < after.length ? after[i + 1].start : footageDuration;
      return trimClip(doc, index, seg.source_start, Math.min(tailEnd(w.end, following), footageDuration), footageDuration);
    }
  }
  throw new EditError(`No sentence ends within ${SENTENCE_REACH_S} s after this clip.`);
}
