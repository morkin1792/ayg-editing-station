// The checks the page makes before an edit, the desktop's import's own
// rules: what the import would refuse is refused here first, with a
// sentence the editor reads. Pure: no DOM.
import {sameWords} from './cues.js';
import {wordGap} from './viewertext.js';
import {TRACK, chosenTemplate, isPlaced, unpin} from './textlayout.js';

// A caption look's sizes the import takes, in pixels.
export const CAPTION_RANGES = {size: [8, 400], stroke: [0, 20]};
export const CAPTION_HEIGHT = [0.05, 1];                                     // the caption block's bottom, a share of the height
export const ANIMATIONS = ['pop', 'none'];                                    // what the burn draws: the word being said lights up, or still
const COLOUR_KEYS = new Set(['top_colour', 'top_pop', 'top_outline', 'bottom_colour', 'bottom_pop', 'bottom_outline']);
const NAMED = new Set(['white', 'black', 'yellow', 'cyan']);      // the colour names the burn reads
export const HEX = /^#[0-9a-fA-F]{6}$/;
const ASS_OVERRIDE = /[{}\\]/;                                     // what starts a style command in the burned captions
const isNumber = v => typeof v === 'number' && Number.isFinite(v);

// The ranges an edit may set, the desktop's own (a node test pins them):
// [lo, hi] each.
export const RANGES = {textSize: [0.02, 0.25], tilt: [-30, 30], pictureSize: [0.1, 0.8], amplitude: [0.1, 0.6],
                       freeze: [1.0, 3.0], arrowTilt: [-45, 45], labelTop: [0.05, 0.6], speed: [0.25, 4], hold: [0.2, 10],
                       musicGainDb: [-24, 12], sfxGainDb: [-40, 12], duckDb: [-40, 0], windowDb: [-60, 0], baseDb: [-40, 6]};
// What the desktop and this page draw.
export const TEMPLATES = ['chip', 'cutout', 'cutout_place', 'cutout_quote', 'cutout_tip', 'note', 'quote', 'sticker', 'tip'];
// The templates a text may pick: the die-cut stickers only where the look
// names their style (`stickers`).
export const templatesFor = stickers => TEMPLATES.filter(template => stickers || !Object.hasOwn(TRACK, template));
export const TEXT_POSITIONS = ['top', 'center', 'bottom'];
export const HOOK_KINDS = ['cliffhanger', 'reaction'];                       // what a viral cut's teaser may be
export const PICTURE_POSITIONS = ['top_left', 'top_right', 'bottom_left', 'bottom_right'];
export const APPROACHES = ['above-left', 'above', 'above-right', 'left', 'right', 'below'];   // where an arrow comes from
export const ENTRIES = ['fade', 'rise', 'drop', 'pop', 'pop_overshoot', 'zoom_out'];      // how a picture comes in
const within = (value, [lo, hi]) => isNumber(value) && value >= lo && value <= hi;
const isShare = v => isNumber(v) && v >= 0 && v <= 1;

// Whether a mark names what it points at (a drawn one does not: nothing to find again).
export const hasTarget = item => String(item.target || '').trim() !== '';

// A freeze switched on holds the footage this long (the planner's own default).
export const FREEZE_DEFAULT_S = 1.5;

// Why a classic text has no tilt (the preview says it too).
export const CLASSIC_NO_TILT = 'A classic text cannot turn (ffmpeg draws its letters): pick a template first.';

// Why a text on a narrated cut has no pause (the inspector says it too).
const NARRATED_NO_PAUSE = 'A narrated video does not pause for texts.';
const NO_TEXT_PAUSE = 'This project does not pause the footage for texts.';

// Why no text can pause on this project (`ctx.narrated`, or `ctx.pauses`
// false: the job's rules say whether texts pause here), or null.
export const pauseBlocked = ctx => ctx.narrated ? NARRATED_NO_PAUSE : ctx.pauses ? null : NO_TEXT_PAUSE;

// The template a text item is drawn with, or null (the classic text).
// `templates`: the look's {style: template}.
export const templateOf = (item, templates) =>
  chosenTemplate(item.style, unpin(String(item.text || ''))[1], templates, item.template);

