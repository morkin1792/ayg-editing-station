// The sound mix as data: what plays, where, how loud, and what rides it, built
// from the document and the job as the desktop's mix reads them. Gains are the
// desktop's, shipped in the job (this page measures no file); times are output
// seconds. The engine builds its graph from this plan alone. Pure: no DOM.
import {desktopPieces, isHold, round3, TimeRemap} from './remap.js';
import {playing} from './cues.js';
import {playedLength, voiceOffset} from './placements.js';
import {db, hasMusic, mixRuns, pictureOnlySpans, planAudio, unitWindows} from './soundrules.js';
import {planSfx} from './sfxplan.js';

// One limiter's look-ahead (the desktop's limiter compensates its own delay; the page's does not).
export const LOOK_AHEAD_S = 0.005;
// What the job must ship, parents before their keys; a missing one is named, never guessed.
const NEEDED = ['sound', 'sound.gains', 'sound.fits', 'sound.dropped_takes', 'sound.lift_curve', 'kit', 'footage', 'footage.clips', 'rules', 'rules.picture_only_db', 'rules.sound',
                'rules.sound.lift_range_db', 'rules.sound.lift_step_s', 'rules.sound.true_peak_db', 'rules.sound.lra_lu', 'rules.sound.mix_limit', 'rules.sound.quiet_fade_s', 'rules.sound.opening_fade_s', 'rules.sound.narration', 'rules.sound.narration.duck_db', 'rules.sound.narration.fade_s',
                'rules.sound.music', 'rules.sound.music.fade_s', 'rules.sound.music.dip_s', 'rules.sound.music.rise_s'];

// A gain per step (dB) the job ships for `seconds` of `what` (the job names the step, `rules.sound.lift_step_s`; one
// value per started step, each a finite number inside the shipped range), or a refusal that names what is wrong: it
// goes to audio ramps as it is.
function stepCurve(job, curve, seconds, name, what) {
  const [lo, hi] = job.rules.sound.lift_range_db, step = job.rules.sound.lift_step_s, count = Math.ceil(seconds / step - 1e-9);
  if (!Array.isArray(curve) || curve.length !== count)
    throw new Error(`the job's ${name} is not a list of ${count} numbers, one per ${step} s of ${what}: export again`);
  if (!curve.every(x => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi))
    throw new Error(`the job's ${name} holds a value that is not a number from ${lo} to ${hi} dB: export again`);
  return curve;
}

// The final levelling's gain per step of the exported cut.
const liftCurve = job =>
  stepCurve(job, job.sound.lift_curve, new TimeRemap(job.doc.timeline).outputDuration(), 'lift_curve', 'the cut');

// `plan` riding the gain Produce measured for each step of the exported cut, as the unedited cut's sound has it
// (the preview's and the final's).
export const producedPlan = (plan, job) => ({...plan, lift_curve: liftCurve(job)});

function checkJob(job) {
  for (const path of NEEDED)
    if (path.split('.').reduce((o, key) => (o == null ? undefined : o[key]), job) == null)
      throw new Error(`the job lacks ${path}: export again`);
  liftCurve(job);
}
const UPLOAD = /^upload_[0-9a-f]{12}\./;

// The music's two volume stages from the stored ride windows (those not off): the first sums
// overlapping dips under one floor, the second (everything but voice and listen, with the editor's own)
// is applied after it, so its dips add to the first's in dB.
export function rideStages(ride) {
  const live = ride.filter(w => !w.off), first = w => w.kind === 'voice' || w.kind === 'listen';
  return [live.filter(first), live.filter(w => !first(w))].map(ws => ws.map(w => [w.start, w.end, w.db]));
}

const unmeasured = (what, id) => new Error(`no level measured for ${what} ${id}: export again`);

// A line plays in pieces around its pauses, each placed after the pauses before it.
function narrationLine(unit, gains) {
  if (!(unit.narrator_path in gains)) throw unmeasured('narration take', unit.id);
  const start = Number(unit.window.start), cuts = [0, ...(unit.pause_points || []).map(([at]) => at), null];
  const tempo = Math.abs(Number(unit.atempo || 1) - 1) > 1e-3 ? Number(unit.atempo) : 1;
  const pieces = cuts.slice(0, -1).map((from, k) => ({trimFrom: from, trimTo: cuts[k + 1], at: start + voiceOffset(unit, from)}));
  // Where the line's last sound ends (its take's length at its tempo, with the pauses before it), known from the
  // document so the engine decodes only the takes near the playhead; a take of unknown length ends with its window.
  const played = playedLength(unit);
  const end = played > 0 ? start + voiceOffset(unit, played) : Number(unit.window.end);
  return {id: unit.id, file: unit.narrator_path, start, end, pieces, gain_db: gains[unit.narrator_path], tempo,
          lead: 2 * LOOK_AHEAD_S};
}

