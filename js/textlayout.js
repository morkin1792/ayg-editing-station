// Where an on-screen text's lines go and when its words show: the
// desktop's text layout, ported (wrapping on measured width, balanced
// lines, the block's band, its room clear of the captions and the faces,
// the impact text's word-by-word steps). Every width is measured word by
// word plus the spaces (a die-cut sticker's letter by letter, set apart),
// as the desktop measures them, by `fonts`:
// {advance(font, size, word), ascent(font, size), covers(font, text)}
// (a canvas in the page, the desktop's numbers in the tests). Pure: no DOM.
import {roundHalfEven} from './remap.js';
import {applyKinsoku, joiner, languageCode, tokenize} from './language.js';
import {CLOSE_QUOTES, SPACE, cleanViewerText, trimmed} from './viewertext.js';

const POSITIONS = ['top', 'center', 'bottom'];
const PAD = '\u00a0\u00a0';              // the halo's room on the right of a line
const AVOID_GAP = 0.015;                 // between a moved text and what it keeps clear of, of the height
const PLACE_MARK = '\u{1F4CD}';          // a leading pin marks a place
const BOX_REACH = 0.7 + 2 * 0.12;        // how far a frosted box shows past its letters, of the size
// A die-cut sticker's letters stand this far apart, of their size, so each
// letter's line has room; a space is this many times that wider.
export const CUT_TRACK = 0.06;
const CUT_SPACE = 3;
// The templates whose letters stand apart (of the size).
export const TRACK = {cutout: CUT_TRACK, cutout_tip: CUT_TRACK, cutout_place: CUT_TRACK, cutout_quote: CUT_TRACK};
// How far a template's drawing reaches past its words' lines, of the size
// (a note's paper, tape and lean; a sticker's body, line, edge and icon):
// its lines wrap this far inside the frame.
const REACH = {note: 0.9, cutout: 0.55, cutout_tip: 1.4, cutout_place: 1.3, cutout_quote: 1.25};
const QUOTED = ['quote', 'cutout_quote'];        // the templates that draw their own quote marks
const STICKERS = ['white', 'colour'];     // the die-cut stickers' styles (the look's `stickers`)
const QUOTE_MARK_FONT = 'cutout_quote_mark';     // beside the template fonts: the font of a die-cut quote's mark
// A bare number reads with the word after it (a word character is a letter, digit or underscore).
const NUMBER_TOKEN = /^[^\p{L}\p{N}_\s]*\p{Nd}(?:[\p{Nd}.,:]*\p{Nd})?%?$/u;
const SPACE_CHAR = new RegExp(`^[${SPACE}]$`, 'u');
const isSpace = ch => SPACE_CHAR.test(ch);
const words = text => text.match(new RegExp(`[^${SPACE}]+`, 'gu')) || [];

// The text without the stars around its key words, and those words' character ranges.
function unstar(text) {
  let out = '', pos = 0;
  const ranges = [];
  for (const match of text.matchAll(/\*([^*]+)\*/g)) {
    out += text.slice(pos, match.index).replaceAll('*', '');
    ranges.push([out.length, out.length + match[1].length]);
    out += match[1];
    pos = match.index + match[0].length;
  }
  return [out + text.slice(pos).replaceAll('*', ''), ranges];
}

// The text without the pin that marks it as a place, and whether it had one.
export function unpin(text) {
  const lead = new RegExp(`^[${SPACE}]+`, 'u');
  const stripped = text.replace(lead, '');
  return stripped.startsWith(PLACE_MARK) ? [stripped.slice(PLACE_MARK.length).replace(lead, ''), true] : [text, false];
}

// Where the pen is after `text` as the desktop measures it: word by word
// plus its spaces (`advance(word)`), each word shaped on its own as a
// browser shapes text. With `track` (px, a die-cut sticker's) the letters
// stand that far apart, each measured on its own, a space CUT_SPACE times
// as far again.
export function textAdvance(advance, text, track = 0) {
  if (track) return [...text].reduce((sum, ch) => sum + advance(ch) + (1 + CUT_SPACE * (ch === ' ')) * track, 0);
  const parts = text.split(' ');
  return parts.reduce((sum, word) => sum + advance(word), 0) + (parts.length - 1) * advance(' ');
}

