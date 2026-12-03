// Frames of the proxy at chosen times, off screen: thumbnails for the clips
// track and the frames a hold's sharpest pick scores. One hidden video
// element, one seek at a time.
import {mediaReady} from './compositor.js';
import {grayOf, laplacianVariance, sharpestTime} from './sharp.js';

export class FrameGrabber {
  constructor(file) {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.preload = 'auto';
    this.video.src = URL.createObjectURL(file);
    this.queue = Promise.resolve();
  }

  ready() { return mediaReady(this.video, 'the proxy video'); }

  // The frame at collection second `t`, `width` pixels wide:
  // {canvas, ctx, width, height}.
  grab(t, width) {
    const job = this.queue.then(() => this.take(t, width));
    this.queue = job.catch(() => {});
    return job;
  }

  // A proxy that fails to decode rejects the grab that met it and every
  // later one (a broken element never seeks again), never leaves it waiting.
  async take(t, width) {
    const video = this.video, failed = () => new Error('This browser cannot read the proxy video at ' + t.toFixed(2) + ' s.');
    if (video.error) throw failed();
    await new Promise((resolve, reject) => {
      const seeked = () => { video.removeEventListener('error', error); resolve(); };
      const error = () => { video.removeEventListener('seeked', seeked); reject(failed()); };
      video.addEventListener('seeked', seeked, {once: true});
      video.addEventListener('error', error, {once: true});
      video.currentTime = t;
    });
    const height = Math.round(width * video.videoHeight / video.videoWidth);
    const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', {willReadFrequently: true});
    ctx.drawImage(video, 0, 0, width, height);
    return {canvas, ctx, width, height};
  }

  // The sharpest proxy frame starting at or after collection second lo
  // whose middle is before hi, as the `freeze_at` that holds exactly it:
  // the frame's start floored to the millisecond (the desktop shows the
  // first frame at or after a hold's moment, and so does the player). A
  // frame starting before lo could fall outside the clip a hold must freeze.
  async sharpest(lo, hi, fps) {
    const samples = [];
    for (let k = Math.ceil(lo * fps - 1e-6); (k + 0.5) / fps < hi; k++) {
      const {ctx, width, height} = await this.grab((k + 0.5) / fps, 640);     // the frame's middle shows frame k
      samples.push({t: k, score: laplacianVariance(grayOf(ctx.getImageData(0, 0, width, height)), width, height)});
    }
    const k = samples.length ? sharpestTime(samples) : Math.floor(hi * fps) - 1;
    return Math.floor(k / fps * 1000) / 1000;
  }
}
