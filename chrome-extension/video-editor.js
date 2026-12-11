import { ExtensionStore, audioRecordingMimeType, finalizeWebm, recordingMimeType } from './capture-core.js';
import { inRanges, keptSegments, mergeRanges, segmentsLength } from './video-timeline.js';
import { createTrimmer } from './video-trimmer.js';
import { normalizeCrop } from './video-crop.js';
import { createCropper } from './video-cropper.js';
import { DEFAULT_TEXT_SIZE, captionCues, drawText, textStyle } from './video-text.js';
import { editedTime, exportAudio, playbackPart, playbackPlan } from './video-audio.js';
import { trackedPosition } from './video-motion.js';
import { mountVideoEditor } from './video-editor-panel.js';
import { canExportFast, exportVideoFast } from './video-fast-export.js';

const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const waitFor = (element, event, timeout = 15000) => new Promise((resolve, reject) => {
  const clear = () => { clearTimeout(timer); element.removeEventListener(event, success); element.removeEventListener('error', failure); };
  const success = () => { clear(); resolve(); }, failure = () => { clear(); reject(new Error('Das Video konnte nicht gelesen werden.')); };
  const timer = setTimeout(() => { clear(); reject(new Error('Das Video antwortet nicht. Öffne es erneut.')); }, timeout);
  element.addEventListener(event, success, { once: true }); element.addEventListener('error', failure, { once: true });
});
// size: the video's width and height in pixels; without it the edit has no crop.
export function normalizeVideoEdit(input, duration, size) {
  if (!(duration > 0) || !Number.isFinite(duration)) throw new Error('Für die Bearbeitung wird eine gültige Videodauer benötigt.');
  const start = clamp(finite(input.start), 0, duration), end = clamp(finite(input.end, duration), 0, duration);
  const segments = end > start ? keptSegments(start, end, input.cuts) : [];
  const speech = mergeRanges(input.audio?.speech, 0, duration);
  const audio = {
    speech, speed: [.75, 1, 1.25, 1.5, 2].includes(input.audio?.speed) ? input.audio.speed : 1,
    volume: clamp(finite(input.audio?.volume, 1), 0, 2), musicVolume: clamp(finite(input.audio?.musicVolume, .2), 0, 1),
    noise: Boolean(input.audio?.noise), normalize: Boolean(input.audio?.normalize), duck: Boolean(input.audio?.duck)
  };
  if ((input.audio?.pausesOnly && audio.speed !== 1 || audio.duck) && !speech.length)
    throw new Error('Erstelle ein Transkript für Sprechpausen oder automatische Musikabsenkung.');
  const { plan, duration: length } = playbackPlan(segments, audio.speed, speech, input.audio?.pausesOnly);
  const sourceLength = segmentsLength(segments);
  if (!(sourceLength >= .1) || !(length >= .1)) throw new Error('Der Ausschnitt muss mindestens 0,1 Sekunden lang sein und vor dem Ende beginnen.');
  const mutes = mergeRanges(input.mutes, start, end);
  const timed = item => ({ ...item, start: clamp(finite(item.start), 0, length), end: clamp(finite(item.end, length), 0, length) });
  const caption = item => timed({ text: String(item?.text || '').trim().slice(0, 500), start: item?.start, end: item?.end,
    fontSize: clamp(finite(item?.fontSize, DEFAULT_TEXT_SIZE), 12, 160), style: textStyle({ fontSize: item?.fontSize, ...item?.style }) });
  const legacyCaption = caption(input.caption);
  const captions = [...(input.captions || []).slice(0, 20).map(caption), legacyCaption].filter(item => item.text);
  if (captions.some(item => item.end <= item.start)) throw new Error('Die Endzeit des Textes muss nach seiner Startzeit liegen.');
  const shapes = (input.shapes || []).slice(0, 21).map(shape => timed({
    ...shape, blur: clamp(finite(shape.blur, 16), 4, 40), type: ['rectangle', 'arrow', 'redact', 'blur'].includes(shape.type) ? shape.type : 'rectangle',
    color: /^#[0-9a-f]{6}$/i.test(shape.color || '') ? shape.color : '#ef4444',
    x: clamp(finite(shape.x, 10), 0, 99), y: clamp(finite(shape.y, 10), 0, 99),
    width: clamp(finite(shape.width, 30), 1, 100), height: clamp(finite(shape.height, 20), 1, 100),
  }));
  for (const shape of shapes) if (shape.end <= shape.start) throw new Error('Die Endzeit einer Markierung muss nach ihrer Startzeit liegen.');
  const crop = size ? normalizeCrop(input.crop, size) : null, scale = ['1080', '720'].includes(input.scale) ? input.scale : 'source';
  const subtitles = input.subtitles?.burn ? {
    cues: captionCues(input.subtitles.segments, plan, input.subtitles.wordsPerLine, input.subtitles.lines),
    style: textStyle(input.subtitles.style)
  } : null;
  const transitions = { in: Boolean(input.fade?.in), out: Boolean(input.fade?.out), cuts: Boolean(input.fade?.cuts),
    duration: clamp(finite(input.fade?.duration, .5), .1, 3) };
  const joins = segments.slice(1).map(part => editedTime(part.start, plan));
  return { start, end, segments, plan, mutes, duration: length, sourceLength, crop, scale, caption: legacyCaption, captions, shapes, subtitles, audio, transitions, joins, format: ['mp4', 'webm', 'auto'].includes(input.format) ? input.format : 'auto' };
}
// The size of the exported copy: the crop (or the whole video), scaled down to
// 1080 or 720 lines when that resolution is chosen and the crop is larger.
export function outputSize(edit, size) {
  const source = edit.crop || size, lines = { 1080: 1080, 720: 720 }[edit.scale];
  if (!lines || source.height <= lines) return { width: source.width, height: source.height };
  return { width: Math.round(source.width * lines / source.height / 2) * 2, height: lines };
}
export function drawVideoOverlays(context, edit, time, frame, area) {
  const width = context.canvas.width, height = context.canvas.height;
  // Blurring reads the original frame, so draw opaque privacy covers after it.
  for (const shape of edit.shapes) {
    if (shape.type === 'redact') continue;
    if (time < shape.start || time >= shape.end) continue;
    const position = shape.type === 'blur' && trackedPosition(shape.track, time) || shape;
    const x = width * position.x / 100, y = height * position.y / 100, w = Math.min(width - x, width * shape.width / 100), h = Math.min(height - y, height * shape.height / 100);
    context.save(); context.strokeStyle = shape.color; context.fillStyle = shape.color; context.lineWidth = Math.max(3, width / 250); context.lineCap = 'round'; context.lineJoin = 'round';
    if (shape.type === 'blur') {
      if (!frame || !area) { context.restore(); continue; }
      context.beginPath(); context.rect(x, y, w, h); context.clip();
      context.filter = `blur(${shape.blur}px)`;
      context.drawImage(frame, area.x, area.y, area.width, area.height, 0, 0, width, height);
    }
    else if (shape.type === 'rectangle') context.strokeRect(x, y, w, h);
    else {
      const endX = x + w, endY = y + h, angle = Math.atan2(h, w), head = Math.max(14, width / 45);
      context.beginPath(); context.moveTo(x, y); context.lineTo(endX, endY); context.stroke(); context.beginPath(); context.moveTo(endX - head * Math.cos(angle - Math.PI / 6), endY - head * Math.sin(angle - Math.PI / 6)); context.lineTo(endX, endY); context.lineTo(endX - head * Math.cos(angle + Math.PI / 6), endY - head * Math.sin(angle + Math.PI / 6)); context.stroke();
    }
    context.restore();
  }
  for (const shape of edit.shapes) {
    if (shape.type !== 'redact' || time < shape.start || time >= shape.end) continue;
    const left = Math.floor(width * shape.x / 100), top = Math.floor(height * shape.y / 100);
    const right = Math.ceil(width * (shape.x + shape.width) / 100), bottom = Math.ceil(height * (shape.y + shape.height) / 100);
    context.fillStyle = '#000'; context.fillRect(left, top, right - left, bottom - top);
  }
  for (const item of edit.captions || []) drawText(context, item, time);
  const subs = edit.subtitles;
  if (subs) {
    const cue = activeCue(subs, time);
    if (cue) drawText(context, { ...cue, style: subs.style }, time);
  }
  const fade = edit.transitions;
  if (fade) {
    const distance = Math.min(fade.in ? time : Infinity, fade.out ? edit.duration - time : Infinity,
      ...(fade.cuts ? edit.joins.map(join => Math.abs(join - time)) : []));
    if (distance < fade.duration) {
      context.save(); context.fillStyle = '#000'; context.globalAlpha = 1 - clamp(distance / fade.duration, 0, 1);
      context.fillRect(0, 0, width, height); context.restore();
    }
  }
}
function activeCue(subs, time) {
  let low = 0, high = subs.cues.length;
  while (low < high) {
    const at = (low + high) >>> 1;
    if (subs.cues[at].start <= time) low = at + 1;
    else high = at;
  }
  return subs.cues[low - 1]?.end > time ? subs.cues[low - 1] : undefined;
}

