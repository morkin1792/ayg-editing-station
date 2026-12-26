// One output frame from the document, built as the desktop's visual pass
// builds it: the clip's own picture cut out of the proxy, turned and framed
// (fitted, a window following its subject, or whole over a wash of its own
// colours); the look and the vignette; the private screens' blurs; the marks
// (a red loop or arrow drawing itself on, a zoom toward its box); the slow
// push-in; then the cutaways (fading in and out, a borrowed clip's credit
// over it), the pictures (entering as each says) and the on-screen texts
// (laid out as the desktop lays them out, clear of the captions and the
// faces; a template's frame or the classic text drawn as the desktop draws
// it) in time order; the reactions' cards at the frame's edges; the frame
// darkened under a part's end card, and the part labels; the caption block
// last, at the height the desktop picks for it (or the one the user set),
// drawn as the desktop's subtitle renderer draws it (the font sized by its
// cell height, rows one cell apart from the block's bottom, long rows
// wrapped inside the side margins, the current word popped). What the
// desktop draws and this page does not draw yet is named on screen
// (pending.js), never faked here.
import {BARS_FADE_S, burnMs, captionBand, captionBottom, cueAt, hexColour, lineSlots, lookOf, onScreen, ownHeight, rowColours,
        sceneSpans, speechLook, breakUnits, wrapRow} from './captions.js';
import {framing, middleBands, outputFaces} from './faces.js';
import {overlayGeometry} from './geometry.js';
import {asideCards, blurPlan, labelCards, labelFont, labelSize, manualBlurs, seriesWords, stackedTops} from './labels.js';
import {boxBlur} from './blur.js';
import {borderColour, markLayer} from './marklayer.js';
import {markZoom} from './marks.js';
import {STILL_FPS, cssColour, fadeAt, fontFamily, fontString, withVignette} from './paint.js';
import {MARKS, entryAt, placements} from './placements.js';
import {speakerLanguage} from './cues.js';
import {wordGap} from './viewertext.js';
import {tokenize} from './language.js';
import {pushAt, pushPlan, zoomedFaces} from './push.js';
import {Framer, framedAt, viewFrame} from './reframe.js';
import {uncoveredPieces} from './mezz.js';
import {TimeRemap, clipIndex, desktopPieces, desktopPiece, round3, roundHalfEven, same} from './remap.js';
import {extensionOf, hasAlpha, pixelProblem, usedUploads} from './uploads.js';
import {LookPass, NO_WEBGL2, carriesLooks} from './glfx.js';
import {LABEL_CARDS, asideCard, fontsOf, forget, linesBox, outlined, textLayer} from './sprites.js';
import {readFile} from './store.js';
import {textLook, textSteps} from './textlayout.js';
import {washPixels} from './wash.js';

const DRIFT_S = 0.12;                 // reseek a playing cutaway beyond this
const CUTAWAY_FADE_S = 0.3;           // a cutaway fades in and out over this
const MARK_FADE_S = 0.2;              // a mark fades out over the end of its window
const ASIDE_FADE = [0.12, 0.2];       // a reaction's card fades in and out over these
const ASIDE_MARGIN = 0.04;            // its side margin, of the width
const LABEL_FADE_S = 0.2;             // a part label fades in over this
const DIM = 'rgba(0, 0, 0, 0.45)';    // the frame under a part's end card
const CAPTION_SHADOW = 'rgba(0, 0, 0, 0.53)';   // a caption's drop shadow, as the desktop casts it
const CEILING = 0.62;                 // the reactions stay above this share of the height when no caption shows
const SIDE_MARGIN = 60;               // the caption block's side margins, as the desktop writes them
const CAPTION_GRAB = 12;              // the caption block is grabbed this far past its rows (frame pixels)
const PENDING = 'translation at Produce';
const TEXT_FIELDS = ['size', 'position', 'font', 'colour', 'template', 'tilt'];   // a text's own look, as the visual pass hands it
const SEEK_GIVE_UP_MS = 10000;        // a render waits this long for a cutaway video to show its frame
// Arial's own win metrics (Liberation Sans, its usual stand-in, shares
// them): the desktop draws a look naming no caption font in Arial.
const ARIAL = {em: 2048 / 2288, descent: 434 / 2288};

export class Compositor {
  // `data`: the job's data files (the faces, the located subjects, the shot changes).
  // `forFinal`: the instance draws the final's frames and reads each back, so its context is made for reading
  // (the first `getContext` decides it; `setScale` later gets the same context).
  constructor(canvas, job, dir, data, {forFinal = false} = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', forFinal ? {willReadFrequently: true} : undefined);
    this.job = job;
    this.dir = dir;
    this.data = data;
    this.fps = job.doc.metadata.fps;
    [this.W, this.H] = job.doc.metadata.resolution;
    const [pw, ph] = job.footage.proxy.size;
    // Everything is laid out in the video's pixels and drawn through a
    // scale: while it shows, the proxy's size (the screen scales it), a
    // full-size frame only when asked (`fullSize`).
    this.preview = Math.min(1, Math.min(pw, ph) / Math.min(this.W, this.H));
    this.footage = new OffscreenCanvas(1, 1);             // the last footage frame drawn, framed
    this.washing = null;              // the wash's canvases, made when a washed shot first shows
    this.looks = null;                // the look pass (glfx.js), when the job grades and this browser can draw it
    this.images = new Map();          // asset path → ImageBitmap (pictures, still cutaways)
    this.uploads = new Map();         // an uploaded picture's name → {alpha}: the job's assets do not list it
    this.videos = new Map();          // asset path → <video> (video cutaways)
    this.onSeeked = null;             // the player's redraw (or a render's wait), for a cutaway that finished seeking
    this.fontFaces = [];              // the fonts this instance added to the page
    this.entered = new Set();         // cutaways whose window we are inside
    this.dragBottom = null;           // the caption block's bottom while it is dragged
    this.captionSlots = 0;            // the caption lines the block keeps room for (`setCues`)
    this.scenes = [];                 // where the speech look's bars stay (`setCues`)
    this.dragged = null;              // {id, fields}: the item dragged on the preview, drawn with these fields
    this.overlay = null;              // (ctx, t): drawn over each preview frame (the selection's handles)
    this.fonts = fontsOf(job);        // the texts' measurements, once the fonts are loaded
    // The frame under the push-in when something is drawn on it (blurs,
    // marks); a blur's box is read back through a small canvas kept in
    // memory, and drawn at half size through another while playing.
    this.under = new OffscreenCanvas(1, 1);
    this.underCtx = this.under.getContext('2d');
    this.blurBox = new OffscreenCanvas(1, 1).getContext('2d', {willReadFrequently: true});
    this.halfBlur = new OffscreenCanvas(1, 1);
    this.setScale(this.preview);
    this.cards = new Map();           // the reactions' and part labels' cards, by what they draw
    this.slots = new Map();           // what an item on screen keeps between frames, by its placement
  }

  // Draws from now on at `scale` of the video's size: the canvases resized
  // (the footage black until the next frame is drawn).
  setScale(scale) {
    this.scale = scale;
    const w = Math.round(this.W * scale), h = Math.round(this.H * scale);
    for (const canvas of [this.canvas, this.footage, this.under]) [canvas.width, canvas.height] = [w, h];
    this.ctx = this.canvas.getContext('2d');
    this.scaled(this.footage.getContext('2d')).fillRect(0, 0, this.W, this.H);
  }

  // `ctx` set to draw in the video's pixels at the current scale.
  scaled(ctx) {
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    return ctx;
  }

  // `draw()` run at the video's full size: the frame a full-size request
  // gets (a parity check, a saved frame), then back to the preview's size.
  // A full-size frame never shows the preview's overlay.
  fullSize(draw) {
    const overlay = this.overlay;
    this.overlay = null;
    this.setScale(1);
    try {
      return draw();
    } finally {
      this.setScale(this.preview);
      this.overlay = overlay;
    }
  }

  // The item `dragged` ({id, fields}; null: none) drawn with its fields
  // from now on: only its text's plan is laid out again.
  drag(dragged) {
    this.dragged = dragged;
    this.texts = this.textPlans();
  }

