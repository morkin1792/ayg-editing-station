// The selected item's fields, beside the preview: a clip (its speed, turn,
// mirror, picture only, the crop of a followed shot, a hold of its last frame, the end of its
// sentence), a hold (its length, its frame), a text (its words, style,
// template, font, colour, size, place, tilt, timing, pause), a picture (its
// size, corner, entry, timing, a file of the editor's own, another one), a
// cutaway (its timing, a file, another one), a mark (its shape, how an arrow comes in and its tilt, a
// zoom's amplitude, a freeze, find it again, timing), a blur (the creator's own: its seconds of footage;
// the check's: switched off or on), a music section (its level, trim, whether it follows the voices, a file of the
// editor's own in its place, making it again, removing it), a sound effect (its level, whether it plays, its time,
// the picture it follows, adding another from the kit or a file), a sound overlay (its time, a file of the editor's
// own in its place, another sound, removing it), a narration line (its words, its duck, silencing it, asking for a
// new take, restoring a dropped one, where it starts), a dip of the original sound or of the music's ride (its start,
// end and level, removing it), the sound settings (the original's own levels, cleaned voices and their cost, adding a dip; with nothing selected and under the captions), or the captions (the words of a caption, the block's
// height, the caption look), or the part labels of a story in parts.
// Every change goes through the page's undoable edits; nothing here draws.
import {clock} from './timeline.js';
import {hexColour} from './captions.js';

// The caption look's colours, each line's own (the project's caption
// profile): [key, the inspector's name].
const CAPTION_COLOURS = [['top_colour', 'Top line'], ['top_pop', 'Top line, word being said'], ['top_outline', 'Top line, outline'],
                         ['bottom_colour', 'Bottom line'], ['bottom_pop', 'Bottom line, word being said'], ['bottom_outline', 'Bottom line, outline']];
const lookColourId = key => 'look_' + key;
import {ANIMATIONS, CAPTION_HEIGHT, CAPTION_RANGES, CLASSIC_NO_TILT, ENTRIES, FREEZE_DEFAULT_S, APPROACHES, HOOK_KINDS, RANGES, TEXT_POSITIONS, hasTarget, templatesFor} from './rules.js';
import {ZOOM_AMPLITUDE} from './marks.js';
import {ZOOM_MAX} from './reframe.js';
import {isPlaced} from './textlayout.js';
import {SOURCING} from './pending.js';
import {SOUND_EXTENSIONS} from './uploads.js';

