// The caption cues of a footage video, recomputed from the document after
// every edit by the desktop's cue rules: a clip's words in that clip's own
// output time (a replayed moment is captioned each time it plays), never
// under the narrator's voice, nor in a picture-only clip, a held frame or a
// recap; cues of a few words that never cross a pause, a sentence end or a
// change of writing system, or, for words read from a subtitle track, the
// track's own lines, each whole; the narrator's cues from each
// line's word timings, leaving before a held frame. The footage words are the transcript's,
// fixes applied, then prepared as the desktop prepares them (`captionWords`).
// Pure: no DOM.
import {TimeRemap, isHold, pictureEdge, round3, same} from './remap.js';
import {isCharBased, languageCode, sameLanguage, tokenize} from './language.js';
import {playedLength, voiceOffset} from './placements.js';
import {OPENERS, cleanViewerText, joinWords, scriptOf, trimmed} from './viewertext.js';

const SPOKEN = 'spoken';          // a caption line showing whatever the cue is said in
const PAUSE_S = 1.0;                     // a silence this long ends a cue
const SHORTEST_LINE_S = 0.5;             // less of a subtitle track's line than this is not shown
const CLOSERS = new Set(['"', "'", '`', '´', '’', '”', ')', ']', '}', '»', '」', '』']);
const ENDERS = new Set(['.', '?', '!', ':', ';', '…', '。', '！', '？']);

// The scripts of the languages written without spaces between words (the
// desktop tool's list).
const UNSPACED_SCRIPTS = ['cjk', 'thai', 'lao', 'khmer', 'myanmar', 'tibetan'];
const cleanSubtitleText = text => cleanViewerText(text);
// Text as a transcript's words (the desktop's `transcript_words`): its
// language's words (`tokenize`), a run of kana or kanji inside another
// language cut as Japanese.
export function speechTokens(text, locale) {
  const ja = languageCode(locale) === 'ja';
  return tokenize(text, locale).flatMap(token => !ja && scriptOf(token) === 'cjk' ? tokenize(token, 'ja') : [token])
    .map(trimmed).filter(Boolean);
}

// Whether a word ends a sentence, looking through closing quotes and brackets.
// A "." that is a word of its own ends none: Japanese tokens come that way
// ("E", ".", "T", "."), and a Japanese sentence ends with "。".
export function endsSentence(word) {
  const chars = [...String(word || '').trimEnd()];
  if (chars.join('') === '.') return false;
  while (chars.length && CLOSERS.has(chars[chars.length - 1])) chars.pop();
  return chars.length > 0 && ENDERS.has(chars[chars.length - 1]);
}

// A token with no letter or digit is no word of its own.
const isPunctuation = word => !/[\p{L}\p{N}]/u.test(String(word || ''));
// A punctuation-only token that opens the words after it.
const opensText = word => (chars => chars.length > 0 && chars.every(ch => OPENERS.has(ch)))([...String(word || '').trim()]);
// Whether texts[index] continues the word before it across a ".": Japanese
// tokens split "E.T." and "3.5" at every period.
const insideDottedWord = (texts, index) =>
  String(texts[index - 1]).trim() === '.' && /^[A-Za-z0-9]/.test(String(texts[index]));

// [start, end) index ranges of at most `perChunk` words, closed early after
// a sentence end. A punctuation-only token does not count and stays with the
// words before it, an opening mark goes with the words it opens, and a word
// split at its periods stays whole.
export function chunkWordIndices(texts, perChunk) {
  const step = Math.max(1, Math.trunc(perChunk)), ranges = [], n = texts.length;
  for (let i = 0; i < n;) {
    let end = i;
    for (let counted = 0; end < n && counted < step;) {
      counted += !isPunctuation(texts[end]);
      end++;
      if (endsSentence(texts[end - 1])) break;
    }
    while (end < n && (isPunctuation(texts[end]) && !opensText(texts[end]) || insideDottedWord(texts, end))) end++;
    while (end - 1 > i && opensText(texts[end - 1])) end--;
    ranges.push([i, end]);
    i = end;
  }
  return ranges;
}

