// The sound mix's decisions as pure functions of data: the desktop's rules
// ported, pinned by a fixture its tests share with the desktop's. Times are
// output seconds unless a name says collection. `rules` is the job's
// `rules.sound` and `music` its `music` map. No DOM.
import {isHold, roundTo, TimeRemap} from './remap.js';
import {playing, voiceSpans} from './cues.js';
import {clamp01} from './geometry.js';
import {teaserCount} from './hook.js';
import {MIN_S as ASIDE_MIN_S, shownFrom} from './labels.js';
import {freshId, takenIds} from './ids.js';

const byPair = (a, b) => a[0] - b[0] || a[1] - b[1];
const median = xs => {
  const s = [...xs].sort((a, b) => a - b), mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const bisectLeft = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; };
const bisectRight = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x < a[m]) hi = m; else lo = m + 1; } return lo; };

// A level in dB as the gain it is.
export const db = x => 10 ** (x / 20);

// The duck as ffmpeg's piecewise expression is evaluated: max(floor, 1 - sum((1 - lin) * up * down)),
// `up` the dip before a window (fade), `down` the rise after it (release). A window may also turn a sound up (a
// scene's level): of those the louder one counts, so two side by side are no louder where they meet.
export function duckGain(windows, fade, release, t) {
  if (!windows.length) return 1;
  const f = Math.max(fade, 0.01), r = Math.max(release ?? fade, 0.01);
  const floor = Math.min(1, ...windows.map(([, , level]) => db(level)));
  let sum = 0, lift = 0;
  for (const [start, end, level] of windows) {
    const change = (1 - db(level)) * clamp01((t - (start - f)) / f) * clamp01((end + r - t) / r);
    if (change > 0) sum += change; else lift = Math.min(lift, change);
  }
  return Math.max(floor, 1 - sum - lift);
}

// The gain at every sample of [from, to): what the engine hands an audio parameter as one curve.
export function gainCurve(windows, fade, release, from, to, rate) {
  const n = Math.max(2, Math.ceil((to - from) * rate)), out = new Float32Array(n);
  for (let k = 0; k < n; k++) out[k] = duckGain(windows, fade, release, from + k / rate);
  return out;
}

// [start, end, level] of the stretches where words ([[start, end], dB]) are said under `below` dB, each
// word's level the median of the words within `reach_s` of it; a stretch's level is the mean of its words'.
export function quietStretches(speech, below, music) {
  const sorted = [...speech].sort((a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1] || a[1] - b[1]);
  const starts = sorted.map(([[s]]) => s), ends = sorted.map(([[, e]]) => e), levels = sorted.map(([, l]) => l);
  const runs = [];
  for (const [[start, end]] of sorted) {
    const level = median(levels.slice(bisectRight(ends, start - music.reach_s), bisectLeft(starts, end + music.reach_s)));
    if (level >= below) continue;
    const last = runs[runs.length - 1];
    if (last && start - last[1] <= music.gap_s) { last[1] = end; last[2].push(level); }
    else runs.push([start, end, [level]]);
  }
  return runs.map(([s, e, ls]) => [s, e, ls.reduce((a, b) => a + b, 0) / ls.length]);
}

// `ranges` minus `cut`, dropping slivers shorter than `sliver` (too short to fade in and out).
export function subtract(ranges, cut, sliver) {
  const out = [];
  for (const [start, end] of ranges) {
    let pieces = [[start, end]];
    for (const [cs, ce] of cut)
      pieces = pieces.flatMap(([a, b]) => [[a, Math.min(b, cs)], [Math.max(a, ce), b]].filter(p => p[1] > p[0]));
    out.push(...pieces);
  }
  return out.filter(([a, b]) => b - a >= sliver);
}

export const intersect = (ranges, other) => ranges.flatMap(([a, b]) => other
  .filter(([c, d]) => Math.min(b, d) > Math.max(a, c)).map(([c, d]) => [Math.max(a, c), Math.min(b, d)]));

