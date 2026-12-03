// OPFS holds the job's files (gigabytes of proxy stay out of memory and
// survive a reload); IndexedDB holds the small session record that says
// which job to offer on reopen. Both are this origin's own, swept after
// MAX_AGE_DAYS like the dubbing station's cache.
const DB = 'editing-station', SESSION = 'session', MAX_AGE_DAYS = 30;
const MAX_AGE_MS = MAX_AGE_DAYS * 24 * 3600 * 1000;
let dbPromise = null;

function openDb() {
  return dbPromise || (dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(SESSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}
function idb(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function sessionStore(mode = 'readonly') {
  return (await openDb()).transaction(SESSION, mode).objectStore(SESSION);
}

// Committed at once, not when the page next idles: a save made as the page
// goes (closing, reloading) lands before the page is gone.
export async function saveSession(record) {
  const store = await sessionStore('readwrite'), request = store.put({...record, savedAt: Date.now()}, 'current');
  store.transaction.commit();
  await idb(request);
}
export async function loadSession() {
  return (await idb((await sessionStore()).get('current'))) || null;
}
export async function clearSession() {
  await idb((await sessionStore('readwrite')).delete('current'));
}

async function jobsRoot() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('jobs', {create: true});
}
export async function openJobDir(jobId, create = true) {
  return (await jobsRoot()).getDirectoryHandle(jobId, {create});
}
export async function removeJobDir(jobId) {
  await (await jobsRoot()).removeEntry(jobId, {recursive: true}).catch(() => {});
}
// One job lives here: every job folder but the session's goes, and a
// session left for MAX_AGE_DAYS is forgotten with its files.
export async function sweep() {
  let session = await loadSession();
  if (session && Date.now() - session.savedAt > MAX_AGE_MS) {
    await clearSession();
    session = null;
  }
  const names = [];
  for await (const name of (await jobsRoot()).keys()) names.push(name);
  for (const name of names) if (!session || name !== session.jobId) await removeJobDir(name);
}

async function descend(dir, path, create) {
  const parts = path.split('/');
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, {create});
  return [dir, parts[parts.length - 1]];
}
// A writable stream onto the file at `path` (made, with its folders): what a render streams its MP4 into.
export async function openWriter(dir, path) {
  const [folder, name] = await descend(dir, path, true);
  return (await folder.getFileHandle(name, {create: true})).createWritable();
}
// `source` is a zip entry (getData onto the file's stream) or a Blob.
export async function writeFile(dir, path, source) {
  const writable = await openWriter(dir, path);
  if (source instanceof Blob) { await writable.write(source); await writable.close(); }
  else await source.getData(writable);
}
// The file at `path` removed: one that is not there is no error, any other failure is.
export async function removeFile(dir, path) {
  try {
    const [folder, name] = await descend(dir, path, false);
    await folder.removeEntry(name);
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
}
export async function readFile(dir, path) {
  const [folder, name] = await descend(dir, path, false);
  return (await folder.getFileHandle(name)).getFile();
}
export async function readJson(dir, path) {
  return JSON.parse(await (await readFile(dir, path)).text());
}
