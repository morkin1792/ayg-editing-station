// A footage look drawn as the desktop draws it: each run of colour filters
// through the colour table the desktop rendered with ffmpeg's own filters,
// and the filters that read neighbouring pixels or time (unsharp, noise,
// vignette) as small shaders ported from ffmpeg. One WebGL2 draw per step,
// between two 8-bit frames (ping-pong); the last step draws into the canvas.
// Frames are stored bottom row first, as GL counts rows.
import {lookDrawable} from './paint.js';

const TABLE = 64;                          // a colour table's steps per channel (a 512 x 512 Hald picture)
// What `draw` says while the graphics context is gone (the page shows it too).
export const CONTEXT_LOST = 'The looks cannot be drawn: the browser lost its graphics context (it comes back by itself, or reload the page).';
// What the pass says when this browser cannot draw it at all (the page shows it).
export const NO_WEBGL2 = 'Look not drawn here: this browser has no WebGL2.';

// Whether the job carries any look drawing (the presets an editor may pick
// count) or the vignette every piece gets: the look pass is opened for it.
export const carriesLooks = job => Object.values(job.looks).some(steps => steps && steps.length) || !!job.rules.vignette;

// One triangle covering the frame.
const VERTEX = `#version 300 es
void main() { gl_Position = vec4(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0, 0.0, 1.0); }`;

// Every step reads the frame by whole pixels (edges repeated) and works in
// the renderer's colours: BT.709 Y'CbCr, limited range, 0-255.
const HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D frame;
out vec4 colour;
vec3 rgbAt(ivec2 p) { return texelFetch(frame, clamp(p, ivec2(0), textureSize(frame, 0) - 1), 0).rgb; }
vec3 toYcc(vec3 c) {
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return vec3(16.0 + 219.0 * y, 128.0 + 224.0 * (c.b - y) / 1.8556, 128.0 + 224.0 * (c.r - y) / 1.5748);
}
vec3 toRgb(vec3 v) {
  float y = (v.x - 16.0) / 219.0, b = (v.y - 128.0) / 224.0 * 1.8556, r = (v.z - 128.0) / 224.0 * 1.5748;
  return vec3(y + r, y - (0.2126 * r + 0.0722 * b) / 0.7152, y + b);
}
`;

const SHADERS = {
  // No step: the frame as it is.
  copy: `void main() { colour = vec4(rgbAt(ivec2(gl_FragCoord.xy)), 1.0); }`,
  // A run of colour filters: its table (red across, green down, blue deep),
  // trilinear between the texel centres.
  lut: `uniform highp sampler3D table;
void main() {
  vec3 c = rgbAt(ivec2(gl_FragCoord.xy));
  colour = vec4(texture(table, (c * ${TABLE - 1}.0 + 0.5) / ${TABLE}.0).rgb, 1.0);
}`,
  // ffmpeg's unsharp: each plane minus its blur (a binomial of n taps, as
  // n / 2 passes of [1, 1] twice make it), times the amount, added back.
  // Chroma at twice the spacing: ffmpeg blurs the half-size 4:2:0 planes.
  unsharp: `uniform ivec4 taps;                 // luma across, down; chroma across, down
uniform vec2 amount;                 // luma, chroma
float binomial(int n, int k) {
  float c = 1.0;
  for (int i = 0; i < k; i++) c = c * float(n - i) / float(i + 1);
  return c / exp2(float(n));
}
vec3 blur(ivec2 n, int spacing, ivec2 p) {
  vec3 sum = vec3(0.0);
  for (int j = 0; j < n.y; j++)
    for (int i = 0; i < n.x; i++)
      sum += binomial(n.x - 1, i) * binomial(n.y - 1, j) * toYcc(rgbAt(p + spacing * (ivec2(i, j) - n / 2)));
  return sum;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 v = toYcc(rgbAt(p));
  if (amount.x != 0.0) v.x += (v.x - blur(taps.xy, 1, p).x) * amount.x;
  if (amount.y != 0.0) v.yz += (v.yz - blur(taps.zw, 2, p).yz) * amount.y;
  colour = vec4(toRgb(clamp(v, 0.0, 255.0)), 1.0);
}`,
  // ffmpeg's noise without its uniform flag: on each of Y, Cb and Cr a
  // Gaussian of sigma strength / sqrt(3) (clipped to -128..127 and cut to
  // whole steps), here from a hash of the pixel and the frame through
  // Box-Muller; the frame is 0 for noise that stays still.
  noise: `uniform float sigma;