const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const ZOOMS = [0, 50, 100, 150, 200];     // percent, suggested; any number up to ZOOM_MAX can be typed
const TURNS = [[0, 'Not turned'], [90, 'A quarter turn right'], [180, 'Upside down'], [270, 'A quarter turn left']];
const esc = text => String(text ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
const options = (pairs, value) => pairs.map(([v, label]) =>
  `<option value="${esc(v)}"${String(v) === String(value ?? '') ? ' selected' : ''}>${esc(label)}</option>`).join('');
// An emptied number field is no number: its edit is refused, never read as 0.
const numberOf = value => value.trim() === '' ? NaN : Number(value);
// Fields whose words wait for their button: a rebuild for the same item keeps them.
const MAX_LINES = 4;            // caption lines a panel offers fields for (a video burns one or two)
const DRAFTS = ['fixText', 'holdSeconds', 'textWords', 'lineWords', ...Array.from({length: MAX_LINES}, (_, k) => `translationText${k}`)];
const itemOf = model => !model ? '' : model.kind === 'addsound' ? 'addsound' : model.kind === 'levels' ? `levels ${model.list}` : model.kind === 'settings' ? 'settings' : model.kind === 'blur' ? `blur ${model.found} ${model.index}`
  : model.kind === 'labels' ? 'labels'
  : model.kind !== 'captions' ? `${model.kind} ${(model.seg || model.item).id}`
  : `captions ${model.cue ? model.cue.start + ' ' + model.cue.text : ''}`;
const PANELS = {clip: clipHtml, hold: holdHtml, text: textHtml, picture: pictureHtml, cutaway: cutawayHtml, mark: markHtml, blur: blurHtml, section: sectionHtml, chip: chipHtml, sound: soundOverlayHtml, addsound: addSoundHtml, line: lineHtml, window: windowHtml, levels: levelsHtml, settings: settingsHtml, labels: labelsHtml, captions: captionsHtml};
// A corner or an entry as the editor reads it ("bottom left", "pop overshoot").
const ANIMATION_LABELS = {pop: 'Pop: the word being said lights up', none: 'None'};
const readable = value => String(value).replace(/_/g, ' ');
// A select of `pairs`; a value not among them (a dragged place, a corner
// this project no longer offers, none at all) shows as the disabled
// choice `other`, never as the first option the document does not have.
const select = (id, pairs, value, other) => `<select id="${id}">${pairs.some(([v]) => String(v) === String(value))
  ? '' : `<option value="" selected disabled>${esc(other)}</option>`}${options(pairs, value)}</select>`;

export class Inspector {
  constructor(root, handlers) {
    this.root = root;
    this.handlers = handlers;
    this.model = null;
    this.item = '';              // the item the fields show
    this.focused = null;         // the field with the focus, while one in here has it
    this.waiting = 0;
    root.addEventListener('change', event => this.changed(event.target));
    root.addEventListener('click', event => this.clicked(event.target));
    root.addEventListener('focusin', event => { this.focused = event.target; });
    root.addEventListener('focusout', event => { if (event.target === this.focused) this.focused = null; });
  }

  // Every edit rebuilds the fields. A change made by leaving its field (Tab,
  // a click elsewhere) arrives while the focus is on its way to the next
  // control: rebuilt then, that control would be gone and the focus would
  // fall to the page, so the rebuild waits until the focus has landed.
  show(model) {
    this.model = model;
    if (this.focused && !this.root.contains(document.activeElement)) {
      this.waiting = this.waiting || setTimeout(() => this.render());
      return;
    }
    this.render();
  }

  // The fields of the model, keeping the focused one focused (its caret
  // too) and, for the same item, the words typed but not saved yet.
  render() {
    clearTimeout(this.waiting);
    this.waiting = 0;
    const root = this.root, model = this.model, item = itemOf(model);
    const active = root.contains(document.activeElement) ? document.activeElement : null;
    const drafts = item !== this.item ? []
      : DRAFTS.map(id => root.querySelector('#' + id)).filter(field => field && field.value !== field.defaultValue);
    root.innerHTML = !model ? '<p class="fine">Select a clip on the timeline, or a caption.</p>'
      : PANELS[model.kind](model);
    this.item = item;
    for (const draft of drafts) {
      const field = root.querySelector('#' + draft.id);
      if (field) field.value = draft.value;
    }
    const again = active && active.id && root.querySelector('#' + active.id);
    if (again) {
      again.focus({preventScroll: true});
      if (active.selectionStart != null) again.setSelectionRange(active.selectionStart, active.selectionEnd, active.selectionDirection);
    }
    this.focused = again || null;
  }

  changed(target) {
    const m = this.model, h = this.handlers, value = target.value, number = numberOf(value);
    const look = captions => h.setLook({captions});
    const gain = () => h.setSection(m.item.id, {gain: number}, `level ${value} dB`);
    const actions = {
      clipRate: () => h.setClip(m.index, {rate: Number(value)}),
      clipTurn: () => h.setClip(m.index, {rotate: Number(value)}),
      clipMirror: () => h.setClip(m.index, {mirror: target.checked}),
      // A clip that cannot follow a subject is placed where it shows now, so it can be dragged at once.
      clipZoom: () => h.setClip(m.index, m.view.follows || m.seg.at ? {zoom: number / 100} : {zoom: number / 100, at: m.view.at}),
      // Unticked: the clip stays where it shows now and is moved by dragging; ticked: its subject again.
      clipFollow: () => h.setClip(m.index, target.checked ? {at: null} : {zoom: m.view.zoom, at: m.view.at}),
      clipPictureOnly: () => h.setClip(m.index, {picture_only: target.checked}),
      clipLook: () => h.setClipLook(m.index, value),
      hookKind: () => h.setHookKind(value),
      holdDuration: () => h.setHold(m.index, {duration: number}),
      lookFont: () => h.setLook({font: value || null}),
      captionHeight: () => h.setCaptionHeight(number / 100),
      lookAnimation: () => look({animation: value}),
      lookSize: () => look({size: Math.round(number)}),
      ...Object.fromEntries(CAPTION_COLOURS.map(([key]) => [lookColourId(key), () => look({[key]: value})])),
      lookStroke: () => look({stroke: number}),
      lookUpper: () => look({uppercase: target.checked}),
      lookItalic: () => look({italic_narrator: target.checked}),
      itemStart: () => h.moveItem(m.family, m.item.id, number, null, 'typed'),
      itemLength: () => h.moveItem(m.family, m.item.id, m.start, m.start + number, 'typed'),
      textStyle: () => h.setItem(m.family, m.item.id, {style: value}, `style ${value}`),
      textTemplate: () => h.setItem(m.family, m.item.id, {template: value || null}, `template ${templateName(value || m.styleTemplate)}`),
      textFont: () => h.setItem(m.family, m.item.id, {font: value || null}, `font ${value || "back to the look's"}`),
      textColour: () => h.setItem(m.family, m.item.id, {colour: value}, `colour ${value}`),
      textSize: () => h.setItem(m.family, m.item.id, {size: number}, `size ${value}`),
      textPosition: () => h.setItem(m.family, m.item.id, {position: value}, `at the ${PLACES[value]}`),
      textTilt: () => h.setItem(m.family, m.item.id, {tilt: number}, `tilted ${value} degrees`),
      textPause: () => h.setPause(m.item.id, target.checked),
      pictureSize: () => h.setItem(m.family, m.item.id, {size: number}, `size ${value}`),
      pictureCorner: () => h.setItem(m.family, m.item.id, {position: value}, `corner ${readable(value)}`),
      pictureEntry: () => h.setItem(m.family, m.item.id, {entry: value}, `entry ${readable(value)}`),
      markShape: () => h.setItem(m.family, m.item.id, {shape: value}, `shape ${value}`),
      markApproach: () => h.setItem(m.family, m.item.id, {approach: value || null}, `approach ${value ? readable(value) : 'left to Produce'}`),
      markTilt: () => h.setItem(m.family, m.item.id, {tilt: number}, `tilt ${value} degrees`),
      markAmplitude: () => h.setItem(m.family, m.item.id, {amplitude: number}, `amplitude ${value}`),
      markFreeze: () => h.setFreeze(m.item.id, target.checked ? FREEZE_DEFAULT_S : null),
      markFreezeSeconds: () => h.setFreeze(m.item.id, number),
      blurSeconds: () => h.setBlur(m.index, {seconds: number}, `covers ${value} s of footage`),
      blurOff: () => h.toggleFoundBlur(m.index, target.checked),
      labelPart: () => h.setLabels({part: value}, 'the part label'),
      labelProfile: () => h.setLabels({profile: value}, 'the end card line'),
      labelPrevious: () => h.setLabels({previously: value}, 'the recap line'),
      labelTop: () => h.setLabels({label_top: number / 100}, `at ${value}% of the height`),
      labelColour: () => h.setLabels({colour: value}, `colour ${value}`),
      ...Object.fromEntries([0, 1].map(k => ['labelTape' + k,
        () => h.setLabels({tapes: [0, 1].map(j => this.root.querySelector('#labelTape' + j).value)}, 'tape colours')])),
      pictureFile: () => target.files[0] && h.replaceFile(m.family, m.item.id, target.files[0]),
      sectionGain: () => gain(),
      sectionGainField: () => gain(),
      sectionHead: () => h.setSection(m.item.id, {trim: [number, numberOf(this.root.querySelector('#sectionTail').value)]}, `head trimmed ${value} s`),
      sectionTail: () => h.setSection(m.item.id, {trim: [numberOf(this.root.querySelector('#sectionHead').value), number]}, `tail trimmed ${value} s`),
      sectionRide: () => h.setSection(m.item.id, {ride: target.checked}, target.checked ? 'follows the voices' : 'plays flat'),
      soundFile: () => target.files[0] && h.replaceSound(m.item.id, target.files[0]),
      sfxGain: () => h.setSound(m.item.id, {gain_db: number}, `level ${value} dB`),
      sfxTime: () => h.moveItem('sfx', m.item.id, number, null, 'typed'),
      overlaySoundFile: () => target.files[0] && h.replaceOverlaySound(m.item.id, target.files[0]),
      addSoundFile: () => target.files[0] && h.addSoundFile(target.files[0]),
      lineStart: () => h.moveLine(m.item.id, number, 'typed'),
      lineDuck: () => h.setLine(m.item.id, {duck_db: number}, `the original sound ${value} dB under it`),
      lineSilence: () => h.dropLine(m.item.id, target.checked),
      lineRevoice: () => h.setLine(m.item.id, {revoice: target.checked}, target.checked ? 'a new take is asked for' : 'no new take'),
      lineRestore: () => h.restoreLine(m.item.id, target.checked),
      windowStart: () => h.setWindow(m.list, m.item.id, {start: number}, `starts at ${value} s`),
      windowEnd: () => h.setWindow(m.list, m.item.id, {end: number}, `ends at ${value} s`),
      windowDb: () => h.setWindow(m.list, m.item.id, {db: number}, `${value} dB`),
      baseDb: () => h.setBase('base_db', number),
      duckDb: () => h.setBase('duck_db', number),
      cleanVoices: () => h.setClean(value || null),
    };
    if (!actions[target.id]) return;
    actions[target.id]();
    this.show(this.model);           // a refused change leaves no field showing what the document does not have
  }

  clicked(target) {
    const m = this.model, h = this.handlers;
    if (target.dataset.role) return h.addSound({role: target.dataset.role});
    const actions = {
      holdBtn: () => h.hold(m.index, numberOf(this.root.querySelector('#holdSeconds').value)),
      extendBtn: () => h.extend(m.index),
      hookTitleBtn: () => h.selectTitle(),
      deleteClipBtn: () => h.deleteClip(m.index),
      sharpBtn: () => h.sharpen(m.index),
      removeHoldBtn: () => h.removeHold(m.index),
      fixBtn: () => h.fixCaption(m.cue, this.root.querySelector('#fixText').value),
      ...Object.fromEntries(Array.from({length: MAX_LINES}, (_, k) => [`translationBtn${k}`,
        () => h.fixTranslation(m.cue, m.lines[k], this.root.querySelector(`#translationText${k}`).value)])),
      autoHeightBtn: () => h.autoHeight(),
      resetLookBtn: () => h.resetLook(),
      textWordsBtn: () => h.setItem(m.family, m.item.id, {text: this.root.querySelector('#textWords').value}, 'words set'),
      textColourBtn: () => h.setItem(m.family, m.item.id, {colour: null}, "colour back to the look's"),
      anotherBtn: () => h.another(m.family, m.item.id),
      findAgainBtn: () => h.findAgain(m.item.id),
      removeItemBtn: () => h.removeItem(m.family, m.item.id),
      resetLabelsBtn: () => h.setLabels({part: null, profile: null, previously: null, label_top: null}, "back to the language's words and place"),
      removeBlurBtn: () => h.removeBlur(m.index),
      againBtn: () => h.makeAgain(m.item.id),
      removeSectionBtn: () => h.removeSection(m.item.id),
      sfxOffBtn: () => h.setSound(m.item.id, {off: !m.item.off}, m.item.off ? 'switched on' : 'switched off'),
      sfxFollowsBtn: () => h.selectFollowed(m.item.of),
      sfxRemoveBtn: () => h.removeSound(m.item.id),
      anotherSoundBtn: () => h.anotherSound(m.item.id),
      lineWordsBtn: () => h.setLine(m.item.id, {text: this.root.querySelector('#lineWords').value}, 'reworded'),
      addWindowBtn: () => h.addWindow(m.list),
      removeWindowBtn: () => h.removeWindow(m.list, m.item.id),
      giveCropBtn: () => h.clearCrop(m.crop.at),
      clipZoomOffBtn: () => h.setClip(m.index, {zoom: null}),
    };
    if (actions[target.id]) actions[target.id]();
  }
}

function clipHtml({seg, said, endsOnHold, looks, crop, view, hook}) {
  const rate = Number(seg.rate ?? 1), rates = RATES.includes(rate) ? RATES : [...RATES, rate].sort((a, b) => a - b);
  return `<h3>Clip ${esc(seg.id)}</h3>
    <p class="fine">Footage ${clock(seg.source_start, 1)} to ${clock(seg.source_end, 1)} (${(seg.source_end - seg.source_start).toFixed(1)} s)</p>
    <p class="fine">${esc(said)}</p>
    <label>Speed <select id="clipRate">${options(rates.map(r => [r, r + 'x']), rate)}</select></label>
    <label>Turn <select id="clipTurn">${options(TURNS, seg.rotate ?? 0)}</select></label>
    <label>Mirror <input id="clipMirror" type="checkbox"${seg.mirror ? ' checked' : ''}></label>
    ${view ? viewHtml(seg, view) : ''}
    <label>Picture only (its sound lowered, no captions) <input id="clipPictureOnly" type="checkbox"${seg.picture_only ? ' checked' : ''}></label>
    <label>Look ${select('clipLook', looks, seg.grade ? seg.grade.name : '', `${(seg.grade || {}).name} (as exported)`)}</label>
    ${crop ? cropHtml(crop) : ''}
    <div class="row">${endsOnHold ? '<span class="fine">It ends on a hold: select the hold to change it.</span>'
      : '<input id="holdSeconds" type="number" min="0.2" max="10" step="0.1" value="1.0" aria-label="Hold seconds"> <button id="holdBtn">Hold its last frame</button>'}</div>
    <div class="row"><button id="extendBtn">Extend to the sentence end</button> <button id="deleteClipBtn">Delete the clip</button></div>
    ${hook ? hookHtml(hook) : ''}`;
}

// How much of the clip's picture shows and where (`view`: {zoom, at,
// follows}, what it shows now): its zoom in percent (0: the whole picture,
// the frame's own colours round it; 100: it fills the frame; more: closer),
// the video's until one is typed; then, on footage much wider than the
// video, ticked it follows its subject and unticked it is placed by hand;
// placed by hand, it is moved by dragging the footage on the preview.
function viewHtml(seg, view) {
  const own = seg.zoom != null;
  return `<label>Zoom <input id="clipZoom" type="number" min="0" max="${ZOOM_MAX * 100}" step="1" value="${Math.round(view.zoom * 100)}" list="clipZooms">%</label>
    <datalist id="clipZooms">${ZOOMS.map(z => `<option value="${z}">`).join('')}</datalist>
    <p class="fine">0 shows the whole picture, 100 fills the frame, more is closer.${own ? '' : ' Now as the video.'}</p>
    ${own && view.follows ? `<label>Follow the subject <input id="clipFollow" type="checkbox"${seg.at ? '' : ' checked'}></label>` : ''}
    ${own && seg.at ? '<p class="fine">Placed by hand: drag the footage on the preview to move it.</p>' : ''}
    ${own ? '<div class="row"><button id="clipZoomOffBtn">As the video</button></div>' : ''}`;
}

// The crop of a followed shot: the editor's (given back with the button) or
// the subject's (moved by dragging the footage on the preview).
function cropHtml({at, yours}) {
  return yours ? `<p class="fine">Crop of the shot at ${clock(at, 1)}: yours.</p>
    <div class="row"><button id="giveCropBtn">Give it back to the subject</button></div>`
    : `<p class="fine">Crop of the shot at ${clock(at, 1)}: follows the subject. Drag the footage sideways on the preview to move it.</p>`;
}

// The opening teaser a clip belongs to (a viral cut's): its kind (a
// cliffhanger unless it says reaction, as the desktop's rules read it), the
// way to its title, and the rules it breaks as they are now (warnings,
// never refusals).
function hookHtml({kind, title, problems}) {
  return `<h3>Opening teaser</h3>
    <label>Kind <select id="hookKind">${options(HOOK_KINDS.map(k => [k, k]), kind)}</select></label>
    ${title ? '<div class="row"><button id="hookTitleBtn">Select the title</button></div>' : ''}
    ${problems.length ? `<ul class="fine">${problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`
      : '<p class="fine">The teaser keeps the hook rules.</p>'}`;
}

function holdHtml({seg}) {
  return `<h3>Hold</h3>
    <p class="fine">The frame at ${clock(seg.freeze_at, 2)} of the footage${seg.motion === 'boomerang'
      ? ', played back and forth inside its shot' : ''}${seg.card_freeze
      ? `, held under ${esc(seg.card_freeze.person)}'s name card in the ${esc(seg.card_freeze.look)} look (drawn by the desktop; still here), the narrator talking on` : ''}.</p>
    <label>Seconds <input id="holdDuration" type="number" min="0.2" max="10" step="0.1" value="${esc(seg.duration)}"></label>
    <div class="row"><button id="sharpBtn">Sharpest frame nearby</button> <button id="removeHoldBtn">Remove the hold</button></div>`;
}

// When an item shows and for how long, in seconds: typed, the same edit
// as dragging it on the timeline (a new start keeps its length).
function timingHtml({start, length}) {
  if (start === undefined) return '<p class="fine">Not shown in this cut.</p>';
  return `<label>Starts at <input id="itemStart" type="number" min="0" step="0.01" value="${esc(Number(start).toFixed(2))}"> s</label>
    <label>Shows for <input id="itemLength" type="number" min="1" step="0.1" value="${esc(length)}"> s</label>`;
}

// A template as the editor reads it (none: the classic text).
const templateName = template => !template || template === 'none' ? 'classic' : template;
const PLACES = {top: 'top', center: 'middle', bottom: 'bottom'};

// The text's own look, each field one edit: its words (stars mark the key
// words, a leading pin a place: set by their button), style, template (the
// style's, any the look can draw, or the classic text), font (the look's or
// any of its fonts), colour (a template's accent; "the look's" removes it),
// size (a share of the height), place (a band, or where it was dragged),
// tilt (a template's only), timing and pause (asked of Produce; where it
// cannot, `noPause` says why).
function textHtml(model) {
  const {item, styles, fonts, stickers, template, styleTemplate, colour, share, noPause} = model;
  const [lo, hi] = RANGES.textSize, [tiltLo, tiltHi] = RANGES.tilt;
  const pause = noPause && !item.hold ? `<p class="fine">${noPause}</p>`
    : `<label>Pause the footage while it shows <input id="textPause" type="checkbox"${item.pause || item.hold ? ' checked' : ''}></label>
      ${item.pause && !item.hold ? `<p class="fine">Paused at Produce, at the next break in the speech (at least 1.5 s after the title's pause), for as long as it takes to read (its length then follows). Where there is no such break Produce says so and drops the pause.</p>` : ''}`;
  return `<h3>Text ${esc(item.id)}</h3>
    <label for="textWords">Its words (*stars* mark the key words, a leading 📍 marks a place)</label>
    <textarea id="textWords">${esc(item.text)}</textarea>
    <div class="row"><button id="textWordsBtn">Set the words</button></div>
    <label>Style ${select('textStyle', styles.map(s => [s, s]), item.style, `${item.style} (not in this look)`)}</label>
    <label>Template <select id="textTemplate">${options([['', `The style's (${templateName(styleTemplate)})`],
      ...templatesFor(stickers).map(t => [t, t]), ['none', 'classic']], item.template)}</select></label>
    <label>Font <select id="textFont">${options([['', "The look's"], ...fonts.map(f => [f, f.replace(/\.[^.]+$/, '')])], item.font)}</select></label>
    <label>${template ? 'Accent (key words, badge, pin, underline)' : 'Colour'} <input id="textColour" type="color" value="${esc(colour)}"></label>
    ${item.colour ? '<div class="row"><button id="textColourBtn">The look\'s</button></div>' : ''}
    <label>Size <input id="textSize" type="range" min="${lo}" max="${hi}" step="0.005" value="${esc(share)}"> ${esc(share)}</label>
    <label>Place ${select('textPosition', TEXT_POSITIONS.map(p => [p, PLACES[p]]), item.position,
      isPlaced(item.position) ? 'Where it was dragged' : "The style's")}</label>
    <label>Tilt <input id="textTilt" type="number" min="${tiltLo}" max="${tiltHi}" step="0.1" value="${esc(template ? item.tilt ?? 0 : 0)}"${
      template ? '' : ' disabled'}> degrees</label>
    ${template ? '' : `<p class="fine">${CLASSIC_NO_TILT}</p>`}
    ${timingHtml(model)}
    ${pause}
    <div class="row"><button id="removeItemBtn">Remove</button></div>`;
}

// A file of the editor's own in place of the picture's (`uploads.js` names it by its bytes).
const fileHtml = `<label>Replace with a file <input id="pictureFile" type="file" accept="image/png,image/jpeg,image/webp"></label>`;

// The picture's own look: its size (a share of the frame's area), its
// corner (this project's corners; "where it was dragged" once placed) and
// how it comes in.
function pictureHtml(model) {
  const {item, corners} = model, placed = isPlaced(item.position);
  const [lo, hi] = RANGES.pictureSize;
  return `<h3>Picture ${esc(item.id)}</h3>
    ${item.path ? '' : `<p class="fine">A new picture is sourced at Produce ${SOURCING}.</p>`}
    <label>Size <input id="pictureSize" type="range" min="${lo}" max="${hi}" step="0.01" value="${esc(item.size)}"> ${esc(item.size)}</label>
    <label>Corner ${select('pictureCorner', corners.map(c => [c, readable(c)]), item.position,
      placed ? 'Where it was dragged' : item.position ? `${readable(item.position)} (as exported)` : 'None (the desktop picks one)')}</label>
    <label>Entry ${select('pictureEntry', ENTRIES.map(e => [e, readable(e)]), item.entry,
      item.entry ? `${readable(item.entry)} (as exported)` : 'None (the desktop picks one)')}</label>
    ${timingHtml(model)}
    ${fileHtml}
    <div class="row"><button id="anotherBtn">Another picture (sourced at Produce)</button> <button id="removeItemBtn">Remove</button></div>`;
}

function cutawayHtml(model) {
  const {item} = model;
  return `<h3>Cutaway ${esc(item.id)}</h3>
    ${item.path ? '' : `<p class="fine">A new cutaway is sourced at Produce ${SOURCING}.</p>`}
    ${timingHtml(model)}
    ${item.type === 'video' ? '' : fileHtml}
    <div class="row"><button id="anotherBtn">Another cutaway (sourced at Produce)</button> <button id="removeItemBtn">Remove</button></div>`;
}

// The mark's own fields: a highlight's shape, an arrow's approach and tilt, a zoom's amplitude, a
// highlight's freeze (the footage holds while it shows: Produce inserts the hold), and "find it
// again" (only a mark that names its target has anything to find; one drawn here is moved by its box).
function markHtml(model) {
  const {item} = model, zoom = item.kind === 'zoom', arrow = item.shape === 'arrow';
  const [ampLo, ampHi] = RANGES.amplitude, [freezeLo, freezeHi] = RANGES.freeze, [tiltLo, tiltHi] = RANGES.arrowTilt;
  const frozen = item.freeze != null;
  const own = zoom ? `<label>Amplitude <input id="markAmplitude" type="range" min="${ampLo}" max="${ampHi}" step="0.05" value="${esc(item.amplitude ?? ZOOM_AMPLITUDE)}"> ${esc(item.amplitude ?? ZOOM_AMPLITUDE)}</label>`
    : `<label>Shape ${select('markShape', [['circle', 'circle'], ['arrow', 'arrow']], item.shape, 'none')}</label>
    ${arrow ? `<label>Comes in from ${select('markApproach', [['', 'Left to Produce'], ...APPROACHES.map(a => [a, readable(a)])], item.approach ?? '', 'none')}</label>
    <label>Tilt <input id="markTilt" type="number" min="${tiltLo}" max="${tiltHi}" step="1" value="${esc(item.tilt ?? 0)}"> degrees</label>` : ''}
    <label>Freeze the footage while it shows <input id="markFreeze" type="checkbox"${frozen ? ' checked' : ''}></label>
    ${frozen ? `<label>Freeze for <input id="markFreezeSeconds" type="number" min="${freezeLo}" max="${freezeHi}" step="0.1" value="${esc(item.freeze)}"> s</label>
    <p class="fine">${item.hold ? 'The footage is held.' : `Held at Produce${hasTarget(item) ? ', its frame checked (one call)' : ', on its box (no call)'}.`}</p>` : ''}`;
  const find = hasTarget(item) ? '<div class="row"><button id="findAgainBtn">Find it again at Produce (one call)</button></div>'
    : '<p class="fine">Drawn here: move its box on the picture.</p>';
  return `<h3>${zoom ? 'Zoom' : arrow ? 'Arrow' : 'Circle'} ${esc(item.id)}</h3>
    ${item.bbox ? '' : '<p class="fine">Found at Produce by its target (one call).</p>'}
    ${own}
    ${find}
    ${timingHtml(model)}
    <div class="row"><button id="removeItemBtn">Remove</button></div>`;
}

// A blur: the creator's own (how many seconds of footage it covers, from where it starts, and where
// that plays now), or one the private-screen check found (switched off or on: no call is made).
function blurHtml({found, off, seconds, starts}) {
  if (found) return `<h3>Found blur</h3>
    <p class="fine">Found by the private-screen check on this cut.</p>
    <label>Not blurred <input id="blurOff" type="checkbox"${off ? ' checked' : ''}></label>
    <p class="fine">${off ? 'Shown sharp in the video: the screen is not hidden.' : 'Hides a private screen: tick to show it.'}</p>`;
  return `<h3>Blur</h3>
    <p class="fine">Drawn here on the footage: it covers the same screen wherever that footage plays.${
      starts.length ? ` Shows from ${starts.map(t => clock(t, 1)).join(', ')}.` : ' Not in this cut.'}</p>
    <label>Footage covered <input id="blurSeconds" type="number" min="0.5" step="0.1" value="${esc(seconds)}"> s</label>
    <div class="row"><button id="removeBlurBtn">Remove</button></div>`;
}

// What a music section plays, as the panel says it (`play`: the plan's way: the desktop's fit, its own file, or
// a track the desktop could not fit; none for a section with no file yet).
const SECTION_PLAYS = {
  fit: "Plays the desktop's fitted track at its measured level.",
  raw: "Plays its own file at its own level here: the level is set at Produce (the desktop brings it to the section's loudness, then your level goes on top: set yours by ear).",
  unfitted: 'The desktop could not fit this track to the section: it is left unscored, as Produce leaves it.'};

// A music section: its level (a slider and a field), the seconds trimmed from each end of its played part,
// whether the voices ride it, a file of the editor's own in its place, making it again (Produce asks for new
// music from its brief: a paid call), removing it.
function sectionHtml({item, length, play}) {
  const [lo, hi] = RANGES.musicGainDb, gain = item.gain ?? 0, [head, tail] = item.trim || [0, 0], half = length / 2;
  return `<h3>Music ${esc(item.id)}</h3>
    <p class="fine">${clock(item.start, 1)} to ${clock(item.end, 1)} (${length.toFixed(1)} s). ${
      item.path ? SECTION_PLAYS[play] : 'No music yet: Produce makes it (one paid music call).'}</p>
    <label>Level <input id="sectionGain" type="range" min="${lo}" max="${hi}" step="0.5" value="${esc(gain)}">
      <input id="sectionGainField" type="number" min="${lo}" max="${hi}" step="0.5" value="${esc(gain)}"> dB</label>
    <label>Trim the head <input id="sectionHead" type="number" min="0" max="${half}" step="0.1" value="${esc(head)}"> s</label>
    <label>Trim the tail <input id="sectionTail" type="number" min="0" max="${half}" step="0.1" value="${esc(tail)}"> s</label>
    <label>Follow the voices <input id="sectionRide" type="checkbox"${item.ride === false ? '' : ' checked'}></label>
    <label>Replace with a file <input id="soundFile" type="file" accept="${SOUND_EXTENSIONS.map(e => '.' + e).join(',')}"></label>
    <div class="row">${item.path ? '<button id="againBtn">Make it again</button> ' : ''}<button id="removeSectionBtn">Remove</button></div>
    ${item.path ? '<p class="fine">"Make it again" clears the track and keeps its brief: Produce asks for new music (one paid call for this section, priced there).</p>' : ''}`;
}

// The ways to add a sound effect at the playhead: a sound of the kit, or a file of the editor's own.
function addSoundHtml({kit}) {
  return `<h4>Add a sound at the playhead</h4>
    <div class="row">${kit.map(role => `<button data-role="${esc(role)}">${esc(readable(role))}</button>`).join(' ')
      || '<span class="fine">The kit has no sounds.</span>'}</div>
    <label>From a file <input id="addSoundFile" type="file" accept="${SOUND_EXTENSIONS.map(e => '.' + e).join(',')}"></label>`;
}

// A sound effect: its sound, its level (-40 to 12 dB), its time, switching it off, the picture or clip it follows,
// and (the page plans automatic ones; touching one makes it the editor's) adding another.
function chipHtml({item, follows, orphan, add}) {
  const [lo, hi] = RANGES.sfxGainDb, notWav = item.file && !/\.wav$/i.test(item.file);
  return `<h3>Sound ${esc(item.id)}</h3>
    <p class="fine">${esc(item.role ? readable(item.role) : item.file)}${item.off ? ', switched off' : ''}. ${
      item.auto ? 'Planned by this page: change it and it is yours.' : 'Yours.'}</p>
    ${orphan ? '<p class="fine">It follows nothing now: what it followed is gone.</p>' : ''}
    ${notWav ? '<p class="fine">Aligned at its start: not a WAV (only a 16-bit WAV is aligned by its loudest moment).</p>' : ''}
    <label>Level <input id="sfxGain" type="number" min="${lo}" max="${hi}" step="0.5" value="${esc(item.gain_db)}"> dB</label>
    <label>Plays at <input id="sfxTime" type="number" min="0" step="0.01" value="${esc(Number(item.time).toFixed(2))}"> s</label>
    <div class="row"><button id="sfxOffBtn">${item.off ? 'Switch on' : 'Switch off'}</button>
      ${follows ? '<button id="sfxFollowsBtn">Select the picture it follows</button>' : ''}
      <button id="sfxRemoveBtn">Remove</button></div>
    ${addSoundHtml(add)}`;
}

// A sound overlay (the video asks for a real-world sound there): when it plays, a file of the editor's own in its
// place (the effect then plays from the file's own loudest moment), another sound (Produce makes it: one call).
function soundOverlayHtml({item, start, length}) {
  return `<h3>Sound ${esc(item.id)}</h3>
    <p class="fine">${esc(item.prompt || '')}${item.path ? '' : ' No sound yet: Produce makes it (a sound-effect call).'}</p>
    ${start === undefined ? '<p class="fine">Not in this cut.</p>'
      : `<label>Starts at <input id="itemStart" type="number" min="0" step="0.01" value="${esc(Number(start).toFixed(2))}"> s</label>`}
    <label>Replace with a file <input id="overlaySoundFile" type="file" accept="${SOUND_EXTENSIONS.map(e => '.' + e).join(',')}"></label>
    <div class="row"><button id="anotherSoundBtn">Another sound (a sound-effect call, about ${esc(length)} s of credits)</button>
      <button id="removeItemBtn">Remove</button></div>`;
}

// What a narration line costs to speak again: its characters, priced when Produce makes the call.
const voiceCall = chars => `a voice call of about ${chars} characters, priced at Produce`;

// A narration line (`heard`: this page can play its take; `kept`: a dropped line's take is still on disk; `bound`:
// it follows a clip): its words (a reworded line is spoken again at Produce, its captions approximate until then), the
// dip it makes of the original sound, silencing it, asking for a new take, restoring a line the desktop dropped, and
// where it starts (only a line that follows no clip moves).
function lineHtml({item, heard, kept, bound, chars, duckDefault}) {
  const [lo, hi] = RANGES.duckDb, dropped = !!item.dropped;
  const plays = heard ? (dropped ? 'Silenced here.' : 'Plays its own take at its measured level.')
    : dropped ? 'The desktop dropped this line before the export: this page cannot hear it.' : 'No voice take yet: nothing plays here until Produce.';
  return `<h3>Narration ${esc(item.id)}</h3>
    <p class="fine">${clock(item.window.start, 1)} to ${clock(item.window.end, 1)}. ${plays}</p>
    <textarea id="lineWords" rows="3" aria-label="The words of the line">${esc(item.text)}</textarea>
    <div class="row"><button id="lineWordsBtn">Set the words</button></div>
    ${item.revoice ? `<p class="fine">Spoken again at Produce: ${voiceCall(chars)}. Its captions are approximate until then (the new words
      split evenly over the old take).</p>` : ''}
    ${heard ? `<label>Original sound under it <input id="lineDuck" type="number" min="${lo}" max="${hi}" step="1" value="${esc(item.duck_db ?? duckDefault)}"> dB</label>
      <label>Silence this line <input id="lineSilence" type="checkbox"${dropped ? ' checked' : ''}></label>
      <label>Ask for a new take <input id="lineRevoice" type="checkbox"${item.revoice ? ' checked' : ''}></label>
      <p class="fine">A new take is ${voiceCall(chars)}.</p>` : ''}
    ${!heard && dropped ? `<label>Restore this line <input id="lineRestore" type="checkbox"${item.restore ? ' checked' : ''}></label>
      <p class="fine">${kept ? 'Restored at Produce, no spend: its saved take is used.' : `Voice call at Produce: ${voiceCall(chars)}.`}</p>` : ''}
    ${bound ? '<p class="fine">This line follows its clip: move the clip.</p>'
      : `<label>Starts at <input id="lineStart" type="number" min="0" step="0.01" value="${esc(Number(item.window.start).toFixed(2))}"> s</label>`}`;
}

// A dip of the original sound (`list` envelope) or of the music's ride: when it starts and ends and how far it turns the
// sound down. The desktop's own are planned from the footage; changing one makes it the editor's.
function windowHtml({list, item}) {
  const [lo, hi] = RANGES.windowDb, noun = list === 'envelope' ? 'the original sound' : 'the music';
  return `<h3>Dip of ${noun} ${esc(item.id)}</h3>
    <p class="fine">${item.auto ? 'Planned from the footage: change it and it is yours (a later cut plans the planned ones again).' : 'Yours.'}
      Where dips overlap their reductions add, but never past the deepest one.</p>
    <label>Starts at <input id="windowStart" type="number" min="0" step="0.01" value="${esc(Number(item.start).toFixed(2))}"> s</label>
    <label>Ends at <input id="windowEnd" type="number" min="0" step="0.01" value="${esc(Number(item.end).toFixed(2))}"> s</label>
    <label>Level <input id="windowDb" type="number" min="${lo}" max="${hi}" step="1" value="${esc(item.db)}"> dB</label>
    <div class="row"><button id="addWindowBtn">Add a dip here</button> <button id="removeWindowBtn">Remove</button></div>`;
}

// The sound settings: the original sound's own levels, the voice cleaning Produce applies (its cost is in the choices and the Produce chip), whether
// the mix runs at all and the levels Produce measured. Shown with nothing selected, under the captions, and from the
// label of the original sound's row.
function soundHtml({original, duckDefault, clean, runs, levels}) {
  const [baseLo, baseHi] = RANGES.baseDb, [duckLo, duckHi] = RANGES.duckDb;
  return `<h3>Sound</h3>
    ${runs ? '' : '<p class="fine">No effect yet: this cut has no narration, music or picture-only clip; an edit here makes the sound mix run.</p>'}
    <label>Level everywhere <input id="baseDb" type="number" min="${baseLo}" max="${baseHi}" step="1" value="${esc(original.base_db ?? 0)}"> dB</label>
    <label>Dip under the narration <input id="duckDb" type="number" min="${duckLo}" max="${duckHi}" step="1" value="${esc(original.duck_db ?? duckDefault)}"> dB</label>
    <label>Cleaned voices <select id="cleanVoices">${options([['', 'Off: the voices as filmed'], ['denoise', 'Denoise (free, on this machine)'],
      ['deepfilter_full', 'Strong denoise (free; erases quiet or distant voices)'],
      ['isolate_guarded', 'Isolate the voices (paid per minute at Produce)']], clean)}</select></label>
    <p class="fine">What Produce redoes and how this page's sound differs from the video are named in the two chips by the transport.</p>
    ${levels && levels.master_i != null ? `<p class="fine">Footage ${esc(Number(levels.master_i).toFixed(1))} LUFS, levelled up ${esc(Number(levels.lift_db).toFixed(1))} dB (measured at Produce).</p>` : ''}`;
}

// With nothing selected: how to select, and the sound settings.
function settingsHtml({sound}) {
  return `<p class="fine">Select a clip on the timeline, or a caption.</p>${soundHtml(sound)}`;
}

// The sound settings reached from the label of a row: a new dip at the playhead, and, for the original sound's row, the settings.
function levelsHtml({list, sound}) {
  return `<h3>${list === 'envelope' ? 'Original sound' : 'Music ride'}</h3>
    <div class="row"><button id="addWindowBtn">Add a dip here</button></div>
    ${list === 'envelope' ? soundHtml(sound) : ''}`;
}

// The die-cut stickers' styles as the editor reads them (the look's `stickers`).
const STICKER_NAMES = {white: 'white, the letters in the colours', colour: 'in the colours, white letters'};
const stickersLine = stickers => `<p class="fine">Die-cut stickers: ${STICKER_NAMES[stickers]} (the desktop's Footage choice).</p>`;

// The part labels of a story in parts: their words ({n} is the part's
// number), place and colours (a die-cut sticker's are its style's).
const TAPE_NAMES = ['First tape', 'Second tape'];
function labelsHtml({words, top, colour, tapes, stickers}) {
  const colours = stickers ? stickersLine(stickers) : tapes
    ? tapes.map((c, k) => `<label>${TAPE_NAMES[k]} <input id="labelTape${k}" type="color" value="${esc(hexColour(c))}"></label>`).join('')
    : `<label>Sticker colour <input id="labelColour" type="color" value="${esc(hexColour(colour))}"></label>`;
  return `<h3>Part labels</h3>
    <label>Part label <input id="labelPart" type="text" value="${esc(words[0])}"></label>
    <label>End card line <input id="labelProfile" type="text" value="${esc(words[1])}"></label>
    <label>Recap line <input id="labelPrevious" type="text" value="${esc(words[2])}"></label>
    <p class="fine">{n} is the part's number. When they show is the recap's and the end card's own (they are clips).</p>
    <label>Height <input id="labelTop" type="number" min="${RANGES.labelTop[0] * 100}" max="${RANGES.labelTop[1] * 100}" step="1" value="${Math.round(top * 100)}"> % from the top</label>
    ${colours}
    ${tapes ? '<p class="fine">Part 1 is on the first tape, part 2 on the second; the second line of a label on the other.</p>' : ''}
    <div class="row"><button id="resetLabelsBtn">Back to the language's words and place</button></div>`;
}

function captionsHtml({cue, look, stickers, lines, names, font, fonts, height, sound}) {
  const creator = cue && cue.style === 'Creator';
  // Each line a translation fills: its own field (one waiting for Produce has nothing to fix yet).
  const translated = !cue ? '' : cue.rows.filter(row => !row.original).map(({position, text}) => text === null
    ? `<p class="fine">The ${esc(names[lines[position]])} line is translated at Produce.</p>`
    : `<label for="translationText${position}">The ${esc(names[lines[position]])} line</label>
        <textarea id="translationText${position}">${esc(text)}</textarea>
        <div class="row"><button id="translationBtn${position}">Fix the ${esc(names[lines[position]])} line</button></div>`).join('');
  const words = !cue ? '<p class="fine">No caption at the playhead.</p>'
    : `<label for="fixText">${creator ? 'Said on camera' : "The narrator's words"}</label>
        <textarea id="fixText">${esc(cue.text)}</textarea>
        <div class="row"><button id="fixBtn">Fix the words</button></div>
        <p class="fine">${creator ? "A fix corrects the footage's transcript: every video cut from this footage shows it."
          : 'Only the words on screen change: the voice stays as recorded.'}</p>${translated}`;
  const where = height.auto ? `the desktop's pick, ${Math.round(height.bottom * 100)}%`
    : `${Math.round(height.bottom * 100)}% of the height (yours)`;
  const choices = (font ? fonts : ['', ...fonts]).map(f => [f, f ? f.replace(/\.[^.]+$/, '') : 'Arial']);
  return `<h3>Captions</h3>${words}
    <p>Height: ${where}. Drag the captions on the picture to move them.</p>
    <label>Height <input id="captionHeight" type="number" min="${CAPTION_HEIGHT[0] * 100}" max="${CAPTION_HEIGHT[1] * 100}" step="1" value="${Math.round(height.bottom * 100)}"> % of the height</label>
    ${height.auto ? '' : '<div class="row"><button id="autoHeightBtn">Let the desktop pick</button></div>'}
    <h3>Caption look</h3>
    <label>Animation <select id="lookAnimation">${options(ANIMATIONS.map(a => [a, ANIMATION_LABELS[a]]), look.animation)}</select></label>
    <p class="fine">Lines, top first: ${esc(lines.map(readable).join(', '))} (the channel's rule).</p>
    <label>Font <select id="lookFont">${options(choices, font)}</select></label>
    <label>Size <input id="lookSize" type="number" min="${CAPTION_RANGES.size[0]}" max="${CAPTION_RANGES.size[1]}" step="1" value="${esc(look.size)}"></label>
    ${CAPTION_COLOURS.map(([key, name]) => `<label>${name} <input id="${lookColourId(key)}" type="color" value="${esc(hexColour(look[key]))}"></label>`).join('\n    ')}
    <label>Outline <input id="lookStroke" type="number" min="${CAPTION_RANGES.stroke[0]}" max="${CAPTION_RANGES.stroke[1]}" step="0.5" value="${esc(look.stroke)}"></label>
    <label>Capitals <input id="lookUpper" type="checkbox"${look.uppercase ? ' checked' : ''}></label>
    <label>Narrator in italics <input id="lookItalic" type="checkbox"${look.italic_narrator ? ' checked' : ''}></label>
    ${stickers ? stickersLine(stickers) : ''}
    <div class="row"><button id="resetLookBtn">Back to the exported look</button></div>
    ${soundHtml(sound)}`;
}