  // The clip `seg` as it is drawn now: placed at the point it is being dragged to, while it is.
  placedBy(seg) { return this.pointDrag && this.pointDrag.id === seg.id ? {...seg, at: this.pointDrag.at} : seg; }

  // The collection's clip that holds collection second `source`.
  clipAt(source) { const clips = this.job.footage.clips; return clips[clipIndex(clips, source)]; }

  // The clip `id`'s own point `at` ([x, y] shares of its picture; null: none) drawn from now on while it is dragged.
  dragPoint(id, at) { this.pointDrag = at ? {id, at} : null; }

  // [zoom, centre x, centre y] of what the clip piece `seg` shows at
  // collection second `source` (the framer's view), or null when it is
  // turned a quarter or plainly fitted.
  viewAt(seg, source) {
    if (Number(seg.rotate || 0) % 180 === 90) return null;
    const clips = this.job.footage.clips, clip = clipIndex(clips, source);
    return this.framer.view(clip, source - clips[clip].offset, this.placedBy(seg));
  }

  // Where the clip piece `seg` follows its subject at collection second
  // `source`: {clip, second} (the collection's clip and a second in it of the
  // shot whose crop shows there: the middle of the stretch, as the framer
  // tells it), or null when the clip is turned a quarter (fitted, never
  // followed) or is not followed.
  followedAt(seg, source) {
    if (Number(seg.rotate || 0) % 180 === 90) return null;
    const clips = this.job.footage.clips, clip = clipIndex(clips, source);
    if (this.framer.mode(clip) !== 'follow') return null;
    const [a, b] = this.framer.stretch(clip, source - clips[clip].offset, seg);
    return {clip, second: (a + b) / 2};
  }

  // The crop `crop` ({start, end, centre}: a shot's collection seconds and a
  // share of its clip's width; null: none) drawn over the footage from now
  // on while it is dragged. Only the footage follows; the faces, blurs and
  // captions follow once the crop is set.
  dragCrop(crop) {
    this.framer.fixed = crop ? [{source_start: crop.start, source_end: crop.end, centre: crop.centre}, ...(this.doc.reframe || [])]
      : this.doc.reframe || [];
  }

  // The layout of the text `id` (textlayout.js), or null when it shows nothing.
  textPlan(id) {
    for (const [p, plan] of this.texts) if (p.item.id === id) return plan;
    return null;
  }

  // Every font of the job and every file a picture or cutaway of the
  // document shows, placed now or not (an edit can bring an item's moment
  // back), decoded up front: one the job lacks, or this browser cannot
  // decode, stops the load naming its item. Each font comes with the
  // desktop's sizing of it (any can become the caption font).
  async load() {
    for (const [name, path] of Object.entries(this.job.fonts)) {
      if (!(this.job.font_metrics || {})[name])
        throw new Error('The job carries no caption sizing for the font ' + name + ': export it again.');
      const face = new FontFace(fontFamily(name), await (await readFile(this.dir, path)).arrayBuffer());
      document.fonts.add(await face.load());
      this.fontFaces.push(face);
    }
    const doc = this.job.doc, loading = [];
    const items = [...(doc.broll || []).map(item => ['broll', item]),
                   ...(doc.overlays || []).filter(item => (item.kind || 'image') === 'image').map(item => ['image', item])];
    for (const [kind, item] of items) {
      if (!item.path || this.images.has(item.path) || this.videos.has(item.path)) continue;
      const id = item.id || item.path, meta = this.job.assets[item.path];
      if (!meta) throw new Error('The job carries no file for ' + id + ' (' + item.path + '): export it again.');
      const file = await readFile(this.dir, meta.file).catch(() => {
        throw new Error('The file of ' + id + ' is gone from this browser: open the zip again.');
      });
      if (isVideoCutaway(kind, item)) {
        const video = document.createElement('video');
        video.muted = true;
        video.preload = 'auto';
        video.onseeked = () => this.onSeeked && this.onSeeked();
        video.src = URL.createObjectURL(file);
        loading.push(mediaReady(video, 'the cutaway ' + id));
        this.videos.set(item.path, video);
      } else {
        this.images.set(item.path, await createImageBitmap(file).catch(() => {
          throw new Error('This browser cannot decode the picture of ' + id + '.');
        }));
      }
    }
    await Promise.all(loading);
  }

  // A picture the editor uploaded: decoded now, drawn like the job's own
  // (`alpha`: the desktop borders it unless it is transparent). A file this
  // browser cannot decode is refused by name, nothing kept.
  async addImage(path, file, alpha) {
    const image = await createImageBitmap(file).catch(() => {
      throw new Error('This browser cannot decode that picture.');
    });
    const tooBig = pixelProblem(image.width, image.height);
    if (tooBig) {
      image.close();
      throw new Error(tooBig);
    }
    this.images.set(path, image);
    this.uploads.set(path, {alpha});
  }

  // Everything this instance holds is let go: the cutaway videos stop and give up their files (and blob URLs), the picture
  // bitmaps close, its fonts leave the page, the wash's canvases and the look pass's graphics context go now, not when
  // collected.
  release() {
    for (const face of this.fontFaces) document.fonts.delete(face);
    this.fontFaces = [];
    for (const video of this.videos.values()) {
      video.pause();
      URL.revokeObjectURL(video.src);
      video.removeAttribute('src');
      video.load();
    }
    for (const image of this.images.values()) image.close();
    this.videos.clear();
    this.images.clear();
    this.entered.clear();
    this.washing = null;
    if (this.looks) {
      this.looks.gl.getExtension('WEBGL_lose_context')?.loseContext();
      for (const bitmap of Object.values(this.looks.luts)) bitmap.close();
    }
    this.looks = null;
  }

  // A picture upload let go (its edit was refused).
  dropImage(path) {
    const image = this.images.get(path);
    if (image) image.close();
    this.images.delete(path);
    this.uploads.delete(path);
  }

  // The document to draw from now on, with its recomputed cues; where the
  // faces are each output second (as filmed, then as the push-in shows
  // them), the private screens' blurs, the push-in's plan and the caption
  // block's height, by the desktop's rules on the job's faces and framing.
  // Every second's framing is asked once, faces or not, so the framer knows
  // every followed shot whose subject the desktop never located. The blurs
  // show while the cut is the exported one and the desktop's check ran on
  // it: after a cut Produce checks again (the "screen check" chip), so none
  // is drawn; a mark under a blur goes, as on the desktop.
  setDoc(doc, cues) {
    this.doc = doc;
    this.docSets = (this.docSets || 0) + 1;       // what the page's checks count: one per change
    this.style = doc.metadata.style;
    this.remap = new TimeRemap(doc.timeline);
    const clips = this.job.footage.clips, out = [this.W, this.H];
    this.framer = new Framer(clips, this.data.reframe, this.data.cuts, out, doc.timeline, doc.metadata.wide_footage, doc.reframe || []);
    const frameOf = this.frameOf = (seg, t) => {
      const index = clipIndex(clips, t), rotate = Number(seg.rotate || 0);
      const view = rotate === 90 || rotate === 270 ? null : this.framer.view(index, t - clips[index].offset, this.placedBy(seg));
      return framing(clips[index].resolution, out, seg, view);
    };
    const total = this.remap.outputDuration();
    for (let second = 0; second < Math.ceil(total - 1e-9); second++) {
      const t = Math.min(second + 0.5, total);
      frameOf(this.remap.segmentAt(t)[1], this.remap.outputToSource(t));
    }
    // The blurs: the check's (named `found<k>` by their place in its list), and the creator's own,
    // drawn whatever the cut and placed through the framing as the faces are.
    const blurs = [...(this.foundShown(doc) ? ((doc.privacy || {}).blurs || [])
      .map((blur, k) => ({...blur, ref: `found${k}`})).filter(blur => !blur.off) : []),
      ...manualBlurs(doc, this.remap, frameOf)];
    this.placements = placements(doc, this.remap, blurs);
    this.faces = outputFaces(this.remap, this.data.faces, frameOf);
    this.blurs = blurPlan(blurs, out, this.faces);
    this.pushes = pushPlan(doc.timeline, this.remap, this.faces, clips.slice(1).map(clip => clip.offset), this.job.rules);
    this.zoomed = zoomedFaces(this.faces, this.pushes);
    this.setCues(cues);
  }

