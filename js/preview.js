// The preview's gestures. A click selects the topmost text, picture,
// cutaway or mark under the pointer; a drag moves a text or a picture (it
// snaps to the margins, the middle and the captions' top, each named in
// the status; Shift drags freely), a corner handle resizes it (keeping its
// aspect), the round handle above a templated text turns it; the arrows
// nudge the selection while the preview has the focus; a double-click on
// an empty spot adds a text there. A mark's box is moved and resized freely
// (its box shows while it is dragged, the mark is drawn again once it is
// released). The Circle, Arrow and Zoom tools draw a mark over the box
// dragged out with them; the Blur tool draws a blur there (a blur of the
// creator's own is moved and resized like a mark, the check's is selected only). The caption block is dragged up and down; with a
// followed clip selected, a drag on the footage itself pans its crop. The
// selection's box and handles are drawn over each preview frame, never into
// a saved frame.
import {NUDGE_STEP, dragBox, handlesOf, hitTest, marginSnaps, nudged, snapBox, tiltAt, unturned} from './handles.js';
import {unplaced} from './faces.js';
import {viewFrame} from './reframe.js';
import {clamp, clamp01, clampSize} from './geometry.js';
import {isHold, round3} from './remap.js';
import {CLASSIC_NO_TILT, RANGES} from './rules.js';
import {isPlaced} from './textlayout.js';
import {$} from './dom.js';
import {cssVar} from './timeline.js';

const HANDLE_PX = 10;                 // a handle is grabbed within this many screen pixels
const SNAP_PX = 6;                    // a moved box snaps within this many screen pixels
const TILT_PX = 24;                   // the round handle sits this far above the box
const NUDGE = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
const TOOLS = ['circle', 'arrow', 'zoom', 'blur'];
const FAMILY = {text: 'overlays', image: 'overlays', highlight: 'overlays', zoom: 'overlays', broll: 'broll'};

// The layers' grab boxes, as handles.js reads them.
const hits = layers => layers.filter(layer => layer.hit).map(({kind, id, hit}) => ({kind, id, ...hit}));
// A blur layer's selection: `blur<k>` is the creator's k-th, `found<k>` the check's.
const blurSelection = id => ({kind: 'blur', found: id.startsWith('found'), index: Number(id.replace(/\D+/, ''))});
const blurId = sel => (sel.found ? 'found' : 'blur') + sel.index;

export class Preview {
  // What a drag sets on each kind that moves here (blurs and the
  // crop add theirs): where a box at `box` puts the item, the size range
  // and the side a corner scales it by, and the size it is drawn at now.
  static kinds = {
    // A mark: its box, set freely (the aspect is the editor's); its drawing is made again at Produce.
    highlight: {mark: true},
    zoom: {mark: true},
    // A blur: its box in the clip's frame, set freely like a mark's.
    blur: {mark: true},
    // A text: its block's centre across and its top; resized, its size follows its block's height.
    text: {place: ([x0, y0, x1], W, H) => ({x: (x0 + x1) / 2 / W, y: y0 / H}), range: RANGES.textSize,
           side: box => box[3] - box[1], size: (compositor, item) => compositor.textPlan(item.id).look.share},
    // A picture: its bordered element's top-left; resized, its size follows its width.
    image: {place: ([x0, y0], W, H) => ({x: x0 / W, y: y0 / H}), range: RANGES.pictureSize,
            side: box => box[2] - box[0], size: (compositor, item) => clampSize(item.size)},
  };

  // `app`: {opened, compositor, player, doc, selection() (the resolved
  // one), select, setItem(family, id, fields, label) -> bool,
  // setBlur(index, fields, label) -> bool, setCrop(start, end, centre) -> bool, setClip(index, fields) -> bool, drawBlur(box), drawMark(tool, box),
  // addText([x, y] shares of the frame), edit, say}.
  constructor(canvas, app) {
    this.canvas = canvas;
    this.app = app;
    this.accent = cssVar('--accent');
    this.tool = null;                  // the mark tool armed (TOOLS), or none
    this.band = null;                  // the box being dragged out or moved ([x0, y0, x1, y1], frame pixels), or none
    document.addEventListener('themechange', () => { this.accent = cssVar('--accent'); });
    canvas.addEventListener('pointerdown', event => this.down(event));
    canvas.addEventListener('pointermove', event => this.hover(event));
    canvas.addEventListener('keydown', event => this.key(event));
    canvas.addEventListener('dblclick', event => this.added(event));
  }

