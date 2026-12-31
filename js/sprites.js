// The on-screen texts, part labels, reactions, marks and private screens'
// blurs drawn as the desktop draws them. A text is drawn frame by frame on
// the band of the frame it covers. The templates: a sticker (each line on a
// white rounded box that grows with its words, near-black letters, the key
// words pink; it pops in with a slight tilt), a quote (the sticker between
// big pink quote marks), a tip (the sticker with a pink "i" badge before
// its first line), a chip (a dark pill sliding down into place, a map pin
// before a place) and a note (the words on a sheet of paper held by washi
// tape, popping in, the key words under a highlighter) and four die-cut
// stickers (one shape cut around the words, a dark line and a white edge,
// every letter in its own dark line: a title popping in word by word, a tip
// behind a round "i" popping in with a wiggle, a place behind a map pin
// sliding down, a quote under a big quote mark stamped on). A text's own colour
// is its template's marks instead (the key words, quote marks, badge, pin
// and highlighter), and a tilted template
// turns clockwise about its text's centre. A style no template draws is
// the classic text: outlined
// letters over an optional glow and frosted box, an impact text arriving
// word by word. A part label is a card of stacked stickers, strips of
// washi tape or one die-cut sticker; a reaction is a tilted telop with its
// translation tucked under it. Every number is the desktop's. Shapes the desktop draws on whole
// pixels, both end pixels included, are drawn here over the same pixels;
// its blurs are Gaussians of the same sigma.
import {clamp01 as clamp} from './geometry.js';
import {STILL_FPS, cssColour, fadeAt, fontFamily, fontString, hexRgb, inRuns, rgb} from './paint.js';
import {round3, roundHalfEven} from './remap.js';
import {CUT_TRACK, TRACK, glyphBox, inkRows, textAdvance, textWidth} from './textlayout.js';

const FADE_OUT_S = 0.2;                // every template fades out over its last this many seconds
const STICKER_BOX = '#ffffff', STICKER_INK = '#111111', STICKER_KEY = '#ff2d78';
const CHIP_FILL = `rgba(14, 14, 18, ${200 / 255})`, CHIP_PIN = '#ff466e', CHIP_INK = '#ffffff';

// The job's fonts as the texts measure them: `advance` (a word's advance
// width as this browser shapes it, at `${size}px`), `ascent` and `agBox`
// (the desktop's ascent, and the ink top and bottom of "Ag" from the
// baseline, as the job carries them per size), `inkRows` and `glyphBox` (a
// text's rows from the baseline and a letter's box from its pen, in whole
// pixels, by the font's own outlines as the job carries them: the desktop's
// arithmetic, not this browser's measure), `covers` (whether the font
// draws every character of a text, by its character map) and `family`.
export function fontsOf(job) {
  const ctx = new OffscreenCanvas(1, 1).getContext('2d'), widths = new Map();
  const sizes = (font, size) => {
    const found = job.font_metrics[font].sizes[size];
    if (!found) throw new Error(`The job carries no measurements of the font ${font} at ${size} px.`);
    return found;
  };
  return {
    family: fontFamily,
    advance(font, size, word) {
      const key = `${font}|${size}|${word}`;
      if (!widths.has(key)) {
        ctx.font = fontString(font, size);
        widths.set(key, ctx.measureText(word).width);
      }
      return widths.get(key);
    },
    ascent: (font, size) => sizes(font, size)[0],
    agBox: (font, size) => sizes(font, size).slice(1),
    inkRows: (font, size, text) => inkRows(job.font_metrics[font], size, text),
    glyphBox: (font, size, ch) => glyphBox(job.font_metrics[font], size, ch),
    covers: (font, text) => [...text].every(ch => inRuns(job.font_metrics[font].cmap, ch.codePointAt(0))),
  };
}

// Lets go of the drawings a text keeps (its bands, its sprites) once it is
// off screen; they are made again if it shows again.
export function forget(plan) {
  classics.delete(plan);
  if (scenes.has(plan)) scenes.get(plan).cache = {};
}

// One on-screen text at t seconds into it, drawn on `ctx` (through any
// scale it carries): its template's frame, or the classic text. A
// template's frame is drawn on the band of the frame its text covers and
// fades out over its last 0.2 s. Once the text has settled (every word in,
// every animation done) its band never changes until the fade: drawn once,
// then reused. While it moves, each frame is drawn straight onto `ctx`,
// inside the band (at the preview's size, not the video's); one that fades
// while it still moves is drawn on a band kept for it, faded whole.
export function textLayer(ctx, plan, t, frame, fonts) {
  if (!plan.look.template) return classicText(ctx, plan, t, fonts, frame);
  const template = TEMPLATES[plan.look.template];
  if (!template) throw new Error('This page draws no template frame of a text without a template.');
  const scene = sceneOf(plan, frame, fonts), [draw, settles] = template, settled = t >= settles(scene);
  const alpha = Math.min(1, (scene.span - t) / FADE_OUT_S);
  if (alpha <= 0) return;
  ctx.save();
  if (plan.look.tilt) {
    // Clockwise about the text's own centre (across, the middle of its
    // lines; down, of its block on the band), which stays put, as the
    // desktop turns its clip.
    const [px, py] = [spanCentre(scene), scene.top + plan.look.lineH * plan.look.tokenLines.length / 2];
    ctx.translate(px, scene.y0 + py);
    ctx.rotate(plan.look.tilt * Math.PI / 180);
    ctx.translate(-px, -py);
  } else ctx.translate(0, scene.y0);
  if (settled || alpha < 1) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(templateBand(scene, draw, t, settled), 0, 0);
  } else {
    ctx.beginPath();
    ctx.rect(0, 0, scene.W, scene.h);
    ctx.clip();
    draw(ctx, scene, t);
  }
  ctx.restore();
}

// A template's band at t: the settled one, made once; else drawn on one
// canvas kept for the text.
function templateBand(scene, draw, t, settled) {
  let band = settled ? scene.cache.settled : null;
  if (!band) {
    band = settled ? new OffscreenCanvas(scene.W, scene.h)
      : scene.cache.moving || (scene.cache.moving = new OffscreenCanvas(scene.W, scene.h));
    const ctx = band.getContext('2d');
    ctx.clearRect(0, 0, band.width, band.height);
    draw(ctx, scene, t);
    if (settled) scene.cache.settled = band;
  }
  return band;
}

// Each template: how it draws a frame, and from when on its frames are all
// alike (seconds into the text).
const stickerSettles = scene => Math.max(0.32, Math.max(...scene.reveal) + 0.12);
const TEMPLATES = {
  sticker: [(ctx, scene, t) => sticker(ctx, scene, t, null), stickerSettles],
  quote: [(ctx, scene, t) => sticker(ctx, scene, t, 'quote'), stickerSettles],
  tip: [(ctx, scene, t) => sticker(ctx, scene, t, 'tip'), stickerSettles],
  chip: [chip, () => 0.35],
  note: [note, () => 0.32],
  cutout: [cutout, stickerSettles],
  cutout_tip: [cutoutTip, () => 1.25],       // its shake has died out
  cutout_place: [cutoutPlace, () => 0.35],
  cutout_quote: [cutoutQuote, () => 0.38],
};
// The lines past its block a template's band covers: 0.9, or more for a
// die-cut sticker (a stamped or wiggling one is bigger or turned as it arrives).
const BAND_PAD = 1.6;

// What a text's frames are drawn from, made once per plan (a plan is laid
// out for one frame size): its look, the block's top on the band, each
// line's x, when each word is first shown (from the first step), how long
// it shows, how wide a text is and where the pen is after it (the look's
// letters set apart or not), and what a template keeps between frames.
const scenes = new WeakMap();
function sceneOf(plan, frame, fonts) {
  if (!scenes.has(plan)) {
    const {look, steps} = plan, last = steps[steps.length - 1], first = steps[0].start;
    const pad = Math.trunc(look.lineH * (Object.hasOwn(TRACK, look.template) ? BAND_PAD : 0.9)), top = last.top;
    const y0 = Math.max(0, Math.trunc(top - pad));
    const y1 = Math.min(frame.H, Math.trunc(top + look.lineH * look.tokenLines.length + pad));
    const reveal = look.tokenLines.flat().map((_, i) => (steps.find(s => s.shown > i) || {start: last.end}).start - first);
    const advance = word => fonts.advance(look.font, look.size, word);
    scenes.set(plan, {look, fonts, W: frame.W, h: y1 - y0, y0, top: top - y0, xs: look.xs, reveal,
                      span: last.end - first, width: text => textWidth(advance, text, look.track),
                      advance: text => textAdvance(advance, text, look.track), cache: {}});
  }
  return scenes.get(plan);
}

// Where a text's lines lie across (as they show once all are in): [left, right].
function lineSpan(scene) {
  const lines = scene.look.tokenLines.map(tokens => tokens.join(scene.look.joiner));
  return [Math.min(...scene.xs), Math.max(...lines.map((line, i) => scene.xs[i] + scene.width(line)))];
}

// The middle across of a text's lines: where they are centred.
const spanCentre = scene => lineSpan(scene).reduce((a, b) => a + b) / 2;

// The box a text's lines cover once all are in, on the frame
// [x0, y0, x1, y1]; its middle is where a tilted text turns.
export function linesBox(plan, frame, fonts) {
  const scene = sceneOf(plan, frame, fonts), [x0, x1] = lineSpan(scene), top = scene.y0 + scene.top;
  return [x0, top, x1, top + scene.look.lineH * scene.look.tokenLines.length];
}

// Each token on the band, in reading order: [token, line, x, baseline].
function placedWords(scene) {
  const {look} = scene, out = [];
  look.tokenLines.forEach((tokens, li) => {
    const base = scene.top + li * look.lineH + look.ascent;
    tokens.forEach((token, j) =>
      out.push([token, li, scene.xs[li] + scene.advance(tokens.slice(0, j).join(look.joiner) + (j ? look.joiner : '')), base]));
  });
  return out;
}

// Each line of a text whose words arrive one by one, at t: [x, baseline,
// its tokens, its full width, its width so far (null while none of its
// words is shown)]. A line grows to each next word over 0.12 s.
function growingLines(scene, t) {
  const {look} = scene;
  let first = 0;
  return look.tokenLines.map((tokens, li) => {
    const reveal = scene.reveal.slice(first, first += tokens.length), shown = reveal.filter(r => r <= t).length;
    const width = n => scene.width(tokens.slice(0, n).join(look.joiner)), was = width(shown - 1);
    return [scene.xs[li], scene.top + li * look.lineH + look.ascent, tokens, width(tokens.length),
            shown ? was + (width(shown) - was) * outCubic((t - reveal[shown - 1]) / 0.12) : null];
  });
}

