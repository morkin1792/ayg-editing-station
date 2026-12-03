// Which caption is on screen, and which of its words is being said, by the
// rules the desktop burns captions with, on the cues it exported
// (data/cues.json, output seconds). A cue never outlives the next one's
// start nor its `until`, unless the cues start together (then they stack).
// With the "pop" animation a cue with words and an original row pops its
// words and holds the last one; any other cue (and every cue under "none")
// is static and leaves at its end. The burn goes through a subtitle file:
// its times are whole centiseconds (`fileMs`), and each frame is drawn at
// its start in whole milliseconds (`burnMs`).
// The module also places the caption block: the band it fills and the one
// height it sits at, clear of the faces.

import {covers} from './faces.js';
import {round3, roundHalfEven} from './remap.js';
import {ANIMATIONS} from './rules.js';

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
export function cueAt(cues, ms, animation) {
  if (!ANIMATIONS.includes(animation))
    throw new Error(`The caption animation ${JSON.stringify(animation)} is not one of ${ANIMATIONS.join(', ')}.`);
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    let limit = i + 1 < cues.length ? cues[i + 1].start : null;
    if (cue.until != null) limit = limit === null ? cue.until : Math.min(limit, cue.until);
    if (limit !== null && limit <= cue.start) limit = null;
    const pops = animation === 'pop' && cue.words && cue.words.length && cue.rows.some(row => row.original);
    const lines = pops
      ? cue.words.map((word, k) => [word.start, k + 1 < cue.words.length ? cue.words[k + 1].start : word.end + LAST_WORD_HOLD_S, k])
      : [[cue.start, cue.end, -1]];
    for (const [start, end, wordIndex] of lines) {
      const until = limit === null ? end : Math.min(end, limit);
      if (pops && until - start < SHORTEST_WORD_S) continue;
      if (fileMs(start) <= ms && ms < fileMs(until)) return {cue, wordIndex};
    }
  }
  return null;
}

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

// A row's words in lines as the desktop's subtitle renderer wraps them
// ("smart" wrapping): each line filled with as many words as fit in
// `maxWidth`, then, while it evens two neighbouring lines, the upper
// line's last word moved down. `widths` are the words' widths, `gap` a
// space's; [[from, to]] word ranges, top first. A word wider than
// `maxWidth` stands alone on its line.
export function wrapRow(widths, gap, maxWidth) {
  const width = (a, b) => widths.slice(a, b).reduce((sum, w) => sum + w, 0) + gap * Math.max(0, b - a - 1);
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