uniform uint seed;
uint hash(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; return x ^ (x >> 16); }
float unit(uint x) { return (float(hash(x) >> 8) + 0.5) / 16777216.0; }
vec2 gauss(uint x) { float a = 6.2831853 * unit(x ^ 0x9e3779b9u); return sqrt(-2.0 * log(unit(x))) * vec2(cos(a), sin(a)); }
void main() {
  uvec2 p = uvec2(gl_FragCoord.xy);
  uint at = hash(hash(hash(seed) ^ p.y) ^ p.x);
  vec3 n = trunc(clamp(vec3(gauss(at), gauss(at + 0x632be5abu).x) * sigma, -128.0, 127.0));
  colour = vec4(toRgb(clamp(toYcc(rgbAt(ivec2(p))) + n, 0.0, 255.0)), 1.0);
}`,
  // ffmpeg's vignette on the planes: a factor cos(angle * d / dmax)^4 at
  // the pixel's whole-pixel distance d from the frame's centre (0 past
  // dmax, the centre's distance to a corner); luma scaled, chroma pulled
  // toward 127.
  vignette: `uniform float angle;
void main() {
  vec2 size = vec2(textureSize(frame, 0));
  vec2 at = trunc(vec2(floor(gl_FragCoord.x), size.y - 1.0 - floor(gl_FragCoord.y)) - size / 2.0);
  float d = length(at) / length(size / 2.0), c = cos(angle * d), f = d > 1.0 ? 0.0 : clamp(c * c * c * c, 0.0, 1.0);
  vec3 v = toYcc(rgbAt(ivec2(gl_FragCoord.xy)));
  colour = vec4(toRgb(vec3(v.x * f, (v.yz - 127.0) * f + 127.0)), 1.0);
}`,
};

export class LookPass {
  // `luts`: {run: ImageBitmap} of the job's colour tables, kept to build
  // them again when a lost graphics context comes back.
  constructor(width, height, luts) {
    this.canvas = new OffscreenCanvas(width, height);
    this.luts = luts;
    this.canvas.addEventListener('webglcontextlost', event => event.preventDefault());   // asks for it back
    this.canvas.addEventListener('webglcontextrestored', () => this.build());
    this.gl = this.canvas.getContext('webgl2', {alpha: false, antialias: false, depth: false});
    if (!this.gl) throw new Error(NO_WEBGL2);
    this.build();
  }

  // Programs, tables and the two frames: everything a lost context takes along.
  build() {
    const gl = this.gl;
    this.programs = {};
    for (const [kind, body] of Object.entries(SHADERS)) this.programs[kind] = program(gl, HEAD + body);
    this.tables = new Map();
    for (const [run, bitmap] of Object.entries(this.luts)) this.tables.set(run, table(gl, run, bitmap));
    this.frames = [0, 1].map(() => {
      const texture = gl.createTexture(), fbo = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return {texture, fbo};
    });
    this.size(this.canvas.width, this.canvas.height);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);     // after the tables: a 3D upload refuses it
  }

  // False when a step's colour table is not in the job: the caller names the look.
  drawable(steps) { return lookDrawable(steps, [...this.tables.keys()]); }

  // `source` (a video, canvas or picture) through `steps` in order (none:
  // the source as it is); `frameIndex` draws the noise of that frame;
  // `scale`: the source's size against the video's, so a sharpening
  // reaches as far across the frame as the desktop's. A source of another
  // size than the last resizes the pass.
  draw(source, steps, frameIndex, scale = 1) {
    const gl = this.gl, w = source.videoWidth || source.width, h = source.videoHeight || source.height;
    if (gl.isContextLost()) throw new Error(CONTEXT_LOST);
    if (!steps.length) steps = [{copy: null}];
    if (w !== this.canvas.width || h !== this.canvas.height) this.size(w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.frames[0].texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.viewport(0, 0, w, h);
    steps.forEach((step, k) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, k === steps.length - 1 ? null : this.frames[(k + 1) % 2].fbo);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.frames[k % 2].texture);
      this.use(step, frameIndex, scale);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    return this.canvas;
  }

  size(w, h) {
    const gl = this.gl;
    this.canvas.width = w;
    this.canvas.height = h;
    for (const {texture} of this.frames) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
  }

  // The program of `step` with its numbers set; a blur's taps (an odd
  // count) scaled to reach as far at `scale` of the video's size.
  use(step, frameIndex, scale) {
    const gl = this.gl, kind = Object.keys(step)[0], value = step[kind], prog = this.programs[kind];
    if (!prog) throw new Error('The page draws no look step ' + kind + '.');
    gl.useProgram(prog);
    const at = name => gl.getUniformLocation(prog, name);
    gl.uniform1i(at('frame'), 0);
    if (kind === 'lut') {
      if (!this.tables.has(value)) throw new Error('The job carries no colour table for ' + value + '.');
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, this.tables.get(value));
      gl.uniform1i(at('table'), 1);
    } else if (kind === 'unsharp') {
      const taps = n => 2 * Math.round((n - 1) / 2 * scale) + 1;
      gl.uniform4i(at('taps'), taps(value[0]), taps(value[1]), taps(value[3]), taps(value[4]));
      gl.uniform2f(at('amount'), value[2], value[5]);
    } else if (kind === 'noise') {
      gl.uniform1f(at('sigma'), value.strength / Math.sqrt(3));
      gl.uniform1ui(at('seed'), value.temporal ? frameIndex : 0);
    } else if (kind === 'vignette') {
      gl.uniform1f(at('angle'), value);
    }
  }
}

function program(gl, fragment) {
  const prog = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('A look shader does not compile: ' + gl.getShaderInfoLog(shader));
    gl.attachShader(prog, shader);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('A look shader does not link: ' + gl.getProgramInfoLog(prog));
  return prog;
}

// A colour table as a 3D texture: the Hald picture's pixels in reading order
// are the table with red fastest, then green, then blue, which is the
// texture's own order (width red, height green, depth blue).
function table(gl, run, bitmap) {
  const side = TABLE * Math.sqrt(TABLE);
  if (bitmap.width !== side || bitmap.height !== side)
    throw new Error(`The colour table of ${run} is ${bitmap.width} x ${bitmap.height}, not ${side} x ${side}: export the job again.`);
  const reader = new OffscreenCanvas(side, side).getContext('2d');
  reader.drawImage(bitmap, 0, 0);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, texture);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, TABLE, TABLE, TABLE, 0, gl.RGBA, gl.UNSIGNED_BYTE,
                new Uint8Array(reader.getImageData(0, 0, side, side).data.buffer));
  for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, name, gl.LINEAR);
  for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, name, gl.CLAMP_TO_EDGE);
  return texture;
}

// Whether the document shows a graded look: one a clip or the video names
// with steps to draw, or the vignette. Only then does a browser without
// WebGL2 draw something other than the desktop's video.
export const showsLook = (doc, job) => !!job.rules.vignette || doc.timeline.some(seg => {
  const chain = (seg.grade || {}).filters ?? (doc.metadata.grade || {}).filters;
  return chain && (job.looks[chain] || []).length;
});