// Timed words into cues, never across a pause.
function cuesOf(words, perCue) {
  const phrases = [];
  for (const w of words) {
    const last = phrases[phrases.length - 1];
    if (last && w.start - last[last.length - 1].end < PAUSE_S) last.push(w);
    else phrases.push([w]);
  }
  return phrases.flatMap(phrase =>
    chunkWordIndices(phrase.map(w => w.text), perCue).map(([a, b]) => phrase.slice(a, b)));
}

// A token with no letter or digit (a lone comma) joins the word before it;
// an empty one is gone.
function readable(tokens) {
  const out = [];
  for (const token of tokens) {
    if (out.length && token.text && !token.alnum)
      out[out.length - 1] = {...out[out.length - 1], text: out[out.length - 1].text + token.text};
    else if (token.text) out.push(token);
  }
  return out;
}

// Consecutive words split where the writing system changes; a word with no
// letter belongs to the run it sits in, a run of one joins the one before.
function scriptRuns(words) {
  const runs = [];
  for (const w of words) {
    const script = w.script ?? null, last = runs[runs.length - 1];
    if (last && (script === null || script === last[0])) last[1].push(w);
    else runs.push([script, [w]]);
  }
  const merged = [];
  for (const [script, run] of runs) {
    const last = merged[merged.length - 1];
    if (last && run.length < 2) last[1].push(...run);
    else if (last && (last[0] === script || last[1].length < 2)) merged[merged.length - 1] = [script, [...last[1], ...run]];
    else merged.push([script, run]);
  }
  return merged.map(([, run]) => run);
}

// One cue, its words joined in its speaker's language (`speakerLanguage`);
// shown `whole`, it keeps no word timings.
function chunk(style, words, meta, whole = false) {
  const texts = words.map(w => w.text);
  return {style, start: words[0].start, end: words[words.length - 1].end, until: null, scene_end: null,
          text: joinWords(texts, speakerLanguage(style, texts.join(''), meta)),
          words: whole ? null : words.map(w => ({text: w.text, start: w.start, end: w.end}))};
}

export const playing = doc => (doc.narration || []).filter(u => !u.dropped && u.narrator_path);
const within = (t, spans) => spans.some(([lo, hi]) => lo <= t && t < hi);

// [start, end] output seconds where a line's voice is heard: its played
// length from its window's start, in pieces around its pauses.
export function voiceSpans(unit) {
  const base = Number(unit.window.start);
  const played = playedLength(unit);
  if (!played) return [[base, Number(unit.window.end)]];
  const cuts = [0, ...(unit.pause_points || []).map(([at]) => at), played], spans = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const [a, b] = [cuts[k], cuts[k + 1]];
    if (b > a) spans.push([base + voiceOffset(unit, a), base + voiceOffset(unit, a) + b - a]);
  }
  return spans;
}

// The cues of the footage's own speech. One that runs to its clip's end also has the time the picture changes there
// (`scene_end`, `pictureEdge`): shown still it leaves then, not on the next picture's first frame.
function creatorChunks(doc, words, perCue) {
  if (doc.metadata.footage_speech === 'reactions' || !words.length) return [];
  const remap = new TimeRemap(doc.timeline), narrated = playing(doc).flatMap(voiceSpans), chunks = [];
  doc.timeline.forEach((seg, index) => {
    if (isHold(seg) || seg.picture_only || seg.role === 'recap') return;
    const s0 = Number(seg.source_start), s1 = Number(seg.source_end), rate = Number(seg.rate ?? 1);
    const [base, end] = remap.segmentOutputRange(index), first = chunks.length;
    const timed = readable(words.filter(w => s0 <= w.start && w.start < s1).map(w => ({
      ...w, start: base + (w.start - s0) / rate, end: base + (Math.min(w.end, s1) - s0) / rate})))
      .filter(w => !within(w.start + (w.end - w.start) / 2, narrated));
    // Words of one line of a subtitle track (`captionWords`) are one cue, shown whole; the others are cut as heard words,
    // a cue never holding two voices.
    for (let a = 0, b = 1; a < timed.length; a = b++) {
      const line = timed[a].line ?? null, voice = timed[a].voice ?? null;
      while (b < timed.length && (timed[b].line ?? null) === line && (timed[b].voice ?? null) === voice) b++;
      const said = timed.slice(a, b);
      if (line !== null) {
        if (said[said.length - 1].end - said[0].start >= SHORTEST_LINE_S) chunks.push(chunk('Creator', said, doc.metadata, true));
      }
      else for (const run of scriptRuns(said)) for (const cue of cuesOf(run, perCue)) chunks.push(chunk('Creator', cue, doc.metadata));
    }
    const edge = pictureEdge(end, doc.metadata.fps);
    for (const cue of chunks.slice(first)) if (cue.end > edge) cue.scene_end = edge;
  });
  return chunks;
}

