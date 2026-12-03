// The marks: a red loop or arrow that draws itself onto what it points at,
// and the zoom toward a box. The desktop's geometry and timing, ported (its
// shapes in frame pixels, where it works in 4x supersampled ones). Pure: no DOM.
const CIRCLE_DRAW_S = 0.5, ARROW_DRAW_S = 0.4, HEAD_DRAW_S = 0.16;
const HEAD_START_S = ARROW_DRAW_S * 0.85;   // the head grows once the shaft is nearly there
const ARROW_LENGTH = 0.22;               // of the short side
const CIRCLE_SWEEP = 380, CIRCLE_START = -125;   // a little past a full turn, from upper left
export const ZOOM_AMPLITUDE = 0.35;      // a zoom's punch-in at its peak
const ZOOM_RAMP_S = 0.8;
const APPROACHES = {'above-left': [-1, -1, null], above: [-1, -1, 90], 'above-right': [1, -1, null],
                           left: [-1, -1, 12], right: [1, -1, 12], below: [-1, 1, null]};
const rad = deg => deg * Math.PI / 180;

const easeInOut = x => { x = Math.max(0, Math.min(1, x)); return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2; };

// The eased progress of each part `t` seconds into the drawing: [loop] or [shaft, head].
export function drawProgress(shape, t) {
  if (shape === 'arrow') {
    const head = (t - HEAD_START_S) / HEAD_DRAW_S;
    return [easeInOut(t / ARROW_DRAW_S), head <= 0 ? 0 : easeInOut(head)];
  }
  return [easeInOut(t / CIRCLE_DRAW_S)];
}

export const drawSeconds = shape => shape === 'arrow' ? HEAD_START_S + HEAD_DRAW_S : CIRCLE_DRAW_S;

// The loop's points `progress` of the way round, keeping the degrees past
// its start between `lo` and `hi`, and its stroke width; frame pixels.
export function circlePoints(bbox, progress, [w, h], strokeShare, lo = 0, hi = null) {
  const stroke = Math.min(w, h) * strokeShare, floor = Math.min(w, h) * 0.04;
  const [x0, y0, x1, y1] = [bbox[0] * w, bbox[1] * h, bbox[2] * w, bbox[3] * h];
  let rx = Math.max(floor, (x1 - x0) / 2 * 1.25 + stroke), ry = Math.max(floor, (y1 - y0) / 2 * 1.25 + stroke);
  let cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const pad = stroke * 2.5;
  const left = Math.max(pad, cx - rx), right = Math.min(w - pad, cx + rx);
  const top = Math.max(pad, cy - ry), bottom = Math.min(h - pad, cy + ry);
  [cx, cy, rx, ry] = [(left + right) / 2, (top + bottom) / 2, (right - left) / 2, (bottom - top) / 2];
  const steps = Math.max(2, Math.trunc(360 * progress)), points = [];
  for (let k = 0; k <= steps; k++) {
    const deg = CIRCLE_SWEEP * progress * k / steps;
    if (deg < lo || (hi !== null && deg > hi)) continue;
    const grow = 1 + 0.5 * stroke / Math.max(rx, ry) * deg / 360, a = rad(CIRCLE_START + deg);
    points.push([cx + rx * grow * Math.cos(a), cy + ry * grow * Math.sin(a)]);
  }
  return {points, stroke};
}

