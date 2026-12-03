// The whole footage in a drawer under the timeline: its scenes (titled),
// its shot changes, its words once zoomed in, the stretches the edit plays
// shaded, the playhead's moment. Drag over it to select a stretch (the
// edges snap like a clip's, to words and shot changes; Shift drags
// freely), then "Add as a clip", or press inside the stretch and drag it
// onto the clips track (Esc, or a release elsewhere, cancels). A press becomes a drag once the pointer
// has moved MOVE_PX; a click clears the stretch. While a clip's edge is
// dragged on the timeline the strip marks where it lands. The wheel
// zooms, Shift+wheel scrolls. Collection seconds.
import {edgeSnaps, snapEdge} from './snap.js';
import {MOVE_PX, SNAP_PX, cssVar, fitCanvas, wheelView} from './timeline.js';

const PAD = 8, WORDS_PX_PER_S = 40;

export class Strip {
  constructor(canvas, handlers) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.handlers = handlers;
    this.data = null;
    this.view = null;
    this.selection = null;
    this.marker = null;
    this.drag = null;
    canvas.addEventListener('pointerdown', event => this.down(event));
    canvas.addEventListener('pointermove', event => this.move(event));
    canvas.addEventListener('pointerup', event => this.up(event));
    canvas.addEventListener('pointercancel', event => this.up(event));
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && this.drag && this.drag.out) this.finish('cancel');
    });
    canvas.addEventListener('wheel', event => this.wheel(event), {passive: false});
    new ResizeObserver(() => this.resize()).observe(canvas);
    document.addEventListener('themechange', () => this.draw());
  }

  resize() {
    fitCanvas(this.canvas, this.ctx);
    this.draw();
  }

  setData(data) {
    this.data = data;
    if (!this.view) this.view = {start: 0, span: data.duration};
    this.draw();
  }

  setPlayhead(t) {
    if (!this.data) return;
    this.data.playhead = t;
    this.draw();
  }

  get width() { return Math.max(1, this.canvas.clientWidth - 2 * PAD); }
  x(t) { return PAD + (t - this.view.start) / this.view.span * this.width; }
  t(x) { return this.view.start + (x - PAD) / this.width * this.view.span; }
  at(event) { return Math.min(Math.max(this.t(event.offsetX), 0), this.data.duration); }

  // The time axis in client pixels and the view in seconds (the browser tests aim with it).
  axis() {
    const r = this.canvas.getBoundingClientRect();
    return {left: r.left + PAD, width: this.width, start: this.view.start, span: this.view.span, top: r.top, bottom: r.bottom};
  }

  snapped(t, edge, free) {
    if (free) return t;
    const snap = snapEdge(t, this.drag.snaps[edge], SNAP_PX / this.width * this.view.span);
    return snap ? snap.t : t;
  }

  // The places a stretch's edges snap to are taken at the press, as the timeline takes a clip edge's.
  down(event) {
    if (!this.data) return;
    this.canvas.setPointerCapture(event.pointerId);
    const {words, cuts} = this.data;
    const sel = this.selection, t = this.at(event);
    this.drag = {x0: event.offsetX, from: t, dragging: false, before: sel, out: !!sel && t > sel.start && t < sel.end,
                 snaps: {start: edgeSnaps(words, cuts, 'start'), end: edgeSnaps(words, cuts, 'end')}};
  }

  move(event) {
    const drag = this.drag;
    if (!drag || (!drag.dragging && Math.abs(event.offsetX - drag.x0) <= MOVE_PX)) return;
    drag.dragging = true;
    if (drag.out) return this.handlers.dragOut(this.selection, event.clientX, event.clientY, 'move');
    const t = this.at(event), [a, b] = t >= drag.from ? [drag.from, t] : [t, drag.from];
    this.selection = {start: this.snapped(a, 'start', event.shiftKey), end: this.snapped(b, 'end', event.shiftKey)};
    this.handlers.preview(t >= drag.from ? this.selection.end : this.selection.start);     // the moving edge's frame
    this.draw();
  }

  // Released, a drag selects its stretch (one too short to be one, none)
  // and a click clears it; cancelled (the pointer lost), the stretch
  // stays as it was.
  up(event) {
    const drag = this.drag;
    if (drag && drag.out && drag.dragging) {
      this.drag = null;
      return this.handlers.dragOut(this.selection, event.clientX, event.clientY, event.type === 'pointercancel' ? 'cancel' : 'drop');
    }
    this.drag = null;
    if (!drag) return;
    if (drag.dragging) this.handlers.preview(null);
    if (event.type === 'pointercancel') this.selection = drag.before;
    else if (!drag.dragging || this.selection.end - this.selection.start < 0.05) this.selection = null;
    this.handlers.selected(this.selection);
    this.draw();
  }

  // Esc while a stretch is dragged out: nothing lands; the pointer's release is then ignored.
  finish(phase) {
    this.drag = null;
    this.handlers.dragOut(this.selection, 0, 0, phase);
  }

  wheel(event) {
    if (!this.data) return;
    event.preventDefault();
    wheelView(this.view, event, this.width, this.t(event.offsetX), this.data.duration, 2);
    this.draw();
  }

  // Where a dragged clip edge lands (null: nothing dragged), scrolled into view.
  mark(t) {
    this.marker = t;
    if (t !== null && this.view && (t < this.view.start || t > this.view.start + this.view.span))
      this.view.start = Math.max(0, Math.min(t - this.view.span / 2, this.data.duration - this.view.span));
    this.draw();
  }

  line(t, top, bottom) {
    const x = this.x(t);
    this.ctx.beginPath();
    this.ctx.moveTo(x, top);
    this.ctx.lineTo(x, bottom);
    this.ctx.stroke();
  }

  draw() {
    if (!this.data || !this.canvas.clientWidth) return;
    const {ctx, data, view} = this, W = this.canvas.clientWidth, H = this.canvas.clientHeight, end = view.start + view.span;
    ctx.clearRect(0, 0, W, H);
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const shades = [cssVar('--bg'), cssVar('--track')], title = cssVar('--muted');
    data.scenes.forEach((scene, i) => {
      const x0 = this.x(scene.start), x1 = this.x(scene.end);
      if (x1 < 0 || x0 > W) return;
      ctx.fillStyle = shades[i % 2];
      ctx.fillRect(x0, 0, x1 - x0, H);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, 0, x1 - x0, H);
      ctx.clip();
      ctx.fillStyle = title;
      ctx.fillText(scene.title, x0 + 4, 9);
      ctx.restore();
    });
    ctx.fillStyle = cssVar('--clip');
    ctx.globalAlpha = 0.5;
    for (const [a, b] of data.kept) ctx.fillRect(this.x(a), 18, this.x(b) - this.x(a), H - 36);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = cssVar('--muted');
    ctx.lineWidth = 1;
    for (const t of data.cuts || []) if (t >= view.start && t <= end) this.line(t, 18, H - 18);
    if (this.width / view.span > WORDS_PX_PER_S) {        // a word that would cover the one before waits for a closer zoom
      ctx.fillStyle = cssVar('--fg');
      let free = -Infinity;
      for (const w of data.words) {
        const x = this.x(w.start);
        if (w.start == null || w.start < view.start || w.start > end || x < free) continue;
        ctx.fillText(w.word, x, H - 9);
        free = x + ctx.measureText(w.word).width + 4;
      }
    }
    if (data.cuts === null) {
      ctx.fillStyle = cssVar('--muted');
      ctx.textAlign = 'right';
      ctx.fillText('the shot list could not be read: edges snap to words only', W - PAD, 9);
      ctx.textAlign = 'left';
    }
    ctx.lineWidth = 2;
    if (this.selection) {
      const {start, end: stop} = this.selection;
      ctx.fillStyle = cssVar('--range');
      ctx.fillRect(this.x(start), 0, this.x(stop) - this.x(start), H);
      ctx.strokeStyle = cssVar('--accent');
      this.line(start, 0, H);
      this.line(stop, 0, H);
    }
    if (this.marker !== null) { ctx.strokeStyle = cssVar('--accent'); this.line(this.marker, 0, H); }
    if (data.playhead !== null) { ctx.strokeStyle = cssVar('--playhead'); this.line(data.playhead, 0, H); }
  }
}
