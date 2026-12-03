// Where pictures land on the frame, by the desktop renderer's rules: a
// picture's size and corner (kept above the captions), or the place it was
// dragged to. Pixels.
import {roundHalfEven} from './remap.js';
import {isPlaced} from './textlayout.js';

const THIN_CAP = 1.5;                 // no side spans more than this times the size (thin pictures)

// `v` held inside [lo, hi]; clamp01 inside the frame's 0..1.
export const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));
export const clamp01 = v => clamp(v, [0, 1]);

// A picture's size: between 0.1 and 0.8 of the frame, three decimals.
export const clampSize = v => roundHalfEven(Math.min(0.8, Math.max(0.1, Number(v) || 0.1)) * 1000) / 1000;

function cornerXY(pos, W, H, ew, eh, margin, safeY) {
  const x = pos.endsWith('left') ? margin : Math.max(margin, W - ew - margin);
  let y;
  if (pos.startsWith('top')) y = margin;
  else {
    y = Math.max(margin, H - eh - margin);
    if (safeY !== null) y = Math.min(y, Math.max(margin, safeY - eh));
  }
  return [Math.trunc(x), Math.trunc(y)];
}

// Equal-area fit: the picture covers the area a 16:9 picture of `size`
// would, thin sources capped, never past the frame minus the margin and
// never bigger than its own pixels unless the channel upscales.
export function overlayGeometry(size, position, srcW, srcH, hasAlpha, W, H, overlay) {
  size = clampSize(size);
  const margin = overlay.margin;
  const borderless = hasAlpha && !overlay.fill_white;
  const bt = borderless ? 0 : overlay.borders.reduce((sum, [width]) => sum + Math.max(0, width), 0);
  let dw, dh;
  if (srcW > 0 && srcH > 0) {
    const aspect = srcW / srcH, area = (W * size) * (H * size);
    const tw = Math.sqrt(area * aspect), th = Math.sqrt(area / aspect);
    const spanW = Math.max(1, W - 2 * margin - 2 * bt), spanH = Math.max(1, H - 2 * margin - 2 * bt);
    const thin = size * THIN_CAP;
    const fit = Math.min(1, thin * W / tw, thin * H / th, spanW / tw, spanH / th);
    const boxW = roundHalfEven(tw * fit), boxH = roundHalfEven(th * fit);
    const scales = [boxW / srcW, boxH / srcH];
    if (!overlay.upscale) scales.push(1);
    const sf = Math.min(...scales);
    dw = Math.max(1, roundHalfEven(srcW * sf));
    dh = Math.max(1, roundHalfEven(srcH * sf));
  } else {
    dw = Math.trunc(W * size);
    dh = Math.trunc(H * size);
  }
  if (isPlaced(position)) {
    // Dragged: its bordered element's top-left where it was put ({x, y},
    // shares of the frame), inside the margins.
    const ew = dw + 2 * bt, eh = dh + 2 * bt;
    return {x: Math.max(margin, Math.min(W - ew - margin, roundHalfEven(position.x * W))),
            y: Math.max(margin, Math.min(H - eh - margin, roundHalfEven(position.y * H))), dw, dh, bt};
  }
  const safeY = overlay.subtitle_y === null ? null : Math.trunc(H * overlay.subtitle_y) - 20;
  const pos = String(position || 'bottom_right').toLowerCase().replace('-', '_');
  const [x, y] = cornerXY(pos, W, H, dw + 2 * bt, dh + 2 * bt, margin, safeY);
  return {x, y, dw, dh, bt};
}