// Tail, two control points and tip of the arrow, and its stroke width;
// frame pixels. `aim`: {approach, tilt} from the editor, or null.
export function arrowGeometry(bbox, [w, h], strokeShare, aim = null) {
  const [x0, y0, x1, y1] = [bbox[0] * w, bbox[1] * h, bbox[2] * w, bbox[3] * h];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, stroke = Math.min(w, h) * strokeShare;
  let dx = cx > w / 2 ? -1 : 1, dy = cy > h * 0.35 ? -1 : 1;
  const wide = Math.min(1, Math.max(0, ((x1 - x0) / Math.max(1 / 4, y1 - y0) - 0.7) / 0.6));
  let degrees = 35 + 50 * wide;
  if (aim && Object.hasOwn(APPROACHES, aim.approach)) {
    const [ax, ay, fixed] = APPROACHES[aim.approach];
    [dx, dy] = [ax, ay];
    if (fixed !== null) degrees = fixed;
  }
  const tilt = Number((aim || {}).tilt || 0);
  if (Number.isNaN(tilt)) throw new Error(`an arrow's tilt must be a number, got ${aim.tilt}`);
  const angle = rad(Math.min(90, Math.max(0, degrees + tilt)));
  const ux = dx * Math.cos(angle), uy = dy * Math.sin(angle);
  const exitAt = Math.min((x1 - x0) / 2 / Math.max(Math.abs(ux), 1e-6), (y1 - y0) / 2 / Math.max(Math.abs(uy), 1e-6));
  const tip = [cx + ux * (exitAt + stroke * 1.6), cy + uy * (exitAt + stroke * 1.6)];
  const length = Math.min(w, h) * ARROW_LENGTH;
  const tail = [tip[0] + ux * length, tip[1] + uy * length];
  const [px, py] = [-uy, ux];
  const c1 = [tail[0] - ux * length * 0.35 + px * length * 0.22, tail[1] - uy * length * 0.35 + py * length * 0.22];
  const c2 = [tip[0] + ux * length * 0.30, tip[1] + uy * length * 0.30];
  return {tail, c1, c2, tip, stroke};
}

function cubic(p0, p1, p2, p3, u) {
  const a = (1 - u) ** 3, b = 3 * (1 - u) ** 2 * u, c = 3 * (1 - u) * u ** 2, d = u ** 3;
  return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]];
}

// The arrow `drawOn` of the way along its shaft, and its head's two arms
// `headOn` grown: {shaft: points, arms: [[tip, end], [tip, end]], stroke}.
export function arrowStrokes(bbox, drawOn, headOn, size, strokeShare, aim = null) {
  const {tail, c1, c2, tip, stroke} = arrowGeometry(bbox, size, strokeShare, aim);
  const shaft = drawOn > 0 ? Array.from({length: 161}, (_, k) => cubic(tail, c1, c2, tip, drawOn * k / 160)) : [];
  const arms = [];
  if (drawOn > 0 && headOn > 0) {
    const near = cubic(tail, c1, c2, tip, 0.97), ang = Math.atan2(tip[1] - near[1], tip[0] - near[0]);
    const arm = stroke * 3.4 * headOn;
    for (const side of [-1, 1]) {
      const a = ang + Math.PI - side * rad(40);
      arms.push([tip, [tip[0] + arm * Math.cos(a), tip[1] + arm * Math.sin(a)]]);
    }
  }
  return {shaft, arms, stroke};
}

// A zoom's punch-in at output second t: [zoom, x, y], the window's
// top-left in pixels of a w x h frame, toward the middle of `bbox`.
export function markZoom(item, start, end, t, [w, h]) {
  const amplitude = Number(item.amplitude || ZOOM_AMPLITUDE);
  const clip = v => Math.max(0, Math.min(1, v));
  const z = 1 + amplitude * clip((t - start) / ZOOM_RAMP_S) * clip((end - t) / ZOOM_RAMP_S);
  const [x0, y0, x1, y1] = item.bbox, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return [z, Math.max(0, Math.min(w - w / z, cx * w - w / z / 2)), Math.max(0, Math.min(h - h / z, cy * h - h / z / 2))];
}

// Whether a mark's middle sits under a blur while it shows from t: the blur wins.
export function underBlur(item, t, blurs) {
  if (!item.bbox) return false;
  const cx = (item.bbox[0] + item.bbox[2]) / 2, cy = (item.bbox[1] + item.bbox[3]) / 2;
  const end = t + Number(item.duration || 4);
  return blurs.some(b => b.start < end && b.end > t && b.box[0] <= cx && cx <= b.box[2] && b.box[1] <= cy && cy <= b.box[3]);
}