// Why `item` (as it would be) cannot have `key` set to `value`, or null.
// `ctx`: {templates (the look's {style: template}), fonts (its font
// names), styles (its style names), stickers (its die-cut stickers'
// style, when it has one), narrated (no text pauses there), pauses
// (whether texts can pause on this project)}.
export function fieldProblem(item, key, value, ctx) {
  const text = item.kind === 'text', picture = item.kind === 'image', highlight = item.kind === 'highlight';
  const placed = isPlaced(value) && isShare(value.x) && isShare(value.y);
  switch (key) {
    case 'text': return typeof value === 'string' && value.trim() ? null : 'A text needs words.';
    case 'style':
      if (value == null) return 'A text needs a style.';
      return ctx.styles.includes(value) ? null : `${value} is not a style of this project's look.`;
    case 'size':
      if (text) return within(value, RANGES.textSize) ? null
        : `A text's size is ${RANGES.textSize[0]} to ${RANGES.textSize[1]} of the height.`;
      if (picture) return within(value, RANGES.pictureSize) ? null
        : `A picture's size is ${RANGES.pictureSize[0]} to ${RANGES.pictureSize[1]} of the frame.`;
      break;
    case 'position':
      if (text) return TEXT_POSITIONS.includes(value) || placed ? null
        : 'A text sits at the top, the middle, the bottom, or where it is dragged.';
      if (picture) return PICTURE_POSITIONS.includes(value) || placed ? null
        : 'A picture sits in a corner or where it is dragged.';
      break;
    case 'entry':
      if (picture) return ENTRIES.includes(value) ? null : `${value} is not an entry the desktop draws.`;
      break;
    case 'font': return ctx.fonts.includes(value) ? null : `${value} is not one of this project's fonts.`;
    case 'colour': return typeof value === 'string' && HEX.test(value) ? null : 'A colour is #rrggbb.';
    case 'template':
      if (value === 'none' || templatesFor(ctx.stickers).includes(value)) return null;
      return TEMPLATES.includes(value) ? `This project's look names no style for the die-cut stickers (${value}).`
        : `${value} is not a template this page draws.`;
    case 'bbox':
      return Array.isArray(value) && value.length === 4 && value.every(isShare) && value[0] < value[2] && value[1] < value[3]
        ? null : 'A box is four shares of the frame, left before right and top before bottom.';
    case 'shape': return highlight ? (['circle', 'arrow'].includes(value) ? null : 'A highlight is a circle or an arrow.')
      : 'Only a highlight has a shape.';
    case 'amplitude':
      if (item.kind !== 'zoom') return 'Only a zoom has an amplitude.';
      return within(value, RANGES.amplitude) ? null : `A zoom's amplitude is ${RANGES.amplitude[0]} to ${RANGES.amplitude[1]}.`;
    case 'freeze':
      if (!highlight) return 'Only a highlight freezes the footage.';
      return within(value, RANGES.freeze) ? null : `A freeze is ${RANGES.freeze[0]} to ${RANGES.freeze[1]} seconds.`;
    case 'approach':
      if (!highlight) return 'Only an arrow has an approach.';
      return APPROACHES.includes(value) ? null : `${value} is not a way an arrow comes in.`;
    case 'tilt':
      if (highlight) return within(value, RANGES.arrowTilt) ? null
        : `An arrow's tilt is ${RANGES.arrowTilt[0]} to ${RANGES.arrowTilt[1]} degrees.`;
      if (!within(value, RANGES.tilt)) return `A tilt is ${RANGES.tilt[0]} to ${RANGES.tilt[1]} degrees.`;
      return !value || templateOf(item, ctx.templates) ? null : CLASSIC_NO_TILT;
    case 'pause':
      return !text ? 'Only a text pauses the footage.' : value && pauseBlocked(ctx)
        ? pauseBlocked(ctx) : typeof value === 'boolean' ? null : 'A pause is on or off.';
  }
  return `The page does not edit ${key}.`;
}

