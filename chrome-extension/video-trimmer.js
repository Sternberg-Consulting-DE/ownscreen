import { audioWindows } from "./audio-windows.js";
// The timeline of the video editor: thumbnails, waveform, trim handles, and
// parts that are cut out or muted. Times are seconds of the original video.
import { inRanges, keptSegments, mergeRanges, nextKeptTime, segmentsLength } from './video-timeline.js';

const MIN_RANGE = .1;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const clock = time => { const t = Math.max(0, time), minutes = Math.floor(t / 60), seconds = t - minutes * 60; return `${minutes}:${seconds < 10 ? '0' : ''}${seconds.toFixed(1)}`; };
const MODES = {
  trim: { hint: 'Ziehe die Griffe auf Anfang und Ende. Grau wird entfernt.' },
  cut: { hint: 'Ziehe auf der Zeitleiste über einen Abschnitt und klicke auf „Abschnitt entfernen“. Wiederhole das für jeden weiteren Schnitt.', apply: 'Abschnitt entfernen', list: 'cuts', name: 'Schnitt' },
  mute: { hint: 'Wähle den Teil ohne Ton und klicke auf „Ton stummschalten“.', apply: 'Ton stummschalten', list: 'mutes', name: 'Stummschaltung' },
};
const WAVE_RATE = 8000;

