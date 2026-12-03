// A mark drawn as the desktop draws it: a red loop or arrow drawing itself
// on, bordered and shadowed, its border dark or white by the frame under
// it. Shapes the desktop draws on whole pixels, both end pixels included,
// are drawn here over the same pixels; its blurs are Gaussians of the same
// sigma.
import {arrowStrokes, circlePoints, drawProgress, drawSeconds} from './marks.js';
import {rgb} from './paint.js';
import {roundHalfEven} from './remap.js';

const SHADOW_BLUR = 5, SHADOW_OFFSET = [3, 5], SHADOW_ALPHA = 0.55;   // a mark's drop shadow, at 1080 px
const DARK_BORDER = [24, 24, 24], LIGHT_BORDER = [255, 255, 255];
const END_FROM = 300, START_TO = 60;     // a loop's end (past 300 degrees) laid over its start (its first 60)
const START_GROW = 2;                    // the start's area grown this many px, then softened 1 px
const shapeOf = item => item.shape || 'circle';

// A mark (`item`: its shape, box and aim) `local` seconds into its drawing,
// on `ctx` (a frame of `size` [w, h]), its border in `border` ([r, g, b]);
// `marks`: the job's colour, stroke widths and border width. Drawn as the
// desktop's clip of it shows it at `fps`: the clip's frame at `local`, its
// last frame (the finished mark) held after; its fade-out at the end of its
// window is the caller's (the context's opacity). The stroke is the red line,
// round at its joins and ends; under it its border, the same line wider by
// twice the border width each side; under both a soft black shadow of the
// border's shape, a little right and down. Where a loop's end crosses its
// start, the end is drawn again on top, with its own border and shadow,
// kept only over the start, as a second stroke of a marker would sit. A
// finished mark is drawn once and kept in `kept` (an object the caller
// holds while the mark shows) for the frames after.
export function markLayer(ctx, item, local, size, border, marks, fps, kept = {}) {
  const shape = shapeOf(item), last = Math.ceil(drawSeconds(shape) * fps);
  const frame = Math.min(Math.floor(local * fps + 1e-6), last);
  const key = frame === last && JSON.stringify([shape, item.bbox, item.approach, item.tilt, size, border, marks]);
  let drawn = key && kept.key === key ? kept.drawn : null;
  if (!drawn) {
    drawn = markDrawing(item, frame / fps, size, border, marks);
    if (key) Object.assign(kept, {key, drawn});
  }
  if (drawn) ctx.drawImage(drawn.canvas, drawn.x, drawn.y);
}

// The colour of a mark's border: dark on light footage, white on dark, by
// the job's `light` (the project's Footage row), the same for every mark.
export const borderColour = marks => marks.light === 'light' ? DARK_BORDER : LIGHT_BORDER;

// The lines of a mark t seconds into its drawing ({paths, stroke}, frame
// pixels): the arrow's shaft and its head's two arms, or the loop (only its
// degrees past the start between `lo` and `hi`). A loop not yet started
// draws nothing: its path is then three points on one spot, which a canvas
// never strokes either, so this only spares making its canvases.
function markPaths(item, t, size, marks, lo = 0, hi = null) {
  const shape = shapeOf(item), share = marks.stroke[shape], progress = drawProgress(shape, t);
  if (shape === 'arrow') {
    const {shaft, arms, stroke} = arrowStrokes(item.bbox, ...progress, size, share, item);
    return {paths: [shaft, ...arms], stroke};
  }
  const {points, stroke} = circlePoints(item.bbox, progress[0], size, share, lo, hi);
  return {paths: progress[0] > 0 ? [points] : [], stroke};
}

