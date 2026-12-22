// What a viewer reads, cleaned as the desktop cleans it: em and en dashes
// out (`sep` where one carried a pause: a comma on a title or an on-screen
// text, a space in a caption), terminal punctuation kept with the sentence
// that owns it. Pure: no DOM.
import {isCharBased} from './language.js';

const WORD = '[\\p{L}\\p{N}_]';
// The characters the desktop counts as white space (not JavaScript's \s: that has
// U+FEFF and lacks U+0085 and U+001C to U+001F).
export const SPACE = '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const EDGES = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, 'gu');
export const trimmed = text => text.replace(EDGES, '');
const DASHES = '\\u2014\\u2013\\u2015';
const PUNCTUATION = '.,!?;:\\u2026\\u3002\\u3001\\uff01\\uff1f\\uff1a\\uff1b';
const FULL_WIDTH = '\u3002\u3001\uff01\uff1f\uff1a\uff1b';
const RANGE_DASH = new RegExp(`(?<=\\p{Nd})[${SPACE}]*\\u2013[${SPACE}]*(?=\\p{Nd})`, 'gu');
const DASH_BEFORE_PUNCT = new RegExp(
  `[${SPACE}]*[${DASHES}]+[${SPACE}]*(?=[${PUNCTUATION}\\u201d\\u2019\\u00bb)\\]])`, 'gu');
const DASH_AFTER_PUNCT = new RegExp(
  `(?:(?<=[${PUNCTUATION}])|(?<=[${PUNCTUATION}]["'\\u201d\\u2019\\u00bb)\\]]))[${SPACE}]*[${DASHES}]+[${SPACE}]*`, 'gu');
const ANY_DASH = new RegExp(`[${SPACE}]*[${DASHES}]+[${SPACE}]*`, 'gu');
const QUOTES = [['‘', '’'], ['“', '”'], ["'", "'"], ['"', '"'], ['`', '`'], ['´', '´']];
export const CLOSE_QUOTES = new Set(QUOTES.map(([, close]) => close));

// The writing system of a text's first letter, as the desktop names it: its
// Unicode name's first word, so 'latin', 'cjk' (kana and kanji) or another
// script's name, null with no letter. Only equality is read. Letters whose
// name does not say their script are the exceptions the desktop shares: the
// ordinal indicators (1\u00ba, 2\u00aa), modifier letters and the ideographic marks.
// ponytail: scripts beyond the list below share one name ('other'), and the Kelvin and Angstrom signs, the
// vertical kana repeat marks and archaic hentaigana stay 'latin' or 'cjk'; extend when a cue needs them.
const SCRIPTS = ['Greek', 'Cyrillic', 'Armenian', 'Hebrew', 'Arabic', 'Devanagari', 'Bengali', 'Tamil', 'Thai',
                 'Lao', 'Khmer', 'Myanmar', 'Tibetan', 'Georgian', 'Hangul', 'Ethiopic'];