// The music's stops from `moments` (per moment, its pieces): pieces of one moment that touch are one stop,
// two moments never; a stop under `listen_min_s` is none, each is cut to `listen_max_s`, and one starting
// under `listen_gap_s` after the last kept is left out.
export function spaced(moments, music) {
  const merged = [];
  for (const pieces of moments) {
    const joined = [];
    for (const [start, end] of [...pieces].sort(byPair)) {
      const last = joined[joined.length - 1];
      if (last && start - last[1] < 0.5) last[1] = Math.max(last[1], end);
      else joined.push([start, end]);
    }
    merged.push(...joined);
  }
  const kept = [];
  for (const [start, end] of merged.sort(byPair)) {
    const last = kept[kept.length - 1];
    if (end - start < music.listen_min_s || (last && start - last[1] < music.listen_gap_s)) continue;
    kept.push([start, Math.min(end, start + music.listen_max_s)]);
  }
  return kept;
}

// Where a voice is heard: the narration lines as played and every word of the footage, merged across
// pauses shorter than `voice_gap_s`.
export function voiceStretches(narration, words, music) {
  const merged = [];
  for (const [start, end] of [...narration, ...words].sort(byPair)) {
    const last = merged[merged.length - 1];
    if (last && start - last[1] < music.voice_gap_s) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

// The clips a cut keeps for their picture alone: a run of them, with the silent holds inside or beside it,
// is one span.
export function pictureOnlySpans(timeline) {
  const remap = new TimeRemap(timeline), spans = [];
  let run = null, lowered = false;
  timeline.forEach((seg, i) => {
    if (!(seg.picture_only || isHold(seg))) { run = null; lowered = false; return; }
    const [lo, hi] = remap.segmentOutputRange(i);
    if (run === null) run = [lo, hi];
    run[1] = hi;
    if (seg.picture_only && !lowered) { spans.push(run); lowered = true; }
  });
  return spans;
}

// The moments the music stops for (`listen`: [{start, end}], collection seconds) as output seconds, per
// moment its pieces; the opening teaser's preview of a moment is not where it is heard.
export function listenSpans(timeline, listen) {
  const remap = new TimeRemap(timeline);
  const hookEnd = timeline[0].role === 'hook' ? remap.segmentOutputRange(teaserCount(timeline) - 1)[1] : 0;
  return listen.map(item => remap.sourceRangeToOutput(Number(item.start), Number(item.end))
    .filter(([, b]) => b > hookEnd).map(([a, b]) => [Math.max(a, hookEnd), b]));
}

// Every reaction shown, over the seconds its card shows.
export function reactionSpans(timeline, asides) {
  const remap = new TimeRemap(timeline);
  return asides.filter(aside => aside.show === 'reaction').flatMap(aside => {
    const from = shownFrom(aside);
    return remap.sourceRangeToOutput(from, Math.max(aside.end, from + ASIDE_MIN_S));
  });
}

// [start, end, -dB] where the footage's own sound stays loud for `loud.min_s` seconds or more, over its
// median second by `over_db`, turned down by half that excess (at most `max_cut_db`); never inside a moment
// worth hearing (`listen`, output seconds), nor over someone speaking (`words`). `levels`: dB per output second.
export function loudStretches(levels, words, listen, loud) {
  const base = median(levels), excess = levels.map(l => l - base - loud.over_db);
  for (const [start, end] of words)
    for (let k = Math.floor(start); k <= Math.floor(end) && k < excess.length; k++) excess[k] = 0;
  const out = [];
  for (let i = 0; i < excess.length; i++) {
    let j = i;
    while (j < excess.length && excess[j] > 0) j++;
    if (j - i >= loud.min_s && !intersect([[i, j]], listen).length) {
      const cut = Math.min(loud.max_cut_db, Math.max(...excess.slice(i, j)) / 2);
      out.push([i, j, -roundTo(cut, 1)]);
    }
    i = j;
  }
  return out;
}

// The stretches played in the characters' own voices (a retelling's moments), output seconds.
export function momentSpans(timeline) {
  const remap = new TimeRemap(timeline);
  return timeline.flatMap((seg, i) => seg.role === 'moment' ? [remap.segmentOutputRange(i)] : []);
}

export const narrationTarget = (masterI, rules) => Math.min(-12, Math.max(-30, masterI + rules.narration.gain_over_original_db));

// [start, end, dB]: each scene brought to `under` dB below the narrator's target, its own ups and downs kept,
// within `scene.level_db`; its loudness read off the master's seconds that lie whole inside it (one it shares with a
// neighbour holds that one's sound too, and is read only when those are silent), put on the LUFS scale by the master's own.
export function sceneLevels(spans, levels, masterI, under, rules) {
  const {level_db: [lo, hi], silent_db: silent} = rules.scene;
  const heard = levels.filter(l => l > silent);
  if (under === null || under === undefined || !heard.length) return [];
  const energy = dbs => 10 * Math.log10(dbs.reduce((sum, l) => sum + 10 ** (l / 10), 0) / dbs.length);
  const offset = masterI - energy(heard), target = narrationTarget(masterI, rules) - under, out = [];
  for (const [start, end] of spans) {
    const inside = levels.slice(Math.ceil(start), Math.floor(end));
    const seconds = (inside.some(l => l > silent) ? inside : levels.slice(Math.trunc(start), Math.ceil(end))).filter(l => l > silent);
    if (!seconds.length) continue;
    const gain = Math.min(Math.max(target - energy(seconds) - offset, lo), hi);
    if (Math.abs(gain) >= 0.5) out.push([start, end, gain]);
  }
  return out;
}

// [start, end, duck dB] of the narration lines that play, from where a line's voice starts to where its
// last piece ends (its pauses included).
export function unitWindows(doc, rules) {
  const dflt = (doc.metadata.original_audio || {}).duck_db ?? rules.narration.duck_db;
  return playing(doc).map(unit => {
    const pieces = voiceSpans(unit);
    return [pieces[0][0], pieces[pieces.length - 1][1], Number(unit.duck_db ?? dflt)];
  });
}

// The windows the music is ridden by, each [start, end, dB under the open level]: under every voice, deeper
// where the words get quiet (`speech`, only for a cut without a narrator), out for the moments worth
// hearing (`listen`: per moment its pieces, left alone where the narrator talks), under a reaction that is no voice.
export function musicRide(masterI, speech, voices, listen, narration, reactions, rules) {
  const m = rules.music;
  let under = m.under_voice_db, deeper = [];
  if (speech && speech.length) {
    under = Math.min(under, median(speech.map(([, l]) => l)) - m.under_words_db - masterI);
    const saidFor = masterI + under + m.under_words_db;
    deeper = quietStretches(speech, saidFor - m.quiet_word_db, m)
      .map(([s, e, level]) => [s, e, Math.max(-m.quiet_max_db, level - saidFor)]);
  }
  const dip = under - m.open_db, out = m.listen_db - m.open_db;
  const stops = spaced(listen.map(pieces => subtract(pieces, narration, m.sliver_s)), m);
  return {voice: voices.map(([s, e]) => [s, e, dip]), listen: stops.map(([s, e]) => [s, e, out]), deeper,
          reaction: subtract(reactions, voices, m.sliver_s).map(([s, e]) => [s, e, -m.under_reaction_db])};
}

// Whether any section has its file (the planners' and the mix's one reading of it).
export const hasMusic = doc => (doc.music || []).some(item => item.path);

// The one gate of the desktop's mix: it runs when a line plays, a section has its file, a clip is kept for
// its picture, the editor set a window or the original's base level is not zero.
export function mixRuns(doc, music) {
  const audio = doc.audio || {};
  return playing(doc).length > 0 || music || pictureOnlySpans(doc.timeline).length > 0
    || [...(audio.envelope || []), ...(audio.ride || [])].some(w => !w.auto)
    || Number((doc.metadata.original_audio || {}).base_db || 0) !== 0;
}

// The windows the document stores: `envelope` (the loud stretches, each scene at its level) and `ride` (the
// music's, only with music). `scenes`: momentSpans; `under`: `metadata.original_audio.scene_under_db`.
export function audioWindows(narration, words, speech, levels, listen, asides, masterI, narrated, music, scenes, under, rules) {
  const levelled = sceneLevels(scenes, levels, masterI, under, rules);
  const envelope = [...loudStretches(levels, words, [...listen.flat(), ...levelled.map(([s, e]) => [s, e])], rules.loud)
    .map(([s, e, db]) => [s, e, db, 'loud']), ...levelled.map(([s, e, db]) => [s, e, db, 'level'])];
  if (!music) return {envelope, ride: []};
  const lines = narration.map(([s, e]) => [s, e]);
  const ride = musicRide(masterI, narrated ? null : speech, voiceStretches(lines, words, rules.music), listen, lines, asides, rules);
  return {envelope, ride: ['voice', 'listen', 'deeper', 'reaction'].flatMap(kind => ride[kind].map(([s, e, db]) => [s, e, db, kind]))};
}

// The page's own mapping of the shipped collection levels through the cut (not a rule of the desktop): the
// level of each output second is that of the collection second at its middle (-100 on a hold, which is
// silent), and each word's level as shipped goes to every piece its span is cut into.
// `words`: [[start, end, dB]] collection seconds; returns {levels, words: [[[start, end], dB]]}.
export function outputLevels(remap, secondsDb, words) {
  const levels = [];
  for (let k = 0; k < Math.floor(remap.outputDuration()); k++) {
    const [, seg] = remap.segmentAt(k + 0.5);
    levels.push(isHold(seg) ? -100 : secondsDb[Math.floor(remap.outputToSource(k + 0.5))] ?? -100);
  }
  return {levels, words: words.filter(([s, e]) => e > s)
    .flatMap(([s, e, db]) => remap.sourceRangeToOutput(s, e).map(span => [span, db]))};
}

// What a planned window is known by across re-plans: its kind and span at three decimals. A planned window the
// editor moved, changed or switched off keeps it as `of`, and a re-plan does not make that window again.
export const windowKey = w => `${w.kind}@${w.start.toFixed(3)}-${w.end.toFixed(3)}`;

// The stored windows after a re-plan: the editor's kept (with their ids; a planned window they edited is theirs,
// and the plan does not add it beside theirs), the automatic ones planned again from
// the shipped levels. `data`: {audio: {seconds, words}, asides}. Returns {envelope, ride}; the caller assigns,
// so the edit is one history step. New ids come from the page's one id source.
export function planAudio(doc, data, remap, rules) {
  const music = hasMusic(doc);
  if (!mixRuns(doc, music)) return {envelope: [], ride: []};
  const masterI = ((doc.audio || {}).levels || {}).master_i;
  if (masterI === undefined) throw new Error('no master level stored: Produce again');
  const quiet = pictureOnlySpans(doc.timeline), narration = unitWindows(doc, rules);
  const {levels, words: leveled} = outputLevels(remap, data.audio.seconds, data.audio.words);
  const speech = leveled.filter(([[a, b]]) => !quiet.some(([lo, hi]) => lo <= (a + b) / 2 && (a + b) / 2 < hi));
  const planned = audioWindows(narration, speech.map(([span]) => span), speech, levels,
    listenSpans(doc.timeline, doc.listen || []), reactionSpans(doc.timeline, data.asides || []),
    masterI, narration.length > 0, music, momentSpans(doc.timeline), (doc.metadata.original_audio || {}).scene_under_db, rules);
  const taken = takenIds(doc), out = {};
  for (const [key, prefix] of [['envelope', 'e'], ['ride', 'r']]) {
    const kept = (doc.audio[key] || []).filter(w => !w.auto), claimed = new Set(kept.filter(w => w.of).map(w => w.of));
    out[key] = [...kept,
      ...planned[key].map(([s, e, db, kind]) => ({id: freshId(taken, prefix), start: roundTo(s, 3), end: roundTo(e, 3),
                                                  db: roundTo(db, 2), kind, auto: true}))
        .filter(w => !claimed.has(windowKey(w)))];
  }
  return out;
}