// A line's width: to the end of its last letter, without the `track` px after it.
export const textWidth = (advance, line, track = 0) => textAdvance(advance, line, track) - (line ? track : 0);

// How far `text`'s letters reach above and below the baseline at `px` px:
// [top, foot] in whole pixels, the baseline always inside. From the font's
// own outlines as the job carries them (`metrics`: its `upm`, the units per
// em, and `outlines`, each character's [xMin, yMin, xMax, yMax] in those
// units, y up from the baseline): the desktop's arithmetic on the same
// numbers, never a browser's measure (it differs from the desktop's by a
// pixel on some lines, and a sticker's bands then landed a pixel off).
export function inkRows({upm, outlines}, px, text) {
  let top = 0, foot = 0;
  for (const ch of text) {
    const box = outlines[ch];
    if (box) [top, foot] = [Math.min(top, -Math.ceil(box[3] * px / upm)), Math.max(foot, Math.ceil(-box[1] * px / upm))];
  }
  return [top, foot];
}

// The letter `ch`'s box at `px` px from its pen on the baseline, in whole
// pixels ([left, top, right, bottom]), from the same outlines; null for a
// character with no outline (a space) or not in the font.
export function glyphBox({upm, outlines}, px, ch) {
  const box = outlines[ch];
  return box ? [Math.floor(box[0] * px / upm), -Math.ceil(box[3] * px / upm),
                Math.ceil(box[2] * px / upm), Math.ceil(-box[1] * px / upm)] : null;
}

// Greedy wrap of `locale`'s words (joined with no space in Japanese); a
// line never ends on a bare number when the word it counts starts the next
// one, if the two fit on one line; Japanese lines keep the line rules
// (kinsoku).
function greedyLines(tokens, measure, maxWidth, locale) {
  const lines = [], join = line => trimmed(line.join(joiner(locale)));
  let current = [];
  for (const token of tokens) {
    const candidate = [...current, token];
    if (current.length && measure(join(candidate)) > maxWidth) {
      const last = current[current.length - 1];
      const carried = current.length > 1 && NUMBER_TOKEN.test(last)
        && measure(join([last, token])) <= maxWidth ? [current.pop()] : [];
      lines.push(current);
      current = [...carried, token];
    } else current = candidate;
  }
  if (current.length) lines.push(current);
  const kept = lines.filter(line => line.length);
  return languageCode(locale) === 'ja' ? applyKinsoku(kept, measure, maxWidth) : kept;
}

// As few lines as greedy wrapping makes, evened out: the narrowest width
// that still makes no more lines, found by halving.
function wrapTokenLines(tokens, measure, maxWidth, locale) {
  let lines = greedyLines(tokens, measure, maxWidth, locale);
  if (lines.length > 1) {
    let lo = 0, hi = maxWidth;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (greedyLines(tokens, measure, mid, locale).length <= lines.length) hi = mid; else lo = mid;
    }
    lines = greedyLines(tokens, measure, hi, locale);
  }
  return lines;
}

