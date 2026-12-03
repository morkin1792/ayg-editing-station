// The desktop's final levelling is ffmpeg's two-pass loudnorm: a linear gain when it fits under the true-peak
// ceiling and the loudness range allows it, otherwise its dynamic mode, which rides the gain on the short-term
// loudness. This is that filter's arithmetic on the 100 ms hop energies of the loudness meter: its measurement
// (gated on its 0.1 LU histogram, as it reports it), its choice between the modes, and the dynamic mode's gain per
// step of the cut. Its true-peak limiter is not here: the page's own final limiter, at the same ceiling, holds the
// peaks after the gain. Pure: no DOM, no audio nodes.
import {loudnessOf} from './loudness.js';

const BINS = 1000;
const BIN_ENERGY = Array.from({length: BINS}, (_, j) => 10 ** ((j / 10 - 69.95 + 0.691) / 10));
const FLOOR = 10 ** ((-70 + 0.691) / 10);                       // the absolute gate: -70 LUFS
const binOf = energy => Math.min(BINS - 1, Math.floor((loudnessOf(energy) + 70) * 10 + 1e-9));
const tally = (histogram, energy) => { if (energy >= FLOOR) histogram[binOf(energy)]++; };
// The first bin a gate at `energy` keeps (a gate inside a bin keeps that bin only when it is at most its middle).
const firstKept = energy => energy < FLOOR ? 0 : binOf(energy) + (energy > BIN_ENERGY[binOf(energy)] ? 1 : 0);

// The block histogram's relative gate (-10 LU under the mean of what passed -70) and gated loudness, as dB.
function gated(histogram) {
  let sum = 0, count = 0;
  for (let j = 0; j < BINS; j++) { sum += histogram[j] * BIN_ENERGY[j]; count += histogram[j]; }
  if (!count) return {thresh: -70, global: -Infinity};
  const gate = sum / count / 10;
  let kept = 0, n = 0;
  for (let j = firstKept(gate); j < BINS; j++) { kept += histogram[j] * BIN_ENERGY[j]; n += histogram[j]; }
  return {thresh: loudnessOf(gate), global: n ? loudnessOf(kept / n) : -Infinity};
}

// The mean energy of the 30 hops (3 s) ending before hop `end`; hops before the first count as silence.
const windowEnergy = (hops, end) => {
  let sum = 0;
  for (let k = Math.max(0, end - 30); k < end; k++) sum += hops[k];
  return sum / 30;
};
const blockEnergy = (hops, b) => (hops[b] + hops[b + 1] + hops[b + 2] + hops[b + 3]) / 4;

// The loudness range: the 10th to 95th percentile of the 3 s windows taken every second, those within 20 LU of their mean.
function range(hops) {
  const histogram = new Float64Array(BINS);
  for (let end = 30; end <= hops.length; end += 10) tally(histogram, windowEnergy(hops, end));
  let count = 0, power = 0;
  for (let j = 0; j < BINS; j++) { count += histogram[j]; power += histogram[j] * BIN_ENERGY[j]; }
  if (!count) return 0;
  const start = firstKept(power / count / 100);
  let size = 0;
  for (let j = start; j < BINS; j++) size += histogram[j];
  if (!size) return 0;
  const low = Math.floor((size - 1) * 0.1 + 0.5), high = Math.floor((size - 1) * 0.95 + 0.5);
  let seen = 0, j = start;
  while (seen <= low) seen += histogram[j++];
  const lowEnergy = BIN_ENERGY[j - 1];
  while (seen <= high) seen += histogram[j++];
  return loudnessOf(BIN_ENERGY[j - 1]) - loudnessOf(lowEnergy);
}

export const twoPlaces = x => Math.round(x * 100) / 100;        // loudnorm prints its figures so

// The relative gate and gated loudness of hop energies, as loudnorm's meter gives them (dB).
function gatedHops(hops) {
  const histogram = new Float64Array(BINS);
  for (let b = 0; b + 3 < hops.length; b++) tally(histogram, blockEnergy(hops, b));
  return gated(histogram);
}
export const integratedOf = hops => gatedHops(hops).global;

// What loudnorm's first pass reports of a sound: its integrated loudness, true peak (dB), loudness range and
// relative gate, from the meter's hop energies and true peak (linear). The filter measures its last 2.9 s twice (it
// feeds them to its meter again when it lets them out at the end), so a sound of 3 s or more has them twice here too.
export function measured(sound, peak) {
  const hops = sound.length >= 30 ? [...sound, ...sound.slice(sound.length - 29)] : sound, {thresh, global} = gatedHops(hops);
  return {i: twoPlaces(global), tp: twoPlaces(20 * Math.log10(peak)), lra: twoPlaces(range(hops)), thresh: twoPlaces(thresh)};
}

