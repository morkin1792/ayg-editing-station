// The rules the drawing modules share that need no canvas: fonts and
// colours named as the canvas wants them, a font's character map, how far
// a fade has got on a layer's own frames, and which look steps the page
// can draw. Pure: no DOM.

export const STILL_FPS = 25;             // a still picture laid over the video is repeated this many times a second

// A font file's family name in this page: its file name without the extension.
export const fontFamily = name => name.replace(/\.[^.]+$/, '');
// The canvas font of `font` (a file name) at `size` px.
export const fontString = (font, size) => `${size}px "${fontFamily(font)}"`;
// A colour as the desktop's filters write it (a name, #RRGGBB or 0xRRGGBB) for the canvas.
export const cssColour = colour => String(colour).replace(/^0x/i, '#');
// [r, g, b] for the canvas.
export const rgb = ([r, g, b]) => `rgb(${r}, ${g}, ${b})`;
// A #rrggbb colour as [r, g, b].
export const hexRgb = colour => [0, 2, 4].map(i => parseInt(colour.replace(/^#+/, '').slice(i, i + 2), 16));

// Whether `code` falls in one of the sorted [first, last] runs (a font's character map).
export function inRuns(runs, code) {
  for (let lo = 0, hi = runs.length - 1; lo <= hi;) {
    const mid = (lo + hi) >> 1;
    if (code < runs[mid][0]) hi = mid - 1;
    else if (code > runs[mid][1]) lo = mid + 1;
    else return true;
  }
  return false;
}

// How far a layer over the video is into a fade from `start` over `fade`
// seconds at frame time `at`, 0 to 1, as the desktop's fades run: on the
// frames of the layer's own stream at `fps` (a still picture is repeated 25
// times a second, STILL_FPS; a picture, cutaway or mark runs at the video's
// rate), the fade's start and length moved onto whole frames (rounded to
// the nearest, halves away from zero), each output frame showing the
// stream's frame nearest its time (the earlier on a tie). Measured on
// ffmpeg 9: a 0.15 s fade at 30 fps takes five frames, a fifth each.
export function fadeAt(at, start, fade, fps) {
  const frames = seconds => Math.floor(Math.round(seconds * 1e6) * fps / 1e6 + 0.5);
  const shown = Math.ceil(at * fps - 0.5 - 1e-6), from = frames(start), length = frames(fade);
  return length ? Math.max(0, Math.min(1, (shown - from) / length)) : shown >= from ? 1 : 0;
}

// Whether a look's steps can be drawn with the colour tables named in
// `runs`: every table step's own table is there.
export const lookDrawable = (steps, runs) => !!steps && steps.every(step => !('lut' in step) || runs.includes(step.lut));

// A look chain's steps followed by the vignette every piece gets (`angle`;
// none when null), as the desktop grades a piece.
export const withVignette = (steps, angle) => [...steps, ...(angle ? [{vignette: angle}] : [])];
