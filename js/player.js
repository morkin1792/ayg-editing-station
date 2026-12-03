// The output clock and the footage following it. The clock is the audio
// context's heard time (audio.js: no media element and no performance clock decides
// it), so the picture and the captions meet the sound the page itself mixes. The
// proxy <video> is kept at the collection second the remap says: seeked at each
// cut, paused on a held frame (seeked each frame of a back-and-forth hold),
// rated on a speed change, its rate nudged a few percent to follow the clock
// between cuts; its own sound reaches the mix through the engine, which sets its
// level. A browser that will not run audio stops playback, and says so.
import {mediaReady} from './compositor.js';
import {desktopFrameTime, isHold} from './remap.js';
import {readFile} from './store.js';

const HOLD_DRIFT_S = 0.12;            // reseek the footage held on a frame beyond this
const HEARD_DRIFT_S = 0.5;            // reseek the footage beyond this (a reseek is heard)
const NUDGE_S = 0.04;                 // below a reseek, nudge the footage's rate beyond this; a new clip moving the drift this much reseeks

export class Player {
  constructor(job, dir, compositor, engine, onTick, onError) {
    this.job = job;
    this.dir = dir;
    this.compositor = compositor;
    this.engine = engine;
    this.onTick = onTick;
    this.onError = onError;
    engine.onStop = message => {      // the sound cannot go on (no other clock takes over)
      if (!this.playing) return;
      this.pause();
      this.onError(message);
    };
    compositor.onSeeked = () => this.render();
    this.video = document.createElement('video');
    this.video.preload = 'auto';
    this.video.preservesPitch = true;
    this.at = 0;                      // the playhead, output seconds, while paused
    this.playing = false;
    this.segment = -1;
    this.drift = 0;                   // the footage's last drift from the clock, seconds
    this.preview = null;              // a source second shown raw (strip, dragged edge)
    this.raf = 0;
  }

  async load() {
    this.video.src = URL.createObjectURL(await readFile(this.dir, this.job.footage.proxy.file));
    await mediaReady(this.video, 'the proxy video');
    this.video.onseeked = () => this.render();
    this.engine.attach(this.video);
  }

  // The document changed (the compositor has it already): its remap and its length. Paused, the
  // frame is sought again; playing, the footage reseeks only where it no longer runs.
  setDoc() {
    this.remap = this.compositor.remap;
    this.duration = this.remap.outputDuration();
    this.at = Math.min(this.time, this.duration);
    this.segment = -1;
    this.follow(!this.playing);
    this.render();
  }

  get time() { return this.playing ? Math.min(this.duration, this.engine.time()) : this.at; }
  get fps() { return this.job.doc.metadata.fps; }

  play() {
    if (this.playing) return;
    if (this.time >= this.duration - 1e-3) this.at = 0;
    this.playing = true;
    this.follow(true);
    this.engine.play(this.at);
    this.loop();
  }
  pause() {
    this.stop();
    this.follow(true);                // the playhead's frame, wherever the footage had got to
    this.render();
  }
  // The clock, the sound and the footage stopped where they are.
  stop() {
    this.at = this.time;
    this.playing = false;
    this.engine.pause();
    this.video.pause();
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
  toggle() { this.playing ? this.pause() : this.play(); }
  seek(t) {
    this.at = Math.min(Math.max(0, t), this.duration);
    if (this.playing) this.engine.seek(this.at);
    this.follow(true);
    this.render();
  }
  step(frames) {
    this.pause();
    this.seek(this.time + frames / this.fps);
  }

  loop() {
    this.raf = requestAnimationFrame(() => {
      if (this.time >= this.duration) { this.at = this.duration; this.pause(); return; }
      this.engine.follow();
      this.follow(false);
      this.render();
      if (this.playing) this.loop();
    });
  }

  // Plays the footage. Our own pause interrupting a play that has not begun is no error; any other
  // refusal stops playback and is said.
  startVideo() {
    this.video.play().catch(error => {
      if (error.name === 'AbortError') return;
      this.pause();
      this.onError(error.message);
    });
  }

  // The collection second whose frame the desktop's render shows at output t.
  frameTime(t) { return desktopFrameTime(this.remap, t, this.job.footage.clips, this.fps, this.compositor.framer); }

  // Put the footage where output time t says. Paused, it shows the
  // desktop's frame; playing, it runs along the clip: a new clip sets its
  // rate and level and seeks unless the footage goes on where it was (a
  // split leaves the drift as it was, a cut moves it), a hold pauses it (a
  // back-and-forth hold seeks to each of its frames, as fast as the proxy
  // seeks), drift reseeks or nudges the rate (within the range browsers
  // play sound at).
  follow(force) {
    try {
      this.keepUp(force);
    } catch (error) {
      this.fail(error);
    }
  }
  keepUp(force) {
    if (this.preview !== null) return;
    const t = this.time, [index, seg] = this.remap.segmentAt(t), hold = isHold(seg);
    const changed = index !== this.segment || force;
    this.segment = index;
    if (!changed && this.video.seeking) return;           // another seek would restart this one
    const source = hold || !this.playing ? this.frameTime(t) : this.remap.outputToSource(t);
    const drift = this.video.currentTime - source;
    if (hold) {
      if (!this.video.paused) this.video.pause();
      if (changed || Math.abs(drift) > (seg.motion === 'boomerang' ? 0.5 / this.fps : HOLD_DRIFT_S))
        this.video.currentTime = source;
      this.drift = 0;
      return;
    }
    const rate = Number(seg.rate ?? 1);
    if (force || (changed && Math.abs(drift - this.drift) > NUDGE_S) || Math.abs(drift) > HEARD_DRIFT_S) {
      this.video.playbackRate = rate;
      this.video.currentTime = source;
      this.drift = 0;
    } else {
      const nudge = drift > NUDGE_S ? 0.97 : drift < -NUDGE_S ? 1.03 : 1;
      this.video.playbackRate = Math.min(4, Math.max(0.25, rate * nudge));
      this.drift = drift;
    }
    if (this.playing && this.video.paused) this.startVideo();
    if (!this.playing && !this.video.paused) this.video.pause();
  }

  // Resolves once the frame at the current time is drawn (a cutaway's too).
  settled() {
    return new Promise(resolve => {
      const check = () => {
        if (this.video.seeking || this.video.readyState < 2 || this.compositor.seeking()) return requestAnimationFrame(check);
        this.render();
        requestAnimationFrame(() => resolve(this.time));
      };
      check();
    });
  }

  // The raw source frame at collection second t, until endPreview().
  previewSource(t) {
    if (this.playing) this.pause();
    this.preview = t;
    this.video.currentTime = t;
  }
  endPreview() {
    this.preview = null;
    this.follow(true);
    this.render();
  }

  render() {
    try {
      if (this.preview !== null) this.compositor.drawSource(this.video);
      else this.compositor.draw(this.time, this.video, this.playing);
    } catch (error) {
      this.fail(error);
    }
    this.onTick && this.onTick(this.time);
  }

  // A frame that cannot be drawn or followed stops playback where it is
  // and is said (and logged, with where it came from).
  fail(error) {
    this.stop();
    this.onError(error.message);
    console.error(error);
  }
}
