// Job zips in, return zips out (formats: editing-job/14, editing-return/4).
import {openJobDir, readFile, removeJobDir, writeFile} from './store.js';
import {sha256Hex, usedUploads} from './uploads.js';
import {FINAL_FILE} from './render.js';

const JOB_FORMAT = 'editing-job/14', RETURN_FORMAT = 'editing-return/4';
const zip = globalThis.zip;

const version = format => parseInt(String(format).split('/')[1], 10);

export function checkFormat(job) {
  const got = job && job.format;
  if (typeof got === 'string' && got.startsWith('editing-job/') && got !== JOB_FORMAT)
    throw new Error(version(got) < version(JOB_FORMAT)
      ? 'This job (' + got + ') was exported by an older version of the desktop tool. Ask for it to be exported again.'
      : 'This job (' + got + ') needs a newer version of this page. Ask for the updated site link.');
  if (got !== JOB_FORMAT) throw new Error('That file is not an editing job (expected "' + JOB_FORMAT + '").');
  // What the panels read of the job's rules is there before anything opens.
  if (!Array.isArray((job.rules || {}).picture_positions))
    throw new Error('This job does not name the corners its pictures may take. Ask for it to be exported again.');
  const isMap = value => !!value && typeof value === 'object' && !Array.isArray(value);
  if (!isMap(job.looks) || !isMap(job.doc && job.doc.metadata && job.doc.metadata.style && job.doc.metadata.style.grades))
    throw new Error('This job does not carry its looks (the colour presets). Ask for it to be exported again.');
}

// Every member lands in OPFS under its own path; assets are checked against
// the shas the desktop wrote. Progress is (done bytes, total bytes).
// `accept(job)` decides, before anything is copied, whether the job opens:
// null when it does not.
export async function openJob(file, onProgress, accept) {
  const reader = new zip.ZipReader(new zip.BlobReader(file));
  let jobId = null;
  try {
    const entries = await reader.getEntries();
    const byName = new Map(entries.map(entry => [entry.filename, entry]));
    const jobEntry = byName.get('job.json');
    if (!jobEntry) throw new Error('That zip has no job.json: it is not an editing job.');
    const job = JSON.parse(await jobEntry.getData(new zip.TextWriter()));
    checkFormat(job);
    if (!(await accept(job))) return null;
    const dir = await openJobDir(job.job_id);
    jobId = job.job_id;
    const total = entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0);
    let done = 0;
    for (const entry of entries) {
      if (entry.directory) continue;
      await writeFile(dir, entry.filename, entry);
      done += entry.uncompressedSize;
      onProgress && onProgress(done, total);
    }
    for (const [path, meta] of Object.entries(job.assets || {})) {
      const sha = await sha256Hex(await (await readFile(dir, meta.file)).arrayBuffer());
      if (sha !== meta.sha256) throw new Error('"' + path + '" arrived damaged (checksum mismatch). Download the zip again.');
    }
    return {job, dir};
  } catch (error) {
    // A half-copied job has no session pointing at it: drop it.
    if (jobId) await removeJobDir(jobId);
    throw error;
  } finally {
    await reader.close();
  }
}

// The return: the document as edited, the caption fixes in the order made,
// the cues this page showed (the desktop checks them against its own) and
// the uploads the document uses (`uploads`: a Map of name to {sha256, role, ...what the page measured of it},
// their files read back from the job's folder `dir` into `assets/<name>`). `rendered`: the final of this very
// document ({sha256, settings}, its file read from `dir`) or null; the caller has checked it is of `doc`. With a
// `writable` the zip streams into it (the final can be gigabytes) and the writable is closed; without one the zip
// is returned as a Blob, which is for a return without a final.
export async function writeReturn(job, dir, doc, fixes, cues, notes, uploads, rendered, writable) {
  if (rendered && !writable) throw new Error('A return with the rendered video is written to a file, never held in memory.');
  try {
    const writer = new zip.ZipWriter(writable || new zip.BlobWriter('application/zip'), {level: 0});
    const carried = usedUploads(doc, uploads);
    for (const [name] of carried) await writer.add('assets/' + name, new zip.BlobReader(await readFile(dir, 'uploads/' + name)));
    if (rendered) await writer.add(FINAL_FILE, new zip.BlobReader(await readFile(dir, FINAL_FILE)));
    await writer.add('return.json', new zip.TextReader(JSON.stringify({
      format: RETURN_FORMAT, job_id: job.job_id, exported_at: new Date().toISOString(),
      doc, caption_fixes: fixes, cues, new_assets: Object.fromEntries(carried.map(([name, {sha256, role}]) => [name, {sha256, role}])),
      rendered: rendered ? {file: FINAL_FILE, sha256: rendered.sha256, settings: rendered.settings} : null, notes: notes || ''}, null, 1)));
    return await writer.close();
  } catch (error) {
    if (writable) await writable.abort().catch(() => {});        // no half zip stays where the editor chose
    throw error;
  }
}

// The return to the editor's disk: streamed to the file they choose. A browser that cannot ask where (it cannot render
// either, so there is no final to carry) gets the zip in its downloads folder. A cancelled choice throws an AbortError.
export async function saveReturn(name, ...parts) {
  if (window.showSaveFilePicker) {
    const handle = await window.showSaveFilePicker({suggestedName: name,
      types: [{description: 'Editing station return', accept: {'application/zip': ['.zip']}}]});
    await writeReturn(...parts, await handle.createWritable());
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await writeReturn(...parts));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}
