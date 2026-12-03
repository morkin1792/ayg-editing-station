// The sharpest of a few frames: the variance of the Laplacian on luma, the
// desktop's measure (a motion-blurred frame has soft edges). Pure: no DOM.

// Luma of an RGBA ImageData, as the desktop's grey conversion weighs it.
export function grayOf(image) {
  const {data, width, height} = image, gray = new Uint8ClampedArray(width * height);
  for (let i = 0; i < gray.length; i++)
    gray[i] = (data[4 * i] * 299 + data[4 * i + 1] * 587 + data[4 * i + 2] * 114) / 1000;
  return gray;
}

// The kernel [0 1 0; 1 -4 1; 0 1 0] offset by 128 and clamped to a byte,
// as the desktop's filter writes it: the 1 px border keeps its grey value
// unfiltered, and the variance counts every pixel.
export function laplacianVariance(gray, width, height) {
  let sum = 0, squares = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x, inner = x > 0 && y > 0 && x < width - 1 && y < height - 1;
      const v = inner
        ? Math.min(255, Math.max(0, gray[i - width] + gray[i + width] + gray[i - 1] + gray[i + 1] - 4 * gray[i] + 128))
        : gray[i];
      sum += v; squares += v * v;
    }
  const n = width * height;
  return n ? squares / n - (sum / n) ** 2 : 0;
}

// The time of the best-scored sample (the first of equals).
export function sharpestTime(samples) {
  if (!samples.length) throw new Error('sharpestTime needs at least one scored frame');
  return samples.reduce((best, s) => s.score > best.score ? s : best).t;
}