const NAMED_LETTERS = {'\u00aa': 'feminine', '\u00ba': 'masculine'};
// The letters named "MODIFIER LETTER ...": their name's first word is not a script.
const MODIFIER_LETTERS = new RegExp('[' + [
  [0x2b0, 0x2c1], [0x2c6], [0x2c8, 0x2d1], [0x2e0, 0x2e4], [0x2ec], [0x2ee], [0x10fc], [0x1d2c, 0x1d61], [0x1d78],
  [0x1d9b, 0x1dbf], [0x2c7d], [0xa69c, 0xa69d], [0xa717, 0xa71f], [0xa770], [0xa788], [0xa7f2, 0xa7f4],
  [0xa7f8, 0xa7f9], [0xab5c, 0xab5f], [0xab69], [0x10780, 0x10785], [0x10787, 0x107b0], [0x107b2, 0x107ba],
  [0x1e030, 0x1e050], [0x1e06b, 0x1e06d]].map(([a, b = a]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join('') + ']', 'u');
export function scriptOf(text) {
  const letter = [...text].find(ch => /\p{L}/u.test(ch));
  if (!letter) return null;
  if (NAMED_LETTERS[letter]) return NAMED_LETTERS[letter];
  if (MODIFIER_LETTERS.test(letter)) return 'modifier';
  if (/\p{Script=Latin}/u.test(letter)) return 'latin';
  if (/[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u.test(letter)) return 'cjk';
  return (SCRIPTS.find(name => new RegExp(`\\p{Script=${name}}`, 'u').test(letter)) ?? 'other').toLowerCase();
}


// Kana, kanji, or the punctuation written with them (CJK Symbols and
// Punctuation, Halfwidth and Fullwidth Forms); an emoji is no writing system.
// ponytail: the script test knows the engine's newer Unicode, so a character
// added after the desktop's tables counts as kanji here; refresh the tables if one matters.
const CJK_PUNCTUATION = /[\u3000-\u303f\uff00-\uffef]/u;
export const isCjk = ch => scriptOf(ch) === 'cjk' || CJK_PUNCTUATION.test(ch);

// The marks that open what follows (the desktop's `_OPENING_MARKS`).
export const OPENERS = new Set([...'「『（(［[«“‘¿¡']);

// What goes between text ending `before` and a word `after` (the desktop's
// `word_gap`): nothing between two Japanese or Chinese characters, nor
// between one and a mark after it or an opening mark before it; a space
// between two other words. Beside anything else the text's language decides:
// nothing in a language written without spaces, a space in any other. In an
// unknown one (`locale` null) a digit or an opening mark is taken as
// Japanese, a letter is not.
export function wordGap(before, after, locale) {
  if (!before || !after) return '';
  const left = [...before].pop(), right = [...after][0];
  if (!isCjk(left) && !isCjk(right)) return ' ';
  if (isCjk(left) && isCjk(right)) return '';
  if (OPENERS.has(left) || !(/[\p{L}\p{N}]/u.test(right) || OPENERS.has(right))) return '';
  if (locale) return isCharBased(locale) ? '' : ' ';
  const other = isCjk(left) ? right : left;
  return /\p{Nd}/u.test(other) || OPENERS.has(other) ? '' : ' ';
}
// Spoken words back into text in `locale` (the desktop's `join_words`): `Riot Games`, `Switchを` in Japanese.
export function joinWords(words, locale) {
  let out = '';
  for (const word of words.map(w => trimmed(String(w)))) out += wordGap(out, word, locale) + word;
  return out;
}

// Python's str.strip(chars): every character of `chars` off both ends.
function stripChars(text, chars) {
  if (!chars) return text;
  let a = 0, b = text.length;
  while (a < b && chars.includes(text[a])) a++;
  while (b > a && chars.includes(text[b - 1])) b--;
  return text.slice(a, b);
}

// Em and en dashes out, spacing tidied: a hyphen for an en-dash range
// between numbers, nothing before punctuation, a plain space after it, and
// `sep` elsewhere (a comma pause after Japanese or Chinese text, kana and
// kanji, is the full-width one, with no space; a space pause beside them is
// none, `wordGap`).
function stripDashes(text, sep) {
  if (!text) return text;
  text = text.replace(RANGE_DASH, '-').replace(DASH_BEFORE_PUNCT, '');
  const after = text;
  text = after.replace(DASH_AFTER_PUNCT, (m, at) => FULL_WIDTH.includes(after[at - 1]) ? '' : ' ');
  const comma = trimmed(sep) === ',' ? '、' : '';
  const before = text;
  text = before.replace(ANY_DASH, (m, at) =>
    comma && at && isCjk([...before.slice(0, at)].pop()) ? comma
      : sep === ' ' ? wordGap(before.slice(0, at), before.slice(at + m.length), null) : sep);
  return trimmed(stripChars(stripChars(trimmed(text), trimmed(sep)), comma));
}

// Terminal punctuation stays with the sentence that owns it: 'Zorvel,'
// becomes 'Zorvel',.
function fixLogicalQuotation(text) {
  for (const [open, close] of QUOTES) {
    const pattern = open === "'" && close === "'"
      ? new RegExp(`(?<!${WORD})'((?:[^']|(?<=${WORD})'(?=${WORD}))+?)([.,;:])'(?!${WORD})`, 'gu')
      : new RegExp(`${open}([^${open}${close}]+?)([.,;:])${close}`, 'gu');
    text = text.replace(pattern, (match, inner, terminal, at, whole) => {
      if (/[.,;:!?…]/u.test(inner)) return match;
      const rest = whole.slice(at + match.length), quoted = `${open}${inner}${close}`;
      if (terminal !== '.') return rest.startsWith(terminal) ? quoted : quoted + terminal;
      if (rest.startsWith('.')) return quoted;
      const next = rest.replace(new RegExp(`^[${SPACE}]+`, 'u'), '');
      return quoted + (!next || /^\p{Uppercase}/u.test(next) ? '.' : '');
    });
  }
  return text;
}

export const cleanViewerText = (text, sep = ' ') => fixLogicalQuotation(stripDashes(String(text), sep));
