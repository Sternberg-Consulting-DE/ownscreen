import { ExtensionStore } from './capture-core.js';
import { inRanges } from './video-timeline.js';
import { audioChain, editedTime, musicLevel, readMusic } from './video-audio.js';

// Fast local export: the video is decoded and encoded with WebCodecs as fast as
// the computer allows, instead of being played back once in real time.
// Speed changes still need the real-time export, which keeps the pitch.
const MEDIABUNNY = './vendor/mediabunny/mediabunny.min.mjs';
// WINDOW: seconds of sound rendered at once. PREROLL: sound rendered before a
// window and then dropped, so the filters start each window warmed up.
// STEP: frame length while overlays change over time on a still picture.
// HOLD: the longest frame otherwise; fragmented MP4 drifts out of sync with
// frames of several seconds, as a still screen gives.
const WINDOW = 10, PREROLL = .5, STEP = 1 / 30, HOLD = .5, RATE = 48000, CHANNELS = 2;
const VIDEO_BITRATE = 6000000, AUDIO_BITRATE = 128000;
const CODECS = { mp4: { video: ['avc'], audio: ['aac', 'opus'] }, webm: { video: ['vp9', 'vp8'], audio: ['opus'] } };
const even = value => Math.max(2, value - value % 2);

export const canExportFast = edit => Boolean(globalThis.VideoEncoder && globalThis.AudioEncoder && globalThis.OfflineAudioContext)
  && (edit.plan || []).every(part => part.rate === 1);

