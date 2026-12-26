// The editing station: open a job, edit its cut and its captions, return
// the edit. This module owns the state (the document, the caption fixes,
// the cues recomputed from both) and one undo history, and wires the
// preview, the transport, the timeline and the panels; the session (open,
// resume, the autosave) and the scripted checks' handle have their own modules.
import './theme.js';
import {openWriter, readFile, removeFile, writeFile} from './store.js';
import {saveReturn, writeReturn} from './zipio.js';
import {Compositor, addUpload, setupCompositor} from './compositor.js';
import {extensionOf, pictureProblem, sha256Hex, soundFileProblem, soundName, roleProblem, soundSecondsProblem, uploadName} from './uploads.js';
import {CONTEXT_LOST, NO_WEBGL2, carriesLooks, showsLook} from './glfx.js';
import {Player} from './player.js';
import {Engine, measureSound, takeShape} from './audio.js';
import * as mixcheck from './mixcheck.js';
import {mixPlan, musicPlay, producedPlan, replanSound} from './mixplan.js';
import {hasMusic, mixRuns} from './soundrules.js';
import {Timeline, clock, gapName, said} from './timeline.js';
import {Inspector} from './inspector.js';
import {Preview} from './preview.js';
import {Strip} from './strip.js';
import {History} from './history.js';
import {applyFixes, attachRows, captionWords, cueSourceWords, narratorFix, returnCues, sameCues, subtitleChunks} from './cues.js';
import * as edits from './edits.js';
import * as soundedit from './soundedit.js';
import {newWarnings, refusal} from './lint.js';
import {replanMusic} from './music.js';
import {count, notDrawn, pendingLine, pendingWork, producedMixHeard, producesFirst, renderBlockers, soundChip, soundSentences} from './pending.js';
import {anchorOutputTimes, itemDuration, soundPlacements} from './placements.js';
import {LABEL_TOP, manualSpans, seriesWords} from './labels.js';
import {isHold, round3, same, shotAround} from './remap.js';
import {FrameGrabber} from './frames.js';
import {hookKind, hookProblems, teaserCount} from './hook.js';
import {fixRefusal, fixText, pauseBlocked, templateOf, typedRefusal} from './rules.js';
import {textLook, textShare} from './textlayout.js';
import {hexColour} from './captions.js';
import {joinWords} from './viewertext.js';
import {cannotRender, encodingOf, renderCaps} from './media.js';
import {Mezz, noFootage, stretchesOf} from './mezz.js';
import {FINAL_FILE, NEEDS_WEBGL2, describe, renderFinal} from './render.js';
import {finalSources} from './finalaudio.js';
import {uncleanedSentence} from './finalplan.js';
import {docHash, fileSha256, sameRender} from './sha256.js';
import * as session from './session.js';
import * as checks from './checks.js';
import {$} from './dom.js';

// The open job and what the editor made of it.
const state = {job: null, dir: null, data: null, doc: null, fixes: [], uploads: new Map(), cues: [], pending: null, orphans: [], mixCheck: null,
               selection: null, range: null, work: Promise.resolve(),
               rendering: false, rendered: null};          // rendered: {docHash, sha256, settings} of the final in the job's folder
const history = new History();
const panels = [];                  // views with refresh(state), redrawn after every change
let compositor = null, player = null, engine = null, timeline = null, grabber = null, looks = null, opened = false;
let noWebGL2 = false;                // this browser cannot draw the looks the job carries
let shapes = new Map();             // the open job's narration takes as sound shapes (file -> shape, null while decoding)
let footage = null, caps = null;     // the open job's shipped footage (opened by the first render or check that reads it); what this browser can render (asked by the first Render click, never at open: the library loads on demand)
const thumbnails = new Map();

// What the page says: under the file picker until a job is open, then on the bar.
function say(text, error) {
  const line = $('work').hidden ? $('loadMsg') : $('status');
  line.textContent = text;
  line.classList.toggle('error', !!error);
}
// A problem stays said until it is solved (an edit not saved, captions
// that could not be recomputed), whatever passing message follows.
const problems = new Map();
function problem(key, text) {
  if (text) problems.set(key, text);
  else problems.delete(key);
  $('problems').textContent = [...problems.values()].join(' ');
  $('problems').hidden = !problems.size;
}

// Another job's pictures (a failed open's) go when a job is opened.
function clearThumbnails() {
  for (const bitmap of thumbnails.values()) if (bitmap) bitmap.close();
  thumbnails.clear();
  problem('thumbnails', null);
}

// What a failed open built goes: its media stop and let go of their files.
// The timeline, bound to its canvas, stays for the next job.
function teardown() {
  const media = [player && player.video, grabber && grabber.video];
  for (const element of media.filter(Boolean)) {
    element.pause();
    URL.revokeObjectURL(element.src);
    element.removeAttribute('src');
    element.load();
  }
  if (compositor) compositor.release();
  if (engine) engine.close();
  compositor = player = engine = grabber = looks = null;
}

// ---- the workspace ---
async function openWorkspace() {
  await closeFootage();                // the previous job's reader goes first
  shapes = new Map();
  compositor = new Compositor($('preview'), state.job, state.dir, state.data);
  compositor.overlay = (ctx, t) => preview.drawHandles(ctx, t);
  problem('looks', null);
  looks = await setupCompositor(compositor, state, {
    looks: {lost: pass => pass === looks && problem('looks', CONTEXT_LOST), restored: pass => pass === looks && problem('looks', null)},
    uploads: state.uploads});
  noWebGL2 = !looks && carriesLooks(state.job);
  await recompute();
  engine = new Engine(state.job, state.dir, message => say(message, true));
  await engine.open();
  player = new Player(state.job, state.dir, compositor, engine, tick, message => say(message, true));
  await player.load();
  grabber = new FrameGrabber(await readFile(state.dir, state.job.footage.proxy.file));
  await grabber.ready();
  timeline = timeline || new Timeline($('timeline'), {
    seek: t => player.seek(t),
    select: selection => select(selection),
    trim: (index, start, end) => edit('Clip trimmed', doc => edits.trimClip(doc, index, start, end, state.job.footage.duration)),
    move: (from, to) => edit('Clip moved', doc => edits.moveClip(doc, from, to)),
    moveItem,
    moveLine,
    moveWindow: (list, id, start, end, label) => setWindow(list, id, {start: round3(start), end: round3(end)}, `moved (${label})`),
    trimSection: (id, trim, label) => setSection(id, {trim}, `trimmed (${label})`),
    // Alt means copy: a cutaway (no text) is refused, never moved instead.
    copyText: (family, id, start) => edit(`Text ${id} copied`, doc => {
      if (family !== 'overlays') throw new edits.EditError(edits.TEXT_COPIES_ONLY);
      return edits.copyText(doc, id, start, compositor.remap);
    }),
    preview: t => { strip.mark(t); previewSource(t); },
    thumbnail: t => thumbnail(t),
    shape: file => takeShapeOf(file),
    editCaption,
  });
  applyDoc();
}

// A narration take's sound shape for the timeline, decoded the first time it is asked for (null meanwhile).
function takeShapeOf(file) {
  if (!shapes.has(file)) {
    const job = state.job, held = shapes;
    held.set(file, null);
    takeShape(job, state.dir, file).then(shape => {
      if (shapes !== held) return;               // another job opened meanwhile
      held.set(file, shape);
      timeline.draw(player.time);
    }, error => shapes === held && say(error.message, true));
  }
  return shapes.get(file);
}

// A caption double-clicked: selected, its words ready to type in.
function editCaption(cue) {
  select({kind: 'captions', cue});
  player.seek(cue.start);
  const field = $('inspector').querySelector('#fixText');
  if (field) {
    field.focus();
    field.select();
  }
}

// A collection second shown raw while something is dragged (null: back to the playhead).
const previewSource = t => t === null ? player.endPreview() : player.previewSource(t);

