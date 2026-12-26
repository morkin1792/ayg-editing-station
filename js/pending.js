// Two lists the page keeps honest: what it shows that the desktop still
// redoes at Produce (drawn hatched, summed up in the transport), and what
// the desktop draws that this page does not draw yet (named on the
// preview). Pure: no DOM.
import {labelFont} from './labels.js';
import {lookDrawable} from './paint.js';
import {hasTarget} from './rules.js';
import {TimeRemap, isHold, same} from './remap.js';
import {musicPlay} from './mixplan.js';
import {itemDuration} from './placements.js';

// What the hatched clip says where the shipped footage ends before its stretch does (the render cannot draw it).
export const NOT_SHIPPED = 'not in the shipped footage';

// What sourcing a picture or cutaway at Produce spends.
export const SOURCING = '(a search and a ranking call, or an AI picture)';

// The ids of the highlights and zooms of `doc` that `test` picks.
const markIds = (doc, test) => new Set((doc.overlays || []).filter(o => (o.kind === 'highlight' || o.kind === 'zoom') && test(o))
  .map(o => o.id));

// What the desktop redoes at Produce for `doc` against the job's exported
// document. `rules.narration_max_atempo` is the desktop's silent speed-up:
// a line refits only when its take outgrows its new window even at it.
// `drawing`: what the frame lacked to draw this document as the desktop
// will (the compositor's `unresolved()`): the followed shots whose subject
// the desktop never located (`shots`: [from, to] in collection seconds;
// Produce locates them, one model call a second sampled) and the reactions
// whose translation the job lacks (`untranslated`: {said, start}, start in
// output seconds; Produce translates them; the page draws those cards
// without one, as the desktop draws a reaction it has no translation of).
// Both are counted, and named on the clips they fall in (`clips`).
// `uncovered`: the desktop's pieces (`{seg, ...}`) of the cut that no shipped footage holds, which the final cannot
// draw (the preview can: it plays the proxy); the clips they belong to are named too. It is not work Produce does.
// `job`: the exported sound data (`sound.fits`, `sound.dropped_takes`), which say what a
// section or a restored line still needs.
export function pendingWork(doc, exported, cues, rules, drawing, job) {
  const timelineChanged = !same(doc.timeline, exported.timeline);
  const windows = new Map((exported.narration || []).map(unit => [unit.id, JSON.stringify(unit.window)]));
  const outgrown = unit => Number(unit.voice_duration || 0) / Math.max(Number(unit.atempo || 1), rules.narration_max_atempo)
    + (unit.pause_points || []).reduce((sum, [, d]) => sum + d, 0) > unit.window.end - unit.window.start + 0.05;
  const marked = key => (doc.narration || []).filter(unit => unit[key]).map(unit => unit.id);
  // A line silenced on this page is not spoken (Produce skips a dropped line), unless it is marked to come back.
  const revoiced = new Set((doc.narration || []).filter(unit => unit.revoice && (!unit.dropped || unit.restore)).map(unit => unit.id));
  const kept = new Set(job.sound.dropped_takes);
  const restore = marked('restore').filter(id => !revoiced.has(id));      // a line marked both is spoken again: counted once
  return {
    timelineChanged,
    translations: cues.filter(cue => cue.untranslated).length,
    // Sections with no file are made (a Lyria call); a swapped one is fitted and levelled, free.
    music: new Set((doc.music || []).filter(m => !m.path).map(m => m.id)),
    fitted: new Set((doc.music || []).filter(m => m.path && musicPlay(m, job.sound) === 'raw').map(m => m.id)),
    // Sound overlays with no file: Produce makes each (a sound-effect call), by the seconds it plays (id: seconds).
    sounds: new Map((doc.overlays || []).filter(o => o.kind === 'sound' && !o.path).map(o => [o.id, itemDuration(o)])),
    // Pictures and cutaways with no file: Produce sources them (SOURCING).
    pictures: new Set([...(doc.overlays || []).filter(o => (o.kind || 'image') === 'image'), ...(doc.broll || [])]
      .filter(item => !item.path).map(item => item.id)),
    // Texts asked to pause that have no pause yet: Produce pauses them at the next break in the speech.
    pauses: new Set((doc.overlays || []).filter(o => o.pause === true && !o.hold).map(o => o.id)),
    // Marks: the ones to find by their target (one call each), the highlights drawn from their box
    // (no call), and the freezes whose hold Produce inserts (a targeted mark has its frame checked).
    marks: {locate: markIds(doc, o => hasTarget(o) && !o.bbox),
            redraw: markIds(doc, o => o.kind === 'highlight' && o.bbox && !o.path),
            freeze: markIds(doc, o => o.kind === 'highlight' && o.freeze && !o.hold)},
    // The levels are measured again on a new cut (local). An effect whose sound the job lacks is no work: the
    // desktop leaves it out, and the sound chip names it.
    levels: timelineChanged,
    // A restored line is free while its take is on disk, a new take otherwise; a marked line is spoken again.
    restoreFree: new Set(restore.filter(id => kept.has(id))),
    restoreVoiced: new Set(restore.filter(id => !kept.has(id))),
    revoice: revoiced,
    lines: new Set((doc.narration || []).filter(unit => !unit.dropped && unit.narrator_path && unit.window
      && windows.get(unit.id) !== JSON.stringify(unit.window) && outgrown(unit)).map(unit => unit.id)),
    framing: drawing.shots.length,
    reactionTranslations: new Set(drawing.untranslated.map(card => card.said)).size,
    clips: redoneClips(doc, drawing),
    uncovered: drawing.uncovered || [],
    // A new cut runs these again: the private-screen check (a paid model
    // call, which also brings back the blurs turned off; a moved crop is a
    // new cut for it too) and the cleaning of the footage's voices (paid
    // when it isolates them).
    screenCheck: (timelineChanged || !same(doc.reframe || [], exported.reframe || [])) && !!doc.privacy,
    // (and when the setting itself is new: the cleaned sound is made for the master it is switched on for)
    voiceCleaning: !!doc.metadata.clean_voices && (timelineChanged || doc.metadata.clean_voices !== (exported.metadata || {}).clean_voices),
    cleanMinutes: Math.round(new TimeRemap(doc.timeline).outputDuration() / 6) / 10,
  };
}