  // Whether the check's blurs are the cut's own (drawn): the exported cut
  // and crops, which the check ran on.
  foundShown(doc) {
    return this.job.rules.blurs_current && same(doc.timeline, this.job.doc.timeline) && same(doc.reframe || [], this.job.doc.reframe || []);
  }

  // The cues recomputed for the document already set: the caption block's
  // height and band, the texts kept clear of it, the reactions' and part
  // labels' cards. A recompute after an edit calls only this.
  setCues(cues) {
    const {doc} = this;
    // The picture shows only the cues on screen; the height is searched for those not at their look's own.
    cues = this.cues = cues.filter(cue => onScreen(doc, cue));
    this.captionSlots = lineSlots(doc.metadata.subtitle_lines, cues);
    this.scenes = speechLook(this.style.captions).bars ? sceneSpans(doc, this.remap, cues, this.data.cuts || [], this.fps) : [];
    const rows = doc.metadata.subtitle_lines.length;
    const placed = cues.filter(cue => !ownHeight(this.style.captions, cue));
    this.bottom = doc.caption_height.auto ? captionBottom(placed, this.zoomed, this.style.captions, rows, this.H) : doc.caption_height.bottom;
    this.band = cues.some(cue => cue.rows.length) ? captionBand(this.bottom, rows, this.style.captions.size, this.H) : null;
    this.texts = this.textPlans();
    [this.lastCards, this.cards] = [this.cards, new Map()];
    this.asides = this.asidePlans();
    [this.labels, this.dims] = this.labelPlans();
    this.lastCards = null;
  }

  // The caption block's bottom (a share of the height): the user's, or the
  // one the desktop picks clear of the faces as the push-in shows them.
  captionBottom() { return this.bottom; }

  // What the frame lacks to draw this document as the desktop will, which
  // Produce does: the followed shots whose subject the desktop never
  // located (drawn as shots with no subject meanwhile; `shots`, each [from, to] in
  // collection seconds), and the reactions on the cut whose translation the
  // job lacks (drawn without one meanwhile; `untranslated`, each {said,
  // start} in output seconds), and, for the final, the desktop's pieces of
  // the cut the shipped footage does not hold (`uncovered`).
  unresolved() {
    const missing = new Set(this.data.asides.missing), clips = this.job.footage.clips;
    return {shots: [...this.framer.shots.values()].map(([clip, lo, hi]) => [clips[clip].offset + lo, clips[clip].offset + hi]),
            untranslated: this.asides.filter(card => missing.has(card.aside.said))
              .map(card => ({said: card.aside.said, start: card.start})),
            uncovered: this.job.footage.mezz ? uncoveredPieces(this.job, this.job.footage.mezz, desktopPieces(this.remap, clips, this.fps, this.framer)) : []};
  }

  // Each on-screen text's layout (textlayout.js; null: it shows nothing),
  // by its placement, as the desktop's visual pass lays it out: in its
  // style (an annotation when it names none) at its own size, place,
  // font, colour, template and tilt, else the look's, an impact text
  // revealed word by word (a stamp per word of its typed text, at most
  // 0.3 s apart), its last word held the look's `hold_s` to the end of its
  // window; clear of the caption block when captions show, then of the
  // faces (as pushed in) in the seconds of its window. A plan whose inputs
  // (the item as laid out, its stamps) did not change since the last call
  // is the same plan: its drawings stay.
  textPlans() {
    const look = textLook(this.style), frame = {W: this.W, H: this.H}, plans = new Map(), kept = new Map();
    // (the fonts are left out of the key: they are fixed per job)
    const lookKey = JSON.stringify([look, this.W, this.H]);
    const previous = this.planLook === lookKey && this.planCache ? this.planCache : new Map();
    const captions = this.band ? [this.band] : [];
    for (const p of this.placements.filter(p => p.kind === 'text')) {
      const own = drawnItem(this.dragged, p.item), text = own.text || '', style = own.style || 'annotation';
      const last = Math.max(p.start + 0.1, p.end - look.hold_s);
      const language = this.doc.metadata.main_locale, words = style === 'impact' ? tokenize(text, language) : [text];
      const step = Math.min(0.3, (last - p.start) / Math.max(1, words.length));
      const stamps = words.map((_, i) => ({start: p.start + i * step, end: i === words.length - 1 ? last : p.start + (i + 1) * step}));
      const seen = this.zoomed.slice(Math.trunc(p.start), Math.trunc(p.end) + 1).flat();
      const item = {text, language, style, start_word_index: 0, end_word_index: words.length, avoid: [...captions, ...middleBands(seen)],
                    ...Object.fromEntries(TEXT_FIELDS.filter(key => key in own).map(key => [key, own[key]]))};
      const key = JSON.stringify([item, stamps]);
      const plan = previous.has(key) ? previous.get(key) : textSteps(item, stamps, null, look, frame, this.fonts);
      kept.set(key, plan);
      plans.set(p, plan);
    }
    [this.planCache, this.planLook] = [kept, lookKey];
    return plans;
  }

  // A card made once for what it draws (`key`): one the last document drew
  // is taken over, any other it had is let go of.
  card(key, make) {
    const name = JSON.stringify(key);
    if (!this.cards.has(name)) this.cards.set(name, this.lastCards.get(name) || make());
    return this.cards.get(name);
  }

  // What an item on screen (its placement `p`) keeps between frames: a
  // finished mark, a bordered picture. Let go of once it is off screen,
  // as a text's drawings are (`forget`).
  slot(p) {
    if (!this.slots.has(p)) this.slots.set(p, {});
    return this.slots.get(p);
  }

  // The reactions' cards as the desktop places them: {aside, spot, start,
  // end, canvas, x, y}, at the frame's edge on their side, stacked clear of
  // each other above the caption block, on whole pixels (rounded down, as
  // the desktop lays a picture over its video).
  asidePlans() {
    const {W, H} = this, margin = roundHalfEven(ASIDE_MARGIN * W);
    const cards = asideCards(this.doc, this.data.asides.shown, this.remap)
      .map(card => ({...card, canvas: this.card(['aside', card.aside, card.spot[0], this.style.asides.look],
                                                () => asideCard(card.aside, card.spot[0], this.style.asides.look))}));
    const tops = stackedTops(cards, cards.map(card => card.canvas.height), H, (this.band ? this.band[0] : CEILING) * H);
    return cards.map((card, k) => ({...card, y: roundHalfEven(tops[k]),
                                    x: card.spot[0] === 'left' ? margin : W - card.canvas.width - margin}));
  }

  // The part labels as the desktop places them ({canvas, x, y, start,
  // end}: centred across, at their top or centred down), stickers, washi
  // tape or a die-cut sticker as the look says, and the windows the frame
  // darkens under the end card.
  labelPlans() {
    const {W, H} = this, style = this.style, font = labelFont(style);
    const [cards, dims] = labelCards(this.doc, this.remap, style, seriesWords(this.doc, this.job.rules.series_words));
    if (!font) return [[], dims];      // the labels are named by the chip (pending.js)
    const look = style.series.look, size = labelSize(W, H, look);
    return [cards.map(({lines, top, start, end}) => {
      const canvas = this.card(['label', lines, size, font, look], () => LABEL_CARDS[look][0](lines, size, font, this.fonts));
      return {canvas, start, end, x: Math.trunc((W - canvas.width) / 2),
              y: top === null ? Math.trunc((H - canvas.height) / 2) : roundHalfEven(top * H)};
    }), dims];
  }

  // The look's font of `which`; a look naming none draws in Arial, as the
  // desktop's subtitle renderer does.
  font(which) {
    const name = this.style.fonts[which];
    return name ? fontFamily(name) : 'Arial';
  }

  // The output frame output second t falls in.
  frame(t) { return Math.floor(t * this.fps + 1e-6); }