const outCubic = x => 1 - (1 - clamp(x)) ** 3;                   // eases out
const outBack = (x, s = 2.2) => { x = clamp(x) - 1; return 1 + (s + 1) * x ** 3 + s * x ** 2; };   // eases out past 1 and back

// `text` in `font` at `size` px, its pen at x on the baseline `base`.
function write(ctx, font, size, text, x, base, colour) {
  ctx.font = fontString(font, size);
  ctx.fillStyle = colour;
  ctx.fillText(text, x, base);
}

// `text` (the context's font) with its pen at x on the baseline y, over an
// outline `width` px wide past its letters' edges in `outline` (a stroke
// twice as wide, round at the corners, under the letters) at `opacity`
// times the context's own: how the desktop outlines letters.
export function outlined(ctx, text, x, y, fill, width, outline, opacity = 1) {
  const alpha = ctx.globalAlpha;
  if (width > 0) {
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2 * width;
    ctx.strokeStyle = outline;
    ctx.globalAlpha = alpha * opacity;
    ctx.strokeText(text, x, y);
    ctx.globalAlpha = alpha;
  }
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

// A text's box from its pen on the baseline (the context's font), in whole
// pixels, as the desktop measures one: from the pen (or the ink, reaching
// further left) to its advance (or the ink, reaching further right), from
// the ink's top to its bottom, the baseline always inside.
function wordBox(ctx, word) {
  const m = ctx.measureText(word);
  return [Math.min(0, Math.floor(-m.actualBoundingBoxLeft)), -Math.max(0, Math.ceil(m.actualBoundingBoxAscent)),
          Math.max(Math.round(m.width), Math.ceil(m.actualBoundingBoxRight)), Math.max(0, Math.ceil(m.actualBoundingBoxDescent))];
}

// A rounded box over the whole pixels from (x0, y0) to (x1, y1), its corner
// circles `radius` round at most and never wider than the box.
function roundedBox(ctx, x0, y0, x1, y1, radius) {
  const d = Math.min(x1 - x0, y1 - y0, radius * 2);
  [x0, y0, x1, y1] = [x0, y0, x1, y1].map(roundHalfEven);
  ctx.beginPath();
  ctx.roundRect(x0, y0, x1 - x0 + 1, y1 - y0 + 1, d > 0 ? (d + 1) / 2 : 0);
  ctx.fill();
}

// An ellipse over the whole pixels of its box (its corners cut to whole
// pixels), filled, with an outline `width` px wide inside the box.
function ellipse(ctx, box, fill, outline = null, width = 0) {
  const [x0, y0, x1, y1] = box.map(Math.trunc), rx = (x1 - x0 + 1) / 2, ry = (y1 - y0 + 1) / 2;
  const path = inset => { ctx.beginPath(); ctx.ellipse(x0 + rx, y0 + ry, rx - inset, ry - inset, 0, 0, 2 * Math.PI); };
  ctx.fillStyle = fill;
  path(0);
  ctx.fill();
  if (!outline) return;
  ctx.strokeStyle = outline;
  ctx.lineWidth = width;
  path(width / 2);
  ctx.stroke();
}

// A canvas of w x h kept in `kept` as `name`, cleared: made the first
// time (or when the size changes), then drawn on again frame after frame.
function blank(kept, name, w, h) {
  const canvas = kept[name];
  if (!canvas || canvas.width !== w || canvas.height !== h) return kept[name] = new OffscreenCanvas(w, h);
  canvas.getContext('2d').clearRect(0, 0, w, h);
  return canvas;
}

// `im` over a soft black shadow of itself (its outline blurred by `blur`,
// at `opacity`, `dy` lower), on a canvas grown by three blurs each side.
// Returns [canvas, how much it grew].
function shadowed(im, blur, opacity, dy) {
  const pad = Math.trunc(blur * 3), out = new OffscreenCanvas(im.width + 2 * pad, im.height + 2 * pad);
  const ctx = out.getContext('2d');
  ctx.filter = `brightness(0) blur(${blur}px)`;
  ctx.globalAlpha = opacity;
  ctx.drawImage(im, pad, pad + dy);
  ctx.filter = 'none';
  ctx.globalAlpha = 1;
  ctx.drawImage(im, pad, pad);
  return [out, pad];
}

// A sticker (or a label's card) over its shadow: blurred 0.15 sizes, 0.45
// opaque, 0.06 sizes lower.
const STICKER_SHADOW = size => [0.15 * size, 0.45, roundHalfEven(0.06 * size)];
const stickerShadow = (im, size) => shadowed(im, ...STICKER_SHADOW(size))[0];

// `shadowed`, drawn each frame on `kept`'s canvases: the shadow blurred at
// half size and scaled back up, a quarter of the work (a blur this wide
// is smooth at that scale). Returns the canvas.
function quickShadow(im, [blur, opacity, dy], kept) {
  const pad = Math.trunc(blur * 3);
  const out = blank(kept, 'out', im.width + 2 * pad, im.height + 2 * pad);
  const half = blank(kept, 'half', Math.ceil(out.width / 2), Math.ceil(out.height / 2)), soft = half.getContext('2d');
  soft.filter = `brightness(0) blur(${blur / 2}px)`;
  soft.drawImage(im, pad / 2, (pad + dy) / 2, im.width / 2, im.height / 2);
  soft.filter = 'none';
  const ctx = out.getContext('2d');
  ctx.globalAlpha = opacity;
  ctx.drawImage(half, 0, 0, 2 * half.width, 2 * half.height);
  ctx.globalAlpha = 1;
  ctx.drawImage(im, pad, pad);
  return out;
}

// `im` set centred at (cx, cy) on `ctx`, scaled, turned `angle` degrees
// counter-clockwise and faded to `alpha` (of the context's opacity), as the
// desktop sets it: scaled to whole pixels, the turned picture's box grown
// to whole pixels, and that box set at a whole pixel.
function place(ctx, im, cx, cy, scale = 1, angle = 0, alpha = 1) {
  if (alpha <= 0 || scale <= 0.01) return;
  const w = scale !== 1 ? Math.max(1, roundHalfEven(im.width * scale)) : im.width;
  const h = scale !== 1 ? Math.max(1, roundHalfEven(im.height * scale)) : im.height;
  const [bw, bh] = turnedBox(w, h, angle);
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(roundHalfEven(cx - bw / 2) + bw / 2, roundHalfEven(cy - bh / 2) + bh / 2);
  ctx.rotate(-angle * Math.PI / 180);    // the canvas turns clockwise
  ctx.drawImage(im, -w / 2, -h / 2, w, h);
  ctx.restore();
}

// The box a picture w x h turned `angle` degrees fills, grown to whole
// pixels as the desktop grows it.
function turnedBox(w, h, angle) {
  if (!angle) return [w, h];
  const turn = angle * Math.PI / 180, cos = Math.abs(Math.cos(turn)), sin = Math.abs(Math.sin(turn));
  const grown = (side, a) => Math.ceil(side / 2 + a) - Math.floor(side / 2 - a);
  return [grown(w, (w * cos + h * sin) / 2), grown(h, (w * sin + h * cos) / 2)];
}

// ── sticker, quote, tip ──────────────────────────────────────────────────────

// The sticker pops in: from half its size past full size and back, turning
// up to 2.5 degrees clockwise as it grows, opaque after 0.08 s.
function sticker(ctx, scene, t, mark) {
  const [sprite, cx, cy] = stickerAt(scene, t, mark), k = outBack(t / 0.32);
  place(ctx, sprite, cx, cy, 0.5 + 0.5 * k, -2.5 * k, clamp(t / 0.08));
}

// The sticker at t over its shadow, and its centre on the band: between
// two words, once the last one's box has grown, it stays as it is while it
// pops (made once for those words). While a box grows (0.12 s a word) it
// is drawn each frame on canvases kept for it, its shadow blurred at half
// size: blurring it whole each frame took 13 ms of a 33 ms frame in a
// software-drawn browser.
function stickerAt(scene, t, mark) {
  const shown = scene.reveal.filter(r => r <= t).length, growing = scene.reveal.some(r => r <= t && t < r + 0.12);
  if (growing) {
    const canvases = scene.cache.growing || (scene.cache.growing = {}), [im, cx, cy] = stickerSprite(scene, t, mark, canvases);
    return [quickShadow(im, STICKER_SHADOW(scene.look.size), canvases), cx, cy];
  }
  const kept = scene.cache.stickers || (scene.cache.stickers = new Map());
  if (!kept.has(shown)) {
    const [im, cx, cy] = stickerSprite(scene, t, mark, {});
    kept.set(shown, [stickerShadow(im, scene.look.size), cx, cy]);
  }
  return kept.get(shown);
}

// The sticker at t and its centre on the band. A line's box appears with
// its first word and grows to each next one over 0.12 s; the letters show
// only inside the boxes. `mark`: "quote", big quote marks above the first
// line's start and under the last line's end; "tip", a pink "i" badge just
// before the first line. Drawn on `kept`'s canvases (made when missing).
function stickerSprite(scene, t, mark, kept) {
  const {look, fonts} = scene, size = look.size, words = placedWords(scene), key = look.accent || STICKER_KEY;
  const [cap, foot] = fonts.agBox(look.font, size), padx = 0.42 * size, pady = 0.16 * size;
  const full = [], now = [];
  for (const [x, base, , wide, grown] of growingLines(scene, t)) {
    full.push([x - padx, base + cap - pady, x + wide + padx, base + foot + pady]);
    if (grown !== null) now.push([x - padx, base + cap - pady, x + grown + padx, base + foot + pady]);
  }
  let left = Math.min(...full.map(b => b[0])), top = Math.min(...full.map(b => b[1]));
  let right = Math.max(...full.map(b => b[2])), bottom = Math.max(...full.map(b => b[3]));
  if (mark === 'quote') [left, top, right, bottom] = [left - 1.4 * size, top - 1.4 * size, right + 1.4 * size, bottom + 1.4 * size];
  else if (mark === 'tip') [left, top] = [left - 1.5 * size, top - 0.4 * size];
  const im = blank(kept, 'im', Math.ceil(right - left), Math.ceil(bottom - top)), ctx = im.getContext('2d');
  ctx.fillStyle = STICKER_BOX;
  for (const [x0, y0, x1, y1] of now)
    roundedBox(ctx, x0 - left, y0 - top, x1 - left, y1 - top, 0.32 * (bottom - top) / full.length);
  ctx.globalCompositeOperation = 'source-atop';      // the letters only on the boxes
  words.forEach(([token, , x, base], i) => {
    if (scene.reveal[i] <= t)
      write(ctx, look.font, size, token, x - left, base - top, look.keys.includes(i) ? key : STICKER_INK);
  });
  ctx.globalCompositeOperation = 'source-over';
  if (mark === 'tip') {
    // Mostly outside the box, a gap short of the first letter.
    const r = 0.75 * size, [x0, y0, , y1] = full[0], cx = x0 - left - 0.6 * size, cy = (y0 + y1) / 2 - top;
    ellipse(ctx, [cx - r, cy - r, cx + r, cy + r], key, STICKER_BOX, Math.max(3, roundHalfEven(size / 12)));
    // The "i" centred on the badge: half its advance left, its baseline
    // halfway between the font's ascent and descent lines below the centre.
    const small = roundHalfEven(size * 0.85);
    ctx.font = fontString(look.font, small);
    const m = ctx.measureText('i');
    write(ctx, look.font, small, 'i', cx - Math.round(m.width / 2),
          cy + Math.round((fonts.ascent(look.font, small) - m.fontBoundingBoxDescent) / 2), STICKER_BOX);
  }
  if (mark === 'quote') {
    // Three times the letters: the opening mark's ink top 1.25 sizes above
    // the first box, its pen half a size before it; the closing mark's ink
    // top just above the last box's bottom, its advance ending half a size
    // past it.
    const big = roundHalfEven(size * 3), last = full[full.length - 1];
    ctx.font = fontString(look.font, big);
    const open = ctx.measureText('“'), close = ctx.measureText('”');
    write(ctx, look.font, big, '“', full[0][0] - left - 0.5 * size,
          full[0][1] - top - 1.25 * size + Math.ceil(open.actualBoundingBoxAscent), key);
    write(ctx, look.font, big, '”', last[2] - left + 0.5 * size - Math.round(close.width),
          last[3] - top - 0.05 * size + Math.ceil(close.actualBoundingBoxAscent), key);
  }
  return [im, (left + right) / 2, (top + bottom) / 2];
}

// ── chip ─────────────────────────────────────────────────────────────────────

// The chip slides down 0.8 sizes into place over 0.35 s, easing out, as it fades in.
function chip(ctx, scene, t) {
  const [sprite, cx, cy] = scene.cache.chip || (scene.cache.chip = chipSprite(scene)), k = outCubic(t / 0.35);
  place(ctx, sprite, cx, cy - 0.8 * scene.look.size * (1 - k), 1, 0, k);
}

// Where a drawing `wide` px wide is centred across: on the frame, or, for a
// text the editor placed, on its lines, kept inside the frame (the drawing
// reaches past the lines the margins keep in).
const centred = (scene, wide) => scene.look.placed
  ? Math.max(wide / 2, Math.min(scene.W - wide / 2, spanCentre(scene))) : scene.W / 2;

// The pill, its pin (a place only) and its lines in white, and its centre
// on the band (`centred`).
function chipSprite(scene) {
  const {look, fonts} = scene, size = look.size, lineH = look.lineH;
  const lines = look.tokenLines.map(tokens => tokens.join(look.joiner));
  const marker = look.place ? pin(roundHalfEven(size * 0.85), look.accent || CHIP_PIN) : null;
  const pinW = marker ? marker.width : 0, pinH = marker ? marker.height : 0;
  const padx = 0.7 * size, pady = 0.5 * size, gap = look.place ? 0.4 * size : 0;
  const [cap, foot] = fonts.agBox(look.font, size), textH = (lines.length - 1) * lineH + foot - cap;
  const wide = 2 * padx + pinW + gap + Math.max(...lines.map(scene.width)), height = Math.max(textH, pinH) + 2 * pady;
  const im = new OffscreenCanvas(Math.ceil(wide), Math.ceil(height)), ctx = im.getContext('2d');
  ctx.fillStyle = CHIP_FILL;
  roundedBox(ctx, 0, 0, im.width - 1, im.height - 1, Math.min(im.height / 2, 0.9 * size));
  if (marker) ctx.drawImage(marker, roundHalfEven(padx), roundHalfEven((height - pinH) / 2));
  const base = (height - textH) / 2 - cap;
  lines.forEach((line, i) => write(ctx, look.font, size, line, padx + pinW + gap, base + i * lineH, CHIP_INK));
  return [im, centred(scene, im.width), scene.top + lineH * lines.length / 2];
}

// A map pin `size` px wide in `colour`: a round head with a hole, pointing down.
function pin(size, colour) {
  const im = new OffscreenCanvas(size, roundHalfEven(size * 1.35)), ctx = im.getContext('2d'), r = size / 2;
  ellipse(ctx, [0, 0, size, size], colour);
  ctx.beginPath();
  ctx.moveTo(r * 0.28, r * 1.45);
  ctx.lineTo(size - r * 0.28, r * 1.45);
  ctx.lineTo(r, size * 1.33);
  ctx.fill();
  ctx.globalCompositeOperation = 'destination-out';
  ellipse(ctx, [r * 0.55, r * 0.55, size - r * 0.55, size - r * 0.55], '#000');
  return im;
}

// ── note ─────────────────────────────────────────────────────────────────────

const PAPERS = {cream: [255, 247, 236], notebook: [253, 253, 248], grid: [255, 255, 255]};
const NOTE_PAD = [0.55, 0.45];           // the paper's room past the words, across and up and down, of the size
const TAPE_LAYOUTS = ['corners', 'top', 'diagonal', 'corner', 'side'];   // where the tape holds a note
const HIGHLIGHTER_ALPHA = 205;           // the highlighter's opacity over the key word (of 255)

// A 32-bit number for `text` (FNV-1a over its UTF-8 bytes): what a note's
// random choices start from, as the desktop's.
export function textSeed(text) {
  let h = 0x811C9DC5;
  for (const byte of new TextEncoder().encode(text)) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h;
}

// Numbers in [0, 1) from `seed` (mulberry32), as the desktop draws them.
export function seeded(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The points from `start` to `end`, a torn edge: small random steps across
// it (`along` 'x': the edge runs across; 'y': down).
function torn([x0, y0], [x1, y1], along, jag, draw) {
  const n = Math.max(2, roundHalfEven(Math.abs(along === 'x' ? x1 - x0 : y1 - y0) / (jag * 1.6))), points = [];
  for (let i = 0; i <= n; i++) {
    const wobble = -jag + 2 * jag * draw();
    points.push([x0 + (x1 - x0) * i / n + (along === 'y' ? wobble : 0), y0 + (y1 - y0) * i / n + (along === 'x' ? wobble : 0)]);
  }
  return points;
}

// A sheet of `kind` paper, w x h px: cream, a notebook page torn off at the
// bottom (blue lines, a red margin) or grid paper torn off at the left.
function paper(w, h, kind, size, draw) {
  const im = new OffscreenCanvas(w, h), ctx = im.getContext('2d'), jag = 0.07 * size;
  const shape = kind === 'notebook' ? [[0, 0], [w, 0], ...torn([w, h - jag], [0, h - jag], 'x', jag, draw)]
    : kind === 'grid' ? [[w, 0], [w, h], ...torn([jag, h], [jag, 0], 'y', jag, draw)]
    : [[0, 0], [w, 0], [w, h], [0, h]];
  ctx.fillStyle = rgb(PAPERS[kind]);
  ctx.beginPath();
  shape.forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.fill();
  ctx.globalCompositeOperation = 'source-atop';      // the lines only on the paper
  if (kind === 'notebook') {
    ctx.fillStyle = `rgba(120, 170, 230, ${120 / 255})`;
    for (let y = roundHalfEven(0.55 * size); y < h; y += roundHalfEven(0.62 * size)) ctx.fillRect(0, y, w, 2);
    ctx.fillStyle = `rgba(255, 90, 140, ${150 / 255})`;
    ctx.fillRect(roundHalfEven(0.5 * size), 0, 2, h);
  } else if (kind === 'grid') {
    ctx.fillStyle = `rgba(150, 170, 200, ${90 / 255})`;
    const step = roundHalfEven(0.38 * size);
    for (let v = 0; v < Math.max(w, h); v += step) {
      ctx.fillRect(v, 0, 1, h);
      ctx.fillRect(0, v, w, 1);
    }
  }
  return im;
}

// The note pops in as the sticker does, leaning its own way as it grows.
function note(ctx, scene, t) {
  const [sprite, cx, cy, lean] = scene.cache.note || (scene.cache.note = noteSprite(scene)), k = outBack(t / 0.32);
  place(ctx, sprite, cx, cy, 0.5 + 0.5 * k, lean * k, clamp(t / 0.08));
}

// The note: its paper (the project's), words outlined in the look's
// letters, the key words under a highlighter laid over them (multiplied
// into the letters: a dark outline stays dark), the pin of a place and the
// tape, over a soft shadow; its centre on the band and its lean. The tape
// layout, the tape and the lean come from the text (`textSeed`).
function noteSprite(scene) {
  const {look, fonts} = scene, size = look.size, words = placedWords(scene);
  const lines = look.tokenLines.map(tokens => tokens.join(look.joiner));
  const draw = seeded(textSeed(lines.join(' ')));
  const layout = TAPE_LAYOUTS[Math.floor(draw() * TAPE_LAYOUTS.length)];
  const tape = look.tapes[Math.floor(draw() * look.tapes.length)], lean = draw() < 0.5 ? -2 : 2;
  const [cap, foot] = fonts.agBox(look.font, size), [left, right] = lineSpan(scene);
  const top = words[0][3] + cap, bottom = words[words.length - 1][3] + foot;
  const marker = look.place ? pin(roundHalfEven(size * 0.85), look.accent || CHIP_PIN) : null;
  const lead = marker ? marker.width + roundHalfEven(0.3 * marker.width) : 0;
  const [padx, pady] = NOTE_PAD.map(f => roundHalfEven(f * size));
  const w = roundHalfEven(right - left) + lead + 2 * padx, h = roundHalfEven(bottom - top) + 2 * pady, margin = size;
  const im = new OffscreenCanvas(w + 2 * margin, h + 2 * margin), ctx = im.getContext('2d');
  ctx.drawImage(paper(w, h, look.paper, size, draw), margin, margin);
  const x0 = margin + padx + lead - left, y0 = margin + pady - top;
  const letters = new OffscreenCanvas(im.width, im.height), pen = letters.getContext('2d');
  pen.font = fontString(look.font, size);
  const [fill, outline] = look.letters, stroke = roundHalfEven(LETTER_LINE * size);
  for (const [token, , x, base] of words) outlined(pen, token, x0 + x, y0 + base, fill, stroke, outline);
  pen.globalCompositeOperation = 'multiply';
  const marked = hexRgb(look.accent || look.highlighter);
  pen.fillStyle = `rgba(${marked.join(', ')}, ${HIGHLIGHTER_ALPHA / 255})`;
  words.forEach(([token, , x, base], i) => {
    if (look.keys.includes(i))
      roundedBox(pen, x0 + x - 0.12 * size, y0 + base + 0.88 * cap, x0 + x + scene.width(token) + 0.12 * size,
                 y0 + base + 0.12 * size, 0.15 * size);
  });
  ctx.drawImage(letters, 0, 0);
  if (marker) ctx.drawImage(marker, margin + padx, margin + Math.floor((h - marker.height) / 2));
  const pieceW = roundHalfEven((layout === 'top' ? 2.6 : 1.8) * size), pieceH = roundHalfEven(0.55 * size);
  const spots = {corners: [[0.3 * size, 0, 25], [w - 0.3 * size, 0, -25]], top: [[w / 2, 0, -3]],
                 diagonal: [[0.2 * size, 0.2 * size, 35], [w - 0.2 * size, h - 0.2 * size, 35]],
                 corner: [[0.2 * size, 0.2 * size, 40]], side: [[0, 0.35 * h, 4]]}[layout];
  for (const [x, y, degrees] of spots) {
    const piece = turned(tapeStrip(pieceW, pieceH, hexRgb(tape)), degrees);
    ctx.drawImage(piece, roundHalfEven(margin + x - piece.width / 2), roundHalfEven(margin + y - piece.height / 2));
  }
  const sprite = stickerShadow(im, size), centre = left + (lead + right - left) / 2 - lead;
  const cx = look.placed ? Math.max(sprite.width / 2, Math.min(scene.W - sprite.width / 2, centre)) : scene.W / 2;
  return [sprite, cx, scene.top + look.lineH * lines.length / 2, lean];
}

// ── die-cut stickers ─────────────────────────────────────────────────────────
// A text as ONE sticker cut around its words: each line of words on a band
// as tall as its own letters, the bands one shape that steps only where a
// line is longer than the next, inside a dark line, a white edge and a soft
// shadow; every letter in its own dark line. The look's `stickers` is the
// style: "white" (white bands, the letters in the colours) or "colour" (the
// bands in the colour, white letters).

// The stickers' colours, each with the dark its lines are drawn in.
const CUT_COLOURS = {sky: [[122, 211, 255], [28, 49, 112]], pink: [[255, 120, 180], [90, 20, 70]],
                     yellow: [[255, 225, 40], [120, 30, 90]]};
const CUT_PAPER = [255, 255, 255];
const CUT_LINE = {white: 0.1, colour: 0.07};     // each letter's own line per style, of the letters' size: thinner on a colour
// Of a sticker's size: how round a band's corners are (of its own
// letters'), how far the sticker's body reaches past its bands' and icons'
// lines, how round its inner corners are (where a line is longer than the
// next), its dark line and its white edge. The line and the edge are cut
// from the shape the inner corners are rounded on, so CUT_CLOSE is at least
// their sum.
const CUT_ROUND = 0.2, CUT_BODY = 0.2, CUT_CLOSE = 0.27, CUT_RIM = 0.07, CUT_EDGE = 0.13;
const CUT_TITLE_TILT = -3, CUT_TILT = -2, CUT_LABEL_TILT = -4;   // a sticker's lean (degrees): a title's, a small text's, a part label's
// Of a small text's size: the room between its icon and its words; a tip's
// badge (its radius, its line, its "i"); a place's pin (its width, its
// line, its hole's radius of the width; it is 1.35 widths tall); a quote's
// mark.
const CUT_GAP = 0.2, BADGE = 0.63, BADGE_LINE = 0.1, BADGE_I = 0.94, PIN = 1.06, PIN_LINE = 0.085, PIN_HOLE = 0.2, MARK = 2.27;
// How fast a pin's point narrows: the biggest disc inside it, of its
// distance from the tip (the sine of half the point's angle).
const PIN_TAPER = 0.4 / Math.hypot(0.4, 0.67);

// A canvas of `pixels` (an ImageData); w x h with each pixel `step` wide
// and tall, smoothed, when they were made on a coarser grid.
function pictured(pixels, w = pixels.width, h = pixels.height, step = 1) {
  const im = new OffscreenCanvas(pixels.width, pixels.height);
  im.getContext('2d').putImageData(pixels, 0, 0);
  if (step === 1) return im;
  const out = new OffscreenCanvas(w, h);
  out.getContext('2d').drawImage(im, 0, 0, pixels.width * step, pixels.height * step);
  return out;
}

// A letter's box (`fonts.glyphBox`) where something is placed by it: the font must draw the letter.
function letterBox(fonts, font, px, ch) {
  const box = fonts.glyphBox(font, px, ch);
  if (!box) throw new Error(`The font ${font} draws no "${ch}".`);
  return box;
}

// `ch` in `font` at `px` px drawn white, outlined `by` px wide (0: the
// letter alone), on `box` (its own, `fonts.glyphBox`) grown by the outline
// and a pixel: [its pixels, their corner from the letter's pen on the
// baseline (left, top)].
function glyphPixels(font, px, ch, by, [x0, y0, x1, y1]) {
  const left = x0 - by - 1, top = y0 - by - 1;
  const ctx = new OffscreenCanvas(x1 + by + 1 - left, y1 + by + 1 - top).getContext('2d', {willReadFrequently: true});
  ctx.font = fontString(font, px);
  outlined(ctx, ch, -left, -top, '#fff', by, '#fff');
  return [ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height), left, top];
}

// The parts of a letter's counters its line (`by` px wide) leaves too
// narrow to show: where no disc `by` px across fits beside the line. An
// "a"'s counter goes whole (left open it was a speck); a capital "O"'s
// stays open, only its tight corners go. What the letter does not close
// itself (a "C"'s bowl) is never filled. `letter` and `line`: the letter's
// and its line's pixels (RGBA, w x h). [w * h] of 0 and 1.
function clogged(letter, line, w, h, by) {
  const free = (x, y) => x >= 0 && x < w && y >= 0 && y < h && line[4 * (y * w + x) + 3] < 128;
  const reach = Math.trunc(by / 2), disc = [];
  for (let dy = -reach; dy <= reach; dy++)
    for (let dx = -reach; dx <= reach; dx++) if (dy * dy + dx * dx <= by * by / 4) disc.push([dx, dy]);
  const fits = new Int8Array(w * h).fill(-1);      // whether a disc centred there lies wholly free: -1, not asked yet
  const roomy = (x, y) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return false;
    const i = y * w + x;
    if (fits[i] < 0) fits[i] = disc.every(([dx, dy]) => free(x + dx, y + dy)) ? 1 : 0;
    return fits[i] === 1;
  };
  return holes(letter, w, h).map((hole, i) => {
    const x = i % w, y = Math.floor(i / w);
    return hole && free(x, y) && !disc.some(([dx, dy]) => roomy(x + dx, y + dy)) ? 1 : 0;
  });
}

