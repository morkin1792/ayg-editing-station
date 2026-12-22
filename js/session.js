// The session: a job opened from its zip or resumed from this browser, the
// edit saved in this browser as it changes, and the page closed without
// losing it. `init(app)` wires it to the page; `app` is the page's state
// and what opening a job calls on it.
import {clearSession, loadSession, openJobDir, readJson, removeJobDir, saveSession, sweep} from './store.js';
import {checkFormat, openJob} from './zipio.js';
import {checkRenderInputs} from './finalplan.js';
import {useDesktopWords} from './language.js';
import {rememberExported} from './ids.js';
import {same} from './remap.js';
import {$} from './dom.js';

let app = null;

function fmtBytes(n) { return n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : (n / 1e6).toFixed(0) + ' MB'; }

// ---- open, resume ---
// Why the last open failed (the load line's sentence), null while none did: a script driving the page reads it.
let failure = null;
export const openError = () => failure;
function openFailed(message) {
  failure = message;
  app.say(message, true);
}

// The workspace shows once everything in it has loaded; only then does the
// job become the saved session (and the job opened before it go), so a
// failed open costs nothing that was saved.
async function enterJob(job, dir, saved) {
  const {state} = app;
  rememberExported(job.doc);
  const data = {}, doc = saved && saved.doc ? saved.doc : structuredClone(job.doc);
  for (const [name, path] of Object.entries(job.data)) data[name] = await readJson(dir, path);
  checkRenderInputs(job, data, doc);
  useDesktopWords(data.words);
  Object.assign(state, {job, dir, data, doc,
                        fixes: saved && saved.fixes ? saved.fixes : [], uploads: saved && saved.uploads ? saved.uploads : new Map(),
                        rendered: saved && saved.rendered ? saved.rendered : null, selection: null, range: null, orphans: [], rendering: false});
  app.history.clear();
  app.clearThumbnails();
  try {
    await app.openWorkspace();
  } catch (error) {
    app.teardown();
    throw error;
  }
  if (await save()) await sweep();
  $('title').textContent = job.project.label;
  $('load').hidden = true;
  $('work').hidden = false;
  $('exportBtn').hidden = $('renderBtn').hidden = $('closeBtn').hidden = false;
  app.markOpened();
  app.checkCues();
}

// A zip of the saved session's job resumes its saved edit; another job
// replaces a saved edit only when the editor says so.
async function openZip() {
  const file = $('jobFile').files[0];
  if (!file) return;
  $('jobFile').disabled = true;
  let saved = null, job = null;
  const resumes = job => !!saved && saved.jobId === job.job_id;
  failure = null;
  try {
    saved = await loadSession();
    app.say('Reading the zip…');
    const result = await openJob(file, (done, total) => app.say('Copying ' + fmtBytes(done) + ' of ' + fmtBytes(total) + '…'),
      next => resumes(next) || !(saved && saved.edited)
        || confirm(`Opening this job discards your edit of ${saved.label}. Open it anyway?`));
    if (!result) return app.say(`Not opened: your edit of ${saved.label} is kept.`);
    job = result.job;
    app.say('');
    await enterJob(job, result.dir, resumes(job) ? saved : null);
    if (resumes(job) && saved.edited) app.say(`Your saved edit of ${saved.label} is back.`);
  } catch (error) {
    if (job && !resumes(job)) await removeJobDir(job.job_id);    // the saved session's files stay
    openFailed(error.message);
  } finally {
    $('jobFile').disabled = false;
    $('jobFile').value = '';
  }
}

// The saved record carries the edited document, the fixes, the uploads (their files are in the job's folder) and
// the render's record ({docHash, sha256, settings}: the file is in the job's folder, the document it drew is known by its hash). A session an
// older page saved holds a job this page cannot edit: its format is checked
// as an opened zip's is, and a refused one is cleared.
async function offerResume() {
  await sweep();
  const saved = await loadSession();
  if (!saved) return;
  $('resume').hidden = false;
  $('resumeLabel').textContent = saved.label;
  const forget = async () => {
    await removeJobDir(saved.jobId);
    await clearSession();
    $('resume').hidden = true;
  };
  $('resumeBtn').onclick = async () => {
    let dir, job;
    failure = null;
    try {
      dir = await openJobDir(saved.jobId, false);
      job = await readJson(dir, 'job.json');
      checkFormat(job);
    } catch (error) {
      if (error.name === 'NotFoundError')
        return openFailed('The saved files are gone from this browser: open the job zip again and your edit comes back with it.');
      openFailed(error.message + ' The saved session is cleared.');
      return forget();
    }
    try {
      await enterJob(job, dir, saved);
    } catch (error) {
      openFailed(error.message);
    }
  };
  $('forgetBtn').onclick = forget;
}

// ---- the edit saved in this browser ---
const record = () => {
  const {state} = app;
  return {jobId: state.job.job_id, label: state.job.project.label, doc: state.doc, fixes: state.fixes, uploads: state.uploads, rendered: state.rendered,
          edited: state.fixes.length > 0 || !same(state.doc, state.job.doc)};
};
let saveTimer = 0;
// The edit into the session record now; true once it is saved.
export async function save() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  try {
    await saveSession(record());
    app.problem('save', null);
    return true;
  } catch (error) {
    app.problem('save', 'This edit is not saved in this browser: ' + error.message);
    return false;
  }
}
export function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}
// A save still waiting (or one that failed) is made at once: the page is closing or hiding.
export function flush() { return saveTimer || app.problems.has('save') ? save() : Promise.resolve(true); }

export function init(page) {
  app = page;
  $('jobFile').onchange = openZip;
  $('closeBtn').onclick = async () => {
    if (await flush() || confirm('This edit is not saved in this browser: closing loses it (export the return zip to keep it). Close anyway?'))
      location.reload();
  };
  window.addEventListener('pagehide', () => { flush(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  if (location.protocol === 'file:') {
    $('originNote').hidden = false;
    $('jobFile').disabled = true;
  } else {
    offerResume().catch(error => app.say(error.message, true));
    navigator.storage && navigator.storage.persist && navigator.storage.persist().catch(() => {});   // best effort: the browser may say no
  }
}