export function createTrimmer({ video, duration, recording, objectUrl, onChange }) {
  // Without a picture (an audio recording) the timeline shows only the waveform.
  const audioOnly = !video.videoWidth || !video.videoHeight;
  const root = document.createElement('div'); root.className = audioOnly ? 'trimmer trimmer-audio-only' : 'trimmer';
  root.innerHTML = `
    <div class="trimmer-bar">
      <div class="trimmer-modes" role="group" aria-label="Werkzeug">
        <button id="videoModeTrim" class="trimmer-mode" type="button" data-mode="trim" aria-pressed="true"><span class="ico ico-scissors" aria-hidden="true"></span><span>Kürzen</span></button>
        <button id="videoModeCut" class="trimmer-mode" type="button" data-mode="cut" aria-pressed="false"><span class="ico ico-trash" aria-hidden="true"></span><span>Ausschneiden</span></button>
        <button id="videoModeMute" class="trimmer-mode" type="button" data-mode="mute" aria-pressed="false"><span class="ico ico-volume-x" aria-hidden="true"></span><span>Stumm</span></button>
      </div>
      <div class="trimmer-times">
        <button id="previewVideoEditButton" class="trimmer-play" type="button" aria-label="Ausschnitt abspielen" title="Ausschnitt abspielen"><span class="ico ico-play" aria-hidden="true"></span></button>
        <label>Start (Sek.) <input id="videoTrimStart" type="number" min="0" step="0.1" value="0"></label>
        <label>Ende (Sek.) <input id="videoTrimEnd" type="number" min="0.1" step="0.1"></label>
      </div>
      <div class="trimmer-actions">
        <span class="trimmer-length">Neue Länge <b id="videoNewLength"></b></span>
        <button id="videoApplyButton" class="button" type="button" hidden></button>
        <button id="videoUndoButton" class="trimmer-icon" type="button" aria-label="Rückgängig" title="Rückgängig" disabled><span class="ico ico-undo" aria-hidden="true"></span></button>
        <button id="videoRedoButton" class="trimmer-icon" type="button" aria-label="Wiederholen" title="Wiederholen" disabled><span class="ico ico-redo" aria-hidden="true"></span></button>
      </div>
      <small id="videoCutHint" hidden></small>
    </div>
    <div class="trimmer-ruler" aria-hidden="true"></div>
    <div class="trimmer-track" tabindex="0" role="group" aria-label="Zeitleiste" data-mode="trim">
      <canvas class="trimmer-frames" aria-hidden="true"></canvas>
      <canvas class="trimmer-wave" aria-hidden="true"></canvas>
      <div class="trimmer-dim" data-side="start"></div><div class="trimmer-dim" data-side="end"></div>
      <div class="trimmer-parts"></div>
      <div class="trimmer-range"></div>
      <button class="trimmer-handle" type="button" data-edge="start" aria-label="Anfang verschieben"></button>
      <button class="trimmer-handle" type="button" data-edge="end" aria-label="Ende verschieben"></button>
      <div class="trimmer-playhead"></div>
    </div>
    <p class="trimmer-hint"><span id="videoTrimHint"></span> <span id="videoClipDuration"></span></p>`;
  const toolbar = root.querySelector('.trimmer-bar');
  const $ = selector => root.querySelector(selector) || toolbar.querySelector(selector);
  const track = $('.trimmer-track'), frames = $('.trimmer-frames'), wave = $('.trimmer-wave');
  let value = { start: 0, end: duration, cuts: [], mutes: [] }, mode = 'trim', selection = null, past = [], future = [], peaks = null, thumbs = [], drag = null, disposed = false;

  const range = () => mode === 'trim' ? { start: value.start, end: value.end } : selection;
  const percent = time => `${time / duration * 100}%`;
  const place = (element, start, end) => { element.style.left = percent(start); element.style.width = percent(end - start); };
  // A new selection for cutting or muting: two seconds from the playhead, inside the trimmed part.
  const newSelection = () => {
    const length = Math.min(2, Math.max(MIN_RANGE, (value.end - value.start) / 4));
    const start = clamp(video.currentTime, value.start, Math.max(value.start, value.end - length));
    return { start, end: Math.min(value.end, start + length) };
  };
  function remember() { past.push(structuredClone(value)); if (past.length > 100) past.shift(); future = []; }
  function setRange(start, end) {
    start = clamp(start, 0, duration); end = clamp(end, 0, duration);
    if (mode === 'trim') value = { ...value, start, end }; else selection = { start, end };
    render(); onChange();
  }

  function render() {
    const current = range(), config = MODES[mode];
    for (const button of toolbar.querySelectorAll('.trimmer-mode')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    track.dataset.mode = mode;
    for (const [id, time] of [['#videoTrimStart', current.start], ['#videoTrimEnd', current.end]]) {
      const input = $(id); if (document.activeElement !== input) input.value = String(Math.round(time * 100) / 100);
    }
    $('.trimmer-dim[data-side=start]').style.width = percent(value.start);
    $('.trimmer-dim[data-side=end]').style.left = percent(value.end);
    place($('.trimmer-range'), current.start, current.end);
    $('.trimmer-handle[data-edge=start]').style.left = percent(current.start);
    $('.trimmer-handle[data-edge=end]').style.left = percent(current.end);
    const segments = keptSegments(value.start, value.end, value.cuts);
    $('#videoNewLength').textContent = clock(segmentsLength(segments));
    $('#videoTrimHint').textContent = mode === 'cut' ? '' : config.hint;
    $('#videoCutHint').hidden = mode !== 'cut';
    $('#videoCutHint').textContent = mode === 'cut' ? config.hint : '';
    $('#videoApplyButton').hidden = !config.apply; $('#videoApplyButton').textContent = config.apply || '';
    $('#videoApplyButton').className = `button ${mode === 'cut' ? 'danger-fill' : 'mute-fill'}`;
    $('#videoUndoButton').disabled = !past.length; $('#videoRedoButton').disabled = !future.length;
    const parts = $('.trimmer-parts'); parts.replaceChildren();
    for (const kind of ['cuts', 'mutes']) value[kind].forEach((part, index) => {
      const element = document.createElement('div'); element.className = `trimmer-part ${kind}`; place(element, part.start, part.end);
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'trimmer-part-remove';
      remove.setAttribute('aria-label', `${kind === 'cuts' ? MODES.cut.name : MODES.mute.name} ${clock(part.start)}–${clock(part.end)} zurücknehmen`); remove.title = remove.getAttribute('aria-label');
      remove.innerHTML = '<span class="ico ico-x" aria-hidden="true"></span>';
      remove.onclick = () => { remember(); value = { ...value, [kind]: value[kind].filter((_, other) => other !== index) }; render(); onChange(); };
      element.append(remove); parts.append(element);
    });
    renderPlayhead(); drawWave();
  }
  function renderPlayhead() { $('.trimmer-playhead').style.left = percent(clamp(video.currentTime, 0, duration)); }

  function resizeCanvas(canvas) {
    const ratio = devicePixelRatio || 1, width = Math.round(canvas.clientWidth * ratio), height = Math.round(canvas.clientHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    return canvas.getContext('2d');
  }
  function drawWave() {
    const context = resizeCanvas(wave), { width, height } = wave; context.clearRect(0, 0, width, height);
    const styles = getComputedStyle(root), kept = styles.getPropertyValue('--wave-kept').trim(), removed = styles.getPropertyValue('--wave-removed').trim(), muted = styles.getPropertyValue('--wave-muted').trim();
    const bar = Math.max(2, Math.round(3 * (devicePixelRatio || 1))), count = Math.floor(width / bar);
    for (let index = 0; index < count; index++) {
      const time = (index + .5) / count * duration, inMute = inRanges(time, value.mutes);
      const level = peaks ? peaks[Math.min(peaks.length - 1, Math.floor(index / count * peaks.length))] : 0;
      const size = inMute ? 2 : Math.max(2, level * height * .9);
      context.fillStyle = inMute ? muted : time >= value.start && time <= value.end && !inRanges(time, value.cuts) ? kept : removed;
      context.fillRect(index * bar, (height - size) / 2, bar - 1, size);
    }
  }
  function drawFrames() {
    const context = resizeCanvas(frames), { width, height } = frames; context.fillStyle = '#0f1115'; context.fillRect(0, 0, width, height);
    if (!thumbs.length) return;
    const slot = width / thumbs.length;
    thumbs.forEach((image, index) => { if (!image) return; const scale = Math.max(slot / image.width, height / image.height), w = image.width * scale, h = image.height * scale; context.save(); context.beginPath(); context.rect(index * slot, 0, slot - 1, height); context.clip(); context.drawImage(image, index * slot + (slot - w) / 2, (height - h) / 2, w, h); context.restore(); });
  }

  // Thumbnails come from a private video element, so the preview never jumps.
  async function loadThumbnails() {
    const source = document.createElement('video'); source.muted = true; source.preload = 'auto'; source.src = objectUrl;
    try {
      await new Promise((resolve, reject) => { source.onloadeddata = resolve; source.onerror = reject; });
      const count = Math.max(4, Math.min(16, Math.round(frames.clientWidth / (frames.clientHeight * 16 / 9)) || 8));
      thumbs = Array(count).fill(null);
      for (let index = 0; index < count && !disposed; index++) {
        source.currentTime = Math.min(duration - .05, (index + .5) / count * duration);
        await new Promise((resolve, reject) => { source.onseeked = resolve; source.onerror = reject; });
        const image = document.createElement('canvas'); image.height = 90; image.width = Math.round(90 * source.videoWidth / source.videoHeight) || 160;
        image.getContext('2d').drawImage(source, 0, 0, image.width, image.height); thumbs[index] = image; drawFrames();
      }
    } catch { /* No thumbnails: the strip stays dark. */ }
    finally { source.removeAttribute('src'); source.load(); }
  }
  const waveform = new AbortController();
  async function loadWaveform() {
    try {
      if (!(recording?.bytes > 0)) return;
      const levels = new Float32Array(600);
      let loudest = 0;
      for await (const { samples, offset } of audioWindows(recording, { sampleRate: WAVE_RATE, signal: waveform.signal })) {
        for (let index = 0; index < samples.length; index++) {
          const bucket = Math.min(levels.length - 1, Math.floor((offset + index / WAVE_RATE) * levels.length / duration));
          const peak = Math.abs(samples[index]);
          levels[bucket] = Math.max(levels[bucket], peak);
          loudest = Math.max(loudest, peak);
        }
      }
      peaks = loudest > 0 ? levels.map(level => Math.sqrt(level / loudest)) : levels; drawWave();
    } catch { /* No audio track or not decodable: a flat line stays. */ }
  }

  // Dragging a handle or the playhead. Pointer capture keeps the drag on the handle.
  const timeAt = clientX => { const box = track.getBoundingClientRect(); return clamp((clientX - box.left) / box.width * duration, 0, duration); };
  track.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.target.closest('.trimmer-part-remove')) return;
    const edge = root.dataset.editable !== 'false' && event.target.closest('.trimmer-handle')?.dataset.edge;
    if (edge && mode === 'trim') remember();
    const selecting = mode === 'cut' && root.dataset.editable !== 'false' && !edge;
    drag = { edge: edge || 'playhead', pointer: event.pointerId, anchor: selecting ? event.clientX : null };
    track.setPointerCapture(event.pointerId); event.preventDefault();
    if (!edge) video.currentTime = timeAt(event.clientX);
    // Focus moves to the timeline, so I, O and the arrow keys work right after a click.
    (edge ? event.target.closest('.trimmer-handle') : track).focus({ preventScroll: true });
  });
  track.addEventListener('pointermove', event => {
    if (drag?.pointer !== event.pointerId) return;
    const time = timeAt(event.clientX), current = range();
    if (drag.edge === 'playhead') {
      video.currentTime = time; renderPlayhead();
      if (drag.anchor !== null && (drag.selecting || Math.abs(event.clientX - drag.anchor) >= 3)) {
        drag.selecting = true;
        const from = timeAt(drag.anchor);
        setRange(Math.min(from, time), Math.max(from, time));
      }
    }
    else if (drag.edge === 'start') { setRange(Math.min(time, current.end - MIN_RANGE), current.end); video.currentTime = range().start; }
    else { setRange(current.start, Math.max(time, current.start + MIN_RANGE)); video.currentTime = range().end; }
  });
  const endDrag = event => { if (drag?.pointer === event.pointerId) drag = null; };
  track.addEventListener('pointerup', endDrag); track.addEventListener('pointercancel', endDrag);
  // Arrow keys move a handle by 0.1 s (Shift: 1 s); I and O put the start or end at the playhead.
  track.addEventListener('keydown', event => {
    if (root.dataset.editable === 'false') {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault(); video.currentTime = clamp(video.currentTime + (event.key === 'ArrowLeft' ? -.1 : .1), 0, duration);
      }
      return;
    }
    const edge = event.target.closest?.('.trimmer-handle')?.dataset.edge, current = range(), key = event.key.toLowerCase();
    if (edge && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const step = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : .1);
      if (mode === 'trim') remember();
      if (edge === 'start') setRange(clamp(current.start + step, 0, current.end - MIN_RANGE), current.end);
      else setRange(current.start, clamp(current.end + step, current.start + MIN_RANGE, duration));
    } else if (key === 'i' || key === 'o') {
      if (mode === 'trim') remember();
      const time = video.currentTime;
      if (key === 'i') setRange(Math.min(time, current.end - MIN_RANGE), current.end); else setRange(current.start, Math.max(time, current.start + MIN_RANGE));
    } else return;
    event.preventDefault();
  });

  for (const button of toolbar.querySelectorAll('.trimmer-mode')) button.onclick = () => {
    mode = button.dataset.mode; if (mode !== 'trim' && !selection) selection = newSelection(); render(); onChange();
  };
  for (const [id, edge] of [['#videoTrimStart', 'start'], ['#videoTrimEnd', 'end']]) $(id).addEventListener('change', event => {
    const time = Number(event.target.value), current = range(); if (!Number.isFinite(time)) { render(); return; }
    if (mode === 'trim') remember();
    if (edge === 'start') setRange(time, current.end); else setRange(current.start, time);
  });
  $('#videoApplyButton').onclick = () => {
    // Rounded: 0.5 − 0.4 is 0.0999… in floating point.
    const list = MODES[mode].list; if (!list || !(Math.round((selection.end - selection.start) * 1000) >= MIN_RANGE * 1000)) return;
    if (list === 'cuts' && value.cuts.some(part => part.start <= selection.start && part.end >= selection.end)) return;
    remember(); value = { ...value, [list]: mergeRanges([...value[list], selection], 0, duration) }; render(); onChange();
  };
  $('#videoUndoButton').onclick = () => { if (!past.length) return; future.push(value); value = past.pop(); render(); onChange(); };
  $('#videoRedoButton').onclick = () => { if (!future.length) return; past.push(value); value = future.pop(); render(); onChange(); };

  // While the video plays, cut parts are skipped and muted parts are silent. A timer
  // checks every 15 ms, so a video with few frames per second misses nothing. The
  // player's own mute setting comes back when a muted part ends or playback stops.
  let silenced = false, userMuted = false, previewing = false, ticker;
  const restoreMute = () => { if (silenced) { silenced = false; video.muted = userMuted; } };
  const stopAt = time => { previewing = false; video.pause(); video.currentTime = time; };
  const follow = () => {
    if (disposed) return;
    let time = video.currentTime;
    if (video.paused) { restoreMute(); renderPlayhead(); return; }
    if (previewing && time >= value.end - .01) { stopAt(value.end); return; }
    if (inRanges(time, value.cuts) && time >= value.start && time < value.end) {
      const next = nextKeptTime(time, keptSegments(value.start, value.end, value.cuts));
      if (next === null) { stopAt(value.end); return; }
      video.currentTime = time = next;
    }
    const mute = inRanges(time, value.mutes);
    if (mute && !silenced) { userMuted = video.muted; silenced = true; video.muted = true; } else if (!mute) restoreMute();
    renderPlayhead();
  };
  const onPlay = () => { clearInterval(ticker); ticker = setInterval(follow, 15); follow(); };
  const onPause = () => { clearInterval(ticker); ticker = undefined; previewing = false; restoreMute(); renderPlayhead(); };
  video.addEventListener('play', onPlay); video.addEventListener('pause', onPause); video.addEventListener('seeked', follow); video.addEventListener('timeupdate', renderPlayhead);
  const resize = new ResizeObserver(() => { drawWave(); drawFrames(); }); resize.observe(track);

  // Ruler labels: about one per 100 px at round steps.
  const ruler = $('.trimmer-ruler');
  const drawRuler = () => {
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800], wanted = duration / Math.max(1, track.clientWidth / 100);
    const step = steps.find(value => value >= wanted) || 3600; ruler.replaceChildren();
    for (let time = 0; time <= duration + 1e-6; time += step) { const label = document.createElement('span'); label.textContent = clock(time).replace(/\.0$/, ''); label.style.left = percent(time); ruler.append(label); }
  };
  const rulerResize = new ResizeObserver(drawRuler); rulerResize.observe(ruler);

  render(); if (!audioOnly) void loadThumbnails(); void loadWaveform();
  window.addEventListener("pagehide", () => waveform.abort(), { once: true, signal: waveform.signal });
  // A proposed part to cut out or to mute, in source seconds.
  function addRange(kind, part) {
    const ranges = mergeRanges([...value[kind], part], value.start, value.end);
    if (kind === 'cuts' && segmentsLength(keptSegments(value.start, value.end, ranges)) < .1) throw new Error('Der Schnitt würde den ganzen Ausschnitt entfernen.');
    if (part.end <= value.start || part.start >= value.end) throw new Error('Der Vorschlag liegt außerhalb des Ausschnitts.');
    if (JSON.stringify(ranges) === JSON.stringify(value[kind])) throw new Error(kind === 'cuts' ? 'Dieser Abschnitt ist schon entfernt oder zu kurz.' : 'Dieser Abschnitt ist schon stummgeschaltet oder zu kurz.');
    remember(); value = { ...value, [kind]: ranges }; render(); onChange();
  }
  return {
    element: root, toolbar,
    addCut: part => addRange('cuts', part),
    addMute: part => addRange('mutes', part),
    setEditable(editable) { root.dataset.editable = String(editable); if (!editable) drag = null; },
    value: () => structuredClone(value),
    segments: () => keptSegments(value.start, value.end, value.cuts),
    // Plays the clip from its first kept part and stops at its end.
    async preview() { const [first] = keptSegments(value.start, value.end, value.cuts); if (!first) return; video.currentTime = first.start; previewing = true; await video.play(); },
    setDisabled(disabled) { for (const element of [...root.querySelectorAll('button,input'), ...toolbar.querySelectorAll('button,input')]) element.disabled = disabled; track.inert = disabled; if (!disabled) render(); },
    dispose() {
      waveform.abort();
      disposed = true; resize.disconnect(); rulerResize.disconnect(); clearInterval(ticker); restoreMute();
      video.removeEventListener('play', onPlay); video.removeEventListener('pause', onPause); video.removeEventListener('seeked', follow); video.removeEventListener('timeupdate', renderPlayhead);
    },
  };
}
