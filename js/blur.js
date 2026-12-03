// A private screen's blur as the desktop blurs its video: a box blur run
// twice across and twice down, in the video's colours. Pure: no DOM.
import {fromYcc, toYcc} from './wash.js';

// A box blur of `radius` run twice across, then twice down, over the
// picture in `imageData` ({data, width, height}, RGBA, changed in place),
// as the desktop blurs its video: in its video colours, the brightness at
// full size and the colour at half size each way, so the colour spreads
// twice as far as the brightness. Each pass is a running sum in 16-bit
// fixed point rounded down to whole steps, the picture mirrored past its
// edges (its edge pixel repeated).
export function boxBlur(imageData, radius) {
  const {data, width: w, height: h} = imageData, cw = Math.ceil(w / 2), ch = Math.ceil(h / 2);
  const luma = new Uint8Array(w * h), blue = new Float64Array(cw * ch), red = new Float64Array(cw * ch);
  const count = new Uint8Array(cw * ch), ycc = new Float64Array(3);
  for (let row = 0, k = 0; row < h; row++)
    for (let x = 0; x < w; x++, k++) {
      // The colour of each 2 x 2 pixels: the mean of theirs.
      const c = (row >> 1) * cw + (x >> 1);
      toYcc(data[4 * k], data[4 * k + 1], data[4 * k + 2], ycc);
      luma[k] = Math.round(ycc[0]);
      blue[c] += ycc[1];
      red[c] += ycc[2];
      count[c]++;
    }
  const [cb, cr] = [blue, red].map(sums => {
    const plane = new Uint8Array(sums.length);
    for (let c = 0; c < sums.length; c++) plane[c] = Math.round(sums[c] / count[c]);
    return plane;
  });
  for (const [plane, pw, ph] of [[luma, w, h], [cb, cw, ch], [cr, cw, ch]]) {
    boxAcross(plane, pw, ph, radius);
    boxDown(plane, pw, ph, radius);
  }
  for (let row = 0, k = 0; row < h; row++)
    for (let x = 0; x < w; x++, k++) {
      const c = (row >> 1) * cw + (x >> 1);
      fromYcc(luma[k], cb[c], cr[c], data, 4 * k);
    }
}

// One pass's weight (1 / (2r + 1) in 16-bit fixed point), and where a
// position past either end of `length` values reads (mirrored, the end
// value repeated).
const boxWeight = r => Math.floor(((1 << 16) + r) / (2 * r + 1));
const mirrored = (x, length) => x < 0 ? -x - 1 : x >= length ? 2 * length - x - 1 : x;

// Two passes of the box across each row of `plane` (w x h values).
function boxAcross(plane, w, h, r) {
  const inv = boxWeight(r), line = new Uint8Array(w);
  for (let row = 0; row < h * w; row += w)
    for (let pass = 0; pass < 2; pass++) {
      line.set(plane.subarray(row, row + w));
      let sum = line[r];
      for (let x = 0; x < r; x++) sum += 2 * line[x];
      sum = sum * inv + (1 << 15);
      for (let x = 0; x < w; x++) {
        sum += (line[mirrored(x + r, w)] - line[mirrored(x - r - 1, w)]) * inv;
        plane[row + x] = sum >> 16;
      }
    }
}

// Two passes of the box down each column of `plane` (w x h values), every
// column moved a row at a time (its rows' values are next to each other).
function boxDown(plane, w, h, r) {
  const inv = boxWeight(r), sums = new Int32Array(w);
  for (let pass = 0; pass < 2; pass++) {
    const src = plane.slice();
    for (let x = 0; x < w; x++) {
      let sum = src[r * w + x];
      for (let y = 0; y < r; y++) sum += 2 * src[y * w + x];
      sums[x] = sum * inv + (1 << 15);
    }
    for (let y = 0; y < h; y++) {
      const enter = mirrored(y + r, h) * w, leave = mirrored(y - r - 1, h) * w, at = y * w;
      for (let x = 0; x < w; x++) {
        sums[x] += (src[enter + x] - src[leave + x]) * inv;
        plane[at + x] = sums[x] >> 16;
      }
    }
  }
}
