// "Check the mix": the page's mix, rendered offline from the same graph as playback, against the mix the
// desktop produced: integrated loudness and the short-term curve of each, and where they differ most.
import {checkable, decodePlanFiles, decodeProducedMix, decodeProxy, renderOffline} from './audio.js';
import {readFile} from './store.js';

const FLOOR = -50;                                  // LUFS: a second under it is silence, which has no loudness to compare
const heard = lufs => typeof lufs === 'number' && lufs > FLOOR;

// `page` and `produced`: {integrated, short: [{t, lufs}]} as the worker measures them. The curve holds every
// second both measured; the worst is the largest difference among the seconds where both are heard (null when none).
export function compare(page, produced) {
  const other = new Map(produced.short.map(({t, lufs}) => [t, lufs]));
  const curve = page.short.filter(({t}) => other.has(t)).map(({t, lufs}) => ({t, page: lufs, produced: other.get(t)}));
  let worst = null;
  for (const {t, page: a, produced: b} of curve) {
    if (!heard(a) || !heard(b)) continue;
    const diff = Math.abs(a - b);
    if (!worst || diff > worst.diff) worst = {t, diff};
  }
  return {integratedPage: page.integrated, integratedProduced: produced.integrated, worst, curve};
}

// `say` for a check of `job`: it goes quiet once another job is open (`current()`), whose status line is not its own.
export const sayFor = (job, current, say) => (text, error) => current() === job && say(text, error);

const lufs = value => Number.isFinite(value) ? value.toFixed(1) : 'silence';

// The readout; `same`: whether the edit is the produced one.
export function mixSentence({integratedPage, integratedProduced, worst}, same) {
  if (!worst) return 'Nothing to compare: one of the two mixes is silent throughout.';
  const text = `Integrated ${lufs(integratedPage)} LUFS here, ${lufs(integratedProduced)} in the produced mix; the largest difference ${worst.diff.toFixed(1)} LU at ${worst.t} s.`;
  return same ? text : `${text} This edit differs from the produced one: the curves differ where you changed it.`;
}

// The loudness of `channels`, measured in a worker; the channels are handed over (they are empty here afterwards).
function measureAway(channels, rate) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./mixcheck-worker.js', import.meta.url), {type: 'module'});
    worker.onmessage = ({data}) => { worker.terminate(); resolve(data); };
    worker.onerror = event => { worker.terminate(); reject(new Error(`The loudness measure failed: ${event.message || 'its worker stopped'}`)); };
    worker.postMessage({channels, rate}, channels.map(c => c.buffer));
  });
}

// The page's mix of [from, to) of the cut, rendered offline from the same graph: {channels, rate}. Refuses what
// is too long, by name.
export async function renderPage(job, dir, plan, from, to, say = () => {}) {
  const proxy = await readFile(dir, job.footage.proxy.file), refused = checkable(to - from, proxy.size);
  if (refused) throw new Error(refused);
  say('Check the mix: decoding the sound…');
  const sources = await decodePlanFiles(job, dir, plan, {music: true});
  sources.proxy = await decodeProxy(proxy);
  sources.proxyKey = `${proxy.name}:${proxy.size}:${proxy.lastModified}`;
  say('Check the mix: rendering this page\'s mix…');
  return renderOffline(plan, sources, from, to);
}

// The page's mix of the whole cut (`plan` over `duration` seconds) against the produced one; `say` is told
// what is being done.
export async function checkMix(job, dir, plan, duration, say) {
  const {channels, rate} = await renderPage(job, dir, plan, 0, duration, say);
  say('Check the mix: measuring this page\'s mix…');
  const page = await measureAway(channels, rate);
  say('Check the mix: measuring the produced mix…');
  const produced = await decodeProducedMix(job, dir);
  return compare(page, await measureAway(produced.channels, produced.rate));
}