// The top nearest `top` at which a block `blockH` tall meets none of
// `avoid` ((top, bottom) shares of the height, the first the most
// important: the last are let go first when no place clears them all).
// A block already clear stays; a moved one stays between `topSafe` and
// `lowest` (shares) minus its height.
function clearTop(top, blockH, height, avoid, topSafe, lowest) {
  const gap = Math.trunc(AVOID_GAP * height);
  const bands = avoid.map(([a, b]) => [Math.trunc(a * height), Math.trunc(b * height)]);
  const clear = (place, kept) => kept.every(([a, b]) => place + blockH + gap <= a || place >= b + gap);
  if (clear(top, bands)) return top;
  const highest = Math.max(20, Math.trunc(topSafe * height)), low = lowest * height - blockH;
  const key = p => [p > top ? 1 : 0, Math.abs(p - top)];
  for (let k = bands.length; k > 0; k--) {
    const kept = bands.slice(0, k);
    const places = kept.flatMap(([a, b]) => [a - gap - blockH, b + gap])
      .filter(p => highest <= p && p <= low && clear(p, kept));
    if (places.length)
      return places.reduce((best, p) => {
        const [k1, k2] = key(p), [b1, b2] = key(best);
        return k1 < b1 || (k1 === b1 && k2 < b2) ? p : best;
      });
  }
  return top;
}

// Whether `position` is a place the editor dragged a text to ({x, y}:
// the block's centre across, its top down, shares of the frame).
export const isPlaced = position => !!position && typeof position === 'object';

// The size a text is laid out at, a share of the height: its own, else
// its style's (`look`: the project's text look).
export const textShare = (item, style, look) => Number(item.size || look.sizes[style] || look.sizes.impact);

// The template a text is drawn with, or null for the classic text: the one
// it names ("none": the classic text), else a place's, else its style's.
export function chosenTemplate(style, place, templates, chosen) {
  if (chosen) return chosen === 'none' ? null : chosen;
  return (place ? templates.place : null) || templates[style] || null;
}

// The top of a text block: its band (the look's one band, the text's
// position, else its style's), each side leaving `band_margin` of the free
// height, nudged by `y_offset_lines` of its own line height, then clear of
// `avoid`.
export function blockTop(position, style, blockH, lineH, H, look, avoid = []) {
  // A placed text sits where it was put, inside the frame, never moved for the captions or the faces.
  if (isPlaced(position)) return Math.max(20, Math.min(H - blockH - 20, roundHalfEven(position.y * H)));
  const band = look.band || trimmed(String(position || '')).toLowerCase() || look.positions[style] || 'center';
  const free = Math.max(0, H - blockH);
  let top;
  if (band === 'top') top = Math.max(20, Math.trunc(free * look.band_margin));
  else if (band === 'bottom') top = Math.max(20, Math.trunc(free * (1 - look.band_margin)));
  else top = Math.floor(free / 2);
  const offset = roundHalfEven(Number(look.y_offset_lines || 0) * lineH);
  if (offset) top = Math.max(20, Math.min(Math.max(20, H - blockH - 20), top + offset));
  return avoid.length ? clearTop(top, blockH, H, avoid, look.top_safe, look.bottom_range[1]) : top;
}

// The font a text is drawn in: the first of the template's (or the look's)
// font and the fallbacks that draws all of it, else the one that draws the
// most of it (the earlier wins a tie); what that font lacks is dropped, and
// named in `absent` (a string).
function chooseFont(text, own, look, fonts) {
  const candidates = [own, ...look.fallbacks].filter(Boolean);
  if (!candidates.length) return {font: own, text, absent: ''};
  const lacks = candidates.map(font => new Set([...text].filter(ch => ch !== '*' && !isSpace(ch) && !fonts.covers(font, ch))));
  const cost = lack => [...lack].reduce((sum, ch) => sum + [...text].filter(c => c === ch).length, 0);
  const costs = lacks.map(cost), best = costs.indexOf(Math.min(...costs));
  const absent = [...lacks[best]].sort((a, b) => a.codePointAt(0) - b.codePointAt(0)).join('');
  if (absent) text = words([...text].filter(ch => !lacks[best].has(ch)).join('')).join(' ');
  return {font: candidates[best], text, absent};
}