// The inspector beside the preview, redrawn with the views. Built once with
// the page: its handlers reach the open job through the state.
const inspector = new Inspector($('inspector'), {
  setClip: (index, fields) => edit('Clip changed', doc => edits.setClip(doc, index, fields)),
  setClipLook: (index, name) => edit(name ? `Clip look: ${name}` : 'Clip look removed',
                                     doc => edits.setClipLook(doc, index, lookNamed(name), state.job.rules)),
  setHookKind: kind => edit(`Opening teaser: a ${kind}`, doc => edits.setHookKind(doc, kind)),
  selectTitle: () => select({kind: 'item', family: 'overlays', id: state.doc.overlays.find(o => o.hook).id}),
  hold: holdAfter,
  setHold: (index, fields) => edit('Hold changed', doc => edits.setHold(doc, index, fields)),
  removeHold: removeAt,
  deleteClip: removeAt,
  extend: index => edit('Clip extended to the end of its sentence',
                        doc => edits.extendToSentenceEnd(doc, index, transcriptWords(), state.job.footage.duration)),
  sharpen,
  fixCaption,
  fixTranslation,
  // The look's values stay what the desktop's import takes.
  setLook: fields => edit('Caption look changed', doc => edits.setCaptionLook(doc, fields)),
  setCaptionHeight,
  autoHeight: () => edit('Caption height left to the desktop', edits.autoCaptionHeight),
  resetLook: () => edit('Caption look back to the exported one',
                        doc => edits.resetCaptionLook(doc, state.job.doc.metadata.style)),
  moveItem,
  removeItem,
  setItem,
  replaceFile: (family, id, file) => track(() => withUpload(file, 'picture', 'picture', name =>
    edit(doc => `${itemName(doc, family, id)}: replaced by ${file.name}`, doc => edits.replacePicture(doc, family, id, name)))),
  another: (family, id) => edit(doc => `${itemName(doc, family, id)}: another one is sourced at Produce`,
                                doc => edits.anotherPicture(doc, family, id)),
  findAgain: id => edit(doc => `${itemName(doc, 'overlays', id)}: found again at Produce, by its target (one call)`,
                        doc => edits.findAgain(doc, id)),
  setFreeze: (id, seconds) => edit(doc => `${itemName(doc, 'overlays', id)}: `
    + (seconds === null ? 'no freeze' : `the footage freezes for ${round3(seconds)} s while it shows, from Produce`),
    doc => edits.setFreeze(doc, id, seconds)),
  setLabels: (fields, label) => edit(`Part labels: ${label}`, doc => edits.setLabels(doc, fields)),
  setBlur,
  removeBlur,
  clearCrop,
  toggleFoundBlur: (index, off) => edit(off ? `Found blur ${index + 1}: not blurred (the private-screen check is not asked again)`
    : `Found blur ${index + 1}: blurred again`, doc => edits.toggleFoundBlur(doc, index, off)),
  setPause: (id, on) => edit(doc => `${itemName(doc, 'overlays', id)}: `
    + (on ? 'the footage pauses while it shows, from Produce (at the next break in the speech)' : 'no pause'),
    doc => edits.setPause(doc, id, on, editContext())),
  setSection,
  removeSection,
  replaceSound: (id, file) => track(() => withUpload(file, 'sound', 'music', name =>
    edit(`Music ${id}: replaced by ${file.name}, its level set at Produce`, soundEdit(soundedit.swapMusic, id, name)))),
  setLine, dropLine, restoreLine, moveLine, addWindow, setWindow, removeWindow, setBase, setClean,
  makeAgain: id => edit(`Music ${id}: made again at Produce (one paid music call)`, soundEdit(soundedit.makeMusicAgain, id)),
  setSound,
  removeSound,
  addSound,
  addSoundFile: file => track(() => addSoundFrom(file)),
  selectFollowed,
  replaceOverlaySound: (id, file) => track(() => withUpload(file, 'sound', 'sound', name =>
    edit(doc => `${itemName(doc, 'overlays', id)}: replaced by ${file.name}, played from its own loudest moment`,
         doc => edits.replaceSound(doc, id, name)))),
  anotherSound: id => edit(doc => `${itemName(doc, 'overlays', id)}: another sound is made at Produce (a sound-effect call)`,
                           doc => edits.anotherSound(doc, id)),
});

// A sound edit (which changes the document it is handed and returns nothing) as the document-returning step `edit` takes.
const soundEdit = (change, ...args) => doc => { change(doc, ...args); return doc; };

// A music section's `fields` set (a level, a trim, whether it follows the voices), named by `label`.
function setSection(id, fields, label) {
  return edit(`Music ${id}: ${label}`, soundEdit(soundedit.setMusic, id, fields));
}

// The section goes, and with it the selection.
function removeSection(id) {
  if (edit(`Music ${id} removed`, soundEdit(soundedit.removeMusic, id))) state.selection = null;
}

// A sound effect's `fields` set (its level, whether it plays, its time), named by `label`.
function setSound(id, fields, label) {
  return edit(`Sound ${id}: ${label}`, soundEdit(soundedit.setSfx, id, fields));
}

// The effect goes (an automatic one, or one that follows something, is switched off instead: say so).
function removeSound(id) {
  const kept = !!state.doc.sfx.find(item => item.id === id && (item.auto || item.of));
  edit(`Sound ${id} ${kept ? 'switched off' : 'removed'}`, soundEdit(soundedit.removeSfx, id));
}

// ---- narration lines and the original sound's dips ---
// What a line's new words (or a new take asked for) cost: Produce makes one voice call for the line.
const voiceCall = unit => `a voice call of about ${[...unit.text].length} characters at Produce, priced there`;

// A narration line's `fields` set (its words, its duck, a new take), named by `label`; new words say what they cost.
function setLine(id, fields, label) {
  return edit(doc => {
    const unit = doc.narration.find(other => other.id === id);
    return `Narration ${id}: ${label}` + ((fields.text !== undefined || fields.revoice) && unit.revoice ? ` (${voiceCall(unit)})` : '');
  }, soundEdit(soundedit.setLine, id, fields, state.job.doc));
}

function dropLine(id, on) {
  return edit(`Narration ${id}: ${on ? 'silenced' : 'heard again'}`, soundEdit(soundedit.dropLine, id, on, state.job.sound));
}

// A line the desktop dropped is brought back at Produce: from its saved take (free) or by a voice call.
function restoreLine(id, on) {
  const unit = state.doc.narration.find(other => other.id === id);
  const kept = soundedit.savedTake(unit, state.job.sound);
  return edit(!on ? `Narration ${id}: not restored` : kept ? `Narration ${id}: restored at Produce from its saved take, no spend`
    : `Narration ${id}: restored at Produce by ${voiceCall(unit)}`, soundEdit(soundedit.restoreLine, id, on, state.job.sound));
}

function moveLine(id, start, label) {
  return edit(`Narration ${id} now starts at ${round3(start)} s (${label})`, soundEdit(soundedit.moveLine, id, start, compositor.remap));
}

// A dip of `list` (the original sound's or the music's ride) at the playhead, selected.
function addWindow(list) {
  const known = new Set(((state.doc.audio || {})[list] || []).map(w => w.id));
  if (!edit(`Dip added at ${round3(player.time)} s`, soundEdit(soundedit.addWindow, list, player.time, compositor.remap))) return false;
  select({kind: 'window', list, id: state.doc.audio[list].find(w => !known.has(w.id)).id});
  return true;
}

function setWindow(list, id, fields, label) {
  return edit(`Dip ${id}: ${label}`, soundEdit(soundedit.setWindow, list, id, fields));
}

// The dip goes, and with it the selection.
function removeWindow(list, id) {
  if (edit(`Dip ${id} removed`, soundEdit(soundedit.removeWindow, list, id))) state.selection = null;
}

function setBase(key, value) {
  return edit(`${key === 'base_db' ? 'Original sound' : 'Dip under the narration'}: ${value} dB`, soundEdit(soundedit.setBase, key, value));
}

function setClean(method) {
  return edit(method === null ? 'Voices as filmed: no cleaning at Produce'
    : `Voices cleaned at Produce (${method === 'isolate_guarded' ? 'a paid isolation per minute of footage' : 'free, on this machine'})`,
  soundEdit(soundedit.setClean, method));
}

// What an effect is added with: the kit, and the level an effect of its kind plays at.
const soundContext = () => ({kit: state.job.kit, rules: state.job.rules.sound});

// A new effect at the playhead (`what`: {role} or {file}), selected.
function addSound(what) {
  if (!edit(doc => `Sound ${doc.sfx.at(-1).id} added at ${round3(player.time)} s`,
            soundEdit(soundedit.addSfx, player.time, what, soundContext()))) return false;
  select({kind: 'chip', id: state.doc.sfx.at(-1).id});
  return true;
}

