// A language's words as the desktop counts them (its language module,
// ported): a locale's bare code, whether the language is written without
// spaces, its words, how they join back, and the Japanese line rules
// (kinsoku) a wrapped line keeps. Pure: no DOM.
import {SPACE} from './viewertext.js';

// A language NAME's bare code (the desktop's `_LANGUAGE_CODES`: its named languages and those written without spaces).
const LANGUAGE_CODES = {arabic: 'ar', german: 'de', english: 'en', spanish: 'es', french: 'fr', hindi: 'hi',
                        indonesian: 'id', italian: 'it', japanese: 'ja', korean: 'ko', dutch: 'nl', polish: 'pl',
                        portuguese: 'pt', russian: 'ru', turkish: 'tr', vietnamese: 'vi', chinese: 'zh',
                        thai: 'th', lao: 'lo', khmer: 'km', burmese: 'my', tibetan: 'bo', dzongkha: 'dz'};
// The languages written without spaces between words (the desktop's one list).
const UNSPACED = ['ja', 'zh', 'th', 'lo', 'km', 'my', 'bo', 'dz'];

// A locale's or a language name's bare code (`language_code`): `pt-BR`, `Portuguese` and
// `Portuguese (Brazil)` are `pt`.
export const languageCode = locale =>
  (code => LANGUAGE_CODES[code] ?? code.split(/[-_]/)[0])(String(locale || '').trim().toLowerCase().split(' (')[0]);
// `a` and `b` name the same language, however spelled (`same_language`).
export const sameLanguage = (a, b) => !!(a && b) && languageCode(a) === languageCode(b);
// A language written without spaces between words (`is_char_based`).
export const isCharBased = locale => UNSPACED.includes(languageCode(locale));

// Japanese words as the desktop cuts them (pykakasi): the job's `data/words.json`, by the very text cut.
let desktopWords = {};
export const useDesktopWords = words => { desktopWords = words; };

// Japanese and Chinese words by the browser's dictionary, for a text the job does not carry.
// ponytail: the dictionary cuts other words than the desktop's, so a Japanese text typed or reworded here, until
// the next Produce ships the desktop's words of it, may break its lines or pop at another word, and a caption fix
// typed here may pop and end its cues elsewhere (its text is the same).
const DICTIONARY_WORDS = new Intl.Segmenter('ja', {granularity: 'word'});
const dictionaryWords = text => [...DICTIONARY_WORDS.segment(text)].map(part => part.segment);

// Text of one language as its words (`tokenize`): Japanese as the desktop cut it
// when the job carries the text, else by the dictionary, the words tiling the text
// (white space stays with the word before it), any other language at its white space.
export function tokenize(text, locale) {
  text = String(text || '');
  if (languageCode(locale) !== 'ja') return text.match(new RegExp(`[^${SPACE}]+`, 'gu')) || [];
  if (Object.hasOwn(desktopWords, text)) return [...desktopWords[text]];
  const blank = new RegExp(`^[${SPACE}]+$`, 'u'), out = [];
  for (const segment of dictionaryWords(text)) {
    if (out.length && blank.test(segment)) out[out.length - 1] += segment;
    else if (out.length === 1 && blank.test(out[0])) out[0] += segment;
    else out.push(segment);
  }
  return out;
}

// What joins one language's words back (`join_tokens`): nothing in Japanese, a space elsewhere.
export const joiner = locale => languageCode(locale) === 'ja' ? '' : ' ';

// Japanese kinsoku shori (the desktop's lists): what never opens a line, what never closes one.
export const NEVER_STARTS_A_LINE = new Set([...'、。，．）］｝」』】〉》〕!?！？：；ー…‥']);
export const NEVER_ENDS_A_LINE = new Set([...'（［｛「『【〈《〔']);
const edgeChar = (token, last) => (chars => last ? chars[chars.length - 1] : chars[0])([...token.trim()]);

// Wrapped Japanese lines ([[token]]) made to keep the line rules: a closer at a line's
// start is pulled up while the line above still fits (`measure` of the joined line within `maxWidth`),
// else the word before the break goes down (and nothing is pulled up at that break again: "？！" went down and
// back up for ever); an opener at a line's end goes down.
export function applyKinsoku(lines, measure, maxWidth) {
  for (let i = 0; i < lines.length - 1; i++) {
    let pushed = false;
    while (lines[i + 1].length > 1 && NEVER_STARTS_A_LINE.has(edgeChar(lines[i + 1][0], false))) {
      if (!pushed && measure([...lines[i], lines[i + 1][0]].join('').trim()) <= maxWidth) {
        lines[i].push(lines[i + 1].shift());
      } else if (lines[i].length > 1) {
        lines[i + 1].unshift(lines[i].pop());
        pushed = true;
      } else break;
    }
    while (lines[i].length > 1 && NEVER_ENDS_A_LINE.has(edgeChar(lines[i][lines[i].length - 1], true)))
      lines[i + 1].unshift(lines[i].pop());
  }
  return lines.filter(line => line.length);
}
