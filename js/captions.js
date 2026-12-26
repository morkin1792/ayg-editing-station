// Which caption is on screen, and which of its words is being said, by the
// rules the desktop burns captions with, on the cues it exported
// (data/cues.json, output seconds). A cue never outlives the next one's
// start nor its `until`, unless the cues start together (then they stack).
// With the "pop" animation a cue with words and an original row pops its
// words and holds the last one; any other cue (and every cue under "none")
// is static and leaves at its end, or with its scene's picture (`scene_end`)
// when it runs that far. The burn goes through a subtitle file:
// its times are whole centiseconds (`fileMs`), and each frame is drawn at
// its start in whole milliseconds (`burnMs`).
// The module also places the caption block: the band it fills and the one
// height it sits at, clear of the faces.

import {covers} from './faces.js';
import {isHold, pictureEdge, round3, roundHalfEven} from './remap.js';
import {ANIMATIONS} from './rules.js';
import {NEVER_ENDS_A_LINE, NEVER_STARTS_A_LINE} from './language.js';
import {isCjk} from './viewertext.js';

const LAST_WORD_HOLD_S = 0.4;
const SHORTEST_WORD_S = 0.02;            // a popped word's window the desktop writes no line for

// The millisecond the desktop's burn draws output frame j at: the frame's
// start worked out in floating point and cut down to a whole millisecond
// (frame 111 at 30 fps is drawn at 3699 ms, not 3700).
export const burnMs = (j, fps) => Math.trunc(j * (1 / fps) * 1000);

// Output second s as the subtitle file holds it, in milliseconds: whole
// centiseconds, rounded on the number's exact value with a tie to the even
// one; a time before 0 is 0. A double is exactly halfway only at an odd
// multiple of 1/8 s, where `toFixed` (exact otherwise) rounds up.
export function fileMs(s) {
  s = Math.max(0, s);
  const cs = Math.round(Number(s.toFixed(2)) * 100);
  return 10 * (Number.isInteger(s * 8) && (s * 8) % 2 === 1 && cs % 2 ? cs - 1 : cs);
}

// The caption the desktop's burn shows at millisecond `ms` (`burnMs` of the
// frame) and the word being said in it, or null. Each cue is the file's
// lines: one for a static cue, one per word for a popped one (the word's
// window, the last held LAST_WORD_HOLD_S), each from its start up to, not
// at, its end.
// `animation` is the look's, or a function giving each cue's own (the
// footage's speech may have its look: `lookOf`).
export function cueAt(cues, ms, animation) {
  const known = mode => {
    if (!ANIMATIONS.includes(mode))
      throw new Error(`The caption animation ${JSON.stringify(mode)} is not one of ${ANIMATIONS.join(', ')}.`);
    return mode;
  };
  const of = typeof animation === 'function' ? animation : (mode => () => mode)(known(animation));
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i], mode = known(of(cue));
    let limit = i + 1 < cues.length ? cues[i + 1].start : null;
    if (cue.until != null) limit = limit === null ? cue.until : Math.min(limit, cue.until);
    if (limit !== null && limit <= cue.start) limit = null;
    const pops = mode === 'pop' && cue.words && cue.words.length && cue.rows.some(row => row.original);
    const lines = pops
      ? cue.words.map((word, k) => [word.start, k + 1 < cue.words.length ? cue.words[k + 1].start : word.end + LAST_WORD_HOLD_S, k])
      : [[cue.start, cue.scene_end ?? cue.end, -1]];
    for (const [start, end, wordIndex] of lines) {
      const until = limit === null ? end : Math.min(end, limit);
      if (pops && until - start < SHORTEST_WORD_S) continue;
      if (fileMs(start) <= ms && ms < fileMs(until)) return {cue, wordIndex};
    }
  }
  return null;
}

