// The tracks under the preview: a ruler (click or drag to scrub; I and O
// mark a range on it), texts, pictures and cutaways, marks, the clips (the
// spine), captions, narration, music and sounds. The wheel zooms around
// the pointer, Shift+wheel scrolls. A click on a clip, a caption, a text,
// a picture or a mark selects it; a clip's edge drags to trim or extend it
// (snapping to the words and the shot changes, Shift drags freely), its
// body drags to move it; an item's body drags to move it in time, its edge
// to change how long it shows (snapping to words, shot changes, clips and
// other items; Alt drags a copy of a text). A narration line is a block on the narration track: a click selects it, a
// drag moves it when it follows no clip. The original sound's dips are blocks on the original row (the narration's
// own duck and the picture-only clips' drawn dim beside them, not editable) and the music's ride dips on the ride row;
// a click selects one, a drag moves it, its edges resize it, and a click in a row's label opens its menu. A sound effect shows as a chip on the sounds track at its time: a
// click selects it, a drag moves it (snapping like an item, Shift drags freely). A sound overlay no planned effect follows
// (no file yet, or the planner left it out) shows there too, where its anchor plays: a click selects it. A music section selects on a
// click; the ends of its played block drag to trim it (snapping like an
// item's edge, Shift drags freely) and the ride the voices make of it is
// drawn under it. What the desktop redoes at Produce is hatched and says
// so. Colours come from the CSS tokens.
import {manualSpans} from './labels.js';
import {isHold, round3} from './remap.js';
import {edgeSnaps, itemNoun, itemSnaps, snapEdge} from './snap.js';
import {gapAt} from './edits.js';
import {anchorOutputTimes, itemDuration, voiceOffset} from './placements.js';
import {SHAPE_RATE} from './audio.js';
import {gainCurve} from './soundrules.js';
import {NOT_SHIPPED} from './pending.js';
import {joinWords} from './viewertext.js';

const LEFT = 84, PAD = 8;
const ROWS = [['ruler', 18], ['text', 20], ['picture', 20], ['mark', 18], ['clip', 56], ['caption', 22],
              ['narration', 20], ['music', 20], ['sound', 18], ['level', 18], ['ride', 18]];
const LABELS = {ruler: '', text: 'texts', picture: 'pictures', mark: 'marks', clip: 'clips', caption: 'captions',
                narration: 'narration', music: 'music', sound: 'sounds', level: 'original', ride: 'music ride'};
// The stored list each dip row draws.
const DIP_LISTS = {level: 'envelope', ride: 'ride'};
// The track each placed kind shows on.
const TRACK = {text: 'text', image: 'picture', broll: 'picture', highlight: 'mark', zoom: 'mark', blur: 'mark'};
const ITEM_TRACKS = new Set(Object.values(TRACK));
// Every colour token the drawing uses, read once per draw.
const TOKENS = ['--muted', '--track', '--line', '--accent', '--panel', '--fg', '--range', '--playhead', '--hatch',
                '--hold', ...ROWS.slice(1).map(([name]) => `--${name}`)];
const CURVE_ROWS = ['narration', 'music', 'sound', 'level', 'ride'];   // the rows the mix check's curves are drawn behind
const CURVE_FLOOR = -50, CURVE_TOP = -5;                               // the LUFS at the bottom and the top of the block
const CHIP_S = 0.3;                    // the seconds a sound effect's chip shows
const LABEL_MIN_PX = 30;               // a narrower item shows no label or picture
// What a hatched item says: what Produce redoes of it, when it names it.
const atProduce = what => what === NOT_SHIPPED ? ` (${what})` : ` (${typeof what === 'string' ? what + ' ' : ''}at Produce)`;
// Where a clip lands at gap `to` of `segments`, as the status line and the drop line name it.
export const gapName = (segments, to) => to > 0 ? `after ${segments[to - 1].id}` : 'at the start';
const EDGE_PX = 6;                     // an edge's grip
// The snapping reach and a press that becomes a drag, the footage strip's too.
export const SNAP_PX = 8, MOVE_PX = 4;

// Canvas helpers the footage strip shares.
export const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// The canvas's pixels sized to its box at the screen's ratio (called on a
// resize only: reallocating every frame was wasteful).
export function fitCanvas(canvas, ctx) {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * ratio;
  canvas.height = canvas.clientHeight * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
}

// The wheel on a time axis `width` pixels wide: zoom around second `at`
// (no closer than `minSpan` seconds), Shift scrolls. Changes `view`
// ({start, span}) in place, kept inside [0, duration].
export function wheelView(view, event, width, at, duration, minSpan) {
  if (event.shiftKey) view.start += event.deltaY / width * view.span;
  else {
    const span = Math.min(duration, Math.max(minSpan, view.span * Math.exp(event.deltaY * 0.002)));
    view.start = at - (at - view.start) * span / view.span;
    view.span = span;
  }
  view.start = Math.min(Math.max(0, view.start), Math.max(0, duration - view.span));
}

// m:ss with `digits` decimals, rounded before the minutes are counted
// (59.996 s reads 1:00.00, never 0:60.00).
export function clock(seconds, digits) {
  const unit = 10 ** digits, n = Math.round(seconds * unit), minutes = Math.floor(n / (60 * unit));
  return `${minutes}:${((n - minutes * 60 * unit) / unit).toFixed(digits).padStart(digits ? digits + 3 : 2, '0')}`;
}

