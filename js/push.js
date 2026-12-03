// The slow push-in between big cuts, centred on the stretch's face, and
// where the faces then sit (what the captions and texts keep clear of):
// the desktop's rule, ported. A big cut jumps at least `rules.big_cut_s`
// in the footage or into another clip; between two, the picture pushes in
// evenly by `rules.push_in`, starting already zoomed (up to
// `rules.frame_zoom_max`) when the face sits low. Pure: no DOM.
import {clamp01} from './geometry.js';
import {isHold, roundHalfEven} from './remap.js';

const NO_FACE = [0.5, 0.42];             // where it centres with no face found
const FACE_Y = 0.42;                     // the highest a face's centre needs to sit


// Whether going from clip `a` to clip `b` is a big cut. `starts`: the
// collection seconds where each clip after the first begins.
function big(a, b, starts) {
  if (Math.abs(Number(b.source_start) - Number(a.source_end)) >= starts.bigCutS) return true;
  const after = x => starts.list.filter(s => s <= x).length;     // bisect_right
  return after(Number(a.source_end) - 1e-3) !== after(Number(b.source_start) + 1e-3);
}

export function bigCutStarts(timeline, starts) {
  const out = [];
  let previous = null;
  timeline.forEach((seg, i) => {
    if (isHold(seg)) return;
    if (previous && big(previous, seg, starts)) out.push(i);
    previous = seg;
  });
  return out;
}

function frameZoom(cy, rules) {
  const cap = rules.frame_zoom_max || 1;
  if (cy <= FACE_Y || cap <= 1) return 1;
  return Math.min(cap, (1 - FACE_Y) / (1 - cy));
}

function faceCentre(faces, start, end) {
  const centres = [];
  for (let second = Math.trunc(start); second < Math.min(faces.length, Math.trunc(end) + 1); second++) {
    if (!faces[second].length) continue;
    const area = b => (b[2] - b[0]) * (b[3] - b[1]);
    const [x0, y0, x1, y1] = faces[second].reduce((best, b) => area(b) > area(best) ? b : best);
    centres.push([(x0 + x1) / 2, (y0 + y1) / 2]);
  }
  if (!centres.length) return NO_FACE;
  const xs = centres.map(c => c[0]).sort((a, b) => a - b), ys = centres.map(c => c[1]).sort((a, b) => a - b);
  return [xs[xs.length >> 1], ys[ys.length >> 1]];
}

// [[start, end, zoom at start, zoom at end, cx, cy]] in output seconds, one
// per stretch between big cuts; [] when nothing would move. `clipStarts`:
// the collection seconds where each clip after the first begins.
export function pushPlan(timeline, remap, faces, clipStarts, rules) {
  const push = rules.push_in || 1;
  if (!timeline.length) return [];
  const starts = {list: [...clipStarts].sort((a, b) => a - b), bigCutS: rules.big_cut_s};
  const edges = [0, ...bigCutStarts(timeline, starts), timeline.length];
  const plan = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    const start = remap.segmentOutputRange(edges[k])[0], end = remap.segmentOutputRange(edges[k + 1] - 1)[1];
    const [cx, cy] = faceCentre(faces, start, end), base = frameZoom(cy, rules);
    plan.push([start, end, base, base * push, cx, cy]);
  }
  return plan.some(p => p[3] > 1) ? plan : [];
}

// [zoom, cx, cy] at output second t.
function zoomAt(plan, t) {
  for (const [start, end, z0, z1, cx, cy] of plan)
    if (start <= t && t < end) return [z0 + (z1 - z0) * (t - start) / Math.max(end - start, 1e-3), cx, cy];
  return [1, ...NO_FACE];
}

// The zoomed window's top-left (shares), kept inside the frame: the face
// centred across and lifted to FACE_Y (held where it is when higher). The
// desktop states this placement twice, as here: in shares for where the
// faces sit, and in whole pixels for its crop (`pushAt` follows that one).
function pushWindow(z, cx, cy) {
  return [Math.min(Math.max(cx - 0.5 / z, 0), 1 - 1 / z), Math.min(Math.max(cy - Math.min(cy, FACE_Y) / z, 0), 1 - 1 / z)];
}