// The dark under the letter `ch` (`font`, `px` px) in `colour` ([r, g, b]):
// its line `by` px wide, with what the line all but closes (`clogged`), as
// [canvas, left, top], its corner from the letter's pen on the baseline;
// null for a letter that draws nothing (a space). Kept per font, size,
// letter, width and colour. `fonts`: fontsOf's.
const glyphLines = new Map();
function glyphLine(fonts, font, px, ch, by, colour) {
  const key = [font, px, ch, by, colour].join('|');
  if (!glyphLines.has(key)) {
    if (glyphLines.size >= 4096) glyphLines.clear();
    const box = fonts.glyphBox(font, px, ch);
    glyphLines.set(key, box && lineOf(font, px, ch, by, colour, box));
  }
  return glyphLines.get(key);
}

// `glyphLine`'s drawing, the letter's own pixels on the canvas its line is drawn on.
function lineOf(font, px, ch, by, colour, [x0, y0, x1, y1]) {
  const [letter] = glyphPixels(font, px, ch, 0, [x0 - by, y0 - by, x1 + by, y1 + by]);
  const [line, left, top] = glyphPixels(font, px, ch, by, [x0, y0, x1, y1]);
  const {width, height, data} = line, shut = clogged(letter.data, data, width, height, by);
  for (let i = 0; i < width * height; i++) data.set([...colour, shut[i] ? 255 : data[4 * i + 3]], 4 * i);
  return [pictured(line), left, top];
}