// A new effect from a file, at the playhead.
const addSoundFrom = file => withUpload(file, 'sound', 'sound', name => addSound({file: name}));

// The picture, cutaway, text or clip an effect follows, selected.
function selectFollowed(of) {
  const family = ['overlays', 'broll'].find(name => (state.doc[name] || []).some(item => item.id === of));
  if (family) select({kind: 'item', family, id: of});
  else if (clipIndex(of) >= 0) select({kind: 'clip', index: clipIndex(of)});
}

// The grade called `name` as a clip carries it: a preset of the project's
// grades, the preview look, or none (an empty name).
const lookNamed = name => !name ? null
  : {name, filters: name === 'preview' ? state.job.rules.preview_look : state.doc.metadata.style.grades[name]};

// The clip grades an editor may pick: none, the project's presets, the preview.
const lookChoices = () => [['', 'None'], ...Object.keys(state.doc.metadata.style.grades).map(name => [name, name]),
                           ...(state.job.rules.preview_look ? [['preview', 'Preview']] : [])];

// The story's [lo, hi] collection seconds the hook rules clamp to.
const storyRange = () => state.doc.metadata.source_range || [0, state.job.footage.duration];

// A viral cut's rules about its opening teaser, as the desktop's planner
// reads them.
const hookWarnings = () => hookProblems(state.doc, storyRange());

// An item shown from output second `start` to `end` (null: for its own
// length), from the timeline or the inspector; `label` says how it landed.
function moveItem(family, id, start, end, label) {
  if (family === 'sfx') return edit(`Sound ${id} now plays at ${round3(start)} s (${label})`, soundEdit(soundedit.moveSfx, id, start));
  return edit(doc => `${itemName(doc, family, id)} `
    + `${end === null ? 'moved' : `now shows for ${round3(end - start)} s`} (${label})`,
    doc => edits.moveItem(doc, family, id, start, end, compositor.remap));
}

// The caption block's bottom (a share of the height) typed or dragged, one edit.
function setCaptionHeight(bottom) {
  return edit('Caption height set', doc => edits.setCaptionHeight(doc, bottom));
}

// The item's `fields` set (from the inspector or the preview), named by
// `label`; a text left without a template loses its tilt, and says so.
function setItem(family, id, fields, label) {
  const before = state.doc;
  return edit(doc => `${itemName(doc, family, id)}: ${label}${edits.tiltNote(before, doc, family, id, fields)}`,
  doc => edits.setItem(doc, family, id, fields, editContext()));
}

// A new text at the playhead, selected with its words ready to type: in
// the look's annotation style (else its first), at the style's place, or
// (`click`: [x, y] shares of the frame) with its first line centred there.
function addText(click) {
  const ctx = editContext(), style = ctx.styles.includes('annotation') ? 'annotation' : ctx.styles[0];
  const look = textLook(state.doc.metadata.style);
  const half = textShare({}, style, look) * look.line_spacing / 2;
  const position = click ? {x: click[0], y: Math.max(0, click[1] - half)} : undefined;
  if (!edit(doc => `Text ${doc.overlays.at(-1).id} added`,
            doc => edits.addText(doc, player.time, {text: 'New text', style, position}, compositor.remap, ctx))) return;
  select({kind: 'item', family: 'overlays', id: state.doc.overlays.at(-1).id});
  const words = $('textWords');           // none while the panel waits for a focus to land
  if (words) { words.focus(); words.select(); }
}
$('textBtn').onclick = () => opened && addText(null);
$('soundBtn').onclick = () => opened && select({kind: 'addsound'});

// ---- the editor's own pictures ---
// What differs between the kinds of file the editor brings: how it is named, what the desktop would refuse of it,
// what taking it in does (a picture is decoded for the preview, a sound measured: its length and where it peaks,
// kept with the upload) and what undoes that.
const UPLOAD_KINDS = {
  picture: {name: uploadName, problem: pictureProblem,
            async admit(name, file) { await addUpload(compositor, name, file); return {}; }, forget: name => compositor.dropImage(name)},
  sound: {name: soundName, problem: soundFileProblem,
          async admit(name, file, bytes, ext) {
            const measured = await measureSound(bytes, ext), why = soundSecondsProblem(measured.seconds);
            if (why) throw new Error(why);
            return measured;
          }, forget: () => {}},
};

// A file the editor chose, taken into the job under `role`: named by its bytes, checked as the desktop will
// (size, kind, still or 16-bit), decoded (a file this browser cannot draw or play is refused, nothing kept),
// kept in the job's folder and remembered with the session. `use(name)` makes the edit and says whether it
// was made: an upload new to the job that was not kept (its write failed, or its edit was refused) goes again
// (state, folder, what was decoded of it).
async function withUpload(file, kind, role, use) {
  if (locked()) return;
  const {name: nameOf, problem, admit, forget} = UPLOAD_KINDS[kind];
  const bytes = await file.arrayBuffer(), ext = extensionOf(file.name), name = await nameOf(bytes, ext);
  const why = problem(bytes, ext);
  if (why) throw new Error(why);
  const clash = roleProblem(state.doc, state.uploads, name, role);
  if (clash) throw new Error(clash);
  const added = !state.uploads.has(name);
  if (!added) state.uploads.get(name).role = role;           // a file no longer used may change role
  let made = false;
  try {
    if (added) {
      const measured = await admit(name, file, bytes, ext);
      await writeFile(state.dir, 'uploads/' + name, file);
      state.uploads.set(name, {sha256: await sha256Hex(bytes), role, ...measured});
    }
    made = use(name);
  } finally {
    if (!made && added) {
      state.uploads.delete(name);
      forget(name);
      await removeFile(state.dir, 'uploads/' + name).catch(() => {});   // a write that failed may have left nothing to remove
    }
  }
}

// A new picture from a file, at the playhead, selected.
$('pictureBtn').onclick = () => opened && $('addPictureFile').click();
$('addPictureFile').onchange = () => {
  const file = $('addPictureFile').files[0];
  $('addPictureFile').value = '';
  if (!file) return;
  track(() => withUpload(file, 'picture', 'picture', name => {
    if (!edit(doc => `Picture ${doc.overlays.at(-1).id} added`, doc => edits.addPicture(doc, player.time, name, compositor.remap))) return false;
    select({kind: 'item', family: 'overlays', id: state.doc.overlays.at(-1).id});
    return true;
  }));
};

// The item goes, and with it the selection.
function removeItem(family, id) {
  if (edit(`${itemName(state.doc, family, id)} removed`, doc => edits.removeItem(doc, family, id), {own: [id]}))
    state.selection = null;
}

// A blur the creator drew, its `fields` ({box, seconds}) set, named by `label`.
function setBlur(index, fields, label) {
  return edit(`Blur ${index + 1}: ${label}`, doc => edits.setBlur(doc, index, fields));
}

// What a crop edit names, once done: the screen check the new crop makes
// Produce run again (paid) and the located marks in the shot it finds again.
function cropLabel(what, doc) {
  const found = (state.doc.overlays || []).filter((o, i) => o.bbox && !doc.overlays[i].bbox).length;
  const redone = [...(doc.privacy && !same(doc.reframe, state.job.doc.reframe) ? ['the screen check runs again at Produce (paid)'] : []),
                  ...(found ? [`${found} mark${found > 1 ? 's' : ''} found again (one call each)`] : [])];
  return redone.length ? `${what}: ${redone.join('; ')}` : what;
}

// The crop of the shot [start, end] (collection seconds) set to `centre`.
function setCrop(start, end, centre) {
  return edit(doc => cropLabel('Crop moved', doc), doc => edits.setReframe(doc, start, end, centre, compositor.remap));
}

// The crop the editor set over the shot holding collection second `at`, given back to the subject.
function clearCrop(at) {
  return edit(doc => cropLabel('Crop given back to the subject', doc), doc => edits.clearReframe(doc, at, compositor.remap));
}

// A blur the creator drew goes, and with it the selection.
function removeBlur(index) {
  if (edit(`Blur ${index + 1} removed`, doc => edits.removeBlur(doc, index))) state.selection = null;
}

