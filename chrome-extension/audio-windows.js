import { ExtensionStore } from "./capture-core.js";

async function resample(data, inputRate, outputRate) {
  if (inputRate === outputRate) return data;
  const context = new OfflineAudioContext(1, Math.ceil(data.length * outputRate / inputRate), outputRate);
  const buffer = context.createBuffer(1, data.length, inputRate);
  buffer.copyToChannel(data, 0);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start();
  return (await context.startRendering()).getChannelData(0);
}

// Read encoded bytes on demand and keep at most one PCM window and the
// decoder's small lookahead. Timeline gaps count as silence.
export async function* audioWindows(media, { sampleRate, signal, overlapSeconds = 0 }) {
  signal?.throwIfAborted();
  const { ALL_FORMATS, AudioBufferSink, BlobSource, CustomSource, HLS, Input } =
    await import("./vendor/mediabunny/mediabunny.min.mjs");
  const source = media instanceof Blob ? new BlobSource(media) : new CustomSource({
    getSize: () => media.bytes,
    read: (start, end) => {
      signal?.throwIfAborted();
      return ExtensionStore.readRange(media.id, start, end);
    },
    prefetchProfile: "fileSystem",
  });
  const input = new Input({ source, formats: ALL_FORMATS.filter(format => format !== HLS) });
  const cancel = () => input.dispose();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    const track = await input.getPrimaryAudioTrack();
    if (!track) return;
    if (!await track.canDecode()) throw new Error("Dieser Browser kann das Audioformat der Aufnahme nicht dekodieren.");
    const first = Math.min(0, await input.getFirstTimestamp());
    let rate, capacity, overlap, data, start = 0, filled = 0;
    const reserve = size => {
      if (data.length >= size) return;
      const expanded = new Float32Array(Math.min(capacity, Math.max(size, data.length * 2)));
      expanded.set(data);
      data = expanded;
    };
    const window = async (end, last) => ({
      samples: await resample(data.subarray(0, end), rate, sampleRate),
      offset: start / rate,
      from: start ? overlapSeconds / 2 : 0,
      to: (end - (last ? 0 : overlap / 2)) / rate,
    });
    for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
      signal?.throwIfAborted();
      if (!data) {
        rate = buffer.sampleRate;
        capacity = 120 * rate;
        overlap = Math.round(overlapSeconds * rate);
        data = new Float32Array(Math.min(capacity, rate * 4));
      }
      if (buffer.sampleRate !== rate) throw new Error("Die Abtastrate wechselt innerhalb der Aufnahme.");
      const position = Math.round((timestamp - first) * rate);
      if (!Number.isSafeInteger(position)) throw new Error("Ungültiger Audio-Zeitstempel.");
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
      let frame = Math.max(0, start - position);
      while (frame < buffer.length) {
        const offset = position + frame - start;
        if (offset >= capacity) {
          reserve(capacity);
          yield await window(capacity, false);
          signal?.throwIfAborted();
          data.copyWithin(0, capacity - overlap);
          data.fill(0, overlap);
          start += capacity - overlap;
          filled = overlap;
          continue;
        }
        const count = Math.min(buffer.length - frame, capacity - offset);
        reserve(offset + count);
        for (let index = 0; index < count; index++) {
          let sum = 0;
          for (const channel of channels) sum += channel[frame + index];
          data[offset + index] = sum / channels.length;
        }
        filled = Math.max(filled, offset + count);
        frame += count;
      }
    }
    if (filled) yield await window(filled, true);
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
    input.dispose();
  }
}