  // The final's frame for output second t from `surface` (a decoded source
  // frame carrying the video fields `drawClip` reads), at the video's full
  // size, as pixels. A cutaway video on screen is waited for: the preview
  // lets it catch up on the next frame, a render cannot.
  async finalFrame(t, surface) {
    this.draw(t, surface, false);
    if (this.entered.size) {                                       // a cutaway on screen: wait for its seek, then draw again
      const give = performance.now() + SEEK_GIVE_UP_MS;
      while (this.seeking()) {
        const left = give - performance.now();
        if (left <= 0) throw new Error('A cutaway video did not show its frame at ' + t.toFixed(2) + ' s (' + [...this.videos].filter(([, video]) => this.entered.has(video)).map(([path]) => path).join(', ') + ').');
        let timer;
        await new Promise(resolve => { this.onSeeked = resolve; timer = setTimeout(resolve, left); });     // a seeked event, or giving up
        clearTimeout(timer);
        this.onSeeked = null;
      }
      this.draw(t, surface, false);
    }
    return this.ctx.getImageData(0, 0, this.W, this.H);
  }

  // `playing`: cutaway videos run while the output plays and rest otherwise.
  // While the proxy seeks, the last footage frame drawn stays on screen.
  // Everything over the footage is timed by the frame's own time, as the
  // desktop's filters are.
  draw(t, video, playing) {
    const [piece] = desktopPiece(this.remap, t, this.job.footage.clips, this.fps, this.framer), seg = piece.seg;
    const frame = this.frame(t), tf = frame / this.fps;
    const shown = this.shownAt(tf), fresh = !!video && video.videoWidth > 0 && !video.seeking;
    if (fresh) this.drawClip(video, piece);
    this.scaled(this.ctx);
    this.surface = this.grade(seg, frame);
    this.restCutaways(shown.over);
    for (const [p, plan] of this.texts) if (plan && plan.steps && !shown.over.includes(p)) forget(plan);
    for (const p of this.slots.keys()) if (!shown.marks.includes(p) && !shown.over.includes(p)) this.slots.delete(p);
    for (const layer of this.stack(t, tf, shown, playing)) layer.draw();
    if (this.overlay) this.overlay(this.ctx, t);
  }

  // What shows at frame time tf, by kind: the blurs (each run with its
  // spot then), the marks, the cutaways, pictures and texts (`over`), the
  // reactions' cards, whether the frame darkens, the part labels. A blur, a
  // card and the darkening show from the start to the end of their window,
  // both included, as the desktop's timed filters do.
  shownAt(tf) {
    const active = this.active(tf), within = ({start, end}) => round3(start) <= tf && tf <= round3(end);
    return {blurs: this.blurs.filter(within).map(run => ({run, spot: spotAt(run, tf)})),
            marks: active.filter(p => MARKS.has(p.kind)), over: active.filter(p => !MARKS.has(p.kind)),
            asides: this.asides.filter(within), dim: this.dims.some(([start, end]) => within({start, end})),
            labels: this.labels.filter(within)};
  }

  // The frame's layers at output second t in the order the desktop's visual
  // pass draws them, each {kind, id, box, draw}: the private screens'
  // blurs and the marks on the frame under the push-in, the push-in (the
  // frame so far onto the canvas), the cutaways (each with its credit),
  // pictures and texts, the reactions' cards, the darkening, the part
  // labels, the captions. `box()` is where it shows (frame pixels
  // [x0, y0, x1, y1]; a mark's is its target's; a blur's and a mark's as
  // the push-in shows them); an item's layer carries its id, a blur's its
  // name (`blur<k>`: the creator's k-th, `found<k>`: the check's), any other
  // none. A layer the preview can select also has `hit()`, where it is
  // grabbed ({box, tilt?, pivot?}, `hit`).
  stack(t, tf, shown, playing) {
    const {W, H} = this, placed = card => () => [card.x, card.y, card.x + card.canvas.width, card.y + card.canvas.height];
    const [fadeIn, fadeOut] = ASIDE_FADE, out = [];
    for (const {run, spot} of shown.blurs) {
      const box = () => this.throughPush([spot.x, spot.y, spot.x + run.w, spot.y + run.h], t);
      out.push({kind: 'blur', id: spot.ref, box, hit: () => ({box: box()}),
                draw: () => this.blur(this.undercoat(), run, spot, playing)});
    }
    for (const p of shown.marks) {
      const box = () => this.throughPush(this.box(p, tf), t);
      out.push({kind: p.kind, id: p.item.id, box, hit: () => ({box: box()}), draw: () => this.drawMark(p, tf)});
    }
    out.push({kind: 'push', id: null, box: () => [0, 0, W, H], draw: () => this.drawPushed(t)});
    for (const p of shown.over) {
      out.push({kind: p.kind, id: p.item.id, box: () => this.box(p, tf), hit: () => this.hit(p, tf),
                draw: () => this.drawLayer(p, tf, playing)});
      if (this.credited(p)) out.push({kind: 'credit', id: p.item.id, box: () => this.creditPlace(p.item).box, draw: () => this.drawCredit(p, tf)});
    }
    for (const card of shown.asides) {
      const alpha = fadeAt(tf, round3(card.start), fadeIn, STILL_FPS)
        * (1 - fadeAt(tf, round3(Math.max(card.start, card.end - fadeOut)), fadeOut, STILL_FPS));
      out.push({kind: 'aside', id: null, box: placed(card), draw: () => this.drawCard(card, alpha)});
    }
    if (shown.dim) out.push({kind: 'dim', id: null, box: () => [0, 0, W, H], draw: () => {
      this.ctx.fillStyle = DIM;
      this.ctx.fillRect(0, 0, W, H);
    }});
    for (const card of shown.labels)
      out.push({kind: 'label', id: null, box: placed(card), hit: () => ({box: placed(card)()}),
                draw: () => this.drawCard(card, fadeAt(tf, round3(card.start), LABEL_FADE_S, STILL_FPS))});
    // The speech look's bars, for the whole scene, under its captions.
    const scene = this.scenes.find(([start, end]) => start <= tf && tf < end);
    if (scene) out.push({kind: 'bars', id: null, box: () => [0, 0, W, H], draw: () => {
      const [top, low] = speechLook(this.style.captions).bars.map(share => Math.round(H * share));
      this.ctx.save();
      // A cut takes the bars with it; they fade only where the picture plays on.
      this.ctx.globalAlpha = Math.max(0, Math.min(1, scene[2] ? (tf - scene[0]) / BARS_FADE_S : 1,
                                                  scene[3] ? (scene[1] - tf) / BARS_FADE_S : 1));
      this.ctx.fillStyle = '#000000';
      this.ctx.fillRect(0, 0, W, top);
      this.ctx.fillRect(0, H - low, W, low);
      this.ctx.restore();
    }});
    const cue = this.cueAt(t);
    if (cue && cue.cue.rows.length) {
      const box = () => {
        const {top, bottom} = this.captionBox(t);
        return [0, top, W, bottom];
      };
      out.push({kind: 'caption', id: null, box, draw: () => this.drawCaptions(t), hit: () => {
        const [x0, y0, x1, y1] = box();
        return {box: [x0, y0 - CAPTION_GRAB, x1, y1 + CAPTION_GRAB]};
      }});
    }
    return out;
  }

  // The frame under the push-in, ready for a blur or a mark: the footage
  // graded, copied once a frame into a canvas kept in memory.
  undercoat() {
    if (this.surface !== this.under) {
      this.underCtx.setTransform(1, 0, 0, 1, 0, 0);
      this.underCtx.drawImage(this.surface, 0, 0);
      this.surface = this.under;
    }
    return this.scaled(this.underCtx);
  }

