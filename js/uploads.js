// Pictures and sounds the editor adds to the edit, named by their bytes: the
// first 12 hex of their SHA-256, so a file and its name never part (the
// desktop checks one against the other). Pure: no DOM (crypto.subtle is the
// platform's, in node too).
import {wavProblem} from './sfxplan.js';

const EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];
export const SOUND_EXTENSIONS = ['wav', 'mp3', 'm4a', 'ogg', 'flac'];

export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function nameBy(noun, extensions, bytes, ext) {
  ext = String(ext).toLowerCase();
  if (!extensions.includes(ext)) throw new Error(`A ${noun} is a .${extensions.join(', .')} file, not .${ext}.`);
  return `upload_${(await sha256Hex(bytes)).slice(0, 12)}.${ext}`;
}
export const extensionOf = name => name.split('.').pop().toLowerCase();
export const uploadName = (bytes, ext) => nameBy('picture', EXTENSIONS, bytes, ext);
export const soundName = (bytes, ext) => nameBy('sound', SOUND_EXTENSIONS, bytes, ext);

// Whether the desktop draws the picture as transparent (borderless): it
// reads that from the file's own kind, as its picture library opens it: a
// PNG whose colour type carries alpha (4: grey and alpha, 6: colour and
// alpha), a WebP that says it has alpha. A JPEG never has.
export function hasAlpha(bytes, ext) {
  const b = new Uint8Array(bytes), ascii = (from, to) => String.fromCharCode(...b.slice(from, to));
  if (ext === 'png') return b[25] === 4 || b[25] === 6;
  if (ext === 'webp' && ascii(12, 16) === 'VP8X') return (b[20] & 0x10) !== 0;
  if (ext === 'webp' && ascii(12, 16) === 'VP8L') return ((b[24] >> 4) & 1) === 1;
  return false;
}

// The uploads (a Map of name to {sha256, role}) the document's pictures and
// cutaways use: what the return carries and a resumed session decodes again.
export function usedUploads(doc, uploads) {
  const used = new Set([...(doc.overlays || []), ...(doc.broll || []), ...(doc.music || [])].map(item => item.path)
    .concat((doc.sfx || []).map(item => item.file)));
  return [...uploads].filter(([name]) => used.has(name));
}

const ROLE_NOUN = {picture: 'a picture', sound: 'a sound', music: 'music'};

// Why a file already kept under another role cannot be used as `role` too, or null: the desktop reads one role
// per file, so while the first use stands the second is refused (a file no longer used anywhere may change role).
export function roleProblem(doc, uploads, name, role) {
  const kept = uploads.get(name);
  if (!kept || kept.role === role || !usedUploads(doc, uploads).some(([used]) => used === name)) return null;
  return `This file is already used here as ${ROLE_NOUN[kept.role]}: one file cannot be both ${ROLE_NOUN[kept.role]} and ${ROLE_NOUN[role]}, so use a copy of it.`;
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;       // the desktop refuses a bigger picture
export const MAX_UPLOAD_SOUND_SECONDS = 3600;            // the longest sound the desktop takes
export const MAX_UPLOAD_PIXELS = 50_000_000;             // ...and one with more pixels (a small file can decode to hundreds of MB)

// Why a decoded picture of `width` x `height` is too big for the desktop, or null.
export const pixelProblem = (width, height) => width * height > MAX_UPLOAD_PIXELS
  ? `A picture may have at most ${MAX_UPLOAD_PIXELS / 1e6} million pixels (this one has ${Math.round(width * height / 1e6)} million).` : null;

const MAGIC = {png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], jpg: [0xff, 0xd8, 0xff], jpeg: [0xff, 0xd8, 0xff]};

// A PNG is animated when an animation chunk comes before its pixels.
function animatedPng(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = 8; at + 8 <= b.length; at += 12 + view.getUint32(at)) {
    const type = String.fromCharCode(...b.slice(at + 4, at + 8));
    if (type === 'acTL') return true;
    if (type === 'IDAT') return false;
  }
  return false;
}

// Why the desktop would refuse this picture, said before it travels: too
// heavy, bytes that are not the extension's kind (its first bytes), or
// animated (only stills are drawn). Null when it would take it.
export function pictureProblem(bytes, ext) {
  const b = new Uint8Array(bytes), ascii = (from, to) => String.fromCharCode(...b.slice(from, to));
  if (b.length > MAX_UPLOAD_BYTES)
    return `A picture may weigh at most ${MAX_UPLOAD_BYTES / 2 ** 20} MB (this one is ${(b.length / 2 ** 20).toFixed(1)} MB).`;
  const kind = ext === 'webp' ? ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP' : (MAGIC[ext] || []).every((v, i) => b[i] === v);
  if (!kind) return `That file is not really a .${ext} picture.`;
  const animated = ext === 'png' ? animatedPng(b) : ext === 'webp' && ascii(12, 16) === 'VP8X' && (b[20] & 0x02) !== 0;
  return animated ? 'An animated picture is not drawn: choose a still one.' : null;
}

// Why a decoded sound that plays `seconds` is too long for the desktop, or null.
export const soundSecondsProblem = seconds => seconds > MAX_UPLOAD_SOUND_SECONDS
  ? `A sound may play at most ${MAX_UPLOAD_SOUND_SECONDS / 60} minutes (this one plays ${Math.round(seconds / 60)} minutes).` : null;

// Whether `b` starts the way a sound file of `ext` does (the desktop reads the same first bytes).
const SOUND_START = {
  wav: b => at(b, 0, 'RIFF') && at(b, 8, 'WAVE'), mp3: b => at(b, 0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  m4a: b => at(b, 4, 'ftyp'), ogg: b => at(b, 0, 'OggS'), flac: b => at(b, 0, 'fLaC')};
const at = (b, from, text) => [...text].every((c, i) => b[from + i] === c.charCodeAt(0));

// Why the desktop would refuse this sound before it plays at all, said before it travels: too heavy, bytes that
// are not the extension's kind, a WAV that is not 16-bit PCM. Null when it would take it (its length is known
// only once decoded: `soundSecondsProblem`).
export function soundFileProblem(bytes, ext) {
  const b = new Uint8Array(bytes);
  if (b.length > MAX_UPLOAD_BYTES)
    return `A sound may weigh at most ${MAX_UPLOAD_BYTES / 2 ** 20} MB (this one is ${(b.length / 2 ** 20).toFixed(1)} MB).`;
  if (!SOUND_START[ext](b)) return `That file is not really a .${ext} sound.`;
  return ext === 'wav' ? wavProblem(b) : null;
}
