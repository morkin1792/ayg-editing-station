// The ids the page gives new items. The desktop's import matches the
// returned items to the exported ones by id, so a new item never takes an
// id the exported document had, nor one the document has now (a section
// re-planned after a trim took the exported `m1` and the import read it as
// that section changed). The exported document's ids are remembered once,
// when its job opens. Pure: no DOM.
const FAMILIES = ['timeline', 'narration', 'silences', 'overlays', 'broll', 'music', 'sfx', 'directives'];
let exported = new Set();

// The stored sound windows (`audio.envelope`, `audio.ride`) hold ids too.
const families = doc => [...FAMILIES.map(family => doc[family]), doc.audio && doc.audio.envelope, doc.audio && doc.audio.ride];
const own = doc => families(doc).flatMap(items => (items || []).map(item => item && item.id))
  .filter(id => typeof id === 'string');

// Remember the ids of the job's exported document (call when a job opens).
export function rememberExported(doc) { exported = new Set(own(doc)); }

// Every id `doc` has now, with the exported document's.
export const takenIds = doc => new Set([...own(doc), ...exported]);

// `${prefix}${n}` for the first n from `from` that `taken` lacks; it joins `taken`.
export function freshId(taken, prefix, from = 0) {
  let n = from;
  while (taken.has(`${prefix}${n}`)) n++;
  taken.add(`${prefix}${n}`);
  return `${prefix}${n}`;
}
