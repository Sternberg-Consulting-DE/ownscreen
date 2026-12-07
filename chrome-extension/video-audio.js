import { inRanges, mergeRanges } from './video-timeline.js';

export function playbackPlan(segments, speed, speech, pausesOnly) {
  const plan = [];
  let duration = 0;
  for (const segment of segments) {
    const talking = pausesOnly ? mergeRanges(speech, segment.start, segment.end) : [];
    let start = segment.start;
    const add = (end, rate) => {
      if (end <= start) return;
      plan.push({ start, end, rate, offset: duration });
      duration += (end - start) / rate;
      start = end;
    };
    for (const range of talking) { add(range.start, speed); add(range.end, 1); }
    add(segment.end, speed);
  }
  return { plan, duration };
}

export function playbackPart(time, plan) {
  let low = 0, high = plan.length;
  while (low < high) {
    const index = (low + high) >>> 1;
    if (plan[index].end <= time) low = index + 1;
    else high = index;
  }
  return plan[low]?.start <= time ? plan[low] : null;
}

export function editedTime(time, plan) {
  const part = playbackPart(time, plan);
  return part ? part.offset + (time - part.start) / part.rate : null;
}

export function sourceTime(time, plan) {
  const part = plan.find(item => time < item.offset + (item.end - item.start) / item.rate);
  return part ? part.start + (time - part.offset) * part.rate : plan.at(-1)?.end;
}

// The sound chain shared by the real-time and the fast export: optional
// low-cut filter and loudness compressor, then a gain node for volume and mutes.
export function audioChain(audio, input, options) {
  const gain = audio.createGain();
  if (options?.noise) {
    const filter = audio.createBiquadFilter();
    filter.type = 'highpass'; filter.frequency.value = 100;
    input.connect(filter); input = filter;
  }
  if (options?.normalize) {
    const compressor = audio.createDynamicsCompressor();
    compressor.threshold.value = -23; compressor.ratio.value = 5;
    input.connect(compressor); input = compressor;
  }
  input.connect(gain);
  return gain;
}
// Background music, decoded at the context's sample rate.
export async function readMusic(audio, musicFile) {
  if (musicFile.size > 40 * 1024 ** 2) throw new Error('Wähle eine Audiodatei bis 40 MB.');
  return audio.decodeAudioData(await musicFile.arrayBuffer()).catch(() => {
    throw new Error('Die Musikdatei konnte nicht gelesen werden.');
  });
}
// The music level at a source time: lower while someone speaks when ducking is on.
export const musicLevel = (options, time) => options.musicVolume * (options.duck && inRanges(time, options.speech) ? .25 : 1);

export async function exportAudio({ audio, video, destination, edit, musicFile }) {
  const options = edit.audio, gain = audioChain(audio, audio.createMediaElementSource(video), options);
  gain.connect(destination);
  let music, level, playingAt = -1;
  if (musicFile) {
    music = { buffer: await readMusic(audio, musicFile), node: null };
    level = audio.createGain(); level.connect(destination);
  }
  function stopMusic() {
    if (!music?.node) return;
    music.node.stop(); music.node.disconnect(); music.node = null;
  }
  return {
    gain: gain.gain,
    volume: options?.volume ?? 1,
    music(time, outputTime) {
      if (!music) return;
      level.gain.setTargetAtTime(musicLevel(options, time), audio.currentTime, .03);
      if (!music.node || Math.abs(outputTime - (audio.currentTime - playingAt)) > .2) {
        stopMusic();
        const node = audio.createBufferSource();
        node.buffer = music.buffer; node.loop = true; node.connect(level);
        node.start(0, outputTime % music.buffer.duration);
        music.node = node; playingAt = audio.currentTime - outputTime;
      }
    },
    stopMusic
  };
}
