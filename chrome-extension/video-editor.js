import { ExtensionStore, finalizeWebm, recordingMimeType, supportedRecordingFormats, safeFilename } from './capture-core.js';
import { inRanges, keptSegments, mergeRanges, outputTime, segmentsLength } from './video-timeline.js';
import { createTrimmer } from './video-trimmer.js';
import { containBox, normalizeCrop } from './video-crop.js';
import { createCropper } from './video-cropper.js';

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
  const segments = end > start ? keptSegments(start, end, input.cuts) : [], length = segmentsLength(segments);
  if (!(length >= .1)) throw new Error('Der Ausschnitt muss mindestens 0,1 Sekunden lang sein und vor dem Ende beginnen.');
  const mutes = mergeRanges(input.mutes, start, end);
  const timed = item => ({ ...item, start: clamp(finite(item.start), 0, length), end: clamp(finite(item.end, length), 0, length) });
  const caption = timed({ ...input.caption, text: String(input.caption?.text || '').trim().slice(0, 500), fontSize: clamp(finite(input.caption?.fontSize, 32), 12, 160) });
  if (caption.text && caption.end <= caption.start) throw new Error('Die Endzeit des Textes muss nach seiner Startzeit liegen.');
  const shapes = (input.shapes || []).slice(0, 20).map(shape => timed({
    ...shape, type: ['rectangle', 'arrow', 'redact'].includes(shape.type) ? shape.type : 'rectangle',
    color: /^#[0-9a-f]{6}$/i.test(shape.color || '') ? shape.color : '#ef4444',
    x: clamp(finite(shape.x, 10), 0, 99), y: clamp(finite(shape.y, 10), 0, 99),
    width: clamp(finite(shape.width, 30), 1, 100), height: clamp(finite(shape.height, 20), 1, 100),
  }));
  for (const shape of shapes) if (shape.end <= shape.start) throw new Error('Die Endzeit einer Markierung muss nach ihrer Startzeit liegen.');
  const crop = size ? normalizeCrop(input.crop, size) : null, scale = ['1080', '720'].includes(input.scale) ? input.scale : 'source';
  return { start, end, segments, mutes, duration: length, crop, scale, caption, shapes, format: ['mp4', 'webm', 'auto'].includes(input.format) ? input.format : 'auto' };
}
// The size of the exported copy: the crop (or the whole video), scaled down to
// 1080 or 720 lines when that resolution is chosen and the crop is larger.
export function outputSize(edit, size) {
  const source = edit.crop || size, lines = { 1080: 1080, 720: 720 }[edit.scale];
  if (!lines || source.height <= lines) return { width: source.width, height: source.height };
  return { width: Math.round(source.width * lines / source.height / 2) * 2, height: lines };
}
export function drawVideoOverlays(context, edit, time) {
  const width = context.canvas.width, height = context.canvas.height;
  for (const shape of edit.shapes) {
    if (time < shape.start || time >= shape.end) continue;
    const x = width * shape.x / 100, y = height * shape.y / 100, w = Math.min(width - x, width * shape.width / 100), h = Math.min(height - y, height * shape.height / 100);
    context.save(); context.strokeStyle = shape.color; context.fillStyle = shape.type === 'redact' ? '#000' : shape.color; context.lineWidth = Math.max(3, width / 250); context.lineCap = 'round'; context.lineJoin = 'round';
    if (shape.type === 'redact') context.fillRect(Math.floor(x), Math.floor(y), Math.ceil(w), Math.ceil(h));
    else if (shape.type === 'rectangle') context.strokeRect(x, y, w, h);
    else {
      const endX = x + w, endY = y + h, angle = Math.atan2(h, w), head = Math.max(14, width / 45);
      context.beginPath(); context.moveTo(x, y); context.lineTo(endX, endY); context.stroke(); context.beginPath(); context.moveTo(endX - head * Math.cos(angle - Math.PI / 6), endY - head * Math.sin(angle - Math.PI / 6)); context.lineTo(endX, endY); context.lineTo(endX - head * Math.cos(angle + Math.PI / 6), endY - head * Math.sin(angle + Math.PI / 6)); context.stroke();
    }
    context.restore();
  }
  if (edit.caption.text && time >= edit.caption.start && time < edit.caption.end) {
    context.save(); const fontSize = edit.caption.fontSize; context.font = `600 ${fontSize}px system-ui,sans-serif`; context.textBaseline = 'top'; context.textAlign = 'center';
    // Wrap editable text to the export width, including explicit line breaks.
    const lines = [];
    for (const paragraph of edit.caption.text.split('\n')) {
      let line = ''; for (const word of paragraph.split(/\s+/)) { const next = line ? line + ' ' + word : word; if (line && context.measureText(next).width > width * .86) { lines.push(line); line = word; } else line = next; } lines.push(line);
    }
    const selected = lines.slice(0, 8), lineHeight = fontSize * 1.3, boxHeight = selected.length * lineHeight + 20, y = Math.max(10, height - boxHeight - height * .04);
    context.fillStyle = 'rgba(0,0,0,.78)'; context.fillRect(width * .05, y, width * .9, boxHeight); context.fillStyle = '#fff'; selected.forEach((line, index) => context.fillText(line, width / 2, y + 10 + index * lineHeight, width * .86)); context.restore();
  }
}