// The letters of `text` from its pen at `x` on the baseline `base`, set
// apart (CUT_TRACK), as `cutLetters` draws them: [letter, pen x, baseline,
// font, px, fill, line colour, line px] each. `inks`: [fill, line colour].
function cutWord(fonts, text, x, base, font, px, [fill, line], by) {
  const out = [], advance = word => fonts.advance(font, px, word);
  for (const ch of text) {
    out.push([ch, x, base, font, px, fill, line, by]);
    x += textAdvance(advance, ch, CUT_TRACK * px);
  }
  return out;
}

// `letters` (`cutWord`'s) on a canvas whose corner lies at (ox, oy): each
// pen on a whole pixel, every letter's line first (one 0 px wide has
// none), then every letter over them, so no line covers the letter beside
// it. `fonts`: fontsOf's.
function cutLetters(ctx, fonts, letters, ox, oy) {
  for (const [ch, x, base, font, px, , line, by] of letters) {
    const found = by ? glyphLine(fonts, font, px, ch, by, line) : null;
    if (found) ctx.drawImage(found[0], roundHalfEven(x) - ox + found[1], roundHalfEven(base) - oy + found[2]);
  }
  for (const [ch, x, base, font, px, fill] of letters) write(ctx, font, px, ch, roundHalfEven(x) - ox, roundHalfEven(base) - oy, rgb(fill));
}