// Real-time local export. Audio is copied from the original media element into
// the recorder through WebAudio, so trimming and overlays preserve its sound.
// Between kept parts the recorder pauses while the video seeks past a cut, so
// the copy runs on without a gap. Muted parts lower a gain node to silence.
// The export element is private; the user's preview and original stay intact.
// LOOKAHEAD: how early part ends and mute edges are scheduled. EDGE: tolerance
// for a frame time that lands on the end of a kept part.
const LOOKAHEAD = .06, EDGE = .001;
// Saves the edit into the recording `recordId`: fast with WebCodecs where it
// can, otherwise in real time.
export async function exportVideoEdit(options) {
  const { edit } = options;
  if (canExportFast(edit)) {
    const container = recordingMimeType(edit.format).startsWith('video/mp4') ? 'mp4' : 'webm';
    const result = await exportVideoFast({ ...options, container, outputSize, drawVideoOverlays });
    if (result) return result;
  }
  return exportVideoRealtime(options);
}
async function exportVideoRealtime({ objectUrl, edit, recordId, signal, musicFile, onProgress = () => {} }) {
  if (!globalThis.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) throw new Error('Dieser Browser unterstützt den lokalen Videoexport nicht. Öffne das Video in OwnScreen.');
  if (signal?.aborted) throw new DOMException('Export abgebrochen', 'AbortError');
  const video = document.createElement('video'); video.playsInline = true; video.preload = 'auto'; video.src = objectUrl;
  video.style.cssText = 'position:fixed;left:-10000px;width:1px;height:1px;pointer-events:none'; document.body.append(video);
  const audio = new AudioContext(), destination = audio.createMediaStreamDestination();
  const silentSource = audio.createConstantSource(), silentGain = audio.createGain(); silentGain.gain.value = 0;
  silentSource.connect(silentGain); silentGain.connect(destination); silentSource.start();
  let stream, recorder, frameHandle, poll, timeout, finished = false, abortHandler;
  let writes = Promise.resolve(), bytes = 0;
  const audioStart = audio.resume();
  try {
    if (video.readyState < 2) await waitFor(video, 'loadeddata');
    // An audio recording has no picture: the copy is recorded as sound only.
    const audioOnly = !video.videoWidth || !video.videoHeight;
    if (video.videoWidth * video.videoHeight > 33554432) throw new Error('Die Videoauflösung ist für den lokalen Export zu groß. Öffne es in OwnScreen.');
    const segments = edit.segments?.length ? edit.segments : [{ start: edit.start, end: edit.end }], mutes = edit.mutes || [];
    if (Math.abs(video.currentTime - segments[0].start) > .001) { const seeked = waitFor(video, 'seeked'); video.currentTime = segments[0].start; await seeked; }
    const output = document.createElement('canvas'), size = audioOnly ? { width: 0, height: 0 } : outputSize(edit, { width: video.videoWidth, height: video.videoHeight }); output.width = size.width; output.height = size.height;
    const area = edit.crop || { x: 0, y: 0, width: video.videoWidth, height: video.videoHeight };
    const context = !audioOnly && output.getContext('2d', { alpha: false });
    const audioMix = await exportAudio({ audio, video, destination, edit, musicFile });
    const { gain, volume } = audioMix;
    const plan = edit.plan || playbackPlan(segments, 1, [], false).plan;
    await audioStart;
    signal?.throwIfAborted();
    // Mute edges are scheduled on the audio clock shortly before they play, so
    // they land within milliseconds instead of at the next video frame.
    const edges = mutes.flatMap(range => [{ time: range.start, level: 0 }, { time: range.end, level: volume }]);
    let nextEdge = 0;
    const resetMutes = time => { gain.cancelScheduledValues(audio.currentTime); gain.setValueAtTime(inRanges(time, mutes) ? 0 : volume, audio.currentTime); nextEdge = edges.findIndex(edge => edge.time > time); if (nextEdge < 0) nextEdge = edges.length; };
    const followMutes = (time, end) => { while (nextEdge < edges.length && edges[nextEdge].time < end && edges[nextEdge].time - time < LOOKAHEAD) { gain.setValueAtTime(edges[nextEdge].level, audio.currentTime + Math.max(0, edges[nextEdge].time - time) / video.playbackRate); nextEdge++; } };
    const followRate = time => {
      const rate = playbackPart(time, plan)?.rate || 1;
      if (video.playbackRate !== rate) { video.playbackRate = rate; resetMutes(time); return true; }
    };
    resetMutes(segments[0].start); followRate(segments[0].start);
    // Bound the canvas output cadence. Manual requestFrame calls can produce
    // near-identical timestamps when a decoded frame arrives just after play().
    stream = audioOnly ? new MediaStream() : output.captureStream(30); for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    const mimeType = audioOnly ? audioRecordingMimeType(edit.format) : recordingMimeType(edit.format);
    recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128000, ...(audioOnly ? {} : { videoBitsPerSecond: 6000000 }) });
    const result = new Promise((resolve, reject) => {
      let failure;
      const finish = error => {
        if (finished) return; finished = true; failure = error; video.pause(); audioMix.stopMusic(); clearInterval(poll); clearTimeout(timeout); clearEdges();
        if (frameHandle !== undefined) video.cancelVideoFrameCallback?.(frameHandle);
        if (recorder.state !== 'inactive') recorder.stop(); else error ? reject(error) : resolve();
      };
      recorder.ondataavailable = ({ data }) => {
        if (!data.size || failure) return;
        bytes += data.size;
        writes = writes.then(() => ExtensionStore.append(recordId, data));
        writes.catch(finish);
      };
      recorder.onerror = event => finish(event.error || new Error('Der Videoexport wurde vom Browser beendet.'));
      recorder.onstop = () => failure ? reject(failure) : resolve();
      abortHandler = () => finish(new DOMException('Export abgebrochen', 'AbortError'));
      signal?.addEventListener('abort', abortHandler, { once: true });
      let part = 0, jumping = false, jumpTimer, rateTimer;
      const clearEdges = () => {
        clearTimeout(jumpTimer); jumpTimer = undefined;
        clearTimeout(rateTimer); rateTimer = undefined;
      };
      const paint = (time = video.currentTime) => {
        const copyTime = editedTime(Math.max(time, segments[part].start), plan);
        if (copyTime === null) return;
        if (context) {
          context.drawImage(video, area.x, area.y, area.width, area.height, 0, 0, output.width, output.height);
          drawVideoOverlays(context, edit, copyTime, video, area);
        }
        onProgress(clamp(copyTime / edit.duration, 0, 1));
      };
      // At the end of a kept part: finish, or pause the recording and jump over the cut.
      const atPartEnd = (force = false) => {
        if (finished || jumping || !(force || video.currentTime >= segments[part].end - EDGE || video.ended)) return false;
        clearEdges();
        if (part === segments.length - 1 || video.ended) { finish(); return true; }
        jumping = true; recorder.pause(); video.pause(); audioMix.stopMusic(); part++;
        waitFor(video, 'seeked').then(() => {
          if (finished) return;
          followRate(segments[part].start); paint(); resetMutes(segments[part].start); jumping = false; return video.play();
        }).catch(finish);
        video.currentTime = segments[part].start;
        return true;
      };
      // Checked often: schedules the end of the part and mute edges just before they come.
      const watch = () => {
        if (finished || jumping || atPartEnd()) return;
        const time = video.currentTime, end = segments[part].end, left = end - time;
        if (audioOnly) paint(time);
        if (followRate(time + EDGE)) clearEdges();
        const ratePart = playbackPart(time + EDGE, plan), nextRateTime = ratePart?.end;
        if (rateTimer === undefined && !video.paused && nextRateTime < end && nextRateTime - time < LOOKAHEAD) {
          rateTimer = setTimeout(() => { rateTimer = undefined; watch(); },
            Math.max(1, (nextRateTime - time - EDGE) * 1000 / video.playbackRate));
        }
        followMutes(time, Math.min(end, nextRateTime ?? end));
        const copyTime = editedTime(time, plan);
        if (!video.paused && recorder.state === 'recording' && copyTime !== null) audioMix.music(time, copyTime);
        if (jumpTimer === undefined && left < LOOKAHEAD && !video.paused) jumpTimer = setTimeout(() => atPartEnd(true), Math.max(0, (left - EDGE) * 1000 / video.playbackRate));
      };
      // The frame's own media time decides: a frame from a cut part is never drawn.
      const draw = (now, metadata) => {
        if (finished) return;
        // drawImage takes the newest decoded frame, so both clocks must still be inside the part.
        const time = metadata?.mediaTime ?? video.currentTime;
        if (!jumping) { if (Math.max(time, video.currentTime) >= segments[part].end - EDGE) atPartEnd(true); else paint(time); }
        frameHandle = video.requestVideoFrameCallback(draw);
      };
      // The recording runs only while the video plays: a seek or a wait for data adds no frozen frames.
      const hold = () => { if (recorder.state === 'recording') recorder.pause(); audioMix.stopMusic(); clearEdges(); };
      const run = () => { if (!finished && !jumping && recorder.state === 'paused') recorder.resume(); };
      video.addEventListener('waiting', hold); video.addEventListener('playing', run);
      recorder.start(1000); recorder.pause(); paint(); if (!audioOnly) frameHandle = video.requestVideoFrameCallback(draw);
      video.play().catch(finish);
      video.addEventListener('ended', () => { if (!jumping) finish(); });
      poll = setInterval(watch, 10);
      timeout = setTimeout(() => finish(new Error('Der Export wurde unterbrochen. Das Original ist weiterhin verfügbar.')), Math.max(30000, edit.duration * 2000 + 10000));
      if (signal?.aborted) abortHandler();
    });
    await result;
    await writes;
    signal?.throwIfAborted();
    if (!bytes) throw new Error('Der Browser hat keine Videodaten erzeugt. Das Original ist weiterhin verfügbar.');
    onProgress(1);
    return { mimeType: recorder.mimeType || mimeType, width: output.width, height: output.height, durationMs: Math.round(edit.duration * 1000), ...(audioOnly ? { audioOnly: true } : {}) };
  } finally {
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      recorder.stop();
    }
    await writes.catch(() => {});
    finished = true; clearInterval(poll); clearTimeout(timeout); if (frameHandle !== undefined) video.cancelVideoFrameCallback?.(frameHandle);
    signal?.removeEventListener('abort', abortHandler); video.pause(); video.removeAttribute('src'); video.load(); video.remove();
    for (const track of stream?.getTracks() || []) track.stop(); silentSource.stop(); silentSource.disconnect(); silentGain.disconnect(); await audio.close().catch(() => {});
  }
}

export async function initVideoEditor(options) {
  const { video, recording, onStatus } = options;
  if (video.readyState < 1) await waitFor(video, 'loadedmetadata');
  const duration = Number.isFinite(video.duration) ? video.duration : recording.durationMs / 1000;
  if (!(duration > 0)) { onStatus('Für diese Aufnahme ist keine Videodauer verfügbar.'); return; }
  return mountVideoEditor({ ...options, duration, normalizeVideoEdit, outputSize, drawVideoOverlays, exportVideoEdit, createTrimmer, createCropper });
}