// A narration line's caption fixes (`doc.caption_edits`): what its captions
// read instead of what the take's timings heard. The take stays.
const lineFixes = (doc, id) => ((doc.caption_edits || {}).narration || {})[id] || [];

// A line's word timings as its captions read them: its caption fixes applied
// (`replaceWords`), each word with its cleaned token (the desktop's for a
// word of the take, cleaned here for one a fix wrote).
function lineWords(doc, unit, tokens) {
  const words = unit.word_timestamps.map(w => ({word: w.word, start: w.start, end: w.end}));
  const desktop = new Map(words.map((w, i) => [w, tokens.stamps[i]]));
  return replaceWords(words, lineFixes(doc, unit.id), doc.metadata.main_locale).map(w => ({...w, token: desktop.get(w)
    || (text => ({text, alnum: /[\p{L}\p{N}]/u.test(text)}))(cleanSubtitleText(w.word))}));
}

// A narrator cue (`cue.line`: the line it is said in) made to read `text`
// (typed and checked): {id, fixes} (the line's caption fixes from now on) or
// {refused} (why it cannot be). The fix spans the words the cue shows, in
// take seconds: from its first word to its last (a word starting where the
// cue ends is the next cue's), then the punctuation the cue glued to that
// word. A fix made of the line's last fix (the same words fixed again) only
// changes what that one reads.
export function narratorFix(doc, cue, narrationWords, text) {
  const unit = playing(doc).find(u => u.id === cue.line);
  if (!unit || !(unit.word_timestamps || []).length || !cue.words)
    return {refused: 'This line has no word timings yet (a new take): its captions can be fixed after Produce.'};
  const words = lineWords(doc, unit, narrationWords[unit.id]), atempo = Number(unit.atempo || 1);
  const at = w => Number(unit.window.start) + voiceOffset(unit, w.start / atempo);
  const first = words.findIndex(w => w.token.text && at(w) >= cue.start - 1e-6);
  if (first < 0) return {refused: 'No words of the line under this caption.'};
  const lastStart = cue.words[cue.words.length - 1].start;
  let last = first;
  while (last + 1 < words.length && at(words[last + 1]) <= lastStart + 1e-6) last++;
  while (last + 1 < words.length && !words[last + 1].token.alnum) last++;
  const span = words.slice(first, last + 1), old = joinWords(span.map(w => w.word), doc.metadata.main_locale);
  const fix = {start: span[0].start, end: span[span.length - 1].end, old, new: text};
  if (replaceWords(words, [fix], doc.metadata.main_locale).every((w, i, all) => all.length === words.length && w === words[i]))
    return {refused: 'These words sit too close to the ones around them to be fixed alone.'};
  const fixes = lineFixes(doc, unit.id), prior = fixes[fixes.length - 1];
  const again = prior && Math.abs(prior.start - fix.start) < 0.05 && Math.abs(prior.end - fix.end) < 0.05 && sameWords(prior.new, old);
  return {id: unit.id, fixes: again ? [...fixes.slice(0, -1), {...prior, new: text}] : [...fixes, fix]};
}