// Discs [[cx, cy, radius]] as one antialiased shape in `colour`: [canvas,
// x, y], its corner. An icon is drawn from these, as the desktop draws it.
function blob(discs, colour) {
  const x0 = Math.floor(Math.min(...discs.map(d => d[0] - d[2]))) - 1, y0 = Math.floor(Math.min(...discs.map(d => d[1] - d[2]))) - 1;
  const w = Math.ceil(Math.max(...discs.map(d => d[0] + d[2]))) + 1 - x0, h = Math.ceil(Math.max(...discs.map(d => d[1] + d[2]))) + 1 - y0;
  const pixels = new ImageData(w, h), data = pixels.data, n = discs.length;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let inside = -1;
    for (let k = 0; k < n; k++) inside = Math.max(inside, discs[k][2] - Math.hypot(x + x0 + 0.5 - discs[k][0], y + y0 + 0.5 - discs[k][1]));
    if (inside > -0.5) data.set([...colour, 255 * clamp(inside + 0.5)], 4 * (y * w + x));
  }
  return [pictured(pixels), x0, y0];
}

// Each pixel's distance to the nearest pixel that is not `solid` (w x h of
// 0 and 1, its outer pixels not solid), exactly: down each column first,
// then across each row along the lower envelope of the columns' parabolas
// (Felzenszwalb and Huttenlocher).
function depths(solid, w, h) {
  const down = new Float64Array(w * h), out = new Float64Array(w * h);      // `down`: the squared distance within the column
  for (let x = 0; x < w; x++) {
    for (let i = x, run = 0; i < w * h; i += w) down[i] = run = solid[i] ? run + 1 : 0;
    for (let i = (h - 1) * w + x, run = 0; i >= 0; i -= w) {
      run = solid[i] ? run + 1 : 0;
      down[i] = Math.min(down[i], run) ** 2;
    }
  }
  const at = new Int32Array(w), from = new Float64Array(w + 1);     // the envelope's parabolas, and where each takes over
  for (let row = 0; row < w * h; row += w) {
    let k = 0;
    at[0] = 0;
    from[0] = -Infinity;
    for (let q = 1; q < w; q++) {
      const high = down[row + q] + q * q;
      let p = at[k], meets = (high - down[row + p] - p * p) / (2 * q - 2 * p);
      while (meets <= from[k]) {
        p = at[--k];
        meets = (high - down[row + p] - p * p) / (2 * q - 2 * p);
      }
      at[++k] = q;
      from[k] = meets;
    }
    from[k + 1] = Infinity;
    for (let q = 0, n = 0; q < w; q++) {
      while (from[n + 1] < q) n++;
      out[row + q] = Math.sqrt((q - at[n]) ** 2 + down[row + at[n]]);
    }
  }
  return out;
}

// A sticker's backing: ONE shape around `seeds` in `fill`, inside a dark
// `line` and a white edge ([r, g, b] each): [canvas, its body (a canvas
// whose alpha is the body's, when asked for: `masked`), x, y of its corner].
// A seed is [cx, cy, half width, half height, reach]: a box and how far
// what is drawn on it reaches past it, all round (a band is its box less
// its round corners, an icon's disc a box of no size). `grown` are shapes
// already grown by a stroke, [[pixels, x, y]]: a quote mark, stroked as far
// as a seed is grown here. `room`: the seeds the picture has room for (a
// growing title's full bands), else `seeds`.
// Every seed is grown past its reach by the body and by CUT_CLOSE; the
// body, the line and the edge are then that shape eaten back by its depth
// (each pixel's distance to the outside): growing and eating back rounds
// the inner corners, and one depth map gives all three with soft edges.
// The desktop does the same on the same numbers. `step` 2 works the shape
// out on every other pixel and stretches it, a quarter of the work with
// softer edges: for a frame that shows for a thirtieth of a second.
function dieCut(seeds, grown, size, fill, line, room, masked, step = 1) {
  const [body, close, rim, edge] = [CUT_BODY, CUT_CLOSE, CUT_RIM, CUT_EDGE].map(share => share * size), far = body + close;
  const boxes = [...(room || seeds).map(([cx, cy, hw, hh, r]) => [cx - hw - r - far, cy - hh - r - far, cx + hw + r + far, cy + hh + r + far]),
                 ...grown.map(([pixels, x, y]) => [x, y, x + pixels.width, y + pixels.height])];
  const x0 = Math.floor(Math.min(...boxes.map(b => b[0]))) - 1, y0 = Math.floor(Math.min(...boxes.map(b => b[1]))) - 1;
  const w = Math.ceil(Math.max(...boxes.map(b => b[2]))) + 1 - x0, h = Math.ceil(Math.max(...boxes.map(b => b[3]))) + 1 - y0;
  // The grown shape on a grid of pixels `step` wide (their centres decide), a pixel of outside all round it.
  const cols = Math.ceil(w / step), rows = Math.ceil(h / step), W = cols + 2, solid = new Uint8Array(W * (rows + 2));
  const set = (x, y) => { solid[(y + 1) * W + x + 1] = 1; };
  for (const [pixels, x, y] of grown)
    for (let j = 0; j < pixels.height; j++) for (let i = 0; i < pixels.width; i++)
      if (pixels.data[4 * (j * pixels.width + i) + 3] > 127) set(Math.floor((x - x0 + i) / step), Math.floor((y - y0 + j) / step));
  for (const [cx, cy, hw, hh, r] of seeds) {
    const left = Math.max(0, Math.floor((cx - hw - r - far - x0) / step)), right = Math.min(cols, Math.ceil((cx + hw + r + far - x0) / step));
    const top = Math.max(0, Math.floor((cy - hh - r - far - y0) / step)), bottom = Math.min(rows, Math.ceil((cy + hh + r + far - y0) / step));
    for (let y = top; y < bottom; y++) {
      const dy = Math.max(Math.abs(y0 + (y + 0.5) * step - cy) - hh, 0);
      for (let x = left; x < right; x++) {
        const dx = Math.max(Math.abs(x0 + (x + 0.5) * step - cx) - hw, 0);
        if (dy * dy + dx * dx <= (r + far) ** 2) set(x, y);
      }
    }
  }
  const depth = depths(solid, W, rows + 2), back = new ImageData(cols, rows), inner = new ImageData(cols, rows), data = back.data;
  // How much of a pixel `deep` in the shape a layer that starts `from` deep covers, in 255ths as the desktop's masks.
  const share = (deep, from) => deep >= from + step ? 1 : deep <= from ? 0 : roundHalfEven(255 * (deep - from) / step) / 255;
  // Paper, then the line over it, then the body over both, each as deep as its share of the shape.
  for (let y = 0; y < rows; y++) for (let x = 0, i = 4 * y * cols, j = (y + 1) * W + 1; x < cols; x++, i += 4, j++) {
    const deep = depth[j] * step, paper = share(deep, close - rim - edge);
    if (!paper) continue;
    const lined = share(deep, close - rim), filled = share(deep, close), under = (1 - lined) * (1 - filled);
    const alpha = filled + (1 - filled) * (lined + (1 - lined) * paper);
    for (let k = 0; k < 3; k++) data[i + k] = (fill[k] * filled + line[k] * lined * (1 - filled) + CUT_PAPER[k] * paper * under) / alpha;
    data[i + 3] = 255 * alpha;
    inner.data[i + 3] = 255 * filled;
  }
  return [pictured(back, w, h, step), masked ? pictured(inner, w, h, step) : null, x0, y0];
}

// How a die-cut sticker of `colour` is inked in the style `stickers`:
// [body, dark line, its letters' [fill, line], its key words' [fill,
// line]]. On white the letters carry the colours, each in its own dark; on
// a colour they are white in the sticker's dark. The key word is pink (sky
// on a pink sticker), or the text's own `accent` (#rrggbb).
function cutInks(stickers, colour, accent = null) {
  const [own, dark] = CUT_COLOURS[colour];
  const [key, keyDark] = accent ? [hexRgb(accent), dark] : CUT_COLOURS[colour === 'pink' ? 'sky' : 'pink'];
  return stickers === 'white' ? [CUT_PAPER, dark, [own, dark], [key, keyDark]] : [own, dark, [CUT_PAPER, dark], [key, dark]];
}

// The [fill, line] of a line of letters in its `own` colour on a sticker
// of `colour` (an end card's second line, a quote's mark).
const cutLineInks = (stickers, colour, own) => stickers === 'white' ? CUT_COLOURS[own] : [CUT_PAPER, CUT_COLOURS[colour][1]];

// A line's band (its letters' box, `px` px letters in a line `by` px wide)
// as `dieCut`'s seed: the box less its round corners.
function bandSeed([x0, top, x1, foot, px, by]) {
  const rho = CUT_ROUND * px;
  return [(x0 + x1) / 2, (top + foot) / 2, Math.max(0, (x1 - x0) / 2 - rho), Math.max(0, (foot - top) / 2 - rho), rho + by];
}

// A die-cut sticker's shadow: blurred 0.0375 sizes, half opaque, 0.0525 sizes lower.
const CUT_SHADOW = size => [0.0375 * size, 0.5, roundHalfEven(0.0525 * size)];