  // A mark on the frame under the push-in: a zoom redraws the frame so far
  // toward its box; a loop or arrow is its clip's frame then (its last one
  // held after), fading out over the window's end.
  drawMark(p, tf) {
    const ctx = this.undercoat(), size = [this.W, this.H], start = round3(p.start), local = tf - start;
    if (p.kind === 'zoom') {
      const [z, x, y] = markZoom(p.item, start, round3(p.end), tf, size);
      const s = this.scale;
      ctx.drawImage(this.under, x * s, y * s, this.W / z * s, this.H / z * s, 0, 0, this.W, this.H);
      return;
    }
    ctx.save();
    ctx.globalAlpha = 1 - fadeAt(tf, round3(p.end - MARK_FADE_S), MARK_FADE_S, this.fps);
    const marks = this.job.rules.marks;
    markLayer(ctx, p.item, local, size, borderColour(marks), marks, this.fps, this.slot(p));
    ctx.restore();
  }

  // A box on the frame under the push-in as the push-in at t shows it.
  throughPush(box, t) {
    const pushed = this.push(t);
    if (!pushed) return box;
    const [, x, y, w, h] = pushed, sx = this.W / w, sy = this.H / h;
    return [(box[0] - x) * sx, (box[1] - y) * sy, (box[2] - x) * sx, (box[3] - y) * sy];
  }

  // The segment, window and rect the video shows at output second t (the
  // framing the faces and the creator's blurs go through).
  framingAt(t) {
    const [, seg] = this.remap.segmentAt(t);
    return [seg, ...this.frameOf(seg, this.remap.outputToSource(t))];
  }

  // A box as the preview shows it, back on the frame under the push-in
  // (where marks are drawn and stored): the inverse of `throughPush`.
  underPush(box, t) {
    const [, x, y, w, h] = this.push(t) || [1, 0, 0, this.W, this.H], sx = w / this.W, sy = h / this.H;
    return [x + box[0] * sx, y + box[1] * sy, x + box[2] * sx, y + box[3] * sy];
  }

  // The frame so far onto the canvas, through the push-in's window at t.
  drawPushed(t) {
    const s = this.scale, [, x, y, w, h] = this.push(t) || [1, 0, 0, this.W, this.H];
    this.ctx.drawImage(this.surface, x * s, y * s, w * s, h * s, 0, 0, this.W, this.H);
  }

  // A private screen's box blurred at its spot: as the desktop blurs it,
  // or while playing at half size (each 2 x 2 pixels averaged, blurred at
  // half the radius, scaled back up), about four times quicker and about a
  // step off the exact blur on average; a paused frame is exact. At the
  // preview's size the box and its radius are scaled (even sides). Only
  // the box is read back from the frame.
  blur(ctx, {w, h, radius}, {x, y}, playing) {
    const s = this.scale, even = v => Math.max(2, Math.round(v * s) & ~1);
    const [bx, by, bw, bh] = [Math.round(x * s), Math.round(y * s), even(w), even(h)], box = this.blurBox;
    [box.canvas.width, box.canvas.height] = [bw, bh];
    box.drawImage(this.under, bx, by, bw, bh, 0, 0, bw, bh);
    let pixels = box.getImageData(0, 0, bw, bh), drawn = box.canvas;
    if (!playing) boxBlur(pixels, Math.max(1, Math.round(radius * s)));
    else {
      pixels = halved(pixels);
      boxBlur(pixels, Math.max(1, Math.round(radius * s / 2)));
      [this.halfBlur.width, this.halfBlur.height] = [pixels.width, pixels.height];
      drawn = this.halfBlur;
    }
    drawn.getContext('2d').putImageData(pixels, 0, 0);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(drawn, bx, by, bw, bh);
    ctx.restore();
  }

  // A reaction's or part label's card at its place, `alpha` opaque.
  drawCard(card, alpha) {
    this.ctx.save();
    this.ctx.globalAlpha = alpha;
    this.ctx.drawImage(card.canvas, card.x, card.y);
    this.ctx.restore();
  }

  // The clip whose frame the proxy shows (at its current second) and where
  // the proxy put that clip's picture (padded into its frame).
  shown(video) {
    const clips = this.job.footage.clips, index = clipIndex(clips, video.currentTime);
    return [index, fitted(clips[index].resolution, [video.videoWidth, video.videoHeight], true)];
  }

  // The picture `source` (its rectangle of the proxy) of a clip of
  // `resolution` fitted into the frame as the desktop fits it: padded, or
  // laid over its wash.
  fit(ctx, video, source, resolution, padded) {
    ctx.drawImage(video, ...source, ...fitted(resolution, [this.W, this.H], padded));
  }

  // The source frame alone, fitted and unturned (where a dragged edge or the
  // footage strip lands).
  drawSource(video) {
    if (!video.videoWidth) return;
    const [index, source] = this.shown(video);
    this.scaled(this.ctx).fillStyle = '#000';
    this.ctx.fillRect(0, 0, this.W, this.H);
    this.fit(this.ctx, video, source, this.job.footage.clips[index].resolution, true);
  }

  // The clip's picture as the desktop frames it, into the footage canvas:
  // a quarter turn turns it first (the mirror flips the turned picture) and
  // fits it whole; otherwise it is shown as the framer's view says (at what
  // zoom, round what point: reframe.js), over its wash where it leaves the
  // frame empty, or fitted; then a half turn and the mirror flip the framed picture. A hold
  // is framed at its own frame, one window for all of it (a moving hold's
  // swing included). The clip and its framing are the desktop's `piece`
  // (remap.js' desktopPiece), whatever second the proxy has got to.
  drawClip(video, piece) {
    const {W, H} = this, ctx = this.scaled(this.footage.getContext('2d')), {seg, clip} = piece;
    const index = this.job.footage.clips.indexOf(clip), rotate = Number(seg.rotate || 0);
    const source = fitted(clip.resolution, [video.videoWidth, video.videoHeight], true);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    if (rotate === 90 || rotate === 270) {
      const [x, y, w, h] = fitted([clip.resolution[1], clip.resolution[0]], [W, H], true);
      ctx.translate(x + w / 2, y + h / 2);
      if (seg.mirror) ctx.scale(-1, 1);
      ctx.rotate(rotate * Math.PI / 180);
      ctx.drawImage(video, ...source, -h / 2, -w / 2, h, w);                   // its size before the turn
    } else {
      ctx.translate(W / 2, H / 2);
      if (seg.mirror) ctx.scale(-1, 1);
      ctx.rotate(rotate * Math.PI / 180);
      ctx.translate(-W / 2, -H / 2);
      const view = this.framer.view(index, framedAt(piece, video.currentTime), this.placedBy(seg), [piece.local, piece.end]);
      if (view === null) this.fit(ctx, video, source, clip.resolution, true);
      else {
        // The part of the picture shown (shares of it) over the part of the frame it covers (the desktop's whole
        // pixels), on the wash where it leaves the frame empty.
        const [crop, rect] = viewFrame(clip.resolution, [W, H], ...view);
        const [x, y, w, h] = [rect[0] * W, rect[1] * H, (rect[2] - rect[0]) * W, (rect[3] - rect[1]) * H].map(Math.round);
        if (w < W || h < H) this.wash(ctx, video, source);
        ctx.drawImage(video, source[0] + crop[0] * source[2], source[1] + crop[1] * source[3],
                      (crop[2] - crop[0]) * source[2], (crop[3] - crop[1]) * source[3], x, y, w, h);
      }
    }
    ctx.restore();
  }

  // The wash (wash.js) from the picture shrunk to 8 x 8 as the desktop's
  // shrink averages it (a single step would sample a few pixels): scaled to
  // the largest 8 times a power of two not over its size, then halved
  // exactly, each step averaging pixels in twos; then scaled to the frame.
  wash(ctx, video, source) {
    const {videoWidth, videoHeight} = video;
    const washing = this.washing || (this.washing = {
      halves: null,                                              // the picture shrunk (sized from the frame given)...
      tiny: new OffscreenCanvas(8, 8).getContext('2d', {willReadFrequently: true}),   // ...to its 8 x 8 colours, made...
      tenth: new OffscreenCanvas(Math.trunc(this.W / 10), Math.trunc(this.H / 10))});   // ...at a tenth of the frame
    if (!washing.halves || washing.halves[0].width !== videoWidth || washing.halves[0].height !== videoHeight)
      washing.halves = [0, 1].map(() => new OffscreenCanvas(videoWidth, videoHeight));
    const {halves, tiny, tenth} = washing;
    let from = video, [x, y, w, h] = source, tw = 8, th = 8;
    while (tw * 2 <= w) tw *= 2;
    while (th * 2 <= h) th *= 2;
    for (let k = 0; tw > 8 || th > 8; k++) {
      const half = halves[k % 2];
      half.getContext('2d').drawImage(from, x, y, w, h, 0, 0, tw, th);
      [from, x, y, w, h, tw, th] = [half, 0, 0, tw, th, Math.max(8, tw / 2), Math.max(8, th / 2)];
    }
    const {width, height} = tenth;
    tiny.drawImage(from, x, y, w, h, 0, 0, 8, 8);
    const pixels = washPixels(tiny.getImageData(0, 0, 8, 8).data, width, height);
    tenth.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
    ctx.drawImage(tenth, 0, 0, this.W, this.H);
  }

