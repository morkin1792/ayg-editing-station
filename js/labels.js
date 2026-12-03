// What a series part, a reaction and a private screen add to the frame, and
// when: the part labels of a story in parts, the asides' telops at the
// frame's edge, the blurred boxes over private screens. The desktop's
// rules, ported. Pure: no DOM.
import {placed} from './faces.js';
import {hexRgb as rgb} from './paint.js';
import {isHold, round3, roundHalfEven} from './remap.js';
import {LABEL_CARDS} from './sprites.js';

const RECAP_S = 2.5;              // Part 2 opens on the last seconds of Part 1
export const LABEL_TOP = 0.12;                  // a part label's top unless the editor moved it, of the height
export const MIN_S = 1.5;                       // an aside stays up at least this long...
const SHORTEST_S = 0.7;                  // ...and at least this long when its clip ends sooner
const SPOTS = [['left', 0.30], ['right', 0.43]];   // an aside's side and top share, alternating
const MIN_BOX_PX = 16;                   // the smallest blurred box
const BLUR_MOMENTS = [0.02, 0.5, 0.98];   // where in a second a blur's box is placed: near the start, middle, near the end


// The font file a project's part labels are drawn in (`style`: its look):
// the look's label font, else the sticker template's, else the text font,
// else the caption font; null when the look names none of them.
export function labelFont(style) {
  const fonts = style.fonts;
  return fonts.labels || fonts.templates.sticker || fonts.text || fonts.captions || null;
}

// The colours of a part label's first and second line, after its text and
// scale (`style`: the look): stickers ([sticker, letters], the first in the
// look's colour), washi tape ([tape, letters, outline], Part n on tape n,
// the second line on the next, the letters the look's), or a die-cut
// sticker ([colour's name, style]: this part's label pink, the second line
// and the recap's sky, in the look's sticker style).
function lineLooks(style, part) {
  const look = style.series;
  if (look.look === 'cutout') return [['pink', style.text.stickers], ['sky', style.text.stickers]];
  if (look.look === 'tape') {
    const tapes = look.tapes.map(rgb), letters = style.text.letters.map(rgb);
    return [[tapes[(part - 1) % tapes.length], ...letters], [tapes[part % tapes.length], ...letters]];
  }
  const white = [255, 255, 255];
  return [[rgb(look.colour), white], [white, [17, 17, 17]]];
}

// The labels' words: the video language's `words` ([part, profile,
// previously]), each the editor's own where it set one.
export function seriesWords(doc, words) {
  const own = ((doc.metadata.series || {}).labels) || {};
  return [own.part ?? words[0], own.profile ?? words[1], own.previously ?? words[2]];
}

// A part label's letter size on a W x H frame, drawn in `look` (the look's `series.look`).
export const labelSize = (W, H, look) => roundHalfEven(LABEL_CARDS[look][1] * Math.min(W, H) / 1080);

// The part labels of a story in parts as [cards, dims]: a card is
// {lines: [[text, scale, ...colours (lineLooks)]], top (share, null =
// centred), start, end}; `dims` the windows the frame darkens under the
// end card. `style` is the project's look; `words` are the labels in the
// video's language, already merged with the editor's own (`seriesWords`):
// [part, profile, previously]. "PREVIOUSLY" takes the second line's
// colours, never this part's own.
export function labelCards(doc, remap, style, words) {
  const story = ((doc.metadata.series || {}).story) || {};
  if ((story.parts || 1) < 2) return [[], []];
  const [part, profile, previously] = words, n = story.part;
  const top = ((doc.metadata.series || {}).label_top) ?? LABEL_TOP;
  const [first, second] = lineLooks(style, n), before = second;
  const ids = new Map(remap.segments.map((seg, i) => [seg.id, i]));
  const total = remap.outputDuration();
  let cards = [];
  const dims = [];
  let opens;
  if (ids.has('recap')) {
    const [start, end] = remap.segmentOutputRange(ids.get('recap'));
    cards.push({lines: [[previously.toUpperCase(), 1.0, ...before]], top, start, end});
    opens = start > 0 ? [0, Math.min(RECAP_S, start)] : [end, Math.min(total, end + RECAP_S)];
  } else opens = [0, Math.min(RECAP_S, total)];
  cards.push({lines: [[part.replace('{n}', n), 1.0, ...first]], top, start: opens[0], end: opens[1]});
  cards = cards.sort((a, b) => a.start - b.start);
  if (ids.has('endcard')) {
    const [start, end] = remap.segmentOutputRange(ids.get('endcard'));
    cards.push({lines: [[part.replace('{n}', n + 1), 1.6, ...first], [profile, 0.8, ...second]], top: null, start, end});
    dims.push([start, end]);
  }
  return [cards, dims];
}