// What an item edit is checked against: the look's templates, fonts and
// styles, and whether texts can pause here (not on a narrated cut, nor on a
// project without a pause rate).
function editContext() {
  const style = state.doc.metadata.style;
  return {templates: style.text.templates, fonts: Object.keys(state.job.fonts), stickers: style.text.stickers,
          styles: Object.keys(style.text.positions), narrated: (state.doc.narration || []).length > 0,
          pauses: state.job.rules.text_pause};
}
panels.push({refresh: () => inspector.show(inspectorModel())});

// The crop of the shot the playhead is in (the clip's first, when the
// playhead is elsewhere) where the clip follows its subject, else null: its
// footage second `at` and whether the crop is the editor's.
function cropModel(index, seg) {
  const remap = compositor.remap;
  const source = remap.segmentAt(player.time)[0] === index ? remap.outputToSource(player.time) : Number(seg.source_start);
  const followed = compositor.followedAt(seg, source);
  if (!followed) return null;
  const at = compositor.framer.inShot(followed.clip, followed.second);
  return {at, yours: (state.doc.reframe || []).some(crop => crop.source_start - 1e-3 <= at && at <= crop.source_end + 1e-3)};
}

// What the clip shows at the playhead (its first frame, when the playhead
// is elsewhere): {zoom, at: [x, y]}, the framer's view (a fitted clip fills
// the frame from its middle), and whether it can follow a subject (footage
// much wider than the video); null when it is turned a quarter (shown whole).
function viewModel(index, seg) {
  if (Number(seg.rotate || 0) % 180 === 90) return null;
  const remap = compositor.remap;
  const at = remap.segmentAt(player.time)[0] === index ? remap.outputToSource(player.time) : Number(seg.source_start);
  const [zoom, x, y] = compositor.viewAt(seg, at) || [1, 0.5, 0.5];
  const clips = compositor.job.footage.clips;
  return {zoom, at: [x, y], follows: compositor.framer.mode(clips.indexOf(compositor.clipAt(at))) === 'follow'};
}

// What the inspector shows for the selection: the clip or hold selected,
// a text, picture or cutaway (when it shows: where it is placed, else where its
// anchor plays, as the timeline draws it), or the captions (the cue
// clicked, else the one at the playhead).
function inspectorModel() {
  const index = selectedIndex(), sel = resolved();
  if (index >= 0) {
    const seg = state.doc.timeline[index], next = state.doc.timeline[index + 1];
    if (isHold(seg)) return {kind: 'hold', index, seg};
    const teaser = index < teaserCount(state.doc.timeline) && state.doc.metadata.goal.cut_mode === 'viral';
    return {kind: 'clip', index, seg, said: said(seg, timeline.words, state.doc.metadata.source_locale), endsOnHold: !!(next && next.holds === seg.id),
            looks: lookChoices(), crop: seg.at ? null : cropModel(index, seg), view: viewModel(index, seg),
            hook: teaser ? {kind: hookKind(state.doc), problems: hookWarnings(),
                            title: !!state.doc.overlays.some(o => o.hook)} : null};
  }
  if (sel && sel.kind === 'blur') return blurModel(sel);
  if (sel && sel.kind === 'labels') return labelsModel();
  if (sel && sel.kind === 'section') {
    const item = state.doc.music.find(other => other.id === sel.id);
    return {kind: 'section', item, length: item.end - item.start, play: item.path ? musicPlay(item, state.job.sound) : null};
  }
  if (sel && sel.kind === 'addsound') return soundAddModel();
  if (sel && sel.kind === 'line') return lineModel(sel.id);
  if (sel && sel.kind === 'window') return {kind: 'window', list: sel.list, item: state.doc.audio[sel.list].find(w => w.id === sel.id)};
  if (sel && sel.kind === 'levels') return {kind: 'levels', list: sel.list, sound: soundModel()};
  if (sel && sel.kind === 'chip') {
    const item = state.doc.sfx.find(other => other.id === sel.id), of = item.of;
    return {kind: 'chip', item, follows: !!of && ['overlays', 'broll', 'timeline'].some(name => state.doc[name].some(other => other.id === of)),
            orphan: state.orphans.includes(item.id), add: soundAddModel()};
  }
  if (sel && sel.kind === 'item') {
    const item = state.doc[sel.family].find(other => other.id === sel.id), cutaway = sel.family === 'broll';
    const kind = cutaway ? 'cutaway' : {image: 'picture', text: 'text', highlight: 'mark', zoom: 'mark', sound: 'sound'}[item.kind || 'image'];
    const shown = compositor.placements.find(p => p.item === item) || soundPlacements(state.doc, compositor.remap).find(p => p.item === item);
    const timing = {family: sel.family, item, length: itemDuration(item),
                    start: shown ? shown.start ?? shown.at : anchorOutputTimes(item.anchor, state.doc, compositor.remap)[0]};
    if (kind === 'sound') return {kind, ...timing};
    if (kind === 'mark') return {kind, ...timing};
    if (kind !== 'text') return {kind, ...timing, corners: state.job.rules.picture_positions};
    const ctx = editContext(), look = textLook(state.doc.metadata.style);
    return {kind, ...timing, styles: ctx.styles, fonts: ctx.fonts, stickers: ctx.stickers, noPause: pauseBlocked(ctx),
            template: templateOf(item, ctx.templates), styleTemplate: templateOf({...item, template: undefined}, ctx.templates),
            colour: item.colour || hexColour(look.colour), share: textShare(item, item.style, look)};
  }
  if (!sel) return {kind: 'settings', sound: soundModel()};
  if (sel.kind !== 'captions') return null;
  const shown = compositor.cueAt(player.time);
  const cue = (sel.cue && state.cues.find(c => Math.abs(c.start - sel.cue.start) < 1e-6)) || (shown && shown.cue) || null;
  const style = state.doc.metadata.style;
  return {kind: 'captions', cue, look: style.captions, stickers: style.text.stickers,
          lines: state.doc.metadata.subtitle_lines, names: state.job.rules.line_names, font: style.fonts.captions, fonts: Object.keys(state.job.fonts),
          height: {...state.doc.caption_height, bottom: compositor.captionBottom()}, sound: soundModel()};
}

// The sound settings: the original's own levels, the voice cleaning, whether the mix runs at all and the levels
// Produce measured (`audio.levels`, absent until it has).
function soundModel() {
  const {metadata, audio} = state.doc;
  return {original: metadata.original_audio || {}, duckDefault: state.job.rules.sound.narration.duck_db, clean: metadata.clean_voices,
          runs: mixRuns(state.doc, hasMusic(state.doc)), levels: audio.levels};
}

// A narration line selected: whether this page can play its take (the job measured it), whether a dropped line's take is
// still on disk, and whether it follows a clip.
function lineModel(id) {
  const unit = state.doc.narration.find(other => other.id === id), {gains} = state.job.sound;
  return {kind: 'line', item: unit, heard: !!unit.narrator_path && unit.narrator_path in gains, kept: soundedit.savedTake(unit, state.job.sound), bound: !!unit.segment_id,
          chars: [...String(unit.text || '')].length, duckDefault: (state.doc.metadata.original_audio || {}).duck_db ?? state.job.rules.sound.narration.duck_db};
}

// The sounds an effect may be added with: the kit's roles, and a file of the editor's own.
const soundAddModel = () => ({kind: 'addsound', kit: Object.keys(state.job.kit).filter(role => state.job.kit[role]).sort()});

// The part labels selected (a click on one): the words as the video shows them, their place, and the
// colours (the stickers', or the two washi tapes'; a die-cut sticker's are its style's: `stickers`).
function labelsModel() {
  const meta = state.doc.metadata, story = (meta.series || {}).story || {}, look = meta.style.series;
  if ((story.parts || 1) < 2) return null;
  return {kind: 'labels', words: seriesWords(state.doc, state.job.rules.series_words),
          top: (meta.series || {}).label_top ?? LABEL_TOP, colour: look.colour,
          tapes: look.look === 'tape' ? look.tapes : null, stickers: look.look === 'cutout' ? meta.style.text.stickers : null};
}

// A blur selected: the creator's own (its seconds of footage and where they play now) or the
// check's (switched off or on; drawn only while the exported cut is the cut).
function blurModel({found, index}) {
  if (found) return compositor.foundShown(state.doc) ? {kind: 'blur', found, index, off: !!state.doc.privacy.blurs[index].off} : null;
  const blur = state.doc.manual_blurs[index];
  return {kind: 'blur', found, index, seconds: round3(blur.source_end - blur.source_start),
          starts: manualSpans(state.doc, compositor.remap).filter(([, , k]) => k === index).map(([a]) => a)};
}