// How a section plays: 'fit' (the desktop's fit while it is of this file and this span), 'raw' (its own file, a
// swapped track or a span a cut moved) or 'unfitted' (a generated file the desktop could not fit: left out).
export function musicPlay(item, sound) {
  const fit = sound.fits[item.id];
  if (fit && fit.path === item.path && round3(fit.span[0]) === round3(item.start) && round3(fit.span[1]) === round3(item.end)) return 'fit';
  return !fit && !UPLOAD.test(item.path) ? 'unfitted' : 'raw';
}

// The file a section plays and at what level: its fit at the editor's gain and, per step of the fit, the gain the
// desktop's bed levelling adds there (`bed`, dB), else its own file at the editor's gain alone; null for a section left out.
function musicSource(item, job) {
  const how = musicPlay(item, job.sound), own = item.gain || 0;
  if (how === 'unfitted') return null;
  if (how === 'raw') return {file: item.path, fitted: false, leveled: false, gain_db: own};
  const fit = job.sound.fits[item.id];
  return {file: fit.file, fitted: true, leveled: true, gain_db: own,
          bed: stepCurve(job, fit.gains, fit.span[1] - fit.span[0], `fits.${item.id}.gains`, `music ${item.id}`)};
}

function musicSection(item, source, ride, rules) {
  const start = Number(item.start), end = Number(item.end), [head, tail] = item.trim || [0, 0];
  const played = end - start - head - tail, {dip_s: dip, rise_s: rise} = rules.music;
  const here = windows => windows.filter(([a, b]) => a - dip < end && b + rise > start);
  const [first, second] = rideStages(ride);
  return {id: item.id, ...source, from: start + head, to: end - tail, offset: head,
          ride: ('ride' in item ? item.ride : true) ? {first: here(first), second: here(second), dip, rise} : null,
          fade: Math.min(rules.music.fade_s, played / 3), lead: 2 * LOOK_AHEAD_S};
}

// Where the original sound is dipped, by how much, when the mix runs: under each line, in the stored windows
// (the editor's and the planned ones), and where a clip is kept for its picture alone (the dip stays inside
// that clip, except at the video's own edges, where there is no line to keep). A project with its own level for
// those clips (`picture_db`) and a scene fade (`scene_fade_s`) lowers them from their first sample to their last:
// the clips beside them fade in and out over that long (`quietFade`), and the last one goes out where the cut's
// sound ends (a frame held after it is silent).
function originalDips(doc, rules, pictureOnlyDb, end) {
  const edge = rules.quiet_fade_s, meta = doc.metadata.original_audio || {}, level = meta.picture_db ?? pictureOnlyDb;
  const held = doc.timeline.slice(doc.timeline.findLastIndex(seg => !isHold(seg)) + 1).reduce((sum, seg) => sum + seg.duration, 0);
  const spans = pictureOnlySpans(doc.timeline);
  return {narration: unitWindows(doc, rules),
          envelope: doc.audio.envelope.filter(w => !w.off).map(w => [w.start, w.end, w.db]),
          quiet: meta.scene_fade_s ? [...spans, [end - held, end]].map(([a, b]) => [a, b, level])
            : spans.map(([a, b]) => [a + edge * (a > 0), b - edge * (b < end), level])};
}