  // The footage graded: the clip's own chain, else the project's, then the
  // vignette every piece gets, through the look pass. A chain the job
  // cannot draw is left out (the chip names it); without the look pass (a
  // job that grades nothing, or a browser without WebGL2) or while its
  // graphics context is lost (both said on the page) the footage as it is.
  grade(seg, frame) {
    const looks = this.looks, steps = looks && !looks.gl.isContextLost() ? this.lookSteps(seg) : [];
    return steps.length ? looks.draw(this.footage, steps, frame, this.scale) : this.footage;
  }

  lookSteps(seg) {
    const chain = (seg.grade || {}).filters ?? (this.doc.metadata.grade || {}).filters;
    const steps = chain ? this.job.looks[chain] : null;
    return withVignette(steps && this.looks.drawable(steps) ? steps : [], this.job.rules.vignette);
  }

  // The push-in at output second t as the desktop's zoompan crops it at
  // that frame: [zoom, x, y, w, h], the window w by h from (x, y) in whole
  // frame pixels (push.js); null when nothing pushes in. The preview draws
  // the same window at its own scale. A drawn highlight anywhere in the
  // video makes the desktop's whole stream RGB before its push-in (its
  // drawing is laid over the frames), and there the window's corner is not
  // made even.
  push(t) {
    if (!this.pushes.length) return null;
    const even = !this.placements.some(p => p.kind === 'highlight');
    return pushAt(this.pushes, this.frame(t) / this.fps, this.fps, [this.W, this.H], even);
  }

  // [id, characters] of each text whose characters no font of the project
  // draws: left out of the drawing, as the desktop leaves them out (a text
  // that loses them all shows nothing).
  undrawable() {
    return [...this.texts].filter(([, plan]) => plan && plan.absent).map(([p, plan]) => [p.item.id, plan.absent]);
  }

  // The placements shown at frame time tf over the footage, in drawing
  // order (the marks first: they go under the push-in). A text shows over
  // its layout's own window (its last word's hold can outlast a short
  // window), and not at all without one.
  active(tf) {
    return this.placements.filter(p => {
      const plan = p.kind === 'text' ? this.texts.get(p) : null;
      if (p.kind === 'text' && !(plan && plan.steps)) return false;
      const [start, end] = plan ? [plan.steps[0].start, plan.steps[plan.steps.length - 1].end] : [p.start, p.end];
      return tf >= start && tf < end;
    });
  }

  // What is drawn at output second t, in drawing order, and where:
  // [{kind, id, box, hit?}] (`stack`); `push` marks where the push-in is
  // applied, listed when something pushes in.
  layers(t) {
    const tf = this.frame(t) / this.fps;
    this.ctx.save();                   // a credit's place sets the font
    const out = this.stack(t, tf, this.shownAt(tf), false).filter(layer => layer.kind !== 'push' || this.pushes.length)
      .map(({kind, id, box, hit}) => ({kind, id, box: box(), ...(hit ? {hit: hit()} : {})}));
    this.ctx.restore();
    return out;
  }

  box(p, tf) {
    if (MARKS.has(p.kind)) {
      const [x0, y0, x1, y1] = p.item.bbox;
      return [x0 * this.W, y0 * this.H, x1 * this.W, y1 * this.H];
    }
    if (p.kind === 'broll') return [0, 0, this.W, this.H];
    if (p.kind === 'image') return this.picturePlace(p, tf).box;
    const {look, steps} = this.texts.get(p), top = steps[steps.length - 1].top;
    return [0, top, this.W, top + look.lineH * look.tokenLines.length];
  }