function narratorChunks(doc, narrationWords, perCue) {
  const chunks = [];
  for (const unit of playing(doc)) {
    const atempo = Number(unit.atempo || 1), base = Number(unit.window.start);
    const tokens = narrationWords[unit.id], stamps = unit.word_timestamps;
    if (stamps && stamps.length && (!tokens || tokens.stamps.length !== stamps.length))
      throw new Error(`narration line ${unit.id}: its words were not prepared`);
    if (stamps && stamps.length) {
      const timed = readable(lineWords(doc, unit, tokens).map(w => {
        const start = base + voiceOffset(unit, w.start / atempo);
        return {...w.token, start, end: start + (w.end - w.start) / atempo};
      }));
      for (const words of cuesOf(timed, perCue)) {
        const cue = {...chunk('Narrator', words, doc.metadata), line: unit.id};
        const held = (unit.pause_points || []).map(([at]) => base + at).filter(t => t >= cue.end - 1e-6);
        if (held.length) cue.until = Math.min(...held);
        chunks.push(cue);
      }
      continue;
    }
    // No word timings: the whole line over its played length, split evenly.
    // The words are the line's own text as it is now (a line the editor reworded has none of its old timings).
    const played = playedLength(unit);
    const textWords = speechTokens(cleanSubtitleText(unit.text || ''), doc.metadata.main_locale);
    if (!played || !textWords.length) continue;
    const groups = [];
    for (let i = 0; i < textWords.length; i += perCue) groups.push(joinWords(textWords.slice(i, i + perCue), doc.metadata.main_locale));
    const per = played / groups.length;
    groups.forEach((text, i) => chunks.push({...chunk('Narrator', [{text, start: base + i * per, end: base + (i + 1) * per}], doc.metadata, true),
                                             line: unit.id}));
  }
  return chunks;
}

// Every cue the document needs, output seconds, in start order: the cues
// the desktop burns (`words_per_cue` of the project's caption look).
export function subtitleChunks(doc, footageWords, narrationWords) {
  const perCue = doc.metadata.style.captions.words_per_cue;
  return [...creatorChunks(doc, footageWords, perCue), ...narratorChunks(doc, narrationWords, perCue)]
    .sort((a, b) => a.start - b.start);
}

// The desktop's translation cache key of a cue text.
export async function translationKey(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

// The language of a cue of `style` reading `text` (the desktop's
// `speaker_language`): its speaker's (the narrator's, or the footage's), or
// "" (no line claims it) when the cue is written in another script: Japanese
// answered mid-English must not show on the English line. A Japanese cue may
// hold more Latin letters than kana; any other language's is foreign once
// half its letters are of an unspaced script. Also a cue's language when
// nothing is cached.
export function speakerLanguage(style, text, meta) {
  const spoken = (style === 'Narrator' ? meta.main_locale : meta.source_locale) || '';
  const letters = text.match(/\p{L}/gu) ?? [];
  const unspaced = letters.filter(letter => UNSPACED_SCRIPTS.includes(scriptOf(letter))).length;
  const own = isCharBased(spoken) ? unspaced > 0 : 2 * unspaced < letters.length;
  return own || !letters.length ? spoken : '';
}

// The rows of one cue, top first: the cue's own words on the line of its
// language (it word-pops), a cached translation elsewhere. `entry` undefined
// means no translation is cached: the speaker's line shows the words and
// the other lines wait for Produce (`pending`).
function rowsOf(cue, entry, lines, meta) {
  if (entry === undefined) {
    const spoken = speakerLanguage(cue.style, cue.text, meta);
    return lines.map((language, position) => language === SPOKEN || sameLanguage(spoken, language)
      ? {position, text: cue.text, original: true}
      : {position, text: null, original: false, pending: true});
  }
  const rows = [];
  lines.forEach((language, position) => {
    if (language === SPOKEN || (entry && sameLanguage(language, entry.language)))
      rows.push({position, text: cue.text, original: true});
    else if (entry && entry[language]) rows.push({position, text: entry[language], original: false});
  });
  return rows;
}

// The cues with their rows, looked up in the translation cache
// (`translations`, the desktop's dict by `translationKey`). A cue whose
// entry lacks any of `languages` (the project's caption languages: the
// burned lines and the .srt ones, the desktop's own test) is `untranslated`:
// Produce translates the list again. With none to translate into, the entry
// may still hold what is heard under the cue.
// `fixes` (the document's `caption_edits.translations`: cue text -> language
// -> line) stand in for a cached line, only one the entry has (the desktop's
// `edited_texts`).
export async function attachRows(chunks, translations, meta, languages, fixes = {}) {
  const lines = meta.subtitle_lines;
  const keys = await Promise.all(chunks.map(cue => translationKey(cue.text)));
  return chunks.map((cue, i) => {
    const cached = translations[keys[i]] ?? null;
    const known = languages.every(language => typeof cached?.[language] === 'string');
    const entry = cached && {...cached, ...Object.fromEntries(Object.entries(fixes[cue.text] || {}).filter(([language]) => language in cached))};
    return {...cue, untranslated: !known, rows: rowsOf(cue, known ? entry : undefined, lines, meta)};
  });
}

// The footage words a cue shows (collection seconds), as the desktop finds
// the words a caption fix replaces.
export function cueSourceWords(remap, cue, words) {
  const lo = remap.outputToSource(cue.start + 0.01);
  const hi = remap.outputToSource(Math.max(cue.start + 0.01, cue.end - 0.01));
  return words.filter(w => lo - 0.05 <= w.start && w.end <= hi + 0.05);
}

const bare = text => String(text).toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, '');