  // A double-click on nothing (no item, no caption) adds a text there.
  added(event) {
    if (!this.app.opened || this.tool) return;
    const [x, y] = this.at(event), {W, H} = this.app.compositor;
    if (!this.grab(x, y)) this.app.addText([x / W, y / H]);
  }

  // The tool `tool` armed for the next drag over the picture (armed again: put down).
  arm(tool) {
    this.tool = this.tool === tool ? null : tool;
    for (const name of TOOLS) $(name + 'Tool').setAttribute('aria-pressed', String(name === this.tool));
    if (this.tool) this.canvas.dataset.tool = this.tool;
    else delete this.canvas.dataset.tool;
    this.app.say(this.tool ? `Drag over the picture to draw the ${this.tool}.` : '');
  }

  // A pointer's place in the video's pixels, and how many of them one screen pixel is.
  at(event) {
    const r = this.canvas.getBoundingClientRect(), {W, H} = this.app.compositor;
    return [(event.clientX - r.left) * W / r.width, (event.clientY - r.top) * H / r.height];
  }
  // A box of the picture as a mark's box: shares of the frame before the push-in (where marks are
  // drawn and stored), kept inside the frame.
  shares(box) {
    const {compositor, player} = this.app, [x0, y0, x1, y1] = compositor.underPush(box, player.time);
    return [x0 / compositor.W, y0 / compositor.H, x1 / compositor.W, y1 / compositor.H].map(clamp01);
  }

  // A box of the picture as a blur's box: shares of the clip's frame as filmed (the frame before
  // the push-in, then back through the clip's turn and framing at the playhead).
  clipBox(box) {
    return unplaced(this.shares(box), ...this.app.compositor.framingAt(this.app.player.time));
  }

