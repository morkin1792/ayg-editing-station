// A handle for scripted checks: the browser tests drive the page through
// it, nothing here a visitor could not do by hand. `install(app)` sets it
// on the window; `app` reads the open job's views through getters (they
// change with each job).
import {LABEL_CARDS, asideCard, textLayer} from './sprites.js';
import {borderColour, markLayer} from './marklayer.js';
import {boxBlur} from './blur.js';
import {withVignette} from './paint.js';
import {textLook, textSteps} from './textlayout.js';
import {renderPage} from './mixcheck.js';
import {shortTerm} from './loudness.js';
import {$} from './dom.js';
import {encodingOf, refuseAac, renderCaps} from './media.js';
import {Compositor, setupCompositor} from './compositor.js';
import {finalFrames} from './finalplan.js';
import {CHUNK_S, finalSources, renderFinalAudio} from './finalaudio.js';
import {FINAL_FILE} from './render.js';
import {readFile} from './store.js';
import {mixPlan} from './mixplan.js';
import {sameRender} from './sha256.js';
import {openError} from './session.js';

let app = null;
const luma = (rgba, x) => 0.2126 * rgba[4 * x] + 0.7152 * rgba[4 * x + 1] + 0.0722 * rgba[4 * x + 2];

// The final's own compositor over the open document, at the video's full size, made by the same setup as the
// preview's and kept until the document changes, with the plan of which source frame each output frame shows.
let final = null;
async function finalInstance() {
  const {state} = app;
  if (final && final.doc === state.doc) return final;
  final?.compositor.release();
  final = null;
  const {job, dir, data, doc} = state, [W, H] = doc.metadata.resolution;
  const compositor = new Compositor(new OffscreenCanvas(W, H), job, dir, data, {forFinal: true});
  try {
    await setupCompositor(compositor, state, {uploads: state.uploads});
    compositor.setScale(1);
    compositor.setDoc(doc, state.cues);
  } catch (error) {
    compositor.release();
    throw error;
  }
  const plan = finalFrames(compositor.remap, job.footage.clips, compositor.fps, compositor.framer, clip => data.pts[clip]);
  return final = {doc, compositor, plan};
}