// The footage strip, built once with the page like the inspector; it is
// drawn while open.
const strip = new Strip($('stripCanvas'), {preview: previewSource, selected: chosen, dragOut});
chosen(null);
panels.push({refresh: () => { if (!$('strip').hidden) strip.setData(stripData()); }});

// What the footage strip shows of the state.
function stripData() {
  return {duration: state.job.footage.duration, words: transcriptWords(), cuts: state.data.cuts,
          scenes: state.data.scenes, playhead: compositor.remap.outputToSource(player.time),
          kept: state.doc.timeline.filter(seg => !isHold(seg)).map(seg => [seg.source_start, seg.source_end])};
}

// The strip's stretch (null: none), said beside the button that adds it.
function chosen(range) {
  $('addClipBtn').disabled = !range;
  $('stripInfo').textContent = range
    ? `${clock(range.start, 2)} to ${clock(range.end, 2)} (${(range.end - range.start).toFixed(1)} s)`
    : 'Drag over the footage to choose a stretch.';
}

$('stripBtn').onclick = () => {
  const open = $('strip').hidden;
  $('strip').hidden = !open;
  $('stripBtn').setAttribute('aria-pressed', String(open));
  if (open) strip.setData(stripData());
};

// A stretch of the strip played at the gap `at`; the added clip becomes
// the selected one, so the next stretch follows it. The status names where.
function addStretch(range, at) {
  const ids = new Set(state.doc.timeline.map(seg => seg.id));
  const label = doc => {
    const i = doc.timeline.findIndex(seg => !ids.has(seg.id));
    return `Clip added ${gapName(doc.timeline, i)}`;
  };
  if (edit(label, doc => edits.addClip(doc, at, range.start, range.end, state.job.footage.duration)))
    select({kind: 'clip', index: state.doc.timeline.findIndex(seg => !ids.has(seg.id))});
}

// The strip's stretch, played after the selected clip (else at the end).
$('addClipBtn').onclick = () => {
  const index = selectedIndex();
  addStretch(strip.selection, index >= 0 ? index + 1 : state.doc.timeline.length);
};

// A stretch dragged out of the strip: the timeline draws the gap under the
// pointer; released over one, the stretch lands there.
function dragOut(range, x, y, phase) {
  if (phase === 'move') { timeline.dropLine(x, y); return; }
  const at = phase === 'drop' ? timeline.dropLine(x, y) : null;
  timeline.dropLine(0, -1);          // off the row: the line goes
  if (at !== null) addStretch(range, at);
}

function tick(t) {
  $('clock').textContent = clock(t, 2) + ' / ' + clock(player.duration, 2);
  $('playBtn').textContent = player.playing ? '❚❚' : '▶';
  timeline && timeline.draw(t);
  if (!$('strip').hidden) strip.setPlayhead(compositor.remap.outputToSource(t));
}

// The footage's transcript with the caption fixes made so far (its words
// for the strip, snapping and fixes; its caption words for the cues).
const fixedTranscript = () => applyFixes(state.data.transcript || {words: []}, state.fixes);
const transcriptWords = () => fixedTranscript().words || [];

// The cues from the document and the fixes (the translation keys hash
// asynchronously), then what depends on them.
async function recompute() {
  const words = captionWords(fixedTranscript());
  state.cues = await attachRows(subtitleChunks(state.doc, words, state.data.narration_words),
                                state.data.translations, state.doc.metadata, state.job.rules.caption_languages,
                                (state.doc.caption_edits || {}).translations);
  if (compositor.doc !== state.doc) compositor.setDoc(state.doc, state.cues);
  else compositor.setCues(state.cues);
  state.pending = pending();
}

const pending = () => pendingWork(state.doc, state.job.doc, state.cues, state.job.rules, compositor.unresolved(), state.job);

// Where each sound the editor brought peaks, as measured when it came in.
const uploadPeaks = () => Object.fromEntries([...state.uploads].filter(([, meta]) => meta.peak !== undefined).map(([name, meta]) => [name, meta.peak]));

// Plans the mix again after an edit that moved what it reads (the document's sound, as the editor's items and
// the ported rules make it): `before` is the document the edit started from. The compositor already holds the
// edited document, so its placements are the ones the effects follow.
function replanMix(before) {
  const {job, data} = state, clips = job.footage.clips;
  const notes = replanSound(state.doc, before, {
    remap: compositor.remap, placements: [...compositor.placements, ...soundPlacements(state.doc, compositor.remap)],
    sounds: {kit: job.kit, peaks: {...job.sound.peaks, ...uploadPeaks()}, starts: {list: clips.slice(1).map(clip => clip.offset), bigCutS: job.rules.big_cut_s}},
    rules: job.rules.sound, data: {audio: data.audio, asides: data.asides.shown}});
  if (notes) state.orphans = notes.orphans;
  return notes;
}

// The document as it is now, at once: the compositor (its remap), the
// engine (the sound it plays) and the player and the views. The cues stay the last computed until
// `recompute` catches up. `before`: the document an edit started from, whose sound is planned again here
// (an undo or a reload brings a document planned already); the notes of that plan.
function applyDoc(before) {
  compositor.setDoc(state.doc, state.cues);
  const notes = before ? replanMix(before) : null;
  if (noWebGL2) problem('looks', showsLook(state.doc, state.job) ? NO_WEBGL2 : null);
  state.pending = pending();
  state.mixCheck = null;               // its curves belong to the edit it measured
  $('mixReadout').textContent = '';
  const absent = compositor.undrawable().map(([id, chars]) => `"${chars}" in the text ${id}`);
  problem('absent', absent.length ? `No font of this project draws ${absent.join(', ')}: left out, as the desktop leaves it out.` : null);
  // The unedited mix takes the final gain Produce measured for each second of it; an edited one the flat lift.
  const plan = mixPlan(state.doc, state.job, compositor.remap, compositor.framer);
  engine.setPlan(producedMixHeard(state.doc, state.job.doc, state.pending) ? producedPlan(plan, state.job) : plan);
  player.setDoc();
  refresh();
  return notes;
}

// The views from the state.
function refresh() {
  timeline.setData({doc: state.doc, remap: compositor.remap, placements: compositor.placements, cues: state.cues,
                    pending: state.pending, words: transcriptWords(), cuts: state.data.cuts,
                    selection: resolved(), range: state.range, mixCurve: state.mixCheck && state.mixCheck.curve, footageDuration: state.job.footage.duration, sections: engine.plan.music, duck: engine.plan.original.duck});
  for (const panel of panels) panel.refresh(state);
  chips();
  player.render();
}

// Queued async work (recomputes, frame picks) runs in order; station.idle() waits for all of it.
function track(job) {
  state.work = state.work.then(job).catch(error => say(error.message, true));
  return state.work;
}

// After every change: the document at once, the session saved, the cues
// recomputed in the queue (once for a burst of changes: each recompute
// reads the state as it is when it runs).
let recomputes = 0;
function changed(message, before) {
  const notes = applyDoc(before);
  say(message + (notes && notes.orphans.length ? ` ${notes.orphans.join(', ')} follow${notes.orphans.length > 1 ? '' : 's'} nothing now.` : ''));
  session.saveSoon();
  const n = ++recomputes;
  track(async () => {
    if (n !== recomputes) return;
    try {
      await recompute();
      problem('cues', null);
    } catch (error) {
      problem('cues', 'The captions could not be recomputed: ' + error.message);
    }
    refresh();
  });
}

// The document from now on. The range is in output seconds: a timeline
// change moves other footage under it, so it goes.
function replaceDoc(doc) {
  if (!same(doc.timeline, state.doc.timeline)) state.range = null;
  state.doc = doc;
}