  // Follows the pointer from the press `event` until it is released or lost: `move` at each step
  // (the pointer captured), `done` once at the end.
  follow(event, move, done) {
    const canvas = this.canvas;
    const end = e => {
      for (const [type, listener] of [['pointermove', move], ['pointerup', end], ['pointercancel', end]])
        canvas.removeEventListener(type, listener);
      done(e);
    };
    canvas.setPointerCapture(event.pointerId);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  perPixel() { return this.app.compositor.W / this.canvas.getBoundingClientRect().width; }

  // The selected item's grab box at output second t, or null (no item
  // selected, or it does not show then).
  selected(t) {
    const sel = this.app.selection();
    if (sel && sel.kind === 'blur') return hits(this.app.compositor.layers(t)).find(hit => hit.kind === 'blur' && hit.id === blurId(sel)) || null;
    if (!sel || sel.kind !== 'item') return null;
    return hits(this.app.compositor.layers(t)).find(hit => hit.id === sel.id && FAMILY[hit.kind] === sel.family) || null;
  }

  // Whether the text `hit` turns: a templated one (a classic text cannot).
  turns(hit) {
    return hit.kind === 'text' && !!this.app.compositor.textPlan(hit.id).look.template;
  }

  // Whether a press on `hit` moves it: a text, picture, mark, or a blur of the creator's own.
  movable(hit) {
    return !!Preview.kinds[hit.kind] && !(hit.kind === 'blur' && hit.id.startsWith('found'));
  }

  // A grab box's handles where they show (turned with its text): a text's
  // and a picture's corners, the round one above a templated text.
  handles(hit) {
    if (!hit || !Preview.kinds[hit.kind] || !this.movable(hit)) return [];
    const out = handlesOf(hit.box, this.turns(hit) ? 'turnable' : null, TILT_PX * this.perPixel());
    if (!hit.tilt) return out;
    return out.map(h => { const [x, y] = unturned([h.x, h.y], -hit.tilt, hit.pivot); return {...h, x, y}; });
  }

  // The handle of the selection, else the topmost layer, under (x, y): [hit, handle name] or null.
  grab(x, y) {
    const t = this.app.player.time, selected = this.selected(t), reach = HANDLE_PX * this.perPixel();
    const handle = this.handles(selected).find(h => Math.hypot(h.x - x, h.y - y) <= reach);
    if (handle) return [selected, handle.name];
    const hit = hitTest(hits(this.app.compositor.layers(t)), x, y);
    return hit && [hit, hit.kind === 'caption' ? 'caption' : 'move'];
  }

  // What a press would grab, for the cursor (station.css): a handle, a
  // text or picture to move, the caption block.
  hover(event) {
    if (!this.app.opened || event.buttons || this.tool) return;
    const grabbed = this.grab(...this.at(event));
    const grab = grabbed && (grabbed[1] !== 'move' || this.movable(grabbed[0])) ? grabbed[1] : '';
    if (this.canvas.dataset.grab !== grab) this.canvas.dataset.grab = grab;
  }

  down(event) {
    if (!this.app.opened || event.button !== 0) return;
    if (this.tool) return this.drawTool(event);
    const grabbed = this.grab(...this.at(event));
    if (!grabbed) return this.dragCrop(event);
    event.preventDefault();
    this.canvas.focus();
    const [hit, handle] = grabbed;
    if (handle === 'caption') return this.dragCaption(event);
    if (hit.kind === 'label') return this.app.select({kind: 'labels'});
    const sel = this.app.selection(), family = FAMILY[hit.kind];
    if (hit.kind === 'blur') {
      if (!sel || sel.kind !== 'blur' || blurId(sel) !== hit.id) this.app.select(blurSelection(hit.id));
    } else if (!sel || sel.kind !== 'item' || sel.id !== hit.id || sel.family !== family)
      this.app.select({kind: 'item', family, id: hit.id});
    if (this.movable(hit)) this.dragItem(event, hit, handle);
  }

  // The size a text or picture is drawn at now (read before a drag lays it out again).
  size(hit) {
    return Preview.kinds[hit.kind].size(this.app.compositor, this.item(hit));
  }

  // The document's text or picture `hit` grabs.
  item(hit) {
    return this.app.doc().overlays.find(other => other.id === hit.id);
  }

  // The fields a text or picture gets when its grab box becomes `box`;
  // resized (`size`: its size before), its size scaled as the box.
  fields(hit, box, size = null) {
    const kind = Preview.kinds[hit.kind], {W, H} = this.app.compositor;
    if (hit.kind === 'blur') return {box: this.clipBox(box)};
    if (kind.mark) return {bbox: this.shares(box)};
    const out = {position: kind.place(box, W, H)};
    if (size !== null) out.size = clamp(size * kind.side(box) / kind.side(hit.box), kind.range);
    return out;
  }

  // A text, picture or mark dragged by `handle` ('move', a corner, 'tilt'): a text or picture is
  // drawn where it goes while dragged (only its own drawing is made again), a mark's box is shown
  // there (it is drawn again at Produce); set in one edit when released; cancelled (the pointer
  // lost), nothing changes.
  dragItem(event, hit, handle) {
    const {compositor, player} = this.app, start = this.at(event), tolerance = SNAP_PX * this.perPixel();
    const mark = !!Preview.kinds[hit.kind].mark;
    const caption = compositor.captionBox(player.time);
    const snaps = marginSnaps(compositor.W, compositor.H, compositor.style, caption ? caption.top : null);
    // A corner is pulled in the box's own frame (a tilted text's turned back).
    const local = point => hit.tilt && handle !== 'move' ? unturned(point, hit.tilt, hit.pivot) : point;
    const size = handle === 'move' || handle === 'tilt' || mark ? null : this.size(hit);
    let fields = null, labels = [];
    this.follow(event, e => {
      const point = this.at(e);
      if (handle === 'tilt') fields = {tilt: clamp(tiltAt(hit.pivot, point), RANGES.tilt)};
      else {
        const [[x0, y0], [x, y]] = [local(start), local(point)];
        let box = dragBox(hit.box, handle, x - x0, y - y0, {aspect: !mark});
        labels = [];
        if (handle === 'move' && !mark && !e.shiftKey) ({box, labels} = snapBox(box, snaps, tolerance));
        fields = this.fields(hit, box, size);
        if (mark) this.band = box;
      }
      if (!mark) compositor.drag({id: hit.id, fields});
      this.app.say(labels.length ? `On the ${labels.join(' and ')}.` : '');
      player.render();
    }, e => {
      compositor.drag(null);
      this.band = null;
      if (e.type === 'pointercancel' || !fields) return player.render();
      const label = handle === 'tilt' ? `tilted ${fields.tilt} degrees` : handle !== 'move' ? 'resized'
        : `placed${labels.length ? ` on the ${labels.join(' and ')}` : ''}`;
      const done = hit.kind === 'blur' ? this.app.setBlur(blurSelection(hit.id).index, fields, label)
        : this.app.setItem(FAMILY[hit.kind], hit.id, fields, label);
      if (!done) player.render();
    });
  }

  // A mark drawn over the box dragged out with the armed tool (shown while dragged), at the
  // playhead; the tool is put down after. A box too small to be one is said, nothing is drawn.
  drawTool(event) {
    event.preventDefault();
    this.canvas.focus();
    const {player} = this.app, from = this.at(event), tool = this.tool;
    const box = point => [Math.min(from[0], point[0]), Math.min(from[1], point[1]), Math.max(from[0], point[0]), Math.max(from[1], point[1])];
    this.follow(event, e => {
      this.band = box(this.at(e));
      player.render();
    }, e => {
      const [x0, y0, x1, y1] = this.band || box(this.at(e)), least = HANDLE_PX * this.perPixel();
      this.band = null;
      player.render();
      if (e.type === 'pointercancel') return;
      if (x1 - x0 < least || y1 - y0 < least) return this.app.say(`Drag a box over what to ${tool === 'blur' ? 'blur' : 'mark'}.`, true);
      this.arm(null);
      if (tool === 'blur') this.app.drawBlur(this.clipBox([x0, y0, x1, y1]));
      else this.app.drawMark(tool, this.shares([x0, y0, x1, y1]));
    });
  }

  // The footage of the selected clip dragged sideways where it follows its
  // subject: its crop for the shot at the playhead moves with the pointer
  // (the footage goes where the pointer goes), drawn live over the footage;
  // set for the whole shot when released (a click or a cancelled drag
  // changes nothing).
  dragCrop(event) {
    const {compositor, player} = this.app, sel = this.app.selection(), t = player.time;
    if (!sel || sel.kind !== 'clip') return;
    const [index, seg] = compositor.remap.segmentAt(t), clips = compositor.job.footage.clips;
    if (index !== sel.index || isHold(seg)) return;
    if (seg.at) return this.dragPoint(event, index, seg);
    const source = compositor.remap.outputToSource(t), followed = compositor.followedAt(seg, source);
    if (!followed) return;
    const {clip, second} = followed;
    event.preventDefault();
    this.canvas.focus();
    const [start, end] = compositor.framer.shotAt(clip, second), [W, H] = [compositor.W, compositor.H];
    const [zoom, from] = compositor.viewAt(seg, source);
    const [[x0, , x1]] = viewFrame(clips[clip].resolution, [W, H], zoom, 0.5, 0.5), window = x1 - x0;
    const startX = this.at(event)[0];
    let centre = from, moved = false;
    this.follow(event, e => {
      const dx = this.at(e)[0] - startX;
      moved = moved || Math.abs(dx) >= SNAP_PX * this.perPixel();
      centre = clamp(from - dx / W * window, [window / 2, 1 - window / 2]);
      compositor.dragCrop({start, end, centre});
      player.render();
    }, e => {
      compositor.dragCrop(null);
      if (e.type === 'pointercancel' || !moved || !this.app.setCrop(start, end, centre)) player.render();
    });
  }

  // The footage of a clip with its own point (`seg.at`) dragged: the point
  // moves with the pointer, both ways where the view leaves room (the
  // footage goes where the pointer goes), drawn live; set on the clip when
  // released (a click or a cancelled drag changes nothing).
  dragPoint(event, index, seg) {
    const {compositor, player} = this.app, [W, H] = [compositor.W, compositor.H];
    const view = compositor.viewAt(seg, compositor.remap.outputToSource(player.time));
    if (!view) return;
    event.preventDefault();
    this.canvas.focus();
    const clip = compositor.clipAt(compositor.remap.outputToSource(player.time));
    const [[x0, y0, x1, y1], [rx0, ry0, rx1, ry1]] = viewFrame(clip.resolution, [W, H], ...view);
    const wide = x1 - x0, tall = y1 - y0, from = [(x0 + x1) / 2, (y0 + y1) / 2], start = this.at(event);
    let at = from, moved = false;
    this.follow(event, e => {
      const [x, y] = this.at(e), dx = x - start[0], dy = y - start[1];
      moved = moved || Math.hypot(dx, dy) >= SNAP_PX * this.perPixel();
      at = [clamp(from[0] - dx / (W * (rx1 - rx0)) * wide, [wide / 2, 1 - wide / 2]),
            clamp(from[1] - dy / (H * (ry1 - ry0)) * tall, [tall / 2, 1 - tall / 2])];
      compositor.dragPoint(seg.id, at);
      player.render();
    }, e => {
      compositor.dragPoint(seg.id, null);
      if (e.type === 'pointercancel' || !moved || !this.app.setClip(index, {at})) player.render();
    });
  }

  // The caption block dragged up and down: released, its height is set
  // (and the captions selected); cancelled, it stays as it was.
  dragCaption(event) {
    const {compositor, player} = this.app, box = compositor.captionBox(player.time);
    if (compositor.captionFixed(player.time)) return this.app.select({kind: 'captions'});
    const offset = box.bottom - this.at(event)[1];
    this.follow(event, e => {
      compositor.dragBottom = Math.min(0.98, Math.max(0.1, (this.at(e)[1] + offset) / compositor.H));
      player.render();
    }, e => {
      const bottom = compositor.dragBottom;
      compositor.dragBottom = null;
      if (e.type === 'pointercancel') return player.render();
      if (bottom !== null) this.app.setCaptionHeight(bottom);
      this.app.select({kind: 'captions'});
    });
  }

  // The arrows nudge a selected text or picture by a pixel of the video
  // (Shift: 10), at least one stored step (`nudged`), from where it is
  // stored; any other key is the page's.
  key(event) {
    const step = NUDGE[event.key], hit = step && this.app.opened ? this.selected(this.app.player.time) : null;
    if (!hit || !Preview.kinds[hit.kind]?.place) return;
    event.preventDefault();
    event.stopPropagation();
    const {W, H} = this.app.compositor, n = event.shiftKey ? 10 : 1, item = this.item(hit);
    const position = nudged(isPlaced(item.position) ? item.position : null, Preview.kinds[hit.kind].place(hit.box, W, H),
                            step, n, W, H);
    const px = round3(step[0] ? Math.max(n, NUDGE_STEP * W) : Math.max(n, NUDGE_STEP * H));
    this.app.setItem(FAMILY[hit.kind], hit.id, {position}, `nudged ${px} px`);
  }

  // The box being dragged out or moved, the selection's box (turned with
  // its text) and handles over the preview frame just drawn, in the accent colour at the screen's scale;
  // a classic text's tooltip says why it has no round handle.
  drawHandles(ctx, t) {
    const hit = this.selected(t), title = hit && hit.kind === 'text' && !this.turns(hit) ? CLASSIC_NO_TILT : '';
    if (this.canvas.title !== title) this.canvas.title = title;
    const px = this.perPixel();
    if (this.band) {
      const [bx0, by0, bx1, by1] = this.band;
      ctx.save();
      this.app.compositor.scaled(ctx);
      ctx.strokeStyle = this.accent;
      ctx.lineWidth = 2 * px;
      ctx.setLineDash([6 * px, 4 * px]);
      ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
      ctx.restore();
    }
    if (!hit) return;
    const [x0, y0, x1, y1] = hit.box, r = HANDLE_PX * px / 2;
    ctx.save();
    this.app.compositor.scaled(ctx);
    ctx.strokeStyle = ctx.fillStyle = this.accent;
    ctx.lineWidth = 2 * px;
    if (hit.tilt) {
      ctx.translate(...hit.pivot);
      ctx.rotate(hit.tilt * Math.PI / 180);
      ctx.translate(-hit.pivot[0], -hit.pivot[1]);
    }
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.restore();
    ctx.save();
    this.app.compositor.scaled(ctx);
    ctx.fillStyle = this.accent;
    for (const h of this.handles(hit)) {
      ctx.beginPath();
      if (h.name === 'tilt') ctx.arc(h.x, h.y, r, 0, 2 * Math.PI);
      else ctx.rect(h.x - r, h.y - r, 2 * r, 2 * r);
      ctx.fill();
    }
    ctx.restore();
  }
}
