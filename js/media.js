// The one outside library the render needs, loaded when a render (or a read
// of the shipped footage) starts: the page opens and edits without it.
// The version lives here and in the import map of index.html (a test holds
// them equal); both files carry an integrity hash there.
export const MEDIABUNNY_URL = 'https://cdn.jsdelivr.net/npm/mediabunny@1.40.1/dist/bundles/mediabunny.min.mjs';
export const AAC_URL = 'https://cdn.jsdelivr.net/npm/@mediabunny/aac-encoder@1.40.1/dist/bundles/mediabunny-aac-encoder.min.mjs';
export const CANNOT_RENDER = 'This browser cannot render: ';
// The video encoder every render uses and its check asks about: H.264 in software. Every limit the final was measured
// against is this encoder's; a hardware encoder was never measured (on a headless browser it failed on frames from
// memory), so it is not asked for.
export const ENCODER = {codec: 'avc', hardwareAcceleration: 'prefer-software'};

let loaded = null, withoutAac = false;
export function loadMedia() {
  loaded = loaded || (async () => {
    try {
      const mb = await import('mediabunny');         // through the page's import map
      const aac = await import(AAC_URL);
      // Always this encoder, even where the browser has its own (desktop Chrome on Windows and macOS): the sound's sync
      // was measured on it (its priming, AAC_PRIMING_SAMPLES in render.js), and the library asks a registered encoder
      // before the browser's.
      if (!withoutAac) aac.registerAacEncoder();
      return {mb};
    } catch (error) {
      loaded = null;                                 // a failed load is not remembered: the next render retries
      throw new Error('The video encoder could not be loaded (' + error.message + '). Check the connection and try again.');
    }
  })();
  return loaded;
}

// For the scripted checks: the library loads without its AAC encoder, as on a browser with none (called before its first load).
export function refuseAac() { withoutAac = true; }

// What a render of `doc` asks of the encoders: the video's size, rate and bitrate; the sound's channels, rate and bitrate.
export function encodingOf(doc, job) {
  const [width, height] = doc.metadata.resolution, rules = job.rules.render;
  return {video: {width, height, framerate: doc.metadata.fps, bitrate: rules.video_bps},
          audio: {numberOfChannels: 2, sampleRate: rules.audio_rate, bitrate: rules.audio_kbps * 1000}};
}

// What this browser cannot do for a render of `encoding` (`encodingOf`'s), by name; `ok` when nothing. `transient`:
// the library could not be loaded (a connection problem, asked again next time; its sentence is the only entry), not a
// limit of the browser.
export async function renderCaps({video, audio}) {
  const missing = [];
  if (!('VideoEncoder' in globalThis && 'VideoDecoder' in globalThis && 'AudioEncoder' in globalThis)) missing.push('WebCodecs');
  else {
    let mb;
    try { ({mb} = await loadMedia()); } catch (error) { return {ok: false, missing: [error.message], transient: true}; }
    const {codec, ...encoder} = ENCODER;
    if (!(await mb.canEncodeVideo(codec, {...video, ...encoder}))) missing.push('H.264 video encoding');
    if (!(await mb.canEncodeAudio('aac', audio))) missing.push('AAC audio encoding');
  }
  if (!('showSaveFilePicker' in globalThis) || !navigator.storage || !navigator.storage.getDirectory) missing.push('file saving');
  return {ok: missing.length === 0, missing};
}

// The sentence for what `renderCaps` found: a library that could not be loaded says so alone (the browser is not at fault).
export const cannotRender = caps => caps.transient ? caps.missing[0] : CANNOT_RENDER + caps.missing.join(', ');