// One undoable edit: `fn` gets a copy of the document and returns it, or
// throws an EditError. An edit the desktop's import would refuse (a
// warning its lint did not have before) is refused here with that
// warning, and an edit that changes nothing is no step to undo (said with
// `unchanged`, or plainly). Either way a refused edit changes nothing.
// `label` says what was done: a text, or a function giving it for the
// edited document. `own`: the ids the label already names (the hold a
// removal removes), left out of what went with it. What went with the edit
// and the lines it cut short are named after the label.
function edit(label, fn, {own = [], unchanged} = {}) {
  if (locked()) return false;
  const before = state.doc;
  let doc;
  try {
    doc = fn(structuredClone(before));
  } catch (error) {
    say(error.message, true);
    if (error instanceof edits.EditError) return false;
    throw error;
  }
  const name = typeof label === 'function' ? label(doc) : label;
  if (!same(doc.timeline, before.timeline)) replanMusic(doc, state.job.rules);
  if (same(doc, before)) {
    say(unchanged || `${name}: nothing to change.`);
    return false;
  }
  const refused = newWarnings(before, doc, state.job.footage.duration);
  if (refused.length) {
    say(refusal(refused), true);
    return false;
  }
  const went = edits.removedBy(before, doc, own), cut = edits.shortenedBy(before, doc);
  const said = [...(went.length ? [`${went.join(', ')} went with it`] : []),
                ...(cut.length ? [`${cut.join(', ')} cut short to fit ${cut.length > 1 ? 'their' : 'its'} footage`] : [])];
  history.record(snapshot());
  replaceDoc(doc);
  changed(name
    + (said.length ? `: ${said.join('; ')} (Ctrl+Z brings ${went.length + cut.length > 1 ? 'them' : 'it'} back).` : '.'), before);
  return true;
}

// A caption fix: the cue reads `text` from now on. A narrator's cue: only
// the text on screen changes (`doc.caption_edits`), the take stays. The
// footage's: its transcript (`fixRefusal` says when a caption takes none).
function fixCaption(cue, text) {
  if (locked()) return;
  if (cue.style === 'Narrator') return fixNarratorCaption(cue, text);
  const words = cueSourceWords(compositor.remap, cue, transcriptWords());
  const refused = fixRefusal(words, cue.text, text);
  if (refused) return say(refused.text, refused.error);
  const old = joinWords(words.map(w => w.word), (state.data.transcript || {}).language), fresh = fixText(text);
  if (fresh === old) return;
  history.record(snapshot());
  state.fixes = [...state.fixes, {start: words[0].start, end: words[words.length - 1].end, old, new: fresh}];
  changed('Caption fixed: the desktop saves it into the footage\'s transcript on import.');
}

function fixNarratorCaption(cue, text) {
  const refused = typedRefusal(text), fresh = fixText(text);
  if (refused) return say(refused.text, true);
  if (fresh === cue.text) return;
  const made = narratorFix(state.doc, cue, state.data.narration_words, fresh);
  if (made.refused) return say(made.refused);
  edit(`Caption of line ${made.id} fixed: the voice stays as recorded`, doc => {
    const edits = doc.caption_edits = doc.caption_edits || {};
    edits.narration = {...edits.narration, [made.id]: made.fixes};
    return doc;
  });
}

// A translated caption line reads `text` from now on (`doc.caption_edits`): the line of `language` of every cue
// that reads the same words. It lasts while those words do (a fix of them, or a new take, asks Produce again).
function fixTranslation(cue, language, text) {
  const refused = typedRefusal(text), fresh = fixText(text);
  if (refused) return say(refused.text, true);
  const lines = state.doc.metadata.subtitle_lines;
  if (cue.rows.some(row => !row.original && lines[row.position] === language && row.text === fresh)) return;
  const name = state.job.rules.line_names[language];
  edit(`The ${name} line fixed`, doc => {
    const edits = doc.caption_edits = doc.caption_edits || {};
    edits.translations = {...edits.translations, [cue.text]: {...(edits.translations || {})[cue.text], [language]: fresh}};
    return doc;
  }, {unchanged: `The ${name} line already reads that.`});
}

// What one history step holds: the document, the caption fixes and the sounds its plan found following nothing.
function snapshot() { return JSON.stringify({doc: state.doc, fixes: state.fixes, orphans: state.orphans}); }
function restore(text, message) {
  const saved = JSON.parse(text);
  replaceDoc(saved.doc);
  state.fixes = saved.fixes;
  state.orphans = saved.orphans;
  changed(message);
}
function undo() { if (locked()) return; const text = history.undo(snapshot()); text ? restore(text, 'Undone.') : say('Nothing to undo.'); }
function redo() { if (locked()) return; const text = history.redo(snapshot()); text ? restore(text, 'Redone.') : say('Nothing to redo.'); }

// ---- selection ---
// A clip is selected by id (indexes move with edits); captions by the
// cue's start; an item by its family and id.
function select(selection) {
  if (selection && selection.kind === 'clip') selection = {kind: 'clip', id: state.doc.timeline[selection.index].id};
  state.selection = selection;
  refresh();
}
const clipIndex = id => state.doc.timeline.findIndex(seg => seg.id === id);
function selectedIndex() {
  const sel = state.selection;
  return sel && sel.kind === 'clip' ? clipIndex(sel.id) : -1;
}
function resolved() {
  const sel = state.selection;
  if (!sel) return null;
  if (sel.kind === 'clip') { const index = selectedIndex(); return index < 0 ? null : {kind: 'clip', index}; }
  if (sel.kind === 'item' || sel.kind === 'section' || sel.kind === 'chip' || sel.kind === 'line')
    return (state.doc[{section: 'music', chip: 'sfx', line: 'narration'}[sel.kind] || sel.family] || []).some(item => item.id === sel.id) ? sel : null;
  if (sel.kind === 'window') return ((state.doc.audio || {})[sel.list] || []).some(w => w.id === sel.id) ? sel : null;
  if (sel.kind === 'blur') return (sel.found ? (state.doc.privacy || {}).blurs || [] : state.doc.manual_blurs || [])[sel.index] ? sel : null;
  return sel;
}

// An item of `doc` by its noun and id, capitalised ("Picture ov1").
function itemName(doc, family, id) {
  const name = edits.nameOf(family, doc[family].find(item => item.id === id));
  return name[0].toUpperCase() + name.slice(1);
}

// ---- the keys ---
function split() {
  const range = state.range;
  if (range) {
    const length = state.doc.timeline.length;
    return edit(doc => doc.timeline.length - length > 1 ? 'Split at both ends of the range'
      : `Split at one end of the range (the other is on a cut already, or within ${edits.CLIP_MIN_S} s of one)`,
      doc => edits.splitRange(doc, range.in, range.out),
      {unchanged: `Nothing to split: each end of the range is on a cut already, within ${edits.CLIP_MIN_S} s of one, or on a hold.`});
  }
  const t = player.time, [index, seg] = compositor.remap.segmentAt(t);
  if (isHold(seg)) return say('A hold cannot be split.');
  const o0 = compositor.remap.segmentOutputRange(index)[0];
  edit('Split', doc => edits.splitClip(doc, index, seg.source_start + (t - o0) * Number(seg.rate ?? 1)));
}

function remove() {
  if (state.range) {
    const {in: a, out: b} = state.range;
    return edit('Range deleted', doc => edits.deleteRange(doc, a, b));
  }
  const sel = resolved();
  if (sel && sel.kind === 'item') return removeItem(sel.family, sel.id);
  if (sel && sel.kind === 'section') return removeSection(sel.id);
  if (sel && sel.kind === 'chip') return removeSound(sel.id);
  if (sel && sel.kind === 'window') return removeWindow(sel.list, sel.id);
  if (sel && sel.kind === 'blur') return sel.found ? say('A found blur is switched off in its panel, not removed.') : removeBlur(sel.index);
  const index = selectedIndex();
  if (index < 0) return say('Select a clip, a hold or an item, or mark a range with I and O, to delete.');
  removeAt(index);
}

// The clip or hold at `index` goes, and with it the selection.
function removeAt(index) {
  const seg = state.doc.timeline[index], hold = isHold(seg);
  if (edit(hold ? 'Hold removed' : 'Clip deleted',
           doc => hold ? edits.removeHold(doc, index) : edits.deleteClip(doc, index), {own: [seg.id]}))
    state.selection = null;
}

function mark(edge) {
  const t = player.time, range = state.range || {in: 0, out: player.duration};
  range[edge] = t;
  if (range.out - range.in < 0.05) { state.range = null; say('The range ends before it starts: mark it again.'); }
  else state.range = range;
  refresh();
}

