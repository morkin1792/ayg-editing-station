// Where the faces are in each second of the video: the faces found in the
// footage (per collection second, shares of each clip's frame, `data/faces.json`)
// mapped through what that second shows, the clip's turn and framing. What
// the captions, the texts, the blurs and the push-in keep to. The desktop's
// rules, ported. Pure: no DOM.
import {frameMode} from './reframe.js';

const MIDDLE = [0.1, 0.9];               // the width a centred block spans

// A picture of `clip` [w, h] fitted (scaled down, padded) in an `out` frame, as shares of the frame.
function fitRect([cw, ch], [w, h]) {
  const scale = Math.min(w / cw, h / ch), dw = cw * scale / w, dh = ch * scale / h;
  return [(1 - dw) / 2, (1 - dh) / 2, (1 + dw) / 2, (1 + dh) / 2];
}

// The part of a wider picture a follow crop centred at `centre` shows, as shares of the picture.
export function followWindow([cw, ch], [w, h], centre) {
  const width = (w / h) / (cw / ch), x0 = Math.min(Math.max(centre - width / 2, 0), 1 - width);
  return [x0, 0, x0 + width, 1];
}

function turned([x0, y0, x1, y1], rotate) {
  if (rotate === 90) return [1 - y1, x0, 1 - y0, x1];
  if (rotate === 270) return [y0, 1 - x1, y1, 1 - x0];
  if (rotate === 180) return [1 - x1, 1 - y1, 1 - x0, 1 - y0];
  return [x0, y0, x1, y1];
}
const mirrored = ([x0, y0, x1, y1]) => [1 - x1, y0, 1 - x0, y1];

// Boxes of the clip's frame as the video shows them: a quarter turn first,
// then the `window` of the picture over `rect` of the frame, then a half turn and a mirror.
export function placed(boxes, seg, window, rect) {
  const rotate = Number(seg.rotate || 0), mirror = !!seg.mirror, quarter = rotate === 90 || rotate === 270;
  const out = [];
  for (let box of boxes) {
    if (quarter) { box = turned(box, rotate); if (mirror) box = mirrored(box); }
    const [wx0, wy0, wx1, wy1] = window;
    const x0 = Math.max(box[0], wx0), y0 = Math.max(box[1], wy0), x1 = Math.min(box[2], wx1), y1 = Math.min(box[3], wy1);
    if (x1 <= x0 || y1 <= y0) continue;
    const [rx0, ry0, rx1, ry1] = rect, sx = (rx1 - rx0) / (wx1 - wx0), sy = (ry1 - ry0) / (wy1 - wy0);
    box = [rx0 + (x0 - wx0) * sx, ry0 + (y0 - wy0) * sy, rx0 + (x1 - wx0) * sx, ry0 + (y1 - wy0) * sy];
    if (!quarter) { box = turned(box, rotate); if (mirror) box = mirrored(box); }
    out.push(box);
  }
  return out;
}

// A box as the video shows it (shares of the frame) back to shares of the
// clip's frame as filmed: `placed` undone, step by step in reverse (its
// half turn and mirror of the framed picture, the window shown over
// `rect`, its quarter turn and mirror), kept inside the picture.
export function unplaced(box, seg, [wx0, wy0, wx1, wy1], [rx0, ry0, rx1, ry1]) {
  const rotate = Number(seg.rotate || 0), mirror = !!seg.mirror, quarter = rotate === 90 || rotate === 270;
  if (!quarter) { if (mirror) box = mirrored(box); box = turned(box, rotate); }      // 0 or 180: each undoes itself
  const sx = (rx1 - rx0) / (wx1 - wx0), sy = (ry1 - ry0) / (wy1 - wy0);
  box = [wx0 + (box[0] - rx0) / sx, wy0 + (box[1] - ry0) / sy, wx0 + (box[2] - rx0) / sx, wy0 + (box[3] - ry0) / sy];
  if (quarter) { if (mirror) box = mirrored(box); box = turned(box, 360 - rotate); }
  return box.map(v => Math.min(1, Math.max(0, v)));
}

// Per second of the video, the faces it shows at that second's middle.
// `framing(seg, t)` is [window, rect] for `seg` showing collection second `t`.
export function outputFaces(remap, faces, framing) {
  const total = remap.outputDuration(), out = [];
  for (let second = 0; second < Math.ceil(total - 1e-9); second++) {
    const t = Math.min(second + 0.5, total);
    const [, seg] = remap.segmentAt(t), source = remap.outputToSource(t);
    const found = Math.trunc(source) >= 0 && Math.trunc(source) < faces.length ? faces[Math.trunc(source)] : [];
    out.push(found.length ? placed(found, seg, ...framing(seg, source)) : []);
  }
  return out;
}

// (top, bottom) of each box a centred block would meet.
export const middleBands = boxes => boxes.filter(([x0, , x1]) => x0 < MIDDLE[1] && MIDDLE[0] < x1).map(([, y0, , y1]) => [y0, y1]);

// Whether a centred block over `band` meets any of `boxes`.
export const covers = ([top, bottom], boxes) => middleBands(boxes).some(([y0, y1]) => y0 < bottom && top < y1);

// [window, rect] of a segment of a clip: a quarter-turned clip fitted
// whole, a followed one cropped round `centre` over the whole frame, any
// other fitted. `centre` is null where the clip is not followed.
export function framing(clip, out, seg, centre) {
  const rotate = Number(seg.rotate || 0);
  if (rotate === 90 || rotate === 270) return [[0, 0, 1, 1], fitRect([clip[1], clip[0]], out)];
  if (centre != null && frameMode(clip, out) === 'follow') return [followWindow(clip, out, centre), [0, 0, 1, 1]];
  return [[0, 0, 1, 1], fitRect(clip, out)];
}