// Why `item` of a sound family (`item.span`: a section's length, or the video's for an effect or a dip, in seconds) cannot have `key` set to `value`, or null.
export function soundProblem(family, item, key, value) {
  if (family === 'music') {
    const [lo, hi] = RANGES.musicGainDb;
    switch (key) {
      case 'gain': return within(value, RANGES.musicGainDb) ? null : `A section's level is ${lo} to ${hi} dB.`;
      case 'trim':
        return Array.isArray(value) && value.length === 2 && value.every(v => within(v, [0, item.span / 2]) && v < item.span / 2) ? null
          : "A trim leaves under half of the section's own length on each side.";
      case 'ride': return typeof value === 'boolean' ? null : 'Following the voices is on or off.';
    }
  }
  if (family === 'sfx') {
    const [lo, hi] = RANGES.sfxGainDb;
    switch (key) {
      case 'gain_db': return within(value, RANGES.sfxGainDb) ? null : `A sound's level is ${lo} to ${hi} dB.`;
      case 'time': return within(value, [0, item.span]) ? null : `A sound plays from 0 to ${item.span} seconds.`;
      case 'off': return typeof value === 'boolean' ? null : 'A sound is on or off.';
    }
  }
  if (family === 'line') {
    switch (key) {
      case 'text': return typeof value === 'string' && value.trim() ? null : 'A line needs words.';
      case 'duck_db': return within(value, RANGES.duckDb) ? null : `A line's duck is ${RANGES.duckDb[0]} to ${RANGES.duckDb[1]} dB.`;
      case 'revoice': return typeof value === 'boolean' ? null : 'A new take is asked for or not.';
    }
  }
  if (family === 'window') {          // a dip of the original sound or of the music's ride (`item.span`: the video's length)
    switch (key) {
      case 'start': case 'end': return within(value, [0, item.span]) ? null : `A dip plays from 0 to ${item.span} seconds.`;
      case 'db': return within(value, RANGES.windowDb) ? null : `A dip's level is ${RANGES.windowDb[0]} to ${RANGES.windowDb[1]} dB.`;
    }
  }
  if (family === 'original') {        // the original sound's own levels, project wide
    switch (key) {
      case 'base_db': return within(value, RANGES.baseDb) ? null : `The original sound's level is ${RANGES.baseDb[0]} to ${RANGES.baseDb[1]} dB.`;
      case 'duck_db': return within(value, RANGES.duckDb) ? null : `The dip under the narration is ${RANGES.duckDb[0]} to ${RANGES.duckDb[1]} dB.`;
    }
  }
  return `The page does not edit ${key}.`;
}

// What the desktop's voice cleaning may be set to (none is off).
export const CLEAN_METHODS = ['denoise', 'deepfilter_full', 'isolate_guarded'];

// Why the import would refuse the caption look's `key` set to `value`, or null.
export function lookRange(key, value) {
  if (COLOUR_KEYS.has(key))
    return typeof value === 'string' && (NAMED.has(value.toLowerCase()) || HEX.test(value)) ? null
      : 'A caption colour is #rrggbb or one of white, black, yellow and cyan.';
  if (key in CAPTION_RANGES) {
    const [lo, hi] = CAPTION_RANGES[key];
    if (isNumber(value) && value >= lo && value <= hi) return null;
    return key === 'size' ? `A caption size is ${lo} to ${hi} pixels.` : `An outline is ${lo} to ${hi} pixels.`;
  }
  if (key === 'animation') return ANIMATIONS.includes(value) ? null : 'A caption animation is pop or none.';
  if (key === 'uppercase') return typeof value === 'boolean' ? null : 'Capitals are on or off.';
  if (key === 'italic_narrator') return typeof value === 'boolean' ? null : "The narrator's italics are on or off.";
  return null;
}

// A typed caption fix as the desktop keeps it: a dash reads as a space, as it cleans captions (none between
// Japanese words, `wordGap`), and a run of white space as one (a line break typed in the field: a caption line
// is one line).
export const fixText = typed => String(typed)
  .replace(/\s*[—–]\s*/g, (dash, at, text) => wordGap(text.slice(0, at), text.slice(at + dash.length), null))
  .split(/\s+/).filter(Boolean).join(' ');

// Why the footage words under a caption (`words`, [{word}]) cannot read
// `typed` from now on, or null. The desktop's fix replaces every word in
// its span, so a caption that hides some of them (an aside, words under
// the narrator's voice) cannot be fixed here; `error` marks a refusal of
// what was typed (the others say why the caption takes no fix).
export function fixRefusal(words, cueText, typed) {
  if (!words.length) return {text: 'No footage words under this caption.', error: false};
  if (!sameWords(words.map(w => w.word).join(''), cueText))
    return {text: 'This caption hides some of the words said under it (an aside, or words under the narration): '
      + 'it cannot be fixed here.', error: false};
  if (!fixText(typed)) return {text: 'Not fixed: a caption cannot be empty (cut the footage to drop its words).', error: true};
  return typedRefusal(typed);
}

export const CAPTION_EDIT_CHARS = 500;     // the desktop's longest caption line an edit may set

// Why a typed caption line cannot be burned, or null (the desktop's own check of an edited line; the line is
// `fixText`, so it has no line break).
export function typedRefusal(typed) {
  if (!fixText(typed)) return {text: 'Not fixed: a caption cannot be empty.', error: true};
  if (fixText(typed).length > CAPTION_EDIT_CHARS) return {text: `Not fixed: a caption line is at most ${CAPTION_EDIT_CHARS} characters.`, error: true};
  if (ASS_OVERRIDE.test(typed)) return {text: 'Not fixed: a brace or a backslash would be read as a style command when the captions are burned.', error: true};
  return null;
}
