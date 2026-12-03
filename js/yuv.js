// The compositor's RGBA as planar I420, BT.709, limited range (16-235 luma,
// 16-240 chroma), chroma averaged over each 2x2 block: the picture a
// finished video carries, tagged so by the caller.
const KR = 0.2126, KB = 0.0722, KG = 1 - KR - KB;
const Y_SCALE = 219 / 255, C_SCALE = 224 / 255;

// `out`: the array written (w * h * 3 / 2 bytes), a new one unless given.
export function rgbaToI420(rgba, w, h, out = new Uint8Array(w * h * 3 / 2)) {
  const cw = w >> 1, ch = h >> 1, u = w * h, v = u + cw * ch;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x);
      out[y * w + x] = Math.round(16 + Y_SCALE * (KR * rgba[i] + KG * rgba[i + 1] + KB * rgba[i + 2]));
    }
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const i = 4 * (2 * y * w + 2 * x), j = i + 4 * w;       // the block's top and bottom rows: no allocation in this loop
      const r = (rgba[i] + rgba[i + 4] + rgba[j] + rgba[j + 4]) / 4,
            g = (rgba[i + 1] + rgba[i + 5] + rgba[j + 1] + rgba[j + 5]) / 4,
            b = (rgba[i + 2] + rgba[i + 6] + rgba[j + 2] + rgba[j + 6]) / 4;
      const luma = KR * r + KG * g + KB * b;
      out[u + y * cw + x] = Math.round(128 + C_SCALE * (b - luma) / (2 * (1 - KB)));
      out[v + y * cw + x] = Math.round(128 + C_SCALE * (r - luma) / (2 * (1 - KR)));
    }
  return out;
}
