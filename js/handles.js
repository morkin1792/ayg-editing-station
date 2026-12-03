// What can be grabbed on the preview and how a drag changes it, in the
// video's pixels (the preview scales them). A layer is {kind, id, box,
// tilt?, pivot?}: `box` [x0, y0, x1, y1] as drawn unturned, turned by
// `tilt` degrees (clockwise) about `pivot`. Pure: no DOM.
const SELECTABLE = new Set(['text', 'image', 'broll', 'highlight', 'zoom', 'blur', 'caption', 'label']);

// A point turned by -tilt about pivot: where it lies in a turned box's own
// frame (turned by +tilt: where a point of that frame shows).
export function unturned([x, y], tilt, [px, py]) {
  const a = -tilt * Math.PI / 180, dx = x - px, dy = y - py;
  return [px + dx * Math.cos(a) - dy * Math.sin(a), py + dx * Math.sin(a) + dy * Math.cos(a)];
}

// The topmost selectable layer under (x, y), or null.
export function hitTest(layers, x, y) {
  for (let k = layers.length - 1; k >= 0; k--) {
    const layer = layers[k];
    if (!SELECTABLE.has(layer.kind)) continue;
    const [ux, uy] = layer.tilt ? unturned([x, y], layer.tilt, layer.pivot) : [x, y];
    const [x0, y0, x1, y1] = layer.box;
    if (ux >= x0 && ux <= x1 && uy >= y0 && uy <= y1) return layer;
  }
  return null;
}

// A box's handles: its four corners, and for a text that can turn
// (`kind` 'turnable') a round one `reach` above its top middle.
export function handlesOf([x0, y0, x1, y1], kind, reach = 40) {
  const out = [{name: 'nw', x: x0, y: y0}, {name: 'ne', x: x1, y: y0}, {name: 'sw', x: x0, y: y1}, {name: 'se', x: x1, y: y1}];
  if (kind === 'turnable') out.push({name: 'tilt', x: (x0 + x1) / 2, y: y0 - reach});
  return out;
}

// `box` after a drag of (dx, dy) on `handle`: 'move' keeps its size; a
// corner moves that corner, the opposite one fixed, keeping the aspect
// when `aspect` (the larger pull wins), never under `min` a side.
export function dragBox([x0, y0, x1, y1], handle, dx, dy, {aspect = false, min = 8} = {}) {
  if (handle === 'move') return [x0 + dx, y0 + dy, x1 + dx, y1 + dy];
  const west = handle.includes('w'), north = handle.includes('n');
  const w = x1 - x0, h = y1 - y0, fx = west ? x1 : x0, fy = north ? y1 : y0;
  let nw = Math.max(min, w + (west ? -dx : dx)), nh = Math.max(min, h + (north ? -dy : dy));
  if (aspect) { const s = Math.max(nw / w, nh / h, min / Math.min(w, h)); nw = w * s; nh = h * s; }
  const nx = west ? fx - nw : fx, ny = north ? fy - nh : fy;
  return [nx, ny, nx + nw, ny + nh];
}

// Where an arrow press puts an item: from its stored place (`placed`,
// {x, y} shares kept to three decimals; null when it is not placed yet,
// then from `drawn`, the place it is drawn at) by `n` pixels of the video
// each way the arrow points ([sx, sy], each -1, 0 or 1), never less than
// one stored step: a pixel of a 1920-high frame is about half of one.
export const NUDGE_STEP = 0.001;
export function nudged(placed, drawn, [sx, sy], n, W, H) {
  const {x, y} = placed || drawn;
  return {x: x + sx * Math.max(n / W, NUDGE_STEP), y: y + sy * Math.max(n / H, NUDGE_STEP)};
}

// The tilt (degrees, clockwise from straight up, to a half degree) of a
// handle dragged to (x, y) around `pivot`.
export function tiltAt([px, py], [x, y]) {
  return Math.round(Math.atan2(x - px, py - y) * 180 / Math.PI * 2) / 2;
}

// Where a moved box snaps, by the renderer's own margins: the texts' side
// margin and top safe line, the pictures' margin, the frame's middle, the
// caption block's top (`captionTop`, null when no caption shows).
export function marginSnaps(W, H, look, captionTop) {
  const side = look.text.side_margin * W, top = look.text.top_safe * H, m = look.overlay.margin;
  const x = [{v: side, label: 'left margin'}, {v: W - side, label: 'right margin'}, {v: W / 2, label: 'middle across'},
             {v: m, label: 'picture margin'}, {v: W - m, label: 'picture margin'}];
  const y = [{v: top, label: 'top safe line'}, {v: H / 2, label: 'middle down'},
             {v: m, label: 'picture margin'}, {v: H - m, label: 'picture margin'}];
  if (captionTop !== null) y.push({v: captionTop, label: 'caption top'});
  return {x, y};
}

// `box` moved onto the nearest snap within `tolerance` on each axis (its
// near edge, its middle or its far edge), and the snaps' names.
export function snapBox(box, snaps, tolerance) {
  const out = [...box], labels = [];
  for (const [axis, a, b] of [['x', 0, 2], ['y', 1, 3]]) {
    let best = null;
    for (const edge of [box[a], (box[a] + box[b]) / 2, box[b]])
      for (const snap of snaps[axis])
        if (Math.abs(snap.v - edge) <= tolerance && (!best || Math.abs(snap.v - edge) < Math.abs(best.shift)))
          best = {shift: snap.v - edge, label: snap.label};
    if (best) { out[a] += best.shift; out[b] += best.shift; labels.push(best.label); }
  }
  return {box: out, labels};
}