// Real-time local export. Audio is copied from the original media element into
// the recorder through WebAudio, so trimming and overlays preserve its sound.
// Between kept parts the recorder pauses while the video seeks past a cut, so
// the copy runs on without a gap. Muted parts lower a gain node to silence.
// The export element is private; the user's preview and original stay intact.
// LOOKAHEAD: how early part ends and mute edges are scheduled. EDGE: tolerance
// for a frame time that lands on the end of a kept part.
const LOOKAHEAD = .06, EDGE = .001;
export async function exportVideoEdit({ objectUrl, edit, signal, onProgress = () => {} }) {
  if (!globalThis.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) throw new Error('Dieser Browser unterstützt den lokalen Videoexport nicht. Öffne das Video im Screen Recorder.');
  if (signal?.aborted) throw new DOMException('Export abgebrochen', 'AbortError');
  const video = document.createElement('video'); video.playsInline = true; video.preload = 'auto'; video.src = objectUrl;
  video.style.cssText = 'position:fixed;left:-10000px;width:1px;height:1px;pointer-events:none'; document.body.append(video);
  const audio = new AudioContext(), destination = audio.createMediaStreamDestination();
  const silentSource = audio.createConstantSource(), silentGain = audio.createGain(); silentGain.gain.value = 0;
  silentSource.connect(silentGain); silentGain.connect(destination); silentSource.start();
  let stream, recorder, frameHandle, poll, timeout, finished = false, abortHandler;
  const chunks = [];
  const audioStart = audio.resume();
  try {
    if (video.readyState < 2) await waitFor(video, 'loadeddata');
    if (!video.videoWidth || !video.videoHeight || video.videoWidth * video.videoHeight > 33554432) throw new Error('Die Videoauflösung ist für den lokalen Export zu groß. Öffne es im Screen Recorder.');
    const segments = edit.segments?.length ? edit.segments : [{ start: edit.start, end: edit.end }], mutes = edit.mutes || [];
    if (Math.abs(video.currentTime - segments[0].start) > .001) { const seeked = waitFor(video, 'seeked'); video.currentTime = segments[0].start; await seeked; }
    const output = document.createElement('canvas'), size = outputSize(edit, { width: video.videoWidth, height: video.videoHeight }); output.width = size.width; output.height = size.height;
    const area = edit.crop || { x: 0, y: 0, width: video.videoWidth, height: video.videoHeight };
    const context = output.getContext('2d', { alpha: false });
    const source = audio.createMediaElementSource(video), gain = audio.createGain(); source.connect(gain); gain.connect(destination); await audioStart;
    // Mute edges are scheduled on the audio clock shortly before they play, so
    // they land within milliseconds instead of at the next video frame.
    const edges = mutes.flatMap(range => [{ time: range.start, level: 0 }, { time: range.end, level: 1 }]);
    let nextEdge = 0;
    const resetMutes = time => { gain.gain.cancelScheduledValues(audio.currentTime); gain.gain.setValueAtTime(inRanges(time, mutes) ? 0 : 1, audio.currentTime); nextEdge = edges.findIndex(edge => edge.time > time); if (nextEdge < 0) nextEdge = edges.length; };
    const followMutes = (time, end) => { while (nextEdge < edges.length && edges[nextEdge].time < end && edges[nextEdge].time - time < LOOKAHEAD) { gain.gain.setValueAtTime(edges[nextEdge].level, audio.currentTime + Math.max(0, edges[nextEdge].time - time)); nextEdge++; } };
    resetMutes(segments[0].start);
    // Bound the canvas output cadence. Manual requestFrame calls can produce
    // near-identical timestamps when a decoded frame arrives just after play().
    stream = output.captureStream(30); for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    const mimeType = recordingMimeType(edit.format);
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6000000, audioBitsPerSecond: 128000 });
    const result = new Promise((resolve, reject) => {
      let failure;
      const finish = error => {
        if (finished) return; finished = true; failure = error; video.pause(); clearInterval(poll); clearTimeout(timeout); clearTimeout(jumpTimer);
        if (frameHandle !== undefined) video.cancelVideoFrameCallback?.(frameHandle);
        if (recorder.state !== 'inactive') recorder.stop(); else error ? reject(error) : resolve();
      };
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => finish(event.error || new Error('Der Videoexport wurde vom Browser beendet.'));
      recorder.onstop = () => failure ? reject(failure) : resolve();
      abortHandler = () => finish(new DOMException('Export abgebrochen', 'AbortError'));
      signal?.addEventListener('abort', abortHandler, { once: true });
      // part: index of the kept part being recorded; before: its start in the copy.
      let part = 0, before = 0, jumping = false, jumpTimer;
      const paint = (time = video.currentTime) => {
        const current = segments[part];
        context.drawImage(video, area.x, area.y, area.width, area.height, 0, 0, output.width, output.height); drawVideoOverlays(context, edit, before + clamp(time - current.start, 0, current.end - current.start));
        onProgress(clamp((before + time - current.start) / edit.duration, 0, 1));
      };
      // At the end of a kept part: finish, or pause the recording and jump over the cut.
      const atPartEnd = (force = false) => {
        if (finished || jumping || !(force || video.currentTime >= segments[part].end - EDGE || video.ended)) return false;
        clearTimeout(jumpTimer); jumpTimer = undefined;
        if (part === segments.length - 1 || video.ended) { finish(); return true; }
        jumping = true; recorder.pause(); video.pause(); before += segments[part].end - segments[part].start; part++;
        waitFor(video, 'seeked').then(() => {
          if (finished) return;
          paint(); resetMutes(segments[part].start); jumping = false; return video.play();
        }).catch(finish);
        video.currentTime = segments[part].start;
        return true;
      };
      // Checked often: schedules the end of the part and mute edges just before they come.
      const watch = () => {
        if (finished || jumping || atPartEnd()) return;
        const time = video.currentTime, end = segments[part].end, left = end - time;
        followMutes(time, end);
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
      const hold = () => { if (recorder.state === 'recording') recorder.pause(); };
      const run = () => { if (!finished && !jumping && recorder.state === 'paused') recorder.resume(); };
      video.addEventListener('waiting', hold); video.addEventListener('playing', run);
      recorder.start(); recorder.pause(); paint(); frameHandle = video.requestVideoFrameCallback(draw);
      video.play().catch(finish);
      video.addEventListener('ended', () => { if (!jumping) finish(); });
      poll = setInterval(watch, 10);
      timeout = setTimeout(() => finish(new Error('Der Export wurde unterbrochen. Das Original ist weiterhin verfügbar.')), Math.max(30000, edit.duration * 2000 + 10000));
      if (signal?.aborted) abortHandler();
    });
    await result; onProgress(1);
    const blob = new Blob(chunks, { type: recorder.mimeType || mimeType });
    if (!blob.size) throw new Error('Der Browser hat keine Videodaten erzeugt. Das Original ist weiterhin verfügbar.');
    const durationMs = Math.round(edit.duration * 1000), finalized = await finalizeWebm(blob, durationMs);
    return { blob: finalized, mimeType: finalized.type, width: output.width, height: output.height, durationMs };
  } finally {
    finished = true; clearInterval(poll); clearTimeout(timeout); if (frameHandle !== undefined) video.cancelVideoFrameCallback?.(frameHandle);
    signal?.removeEventListener('abort', abortHandler); video.pause(); video.removeAttribute('src'); video.load(); video.remove();
    for (const track of stream?.getTracks() || []) track.stop(); silentSource.stop(); silentSource.disconnect(); silentGain.disconnect(); await audio.close().catch(() => {});
  }
}

