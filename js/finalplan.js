// Which source frame each output frame of the final shows: one entry per
// output frame j, from the desktop's pieces and the clips' real frame times.
import {boomerangTime, desktopPieces, isHold, round3} from './remap.js';
import {frameAt, holdFrame, pieceFrames, secondsOf} from './framepick.js';

export function finalFrames(remap, clips, fps, framer, ptsOf) {
  const out = [];
  for (const piece of desktopPieces(remap, clips, fps, framer)) {
    const clip = clips.indexOf(piece.clip), pts = ptsOf(clip), count = piece.to - piece.from;
    let indices;
    if (isHold(piece.seg) && piece.seg.motion === 'boomerang')
      indices = Array.from({length: count}, (_, slot) =>
        frameAt(pts, boomerangTime(round3(piece.local), Number(piece.seg.duration), piece.clip.duration, (slot + 0.5) / fps)));
    else if (isHold(piece.seg)) indices = new Array(count).fill(holdFrame(pts, piece.local));
    else indices = pieceFrames(pts, piece.local, piece.rate, fps, count, clip);
    indices.forEach((index, slot) => out.push({j: piece.from + slot, clip, index, at: secondsOf(pts, index), piece}));
  }
  return out;
}

// Stretches of the clips ([{clip, from, to}], clip-local seconds) as the page names them: the first five, "clip 2, 3
// to 5.5 s", and how many more.
export const stretchList = stretches => stretches.slice(0, 5).map(s => `clip ${s.clip + 1}, ${tenths(s.from)} to ${tenths(s.to)} s`).join('; ')
  + (stretches.length > 5 ? `; and ${stretches.length - 5} more` : '');
const tenths = seconds => String(Math.round(seconds * 10) / 10);

// The refusal for the pieces of a cut whose voices are cleaned that the exported cleaned layer does not hold.
export const uncleanedSentence = uncleaned =>
  `${uncleaned.length} ${uncleaned.length === 1 ? 'stretch is' : 'stretches are'} outside the cleaned footage: ${stretchList(uncleaned)}.`;

const MAX_SIDE = 8192;                // the largest picture side the page draws

// What the render reads of the job, its data and the document, checked before anything opens: a job edited or
// damaged on the way is refused naming the field, never a raw error halfway through a render (or a canvas of any
// size). The music's gain curves are checked where the mix reads them.
export function checkRenderInputs(job, data, doc) {
  const refuse = (field, what) => {
    throw new Error(`This job's ${field} is not ${what}. Ask for it to be exported again.`);
  };
  const number = (field, value, lo, hi, whole = false) => {
    if (!(Number.isFinite(value) && value >= lo && value <= hi && (!whole || Number.isInteger(value))))
      refuse(field, `${whole ? 'a whole number' : 'a number'} from ${lo} to ${hi}`);
  };
  const size = (field, value) => {
    if (!Array.isArray(value) || value.length !== 2) refuse(field, 'a width and a height');
    value.forEach(side => number(field, side, 2, MAX_SIDE, true));
  };
  const clips = (job.footage && job.footage.clips) || [], clip = (field, value) => number(field, value, 0, clips.length - 1, true);
  const span = (field, entry) => {
    number(field + '.from', entry.from, 0, Infinity);
    number(field + '.to', entry.to, 0, Infinity);
    if (entry.to <= entry.from) refuse(field, 'a span that ends after it starts');
  };
  size('resolution', doc.metadata.resolution);
  if (doc.metadata.resolution.some(side => side % 2)) refuse('resolution', 'even (the video encoder takes even sides only)');
  number('frame rate', doc.metadata.fps, 1, 240);
  const rules = (job.rules && job.rules.render) || {};
  number('render.video_bps', rules.video_bps, 1, 1e9, true);
  number('render.keyframe_s', rules.keyframe_s, 0.1, 60);
  number('render.audio_rate', rules.audio_rate, 8000, 192000, true);
  number('render.audio_kbps', rules.audio_kbps, 8, 512, true);
  number('render.margin_s', rules.margin_s, 0, 3600);
  // A job exported over the footage size cap ships none (it edits, it does not render here: mezz.js's `noFootage`).
  if (!('mezz' in job.footage)) number('footage.mezz_cap_gb', job.footage.mezz_cap_gb, 0.1, 1e6);
  else if (!Array.isArray(job.footage.mezz)) refuse('footage.mezz', 'a list of footage files');
  (job.footage.mezz || []).forEach((entry, k) => {
    const field = `footage.mezz[${k}]`;
    if (typeof entry.file !== 'string' || !entry.file) refuse(field + '.file', 'a file name');
    clip(field + '.clip', entry.clip);
    span(field, entry);
    size(field + '.size', entry.size);
    const pts = data.pts && data.pts[entry.clip];
    if (!pts || !Array.isArray(pts.ticks) || !pts.ticks.length || !pts.ticks.every((tick, i) => Number.isFinite(tick) && (i === 0 || tick >= pts.ticks[i - 1])))
      refuse(`frame times of clip ${entry.clip + 1}`, 'a rising list of numbers');
    if (!Array.isArray(pts.timebase) || pts.timebase.length !== 2 || !pts.timebase.every(x => Number.isInteger(x) && x > 0))
      refuse(`frame time base of clip ${entry.clip + 1}`, 'two whole numbers above 0');
  });
  const cleaned = job.sound && job.sound.cleaned;
  if (cleaned) {
    if (typeof cleaned.file !== 'string' || !Array.isArray(cleaned.stretches)) refuse('sound.cleaned', 'a cleaned sound file with its stretches');
    cleaned.stretches.forEach((s, k) => {
      const field = `sound.cleaned.stretches[${k}]`;
      clip(field + '.clip', s.clip);
      span(field, s);
      number(field + '.at', s.at, 0, Infinity);
      number(field + '.rate', Number(s.rate), 0.01, 100);
    });
  }
}

const EPS = 1e-3;                     // the exported ranges are the desktop's (millisecond-rounded planning), the page's are exact

// Where the cleaned sound of a piece lies in the shipped cleaned file: the
// piece from clip-local second `a` at `rate`, playing `length` output
// seconds (its whole frames: the desktop cut each stretch to whole frames,
// so it ends where those end, not at the exact range's end). Inside ONE
// stretch of the exported cut with the same clip and speed, or null (the
// piece is then outside the cleaned footage and the editor chooses). The
// slice is already faded and stretched.
export function cleanedSlice(stretches, clip, a, length, rate) {
  const b = a + length * rate;
  const s = stretches.find(t => t.clip === clip && Number(t.rate) === Number(rate) && t.from - EPS <= a && b <= t.to + EPS);
  return s ? {at: s.at + (a - s.from) / rate, length} : null;
}