// The look the footage's own speech is drawn in (the desktop's
// `speech_look`): the caption look with the channel's values for that voice
// in place of its own. Its alone: `shadow`, a drop shadow in pixels;
// `bottom_size`, the size of the lines under the top one (null: the top
// line's); `bars`, the black bands ([top, bottom] shares of the height)
// that stay over the picture while a scene plays (`sceneSpans`).
export const speechLook = captions => ({shadow: 0, bottom_size: null, bars: null, ...captions, ...(captions.speech || {})});
// A look's bars come in and go out over this long (the desktop's `BARS_FADE_S`).
export const BARS_FADE_S = 0.2;
// The scenes ([start, end, fades in, fades out] output seconds, the
// desktop's `scene_spans`): each clip of the cut that is heard (not kept for
// its picture, not a held frame) and shows a cue of the footage's own
// speech, clips that follow one another as one. An edge that is a cut takes
// the bars with it, a jump in the footage or a shot change of its own
// (`cuts`, collection seconds); only where the picture plays on do they
// fade. Each edge as the subtitle file needs it (`pictureEdge`). `remap` is
// the timeline's TimeRemap.
const flows = (a, b, cuts) => !isHold(a) && !isHold(b) && Math.abs(Number(a.source_end) - Number(b.source_start)) < 0.05
  && cuts.every(t => Math.abs(t - Number(b.source_start)) >= 0.05);
export function sceneSpans(doc, remap, cues, cuts, fps) {
  const spans = [], timeline = doc.timeline;
  timeline.forEach((seg, i) => {
    if (isHold(seg) || seg.picture_only) return;
    const [lo, hi] = remap.segmentOutputRange(i);
    if (!cues.some(c => c.style === 'Creator' && onScreen(doc, c) && lo <= (c.start + c.end) / 2 && (c.start + c.end) / 2 < hi)) return;
    const fadeIn = i > 0 && flows(timeline[i - 1], seg, cuts), fadeOut = i + 1 < timeline.length && flows(seg, timeline[i + 1], cuts);
    const last = spans[spans.length - 1];
    if (last && Math.abs(last[1] - lo) < 1e-6) { last[1] = hi; last[3] = fadeOut; }
    else spans.push([lo, hi, fadeIn, fadeOut]);
  });
  return spans.map(([lo, hi, ...fades]) => [pictureEdge(lo, fps), pictureEdge(hi, fps), ...fades]);
}
// How many caption lines the block keeps room for (the desktop's rule): the
// project's, less the line of what is heard when no cue shows one.
export function lineSlots(lines, cues) {
  const heard = lines.indexOf('heard');
  return lines.length - (heard >= 0 && !cues.some(c => c.rows.some(row => row.position === heard)));
}
// The look a cue is drawn in: the speech's for the footage's words.
export const lookOf = (captions, cue) => cue.style === 'Creator' ? speechLook(captions) : captions;
// Whether the picture shows a cue (the desktop's `on_screen`): every cue,
// but the narrator's when its captions ship only as a file.
export const onScreen = (doc, cue) => cue.style !== 'Narrator' || doc.metadata.narrator_captions !== 'file';
// Whether a cue sits at its look's own height, not the one searched for
// the video (the desktop leaves it out of that search).
export const ownHeight = (captions, cue) => cue.style === 'Creator' && (captions.speech || {}).bottom != null;

// A look's colour as #rrggbb: the desktop's colour names, or the hex it is.
const NAMED = {white: '#ffffff', black: '#000000', yellow: '#ffff00', cyan: '#00ffff'};
export const hexColour = colour => NAMED[String(colour).toLowerCase()] || String(colour).toLowerCase();

// A row keeps its position's colours whatever it shows, the look's own for
// that line (the project's caption profile): its letters, the word being
// said and the outline.
export function rowColours(position, captions) {
  const side = position ? 'bottom' : 'top';
  return {fill: captions[`${side}_colour`], pop: captions[`${side}_pop`], outline: captions[`${side}_outline`]};
}

// Kinsoku, the desktop's Japanese line rules: what never opens a line, and
// what never closes one. The subtitle renderer breaks by the Unicode rules,
// which also never open a line with a small kana or 々.
const NEVER_STARTS = new Set([...NEVER_STARTS_A_LINE, ...'ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ々']);
const GRAPHEMES = new Intl.Segmenter('ja', {granularity: 'grapheme'});