// Resolves to the saved copy's metadata, or to null when this browser or this
// video needs the real-time export. Nothing is written before it is sure.
export async function exportVideoFast({ objectUrl, edit, recordId, signal, musicFile, container, outputSize, drawVideoOverlays, onProgress = () => {} }) {
  const mb = await import(MEDIABUNNY);
  const input = new mb.Input({ source: new mb.BlobSource(await (await fetch(objectUrl)).blob()), formats: mb.ALL_FORMATS.filter(format => format !== mb.HLS) });
  let output;
  try {
    const track = await input.getPrimaryVideoTrack(), sound = await input.getPrimaryAudioTrack();
    // Without a picture track (an audio recording) the copy is sound only.
    if (!track && !sound || track && (track.rotation || !await track.canDecode()) || sound && !await sound.canDecode()) return null;
    const format = container === 'mp4' ? new mb.Mp4OutputFormat({ fastStart: 'fragmented' }) : new mb.WebMOutputFormat({ appendOnly: true });
    const pick = (wanted, supported) => wanted.filter(codec => supported.includes(codec));
    const size = track ? outputSize(edit, { width: track.displayWidth, height: track.displayHeight }) : null;
    const width = size ? even(size.width) : 0, height = size ? even(size.height) : 0;
    const videoCodec = track && await mb.getFirstEncodableVideoCodec(pick(CODECS[container].video, format.getSupportedVideoCodecs()), { width, height, bitrate: VIDEO_BITRATE });
    const audioCodec = await mb.getFirstEncodableAudioCodec(pick(CODECS[container].audio, format.getSupportedAudioCodecs()), { numberOfChannels: CHANNELS, sampleRate: RATE, bitrate: AUDIO_BITRATE });
    if (track && !videoCodec || !audioCodec) return null;
    signal?.throwIfAborted();

    const music = musicFile ? await readMusic(new OfflineAudioContext(CHANNELS, 1, RATE), musicFile) : null;
    const first = Math.min(0, await input.getFirstTimestamp());
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = track && canvas.getContext('2d', { alpha: false });
    const area = track && (edit.crop || { x: 0, y: 0, width: track.displayWidth, height: track.displayHeight });
    const fade = edit.transitions || {}, blur = edit.shapes.some(shape => shape.type === 'blur');
    const animated = edit.captions.length || edit.shapes.length || edit.subtitles || fade.in || fade.out || fade.cuts && edit.joins.length;
    const segments = edit.segments, plan = edit.plan, options = edit.audio, mutes = edit.mutes || [];

    let written = 0;
    const target = new mb.StreamTarget(new WritableStream({
      async write({ data, position }) {
        if (position !== written) throw new Error('Der Videoexport hat eine unerwartete Schreibposition erzeugt.');
        written += data.byteLength;
        await ExtensionStore.append(recordId, new Blob([data]));
      },
    }), { chunked: true, chunkSize: 4 * 1024 * 1024 });
    output = new mb.Output({ format, target });
    const videoSource = track && new mb.CanvasSource(canvas, { codec: videoCodec, bitrate: VIDEO_BITRATE });
    const audioSource = new mb.AudioBufferSource({ codec: audioCodec, bitrate: AUDIO_BITRATE });
    if (track) output.addVideoTrack(videoSource);
    output.addAudioTrack(audioSource);
    await output.start();

    const videoSink = track && new mb.VideoSampleSink(track), audioSink = sound && new mb.AudioBufferSink(sound);
    // The source's sound between two source times, as one buffer at its own rate.
    const readSound = async (from, to) => {
      const rate = sound.sampleRate, length = Math.max(1, Math.ceil((to - from) * rate));
      const result = new AudioBuffer({ length, numberOfChannels: sound.numberOfChannels, sampleRate: rate });
      for await (const { buffer, timestamp } of audioSink.buffers(from + first, to + first)) {
        signal?.throwIfAborted();
        if (buffer.sampleRate !== rate) throw new Error('Die Abtastrate wechselt innerhalb der Aufnahme.');
        const position = Math.round((timestamp - first - from) * rate), skip = Math.max(0, -position);
        const count = Math.min(buffer.length, length - position) - skip;
        if (count <= 0) continue;
        for (let channel = 0; channel < Math.min(buffer.numberOfChannels, result.numberOfChannels); channel++)
          result.copyToChannel(buffer.getChannelData(channel).subarray(skip, skip + count), channel, position + skip);
      }
      return result;
    };
    // Renders the sound of the source times from..to, which start at output time `at`.
    const renderSound = async (segment, from, to, at) => {
      const pre = Math.min(PREROLL, from - segment.start), start = from - pre, skip = Math.round(pre * RATE);
      const count = Math.round((at + to - from) * RATE) - Math.round(at * RATE);
      if (count <= 0) return;
      const offline = new OfflineAudioContext(CHANNELS, skip + count, RATE);
      const edges = (ranges, visit) => { for (const range of ranges) for (const edge of [range.start, range.end]) if (edge > start && edge < to) visit(edge - start, edge); };
      if (sound) {
        const node = offline.createBufferSource(); node.buffer = await readSound(start, to);
        const gain = audioChain(offline, node, options); gain.connect(offline.destination);
        const level = time => inRanges(time, mutes) ? 0 : options.volume;
        gain.gain.setValueAtTime(level(start), 0);
        edges(mutes, (when, time) => gain.gain.setValueAtTime(level(time), when));
        node.start();
      }
      if (music) {
        const node = offline.createBufferSource(), level = offline.createGain();
        node.buffer = music; node.loop = true; node.connect(level); level.connect(offline.destination);
        level.gain.setValueAtTime(musicLevel(options, start), 0);
        if (options.duck) edges(options.speech, (when, time) => level.gain.setTargetAtTime(musicLevel(options, time + 1e-6), when, .03));
        node.start(0, ((at - pre) % music.duration + music.duration) % music.duration);
      }
      const rendered = await offline.startRendering();
      signal?.throwIfAborted();
      const result = new AudioBuffer({ length: count, numberOfChannels: CHANNELS, sampleRate: RATE });
      for (let channel = 0; channel < CHANNELS; channel++) result.copyToChannel(rendered.getChannelData(channel).subarray(skip, skip + count), channel);
      await audioSource.add(result);
    };
    // Draws one source frame for the output times at..at+length, repeated
    // every STEP while overlays change over time, else every HOLD.
    const addFrame = async (sample, at, length) => {
      const steps = Math.max(1, Math.ceil(length / (animated ? STEP : HOLD) - 1e-6));
      for (let step = 0; step < steps; step++) {
        const time = at + step * length / steps;
        sample.draw(context, area.x, area.y, area.width, area.height, 0, 0, width, height);
        drawVideoOverlays(context, edit, time, blur ? sample.toCanvasImageSource() : null, area);
        await videoSource.add(time, length / steps);
      }
      onProgress(Math.min(1, (at + length) / edit.duration));
    };

    for (const segment of segments) {
      signal?.throwIfAborted();
      const frames = videoSink?.samples(segment.start + first, segment.end + first);
      const pull = async () => frames && (await frames.next()).value;
      let current = await pull(), next = current && await pull();
      try {
        // Sound and pictures advance together, window by window, so the file stays interleaved.
        for (let from = segment.start; from < segment.end;) {
          const to = Math.min(segment.end, from + WINDOW), at = editedTime(from, plan);
          await renderSound(segment, from, to, at);
          if (!track) onProgress(Math.min(1, (at + to - from) / edit.duration));
          while (current && current.timestamp - first < to) {
            signal?.throwIfAborted();
            const start = Math.max(current.timestamp - first, segment.start);
            const end = Math.min(next ? next.timestamp - first : segment.end, segment.end);
            if (end > start) await addFrame(current, editedTime(start, plan), end - start);
            current.close(); current = next; next = current && await pull();
          }
          from = to;
        }
      } finally { current?.close(); next?.close(); await frames?.return(); }
    }
    signal?.throwIfAborted();
    await output.finalize();
    signal?.throwIfAborted();
    if (!written) throw new Error('Der Browser hat keine Videodaten erzeugt. Das Original ist weiterhin verfügbar.');
    onProgress(1);
    return { mimeType: await output.getMimeType(), width, height, durationMs: Math.round(edit.duration * 1000), ...(track ? {} : { audioOnly: true }) };
  } catch (error) {
    if (output && output.state !== 'finalized') await output.cancel().catch(() => {});
    throw error;
  } finally { input.dispose(); }
}