// What Produce redoes of each clip, by its id ([what]): "framing" where it
// plays a stretch of a shot in `shots` (a hold, where its frame lies in
// one; a clip turned a quarter is fitted, never followed), "reaction
// translation" where an untranslated reaction's card starts.
function redoneClips(doc, {shots, untranslated, uncovered = []}) {
  const out = new Map(), note = (id, what) => out.set(id, [...new Set([...(out.get(id) || []), what])]);
  for (const seg of doc.timeline) {
    const [a, b] = isHold(seg) ? [Number(seg.freeze_at), Number(seg.freeze_at)] : [seg.source_start, seg.source_end];
    if (Number(seg.rotate || 0) % 180 !== 90 && shots.some(([lo, hi]) => a === b ? lo <= a && a <= hi : a < hi && b > lo))
      note(seg.id, 'framing');
  }
  const remap = new TimeRemap(doc.timeline);
  for (const {start} of untranslated) note(remap.segmentAt(start)[1].id, 'reaction translation');
  for (const {seg} of uncovered) note(seg.id, NOT_SHIPPED);
  return out;
}

export const count = (n, noun) => `${n} ${noun}${n > 1 ? 's' : ''}`;

// The transport's line for `pending` (pendingWork's answer for `doc`): what
// Produce redoes, the free work on this machine apart from the paid work
// (a model or service call), or '' when nothing is redone.
export function pendingLine(pending, doc) {
  const p = pending, {locate, redraw, freeze} = p.marks, free = [], paid = [];
  const checked = [...freeze].filter(id => hasTarget(doc.overlays.find(o => o.id === id))).length;
  if (p.translations) paid.push(count(p.translations, 'caption translation'));
  if (p.pictures.size) paid.push(`${count(p.pictures.size, 'picture')} to source ${SOURCING}`);
  if (p.sounds.size) paid.push(`${count(p.sounds.size, 'sound')} to make (a sound-effect call each, about ${Math.round([...p.sounds.values()].reduce((a, b) => a + b, 0) * 10) / 10} s of credits)`);
  if (p.pauses.size) free.push(`${count(p.pauses.size, 'text')} to pause`);
  if (locate.size) paid.push(`${count(locate.size, 'mark')} to find (one call each)`);
  if (redraw.size) free.push(`${count(redraw.size, 'mark')} redrawn`);
  if (checked) paid.push(`${count(checked, 'freeze')} (one call each: the frame is checked)`);
  if (freeze.size > checked) free.push(`${count(freeze.size - checked, 'freeze')} (held on their box)`);
  if (p.music.size) paid.push('music');
  if (p.fitted.size) free.push(`${count(p.fitted.size, 'music section')} fitted and levelled`);
  if (p.restoreFree.size) free.push(`${count(p.restoreFree.size, 'narration line')} restored from ${p.restoreFree.size > 1 ? 'their' : 'its'} saved take`);
  if (p.levels) free.push('levels measured again');
  if (p.lines.size) free.push(`${count(p.lines.size, 'narration line')} refitted`);
  if (p.restoreVoiced.size) paid.push(`${count(p.restoreVoiced.size, 'narration line')} restored (a new voice take)`);
  if (p.revoice.size) paid.push(`${count(p.revoice.size, 'narration line')} spoken again (a new voice take)`);
  if (p.framing) paid.push(`framing (${count(p.framing, 'shot')})`);
  if (p.reactionTranslations) paid.push(count(p.reactionTranslations, 'reaction translation'));
  if (p.screenCheck) paid.push('screen check');
  if (p.voiceCleaning) {
    if (doc.metadata.clean_voices === 'isolate_guarded') paid.push(`voice cleaning (isolating about ${p.cleanMinutes} min of sound, priced there)`);
    else free.push('voice cleaning');
  }
  if (!free.length && !paid.length) return '';
  return 'Redone at Produce.' + (free.length ? ` Free, on this machine: ${free.join(', ')}.` : '')
    + (paid.length ? ` Paid: ${paid.join(', ')}.` : '');
}