async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
// The [r, g, b] of the k-th pixel (in reading order) of a canvas the look pass drew.
function pixelsOf(canvas) {
  const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d');
  copy.drawImage(canvas, 0, 0);
  const data = copy.getImageData(0, 0, canvas.width, canvas.height).data;
  return k => [...data.subarray(4 * k, 4 * k + 3)];
}
// The steps of a look chain the document shows (none for null: no look),
// refused when the job has none.
function lookSteps(chain) {
  if (chain === null) return [];
  const steps = app.state.job.looks[chain];
  if (!steps || !app.looks.drawable(steps)) throw new Error('The job carries no drawing of the look ' + chain + '.');
  return steps;
}
function captionRect() {
  const box = app.compositor.captionBox(app.player.time);
  if (!box) return null;
  const r = $('preview').getBoundingClientRect(), scale = r.height / app.compositor.H;
  return {left: r.left, right: r.right, top: r.top + box.top * scale, bottom: r.top + box.bottom * scale};
}
const spritePlans = new Map();        // station.sprite's text layouts, by text
function textSprite({item, stamps, t, W, H}) {
  const canvas = new OffscreenCanvas(W, H), ctx = canvas.getContext('2d'), frame = {W, H}, fonts = app.compositor.fonts;
  const key = JSON.stringify([item, stamps, W, H]);
  if (!spritePlans.has(key))
    spritePlans.set(key, textSteps({start_word_index: 0, end_word_index: stamps.length, ...item}, stamps, null,
                                   textLook(app.state.doc.metadata.style), frame, fonts));
  const plan = spritePlans.get(key);
  if (plan && plan.steps) textLayer(ctx, plan, t, frame, fonts);
  return canvas;
}
// A mark t seconds into its drawing on a W x H frame, its border by the
// job's footage light.
function markSprite({item, t, W, H}) {
  const marks = app.state.job.rules.marks, canvas = new OffscreenCanvas(W, H);
  markLayer(canvas.getContext('2d'), item, t, [W, H], borderColour(marks), marks, app.state.doc.metadata.fps);
  return canvas;
}
// The picture `image` (a data URL) with its `box` ([x, y, w, h] pixels) blurred.
async function blurSprite({image, box: [x, y, w, h], radius}) {
  const picture = await createImageBitmap(await (await fetch(image)).blob(), {colorSpaceConversion: 'none'});
  // Read back each time it is blurred: kept in memory, not on the graphics card.
  const canvas = new OffscreenCanvas(picture.width, picture.height), ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.drawImage(picture, 0, 0);
  const pixels = ctx.getImageData(x, y, w, h);
  boxBlur(pixels, radius);
  ctx.putImageData(pixels, x, y);
  return canvas;
}
// The milliseconds each pointer move made with a button down took the
// page (its gestures' own work and the frame drawn), timed by listeners
// on the window around the preview's own: before it (capturing) and after
// it (bubbling). Installed by the first `station.stepTimes()`.
let steps = null, stepStart = 0;
function timeSteps() {
  steps = [];
  window.addEventListener('pointermove', event => { if (event.buttons) stepStart = performance.now(); }, true);
  window.addEventListener('pointermove', event => { if (event.buttons) steps.push(performance.now() - stepStart); });
}
// What the tests call (`window.station`).
const station = {
  // {ok: true} once a job is open; {ok: false} before, with `error` (the load line's sentence) once an open failed.
  ready: () => app.opened ? {ok: true} : openError() ? {ok: false, error: openError()} : {ok: false},
  // What this browser cannot do for a render of the open document, or of `encoding` (media.js's `encodingOf` shape).
  finalCaps: (encoding = encodingOf(app.state.doc, app.state.job)) => renderCaps(encoding),
  // The encoder library loads from now on as on a browser without an AAC encoder (before its first load).
  withoutAac: () => { refuseAac(); return true; },
  mezz: () => app.shippedFootage(),
  // The bar code (10 bits, 16 px blocks along the top rows) of the shipped footage's frame `index` of clip `clip`.
  async mezzFrame(clip, index) {
    const canvas = await (await app.shippedFootage()).frame(clip, index), row = canvas.getContext('2d').getImageData(0, 8, 160, 1).data;
    return Array.from({length: 10}, (_, bit) => luma(row, 16 * bit + 8) > 128 ? 1 << bit : 0).reduce((a, b) => a + b);
  },
  // The final's compositor, and its output frame j (second (j + 0.5) / fps) drawn from the shipped footage, as a PNG.
  finalCompositor: async () => (await finalInstance()).compositor,
  async finalFrameAt(j) {
    const {compositor, plan} = await finalInstance(), {clip, index} = plan.find(entry => entry.j === j);
    const pixels = await compositor.finalFrame((j + 0.5) / compositor.fps, await (await app.shippedFootage()).frame(clip, index));
    const canvas = new OffscreenCanvas(pixels.width, pixels.height);
    canvas.getContext('2d').putImageData(pixels, 0, 0);
    return 'data:image/png;base64,' + await base64(await canvas.convertToBlob({type: 'image/png'}));
  },
  // The final's sound of the open document from `from` to `to`, as the render mixes it (chunks of `size` seconds, the
  // channel's loudness target), as two Float32 channels in base64, with the lift, the loudness measured before it,
  // the chunk count and the milliseconds taken.
  async finalMix(from, to, {size = CHUNK_S, allowUncleaned = false} = {}) {
    const {job, dir, doc} = app.state, {remap, framer} = app.compositor, rate = job.rules.render.audio_rate, parts = [[], []];
    const sources = finalSources({job, dir, mezz: await app.shippedFootage(), doc, framer, allowUncleaned}), began = performance.now();
    try {
      const done = await renderFinalAudio({plan: mixPlan(doc, job, remap, framer), sources, duration: to, rate, size, signal: new AbortController().signal,
        target: job.rules.sound.master_lufs ?? null, onStage: () => {}, onChunk: channels => channels.forEach((c, k) => parts[k].push(c.slice()))});
      const whole = parts.map(list => new Float32Array(list.reduce((n, c) => n + c.length, 0)));
      parts.forEach((list, k) => { let at = 0; for (const c of list) { whole[k].set(c, at); at += c.length; } });
      const [a, b] = [Math.round(from * rate), Math.round(to * rate)];
      return {rate, ...done, left: await base64(new Blob([whole[0].subarray(a, b)])), right: await base64(new Blob([whole[1].subarray(a, b)])),
              chunks: parts[0].length, ms: performance.now() - began, uncleaned: sources.uncleaned};
    } finally {
      await sources.close();
    }
  },
  // The final video of the open document once its queued edits are done, streamed to the job's folder (refused, as the
  // button is, while Produce has work first); the render's summary, or {cancelled: true}. `cancelAfter`: the render's
  // signal is aborted at its first progress report past that many frames, or (a stage's name) at the report of that stage.
  async renderFinal({cancelAfter = null, allowUncleaned = false} = {}) {
    const control = new AbortController();
    const due = ({stage, done}) => typeof cancelAfter === 'string' ? stage === cancelAfter : cancelAfter !== null && done >= cancelAfter;
    try {
      return await app.renderVideo({signal: control.signal, allowUncleaned,
        onProgress: progress => { if (due(progress)) control.abort(); }});
    } catch (error) {
      if (error.name === 'AbortError') return {cancelled: true};
      throw error;
    }
  },
  // What the page remembers of the last render ({sha256, settings, current: whether it is of the document now}), or null.
  async rendered() {
    const {rendered} = app.state;
    return rendered && {sha256: rendered.sha256, settings: rendered.settings, current: await sameRender(rendered, app.state.doc, app.state.cues)};
  },
  // The rendered file in base64, or null when there is none.
  async finalFile() {
    try { return await base64(await readFile(app.state.dir, FINAL_FILE)); } catch (error) {
      if (error.name === 'NotFoundError') return null;
      throw error;
    }
  },
  // The rendered file saved where the person chooses (the browser's save dialog); its size.
  async downloadFinal() {
    const file = await readFile(app.state.dir, FINAL_FILE), target = await showSaveFilePicker({suggestedName: 'final.mp4', types: [{accept: {'video/mp4': ['.mp4']}}]});
    await file.stream().pipeTo(await target.createWritable());
    return file.size;
  },
  // The rendered file handed to the browser as an ordinary download (no dialog: a script can run it); its size. The
  // link's address is let go a minute on, when the download has long taken the file.
  async saveFinalByLink() {
    const file = await readFile(app.state.dir, FINAL_FILE), href = URL.createObjectURL(file);
    Object.assign(document.createElement('a'), {href, download: 'final.mp4'}).click();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
    return file.size;
  },
  doc: () => app.state.doc,
  docSets: () => app.compositor.docSets,
  fixes: () => app.state.fixes,
  uploads: () => Object.fromEntries(app.state.uploads),
  cues: () => app.state.cues.map(({style, start, end, text, rows}) => ({style, start, end, text, rows})),
  pending: () => Object.fromEntries(Object.entries(app.state.pending).map(([name, value]) => [name, value instanceof Set ? [...value]
    : name === 'marks' ? Object.fromEntries(Object.entries(value).map(([kind, ids]) => [kind, [...ids]]))
    : name === 'clips' ? Object.fromEntries(value) : value])),
  range: () => app.state.range,
  time: () => app.player.time,
  // The sound engine (the context, the plan it plays, what it has scheduled; `latency` may be set), the
  // plan the document makes, and the offline render of [from, to) as short-term loudness per second.
  audio: () => app.engine,
  mixPlan: () => app.engine.plan,
  // The collection second the proxy shows, and the one the heard time says it should.
  footage: () => ({shown: app.player.video.currentTime, expected: app.compositor.remap.outputToSource(app.player.time)}),
  async renderMix(from, to) {
    const {channels, rate} = await renderPage(app.state.job, app.state.dir, app.engine.plan, from, to);
    const left = channels[0];
    return {rate, left: await base64(new Blob([left])), curve: shortTerm(channels, rate)};
  },
  // The numbers of the "Check the mix" readout (the button's own run): the curves, the worst second, the sentence.
  async checkMix() {
    const {curve, ...numbers} = await app.checkMix();
    return {...numbers, points: curve && curve.length, readout: $('mixReadout').textContent};
  },
  async seek(t) { app.player.pause(); app.player.seek(t); return app.player.settled(); },
  // The frame at the playhead at the video's full size (the preview draws
  // at the proxy's), then the preview again.
  frame() {
    const url = app.compositor.fullSize(() => {
      app.player.render();
      return $('preview').toDataURL('image/png');
    });
    app.player.render();
    return url;
  },
  // The preview's own size, as drawn while it shows.
  previewSize: () => [$('preview').width, $('preview').height],
  layout: () => ({clips: app.timeline.clipRects(), items: app.timeline.itemRects(), sections: app.timeline.sectionRects(), rows: app.timeline.rowRects(), caption: captionRect(), axis: app.timeline.axis(),
                  strip: $('strip').hidden ? null : app.strip.axis(), curve: app.timeline.hasCurve()}),
  idle: () => app.idle(),
  async returnZip() { return base64(await app.buildReturn()); },
  // The proxy's own frame at collection second t (the first frame at or
  // after it, as the desktop's pieces start), unframed, through `chain`
  // (null: no look) and the vignette every piece gets (unless `vignette`
  // is false).
  async look(chain, t, vignette = true) {
    const steps = withVignette(lookSteps(chain), vignette && app.state.job.rules.vignette);
    const fps = app.state.job.footage.fps, frame = Math.ceil(t * fps - 1e-6);
    app.player.previewSource((frame + 0.25) / fps);
    try {
      await app.player.settled();
      return 'data:image/png;base64,' + await base64(await app.looks.draw(app.player.video, steps, frame).convertToBlob({type: 'image/png'}));
    } finally {
      app.player.endPreview();
    }
  },
  // The look pass's graphics context, for checks of what a lost one does.
  lookContext: () => app.looks.gl,
  // What is drawn over the footage at the playhead, in drawing order, and
  // where; the push-in's window there.
  layers: () => app.compositor.layers(app.player.time),
  // A point of the video (its pixels) where it shows on the screen: client [x, y].
  toClient(x, y) {
    const r = $('preview').getBoundingClientRect();
    return [r.left + x * r.width / app.compositor.W, r.top + y * r.height / app.compositor.H];
  },
  // The selected item's handles at the playhead ({name, x, y} in the video's pixels, as shown).
  handles: () => app.preview.handles(app.preview.selected(app.player.time)),
  // The pointer steps timed since the last call (ms each), then timed afresh.
  stepTimes() {
    if (!steps) timeSteps();
    return steps.splice(0);
  },
  push: () => app.compositor.push(app.player.time),
  // The caption block's bottom (a share of the height) as drawn: the user's, or the desktop's pick.
  captionBottom: () => app.compositor.captionBottom(),
  // The mean milliseconds the frame at the playhead takes to draw, over
  // `n` draws, as while playing (`playing`) or paused; without the look
  // pass when `graded` is false (what the page itself costs, apart from
  // the graphics card's work).
  drawTime(n, playing, graded = true) {
    const pass = app.compositor.looks, start = performance.now();
    if (!graded) app.compositor.looks = null;
    try {
      for (let k = 0; k < n; k++) app.compositor.draw(app.player.time, app.player.video, playing);
    } finally {
      app.compositor.looks = pass;
    }
    return (performance.now() - start) / n;
  },
  // One drawing alone on a transparent canvas: `{kind: 'text', item,
  // stamps, t, W, H}`, the on-screen text `item` over its word `stamps`,
  // laid out in the project's look, t seconds into it, on a W x H frame (a
  // text keeps its layout across calls, so its frames are drawn as playback
  // draws them); `{kind: 'label', lines, size, font, look}`, a part
  // label's card in `look` (stickers, washi tape or a die-cut sticker); `{kind: 'aside', aside, side, look}`, a
  // reaction's card; `{kind: 'mark', item, t, W, H, under}`, a mark t
  // seconds into its drawing, its border for a flat frame of colour `under`;
  // `{kind: 'blur', image, box, radius}`, the picture with a private
  // screen's box blurred.
  async sprite(spec) {
    const draw = {text: textSprite, label: ({lines, size, font, look}) =>
                    LABEL_CARDS[look][0](lines, size, font, app.compositor.fonts),
                  aside: ({aside, side, look}) => asideCard(aside, side, look), mark: markSprite, blur: blurSprite}[spec.kind];
    if (!draw) throw new Error('The page draws no sprite of the kind ' + spec.kind + '.');
    return 'data:image/png;base64,' + await base64(await (await draw(spec)).convertToBlob({type: 'image/png'}));
  },
  // The table of `run` applied to each [r, g, b] of `colours` (0-255), as the pass draws them.
  lutProbe(run, colours) {
    const canvas = new OffscreenCanvas(colours.length, 1);
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(colours.flatMap(c => [...c, 255])), colours.length, 1), 0, 0);
    const rgb = pixelsOf(app.looks.draw(canvas, [{lut: run}], 0));
    return colours.map((_, k) => rgb(k));
  },
  // A flat frame of the project's size in `colour` through `chain`: its
  // top-left corner and centre pixels.
  lookProbe(chain, colour) {
    const [W, H] = app.state.job.doc.metadata.resolution, canvas = new OffscreenCanvas(W, H), ctx = canvas.getContext('2d');
    ctx.fillStyle = `rgb(${colour.join(',')})`;
    ctx.fillRect(0, 0, W, H);
    const rgb = pixelsOf(app.looks.draw(canvas, lookSteps(chain), 0));
    return {corner: rgb(0), centre: rgb(Math.floor(H / 2) * W + Math.floor(W / 2))};
  },
};

export function install(handle) {
  app = handle;
  window.station = station;
}