// When an aside shows: from its first word when the transcript timed it, else from the end of the window it was heard in.
export const shownFrom = aside => aside.timed === 'words' ? aside.start : aside.end;

// The asides' cards in output seconds, one per time the aside's moment
// plays (from when it is heard, for at least MIN_S, within its own clip;
// never in a picture-only clip or a hold). `asides`: the desktop's
// resolved asides (data/asides.json: said, start, end, timed, font, size,
// fill, edge, under), in their order.
export function asideCards(doc, asides, remap) {
  const total = remap.outputDuration(), cards = [];
  for (const aside of asides) {
    const heard = shownFrom(aside);
    doc.timeline.forEach((seg, idx) => {
      if (isHold(seg) || seg.picture_only) return;
      const s0 = Number(seg.source_start), s1 = Number(seg.source_end);
      if (!(aside.start < s1 && aside.end > s0)) return;
      const rate = Number(seg.rate ?? 1), [out, outEnd] = remap.segmentOutputRange(idx);
      const atS = heard < s1 ? Math.max(heard, s0) : Math.max(aside.start, s0, s1 - MIN_S);
      let start = out + (atS - s0) / rate;
      const end = Math.min(outEnd, total, Math.max(out + (Math.min(aside.end, s1) - s0) / rate, start + MIN_S));
      start = Math.min(start, Math.max(out, end - SHORTEST_S));
      cards.push({aside, spot: SPOTS[cards.length % SPOTS.length], start, end});
    });
  }
  return cards;
}

// Each card's top in pixels: its spot's, or, when a card on its side shows
// at the same time and would overlap it, the nearest free height above or
// below, between the frame's top and `ceiling` (pixels, where the captions
// begin). `cards`: [{spot: [side, share], start, end}], `heights` in pixels.
export function stackedTops(cards, heights, frameH, ceiling) {
  const placed = [], tops = [], gap = 0.01 * frameH;
  cards.forEach(({spot: [side, share], start, end}, k) => {
    const h = heights[k], base = share * frameH;
    const busy = placed.filter(p => p.side === side && p.start < end && start < p.end);
    const options = [base];
    for (const step of [1, 2, 3]) for (const sign of [-1, 1]) options.push(base + sign * step * (h + gap));
    const y = options.find(o => 0.05 * frameH <= o && o + h <= ceiling && busy.every(b => o + h <= b.top || o >= b.bottom)) ?? base;
    placed.push({side, start, end, top: y, bottom: y + h});
    tops.push(y);
  });
  return tops;
}

// The output stretches each of the creator's own blurs (`doc.manual_blurs`,
// footage seconds) shows in, wherever that footage plays now:
// [[start, end, k]], k the blur's place in the list. A held frame of the
// blurred seconds (its `freeze_at` inside them or within half a frame of
// their edge) is that screen standing still: covered for its whole stretch.
export function manualSpans(doc, remap) {
  const halfFrame = 0.5 / doc.metadata.fps;
  return (doc.manual_blurs || []).flatMap((blur, k) => {
    const held = remap.segments.flatMap((seg, i) => isHold(seg) && blur.source_start - halfFrame <= Number(seg.freeze_at)
      && Number(seg.freeze_at) <= blur.source_end + halfFrame ? [remap.segmentOutputRange(i)] : []);
    return [...remap.sourceRangeToOutput(blur.source_start, blur.source_end), ...held]
      .sort((a, b) => a[0] - b[0]).map(([a, b]) => [round3(a), round3(b), k]);
  });
}