// ---- Render (ruling 22): refused while the desktop still has work to do that the final cannot draw ---
const ids = value => value instanceof Map || value instanceof Set ? [...value.keys()] : [];
const size = value => typeof value === 'number' || typeof value === 'boolean' ? Number(value) : value.size;
// A decision that blocks: `size` of the value, said as `noun` (pluralised) and `tail`.
const blocks = (noun, tail = '') => value => size(value) ? [{ids: ids(value), sentence: count(size(value), noun) + tail}] : [];

// One decision per key of `pendingWork`: null (it never blocks) or a function of its value giving the entries
// `{key?, ids, sentence}` that block. A node test holds this table to the keys `pendingWork` returns.
export const RENDER_DECISIONS = {
  // state, or a view of other keys, not work of its own
  timelineChanged: null,            // the flag the keys below depend on
  cleanMinutes: null,               // a figure for the voice-cleaning line
  levels: null,                     // the render measures the levels again at every render (the page's own loudness lift)
  clips: null,                      // the same work by clip: framing and reaction translations count in their own keys, a stretch outside the shipped footage in `uncovered`
  uncovered: null,                  // refused with its own sentence (the shipped footage is a fact of the export, not Produce's work)
  voiceCleaning: null,              // the Render dialog asks about the stretches the cleaned footage does not hold
  // work Produce does that the final cannot draw
  translations: blocks('caption translation'),
  music: blocks('music section'),
  fitted: blocks('swapped music section', ' to fit and level'),
  sounds: blocks('sound', ' to make'),
  pictures: blocks('picture', ' to source'),
  pauses: blocks('text', ' to pause'),
  marks: ({locate, redraw, freeze}) => [['locate', blocks('mark', ' to find')(locate)], ['redraw', blocks('mark', ' to redraw')(redraw)],
    ['freeze', blocks('freeze', ' to insert')(freeze)]].flatMap(([kind, entries]) => entries.map(entry => ({key: 'marks.' + kind, ...entry}))),
  restoreFree: blocks('narration line', ' to restore'),
  restoreVoiced: blocks('narration line', ' to restore (a new voice take)'),
  revoice: blocks('narration line', ' to speak again'),
  lines: blocks('narration line', ' to refit'),
  framing: blocks('shot', ' to frame'),
  reactionTranslations: blocks('reaction translation'),
  screenCheck: value => value ? [{ids: [], sentence: 'the private-screen check'}] : [],
};

// What Produce must make before this document can be rendered, [{key, ids, sentence}] (empty: nothing). A key with no
// decision is an error, never skipped.
export function renderBlockers(pending) {
  return Object.entries(pending).flatMap(([key, value]) => {
    if (!(key in RENDER_DECISIONS)) throw new Error(`The pending work "${key}" has no render decision.`);
    const decide = RENDER_DECISIONS[key];
    return decide ? decide(value).map(entry => ({key, ...entry})) : [];
  });
}
// Why a render waits for Produce, from `renderBlockers`' list (the button and the render say it alike).
export const producesFirst = blockers => 'Produce makes first: ' + blockers.map(blocker => blocker.sentence).join(', ');