// Whether loudnorm keeps its linear gain for a sound `m` (measured) at `target` LUFS: the gain must leave the true peak
// at most at the ceiling (`tp` dB) and the loudness range at most `lra`; a measurement of nothing gets no linear gain.
export const linearFits = (m, {target, tp, lra}) =>
  Number.isFinite(m.i) && Number.isFinite(m.tp) && m.thresh !== -70 && m.lra !== 0 && m.i !== 0
  && m.tp + target - m.i <= tp && m.lra <= lra;

// The Gaussian of 21 frames (sigma 3.5) that smooths the dynamic gain.
const WEIGHTS = (() => {
  const w = Array.from({length: 21}, (_, i) => Math.exp(-((i - 10) ** 2) / (2 * 3.5 ** 2)));
  const total = w.reduce((a, b) => a + b, 0);
  return w.map(x => x / total);
})();
const LEAD_S = 0.21;                                            // the gain's first ramp begins after the limiter's buffer

// The dynamic mode's gain (dB, the offset included) for each `step` seconds of a sound of `count` steps whose hops are
// `hops` (energies) and `peaks` (sample peaks): `target` LUFS, `tp` (the ceiling, dB), `lra` (the loudness range
// allowed, LU), and the first pass's `i` and `thresh` (dB) and `offset` (dB; what the first pass fell short of the
// target by). Each 100 ms the gain moves toward the one that brings the last 3 s to the target, kept within half the range of the loudness so far, and is smoothed over 21 such
// moves; quiet stretches (under the relative gate) hold the last gain; a start under the measured gate creeps up
// 0.05 dB a frame until the output's last 3 s reach the target (the output's hops as the gain makes them, a hop whose
// peak the gain takes over the ceiling as the limiter brings it down). Values are taken at the middle of each step.
export function dynamicGains({hops, peaks}, count, step, {target, tp, lra, i, thresh, offset}) {
  const histogram = new Float64Array(BINS), knots = [];
  let blocks = 0;
  const tallyTo = end => { for (; blocks + 3 < end; blocks++) tally(histogram, blockEnergy(hops, blocks)); };
  tallyTo(30);
  const first = loudnessOf(windowEnergy(hops, 30));
  let above = first >= thresh;
  const start = 10 ** ((first <= -70 ? 0 : (above ? target - first : target - i)) / 20);
  const delta = new Array(30).fill(start), gain = linear => linear * 10 ** (offset / 20), ceiling = 10 ** (tp / 20);
  let index = 1, previous = start;
  const smoothed = at => WEIGHTS.reduce((sum, w, k) => sum + w * delta[(at + k) % 30], 0);
  // The gain (linear, without the offset) at second t, from the knots so far: one per frame from LEAD_S on, and the
  // last one from where the filter lets out its last 2.9 s (it holds them at that gain).
  const tail = 0.1 * (hops.length - 29);
  const at = t => {
    if (t < LEAD_S) return start;
    if (t >= tail) return knots.at(-1);
    const k = Math.floor((t - LEAD_S) * 10), f = (t - LEAD_S) * 10 - k;
    return k + 1 < knots.length ? knots[k] + f * (knots[k + 1] - knots[k]) : knots.at(-1);
  };
  for (let m = 0; 30 + m < hops.length; m++) {
    knots.push(smoothed(index));
    tallyTo(31 + m);
    const shortTerm = loudnessOf(windowEnergy(hops, 31 + m)), {thresh: gate, global} = gated(histogram);
    if (!above) {
      if (shortTerm > thresh) previous *= 1.0058;
      let sum = 0;
      for (let h = Math.max(0, m - 28); h <= m + 1; h++) sum += hops[h] * Math.min(gain(at(0.1 * h + 0.05)), ceiling / peaks[h]) ** 2;
      if (loudnessOf(sum / 30) >= target) above = true;
    }
    if (shortTerm < gate || shortTerm <= -70 || !above) delta[index] = previous;
    else {
      const swing = Math.max(-lra / 2, Math.min(lra / 2, shortTerm - global));
      delta[index] = 10 ** ((swing + target - shortTerm) / 20);
    }
    previous = delta[index];
    index = (index + 1) % 30;
  }
  knots.push(smoothed(index));
  return Array.from({length: count}, (_, k) => 20 * Math.log10(gain(at((k + 0.5) * step))));
}