// A quote template draws its own marks: the typed ones go.
const stripQuotes = text => text.replace(/^["'“”‘’ ]+|["'“”‘’ ]+$/gu, '');

// What an on-screen text shows and when, as the desktop works it out:
// {look, steps, absent} or null when it shows nothing. `absent` names the
// characters its font cannot draw (they are dropped); a text that loses
// every character to them shows nothing and is {look: null, steps: null,
// absent}, so the caller can still name them. `item` carries the
// text, its `language` (the project's `metadata.main_locale`: a Japanese text
// is cut into its words and wraps with no space between them), style, the room to keep clear (`avoid`), the word range of
// `stamps` ([{start, end}]) it spans, and its own look when it has one:
// `size`, `position` (a band or {x, y}), `font` (one of the look's by
// name), `colour` (a classic text's letters, a template's accent),
// `template` ("none": the classic text) and `tilt` (a template's only);
// `look` is the project's text look with its fonts by name (`font`,
// `template_fonts`, `fallbacks`, `files`, `bottom_range`); `frame` is {W, H}.
export function textSteps(item, stamps, displayEnd, look, frame, fonts) {
  const {W, H} = frame;
  let [text, place] = unpin(cleanViewerText(item.text || '', ', '));
  const style = Object.hasOwn(look.positions, item.style) ? item.style : 'impact';
  const position = isPlaced(item.position) || POSITIONS.includes(item.position) ? item.position : look.positions[style];
  const template = chosenTemplate(style, place, look.templates, item.template);
  if (item.font && !look.files.includes(item.font))
    throw new Error(`The text "${text}" names the font ${item.font}, which is not one of this project's look's fonts.`);
  const chosen = chooseFont(text, item.font || (template && look.template_fonts[template]) || look.font, look, fonts);
  const {font, absent} = chosen;
  text = chosen.text;
  if (text.endsWith('.') && text.length >= 2 && CLOSE_QUOTES.has(text[text.length - 2])) text = text.slice(0, -1);
  if (QUOTED.includes(template)) text = stripQuotes(text);
  let starred;
  [text, starred] = unstar(text);
  if (text && text[0] >= 'a' && text[0] <= 'z') text = text[0].toUpperCase() + text.slice(1);
  const avoid = item.avoid || [];
  let si = item.start_word_index ?? 0, ei = item.end_word_index ?? si + 3;
  si = Math.min(si, stamps.length - 1);
  ei = Math.min(ei, stamps.length);
  if (!text && absent) return {look: null, steps: null, absent};
  if (!text || si < 0 || ei <= si) return null;

  const share = textShare(item, style, look);
  const size = Math.max(1, roundHalfEven(share * H));
  const lineH = Math.trunc(size * look.line_spacing);
  const haloW = Math.max(1, Math.trunc(size * look.halo.width));
  const innerW = Math.max(0, Math.trunc(size * look.stroke.width));
  const advance = word => fonts.advance(font, size, word);
  // A die-cut sticker's letters stand apart: its lines are that much wider.
  const track = (TRACK[template] || 0) * size;
  if (track && !STICKERS.includes(look.stickers))
    throw new Error(`The text "${text}" is a die-cut sticker (${template}), and this project's look names no style for them.`);
  const measure = (line, padded = false) => roundHalfEven(textWidth(advance, line, track) + (padded ? advance(PAD) : 0));
  let edge = Math.max(haloW, Math.trunc(W * look.side_margin));
  const boxed = !!look.box.colour && !template && (style !== 'impact' || !!item.boxed);
  if (boxed) edge = Math.max(edge, haloW + Math.ceil(BOX_REACH * size));
  if (Object.hasOwn(REACH, template)) edge = Math.max(edge, haloW + Math.ceil(REACH[template] * size));
  // A line wider than the safe width (one long word: it cannot wrap) keeps
  // inside the frame by its halo instead, from the left when even that
  // cannot fit.
  const centredX = line => {
    const padded = measure(line, true), margin = padded > W - 2 * edge ? haloW : edge;
    const centre = isPlaced(position) ? roundHalfEven(position.x * W - measure(line) / 2) : Math.floor((W - measure(line)) / 2);
    return Math.max(margin, Math.min(W - padded - margin, centre));
  };
  const startTime = stamps[si].start, endTime = stamps[ei - 1].end;
  const holdEnd = displayEnd == null ? endTime + look.hold_s : Number(displayEnd);
  if (holdEnd <= startTime) return null;
  const lineWidth = candidate => [...candidate].length > look.max_line_chars ? Infinity : measure(candidate, true);
  const locale = item.language, join = line => trimmed(line.join(joiner(locale)));
  const tokens = tokenize(text, locale);
  const spans = [];
  for (let at = 0, i = 0; i < tokens.length; i++) {
    at = text.indexOf(tokens[i], at);
    spans.push([at, at += tokens[i].length]);
  }
  const keys = spans.map(([a, b], i) => starred.some(([s, e]) => a < e && b > s) ? i : -1).filter(i => i >= 0);
  const ascent = Math.max(1, fonts.ascent(font, size));
  const tokenLines = wrapTokenLines(tokens, lineWidth, Math.max(1, W - 2 * edge), locale);
  // A text's own colour: a classic text's letters, a template's accent; only a template turns.
  // `share`: the size it is laid out at, a share of the height.
  const out = {style, font, size, share, lineH, ascent, haloW, innerW, template, keys, place, placed: isPlaced(position),
               boxed, joiner: joiner(locale), tokenLines, colour: item.colour || look.colour,
               accent: template && item.colour ? item.colour : null, tilt: template ? Number(item.tilt || 0) : 0,
               halo: look.halo, strokeColour: look.stroke.colour,
               glowColour: look.glow_colour, box: look.box,
               // a note's paper, tape, highlighter and letters
               paper: look.paper, tapes: look.note.tapes, highlighter: look.note.highlighter, letters: look.letters,
               // a die-cut sticker's style, its letters' spacing (px) and its quote mark's font
               stickers: look.stickers ?? null, track, markFont: look.template_fonts[QUOTE_MARK_FONT] || font};
  const lines = tokenLines.map(join);
  const top = blockTop(position, style, lineH * lines.length, lineH, H, look, avoid);
  const baselines = count => Array.from({length: count}, (_, i) => top + i * lineH + ascent);
  // Every line's x, the words not yet shown too: a text cut short by the next one never shows them all.
  const lineX = out.xs = lines.map(centredX);
  if (style !== 'impact')
    return {look: out, absent, steps: [{lines, xs: lineX, ys: baselines(lines.length), top,
                                        start: startTime, end: holdEnd, shown: tokens.length,
                                        fade: style === 'quote' ? 0.3 : 0.25}]};
  const times = stamps.slice(si, ei);
  while (times.length < tokens.length)
    times.push(times.length ? times[times.length - 1] : {start: startTime, end: endTime});
  const steps = [];
  tokens.forEach((_, step) => {
    const start = times[step].start;
    const end = Math.min(step < tokens.length - 1 ? times[step + 1].start : holdEnd, holdEnd);
    if (end <= start) return;
    const shownLines = [];
    let left = step + 1;
    for (const line of tokenLines) {
      if (left > 0) shownLines.push(join(line.slice(0, left)));
      left -= line.length;
    }
    steps.push({lines: shownLines, xs: lineX.slice(0, shownLines.length), ys: baselines(shownLines.length), top,
                start, end, shown: step + 1, fade: step === 0 ? look.reveal_s : 0});
  });
  return {look: out, absent, steps};
}

// The project's text look with its fonts by file name, as the desktop's
// text look has them by path: the template fonts, the fallbacks a text
// its font cannot draw whole is drawn in (the reaction fonts, then the
// caption font), and `files`, every font of the look (once each, in order).
export function textLook(style) {
  const fonts = style.fonts;
  return {...style.text, font: fonts.text, template_fonts: fonts.templates,
          fallbacks: [...fonts.asides, fonts.captions].filter(Boolean),
          files: [...new Set([fonts.captions, fonts.text, fonts.labels, ...Object.values(fonts.templates), ...fonts.asides])].filter(Boolean),
          bottom_range: style.captions.bottom_range};
}