// What the desktop draws in this video that this page does not draw yet:
// the cleaned voices of the footage (the page plays them as filmed), a look the job carries no drawing of (no steps, or a colour table it
// lacks), a borrowed clip's credit whose font the job lacks, and the part
// labels of a look naming no font for them (the desktop draws them in a
// system font the job does not carry).
export function notDrawn(doc, job) {
  const broll = doc.broll || [], credit = job.rules.attribution;
  const looks = [doc.metadata.grade, ...doc.timeline.map(seg => seg.grade)]
    .filter(look => look && look.filters && !lookDrawable(job.looks[look.filters], Object.keys(job.luts)));
  return [
    [!!doc.metadata.clean_voices, 'the cleaned voices'],
    ...[...new Set(looks.map(look => look.name || look.filters))].map(name => [true, `the ${name} look`]),
    [!!credit && !(credit.font in job.fonts) && broll.some(item => item.path && item.type === 'video' && item.source_channel),
     'credits on borrowed clips'],
    [(((doc.metadata.series || {}).story || {}).parts || 1) >= 2 && !labelFont(doc.metadata.style), 'part labels'],
  ].filter(([present]) => present).map(([, label]) => label);
}

// Whether the uploaded file a section plays is shorter than the stretch it plays.
const shorter = (section, uploads) => (uploads.get(section.file) || {}).seconds < section.to - section.from - 1e-3;

// How what is heard on this page differs from the video, as sentences (lower case; the chip capitalises): the cleaned
// voices it plays as filmed (and a re-plan made from them), the sections the desktop could not fit (left unscored) or
// the page plays raw, the effects with no sound in the job, and the editor's effects following nothing. What Produce will do (measure, fit, restore, voice, clean, make) is the
// Produce chip's (`pendingLine`), never repeated here. `pending`: pendingWork's answer; `plan`: the engine's
// (`mixPlan`: the sections left out or played raw, the effects with no sound); `orphans`: the ids
// of the editor's effects the last re-plan found following nothing; `uploads`: the job's uploads by name (their
// measured `seconds`), which tell a swapped file shorter than its section. `approximate`: the sound is no longer the
// produced one, so the overall level (measured at the last Produce) is an estimate until Produce measures it again.
export function soundSentences(pending, doc, plan, orphans, uploads = new Map(), approximate = false) {
  const raw = plan.music.filter(section => !section.leveled);
  const clean = !!doc.metadata.clean_voices;
  return [
    ...(clean ? ['voices as filmed: cleaned at Produce'] : []),
    ...(clean && pending.timelineChanged ? ['re-planned from the footage as filmed; Produce measures it cleaned'] : []),
    ...(raw.length ? [`${count(raw.length, 'section')}: level set at Produce`] : []),
    ...plan.left_out.music.map(id => `music ${id} does not fit its section: left unscored, as Produce leaves it`),
    ...raw.filter(section => shorter(section, uploads))
      .map(section => `music ${section.id} is shorter than its section: it plays once here, and Produce fits it`),
    ...(plan.left_out.sfx.length ? [`no sound in this job for ${plan.left_out.sfx.join(', ')}: left out`] : []),
    ...orphans.map(id => `sound ${id} follows nothing now`),
    ...(approximate ? ['overall level is approximate until Produce measures it again'] : [])];
}

// The chip's text: the sentences of `soundSentences`, each capitalised.
export const soundChip = sentences => "Sound: this page's mix"
  + sentences.map(sentence => `. ${sentence[0].toUpperCase()}${sentence.slice(1)}`).join('') + (sentences.length ? '.' : '');

// Whether the sound `doc` makes is the one the job's produced mix has (so the mix can be heard against the page's): the cut,
// the effects (and the sound overlays), the music, the stored windows, the narration and the original's own settings are the job's.
export function producedMixHeard(doc, exported, pending) {
  const sound = d => [d.sfx, d.music, d.audio, d.narration, (d.overlays || []).filter(o => o.kind === 'sound'),
                      (d.metadata || {}).original_audio, (d.metadata || {}).clean_voices];
  return !pending.timelineChanged && same(sound(doc), sound(exported));
}