// One die-cut sticker of `colour` over its soft shadow: [canvas, x, y],
// its corner. `bands`: each line's [x0, top, x1, foot, letter px, line
// px]; `letters`: `cutWord`'s; `seeds`, `grown` and `arts` ([[canvas, x,
// y]]): its icon's shape and pictures. `room`: the bands the picture has
// room for (a growing title's full ones); `clip`: the letters show only on
// the body (a growing title's slide into view with their band); `tilt`: it
// leans that much (degrees) over its shadow. `kept` (canvases kept between
// the frames of a growing band): the sticker is made the quick way, its
// shape on every other pixel (`dieCut`), its shadow blurred at half size
// (`quickShadow`), its letters drawn again only when one more shows.
// `fonts`: fontsOf's.
function cutSticker(fonts, size, stickers, colour, bands, letters, {seeds = [], grown = [], arts = [], room = null, clip = false, tilt = 0, kept = null} = {}) {
  const [fill, dark] = cutInks(stickers, colour);
  let [back, body, ox, oy] = dieCut([...bands.map(bandSeed), ...seeds], grown, size, fill, dark, room && room.map(bandSeed), clip, kept ? 2 : 1);
  let top = kept && kept.count === letters.length ? kept.letters : null;
  if (!top) {
    top = new OffscreenCanvas(back.width, back.height);
    for (const [art, x, y] of arts) top.getContext('2d').drawImage(art, x - ox, y - oy);
    cutLetters(top.getContext('2d'), fonts, letters, ox, oy);
    if (kept) [kept.letters, kept.count] = [top, letters.length];
  }
  if (clip) {
    const shown = blank(kept || {}, 'shown', back.width, back.height), ctx = shown.getContext('2d');
    ctx.drawImage(top, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(body, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    top = shown;
  }
  back.getContext('2d').drawImage(top, 0, 0);
  if (tilt) {
    const centre = [ox + back.width / 2, oy + back.height / 2];
    back = turned(back, tilt);
    [ox, oy] = [roundHalfEven(centre[0] - back.width / 2), roundHalfEven(centre[1] - back.height / 2)];
  }
  const pad = Math.trunc(CUT_SHADOW(size)[0] * 3);
  return [kept ? quickShadow(back, CUT_SHADOW(size), kept) : shadowed(back, ...CUT_SHADOW(size))[0], ox - pad, oy - pad];
}

// A tip's round "i" centred at (cx, cy) by a `size` px text: sky, its "i"
// (in `font`, its box's middle on the disc's) and its line navy. [seeds,
// arts, letters].
function cutBadge(fonts, size, cx, cy, font) {
  const [fill, dark] = CUT_COLOURS.sky, lined = [cx, cy, (BADGE + BADGE_LINE) * size], px = roundHalfEven(BADGE_I * size);
  const [x0, y0, x1, y1] = letterBox(fonts, font, px, 'i');
  return [[[cx, cy, 0, 0, lined[2]]], [blob([lined], dark), blob([[cx, cy, BADGE * size]], fill)],
          [['i', roundHalfEven(cx - (x0 + x1) / 2), roundHalfEven(cy - (y0 + y1) / 2), font, px, dark, dark, 0]]];
}

// A place's map pin, its box centred at (cx, cy), by a `size` px text:
// pink, its hole and its line wine. A round head over a point (discs
// narrowing to the tip). [seeds, arts].
function cutPin(size, cx, cy) {
  const [fill, dark] = CUT_COLOURS.pink, w = PIN * size, line = PIN_LINE * size;
  const head = cy - 1.35 * w / 2 + w / 2, tip = cy + 1.35 * w / 2, body = [[cx, head, w / 2]];
  for (let k = 1; k < Math.ceil(tip - head); k++) body.push([cx, head + k, (tip - head - k) * PIN_TAPER]);
  const lined = body.map(([x, y, r]) => [x, y, r + line]);
  return [lined.map(([x, y, r]) => [x, y, 0, 0, r]), [blob(lined, dark), blob(body, fill), blob([[cx, head, PIN_HOLE * w]], dark)]];
}

// A quote's opening mark (in `font`) by a `size` px text whose lined
// words' corner is (left, top): the words start three quarters across the
// mark (its box with its line) and 0.45 of it down. [grown, letters]: its
// shape for the cut (the mark stroked as far as a seed is grown, on its
// box grown that far and a pixel) and the mark itself.
function cutMark(fonts, size, stickers, font, left, top) {
  const px = roundHalfEven(MARK * size), by = roundHalfEven(CUT_LINE[stickers] * px), [fill, line] = cutLineInks(stickers, 'yellow', 'pink');
  const box = letterBox(fonts, font, px, '“'), [x0, y0, x1, y1] = box;
  const pen = roundHalfEven(left - 0.75 * (x1 - x0 + 2 * by)) - (x0 - by), base = roundHalfEven(top - 0.45 * (y1 - y0 + 2 * by)) - (y0 - by);
  const [shape, l, t] = glyphPixels(font, px, '“', by + roundHalfEven((CUT_BODY + CUT_CLOSE) * size), box);
  return [[[shape, pen + l, base + t]], [['“', pen, base, font, px, fill, line, by]]];
}

// A title or an impact text pops in as the sticker does, leaning 3 degrees
// as it grows; its words arrive one by one (`cutoutSprite`).
function cutout(ctx, scene, t) {
  const [sprite, cx, cy] = cutoutSprite(scene, t), k = outBack(t / 0.32);
  place(ctx, sprite, cx, cy, 0.5 + 0.5 * k, CUT_TITLE_TILT * k, clamp(t / 0.08));
}

// A title's sticker at t and its centre on the band (the middle of its
// full bands, so it does not move as it grows). A line's band appears with
// its first word and grows to each next one over 0.12 s; it is as tall as
// the whole line's letters from the start. The sticker is drawn again only
// when a band has grown; while one grows, the quick way (`cutSticker`'s
// `kept`): the whole sticker took 45 ms of a 33 ms frame at 1080 x 1920 in
// a software-drawn browser.
function cutoutSprite(scene, t) {
  const {look} = scene, px = look.size, by = roundHalfEven(CUT_LINE[look.stickers] * px), full = [], now = [];
  for (const [x, base, tokens, wide, grown] of growingLines(scene, t)) {
    const [top, foot] = scene.fonts.inkRows(look.font, px, tokens.join(look.joiner));
    full.push([x, base + top, x + wide, base + foot, px, by]);
    if (grown !== null) now.push([x, base + top, x + grown, base + foot, px, by]);
  }
  const growing = scene.reveal.some(r => r <= t && t < r + 0.12), grown = JSON.stringify([growing, now]);
  if (!scene.cache.cutout || scene.cache.cutout[0] !== grown) {
    const [, , plain, key] = cutInks(look.stickers, 'sky', look.accent);
    const letters = placedWords(scene).flatMap(([token, , x, base], i) => scene.reveal[i] <= t
      ? cutWord(scene.fonts, token, x, base, look.font, px, look.keys.includes(i) ? key : plain, by) : []);
    const kept = growing ? scene.cache.growing || (scene.cache.growing = {}) : null;
    scene.cache.cutout = [grown, cutSticker(scene.fonts, px, look.stickers, 'sky', now, letters, {room: full, clip: true, kept})];
  }
  const [sprite, x, y] = scene.cache.cutout[1];
  return [sprite, x + sprite.width / 2, y + sprite.height / 2];
}

// A small text's lines for a sticker made once: each centred across on
// x = 0, the block's middle on y = 0. [bands, letters, the bands' box with
// their letters' lines: [left, top, right, bottom]].
function cutBlock(scene) {
  const {look, fonts} = scene, px = look.size, by = roundHalfEven(CUT_LINE[look.stickers] * px), count = look.tokenLines.length;
  const [, , plain, key] = cutInks(look.stickers, 'yellow', look.accent), bands = [], letters = [];
  let first = 0;
  look.tokenLines.forEach((tokens, li) => {
    const line = tokens.join(look.joiner), x = -scene.width(line) / 2, base = (li - count / 2) * look.lineH + look.ascent;
    const [top, foot] = fonts.inkRows(look.font, px, line);
    bands.push([x, base + top, -x, base + foot, px, by]);
    tokens.forEach((token, j) => letters.push(...cutWord(
      fonts, token, x + scene.advance(tokens.slice(0, j).join(look.joiner) + (j ? look.joiner : '')), base, look.font, px,
      look.keys.includes(first + j) ? key : plain, by)));
    first += tokens.length;
  });
  return [bands, letters, [Math.min(...bands.map(b => b[0])) - by, bands[0][1] - by,
                           Math.max(...bands.map(b => b[2])) + by, bands[bands.length - 1][3] + by]];
}

// A tip: its words behind a round "i".
function cutTipSticker(scene) {
  const {look, fonts} = scene, size = look.size, [bands, letters, [left, top, , bottom]] = cutBlock(scene);
  const [seeds, arts, letter] = cutBadge(fonts, size, left - (CUT_GAP + BADGE + BADGE_LINE) * size, (top + bottom) / 2, look.font);
  return cutSticker(fonts, size, look.stickers, 'yellow', bands, [...letters, ...letter], {seeds, arts});
}

// A place: its words behind a map pin; a label that names no place (the
// editor's pick) has none.
function cutPlaceSticker(scene) {
  const {look} = scene, size = look.size, [bands, letters, [left, top, , bottom]] = cutBlock(scene);
  const [seeds, arts] = look.place ? cutPin(size, left - (CUT_GAP + PIN / 2 + PIN_LINE) * size, (top + bottom) / 2) : [[], []];
  return cutSticker(scene.fonts, size, look.stickers, 'yellow', bands, letters, {seeds, arts});
}

// A quote: its words from under a big opening quote mark.
function cutQuoteSticker(scene) {
  const {look} = scene, size = look.size, [bands, letters, [left, top]] = cutBlock(scene);
  const [grown, mark] = cutMark(scene.fonts, size, look.stickers, look.markFont, left, top);
  return cutSticker(scene.fonts, size, look.stickers, 'yellow', bands, [...mark, ...letters], {grown});
}

// A small text's sticker (`sticker(scene)`, made once) and its centre on
// the band: centred across (`centred`), its words' block where the text
// was laid out.
function cutStill(scene, sticker) {
  if (!scene.cache.cut) {
    const {look} = scene, [sprite, , y] = sticker(scene);
    scene.cache.cut = [sprite, centred(scene, sprite.width), scene.top + look.lineH * look.tokenLines.length / 2 + y + sprite.height / 2];
  }
  return scene.cache.cut;
}

// A tip pops in and wiggles: a shake of 6 degrees that dies out within a second.
function cutoutTip(ctx, scene, t) {
  const [sprite, cx, cy] = cutStill(scene, cutTipSticker), k = outBack(t / 0.25), late = t - 0.2;
  const shake = late > 0 && late < 1 ? 6 * Math.sin(2 * Math.PI * 3.2 * late) * Math.exp(-5 * late) : 0;
  place(ctx, sprite, cx, cy, 0.5 + 0.5 * k, CUT_TILT * k + shake, clamp(t / 0.08));
}

// A place slides down into place as it fades in, as the chip.
function cutoutPlace(ctx, scene, t) {
  const [sprite, cx, cy] = cutStill(scene, cutPlaceSticker), k = outCubic(t / 0.35);
  place(ctx, sprite, cx, cy - 0.8 * scene.look.size * (1 - k), 1, CUT_TILT, k);
}

// A quote is stamped: it lands from 1.7 times its size, turned 7 degrees,
// and gives a little as it hits.
function cutoutQuote(ctx, scene, t) {
  const [sprite, cx, cy] = cutStill(scene, cutQuoteSticker), k = outCubic(t / 0.16);
  const squash = 0.05 * Math.sin(Math.PI * clamp((t - 0.16) / 0.22));
  place(ctx, sprite, cx, cy, 1.7 - 0.7 * k - squash, CUT_TILT + 7 * (1 - k), clamp(t / 0.06));
}

// ── the classic text ─────────────────────────────────────────────────────────

const BOX_PAD = [0.7, 0.45];             // a frosted box's room past the letters' ink, across and up and down, of the size
const BOX_SOFTNESS = 0.12;               // its blur, of the size
const classics = new WeakMap();          // a plan → its showing step and that step's drawing

// The classic text (a style no template draws) at t seconds into it, on
// `ctx` (a frame of {W, H} pixels, drawn through any scale `ctx` carries):
// the step showing then (an impact text's words arrive
// step by step), its pictures behind the letters (the frosted box, then the
// glow), then each line as the desktop's text filter outlines it, twice: a
// halo (an outline as wide as the look's halo, in its colour at its
// opacity) under the letters, then the thin inner outline under them
// again. Its times are the desktop's, written to the millisecond. A step
// fading in (an impact text's first word; a text appearing whole) fades its
// letters by the frame's time and its pictures by their still's frames
// (`fadeAt`); once it is opaque, its drawing is made once and reused.
function classicText(ctx, plan, t, fonts, {W, H}) {
  const at = plan.steps[0].start + t, step = plan.steps.find(s => round3(s.start) <= at && at < round3(s.end));
  if (!step) return;
  const drawn = classicStep(plan, step, fonts, W, H);
  const start = round3(step.start);
  const alpha = !step.fade || at >= round3(step.start + step.fade) ? 1 : (at - start) / step.fade;
  const still = step.fade ? fadeAt(at, start, step.fade, STILL_FPS) : 1;
  if (alpha >= 1 && still >= 1) {
    ctx.drawImage(drawn.settled(), 0, drawn.y0);
    return;
  }
  ctx.save();
  if (drawn.behind) {
    ctx.globalAlpha = still;
    ctx.drawImage(drawn.behind, 0, drawn.y0);
  }
  ctx.globalAlpha = alpha;
  ctx.translate(0, drawn.y0);
  classicLetters(ctx, plan.look, drawn.lines);
  ctx.restore();
}

// What one step of a classic text draws, made once while it shows (only
// the showing step's is kept): the band of the frame it covers (a size past
// its letters' outlined ink above and below), its lines on that band
// ([line, x, baseline]), the pictures behind them (null: none) and, once
// asked, the whole step opaque.
// ponytail: a step with a glow or a box costs 20-40 ms at 1080 x 1920 the
// first time it shows (its blurs and the glow's pixel pass), in a
// software-drawn browser; every later frame about 2 ms. Make the next
// step's drawing ahead of time if a word's first frame stutters.
function classicStep(plan, step, fonts, W, H) {
  const kept = classics.get(plan);
  if (kept && kept.step === step) return kept.drawing;
  const {look} = plan, {size, haloW} = look, measuring = new OffscreenCanvas(1, 1).getContext('2d');
  measuring.font = fontString(look.font, size);
  // The whole text's size from the first word: its box never grows.
  const whole = plan.steps[plan.steps.length - 1];
  const boxes = whole.lines.map((line, i) => {
    const [l, t, r, b] = wordBox(measuring, line), x = Math.trunc(whole.xs[i]), y = whole.ys[i];
    return [x + l - haloW, y + t - haloW, x + r + haloW, y + b + haloW];
  });
  const ink = [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])),
               Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))];
  const y0 = Math.max(0, Math.floor(ink[1] - size)), h = Math.min(H, Math.ceil(ink[3] + size)) - y0;
  const lines = step.lines.map((line, i) => [line, Math.trunc(step.xs[i]), step.ys[i] - y0]);
  let behind = null, settled = null;
  if (look.boxed || look.glowColour) {
    behind = new OffscreenCanvas(W, h);
    if (look.boxed) frostedBox(behind, [ink[0], ink[1] - y0, ink[2], ink[3] - y0], size, look.box);
    if (look.glowColour) glow(behind, lines, look);
  }
  const drawing = {y0, lines, behind, settled() {
    if (!settled) {
      settled = new OffscreenCanvas(W, h);
      const ctx = settled.getContext('2d');
      if (behind) ctx.drawImage(behind, 0, 0);
      classicLetters(ctx, look, lines);
    }
    return settled;
  }};
  classics.set(plan, {step, drawing});
  return drawing;
}