  // Where the preview grabs a cutaway, picture or text at frame time tf:
  // a cutaway's frame; a picture's place once it has entered; a text's
  // lines, turned by its tilt about their middle. A layer's `box` stays
  // what the desktop's drawing is compared in (a text's whole band).
  hit(p, tf) {
    if (p.kind === 'broll') return {box: [0, 0, this.W, this.H]};
    if (p.kind === 'image') {
      const {g} = this.picturePlace(p, tf);
      return {box: [g.x, g.y, g.x + g.dw + 2 * g.bt, g.y + g.dh + 2 * g.bt]};
    }
    const plan = this.texts.get(p), box = linesBox(plan, {W: this.W, H: this.H}, this.fonts);
    return {box, tilt: plan.look.tilt, pivot: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]};
  }

  drawLayer(p, tf, playing) {
    if (p.kind === 'broll') this.drawCutaway(p, tf, playing);
    else if (p.kind === 'image') this.drawPicture(p, tf);
    else this.drawText(this.texts.get(p), tf);
  }

  // An on-screen text at frame time tf. A templated one shows the frame of
  // its clip the desktop shows then (the last one started, a frame every
  // 1 / fps from its start); the classic text is drawn at the frame's own
  // time, as the desktop's text filter draws it.
  drawText(plan, tf) {
    const since = tf - plan.steps[0].start;
    const local = plan.look.template ? Math.floor(since * this.fps + 1e-6) / this.fps : since;
    textLayer(this.ctx, plan, local, {W: this.W, H: this.H}, this.fonts);
  }

  // How opaque a cutaway or picture is at frame time tf: in over `fade`
  // seconds and out over its quicker exit or `fade`, on the video's frames;
  // the desktop's two fades multiply.
  faded(p, tf, fade) {
    const out = p.exit || fade;
    return fadeAt(tf, round3(p.start), fade, this.fps) * (1 - fadeAt(tf, round3(p.end - out), out, this.fps));
  }

  // Centred, covering the frame (the overflow cropped), as a cutaway shows.
  drawCover(source, sw, sh) {
    const scale = Math.max(this.W / sw, this.H / sh);
    const dw = sw * scale, dh = sh * scale;
    this.ctx.drawImage(source, (this.W - dw) / 2, (this.H - dh) / 2, dw, dh);
  }

  // A cutaway covers the frame, fading in and out (quicker out where a
  // pause cuts it short). A still holds its picture; a video plays from the
  // moment it was anchored at (`clip_anchor_offset` seconds into the clip),
  // aimed a quarter frame into each of its frames; paused, it shows the
  // frame at the playhead.
  drawCutaway(p, tf, playing) {
    this.ctx.save();
    this.ctx.globalAlpha = this.faded(p, tf, CUTAWAY_FADE_S);
    if (!isVideoCutaway(p.kind, p.item)) {
      const image = this.images.get(p.item.path);
      this.drawCover(image, image.width, image.height);
    } else {
      const video = this.videos.get(p.item.path);
      const local = Number(p.item.clip_anchor_offset || 0) + (tf - p.start) + 0.25 / this.fps;
      if (!this.entered.has(video) || Math.abs(video.currentTime - local) > (playing ? DRIFT_S : 0.5 / this.fps))
        video.currentTime = local;
      this.entered.add(video);
      if (playing && video.paused) video.play().catch(() => {});
      if (!playing && !video.paused) video.pause();
      this.drawCover(video, video.videoWidth, video.videoHeight);
    }
    this.ctx.restore();
  }

  // Cutaways outside the current time stop, so they re-seek on the next entry.
  restCutaways(active) {
    const inside = new Set(active.map(p => this.videos.get(p.item.path)));
    for (const video of this.entered)
      if (!inside.has(video)) { video.pause(); this.entered.delete(video); }
  }

  // Whether a cutaway on screen is still seeking: its frame is not drawn yet.
  seeking() { return [...this.entered].some(video => video.seeking); }

  // Whether a cutaway carries a borrowed clip's credit drawn here (one whose
  // font the job lacks is named by the chip).
  credited(p) {
    const credit = this.job.rules.attribution;
    return isVideoCutaway(p.kind, p.item) && !!p.item.source_channel && !!credit && credit.font in this.job.fonts;
  }

  // Where a borrowed clip's credit goes, its font set on the context: its
  // channel's name in its corner at its margin, by the text's advance width
  // and ink height. On a wall (`left_wall`, `right_wall`, `left_wall_top`,
  // `right_wall_top`) it is turned a quarter, its letters' feet to the wall,
  // reading down the left one and up the right one, its lower end `lift` of
  // the height above the frame's bottom (on a top one its upper end `lift`
  // below the top): `x`
  // and `baseline` are then in the frame turned to lay that wall at its
  // bottom (the margin off the wall), `wall` the side, `box` in the frame.
  creditPlace(item) {
    const credit = this.job.rules.attribution, text = String(item.source_channel);
    this.ctx.font = fontString(credit.font, credit.size);
    const m = this.ctx.measureText(text), height = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    const position = String(credit.position || 'bottom_right').toLowerCase().replace(/-/g, '_');
    const wall = position.match(/^(left|right)_(wall|wall_top)$/);
    if (wall) {
      const y0 = wall[2] === 'wall_top' ? this.H * credit.lift : this.H * (1 - credit.lift) - m.width, y1 = y0 + m.width;
      const top = this.W - credit.margin - height, left = wall[1] === 'left', side = left ? credit.margin : top;
      return {text, x: left ? y0 : this.H - y1, baseline: top + m.actualBoundingBoxAscent, wall: `${wall[1]}_wall`,
              box: [side, y0, side + height, y1]};
    }
    const x = position.endsWith('left') ? credit.margin : this.W - m.width - credit.margin;
    const top = position.startsWith('top') ? credit.margin : this.H - height - credit.margin;
    return {text, x, baseline: top + m.actualBoundingBoxAscent, box: [x, top, x + m.width, top + height]};
  }

  // The credit over its clip, fading with it: its outline (twice its
  // width, half of it outside the letters) under its letters, each at the
  // credit's opacity.
  drawCredit(p, tf) {
    const credit = this.job.rules.attribution, ctx = this.ctx;
    ctx.save();
    const {text, x, baseline, wall} = this.creditPlace(p.item);
    if (wall === 'left_wall') {
      ctx.translate(this.W, 0);
      ctx.rotate(Math.PI / 2);
    } else if (wall) {
      ctx.translate(0, this.H);
      ctx.rotate(-Math.PI / 2);
    }
    ctx.globalAlpha = credit.opacity * this.faded(p, tf, CUTAWAY_FADE_S);
    outlined(ctx, text, x, baseline, cssColour(credit.colour), credit.stroke, cssColour(credit.stroke_colour));
    ctx.restore();
  }

  // Where a picture is drawn at frame time tf: placed by the desktop's rule
  // (equal-area size, its corner, borders), entering as its `entry` says
  // (scaled about its middle, moved down), fading in over the look's
  // transition and out over it, or quicker where a pause cuts it short.
  picturePlace(p, tf) {
    const image = this.images.get(p.item.path), overlay = this.style.overlay;
    const alpha = (this.job.assets[p.item.path] || this.uploads.get(p.item.path)).alpha;
    const {size, position} = drawnItem(this.dragged, p.item);
    const g = overlayGeometry(size, position, image.width, image.height, alpha, this.W, this.H, overlay);
    const w = g.dw + 2 * g.bt, h = g.dh + 2 * g.bt;
    const {scale, dy} = entryAt(p.item.entry, (tf - p.start) / overlay.transition_s);
    const cx = g.x + w / 2, cy = g.y + h / 2 + dy;
    return {g, image, alpha, scale, cx, cy, opacity: this.faded(p, tf, overlay.transition_s),
            box: [cx - w * scale / 2, cy - h * scale / 2, cx + w * scale / 2, cy + h * scale / 2]};
  }

  // A transparent picture is drawn borderless (bt 0), unless the channel
  // flattens transparency onto white: then the white box is bordered too.
  // The bordered picture is made once while it shows and faded whole, as
  // the desktop fades it (made again when a drag resizes it).
  drawPicture(p, tf) {
    const {g, image, alpha, scale, cx, cy, opacity} = this.picturePlace(p, tf), overlay = this.style.overlay;
    const w = g.dw + 2 * g.bt, h = g.dh + 2 * g.bt, slot = this.slot(p), size = `${g.dw}x${g.dh}`;
    if (slot.size !== size) [slot.element, slot.size] = [bordered(g, image, alpha, overlay), size];
    const element = slot.element;
    this.ctx.save();
    this.ctx.globalAlpha = opacity;
    this.ctx.translate(cx, cy);
    this.ctx.scale(scale, scale);
    this.ctx.drawImage(element, -w / 2, -h / 2);
    this.ctx.restore();
  }

  // The lines of the cue shown at `shown`, top first (an empty row keeps
  // its place, a long one wraps), and where they sit. libass sizes a font
  // by its cell (the win ascent plus descent the job carries per font),
  // the canvas by its em; rows sit a cell apart, the last one's descent on
  // the block's bottom, which is a whole pixel count above the frame's
  // bottom (the desktop's MarginV).
  layoutCaptions(shown) {
    const {ctx, W, H} = this, cap = lookOf(this.style.captions, shown.cue), name = this.style.fonts.captions;
    const cell = name ? this.job.font_metrics[name] : ARIAL;
    const rows = shown.cue.rows;
    const slots = Math.max(this.captionSlots, ...rows.map(row => row.position + 1));
    const lines = [];
    for (let position = 0; position < slots; position++) {
      // A line under the top one may have its own size (the look's `bottom_size`).
      const size = position && cap.bottom_size ? cap.bottom_size : cap.size;
      const font = `${shown.cue.style === 'Narrator' && cap.italic_narrator ? 'italic ' : ''}bold ${size * cell.em}px "${this.font('captions')}"`;
      ctx.font = font;
      const gap = ctx.measureText(' ').width, row = rows.find(r => r.position === position);
      if (!row) { lines.push({row: null, pieces: [], size, font}); continue; }
      // The words the cue pops when this row carries them (a Japanese text has no spaces to find them by), spaced
      // in its speaker's language; any other row's text breaks at its own spaces.
      const popped = !row.pending && row.original && shown.cue.words;
      const words = (row.pending ? PENDING.split(' ') : popped ? shown.cue.words.map(w => w.text) : row.text.split(' '))
        .map(word => cap.uppercase && !row.pending ? word.toUpperCase() : word);
      const locale = popped && speakerLanguage(shown.cue.style, shown.cue.text, this.doc.metadata);
      const spaced = words.map((word, i) => !popped || (i > 0 && wordGap(words[i - 1], word, locale) === ' '));
      const units = breakUnits(words, spaced).map(unit => unit.map(piece => ({...piece, width: ctx.measureText(piece.text).width})));
      const along = unit => unit.reduce((sum, piece, i) => sum + piece.width + (i && piece.space ? gap : 0), 0);
      for (const [from, to] of wrapRow(units.map(along), units.map(unit => unit[0].space ? gap : 0), W - 2 * SIDE_MARGIN)) {
        // A piece's own left edge in its line: no space opens a line.
        let x = 0;
        const pieces = units.slice(from, to).flat().map((piece, i) => {
          x += i && piece.space ? gap : 0;
          const placed = {...piece, x};
          x += piece.width;
          return placed;
        });
        lines.push({row, pieces, width: x, size, font});
      }
    }
    const height = ownHeight(this.style.captions, shown.cue) ? cap.bottom : this.dragBottom ?? this.bottom;
    const bottom = H - Math.trunc(H * (1 - height));
    const under = k => lines.slice(k + 1).reduce((sum, line) => sum + line.size, 0);
    return {lines, bottom, top: bottom - under(-1), baseline: k => bottom - lines[k].size * cell.descent - under(k)};
  }

  // The caption the desktop's burn shows on the frame output second t falls
  // in, and its word being said (`cueAt`), or null.
  cueAt(t) {
    return cueAt(this.cues, burnMs(this.frame(t), this.fps), cue => lookOf(this.style.captions, cue).animation);
  }

  // Whether the caption at time t sits at its look's own height: dragging moves the others'.
  captionFixed(t) {
    const shown = this.cueAt(t);
    return !!shown && ownHeight(this.style.captions, shown.cue);
  }

  // The caption block at time t in frame pixels ({top, bottom}), or null
  // when no caption shows: what the preview lets the user drag.
  captionBox(t) {
    const shown = this.cueAt(t);
    if (!shown || !shown.cue.rows.length) return null;
    this.ctx.save();
    const {top, bottom} = this.layoutCaptions(shown);
    this.ctx.restore();
    return {top, bottom};
  }

  // The caption block at time t: rows top first, the current word of the
  // row carrying the spoken words popped, a row waiting for its
  // translation grey and plain. As libass draws the block (one event):
  // the look's drop shadow when it has one (the speech's: the outlined
  // words again, black and half clear, that many pixels down and right),
  // then every word's outline, then every fill, so a wrapped line's
  // outline never covers the line above.
  drawCaptions(t) {
    const shown = this.cueAt(t);
    if (!shown || !shown.cue.rows.length) return;
    const {ctx, W} = this, cap = lookOf(this.style.captions, shown.cue);
    ctx.save();
    const layout = this.layoutCaptions(shown), words = [];
    layout.lines.forEach((line, k) => {
      if (!line.pieces.length) return;
      const colours = rowColours(line.row.position, cap), left = W / 2 - line.width / 2;
      for (const piece of line.pieces)
        words.push({text: piece.text, x: left + piece.x, y: layout.baseline(k), font: line.font, plain: line.row.pending,
                    outline: colours.outline, fill: line.row.pending ? '#c8c8c8'
                      : line.row.original && piece.word === shown.wordIndex ? colours.pop : colours.fill});
    });
    const bordered = words.filter(word => !word.plain), stroke = cap.stroke > 0;   // a pending row is plain
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.lineWidth = cap.stroke * 2;
    if (cap.shadow > 0) for (const word of bordered) {
      ctx.strokeStyle = ctx.fillStyle = CAPTION_SHADOW;
      ctx.font = word.font;
      if (stroke) ctx.strokeText(word.text, word.x + cap.shadow, word.y + cap.shadow);
      ctx.fillText(word.text, word.x + cap.shadow, word.y + cap.shadow);
    }
    if (stroke) for (const word of bordered) {
      ctx.strokeStyle = hexColour(word.outline);
      ctx.font = word.font;
      ctx.strokeText(word.text, word.x, word.y);
    }
    for (const word of words) {
      ctx.fillStyle = word.fill;
      ctx.font = word.font;
      ctx.fillText(word.text, word.x, word.y);
    }
    ctx.restore();
  }
}