// Each layer carries `lead`, the seconds the engine schedules it earlier so the page's limiters (5 ms each) line
// up with the desktop's compensated ones: the original, narration and music pass two (the sum's, then the final),
// the effects join after the lift and pass the final one only. The times themselves stay the document's.
// mixPlan(doc, job, remap, framer): `framer`: the project's framing (it splits followed clips into the desktop's pieces); `job.sound` ({gains, fits}), `job.kit`, `job.rules` (`sound` and `picture_only_db`).
// A level or lift the job did not ship is refused, never guessed. `left_out` names what does not play: the
// sections the desktop could not fit and the effects whose sound is not in the kit.
export function mixPlan(doc, job, remap, framer) {
  checkJob(job);
  const rules = job.rules.sound, sound = job.sound, audio = doc.audio, meta = doc.metadata.original_audio || {};
  const lift = (audio.levels || {}).lift_db;
  if (lift === undefined) throw new Error('no lift level stored: Produce again');
  const duration = remap.outputDuration(), music = (doc.music || []).filter(item => item.path);
  const runs = mixRuns(doc, music.length > 0), base = Number(meta.base_db || 0);
  // The desktop's pieces (one per clip a stretch crosses and per shot of a followed clip), each also naming where its
  // sound lies in the shipped footage: clip index, clip-local start and end.
  const {clips} = job.footage, fps = doc.metadata.fps;
  const pieces = desktopPieces(remap, clips, fps, framer).filter(p => !isHold(p.seg)).map(p => (
    {from: p.from / fps, to: p.to / fps, source: p.clip.offset + p.local, rate: p.rate, clip: clips.indexOf(p.clip), local: p.local, end: p.end}));
  const leftOut = {music: [], sfx: []}, sections = [], effects = [];
  for (const item of music) {
    const source = musicSource(item, job);
    if (source) sections.push(musicSection(item, source, audio.ride, rules));
    else leftOut.music.push(item.id);
  }
  for (const item of (doc.sfx || []).filter(x => !x.off)) {
    const file = item.role ? job.kit[item.role] : item.file;
    if (!file) { if (!leftOut.sfx.includes(item.role || String(item.file))) leftOut.sfx.push(item.role || String(item.file)); continue; }
    if (item.gain_db == null) throw new Error(`sound ${item.id} has no gain_db: export again`);
    effects.push({id: item.id, file, role: item.role ?? null, at: Number(item.time), gain_db: Number(item.gain_db), lead: LOOK_AHEAD_S});
  }
  return {
    duration, lift_db: lift, lift_step: rules.lift_step_s, lra_lu: rules.lra_lu, limiters: {pre: rules.mix_limit, final_db: rules.true_peak_db},
    original: {pieces, lead: 2 * LOOK_AHEAD_S, base: base ? db(base) : 1,
               duck: runs ? originalDips(doc, rules, job.rules.picture_only_db, duration) : {narration: [], envelope: [], quiet: []},
               fade: meta.fade_s ?? rules.narration.fade_s, quietFade: meta.scene_fade_s || rules.quiet_fade_s},
    // the desktop fades its levelled mix only when it levels one (a master level is set)
    opening_fade: rules.opening_fade_s, levelled_fade: rules.master_lufs == null ? 0 : rules.opening_fade_s,
    narration: playing(doc).map(unit => narrationLine(unit, sound.gains)),
    music: sections, sfx: effects.sort((a, b) => a.at - b.at), left_out: leftOut};
}

// What each plan reads, as text to compare before and after an edit: the effects follow the cut, the overlays
// (what the editor typed, drew or placed on them is no input: its words, size, position, colour, font, template
// and tilt), the narration lines and the blurs the cut shows; the windows follow the cut, the
// lines' timing, the moments worth hearing, whether music plays and whether the mix runs at all.
export function soundKeys(doc) {
  const music = hasMusic(doc), look = ({text, size, position, colour, font, template, tilt, ...rest}) => rest;
  return {sfx: JSON.stringify([doc.timeline, (doc.overlays || []).map(look), doc.narration, doc.privacy, doc.reframe]),
          audio: JSON.stringify([doc.timeline, playing(doc).map(u => [u.id, u.window, u.pause_points, u.voice_duration, u.atempo]),
                                 doc.listen, music, mixRuns(doc, music)])};
}

// Plans again, into `doc`, what the edit from `before` to `doc` moved: `doc.sfx` (the effects, the editor's kept)
// and the stored windows (the editor's kept). `ctx`: {remap, placements (with the sound overlays'), sounds, rules
// (job.rules.sound), data: {audio, asides}} of `doc`. Returns what to tell ({orphans}), or null when
// nothing was planned: a level tweak moves neither input, so every automatic id stays.
export function replanSound(doc, before, ctx) {
  const was = soundKeys(before), now = soundKeys(doc);
  let notes = null;
  if (was.sfx !== now.sfx) {
    const {items, orphans} = planSfx(doc, ctx.remap, ctx.placements, ctx.sounds, ctx.rules);
    doc.sfx = items;
    notes = {orphans};
  }
  if (was.audio !== now.audio) Object.assign(doc.audio, planAudio(doc, ctx.data, ctx.remap, ctx.rules));
  return notes;
}