// A caption row's words (as shown; `spaced[i]`: whether a space comes before
// word i) cut where the desktop's subtitle renderer may break a line:
// [[{text, word, space}]], each unit its pieces, each piece with the index of
// the word it is part of and whether a space comes before it. A spaced
// language breaks at its spaces; Japanese and Chinese, which have none,
// between any two characters (each its own piece), but never before a
// closing mark nor after an opening one.
export function breakUnits(words, spaced) {
  const pieces = [];
  words.forEach((text, word) => {
    let space = word > 0 && spaced[word], run = '';
    const add = piece => { pieces.push({text: piece, word, space}); space = false; };
    for (const {segment} of GRAPHEMES.segment(text)) {
      if (!isCjk(segment)) { run += segment; continue; }
      if (run) add(run);
      add(segment);
      run = '';
    }
    if (run) add(run);
  });
  const units = [];
  pieces.forEach((piece, i) => {
    const before = i && [...pieces[i - 1].text].pop(), first = [...piece.text][0];
    const breaks = i && (piece.space || isCjk(before) || isCjk(first)) && !NEVER_STARTS.has(first) && !NEVER_ENDS_A_LINE.has(before);
    if (!i || breaks) units.push([piece]);
    else units[units.length - 1].push(piece);
  });
  return units;
}

// A row's units (`breakUnits`) in lines as the desktop's subtitle renderer
// wraps them ("smart" wrapping): each line filled with as many units as fit
// in `maxWidth`, then, while it evens two neighbouring lines, the upper
// line's last unit moved down. `widths` are the units' widths, `gaps` the
// space before each (none at a line's start); [[from, to]] unit ranges, top
// first. A unit wider than `maxWidth` stands alone on its line.
export function wrapRow(widths, gaps, maxWidth) {
  const width = (a, b) => widths.slice(a, b).reduce((sum, w) => sum + w, 0) + gaps.slice(a + 1, b).reduce((sum, g) => sum + g, 0);
  const starts = [0];
  for (let i = 1; i < widths.length; i++)
    if (width(starts.at(-1), i + 1) > maxWidth) starts.push(i);
  const end = k => k < starts.length ? starts[k] : widths.length;
  for (let moved = true; moved;) {
    moved = false;
    for (let k = 1; k < starts.length; k++) {
      const a = starts[k - 1], b = starts[k], c = end(k + 1);
      if (b - a > 1 && Math.abs(width(a, b - 1) - width(b - 1, c)) < Math.abs(width(a, b) - width(b, c))) {
        starts[k] = b - 1;
        moved = true;
      }
    }
  }
  return starts.map((from, k) => [from, end(k + 1)]);
}

const ROW_H = 1.25;                      // one caption row, in font sizes
const STEP = 0.01;                       // the heights tried for the block, of the frame height
const WRAP_ROWS = 1;                     // a wrapped line grows the block upward: one row more

// [top, bottom] of a caption block of `lines` lines in a font of `size`
// pixels, as shares of a frame `H` pixels tall.
export function captionBand(bottom, lines, size, H) {
  const rows = lines ? lines + WRAP_ROWS : 0;
  return [bottom - rows * size * ROW_H / H, bottom];
}

// The one height the caption block sits at (its bottom, a share of the
// height), as the desktop picks it: the one inside the look's
// `bottom_range` that covers a face for the fewest seconds a cue shows,
// the usual height on a tie. `faces` per output second (after the push-in).
export function captionBottom(cues, faces, look, rows, H) {
  const usual = look.bottom;
  if (!rows) return usual;
  const shown = faces.filter((_, second) => cues.some(c => c.start <= second + 0.5 && second + 0.5 < c.end));
  if (!shown.some(boxes => boxes.length)) return usual;
  const [lo, hi] = look.bottom_range;
  const heights = [usual];
  for (let i = 0; i <= roundHalfEven((hi - lo) / STEP); i++) heights.push(round3(lo + i * STEP));
  const score = bottom => shown.filter(boxes => covers(captionBand(bottom, rows, look.size, H), boxes)).length;
  let best = heights[0], bestKey = [score(best), 0];
  for (const bottom of heights.slice(1)) {
    const key = [score(bottom), Math.abs(bottom - usual)];
    if (key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) { best = bottom; bestKey = key; }
  }
  return best;
}