// The picture `image` at its size in `g` (overlayGeometry's), inside its
// borders (outer first) when it has any, on white when it is transparent
// and the channel flattens it so.
function bordered(g, image, alpha, overlay) {
  const w = g.dw + 2 * g.bt, h = g.dh + 2 * g.bt, canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d');
  let x = 0, y = 0, bw = w, bh = h;
  if (g.bt) for (const [width, colour] of [...overlay.borders].reverse()) {
    if (width <= 0) continue;
    ctx.fillStyle = colour;
    ctx.fillRect(x, y, bw, bh);
    x += width; y += width; bw -= 2 * width; bh -= 2 * width;
  }
  if (alpha && overlay.fill_white) {
    ctx.fillStyle = 'white';
    ctx.fillRect(g.bt, g.bt, g.dw, g.dh);
  }
  ctx.drawImage(image, g.bt, g.bt, g.dw, g.dh);
  return canvas;
}

// An item as it is drawn: with the fields of `dragged` ({id, fields}, or
// none) when it is the dragged one.
const drawnItem = (dragged, item) => dragged && dragged.id === item.id ? {...item, ...dragged.fields} : item;
// The renderer plays a cutaway as video only when it says so; any other is a still.
const isVideoCutaway = (kind, item) => kind === 'broll' && item.type === 'video';
// Where a blur's box is at frame time tf: its second's spot (the first
// before its run, the last after it).
const spotAt = (run, tf) => run.spots.find(spot => tf < spot.end) || run.spots[run.spots.length - 1];

// A picture at half size, each 2 x 2 pixels averaged (its sides even).
function halved({data, width, height}) {
  const w = width / 2, h = height / 2, out = new ImageData(w, h), px = out.data;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const a = 4 * (2 * y * width + 2 * x), b = a + 4 * width, k = 4 * (y * w + x);
      for (let c = 0; c < 4; c++) px[k + c] = (data[a + c] + data[a + 4 + c] + data[b + c] + data[b + 4 + c] + 2) >> 2;
    }
  return out;
}

// Where the desktop's filters put a picture of [cw, ch] fitted in a [W, H]
// frame ([x, y, w, h] pixels), the proxy's included: scaled down to fit,
// each side rounded, centred with the offsets floored to even pixels (the
// colour comes in 2 x 2 blocks); a pad keeps whole blocks of the picture
// too (`padded`: its sides floored to even), an overlay keeps every row.
function fitted([cw, ch], [W, H], padded) {
  const w = Math.min(W, Math.round(H * cw / ch)), h = Math.min(H, Math.round(W * ch / cw));
  const kept = padded ? ~1 : ~0;
  return [Math.trunc((W - w) / 2) & ~1, Math.trunc((H - h) / 2) & ~1, w & kept, h & kept];
}

// The ONE setup of a compositor, the preview's and the final's alike: its
// fonts, cutaway videos and picture bitmaps (`load`), the editor's uploaded
// pictures (`uploads`: name to meta) and, when the job grades, the look pass
// on the instance's own graphics context, with the job's colour tables
// decoded once with their stored values (no colour management: they are
// data, not pictures). Returns the pass, or null when the job grades nothing
// or this browser has no WebGL2 (the caller says what that means: the
// preview opens the job ungraded and the page says so once the document
// shows a look). `looks`: {lost(pass), restored(pass)}, what the pass's
// graphics context losing and getting back does.
export async function setupCompositor(compositor, {job, dir, doc}, {looks, uploads}) {
  await compositor.load();
  for (const [name] of usedUploads(doc, uploads).filter(([, meta]) => meta.role === 'picture')) await addUpload(compositor, name, await readFile(dir, 'uploads/' + name));
  if (!carriesLooks(job)) return null;
  const luts = {};
  for (const [run, path] of Object.entries(job.luts))
    luts[run] = await createImageBitmap(await readFile(dir, path), {colorSpaceConversion: 'none'});
  let pass;
  try {
    pass = new LookPass(compositor.W, compositor.H, luts);
  } catch (error) {
    for (const bitmap of Object.values(luts)) bitmap.close();
    if (error.message !== NO_WEBGL2) throw error;
    return null;
  }
  if (looks) {
    pass.canvas.addEventListener('webglcontextlost', () => looks.lost(pass));
    pass.canvas.addEventListener('webglcontextrestored', () => looks.restored(pass));
  }
  compositor.looks = pass;
  return pass;
}

// An uploaded picture decoded for a compositor, bordered unless transparent.
export async function addUpload(target, name, file) {
  await target.addImage(name, file, hasAlpha(await file.arrayBuffer(), extensionOf(name)));
}

// Resolves once the first frame is decoded; rejects on a decode error,
// including one that happened before this was called.
export function mediaReady(media, what) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('This browser cannot play ' + what + '.'));
    if (media.error) return fail();
    if (media.readyState >= 2) return resolve();
    media.onloadeddata = () => resolve();
    media.onerror = fail;
  });
}