// `faces` as they sit in the pushed-in picture.
export function zoomedFaces(faces, plan) {
  return faces.map((boxes, second) => {
    const [z, cx, cy] = zoomAt(plan, second + 0.5);
    if (z <= 1) return boxes;
    const [wx, wy] = pushWindow(z, cx, cy);
    return boxes.map(([x0, y0, x1, y1]) => [clamp01((x0 - wx) * z), clamp01((y0 - wy) * z), clamp01((x1 - wx) * z), clamp01((y1 - wy) * z)]);
  });
}

// `x` to `n` decimals as the desktop writes a number into its filter
// expression (Python's format: halves to the even neighbour; a double is
// exactly halfway only where x * 2^(n + 1) is whole).
const written = (x, n) => Number.isInteger(x * 2 ** (n + 1)) ? roundHalfEven(x * 10 ** n) / 10 ** n : Number(x.toFixed(n));

// The line through `points` at t as the desktop's filter expression
// evaluates it: halved at each level, extended before the first point, held
// after the last, with the numbers written the way the expression writes
// them (breakpoints to 3 decimals, values to 4, slopes to 6).
function piecewise(points, t) {
  if (points.length === 1) return written(points[0][1], 4);
  if (points.length === 2) {
    const [[t0, c0], [t1, c1]] = points;
    const slope = (c1 - c0) / Math.max(t1 - t0, 1e-3);
    return t < written(t1, 3) ? written(c0, 4) + written(slope, 6) * (t - written(t0, 3)) : written(c1, 4);
  }
  const mid = points.length >> 1;
  return t < written(points[mid][0], 3) ? piecewise(points.slice(0, mid + 1), t) : piecewise(points.slice(mid), t);
}

// The push-in at output second t as the desktop's zoompan crops a W x H
// frame at that frame: [zoom, x, y, w, h] in whole pixels, the window then
// scaled to the whole frame. The zoom is held to 1 to 10; the window's
// size is the frame's over the zoom cut down to whole pixels; its
// top-left, the face centred across and lifted by the zoompan's own lift
// line (between two stretches it runs from one stretch's lift to the
// next's, as the centre does), kept inside the frame, cut down to whole
// pixels and then, with `even`, to even ones: the zoompan crops the
// picture's colour with it, stored per two by two pixels unless a drawn
// mark under the push-in turned the frames RGB or 4:4:4 first (no
// chroma subsampling).
export function pushAt(plan, t, fps, [W, H], even) {
  const [line, cx, cy, lift] = pushFrame(plan, t, fps), z = Math.min(Math.max(line, 1), 10);
  const w = Math.trunc(W * (1 / z)), h = Math.trunc(H * (1 / z)), mask = even ? ~1 : ~0;
  const corner = (at, size, inside) =>
    Math.trunc(Math.min(Math.max(Math.min(Math.max(at, 0), size - size / z), 0), Math.max(size - inside, 0))) & mask;
  return [z, corner(cx * W - W / z / 2, W, w), corner(cy * H - lift * H / z, H, h), w, h];
}

// [zoom, cx, cy, lift] the desktop's zoompan uses at output second t: each
// stretch ramps from its start to its last frame, and a big cut starts the
// next stretch fresh. The window drawn is (cx * W - W / zoom / 2, cy * H -
// lift * H / zoom), kept inside the frame, W / zoom by H / zoom.
export function pushFrame(plan, t, fps) {
  const zs = [], cxs = [], cys = [], lifts = [];
  for (const [start, end, z0, z1, cx, cy] of plan) {
    const last = Math.max(start, end - 1 / fps), lift = Math.min(cy, FACE_Y);
    zs.push([start, z0], [last, z1]);
    cxs.push([start, cx], [last, cx]);
    cys.push([start, cy], [last, cy]);
    lifts.push([start, lift], [last, lift]);
  }
  return [zs, cxs, cys, lifts].map(points => piecewise(points, t));
}