// Esc puts an armed tool down first; with none, it clears the range and the selection.
function clear() {
  if (preview.tool) return preview.arm(preview.tool);
  state.range = null;
  state.selection = null;
  refresh();
}

const KEYS = {
  ' ': () => player.toggle(), 'k': () => player.pause(),
  'j': () => player.seek(player.time - 5), 'l': () => player.seek(player.time + 5),
  'ArrowLeft': () => player.step(-1), 'ArrowRight': () => player.step(1),
  'Home': () => player.seek(0), 'End': () => player.seek(player.duration),
  'i': () => mark('in'), 'o': () => mark('out'), 's': split,
  'Delete': remove, 'Backspace': remove, 'Escape': clear, '?': () => $('help').showModal(),
};
// Focus keeps the keys it uses itself: a field being typed in takes every
// key; a button, link or switch takes Space.
const TYPING = 'textarea, select, [contenteditable], input:not([type=checkbox]):not([type=radio]):not([type=button])'
  + ':not([type=submit]):not([type=reset]):not([type=color]):not([type=file])';
const CONTROL = 'button, a[href], input, summary, [role=button]';

document.addEventListener('keydown', event => {
  if (!opened) return;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  // While a render runs the keys that edit do nothing; Esc is the dialog's own (it cancels).
  if (state.rendering) { if ((KEYS[key] || ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y'))) && key !== 'Escape') { event.preventDefault(); locked(); } return; }
  if (document.querySelector('dialog[open]')) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target && target.closest(TYPING)) return;
  if (event.ctrlKey || event.metaKey) {
    if (key === 'z') { event.preventDefault(); return event.shiftKey ? redo() : undo(); }
    if (key === 'y') { event.preventDefault(); return redo(); }
    return;
  }
  if (key === ' ' && target && target.closest(CONTROL)) return;
  if (KEYS[key]) { event.preventDefault(); KEYS[key](); }
});

$('playBtn').onclick = () => player && player.toggle();
$('undoBtn').onclick = undo;
$('redoBtn').onclick = redo;
$('helpBtn').onclick = () => $('help').showModal();
$('hearBtn').onclick = () => opened && track(async () => {
  if (engine.reference) await engine.stopReference();
  else await engine.playReference(await readFile(state.dir, state.job.mix));
  chips();
});

// The page's mix against the produced one, for the whole cut: the curves on the sound rows, the sentence beside the
// button; returns what it measured.
async function checkMix() {
  const duration = compositor.remap.outputDuration(), doc = state.doc, job = state.job;
  const sayHere = mixcheck.sayFor(job, () => state.job, say);
  $('checkMixBtn').disabled = true;
  try {
    const result = await mixcheck.checkMix(job, state.dir, engine.plan, duration, sayHere);
    if (state.job !== job) return {error: 'job closed'};       // another job was opened meanwhile: nothing to say about it
    if (state.doc !== doc) throw new Error('The edit changed while the mix was checked: check it again.');
    state.mixCheck = result;
    $('mixReadout').textContent = mixcheck.mixSentence(result, producedMixHeard(state.doc, state.job.doc, state.pending));
    say('Check the mix: done.');
    refresh();
    return result;
  } catch (error) {
    sayHere(error.message, true);
    return {error: error.message};
  } finally {
    $('checkMixBtn').disabled = false;
  }
}
$('checkMixBtn').onclick = () => opened && checkMix();

// A mark drawn on the picture over `bbox` (shares of the frame before the push-in), at the playhead, selected.
function drawMark(kind, bbox) {
  if (!edit(doc => `${kind[0].toUpperCase()}${kind.slice(1)} ${doc.overlays.at(-1).id} drawn`,
            doc => edits.drawMark(doc, kind, bbox, player.time, compositor.remap))) return;
  select({kind: 'item', family: 'overlays', id: state.doc.overlays.at(-1).id});
}

// A blur drawn on the picture over `box` (shares of the clip's frame as filmed), at the playhead, selected.
function drawBlur(box) {
  if (!edit('Blur drawn over 2 s of this footage', doc => edits.drawBlur(doc, box, player.time, compositor.remap))) return;
  select({kind: 'blur', found: false, index: state.doc.manual_blurs.length - 1});
}

// ---- the preview's gestures (preview.js) ---
const preview = new Preview($('preview'), {
  get opened() { return opened; }, get compositor() { return compositor; }, get player() { return player; },
  doc: () => state.doc, selection: resolved, select, setItem, setCaptionHeight, addText, drawMark, drawBlur, setBlur, setCrop,
  setClip: (index, fields) => edit('Clip moved', doc => edits.setClip(doc, index, fields)), edit, say});
for (const tool of ['circle', 'arrow', 'zoom', 'blur']) $(tool + 'Tool').onclick = () => opened && preview.arm(tool);

// ---- frames: thumbnails, the sharpest pick ---
// A clip's first frame for the timeline, drawn once ready (null until then,
// and for good when the proxy cannot give it: that is said once).
function thumbnail(t) {
  const key = t.toFixed(2);
  if (thumbnails.has(key)) return thumbnails.get(key);
  thumbnails.set(key, null);
  grabber.grab(t, 96).then(({canvas}) => createImageBitmap(canvas)).then(bitmap => {
    thumbnails.set(key, bitmap);
    timeline.draw(player.time);
  }).catch(error => problem('thumbnails', 'Some clip pictures cannot be drawn: ' + error.message));
  return null;
}

// The sharpest frame of [lo, hi] in the shot on screen at second `at`: one past a cut is another picture.
const sharpestAt = (at, lo, hi) => grabber.sharpest(...shotAround(state.data.cuts || [], at, lo, hi), state.job.footage.fps);

// A hold of the clip's last frame: the sharpest of its last half second.
// The pick takes a moment and other keys work meanwhile, so the clip is
// found again by its id afterwards (its index may have moved).
function holdAfter(index, seconds) {
  const seg = state.doc.timeline[index];
  say('Picking the sharpest frame…');
  track(async () => {
    const at = await sharpestAt(seg.source_end - 0.5 / state.job.footage.fps, Math.max(seg.source_start, seg.source_end - 0.5), seg.source_end);
    const now = clipIndex(seg.id);
    if (now < 0 || state.doc.timeline[now].source_end !== seg.source_end)
      return say('The clip changed while its frame was picked: add the hold again.', true);
    edit('Hold added on the sharpest of the last half second', doc => edits.holdAfter(doc, now, seconds, at));
  });
}

// A hold's frame picked again: the sharpest within half a second of it,
// inside its clip (the hold found again by its id after the pick).
function sharpen(index) {
  const hold = state.doc.timeline[index], clip = edits.holdClip(state.doc, hold);
  const lo = Math.max(clip ? clip.source_start : 0, hold.freeze_at - 0.5);
  const hi = Math.min(clip ? clip.source_end : state.job.footage.duration, hold.freeze_at + 0.5);
  say('Picking the sharpest frame…');
  track(async () => {
    const at = await sharpestAt(hold.freeze_at + 0.5 / state.job.footage.fps, lo, hi);
    const now = clipIndex(hold.id);
    if (now < 0) return say('The hold went while its frame was picked.', true);
    edit('Hold frame picked again', doc => edits.setHold(doc, now, {freeze_at: at}));
  });
}

// ---- what the page says about itself ---
function chips() {
  const heard = producedMixHeard(state.doc, state.job.doc, state.pending);
  $('soundChip').textContent = soundChip(soundSentences(state.pending, state.doc, engine.plan, state.orphans, state.uploads, !heard));
  if (!heard && engine.reference) void engine.stopReference();           // not awaited: a failure is said by the engine
  $('hearBtn').hidden = !heard;
  $('hearBtn').setAttribute('aria-pressed', String(!!engine.reference));
  const warned = hookWarnings();
  $('hookChip').hidden = !warned.length;
  $('hookChip').textContent = `Hook: ${count(warned.length, 'warning')}`;
  $('hookChip').title = warned.join('. ');
  const redone = pendingLine(state.pending, state.doc);
  $('pendingChip').hidden = !redone;
  $('pendingChip').textContent = redone;
  updateRender();
  const absent = notDrawn(state.doc, state.job);
  $('notDrawn').hidden = !absent.length;
  $('notDrawn').textContent = 'Not drawn here yet: ' + absent.join(', ');
}

// An unedited document's cues must be the exported ones: a port that
// disagrees with the desktop is said, never hidden.
function checkCues() {
  if (state.fixes.length || !same(state.doc, state.job.doc) || sameCues(state.data.cues, state.cues)) return;
  problem('port', 'The captions this page computes differ from the exported ones: after an edit they may not be what the desktop burns.');
}

// ---- the return ---
// Waits for the queued recomputes, so what is built from the state has its document's cues; `verb`: what is done next.
async function settled(verb) {
  await idle();
  if (problems.has('cues')) throw new Error(problems.get('cues') + ` Undo the last edit, then ${verb}.`);
}

// What the return zip is made of (without the final): see `writeReturn`.
async function returnParts() {
  await settled('export');
  return [state.job, state.dir, state.doc, state.fixes, returnCues(state.cues), '', state.uploads];
}

// The return as a Blob, without a final (the scripted checks read it).
async function buildReturn() {
  return writeReturn(...await returnParts(), null);
}

$('exportBtn').onclick = async () => {
  if (locked()) return;
  $('exportBtn').disabled = true;
  try {
    const parts = await returnParts(), rendered = state.rendered && await sameRender(state.rendered, state.doc, state.cues) ? state.rendered : null;
    await saveReturn('return_' + state.job.job_id.slice(0, 8) + '.zip', ...parts, rendered);
    say('Return zip saved' + (rendered ? ' with the rendered video' : state.rendered ? '. This video was rendered before your last edit: render again' : '')
        + '. Import it with Continue › Post-production › Import from the editing station.');
  } catch (error) {
    if (error.name !== 'AbortError') say(error.message, true);
  } finally {
    $('exportBtn').disabled = false;
  }
};

// ---- the render ---
const RUNNING = 'A render is running';

// Whether a render is running (and says so): nothing edits then, by key, button or gesture.
function locked() {
  if (state.rendering) say(RUNNING);
  return state.rendering;
}

// The open job's shipped footage, read by renders and checks, opened when first wanted and let go of with the job.
async function shippedFootage() {
  if (footage && footage.job === state.job) return footage;
  await closeFootage();
  return footage = await Mezz.open(state.job, state.dir, state.data.pts);
}
async function closeFootage() {
  const old = footage;
  footage = null;
  await old?.close();
}

// The final video of the open document, once its queued edits are done, streamed into the job's folder (the scripted
// checks run this too), refused while Produce has work first (`renderBlockers`). The shipped footage is let go once it
// ends, however it ends.
async function renderVideo({signal, allowUncleaned = false, onProgress}) {
  await settled('render');
  signal.throwIfAborted();
  const {job, dir, data, doc, cues, uploads} = state;
  try {
    return await renderFinal({job, dir, doc, data, cues, uploads, mezz: await shippedFootage(), writable: await openWriter(dir, FINAL_FILE),
                              pending: renderBlockers(state.pending), produced: producedMixHeard(doc, job.doc, state.pending), allowUncleaned, signal, onProgress});
  } finally {
    await closeFootage();
  }
}

// The Render button and the sentence that says why it is off (a browser a render found unable, work Produce makes
// first, a cut past the shipped footage).
function updateRender() {
  if (!state.pending) return;
  const blockers = renderBlockers(state.pending);
  const why = noFootage(state.job) || (caps && !caps.ok ? cannotRender(caps)
    : noWebGL2 && showsLook(state.doc, state.job) ? NEEDS_WEBGL2
    : blockers.length ? producesFirst(blockers)
    : state.pending.uncovered.length ? describe(stretchesOf(state.job, state.pending.uncovered), state.job.rules.render.margin_s) : '');
  $('renderBtn').disabled = state.rendering || !!why;
  $('renderBtn').title = why || 'Render the final video in this browser';
  $('renderWhy').textContent = why;
  $('renderWhy').hidden = !why;
}

// From 'Writing' on, the render finishes whatever is asked: its file is closed, then digested.
function showProgress({stage, done, of}) {
  const writing = stage === 'Writing', bar = $('renderBar'), share = of ? done / of : writing ? 1 : null;
  $('renderStage').textContent = of ? `${stage} ${done} of ${of}` : writing ? 'Writing the file: this cannot be cancelled' : stage;
  $('renderCancel').disabled = writing;
  if (share === null) { bar.removeAttribute('value'); bar.removeAttribute('aria-valuenow'); }
  else { bar.value = share; bar.setAttribute('aria-valuenow', String(share)); }
}

// What the page remembers of a final just rendered: its document, its file's digest and its settings (with the cues
// it burned, `sameRender`).
async function recordRender({settings}) {
  $('renderStage').textContent = 'Checking the file: this cannot be cancelled';
  return {docHash: await docHash(state.doc), sha256: await fileSha256(await readFile(state.dir, FINAL_FILE)),
          settings: {...settings, rendered_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z')}};
}

// The Render button: the dialog (the stretches outside the cleaned footage asked about first), the render with its
// progress and Cancel, the editor read-only meanwhile. A failure stays in the dialog until it is closed.
async function startRender() {
  if (!opened || locked()) return;
  const dialog = $('renderDlg'), stage = $('renderStage'), go = $('renderGo'), cancel = $('renderCancel'), control = new AbortController();
  const {signal} = control;
  state.rendering = true;
  player.pause();
  updateRender();
  stage.textContent = 'Getting ready';
  stage.classList.remove('error');
  $('renderBar').removeAttribute('value');
  $('renderBar').removeAttribute('aria-valuenow');
  go.hidden = true;
  cancel.textContent = 'Cancel';
  cancel.disabled = false;
  const stop = () => { if (!cancel.disabled) control.abort(); };
  cancel.onclick = stop;
  dialog.oncancel = event => { event.preventDefault(); stop(); };
  dialog.showModal();
  let failed = false;
  try {
    const found = await renderCaps(encodingOf(state.doc, state.job));       // a click asks the browser (and loads the library)
    if (!found.ok) {
      if (!found.transient) caps = found;                  // a limit of the browser stays said; a failed load is asked again next click
      throw new Error(cannotRender(found));
    }
    await settled('render');
    const probe = finalSources({job: state.job, dir: state.dir, mezz: null, doc: state.doc, framer: compositor.framer, allowUncleaned: true});
    const uncleaned = probe.uncleaned;
    await probe.close();
    signal.throwIfAborted();                // a Cancel while the browser was asked (its listener below would never hear it)
    if (uncleaned.length) {
      stage.textContent = uncleanedSentence(uncleaned) + ' Rendering anyway plays the footage\'s own sound there, voices not cleaned.';
      go.hidden = false;
      await new Promise(resolve => { go.onclick = resolve; signal.addEventListener('abort', resolve); });
      go.hidden = true;
      signal.throwIfAborted();
    }
    state.rendered = null;                // the file of an earlier render goes with this one
    const done = await renderVideo({signal, allowUncleaned: uncleaned.length > 0, onProgress: showProgress});
    state.rendered = await recordRender(done);
    session.saveSoon();
    say(`Rendered ${done.duration.toFixed(1)} s of video. Export the return zip to take it with you.`);
  } catch (error) {
    session.saveSoon();
    if (signal.aborted) say('Render cancelled');
    else { failed = true; stage.textContent = error.message; stage.classList.add('error'); say(error.message, true); }
  } finally {
    state.rendering = false;
    updateRender();
    cancel.disabled = false;
    if (failed) { cancel.textContent = 'Close'; cancel.onclick = () => dialog.close(); dialog.oncancel = null; }
    else dialog.close();
  }
}
$('renderBtn').onclick = startRender;
// A reload or a closed tab would lose a running render: the browser asks first.
window.addEventListener('beforeunload', event => { if (state.rendering) event.preventDefault(); });

// Waits until the queued work is done (the scripted checks wait on it).
async function idle() {
  let work;
  do { work = state.work; await work; } while (work !== state.work);
  return true;
}

session.init({state, history, say, problem, problems, openWorkspace, teardown, checkCues, clearThumbnails,
              markOpened: () => { opened = true; }});
checks.install({state, shippedFootage, renderVideo, strip, checkMix, preview, idle, buildReturn, get opened() { return opened; }, get player() { return player; }, get engine() { return engine; },
                get compositor() { return compositor; }, get looks() { return looks; }, get timeline() { return timeline; }});