// The words a clip says: the transcript words starting inside its source
// range (the clip's line here and in the inspector), read in the footage's
// `locale`. `words`: sorted by start (`byStart`), the clip's first one found
// by binary search.
export function said(seg, words, locale) {
  let lo = 0, hi = words.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (words[mid].start < seg.source_start) lo = mid + 1; else hi = mid; }
  const out = [];
  for (let i = lo; i < words.length && words[i].start < seg.source_end; i++) out.push(words[i].word);
  return joinWords(out, locale) || '(no words)';
}

// The words that have a start, sorted by it.
const byStart = words => words.filter(w => w.start != null).sort((a, b) => a.start - b.start);

export class Timeline {
  constructor(canvas, handlers) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.handlers = handlers;
    this.view = null;
    this.data = null;
    this.time = 0;
    this.drag = null;
    this.drop = null;                  // the gap a stretch dragged from the footage strip would land in
    this.pattern = null;
    canvas.addEventListener('pointerdown', event => this.down(event));
    canvas.addEventListener('pointermove', event => this.move(event));
    canvas.addEventListener('pointerup', event => this.up(event));
    canvas.addEventListener('pointercancel', event => this.up(event));
    canvas.addEventListener('wheel', event => this.wheel(event), {passive: false});
    canvas.addEventListener('dblclick', event => this.doubled(event));
    this.colours = {};
    this.words = [];
    new ResizeObserver(() => this.resize()).observe(canvas);
    document.addEventListener('themechange', () => { this.pattern = null; this.draw(this.time); });
  }

  resize() {
    fitCanvas(this.canvas, this.ctx);
    this.draw(this.time);
  }

  // A view that showed the whole video keeps showing all of it when the
  // video grows or shrinks (an undo brings a deleted clip back into sight).
  setData(data) {
    const whole = !this.view || this.view.span >= this.duration - 1e-6;
    this.data = data;
    this.duration = data.remap.outputDuration();
    if (whole || this.view.span > this.duration) this.view = {start: 0, span: this.duration};
    this.view.start = Math.min(this.view.start, Math.max(0, this.duration - this.view.span));
    this.words = byStart(data.words);
    this.items = collect(data, this.words);
    this.draw(this.time);
  }

  get width() { return Math.max(1, this.canvas.clientWidth - LEFT - PAD); }
  x(t) { return LEFT + (t - this.view.start) / this.view.span * this.width; }
  t(x) { return this.view.start + (x - LEFT) / this.width * this.view.span; }
  clamp(t) { return Math.min(Math.max(t, 0), this.duration); }
  row(name) {
    let top = 0;
    for (const [n, h] of ROWS) { if (n === name) return [top, h]; top += h; }
    return [0, 0];
  }
  rowAt(y) {
    let top = 0;
    for (const [n, h] of ROWS) { if (y < top + h) return n; top += h; }
    return null;
  }

  // An item's left and right in canvas pixels (at least 2 px wide).
  span(item) {
    const x0 = this.x(item.start);
    return [x0, Math.max(this.x(item.end), x0 + 2)];
  }

  // What lies under the pointer: a clip's own edge (holds have none), a
  // clip, a caption, an item's edge or body (the last drawn wins), or the
  // axis to scrub.
  hit(event) {
    const x = event.offsetX, name = this.rowAt(event.offsetY), t = this.t(x), remap = this.data.remap;
    if (x >= LEFT && ITEM_TRACKS.has(name)) {
      const item = this.items.findLast(i => {
        const [x0, x1] = this.span(i);
        return i.track === name && x0 - EDGE_PX <= x && x <= x1 + EDGE_PX;
      });
      if (item && item.kind === 'blur') return {kind: 'blur', item};
      if (item) {
        const [x0, x1] = this.span(item);
        if (Math.abs(x - x0) <= EDGE_PX) return {kind: 'item', item, edge: 'start'};
        if (Math.abs(x - x1) <= EDGE_PX) return {kind: 'item', item, edge: 'end'};
        return {kind: 'item', item, edge: null};
      }
    }
    if (x < LEFT && name in DIP_LISTS) return {kind: 'levels', list: DIP_LISTS[name]};
    if (x >= LEFT && name === 'sound') {
      const item = this.items.findLast(i => ['chip', 'soundOverlay'].includes(i.kind) && this.span(i)[0] - EDGE_PX <= x && x <= this.span(i)[1] + EDGE_PX);
      if (item) return {kind: item.kind, item};
    }
    if (x >= LEFT && name === 'narration') {
      const item = this.items.findLast(i => i.kind === 'line' && this.span(i)[0] <= x && x <= this.span(i)[1]);
      if (item) return {kind: 'line', item};
    }
    if (x >= LEFT && name in DIP_LISTS) {
      const item = this.items.findLast(i => i.track === name && i.kind === 'window' && this.span(i)[0] - EDGE_PX <= x && x <= this.span(i)[1] + EDGE_PX);
      if (item) {
        const [x0, x1] = this.span(item);
        return {kind: 'window', item, edge: Math.abs(x - x0) <= EDGE_PX ? 'start' : Math.abs(x - x1) <= EDGE_PX ? 'end' : null};
      }
    }
    if (x >= LEFT && name === 'music') {
      const item = this.items.findLast(i => i.track === 'music' && this.x(i.start) - EDGE_PX <= x && x <= this.x(i.end) + EDGE_PX);
      if (item) {
        const near = [['head', item.start + item.head], ['tail', item.end - item.tail]]
          .map(([edge, at]) => [edge, Math.abs(x - this.x(at))]).filter(([, gap]) => gap <= EDGE_PX).sort((a, b) => a[1] - b[1])[0];
        return near ? {kind: 'trim', item, edge: near[0]} : {kind: 'section', item};
      }
    }
    if (x >= LEFT && name === 'clip') {
      const index = remap.segments.findIndex((_, i) => {
        const [a, b] = remap.segmentOutputRange(i);
        return a <= t && t < b;
      });
      if (index >= 0) {
        const [a, b] = remap.segmentOutputRange(index);
        if (!isHold(remap.segments[index])) {
          if (Math.abs(x - this.x(a)) <= EDGE_PX) return {kind: 'edge', index, edge: 'start', t};
          if (Math.abs(x - this.x(b)) <= EDGE_PX) return {kind: 'edge', index, edge: 'end', t};
        }
        return {kind: 'clip', index};
      }
    }
    if (x >= LEFT && name === 'caption') {
      const cue = this.data.cues.find(c => c.start <= t && t < (c.until ?? c.end));
      if (cue) return {kind: 'caption', cue};
    }
    return {kind: 'scrub', t};
  }

  // A double-click on a caption opens its words to type in.
  doubled(event) {
    if (!this.data) return;
    const hit = this.hit(event);
    if (hit.kind === 'caption') this.handlers.editCaption(hit.cue);
  }

  // A press on a clip or an item selects it; it becomes a drag once the
  // pointer has moved MOVE_PX (a click with a shaky hand changes nothing).
  // The drag keeps its clip or item by id: a key pressed meanwhile may move it.
  down(event) {
    if (!this.data) return;
    this.canvas.setPointerCapture(event.pointerId);
    const hit = this.hit(event), remap = this.data.remap;
    if (hit.kind === 'edge') {
      const seg = remap.segments[hit.index], start = hit.edge === 'start';
      this.drag = {kind: 'edge', id: seg.id, edge: hit.edge, x0: event.offsetX, t0: hit.t,
                   o: remap.segmentOutputRange(hit.index)[start ? 0 : 1], from: start ? seg.source_start : seg.source_end,
                   rate: Number(seg.rate ?? 1), at: null, label: '', snaps: edgeSnaps(this.data.words, this.data.cuts, hit.edge)};
      this.handlers.select({kind: 'clip', index: hit.index});
    } else if (hit.kind === 'clip') {
      const seg = remap.segments[hit.index];
      if (!isHold(seg)) this.drag = {kind: 'press', id: seg.id, x0: event.offsetX, t: null};    // a hold is not moved
      this.handlers.select({kind: 'clip', index: hit.index});
    } else if (hit.kind === 'item') {
      const {item} = hit;
      this.drag = {kind: 'item-press', family: item.family, id: item.id, edge: hit.edge, x0: event.offsetX,
                   t0: this.t(event.offsetX), from: [item.start, item.end], start: item.start, end: item.end,
                   length: itemDuration(item.item), line: item.start, label: '', copy: event.altKey,
                   snaps: itemSnaps(remap, this.data.placements, item.item, this.data.words, this.data.cuts)};
      this.handlers.select({kind: 'item', family: item.family, id: item.id});
    } else if (hit.kind === 'chip') {
      this.press(event, 'sfx', hit.item, null, CHIP_S);
      this.handlers.select({kind: 'chip', id: hit.item.id});
    } else if (hit.kind === 'soundOverlay') {
      this.handlers.select({kind: 'item', family: 'overlays', id: hit.item.id});
    } else if (hit.kind === 'line') {
      this.press(event, 'narration', hit.item, null, hit.item.end - hit.item.start);
      this.handlers.select({kind: 'line', id: hit.item.id});
    } else if (hit.kind === 'window') {
      this.press(event, 'audio', hit.item, hit.edge, hit.item.end - hit.item.start);
      this.handlers.select({kind: 'window', list: hit.item.list, id: hit.item.id});
    } else if (hit.kind === 'levels') {
      this.handlers.select({kind: 'levels', list: hit.list});
    } else if (hit.kind === 'section' || hit.kind === 'trim') {
      const {item} = hit;
      this.handlers.select({kind: 'section', id: item.id});
      if (hit.kind === 'trim')
        this.drag = {kind: 'trim-press', id: item.id, edge: hit.edge, x0: event.offsetX, start: item.start, end: item.end,
                     from: [item.head, item.tail], value: null, line: 0, label: '',
                     snaps: itemSnaps(remap, [], null, this.words, this.data.cuts)};
    } else if (hit.kind === 'blur') {
      this.handlers.select({kind: 'blur', found: false, index: hit.item.index});      // a blur is moved on the preview
    } else if (hit.kind === 'caption') {
      this.handlers.select({kind: 'captions', cue: hit.cue});
      this.handlers.seek(hit.cue.start);
    } else {
      this.drag = {kind: 'scrub'};
      this.handlers.seek(this.clamp(hit.t));
    }
  }

  // A press on a sound item (`family`: what its drag edits; `edge`: the grip it took, or none for its body) that
  // becomes a drag once the pointer has moved, snapping like an item's edge.
  press(event, family, item, edge, length) {
    this.drag = {kind: 'item-press', family, list: item.list, id: item.id, edge, x0: event.offsetX, t0: this.t(event.offsetX),
                 from: [item.start, item.end], start: item.start, end: item.end, length, line: item.start, label: '',
                 copy: false, snaps: itemSnaps(this.data.remap, this.data.placements, null, this.data.words, this.data.cuts)};
  }

  move(event) {
    const drag = this.drag;
    if (!drag) return;
    if (drag.kind === 'scrub') return this.handlers.seek(this.clamp(this.t(event.offsetX)));
    if (drag.kind === 'press' && Math.abs(event.offsetX - drag.x0) > MOVE_PX) drag.kind = 'move';
    if (drag.kind === 'item-press' && Math.abs(event.offsetX - drag.x0) > MOVE_PX)
      drag.kind = drag.edge ? 'item-trim' : 'item-move';
    if (drag.kind === 'trim-press' && Math.abs(event.offsetX - drag.x0) > MOVE_PX) drag.kind = 'trim';
    if (drag.kind === 'trim') {
      this.dragTrim(drag, event);
      return this.draw(this.time);
    }
    if (drag.kind === 'item-move' || drag.kind === 'item-trim') {
      this.dragItem(drag, event);
      return this.draw(this.time);
    }
    if (drag.kind === 'move') {
      drag.t = this.t(event.offsetX);
      return this.draw(this.time);
    }
    if (drag.kind !== 'edge' || (drag.at === null && Math.abs(event.offsetX - drag.x0) <= MOVE_PX)) return;
    // The edge in collection seconds: the pointer's output seconds at the clip's speed.
    const raw = drag.from + (this.t(event.offsetX) - drag.t0) * drag.rate;
    const snap = event.shiftKey ? null : snapEdge(raw, drag.snaps, SNAP_PX / this.width * this.view.span * drag.rate);
    drag.at = Math.min(Math.max(snap ? snap.t : raw, 0), this.data.footageDuration);
    drag.label = snap ? snap.label : 'free';
    this.handlers.preview(drag.at);
    this.draw(this.time);
  }

  // A dragged item's new [start, end] in output seconds, inside the video:
  // moved whole, or one edge; unless Shift, the edge with the nearer snap
  // within SNAP_PX lands on it, when the item stays inside the video
  // (`label` names it, else 'free'; `line` is the edge drawn).
  dragItem(drag, event) {
    const [a, b] = drag.from, dt = this.t(event.offsetX) - drag.t0, moving = drag.kind === 'item-move';
    let start = a, end = b;
    if (moving) {
      const d = Math.min(Math.max(dt, -a), this.duration - b);
      start += d;
      end += d;
    } else if (drag.edge === 'start') start = Math.min(Math.max(a + dt, 0), b);
    else end = Math.min(Math.max(b + dt, a), this.duration);
    const edges = moving ? [start, end] : [drag.edge === 'start' ? start : end];
    const inside = d => !moving || (start + d >= 0 && end + d <= this.duration);
    let best = null;
    if (!event.shiftKey)
      for (const edge of edges) {
        const snap = snapEdge(edge, drag.snaps, SNAP_PX / this.width * this.view.span);
        if (snap && inside(snap.t - edge) && (!best || Math.abs(snap.t - edge) < Math.abs(best.snap.t - best.edge)))
          best = {snap, edge};
      }
    const d = best ? best.snap.t - best.edge : 0;
    if (moving) [start, end] = [start + d, end + d];
    else if (drag.edge === 'start') start += d;
    else end += d;
    Object.assign(drag, {start, end, line: best ? best.snap.t : edges[0], label: best ? best.snap.label : 'free'});
  }

  // A section's trimmed end dragged to the pointer's output second, inside the half of the section it may
  // take, unless Shift on the nearest snap within SNAP_PX (`value`: the seconds trimmed from that end,
  // `line` the end drawn).
  dragTrim(drag, event) {
    const head = drag.edge === 'head', half = (drag.end - drag.start) / 2;
    const [lo, hi] = head ? [drag.start, drag.start + half] : [drag.end - half, drag.end];
    const raw = (head ? drag.start + drag.from[0] : drag.end - drag.from[1]) + this.t(event.offsetX) - this.t(drag.x0);
    let t = Math.min(Math.max(raw, lo), hi);
    const snap = event.shiftKey ? null : snapEdge(t, drag.snaps, SNAP_PX / this.width * this.view.span);
    if (snap && snap.t >= lo && snap.t <= hi) t = snap.t;
    Object.assign(drag, {value: round3(head ? t - drag.start : drag.end - t), line: t, label: snap && snap.t === t ? snap.label : 'free'});
  }

  // Released, the drag is made on its clip or item as the timeline is now
  // (the app refuses it with the reason when the edit or the import would;
  // a clip gone meanwhile takes nothing); cancelled (the pointer lost),
  // nothing changes. An item's edit says where it snapped. A moved item
  // keeps its own duration (its window may be cut short where it was); a
  // trimmed start keeps its own end; Alt on an item's body asks for a copy
  // (refused by name unless it is a text).
  up(event) {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.kind === 'trim') {
      if (event.type === 'pointerup')
        this.handlers.trimSection(drag.id, drag.edge === 'head' ? [drag.value, drag.from[1]] : [drag.from[0], drag.value], drag.label);
      return this.draw(this.time);
    }
    if (drag.kind === 'trim-press') return;
    if (drag.kind === 'item-move' || drag.kind === 'item-trim') {
      if (event.type === 'pointerup') {
        if (drag.family === 'narration') this.handlers.moveLine(drag.id, drag.start, drag.label);
        else if (drag.family === 'audio') this.handlers.moveWindow(drag.list, drag.id, drag.start, drag.end, drag.label);
        else if (drag.copy && drag.kind === 'item-move') this.handlers.copyText(drag.family, drag.id, drag.start);
        else this.handlers.moveItem(drag.family, drag.id, drag.start, drag.kind === 'item-move' ? null
          : drag.edge === 'end' ? drag.end : drag.from[0] + drag.length, drag.label);
      }
      return this.draw(this.time);
    }
    if (drag.kind === 'edge' && drag.at !== null) this.handlers.preview(null);
    const segments = this.data.remap.segments, index = segments.findIndex(seg => seg.id === drag.id);
    if (event.type === 'pointerup' && index >= 0) {
      const seg = segments[index];
      if (drag.kind === 'edge' && drag.at !== null)
        this.handlers.trim(index, drag.edge === 'start' ? drag.at : seg.source_start, drag.edge === 'end' ? drag.at : seg.source_end);
      else if (drag.kind === 'move') this.handlers.move(index, this.dropAt(drag.t));
    }
    this.draw(this.time);
  }

  // Where a clip dropped at output second t lands: before the first item
  // whose middle is later, never between a clip and its holds.
  dropAt(t) {
    const remap = this.data.remap;
    const index = remap.segments.findIndex((_, i) => {
      const [a, b] = remap.segmentOutputRange(i);
      return (a + b) / 2 > t;
    });
    return gapAt(this.data.doc, index < 0 ? remap.segments.length : index);
  }

  // The gap under a pointer dragging a stretch out of the footage strip
  // (null: it is not over the clips row), drawn as a moved clip's drop line.
  dropLine(clientX, clientY) {
    const box = this.canvas.getBoundingClientRect(), x = clientX - box.left, y = clientY - box.top;
    const over = x >= LEFT && x <= box.width && y >= 0 && this.rowAt(y) === 'clip';
    this.drop = over ? this.dropAt(this.t(x)) : null;
    this.draw(this.time);
    return this.drop;
  }

  // The time axis in client pixels and the view in seconds (the browser tests aim with it).
  axis() {
    const r = this.canvas.getBoundingClientRect();
    return {left: r.left + LEFT, width: this.width, start: this.view.start, span: this.view.span};
  }

  wheel(event) {
    if (!this.data) return;
    event.preventDefault();
    wheelView(this.view, event, this.width, this.t(event.offsetX), this.duration, 1);
    this.draw(this.time);
  }

  // Each clip's box in client pixels (the browser tests click and drag them).
  clipRects() {
    const r = this.canvas.getBoundingClientRect(), [top, h] = this.row('clip');
    return this.data.remap.segments.map((seg, i) => {
      const [a, b] = this.data.remap.segmentOutputRange(i);
      return {index: i, id: seg.id, left: r.left + this.x(a), right: r.left + this.x(b),
              top: r.top + top, bottom: r.top + top + h};
    });
  }

  // Every drawn item's box in client pixels (the browser tests click and drag them).
  itemRects() {
    const r = this.canvas.getBoundingClientRect();
    return this.items.filter(item => ITEM_TRACKS.has(item.track) || ['chip', 'soundOverlay', 'line', 'window'].includes(item.kind)).map(item => {
      const [top, h] = this.row(item.track), [x0, x1] = this.span(item);
      return {family: item.family, id: item.id, kind: item.kind, left: r.left + x0, right: r.left + x1,
              top: r.top + top + 4, bottom: r.top + top + h - 4};
    });
  }

  // Each row's box in client pixels, with the left of its label's column (the browser tests click a row's label).
  rowRects() {
    const r = this.canvas.getBoundingClientRect();
    return Object.fromEntries(ROWS.map(([name]) => {
      const [top, h] = this.row(name);
      return [name, {left: r.left, gutter: r.left + LEFT, top: r.top + top, bottom: r.top + top + h}];
    }));
  }

  // Each music section's box in client pixels, with where the ends of its played block are (the browser tests
  // click and drag them).
  sectionRects() {
    const r = this.canvas.getBoundingClientRect(), [top, h] = this.row('music');
    return this.items.filter(item => item.kind === 'section').map(item => {
      const [p0, p1] = this.played(item), [x0, x1] = this.span(item);
      return {id: item.id, left: r.left + x0, right: r.left + x1, head: r.left + p0, tail: r.left + p1,
              top: r.top + top + 4, bottom: r.top + top + h - 4};
    });
  }

  // A section's trim as drawn: the one being dragged, else its own.
  trimOf(item) {
    const drag = this.drag;
    if (drag && drag.kind === 'trim' && drag.id === item.id) return drag.edge === 'head' ? [drag.value, item.tail] : [item.head, drag.value];
    return [item.head, item.tail];
  }

  // The pixels [left, right] an item's played part covers: all of it, but for a trimmed section.
  played(item) {
    const [head, tail] = item.kind === 'section' ? this.trimOf(item) : [0, 0], [x0, x1] = this.span(item);
    return [Math.max(this.x(item.start + head), x0), Math.max(Math.min(this.x(item.end - tail), x1), x0 + 2)];
  }

  hatch() {
    if (!this.pattern) {
      const tile = new OffscreenCanvas(8, 8), g = tile.getContext('2d');
      g.strokeStyle = this.colours['--hatch'];
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(0, 8);
      g.lineTo(8, 0);
      g.stroke();
      this.pattern = this.ctx.createPattern(tile, 'repeat');
    }
    return this.pattern;
  }

  draw(time) {
    this.time = time;
    if (!this.data) return;
    const {ctx} = this, W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    this.colours = Object.fromEntries(TOKENS.map(name => [name, cssVar(name)]));
    ctx.clearRect(0, 0, W, H);
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    for (const [name] of ROWS) this.drawRow(name);
    const range = this.data.range;
    if (range) {
      ctx.fillStyle = this.colours['--range'];
      ctx.fillRect(this.x(range.in), 0, this.x(range.out) - this.x(range.in), H);
    }
    this.drawOverlay(ctx, H);
    const px = this.x(time);
    ctx.strokeStyle = this.colours['--playhead'];
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, H);
    ctx.stroke();
  }

  // A dragged edge (a clip's, or an item's: its snapped edge, else its
  // start): a line where it lands and what it snaps to; a dragged clip:
  // where it lands.
  drawOverlay(ctx, H) {
    const drag = this.drag, remap = this.data.remap;
    let x, text = null;
    if (drag && drag.kind === 'edge' && drag.at !== null) {
      x = this.x(drag.o + (drag.at - drag.from) / drag.rate);
      text = `${drag.label} · ${clock(drag.at, 2)}`;
    } else if (drag && (drag.kind === 'item-move' || drag.kind === 'item-trim' || drag.kind === 'trim')) {
      x = this.x(drag.line);
      text = `${drag.label} · ${clock(drag.line, 2)}`;
    } else if ((drag && drag.kind === 'move') || this.drop !== null) {
      const to = drag ? this.dropAt(drag.t) : this.drop;
      x = this.x(to < remap.segments.length ? remap.segmentOutputRange(to)[0] : remap.outputDuration());
      text = gapName(remap.segments, to);
    } else return;
    ctx.strokeStyle = this.colours['--accent'];
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
    if (text) {      // on the ruler, on a backing, beside the line where it fits
      const w = ctx.measureText(text).width;
      const left = x + 6 + w > this.canvas.clientWidth ? x - 6 - w : x + 6;
      ctx.fillStyle = this.colours['--panel'];
      ctx.fillRect(left - 2, 0, w + 4, this.row('ruler')[1]);
      ctx.fillStyle = this.colours['--fg'];
      ctx.textAlign = 'left';
      ctx.fillText(text, left, 9);
    }
  }

  drawRow(name) {
    const {ctx} = this, [top, h] = this.row(name);
    ctx.fillStyle = this.colours['--muted'];
    ctx.textAlign = 'right';
    ctx.fillText(LABELS[name], LEFT - 8, top + h / 2);
    ctx.textAlign = 'left';
    if (name === 'ruler') return this.drawRuler(top, h);
    ctx.fillStyle = this.colours['--track'];
    ctx.fillRect(LEFT, top + 2, this.width, h - 4);
    ctx.save();
    ctx.beginPath();
    ctx.rect(LEFT, top, this.width, h);
    ctx.clip();
    if (CURVE_ROWS.includes(name)) this.drawCurves();
    for (const item of this.items) if (item.track === name) this.drawItem(item, top, h);
    ctx.restore();
  }

  hasCurve() { return !!(this.data && this.data.mixCurve); }

  // The check's two short-term curves across the sound rows (clipped to the row being drawn): this page's mix in
  // the accent colour, the produced one dashed; seconds under the floor are gaps.
  drawCurves() {
    const curve = this.data.mixCurve;
    if (!curve) return;
    const {ctx} = this, top = this.row(CURVE_ROWS[0])[0], bottom = this.row(CURVE_ROWS.at(-1))[0] + this.row(CURVE_ROWS.at(-1))[1];
    const y = lufs => bottom - (Math.min(Math.max(lufs, CURVE_FLOOR), CURVE_TOP) - CURVE_FLOOR) / (CURVE_TOP - CURVE_FLOOR) * (bottom - top);
    ctx.lineWidth = 1.5;
    for (const [key, colour, dash] of [['produced', '--fg', [4, 3]], ['page', '--accent', []]]) {
      ctx.strokeStyle = this.colours[colour];
      ctx.setLineDash(dash);
      ctx.beginPath();
      let pen = false;
      for (const point of curve) {
        if (!(point[key] > CURVE_FLOOR)) { pen = false; continue; }
        ctx[pen ? 'lineTo' : 'moveTo'](this.x(point.t), y(point[key]));
        pen = true;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  drawRuler(top, h) {
    const {ctx} = this, step = niceStep(this.view.span / Math.max(1, this.width / 80));
    ctx.fillStyle = this.colours['--muted'];
    ctx.strokeStyle = this.colours['--line'];
    for (let t = Math.ceil(this.view.start / step) * step; t <= this.view.start + this.view.span; t += step) {
      const x = this.x(t);
      ctx.beginPath();
      ctx.moveTo(x, top + h - 6);
      ctx.lineTo(x, top + h);
      ctx.stroke();
      ctx.fillText(clock(t, step < 1 ? 1 : 0), x + 3, top + h / 2);
    }
    const range = this.data.range;
    if (range) {
      ctx.fillStyle = this.colours['--accent'];
      for (const [t, mark] of [[range.in, 'I'], [range.out, 'O']]) ctx.fillText(mark, this.x(t) + 2, top + h / 2);
    }
  }

  drawItem(item, top, h) {
    const {ctx} = this, [x0, x1] = this.span(item);
    if (x1 < LEFT || x0 > LEFT + this.width) return;
    const [p0, p1] = this.played(item), alpha = item.off || item.derived ? 0.2 : item.dim ? 0.5 : 1;
    ctx.fillStyle = this.colours[item.hold ? '--hold' : `--${item.track}`];
    if (p0 > x0 || p1 < x1) {                 // what a trim leaves out is drawn faint
      ctx.globalAlpha = alpha * 0.35;
      ctx.fillRect(x0, top + 4, x1 - x0, h - 8);
    }
    ctx.globalAlpha = alpha;
    ctx.fillRect(p0, top + 4, p1 - p0, h - 8);
    if (item.pending) {
      ctx.fillStyle = this.hatch();
      ctx.fillRect(p0, top + 4, p1 - p0, h - 8);
    }
    ctx.globalAlpha = 1;
    if (item.kind === 'section') this.drawRide(item, top, h, p0, p1);
    if (item.selected) {
      ctx.strokeStyle = this.colours['--accent'];
      ctx.lineWidth = 2;
      ctx.strokeRect(x0 + 1, top + 3, x1 - x0 - 2, h - 6);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, top, x1 - x0, h);
    ctx.clip();
    if (item.kind === 'line') this.drawShape(item.unit, top, h, alpha);     // inside its block
    this.drawLabel(item, x0, x1, top, h);
    ctx.restore();
  }

  // The ride under a section: its gain over the played part, drawn at each pixel of what shows (none for a
  // section that does not follow the voices), the grips of its ends on top. The samples are kept while the
  // view and the section stay.
  drawRide(item, top, h, p0, p1) {
    const {ctx} = this, {first, second, dip, rise} = item.ride || {};
    if (item.ride) {
      const rate = this.width / this.view.span, from = Math.max(this.t(p0), this.view.start);
      const to = Math.min(this.t(p1), this.view.start + this.view.span), key = [from, to, rate, p0, p1, item.start].join('|');
      if (!item.curve || item.curve.key !== key) {
        const a = gainCurve(first, dip, rise, from, to, rate), b = gainCurve(second, dip, rise, from, to, rate);
        item.curve = {key, from, values: a.map((g, k) => g * b[k])};
      }
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = this.colours['--fg'];
      ctx.lineWidth = 1;
      ctx.beginPath();
      item.curve.values.forEach((g, k) => ctx[k ? 'lineTo' : 'moveTo'](this.x(item.curve.from) + k, top + h - 5 - g * (h - 10)));
      ctx.stroke();
    }
    ctx.globalAlpha = 0.8;
    ctx.fillStyle = this.colours['--fg'];
    for (const x of [p0, p1]) ctx.fillRect(x - 2, top + 4, 3, h - 8);
    ctx.globalAlpha = 1;
  }

  // A narration line's take as a sound shape, where each moment of it is heard (its tempo and its pauses):
  // nothing until the take is decoded (the handler draws again then).
  drawShape(unit, top, h, alpha) {
    const shape = unit.narrator_path && this.handlers.shape(unit.narrator_path);
    if (!shape) return;
    const {ctx} = this, atempo = Number(unit.atempo || 1), base = Number(unit.window.start), mid = top + h / 2;
    const [left, right] = [LEFT, LEFT + this.width];
    ctx.globalAlpha = alpha * 0.45;
    ctx.strokeStyle = this.colours['--fg'];
    ctx.lineWidth = 1;
    ctx.beginPath();
    shape.forEach((peak, k) => {
      const x = Math.round(this.x(base + voiceOffset(unit, k / SHAPE_RATE / atempo))) + 0.5, half = peak * (h - 10) / 2;
      if (x < left || x > right) return;
      ctx.moveTo(x, mid - half);
      ctx.lineTo(x, mid + half + 1);
    });
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // A clip shows its first frame (or its held frame) and the words it
  // says under its name; any other item its label; an item narrower than
  // LABEL_MIN_PX, nothing.
  drawLabel(item, x0, x1, top, h) {
    if (x1 - x0 < LABEL_MIN_PX) return;
    const {ctx} = this;
    let x = x0 + 4;
    if (item.track === 'clip') {
      const thumb = this.handlers.thumbnail(item.hold ? item.seg.freeze_at : item.seg.source_start);
      if (thumb) {
        const th = h - 12, tw = thumb.width * th / thumb.height;
        ctx.drawImage(thumb, x, top + 6, tw, th);
        x += tw + 4;
      }
      ctx.fillStyle = this.colours['--muted'];
      ctx.fillText(item.said, x, top + 34);
    }
    ctx.fillStyle = this.colours['--fg'];
    ctx.fillText(item.label + (item.pending ? atProduce(item.pending) : ''), x, top + (item.track === 'clip' ? 14 : h / 2));
  }
}

// The track items of the document as it is now (`words` sorted by start).
export function collect({doc, remap, placements, cues, pending, selection, sections = [], duck = {narration: [], quiet: []}}, words) {
  const items = [], clip = selection && selection.kind === 'clip' ? selection.index : -1;
  remap.segments.forEach((seg, i) => {
    const [start, end] = remap.segmentOutputRange(i), hold = isHold(seg);
    const marks = [seg.rate && `${seg.rate}x`, seg.rotate && `${seg.rotate}°`, seg.mirror && 'mirrored',
                   seg.zoom != null && `zoom ${Math.round(seg.zoom * 100)}%`,
                   seg.picture_only && 'picture only'].filter(Boolean);
    items.push({track: 'clip', start, end, hold, index: i, seg, selected: i === clip, said: hold ? '' : said(seg, words, doc.metadata.source_locale),
                pending: (pending.clips.get(seg.id) || []).join(', '),
                label: (hold ? `hold ${seg.duration}s` : `${seg.id} · ${clock(seg.source_start, 1)}`)
                  + (marks.length ? ` · ${marks.join(' · ')}` : '')});
  });
  const placed = (kind, family, item, start, end, pending) => items.push({
    track: TRACK[kind], kind, family, id: item.id, item, start, end, pending,
    label: kind === 'text' ? item.text : `${itemNoun(kind, item)} ${item.id}`,
    selected: !!(selection && selection.kind === 'item' && selection.family === family && selection.id === item.id)});
  // What Produce redoes of a mark, all of it: find it, draw it from its box, hold the footage for it.
  const {locate, redraw, freeze} = pending.marks;
  const markWork = id => [locate.has(id) && 'to find', redraw.has(id) && 'redrawn', freeze.has(id) && 'freeze']
    .filter(Boolean).join(', ') || false;
  // A text asked to pause, or a mark Produce redoes, shows hatched.
  for (const p of placements)
    placed(p.kind, p.kind === 'broll' ? 'broll' : 'overlays', p.item, p.start, p.end,
           (pending.pauses.has(p.item.id) && 'pause') || markWork(p.item.id));
  // An item with no drawing yet shows hatched where its anchor plays: a picture or cutaway Produce
  // sources (no file yet), a mark it finds (no box yet).
  const unplaced = (family, kind, item, what) => {
    const [start] = anchorOutputTimes(item.anchor, doc, remap);
    if (start !== undefined) placed(kind, family, item, start, Math.min(start + itemDuration(item), remap.outputDuration()), what);
  };
  for (const [family, kind] of [['overlays', 'image'], ['broll', 'broll']])
    for (const item of doc[family] || [])
      if (pending.pictures.has(item.id) && !(family === 'overlays' && (item.kind || 'image') !== 'image'))
        unplaced(family, kind, item, 'a new picture');
  for (const item of doc.overlays || [])
    if (locate.has(item.id)) unplaced('overlays', item.kind, item, 'to find');
  // The blurs the creator drew, where their footage plays (one stretch per clip piece showing it).
  for (const [start, end, k] of manualSpans(doc, remap))
    items.push({track: TRACK.blur, kind: 'blur', family: 'blur', id: `blur${k}`, index: k, start, end, label: 'blur',
                selected: !!(selection && selection.kind === 'blur' && !selection.found && selection.index === k)});
  for (const cue of cues)
    items.push({track: 'caption', start: cue.start, end: cue.until ?? cue.end, label: cue.text,
                pending: cue.rows.some(row => row.pending),
                selected: !!(selection && selection.kind === 'captions' && selection.cue && selection.cue.start === cue.start)});
  // A silenced line (the editor's or the desktop's) is drawn faint: it stays there to be switched on or restored.
  for (const unit of doc.narration || [])
    if (unit.window)
      // Its id and its take's shape: its words show once, on the captions row, where they are fixed.
      items.push({track: 'narration', kind: 'line', family: 'narration', id: unit.id, unit, start: unit.window.start, end: unit.window.end,
                  label: unit.id, off: !!unit.dropped, pending: lineWork(unit, pending),
                  selected: !!(selection && selection.kind === 'line' && selection.id === unit.id)});
  const rides = new Map(sections.map(section => [section.id, section.ride]));
  for (const m of doc.music || [])
    items.push({track: 'music', kind: 'section', family: 'music', id: m.id, start: m.start, end: m.end, head: (m.trim || [0, 0])[0],
                tail: (m.trim || [0, 0])[1], ride: rides.get(m.id) || null, label: m.id, pending: pending.music.has(m.id),
                selected: !!(selection && selection.kind === 'section' && selection.id === m.id)});
  // The original sound's dips: what the narration and the picture-only clips make of it (read only, drawn first and
  // faint), then the stored ones, which the editor moves; the music's ride dips on their own row.
  for (const [start, end, db] of [...duck.narration, ...duck.quiet])
    items.push({track: 'level', kind: 'duck', derived: true, start, end, label: `${db} dB`});
  for (const [track, list] of Object.entries(DIP_LISTS))
    for (const w of (doc.audio || {})[list] || [])
      items.push({track, kind: 'window', family: 'audio', list, id: w.id, start: w.start, end: w.end, label: `${w.db} dB`,
                  dim: !!w.auto, off: !!w.off,
                  selected: !!(selection && selection.kind === 'window' && selection.list === list && selection.id === w.id)});
  // A sound overlay no effect follows (the overlay has no file yet, or the planner left its effect out) is still a place to
  // click: its panel holds its file and its new sound.
  const followed = new Set((doc.sfx || []).map(s => s.of));
  for (const item of doc.overlays || []) {
    const [start] = item.kind === 'sound' && !followed.has(item.id) ? anchorOutputTimes(item.anchor, doc, remap) : [];
    if (start !== undefined)
      items.push({track: 'sound', kind: 'soundOverlay', family: 'overlays', id: item.id, start, end: start + CHIP_S, label: `sound ${item.id}`,
                  pending: !item.path && 'a new sound',
                  selected: !!(selection && selection.kind === 'item' && selection.family === 'overlays' && selection.id === item.id)});
  }
  for (const s of doc.sfx || [])
    items.push({track: 'sound', kind: 'chip', family: 'sfx', id: s.id, start: s.time, end: s.time + CHIP_S, label: s.role || s.label,
                dim: !!s.auto, off: !!s.off, selected: !!(selection && selection.kind === 'chip' && selection.id === s.id)});
  return items;
}

// What Produce does of a narration line, as the hatched block says it (false: nothing).
function lineWork(unit, pending) {
  if (pending.revoice.has(unit.id) || pending.restoreVoiced.has(unit.id)) return 'a new voice take';
  if (pending.restoreFree.has(unit.id)) return 'restored';
  return pending.lines.has(unit.id) && 'refitted';
}

// A ruler step of at least `raw` seconds.
function niceStep(raw) {
  for (const step of [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600]) if (step >= raw) return step;
  return 1200;
}