// Each line's halo pass, then its inner outline's pass, at the context's opacity.
function classicLetters(ctx, look, lines) {
  ctx.font = fontString(look.font, look.size);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const fill = cssColour(look.colour);
  for (const [line, x, y] of lines) {
    outlined(ctx, line, x, y, fill, look.haloW, cssColour(look.halo.colour), look.halo.opacity);
    if (look.innerW > 0) outlined(ctx, line, x, y, fill, look.innerW, cssColour(look.strokeColour));
  }
}

// A soft halo of the look's glow colour around the lines: their letters
// outlined as wide as the halo, blurred by a seventh of the size, made 1.4
// times as opaque.
function glow(band, lines, look) {
  const {width, height} = band, mask = new OffscreenCanvas(width, height), m = mask.getContext('2d');
  m.font = fontString(look.font, look.size);
  for (const [line, x, y] of lines) outlined(m, line, x, y, '#fff', look.haloW, '#fff');
  const soft = new OffscreenCanvas(width, height), ctx = soft.getContext('2d', {willReadFrequently: true});
  ctx.filter = `blur(${look.size / 7}px)`;
  ctx.drawImage(mask, 0, 0);
  ctx.filter = 'none';
  const pixels = ctx.getImageData(0, 0, width, height), data = pixels.data;
  for (let i = 3; i < data.length; i += 4) data[i] = Math.min(255, Math.trunc(data[i] * 1.4));
  ctx.putImageData(pixels, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = cssColour(look.glowColour);
  ctx.fillRect(0, 0, width, height);
  band.getContext('2d').drawImage(soft, 0, 0);
}

// A frosted box around `ink` (the letters' outlined ink): padded, rounded
// 0.3 sizes, at the box's opacity, soft edged, lit along its top and
// bottom edges when the box names a line colour.
function frostedBox(band, [x0, y0, x1, y1], size, box) {
  [x0, y0, x1, y1] = [x0 - BOX_PAD[0] * size, y0 - BOX_PAD[1] * size, x1 + BOX_PAD[0] * size, y1 + BOX_PAD[1] * size];
  const ctx = band.getContext('2d');
  ctx.save();
  ctx.filter = `blur(${BOX_SOFTNESS * size}px)`;
  ctx.globalAlpha = roundHalfEven(box.opacity * 255) / 255;
  ctx.fillStyle = cssColour(box.colour);
  roundedBox(ctx, x0, y0, x1, y1, 0.3 * size);
  ctx.restore();
  if (box.line_colour) lightLines(band, [roundHalfEven(y0), roundHalfEven(y1)], (x0 + x1) / 2, (x1 - x0) / 2, size, cssColour(box.line_colour));
}

// A thin line of light along each of `ys`, `half` px either side of
// `middle`, fading out toward its ends, a small diamond in its middle, all
// glowing a little.
function lightLines(band, ys, middle, half, size, colour) {
  const {width, height} = band, lines = new OffscreenCanvas(width, height), ctx = lines.getContext('2d');
  const thick = Math.max(1, roundHalfEven(size / 64)), row = new ImageData(width, 1);
  for (let x = 0; x < width; x++) {
    row.data.fill(255, 4 * x, 4 * x + 3);
    row.data[4 * x + 3] = Math.trunc(clamp(1 - Math.abs(x - middle) / half) ** 0.8 * 235);
  }
  for (const y of ys) for (let r = Math.max(0, y - thick); r < Math.min(height, y + thick + 1); r++) ctx.putImageData(row, 0, r);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = 'source-over';
  const tip = 0.14 * size;
  for (const y of ys) {
    ctx.beginPath();
    ctx.moveTo(middle, y - tip);
    ctx.lineTo(middle + tip, y);
    ctx.lineTo(middle, y + tip);
    ctx.lineTo(middle - tip, y);
    ctx.fill();
  }
  const out = band.getContext('2d');
  out.save();
  out.filter = `blur(${size / 16}px)`;
  out.drawImage(lines, 0, 0);
  out.restore();
  out.drawImage(lines, 0, 0);
}

// ── part labels and reactions ────────────────────────────────────────────────

const TILT = -6;                         // a telop leans 6 degrees clockwise

// A part label's card: per line (`[text, scale, fill, ink]`, colours as
// [r, g, b]) a sticker of its fill rounded 0.32 of its height, its letters
// `size * scale` px in its ink, the box 0.42 of the letters' size past the
// text each side and 0.16 of it past "Ag" above and below; the stickers
// stacked 0.2 sizes apart, centred, over a soft shadow. `fonts`: fontsOf's.
export function labelCard(lines, size, font, fonts) {
  const stickers = lines.map(([text, scale, fill, ink]) => {
    const px = Math.max(8, roundHalfEven(size * scale)), [top, bottom] = fonts.agBox(font, px);
    const padx = 0.42 * px, pady = 0.16 * px;
    const im = new OffscreenCanvas(roundHalfEven(fonts.advance(font, px, text) + 2 * padx), roundHalfEven(bottom - top + 2 * pady));
    const ctx = im.getContext('2d');
    ctx.fillStyle = rgb(fill);
    roundedBox(ctx, 0, 0, im.width - 1, im.height - 1, 0.32 * im.height);
    write(ctx, font, px, text, padx, pady - top, rgb(ink));
    return im;
  });
  return stickerShadow(stack(stickers, roundHalfEven(0.2 * size)), size);
}

// Washi tape: the room past its letters across and up and down (of their
// size), its opacity, how much a strip leans (degrees); outlined letters'
// outline, of their size.
const TAPE_PAD = 0.3, TAPE_ALPHA = 200, TAPE_TILT = -2;
export const LETTER_LINE = 0.075;

// A strip of translucent washi tape w x h px in `colour` ([r, g, b]), its
// ends torn: teeth an eighth of its height deep.
export function tapeStrip(w, h, colour) {
  const im = new OffscreenCanvas(w, h), ctx = im.getContext('2d');
  const tooth = Math.max(4, Math.floor(h / 8)), steps = [...Array(Math.floor(h / tooth) + 1).keys()];
  const left = steps.map(i => [i % 2 ? 0 : tooth, i * tooth]), right = steps.map(i => [w - (i % 2 ? 0 : tooth), i * tooth]);
  ctx.fillStyle = `rgba(${colour.join(', ')}, ${TAPE_ALPHA / 255})`;
  ctx.beginPath();
  [...left, ...right.reverse()].forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.fill();
  return im;
}

// `text` in `px` px letters of `fill` outlined in `outline` on a strip of
// washi tape (`tape`), the strip TAPE_PAD of the letters' size past the
// text and past "Ag", leaning TAPE_TILT degrees ([r, g, b] colours).
export function tapeLine(text, px, font, fonts, tape, fill, outline) {
  const [top, bottom] = fonts.agBox(font, px), pad = TAPE_PAD * px;
  const im = tapeStrip(roundHalfEven(fonts.advance(font, px, text) + 2 * pad), roundHalfEven(bottom - top + 2 * pad), tape);
  const ctx = im.getContext('2d');
  ctx.font = fontString(font, px);
  outlined(ctx, text, pad, pad - top, rgb(fill), roundHalfEven(LETTER_LINE * px), rgb(outline));
  return turned(im, TAPE_TILT);
}

// A part label's card of washi tape strips (`[text, scale, tape, letters,
// outline]` per line, each `size * scale` px letters), centred, 0.2 sizes
// apart. `fonts`: fontsOf's.
export function tapeLabel(lines, size, font, fonts) {
  return stack(lines.map(([text, scale, tape, fill, outline]) =>
    tapeLine(text, Math.max(8, roundHalfEven(size * scale)), font, fonts, tape, fill, outline)), roundHalfEven(0.2 * size));
}

// A part label's card as ONE die-cut sticker (`cutSticker`) leaning as a
// label does: per line (`[text, scale, colour, stickers]`) letters
// `size * scale` px in its colour's name, the sticker in the first line's,
// in the style `stickers`; the lines centred, their lined bands 0.04 sizes
// apart. `fonts`: fontsOf's.
export function cutoutLabel(lines, size, font, fonts) {
  const [, , colour, stickers] = lines[0], bands = [], letters = [];
  let y = 0;
  for (const [text, scale, own] of lines) {
    const px = Math.max(8, roundHalfEven(size * scale)), by = roundHalfEven(CUT_LINE[stickers] * px);
    const [top, foot] = fonts.inkRows(font, px, text), base = y + by - top;
    const left = -textWidth(word => fonts.advance(font, px, word), text, CUT_TRACK * px) / 2;
    bands.push([left, base + top, -left, base + foot, px, by]);
    letters.push(...cutWord(fonts, text, left, base, font, px, cutLineInks(stickers, colour, own), by));
    y = base + foot + by + roundHalfEven(0.04 * size);
  }
  return cutSticker(fonts, size, stickers, colour, bands, letters, {tilt: CUT_LABEL_TILT})[0];
}

// A part label's card per look (the look's `series.look`): what draws it
// (lines, size, font, fonts), and its letters' size on a frame 1080 px on
// its short side.
export const LABEL_CARDS = {sticker: [labelCard, 72], tape: [tapeLabel, 72], cutout: [cutoutLabel, 92]};

// `im` turned `angle` degrees on a canvas grown to hold it, as the desktop
// turns a picture.
function turned(im, angle) {
  const [w, h] = turnedBox(im.width, im.height, angle), out = new OffscreenCanvas(w, h);
  place(out.getContext('2d'), im, w / 2, h / 2, 1, angle);
  return out;
}

// A reaction's card over a soft shadow, as the look draws it (`look`):
// "telop", the telop of the aside (its own font, size, colours and box),
// its translation's smaller telop (`under`: [text, font, size, box])
// tucked under it, toward the frame's edge on `side` ('left' or the
// right); "price_card", a `priceCard`.
export function asideCard(aside, side, look) {
  if (look === 'price_card') return priceCard(aside, side);
  const {size} = aside, im = telop(aside.said, size, aside.font, aside.fill, aside.edge, aside.box);
  let card = im;
  if (aside.under) {
    const [text, font, small, box] = aside.under, below = telop(text, small, font, aside.fill, aside.edge, box);
    const inset = roundHalfEven(0.28 * size), tuck = roundHalfEven(0.42 * size), left = side === 'left';
    card = new OffscreenCanvas(Math.max(im.width, inset + below.width), im.height - tuck + below.height);
    const ctx = card.getContext('2d');
    ctx.drawImage(im, left ? 0 : card.width - im.width, 0);
    ctx.drawImage(below, left ? inset : card.width - below.width - inset, im.height - tuck);
  }
  return shadowed(card, 0.07 * size, 0.55, roundHalfEven(0.07 * size))[0];
}

// `text` in `size` px letters of `fill` with an `edge` outline 0.12 sizes
// wide, over a white halo 0.22 sizes wide, on `box` (its box with the halo
// from its pen on the baseline, [left, top, right, bottom], as the desktop
// measures it: this browser measures some letters a pixel taller), turned
// TILT degrees.
// The counters the edge closes in (the hole of an "a") are filled with the
// edge, as the desktop fills them: the halo showed in them as white specks.
function telop(text, size, font, fill, edge, box) {
  if (!box) throw new Error(`The job carries no measurement of the telop "${text}": export it again.`);
  const [left, top, right, bottom] = box, halo = roundHalfEven(0.22 * size), rim = roundHalfEven(0.12 * size);
  const im = new OffscreenCanvas(right - left, bottom - top), ctx = im.getContext('2d');
  ctx.font = fontString(font, size);
  outlined(ctx, text, -left, -top, '#fff', halo, '#fff');
  const ring = new OffscreenCanvas(im.width, im.height), pen = ring.getContext('2d');
  pen.font = ctx.font;
  outlined(pen, text, -left, -top, '#fff', rim, '#fff');
  outlined(ctx, text, -left, -top, rgb(edge), rim, rgb(edge));
  const holes = enclosed(pen.getImageData(0, 0, ring.width, ring.height).data, ring.width, ring.height);
  const pixels = ctx.getImageData(0, 0, im.width, im.height);
  holes.forEach((hole, i) => { if (hole) pixels.data.set([...edge, 255], 4 * i); });
  ctx.putImageData(pixels, 0, 0);
  ctx.fillStyle = rgb(fill);
  ctx.fillText(text, -left, -top);
  return turned(im, TILT);
}

// The pixels an RGBA picture w x h closes in (its alpha over 96 is solid;
// a flood from outside, side to side, reaches the rest): [w * h] of 0 and
// 1, as the desktop finds a letter's counters.
function holes(rgba, w, h) {
  const W = w + 2, solid = new Uint8Array(W * (h + 2));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) solid[(y + 1) * W + x + 1] = rgba[4 * (y * w + x) + 3] > 96 ? 1 : 0;
  const reached = new Uint8Array(solid.length), todo = [0];
  reached[0] = 1;
  while (todo.length) {
    const i = todo.pop(), x = i % W;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W])
      if (j >= 0 && j < solid.length && !solid[j] && !reached[j]) { reached[j] = 1; todo.push(j); }
  }
  const found = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y + 1) * W + x + 1;
    found[y * w + x] = !solid[i] && !reached[i] ? 1 : 0;
  }
  return found;
}

