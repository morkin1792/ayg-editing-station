// The colour wash behind a picture shown whole, made as the desktop makes
// it in Y'CbCr with the colour at half resolution: from the picture's 8 x 8
// colours (the colour itself 4 x 4, so neighbouring colours mix), each
// plane scaled to a tenth of the frame and blurred (sigma 6 in its own
// pixels, the edges repeated), the luma lowered and the colour pushed out
// as the desktop's `eq` does in whole steps (luma minus 57, the colour
// times 4505 / 4096 less 13, both clipped). Scaling and blurring are
// linear and work across and down apart, so each axis of a frame size has
// one weight matrix per plane, worked out once. Pure: no DOM.

const SIGMA = 6;
// Where a colour sample sits in the two luma samples it serves, in colour
// samples from their start: across over the first, down between the two.
// It is where decoded footage says its colour sits (H.264 and HEVC: "left"),
// which the desktop's `scale` reads at every step (ffmpeg 9.1): the 4
// colours across are taken a quarter of a sample to the left of their
// pairs' middles, an eighth of the picture at this size.
// ponytail: footage that says "center" (MJPEG) is washed from the middles
// on the desktop; ship each clip's own place in the job if one shows up.
const SITED = {across: 0.25, down: 0.5};

// The renderer's colours (BT.709, limited range, 0-255) and back: an RGB
// pixel as Y', Cb, Cr written to out[k], out[k + 1], out[k + 2], and the
// reverse; written in place, no array a pixel (a blur runs them per pixel).
// The wash and the private screens' blur share them.
export function toYcc(r, g, b, out, k = 0) {
  const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  out[k] = 16 + 219 * y;
  out[k + 1] = 128 + 224 * (b / 255 - y) / 1.8556;
  out[k + 2] = 128 + 224 * (r / 255 - y) / 1.5748;
}

export function fromYcc(luma, cb, cr, out, k = 0) {
  const y = (luma - 16) / 219, b = (cb - 128) / 224 * 1.8556, r = (cr - 128) / 224 * 1.5748;
  out[k] = 255 * (y + r);
  out[k + 1] = 255 * (y - (0.2126 * r + 0.0722 * b) / 0.7152);
  out[k + 2] = 255 * (y + b);
}

// The m x n weights scaling n samples to m, bilinear between the samples'
// places: a sample `from` into its own spacing, the scaled ones `to` into
// theirs (0.5: a pixel's centre).
function scaling(n, m, to = 0.5, from = 0.5) {
  return Array.from({length: m}, (_, i) => {
    const row = new Float64Array(n), x = Math.min(Math.max((i + to) * n / m - from, 0), n - 1);
    const x0 = Math.floor(x), x1 = Math.min(x0 + 1, n - 1);
    row[x0] += 1 - (x - x0);
    row[x1] += x - x0;
    return row;
  });
}

// The n x n weights of a Gaussian of `sigma` samples, the edges repeated.
function blurring(n, sigma) {
  const r = Math.ceil(3 * sigma), k = Array.from({length: 2 * r + 1}, (_, i) => Math.exp(-0.5 * ((i - r) / sigma) ** 2));
  const total = k.reduce((a, b) => a + b);
  return Array.from({length: n}, (_, i) => {
    const row = new Float64Array(n);
    for (let d = -r; d <= r; d++) row[Math.min(Math.max(i + d, 0), n - 1)] += k[d + r] / total;
    return row;
  });
}

// The matrix product a b (rows of Float64Array).
const times = (a, b) => a.map(row => {
  const out = new Float64Array(b[0].length);
  row.forEach((v, k) => { if (v) for (let j = 0; j < out.length; j++) out[j] += v * b[k][j]; });
  return out;
});

// The 4 x 8 weights taking 8 colours to the 4 the picture keeps: each the
// mean of the two samples' width around its place (`sited`), the edges
// repeated.
function halving(sited) {
  return Array.from({length: 4}, (_, k) => {
    const row = new Float64Array(8), from = 2 * (k + sited) - 1;
    for (let j = Math.floor(from); j < from + 2; j++)
      row[Math.min(Math.max(j, 0), 7)] += (Math.min(j + 1, from + 2) - Math.max(j, from)) / 2;
    return row;
  });
}

// One axis of n samples, its colour `sited`: the luma from 8 (scaled,
// blurred) and the colour from 8 (halved to 4, scaled to half the samples,
// blurred there, scaled to n).
const axes = new Map();
function axis(n, sited) {
  const key = `${n}:${sited}`;
  if (!axes.has(key)) {
    const half = Math.ceil(n / 2);
    axes.set(key, {luma: times(blurring(n, SIGMA), scaling(8, n)),
                   colour: [scaling(half, n, 0.5, sited), blurring(half, SIGMA), scaling(4, half, sited, sited), halving(sited)].reduce(times)});
  }
  return axes.get(key);
}

// An 8 x 8 plane through the weights `down` (h x 8) and `across` (w x 8):
// h x w values.
function weighed(plane, down, across) {
  const size = 8, w = across.length, h = down.length, mid = new Float64Array(size * w), out = new Float64Array(h * w);
  for (let i = 0; i < size; i++)
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let j = 0; j < size; j++) sum += plane[i * size + j] * across[x][j];
      mid[i * w + x] = sum;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let i = 0; i < size; i++) sum += down[y][i] * mid[i * w + x];
      out[y * w + x] = sum;
    }
  return out;
}

// The wash's RGBA pixels at w x h (a tenth of the frame) from the picture's
// 8 x 8 RGBA pixels.
export function washPixels(rgba, w, h) {
  const planes = [0, 1, 2].map(() => new Float64Array(64)), ycc = new Float64Array(3);
  for (let k = 0; k < 64; k++) {
    toYcc(rgba[4 * k], rgba[4 * k + 1], rgba[4 * k + 2], ycc);
    ycc.forEach((v, c) => { planes[c][k] = v; });
  }
  const down = axis(h, SITED.down), across = axis(w, SITED.across);
  const luma = weighed(planes[0], down.luma, across.luma);
  const [cb, cr] = planes.slice(1).map(c => weighed(c, down.colour, across.colour));
  // The `eq`, then back to RGB (each pixel written in place: no array a
  // pixel, the frame's time is short).
  const clip = v => Math.min(Math.max(v, 0), 255), out = new Uint8ClampedArray(4 * w * h);
  for (let i = 0; i < w * h; i++) {
    fromYcc(clip(luma[i] - 57), clip(cb[i] * 4505 / 4096 - 13), clip(cr[i] * 4505 / 4096 - 13), out, 4 * i);
    out[4 * i + 3] = 255;
  }
  return out;
}