// The whole pixels [x0, y0, x1, y1] the lines `paths` cover `reach` px
// round, inside the frame; null when they draw nothing.
function markBox(paths, reach, [w, h]) {
  const points = paths.filter(path => path.length >= 2).flat();
  if (!points.length) return null;
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const box = [Math.max(0, Math.floor(Math.min(...xs) - reach)), Math.max(0, Math.floor(Math.min(...ys) - reach)),
               Math.min(w, Math.ceil(Math.max(...xs) + reach)), Math.min(h, Math.ceil(Math.max(...ys) + reach))];
  return box[0] < box[2] && box[1] < box[3] ? box : null;
}

// Each line of `paths` (two points at least) stroked `width` px wide, round at its joins and ends.
function strokePaths(ctx, paths, width) {
  ctx.lineWidth = width;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const path of paths) {
    if (path.length < 2) continue;
    ctx.moveTo(...path[0]);
    for (const p of path.slice(1)) ctx.lineTo(...p);
  }
  ctx.stroke();
}

// A mark's drawing t seconds in: {canvas, x, y} over the part of the frame
// it covers, its shadow included, or null when nothing is drawn yet.
function markDrawing(item, t, size, border, marks) {
  const wide = 1 + 2 * marks.border, scale = Math.min(...size) / 1080;
  const [dx, dy] = SHADOW_OFFSET.map(v => roundHalfEven(v * scale));
  const whole = markPaths(item, t, size, marks);
  const glow = marks.glow ? 3 * marks.glow[0] * scale : 0;
  const box = markBox(whole.paths, whole.stroke * wide / 2 + 3 * SHADOW_BLUR * scale + Math.max(dx, dy) + glow, size);
  if (!box) return null;
  const [x0, y0, x1, y1] = box, region = () => {
    const canvas = new OffscreenCanvas(x1 - x0, y1 - y0), ctx = canvas.getContext('2d');
    ctx.translate(-x0, -y0);
    return [canvas, ctx];
  };
  const layer = (ctx, {paths, stroke}) => {
    // The shadow: the border's shape as the frame shows it (what lies past
    // the frame's edge casts none), blurred, then moved.
    const [shape, shapeCtx] = region();
    strokePaths(shapeCtx, paths, stroke * wide);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.filter = `blur(${SHADOW_BLUR * scale}px)`;
    ctx.globalAlpha = SHADOW_ALPHA;
    ctx.drawImage(shape, dx, dy);
    ctx.restore();
    ctx.strokeStyle = rgb(border);
    strokePaths(ctx, paths, stroke * wide);
    ctx.strokeStyle = rgb(marks.colour);
    strokePaths(ctx, paths, stroke);
  };
  const [canvas, ctx] = region();
  layer(ctx, whole);
  const end = shapeOf(item) === 'circle' && markPaths(item, t, size, marks, END_FROM);
  if (end && markBox(end.paths, 0, size)) {
    const [over, octx] = region(), start = markPaths(item, t, size, marks, 0, START_TO);
    layer(octx, end);
    octx.globalCompositeOperation = 'destination-in';
    octx.filter = 'blur(1px)';
    strokePaths(octx, start.paths, start.stroke * wide + 2 * START_GROW);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(over, 0, 0);
  }
  return {canvas: marks.glow ? glowing(canvas, marks, scale) : canvas, x: x0, y: y0};
}

// `canvas` over a soft glow of the stroke's colour: its whole drawing
// blurred (`marks.glow`: the blur on a 1080 px short side, the opacity).
function glowing(canvas, marks, scale) {
  const [blur, opacity] = marks.glow, out = new OffscreenCanvas(canvas.width, canvas.height), ctx = out.getContext('2d');
  ctx.filter = `blur(${blur * scale}px)`;
  ctx.drawImage(canvas, 0, 0);
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = rgb(marks.colour);
  ctx.fillRect(0, 0, out.width, out.height);
  const glow = out, done = new OffscreenCanvas(canvas.width, canvas.height), dctx = done.getContext('2d');
  dctx.globalAlpha = opacity;
  dctx.drawImage(glow, 0, 0);
  dctx.globalAlpha = 1;
  dctx.drawImage(canvas, 0, 0);
  return done;
}