export async function initVideoEditor({ video, recording, objectUrl, onStatus, openCloud, openAI }) {
  const host = document.getElementById('videoMain');
  const stage = document.createElement('div'); stage.className = 'video-stage'; video.replaceWith(stage); stage.append(video);
  const overlay = document.createElement('canvas'); overlay.id = 'videoOverlayCanvas'; overlay.setAttribute('aria-label', 'Vorschau der Video-Markierungen'); stage.append(overlay);
  const controls = document.createElement('div'); controls.className = 'video-edit-controls'; controls.innerHTML = `
    <div class="video-edit-heading"><h2>Video bearbeiten</h2><div class="video-heading-actions"><span>Original bleibt erhalten</span><button id="videoTranscriptButton" class="button secondary" type="button">Transkript &amp; Untertitel</button></div></div>
    <div id="videoTrimmerSlot"></div>
    <details class="video-edit-details"><summary>Text einblenden</summary><div class="video-caption-fields"><label>Text <textarea id="videoCaptionText" rows="2" maxlength="500" placeholder="Optionaler Text im Video"></textarea></label><div class="video-timing-row"><label>Ab Sek. <input id="videoCaptionStart" type="number" min="0" step="0.1" value="0"></label><label>Bis Sek. <input id="videoCaptionEnd" type="number" min="0" step="0.1"></label><label>Schriftgröße <select id="videoCaptionSize"><option>24</option><option selected>32</option><option>48</option><option>64</option></select></label></div></div></details>
    <details class="video-edit-details"><summary>Markierungen und Schwärzung</summary><div class="video-shape-fields"><label>Markierung <select id="videoShapeType"><option value="none">Keine neue Markierung</option><option value="rectangle">Rahmen</option><option value="arrow">Pfeil</option><option value="redact">Schwärzen</option></select></label><label>Farbe <input id="videoShapeColor" type="color" value="#ef4444"></label><div class="video-timing-row"><label>Ab Sek. <input id="videoShapeStart" type="number" min="0" step="0.1" value="0"></label><label>Bis Sek. <input id="videoShapeEnd" type="number" min="0" step="0.1"></label></div><div class="video-timing-row"><label>Links (%) <input id="videoShapeX" type="number" min="0" max="99" value="10"></label><label>Oben (%) <input id="videoShapeY" type="number" min="0" max="99" value="10"></label><label>Breite (%) <input id="videoShapeWidth" type="number" min="1" max="100" value="30"></label><label>Höhe (%) <input id="videoShapeHeight" type="number" min="1" max="100" value="20"></label></div><button id="addVideoShapeButton" class="button secondary" type="button">Markierung hinzufügen</button><div id="videoShapeList" class="video-shape-list"></div></div></details>
    <p class="muted">Text- und Markierungszeiten beziehen sich auf den gewählten Ausschnitt. Der Export läuft lokal in Echtzeit; lasse diesen Tab dabei geöffnet.</p>
    <div class="video-export-row"><label>Format <select id="videoExportFormat"><option value="auto">Automatisch</option></select></label><button id="exportVideoButton" class="button primary" type="button">Bearbeitete Kopie exportieren</button><button id="cancelVideoExportButton" class="button secondary" type="button" hidden>Export abbrechen</button><progress id="videoExportProgress" max="1" value="0" hidden aria-label="Videoexport-Fortschritt"></progress></div>
    <p id="videoEditStatus" class="status" role="status" aria-live="polite">Start und Ende festlegen oder optionale Markierungen hinzufügen.</p>
    <div id="videoExportResult" class="video-export-result" hidden><span>Bearbeitete Kopie ist in deinen Browser-Aufnahmen gespeichert.</span><button id="downloadEditedVideoButton" class="button secondary" type="button">Kopie herunterladen</button><button id="analyzeEditedVideoButton" class="button secondary" type="button">KI für diese Kopie</button><button id="shareEditedVideoButton" class="button primary" type="button">Kopie online speichern &amp; teilen</button></div>`;
  host.append(controls);
  const $ = id => controls.querySelector('#' + id);
  $('shareEditedVideoButton').hidden = !openCloud;
  if (!openCloud) $('videoTranscriptButton').textContent = 'Transkript';
  for (const format of supportedRecordingFormats()) $('videoExportFormat').append(new Option(format.toUpperCase(), format));
  if (video.readyState < 1) await waitFor(video, 'loadedmetadata');
  const duration = Number.isFinite(video.duration) ? video.duration : recording.durationMs / 1000;
  if (!(duration > 0)) { controls.hidden = true; onStatus('Das Video kann im Screen Recorder bearbeitet werden.'); return; }
  const trimmer = createTrimmer({ video, duration, objectUrl, onChange: () => changed() }); $('videoTrimmerSlot').replaceWith(trimmer.element);
  // Cropping needs the picture size; a recording without a picture has none.
  const size = video.videoWidth && video.videoHeight ? { width: video.videoWidth, height: video.videoHeight } : null;
  const cropper = size && createCropper({ video, stage, size, outputSize, onChange: () => changed(), onLayout: () => drawPreview(), onStatus: text => { $('videoEditStatus').textContent = text; } });
  if (cropper) controls.querySelector('.video-edit-details').before(cropper.element);
  $('videoCaptionEnd').value = duration.toFixed(2); $('videoShapeEnd').value = duration.toFixed(2);
  for (const element of controls.querySelectorAll('input[type=number]')) if (!/Shape(?:X|Y|Width|Height)$|^videoCrop/.test(element.id)) element.max = duration;
  let shapes = [], abort, edited, exporting = false;
  const shape = () => ({ type: $('videoShapeType').value, color: $('videoShapeColor').value, x: $('videoShapeX').value, y: $('videoShapeY').value, width: $('videoShapeWidth').value, height: $('videoShapeHeight').value, start: $('videoShapeStart').value, end: $('videoShapeEnd').value });
  const settings = () => normalizeVideoEdit({ ...trimmer.value(), crop: cropper?.value(), scale: cropper?.scale(), format: $('videoExportFormat').value,
    caption: { text: $('videoCaptionText').value, start: $('videoCaptionStart').value, end: $('videoCaptionEnd').value, fontSize: finite($('videoCaptionSize').value, 32) },
    shapes: [...shapes, ...($('videoShapeType').value !== 'none' ? [shape()] : [])] }, duration, size);
  // The preview canvas lies over the cropped part of the picture and has the copy's
  // pixel size, so text and marks look as they will in the copy.
  function drawPreview() {
    const edit = (() => { try { return settings(); } catch { return null; } })();
    const out = size && edit ? outputSize(edit, size) : { width: video.videoWidth, height: video.videoHeight };
    overlay.width = out.width; overlay.height = out.height;
    if (size && video.clientWidth) {
      const picture = containBox(video.clientWidth, video.clientHeight, size.width, size.height), area = edit?.crop || { x: 0, y: 0, ...size }, k = picture.width / size.width;
      Object.assign(overlay.style, { left: `${picture.left + area.x * k}px`, top: `${picture.top + area.y * k}px`, width: `${area.width * k}px`, height: `${area.height * k}px` });
    }
    // Text and marks follow the time in the edited copy, so nothing shows during a cut part.
    try { const edit = settings(), time = outputTime(video.currentTime, edit.segments); $('videoClipDuration').textContent = ''; if (time !== null) drawVideoOverlays(overlay.getContext('2d'), edit, time); }
    catch (error) { $('videoClipDuration').textContent = error.message; }
  }
  function changed() { drawPreview(); if (edited) $('videoEditStatus').textContent = 'Einstellungen geändert. Exportiere erneut, um sie in der Kopie zu übernehmen.'; }
  controls.addEventListener('input', changed); controls.addEventListener('change', changed);
  const onTimeUpdate = drawPreview;
  video.addEventListener('timeupdate', onTimeUpdate);
  video.addEventListener('seeked', drawPreview); video.addEventListener('loadeddata', drawPreview);
  $('previewVideoEditButton').onclick = async () => { try { settings(); await trimmer.preview(); } catch (error) { $('videoEditStatus').textContent = error.message; } };
  function renderShapes() {
    $('videoShapeList').replaceChildren(); shapes.forEach((item, index) => { const row = document.createElement('div'); row.className = 'video-shape-row'; const text = document.createElement('span'); text.textContent = `${index + 1}. ${{ rectangle: 'Rahmen', arrow: 'Pfeil', redact: 'Schwärzung' }[item.type]} · ${item.start}–${item.end} Sek.`; const button = document.createElement('button'); button.className = 'tool'; button.type = 'button'; button.textContent = 'Entfernen'; button.onclick = () => { shapes.splice(index, 1); renderShapes(); drawPreview(); }; row.append(text, button); $('videoShapeList').append(row); });
  }
  $('addVideoShapeButton').onclick = () => {
    try { if ($('videoShapeType').value === 'none') throw new Error('Wähle zuerst Rahmen, Pfeil oder Schwärzen.'); if (shapes.length >= 20) throw new Error('Du kannst höchstens 20 Markierungen hinzufügen.'); settings(); shapes.push(shape()); $('videoShapeType').value = 'none'; renderShapes(); changed(); }
    catch (error) { $('videoEditStatus').textContent = error.message; }
  };
  function lock(locked) { exporting = locked; for (const element of controls.querySelectorAll('input,textarea,select,button')) element.disabled = locked; trimmer.setDisabled(locked); cropper?.setDisabled(locked); $('cancelVideoExportButton').disabled = false; $('cancelVideoExportButton').hidden = !locked; $('videoExportProgress').hidden = !locked; video.controls = !locked && !cropper?.isOpen(); }
  $('exportVideoButton').onclick = async () => {
    if (exporting) return;
    let edit; try { edit = settings(); } catch (error) { $('videoEditStatus').textContent = error.message; return; }
    video.pause(); abort = new AbortController(); lock(true); $('videoEditStatus').textContent = 'Video wird lokal exportiert. Das Original bleibt unverändert.';
    try {
      const result = await exportVideoEdit({ objectUrl, edit, signal: abort.signal, onProgress: value => { $('videoExportProgress').value = value; $('videoEditStatus').textContent = `Lokaler Export · ${Math.round(value * 100)} %`; } });
      if (abort.signal.aborted) throw new DOMException('Export abgebrochen', 'AbortError');
      const { blob, ...metadata } = result;
      edited = await ExtensionStore.putBlob({ name: `${recording.name || 'Video'} – bearbeitet`, kind: 'video', ...metadata, mimeType: blob.type, sourceId: recording.id, saveDestination: 'local', videoEdit: edit }, blob);
      $('videoExportResult').hidden = false;
      $('videoEditStatus').textContent = 'Bearbeitete Kopie lokal gespeichert.';
    } catch (error) { $('videoEditStatus').textContent = error.name === 'AbortError' ? 'Export abgebrochen. Das Original bleibt verfügbar.' : `Export fehlgeschlagen: ${error.message}`; }
    finally { lock(false); }
  };
  $('cancelVideoExportButton').onclick = () => abort?.abort();
  $('downloadEditedVideoButton').onclick = async () => { if (!edited) return; try { const url = URL.createObjectURL(await ExtensionStore.blob(edited.id)); await chrome.downloads.download({ url, filename: safeFilename(edited), saveAs: true }); setTimeout(() => URL.revokeObjectURL(url), 60000); } catch (error) { $('videoEditStatus').textContent = error.message; } };
  $('shareEditedVideoButton').onclick = async () => { if (!edited || !openCloud) return; try { await openCloud(edited.id); } catch (error) { $('videoEditStatus').textContent = error.message; } };
  const showAI = async (id, mode) => { try { await openAI(id, mode); $('videoEditStatus').textContent = 'KI-Assistent geöffnet. Wähle dort die gewünschte Funktion.'; } catch (error) { $('videoEditStatus').textContent = error.message; } };
  $('videoTranscriptButton').onclick = () => showAI(recording.id, 'transcript');
  $('analyzeEditedVideoButton').onclick = () => edited && showAI(edited.id, 'analyze');
  const beforeUnload = event => { if (exporting) { event.preventDefault(); event.returnValue = ''; } };
  const onPageHide = () => abort?.abort();
  window.addEventListener('beforeunload', beforeUnload); window.addEventListener('pagehide', onPageHide); drawPreview();
  return { dispose() { abort?.abort(); video.pause(); trimmer.dispose(); cropper?.dispose(); controls.remove(); stage.replaceWith(video); video.removeEventListener('timeupdate', onTimeUpdate); video.removeEventListener('seeked', drawPreview); video.removeEventListener('loadeddata', drawPreview); window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('pagehide', onPageHide); } };
}