// The creator's own blurs as the render draws them: per whole output second
// of each stretch, its box (shares of the clip's frame as filmed) where the
// video shows it, through the clip's turn and framing (`frameOf(seg, t)` is
// [window, rect], the framing the faces use): the union of where it sits at
// the start, middle and end of the second (`BLUR_MOMENTS`), so a crop moving
// inside the second never uncovers an edge; a second where it is outside
// the picture is left out. `ref` names the blur (`blur<k>`).
export function manualBlurs(doc, remap, frameOf) {
  const out = [];
  for (const [start, end, k] of manualSpans(doc, remap)) {
    for (let at = start; at < end - 1e-6;) {
      const until = Math.min(end, Math.floor(at + 1e-6) + 1);
      const seen = BLUR_MOMENTS.flatMap(share => {
        const moment = at + (until - at) * share, seg = remap.segmentAt(moment)[1];
        return placed([doc.manual_blurs[k].box], seg, ...frameOf(seg, remap.outputToSource(moment)));
      });
      const union = [Math.min(...seen.map(b => b[0])), Math.min(...seen.map(b => b[1])),
                     Math.max(...seen.map(b => b[2])), Math.max(...seen.map(b => b[3]))];
      if (seen.length) out.push({start: round3(at), end: round3(until), box: union.map(v => Math.round(v * 1e4) / 1e4), what: 'yours', ref: `blur${k}`});
      at = until;
    }
  }
  return out;
}

// The private screens' blurs: one per run of seconds that follow each
// other, a box as big as the run's biggest, moved second by second onto
// that second's box (clear of the faces in it where it can be). Pixels.
// `faces`: per output second, before the push-in.
export function blurPlan(blurs, [width, height], faces) {
  const runs = [];
  for (const blur of [...blurs].sort((a, b) => a.start - b.start)) {
    const last = runs[runs.length - 1];
    if (last && Math.abs(blur.start - last[last.length - 1].end) < 0.01) last.push(blur);
    else runs.push([blur]);
  }
  return runs.map(run => {
    // Rounded outward: the box's edges floor and ceil, and the run's box is a pixel wider than
    // its widest, up to even, so a start on an even pixel still covers every second's box.
    const px = run.map(b => [Math.floor(b.box[0] * width), Math.floor(b.box[1] * height),
                             Math.ceil(b.box[2] * width), Math.ceil(b.box[3] * height)]);
    const w = Math.min(width, evenUp(Math.max(MIN_BOX_PX, ...px.map(([x0, , x1]) => x1 - x0)) + 1));
    const h = Math.min(height, evenUp(Math.max(MIN_BOX_PX, ...px.map(([, y0, , y1]) => y1 - y0)) + 1));
    const spots = run.map((blur, k) => {
      const [x0, y0, x1, y1] = px[k], seen = [];
      for (let second = Math.trunc(blur.start); second < Math.ceil(blur.end); second++)
        if (second < faces.length) for (const [a, b, c, d] of faces[second]) seen.push([a * width, b * height, c * width, d * height]);
      let best = null, bestCover = Infinity;
      for (const cx of spotsOf(x0, x1, w, width)) for (const cy of spotsOf(y0, y1, h, height)) {
        const cover = covered(cx, cy, w, h, seen);
        if (cover < bestCover) { best = [cx, cy]; bestCover = cover; }
      }
      return {start: blur.start, end: blur.end, x: best[0], y: best[1], ref: blur.ref};
    });
    return {start: run[0].start, end: run[run.length - 1].end, w, h, radius: Math.max(2, Math.floor(Math.min(w, h) / 5)), spots};
  });
}

const evenUp = value => value + value % 2;

// Where a box `span` long (even, a pixel wider than lo..hi) may start, on an even pixel, and still
// cover lo..hi inside 0..limit: centred first, then flush with either end.
const spotsOf = (lo, hi, span, limit) => {
  const lowest = Math.max(0, hi - span), highest = Math.min(lo, limit - span);
  return [Math.max(evenUp(lowest), Math.floor(Math.floor((lowest + highest) / 2) / 2) * 2), evenUp(lowest), Math.floor(highest / 2) * 2];
};

const covered = (x, y, w, h, faces) => faces.reduce((sum, [fx0, fy0, fx1, fy1]) =>
  sum + Math.max(0, Math.min(x + w, fx1) - Math.max(x, fx0)) * Math.max(0, Math.min(y + h, fy1) - Math.max(y, fy0)), 0);