// `holes` grown 2 px each way.
function enclosed(rgba, w, h) {
  const grow = (src, across) => src.map((_, i) => {
    const x = i % w, y = Math.floor(i / w);
    for (let d = -2; d <= 2; d++) {
      const xx = across ? x + d : x, yy = across ? y : y + d;
      if (xx >= 0 && xx < w && yy >= 0 && yy < h && src[yy * w + xx]) return 1;
    }
    return 0;
  });
  return grow(grow(holes(rgba, w, h), true), false);
}

// Outlined letters (white or the given `fill`, outlined in `outline`,
// LETTER_LINE of the size) on `box`, their box as the desktop measures it.
function outlinedLetters(text, size, font, box, fill, outline) {
  if (!box) throw new Error(`The job carries no measurement of "${text}": export it again.`);
  const [left, top, right, bottom] = box, im = new OffscreenCanvas(right - left, bottom - top), ctx = im.getContext('2d');
  ctx.font = fontString(font, size);
  outlined(ctx, text, -left, -top, fill, roundHalfEven(LETTER_LINE * size), outline);
  return im;
}

const PRICE_CARD_TILT = {left: -4, right: 3};   // a price card leans this way on each side of the frame

// A fluorescent price card cut by hand: the aside's `fill` its colour, a
// thin frame of its `edge` inset 0.14 sizes, white letters outlined in the
// edge with the translation under them, its corners a little off square
// (from its words, `seeded`), leaning to its side, over a soft shadow.
function priceCard(aside, side) {
  const {size} = aside, ink = rgb(aside.edge);
  const lines = [outlinedLetters(aside.said, size, aside.font, aside.box, '#fff', ink)];
  if (aside.under) {
    const [text, font, small, box] = aside.under;
    lines.push(outlinedLetters(text, small, font, box, '#fff', ink));
  }
  const block = stack(lines, roundHalfEven(0.12 * size));
  const w = block.width + 2 * roundHalfEven(0.35 * size), h = block.height + 2 * roundHalfEven(0.3 * size);
  const draw = seeded(textSeed(aside.said)), j = 0.06 * size;
  const corners = [[j, j], [w - j, j], [w - j, h - j], [j, h - j]].map(([x, y]) => [x - j + 2 * j * draw(), y - j + 2 * j * draw()]);
  const im = new OffscreenCanvas(w, h), ctx = im.getContext('2d');
  ctx.fillStyle = rgb(aside.fill);
  ctx.beginPath();
  corners.forEach(([x, y], k) => k ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.fill();
  const inset = roundHalfEven(0.14 * size), line = Math.max(3, roundHalfEven(0.045 * size));
  ctx.fillStyle = ink;
  ctx.fillRect(inset, inset, w - 2 * inset + 1, h - 2 * inset + 1);
  ctx.fillStyle = rgb(aside.fill);
  ctx.fillRect(inset + line, inset + line, w - 2 * (inset + line) + 1, h - 2 * (inset + line) + 1);
  ctx.drawImage(block, Math.floor((w - block.width) / 2), Math.floor((h - block.height) / 2));
  return shadowed(turned(im, PRICE_CARD_TILT[side === 'left' ? 'left' : 'right']), 0.07 * size, 0.55, roundHalfEven(0.07 * size))[0];
}

// Pictures stacked top to bottom, each centred, `gap` px apart (a negative
// gap tucks each into the one above).
function stack(ims, gap) {
  const out = new OffscreenCanvas(Math.max(...ims.map(im => im.width)),
                                  ims.reduce((sum, im) => sum + im.height, 0) + gap * (ims.length - 1));
  const ctx = out.getContext('2d');
  let y = 0;
  for (const im of ims) {
    ctx.drawImage(im, Math.floor((out.width - im.width) / 2), y);
    y += im.height + gap;
  }
  return out;
}