// Whether two texts read the same words, case, punctuation and spaces aside
// (the desktop's comparison of a fix's words with the transcript's).
export const sameWords = (a, b) => bare(a) === bare(b);

// `words` ([{word, start, end}]) with each fix applied, in order, as the
// desktop applies them: the words a fix spans, while they still read its
// `old`, become its `new` text's words (`speechTokens`, in `locale`)
// sharing their time by length. A word no fix touched is the same object.
export function replaceWords(words, fixes, locale) {
  for (const fix of fixes) {
    const inside = [];
    words.forEach((w, i) => {
      if (w.start != null && fix.start - 0.05 <= w.start && (w.end || w.start) <= fix.end + 0.05) inside.push(i);
    });
    if (!inside.length || !sameWords(inside.map(i => words[i].word).join(''), fix.old)) continue;
    const first = inside[0], last = inside[inside.length - 1];
    const start = words[first].start, end = words[last].end || words[last].start;
    const tokens = speechTokens(fix.new, locale), length = token => [...token].length;
    const total = tokens.reduce((sum, token) => sum + length(token), 0), fresh = [];
    let at = start;
    for (const word of tokens) {
      const after = at + (end - start) * length(word) / total;
      fresh.push({...words[first], word, start: round3(at), end: round3(after)});
      at = after;
    }
    words = [...words.slice(0, first), ...fresh, ...words.slice(last + 1)];
  }
  return words;
}

// The caption fixes made so far applied to the transcript (before the asides
// and empty tokens go). Returns the transcript with its new words.
export const applyFixes = (transcript, fixes) => ({...transcript, words: replaceWords(transcript.words, fixes, transcript.language)});

// The words the captions are cut from: the conversation (words said inside
// an aside left out), each token cleaned as a subtitle reads it (a token
// that cleans to nothing is gone), with its writing system and whether it
// has a letter or a digit. Collection seconds. A word read from a subtitle
// track keeps the line of the track it is in (`line`, that line's start), a
// heard one the voice it was heard in (`voice`, where two or more were told apart).
export function captionWords(transcript) {
  const asides = transcript.asides || [];
  const out = [];
  for (const w of transcript.words) {
    const mid = w.start == null ? null : (w.start + (w.end || w.start)) / 2;
    if (mid !== null && asides.some(a => a.start <= mid && mid < a.end)) continue;
    const text = cleanSubtitleText(w.word);
    if (w.start == null || !text) continue;
    out.push({text, start: w.start, end: w.end, script: scriptOf(text), alnum: /[\p{L}\p{N}]/u.test(text),
              line: w.line ?? null, voice: w.voice ?? null});
  }
  return out;
}

// The cues as the return carries them (the desktop checks them against its own; a render's record hashes them).
export const returnCues = cues => cues.map(cue => ({start: round3(cue.start), end: round3(cue.end), text: cue.text}));

// Whether the page's cues are the exported ones (the desktop's): the same
// texts, starts and ends within 5 ms, the same rows (a `pending` one is not
// in the export: the desktop burned nothing there).
export function sameCues(exported, cues) {
  return exported.length === cues.length && exported.every((cue, i) => {
    const ours = cues[i];
    return cue.text === ours.text && Math.abs(cue.start - ours.start) < 0.005 && Math.abs(cue.end - ours.end) < 0.005
      && same(cue.rows, ours.rows.filter(row => !row.pending).map(({position, text, original}) => ({position, text, original})));
  });
}
