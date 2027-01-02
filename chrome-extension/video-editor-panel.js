import { ExtensionStore, finalizeWebm, safeFilename, supportedRecordingFormats } from './capture-core.js';
import { cloudErrorText } from './cloud-share.js';
import { containBox } from './video-crop.js';
import { editedTime, playbackPart } from './video-audio.js';
import { clock } from './video-trimmer.js';
import { editorMarkup, saveBarMarkup, styleSelect, styleValues, tools } from './video-editor-ui.js';
import { initVideoSubtitles } from './video-subtitles.js';
import { DEFAULT_TEXT_SIZE } from './video-text.js';
import { trackBlur } from './video-motion.js';
import { initVideoAI } from './video-editor-ai.js';
import { untranslated } from './i18n.js';

const shapeNames = { rectangle: 'Rahmen', arrow: 'Pfeil', redact: 'Schwärzung', blur: 'Unschärfe' };

export function mountVideoEditor(options) {
  const { video, recording, duration, objectUrl, openAI, uploadCopy, onSaved, copyProviders, getTranscriptPanel, downloadOriginal, normalizeVideoEdit,
    outputSize, drawVideoOverlays, exportVideoEdit, createTrimmer, createCropper } = options;
  const host = document.getElementById('videoMain'), player = video.parentElement;
  const nativeControls = video.controls; video.controls = false;
  const stage = document.createElement('div'); stage.className = 'video-stage'; video.replaceWith(stage); stage.append(video);
  const overlay = document.createElement('canvas');
  overlay.id = 'videoOverlayCanvas'; overlay.setAttribute('aria-label', 'Vorschau der Video-Bearbeitung'); stage.append(overlay);
  const controls = document.createElement('div'); controls.className = 'video-edit-controls video-editor-layout editor-layout'; controls.innerHTML = editorMarkup();
  host.append(controls);
  const saveBar = document.createElement('div'); saveBar.className = 'video-save-bar'; saveBar.innerHTML = saveBarMarkup();
  const $ = id => controls.querySelector('#' + id) || saveBar.querySelector('#' + id), status = message => { $('videoEditStatus').textContent = message; };
  $('videoPlayerSlot').append(player);
  const size = video.videoWidth && video.videoHeight ? { width: video.videoWidth, height: video.videoHeight } : null;
  // An audio recording has no picture: no player area and no tools that draw on it.
  const audioOnly = !size;
  $('videoPlayerSlot').hidden = audioOnly;
  const trimmer = createTrimmer({ video, duration, recording, objectUrl, onChange: () => changed() });
  $('videoTrimmerSlot').append(trimmer.element);
  const playButton = trimmer.toolbar.querySelector('#previewVideoEditButton');
  const playback = document.createElement('div'); playback.className = 'video-playback';
  const playbackTime = document.createElement('span');
  const audioControl = Object.assign(document.createElement('button'), { className: 'trimmer-icon', type: 'button' });
  audioControl.innerHTML = '<span class="ico ico-volume-2" aria-hidden="true"></span>';
  const fullscreen = Object.assign(document.createElement('button'), { className: 'trimmer-icon', type: 'button' });
  fullscreen.innerHTML = '<span class="ico ico-maximize" aria-hidden="true"></span>';
  fullscreen.setAttribute('aria-label', 'Vollbild');
  fullscreen.title = 'Vollbild';
  fullscreen.hidden = audioOnly || !stage.requestFullscreen || !document.fullscreenEnabled;
  const syncMute = () => {
    audioControl.setAttribute('aria-label', 'Vorschau stummschalten');
    audioControl.setAttribute('aria-pressed', String(video.muted));
    audioControl.title = video.muted ? 'Vorschauton einschalten' : 'Vorschau stummschalten';
    audioControl.firstElementChild.className = video.muted ? 'ico ico-volume-x' : 'ico ico-volume-2';
  };
  const previewVolume = Object.assign(document.createElement('input'), { type: 'range', min: '0', max: '1', step: '.05', value: video.volume });
  previewVolume.className = 'video-preview-volume'; previewVolume.setAttribute('aria-label', 'Lautstärke der Vorschau');
  previewVolume.oninput = () => { video.volume = Number(previewVolume.value); };
  audioControl.onclick = () => { video.muted = !video.muted; };
  fullscreen.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen())
    .catch(error => status(error.message));
  playback.append(playButton, playbackTime, audioControl, previewVolume, fullscreen); trimmer.element.prepend(playback); syncMute();
  $('videoTrimTools').append(trimmer.toolbar);
  const cropper = size && createCropper({ video, stage, size, outputSize, onChange: () => changed(), onLayout: () => drawPreview(), onStatus: status });
  if (cropper) {
    cropper.element.open = false;
    cropper.element.querySelector('summary').hidden = true;
    $('videoCropSlot').append(cropper.element);
  } else for (const tool of ['crop', 'text', 'mark']) controls.querySelector(`[data-video-tool=${tool}]`).hidden = true;
  for (const format of supportedRecordingFormats()) $('videoExportFormat').append(new Option(format.toUpperCase(), format));
  $('cancelVideoSaveButton').hidden = true;
  $('videoCaptionSize').value = $('videoSubsSize').value = String(DEFAULT_TEXT_SIZE);
  for (const prefix of ['videoCaption', 'videoShape']) {
    $(prefix + 'End').value = duration.toFixed(2);
    $(prefix + 'Start').max = $(prefix + 'End').max = duration * 4 / 3;
  }
  const captions = [], shapes = [];
  // edit: what the preview shows; saveEdit: what Speichern keeps (the Untertitel tab previews subtitles that are not burned in).
  // savedCopy and savedKey: the last copy saved and editKey() of its edit; `edited` is that copy while the edit still matches it.
  let chapters = [], pendingAIShape = false, activeTool = 'trim', edit, saveEdit, settingsError, musicFile, abort, edited, savedCopy, savedKey, musicVersion = 0, exporting = false, uploading = false;
  let demo, demoFrame, videoFrame, tracking, trackedDraft, disposed = false;
  const caption = () => ({ text: $('videoCaptionText').value, start: $('videoCaptionStart').value, end: $('videoCaptionEnd').value,
    style: styleValues($, 'videoCaption') });
  const shape = () => ({ type: $('videoShapeType').value, color: $('videoShapeColor').value, x: $('videoShapeX').value,
    y: $('videoShapeY').value, width: $('videoShapeWidth').value, height: $('videoShapeHeight').value,
    start: $('videoShapeStart').value, end: $('videoShapeEnd').value, blur: $('videoBlurStrength').value, track: trackedDraft });
  const getEdit = () => {
    if (settingsError) throw settingsError;
    return edit;
  };
  function buildEdit(preview) {
    const subtitles = subs.values();
    return normalizeVideoEdit({ ...trimmer.value(), crop: cropper?.value(), scale: cropper?.scale(),
      format: $('videoExportFormat').value, caption: caption(), captions, subtitles: { ...subtitles, burn: subtitles.burn || (preview && activeTool === 'subs') },
      shapes: [...shapes, ...($('videoShapeType').value !== 'none' ? [shape()] : [])],
      fade: { in: $('videoFadeIn').checked, out: $('videoFadeOut').checked, cuts: $('videoFadeCuts').checked, duration: $('videoFadeDuration').value },
      audio: { speech: getTranscriptPanel()?.transcript?.segments, volume: Number($('videoVolume').value) / 100,
        speed: Number($('videoSpeed').value), noise: $('videoNoise').checked, normalize: $('videoNormalize').checked,
        pausesOnly: $('videoFastPauses').checked, duck: Boolean(musicFile) && $('videoDuckMusic').checked,
        musicVolume: Number($('videoMusicVolume').value) / 100 }
    }, duration, size);
  }
  async function download(data, extension) {
    const blob = new Blob([data], { type: extension === 'vtt' ? 'text/vtt' : 'application/x-subrip' });
    return downloadBlob(blob, safeFilename(recording).replace(/\.[^.]+$/, '') + '.' + extension);
  }
  async function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    try { await chrome.downloads.download({ url, filename, saveAs: true }); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
  }
  const subs = initVideoSubtitles({ $, getTranscriptPanel, recording, stage, download, getEdit, onChange: changed, canBurn: !audioOnly });
  const ai = initVideoAI({ $, recording, getTranscript: () => getTranscriptPanel()?.transcript,
    openTranscript: () => switchTool('transcript'), video, onCut: item => trimmer.addCut(item),
    onMute: audioOnly ? item => trimmer.addMute(item) : undefined,
    onChapters: items => { chapters = items; changed({ retainTracking: true }); }, onRedact: item => {
      const { plan } = getEdit();
      const covered = plan.filter(part => part.start < item.end && part.end > item.start);
      if (!covered.length) throw new Error('Dieser Bereich liegt außerhalb des Ausschnitts.');
      const start = Math.max(item.start, covered[0].start);
      const endPart = covered.at(-1), end = Math.min(item.end, endPart.end);
      pendingAIShape = true;
      $('videoShapeType').value = 'redact';
      $('videoShapeType').dispatchEvent(new Event('change'));
      $('videoShapeStart').value = (editedTime(start, plan) ?? 0).toFixed(2);
      $('videoShapeEnd').value = (endPart.offset + (end - endPart.start) / endPart.rate).toFixed(2);
      video.pause(); video.currentTime = start;
      switchTool('mark'); status('Prüfe Bildausschnitt und Zeit, dann füge die Schwärzung hinzu.');
    }
  });

  const tracks = document.createElement('div'); tracks.className = 'video-overlay-tracks'; trimmer.element.append(tracks);
  function drawTracks() {
    const lane = (label, intervals, tool) => {
      if (!intervals.length) return;
      const row = document.createElement('div'); row.className = 'video-overlay-track'; row.dataset.track = tool;
      const name = Object.assign(document.createElement('span'), { textContent: label });
      const line = document.createElement('div');
      for (const range of intervals.slice(0, 1000)) {
        const mark = document.createElement('i');
        mark.style.left = `${Math.max(0, range.start / duration) * 100}%`;
        mark.style.width = `${Math.max(.3, Math.min(1, range.end / duration) * 100 - parseFloat(mark.style.left))}%`;
        line.append(mark);
      }
      row.append(line, name); tracks.append(row);
    };
    const sourceRanges = items => edit?.plan.flatMap(part => items.flatMap(item => {
      const start = Math.max(0, (item.start - part.offset) * part.rate), end = Math.min(part.end - part.start, (item.end - part.offset) * part.rate);
      return end > start ? [{ start: part.start + start, end: part.start + end }] : [];
    })) || [];
    tracks.replaceChildren();
    lane('Untertitel', subs.values().burn ? subs.values().segments : [], 'subs');
    lane('Text', sourceRanges(edit?.captions || []), 'text');
    lane('Markierungen', sourceRanges(edit?.shapes || []), 'mark');
    lane('Kapitel', chapters.map(item => ({ start: item.start, end: item.start })), 'ai');
  }
  function drawPreview() {
    if (disposed) return;
    playbackTime.textContent = `${clock(video.currentTime)} / ${clock(duration)}`;
    if (!size) return;
    const area = edit?.crop || { x: 0, y: 0, ...size }, out = edit ? outputSize(edit, size) : size;
    const picture = containBox(video.clientWidth, video.clientHeight, size.width, size.height), k = picture.width / size.width;
    const box = { left: picture.left + area.x * k, top: picture.top + area.y * k, width: area.width * k, height: area.height * k };
    for (const [key, value] of Object.entries(box)) {
      const dimension = `${value}px`;
      if (overlay.style[key] !== dimension) overlay.style[key] = dimension;
    }
    if (overlay.width !== out.width) overlay.width = out.width;
    if (overlay.height !== out.height) overlay.height = out.height;
    subs.updateFrame(activeTool === 'subs' && !exporting, box);
    const context = overlay.getContext('2d');
    context.clearRect(0, 0, out.width, out.height);
    if (!edit || video.readyState < 2) return;
    const time = demo ? demo.start + (performance.now() - demo.at) / 1000 : editedTime(video.currentTime, edit.plan);
    if (time !== null) drawVideoOverlays(context, edit, time, video, area);
  }
  // Everything that makes the saved copy differ. The transcript does not (the plan holds its effect), nor does
  // the text field's draft apart from the caption list it joins. Each chosen music file counts as new.
  const editKey = value => value && JSON.stringify({ ...value, caption: undefined, audio: { ...value.audio, speech: undefined }, chapters,
    music: musicFile ? musicVersion : null });
  function updateEdit() {
    try { edit = buildEdit(true); saveEdit = activeTool === 'subs' ? buildEdit(false) : edit; settingsError = null; }
    catch (error) { edit = saveEdit = undefined; settingsError = error; }
    $('videoClipDuration').textContent = settingsError?.message || '';
    // An edit back to what was saved keeps the copy; any other one needs a new save.
    const matches = Boolean(savedCopy) && editKey(saveEdit) === savedKey;
    if (!exporting && edited && !matches) {
      edited = undefined; $('videoExportResult').hidden = true; status('Speichere erneut, um die Änderungen zu übernehmen.');
    } else if (!exporting && !edited && matches) { edited = savedCopy; $('videoExportResult').hidden = false; }
    drawPreview(); drawTracks(); renderChanges(); renderSave();
  }
  function changed({ retainTracking = false } = {}) {
    if (!retainTracking) { tracking?.abort(); trackedDraft = undefined; }
    updateEdit();
    if (settingsError) status(settingsError.message);
  }
  function switchTool(tool) {
    if (exporting || uploading) return;
    activeTool = tool;
    for (const [id] of tools) {
      $('video-pane-' + id).hidden = tool !== id;
      controls.querySelector(`[data-video-tool="${id}"]`)?.setAttribute('aria-pressed', String(tool === id));
    }
    if (cropper) cropper.element.open = tool === 'crop';
    trimmer.setEditable(tool === 'trim');
    demo = null; cancelAnimationFrame(demoFrame);
    status(''); updateEdit();
  }
  // The edits that differ from the original, each with the tool that made it.
  function changes() {
    const edit = saveEdit;
    if (!edit) return [];
    return [
      ['trim', edit.sourceLength < duration || edit.mutes.length || edit.transitions.in || edit.transitions.out || edit.transitions.cuts, `Kürzen · ${clock(edit.sourceLength)}`],
      ['crop', edit.crop || edit.scale !== 'source', 'Zuschnitt'],
      ['audio', musicFile || edit.audio.speed !== 1 || edit.audio.volume !== 1 || edit.audio.noise || edit.audio.normalize, 'Ton'],
      ['text', edit.captions.length, `Text · ${edit.captions.length}`],
      ['subs', edit.subtitles?.cues.length, 'Untertitel'],
      ['mark', edit.shapes.length, `Markierungen · ${edit.shapes.length}`],
      ['ai', chapters.length, `Kapitel · ${chapters.length}`]
    ].filter(([, show]) => show);
  }
  // Invalid settings count as a change: saving then names the problem.
  const unsaved = () => !edited && (Boolean(settingsError) || changes().length > 0);
  function renderSave() {
    const button = $('saveVideoButton'), label = button.lastElementChild;
    if (exporting) return;
    label.textContent = edited ? 'Gespeichert' : 'Speichern';
    button.disabled = uploading || !unsaved();
    button.title = edited ? 'In „Meine Aufnahmen“ gespeichert' : button.disabled ? 'Noch keine Änderungen' : 'Als neue Aufnahme in „Meine Aufnahmen“ speichern (Strg+S)';
  }
  function renderChanges() {
    if (activeTool !== 'export') return;
    const list = $('videoChangeList');
    list.replaceChildren();
    for (const [tool, , text] of changes()) {
      const entry = Object.assign(document.createElement('button'), { className: 'button secondary', type: 'button', textContent: text });
      entry.onclick = () => switchTool(tool); list.append(entry);
    }
  }

  const captionSize = $('videoCaptionSize');
  captionSize.onchange = () => { $('videoCaptionFontSize').value = captionSize.value; };
  $('videoCaptionEffect').onchange = () => {
    for (const key of ['Enter', 'Exit']) {
      const field = $('videoCaption' + key); field.value = $('videoCaptionEffect').value; field.dispatchEvent(new Event('change'));
    }
  };
  $('videoCaptionPreview').onclick = () => {
    try {
      const current = getEdit().captions.at(-1);
      if (!current) throw new Error('Gib zuerst einen Text ein.');
      video.pause(); cancelAnimationFrame(demoFrame);
      demo = { at: performance.now(), start: current.start };
      const frame = now => {
        if (!demo || (now - demo.at) / 1000 >= current.end - current.start) { demo = null; drawPreview(); return; }
        drawPreview(); demoFrame = requestAnimationFrame(frame);
      };
      demoFrame = requestAnimationFrame(frame);
    } catch (error) { status(error.message); }
  };
  // user: the descriptions are the user's own texts, shown as written.
  function renderList(id, items, describe, user = false) {
    $(id).replaceChildren(...items.map((item, index) => {
      const row = document.createElement('div'); row.className = 'video-shape-row';
      const description = user ? untranslated(describe(item)) : Object.assign(document.createElement('span'), { textContent: describe(item) });
      const remove = Object.assign(document.createElement('button'), { className: 'tool', type: 'button', textContent: 'Entfernen' });
      remove.onclick = () => { items.splice(index, 1); renderList(id, items, describe, user); changed(); };
      row.append(description, remove); return row;
    }));
  }
  $('addVideoCaption').onclick = () => {
    try {
      const draft = caption();
      if (!draft.text.trim()) throw new Error('Gib zuerst einen Text ein.');
      if (captions.length >= 20) throw new Error('Du kannst bis zu 20 Texte hinzufügen.');
      getEdit(); captions.push(draft); $('videoCaptionText').value = '';
      renderList('videoCaptionList', captions, item => item.text, true); changed();
    } catch (error) { status(error.message); }
  };
  const shapeType = $('videoShapeType');
  $('cancelVideoTracking').hidden = true;
  $('cancelVideoTracking').onclick = () => tracking?.abort();
  $('trackVideoBlur').onclick = async () => {
    if (tracking || !size) return;
    tracking = new AbortController();
    $('cancelVideoTracking').hidden = false;
    $('trackVideoBlur').disabled = true;
    $('addVideoShapeButton').disabled = true;
    try {
      const { crop, plan, shapes: current } = getEdit(), shape = current.at(-1);
      if (!shape || shape.type !== 'blur') throw new Error('Wähle zuerst einen Bereich zum Weichzeichnen.');
      const next = await trackBlur({ url: objectUrl, area: crop || { x: 0, y: 0, ...size }, shape, plan,
        signal: tracking.signal, progress: value => status(`Bewegung verfolgen · ${Math.round(value * 100)} %`) });
      tracking.signal.throwIfAborted();
      trackedDraft = next;
      changed({ retainTracking: true });
      status('Spiele den Abschnitt zur Kontrolle ab und füge dann die Unschärfe hinzu.');
    } catch (error) { status(error.name === 'AbortError' ? 'Verfolgung abgebrochen.' : error.message); }
    finally {
      tracking = undefined; $('cancelVideoTracking').hidden = true; $('trackVideoBlur').disabled = false;
      $('addVideoShapeButton').disabled = false;
    }
  };
  shapeType.onchange = () => {
    if (shapeType.value !== 'redact') pendingAIShape = false;
    $('videoBlurFields').hidden = shapeType.value !== 'blur';
    $('videoShapeColor').closest('label').hidden = !['rectangle', 'arrow'].includes(shapeType.value);
  };
  shapeType.onchange();
  $('addVideoShapeButton').onclick = () => {
    try {
      if (shapeType.value === 'none') throw new Error('Wähle eine Markierung.');
      if (shapes.length >= 20) throw new Error('Du kannst höchstens 20 Markierungen hinzufügen.');
      getEdit(); shapes.push(shape()); shapeType.value = 'none'; shapeType.dispatchEvent(new Event('change'));
      renderList('videoShapeList', shapes, item => `${shapeNames[item.type]} · ${item.start}–${item.end} s`); changed();
    } catch (error) { status(error.message); }
  };
  $('videoMusic').onchange = () => { musicFile = $('videoMusic').files[0]; musicVersion++; };
  $('removeVideoMusic').onclick = () => { musicFile = undefined; $('videoMusic').value = ''; changed(); };
  controls.addEventListener('input', event => {
    if (event.target.type !== 'file' && event.target.closest('.video-pane:not(#video-pane-ai, #video-pane-transcript)')) changed();
  });
  controls.addEventListener('change', event => {
    if (event.target.closest('.video-pane:not(#video-pane-ai, #video-pane-transcript)')) changed();
  });
  for (const entry of controls.querySelectorAll('[data-video-tool]')) entry.onclick = () => switchTool(entry.dataset.videoTool);
  for (const select of controls.querySelectorAll('select')) styleSelect(select);
  playButton.onclick = async () => {
    if (!video.paused) { video.pause(); return; }
    try { getEdit(); await trimmer.preview(); }
    catch (error) { status(error.message); }
  };
  function onFrame() {
    if (disposed) return;
    if (!video.paused && edit) {
      const rate = playbackPart(video.currentTime, edit.plan)?.rate || 1;
      if (rate !== video.playbackRate) video.playbackRate = rate;
    }
    drawPreview();
    if (!video.paused) videoFrame = video.requestVideoFrameCallback?.(onFrame);
  }
  const onPlay = () => {
    demo = null; cancelAnimationFrame(demoFrame);
    playButton.setAttribute('aria-label', 'Pausieren'); playButton.title = 'Pausieren';
    playButton.querySelector('.ico').className = 'ico ico-pause';
    if (videoFrame !== undefined) video.cancelVideoFrameCallback?.(videoFrame);
    onFrame();
  };
  const onPause = () => {
    playButton.setAttribute('aria-label', 'Ausschnitt abspielen'); playButton.title = 'Ausschnitt abspielen';
    playButton.querySelector('.ico').className = 'ico ico-play';
    if (videoFrame !== undefined) video.cancelVideoFrameCallback?.(videoFrame);
    video.playbackRate = 1; drawPreview();
  };
  const events = [['volumechange', syncMute], ['seeked', drawPreview], ['loadeddata', drawPreview], ['timeupdate', drawPreview], ['play', onPlay], ['pause', onPause]];
  for (const [event, handler] of events) video.addEventListener(event, handler);
  const layout = new ResizeObserver(drawPreview); layout.observe(video);
  function lockActions(locked) {
    controls.querySelector('.video-tool-nav').inert = locked;
    // The player and timeline only: the save bar in the page bar keeps "Abbrechen" usable.
    for (const id of ['videoPlayerSlot', 'videoTrimmerSlot']) $(id).inert = locked;
    for (const id of ['videoExportFormat', 'downloadVideoButton', 'saveVideoButton', 'videoExportResult', 'videoChangeList']) {
      const element = $(id);
      if (element instanceof HTMLSelectElement || element.tagName === 'BUTTON') element.disabled = locked;
      else element.inert = locked;
    }
    const originalActions = $('videoSidePanel')?.closest('details');
    if (originalActions) originalActions.inert = locked;
  }
  function lock(locked) {
    exporting = locked; lockActions(locked);
    $('cancelVideoSaveButton').hidden = !locked;
    $('videoSaveProgress').hidden = !locked;
    if (locked) $('saveVideoButton').lastElementChild.textContent = 'Speichert …';
    renderSave();
  }
  // Renders the edit into a new recording in the library; the original stays unchanged.
  // Resolves to the saved copy, or to nothing when saving did not finish.
  async function save() {
    if (exporting || uploading || subs.isRunning()) { if (subs.isRunning()) status('Warte, bis die Untertitel fertig sind.'); return; }
    // A field still being typed in (Strg+S) counts: its value commits on "change".
    const active = document.activeElement;
    if (controls.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) active.dispatchEvent(new Event('change', { bubbles: true }));
    if (edited) return edited;
    if (!unsaved()) return;
    let snapshot;
    try { getEdit(); snapshot = saveEdit; } catch (error) { status(error.message); return; }
    if (tracking) { status('Warte, bis die Bewegungsverfolgung fertig ist.'); return; }
    if (pendingAIShape || trackedDraft) {
      status('Füge die vorbereitete Markierung unter „Markieren“ hinzu, bevor du speicherst.');
      return;
    }
    if (chapters.length) snapshot = { ...snapshot, chapters: chapters.flatMap(chapter => {
      const start = editedTime(chapter.start, snapshot.plan);
      return start === null ? [] : [{ ...chapter, start }];
    }) };
    const snapshotKey = editKey(saveEdit), music = musicFile;
    video.pause(); abort = new AbortController(); lock(true);
    $('videoSaveProgress').value = 0; status('Speichern läuft. Lass den Tab geöffnet.');
    try {
      edited = await navigator.locks.request('ownscreen-video-exports', { mode: 'shared', signal: abort.signal }, async () => {
        const { subtitles: renderedSubtitles, audio, ...editMetadata } = snapshot;
        const copy = await ExtensionStore.begin({ name: `${recording.name || 'Video'} – bearbeitet`, kind: 'video',
          sourceId: recording.id, saveDestination: 'local', status: 'exporting',
          videoEdit: { ...editMetadata, audio, ...(renderedSubtitles ? { subtitles: { burnedIn: true } } : {}) } });
        try {
          const metadata = await exportVideoEdit({ objectUrl, edit: snapshot, recordId: copy.id, signal: abort.signal, musicFile: music, onProgress: value => {
            const percent = `${Math.round(value * 100)} %`;
            $('videoSaveProgress').value = value; $('saveVideoButton').lastElementChild.textContent = `Speichert … ${percent}`;
            status(`Speichern · ${percent}`);
          } });
          // "Abbrechen" during the last write still discards the copy.
          abort.signal.throwIfAborted();
          return await ExtensionStore.update(copy.id, { ...metadata, status: 'finished' });
        } catch (error) {
          await ExtensionStore.remove(copy.id).catch(() => {});
          throw error;
        }
      });
      onSaved?.();
      savedCopy = edited; savedKey = snapshotKey;
      if (editKey(saveEdit) !== snapshotKey) {
        edited = undefined; $('videoExportResult').hidden = true;
        status('Gespeichert. Speichere erneut, um die neueren Änderungen zu übernehmen.');
      } else {
        $('videoExportResult').hidden = false; status('In „Meine Aufnahmen“ gespeichert. Das Original bleibt erhalten.');
      }
    } catch (error) {
      edited = undefined;
      status(error.name === 'AbortError' ? 'Speichern abgebrochen. Das Original bleibt verfügbar.' : `Speichern fehlgeschlagen: ${error.message}`);
    } finally { lock(false); }
    // After a cancel or failure the edit may again match the last saved copy.
    updateEdit();
    return edited;
  }
  $('saveVideoButton').onclick = () => save();
  $('cancelVideoSaveButton').onclick = () => abort?.abort();
  // Exporting downloads the edited video; unsaved edits are saved to the library first.
  // Without any edit it is the original's download.
  $('downloadVideoButton').onclick = async () => {
    if (!unsaved() && !edited) { downloadOriginal?.(); return; }
    const copy = await save();
    if (!copy) return;
    try { await downloadBlob(await finalizeWebm(await ExtensionStore.blob(copy.id), copy.durationMs), safeFilename(copy)); }
    catch (error) { status(error.message); }
  };
  $('analyzeEditedVideoButton').onclick = async () => {
    if (!edited) return;
    try { await openAI(edited.id); } catch (error) { status(error.message); }
  };
  for (const [id, provider, name] of [['videoSaveOneDrive', 'onedrive', 'OneDrive'], ['videoSaveGoogleDrive', 'gdrive', 'Google Drive']]) {
    $(id).hidden = !uploadCopy || !copyProviders.includes(provider);
    $(id).onclick = async () => {
      if (!edited || uploading) return;
      uploading = true; lockActions(true); status(`Kopie wird in ${name} gespeichert …`);
      try { await uploadCopy(edited.id, provider); status(`Kopie in ${name} gespeichert.`); }
      catch (error) { status(cloudErrorText(error, name)); }
      finally { uploading = false; lockActions(false); renderSave(); }
    };
  }
  const beforeUnload = event => { if (exporting || (!disposed && unsaved())) { event.preventDefault(); event.returnValue = ''; } };
  const onPageHide = () => { abort?.abort(); tracking?.abort(); ai.dispose(); subs.dispose(); };
  window.addEventListener('beforeunload', beforeUnload); window.addEventListener('pagehide', onPageHide);
  switchTool('trim');
  return {
    show: switchTool, save, saveBar,
    // From the "…" menu: the pane opens with focus on its first control, so the keyboard continues there.
    openExport() {
      switchTool('export');
      $('video-pane-export').querySelector('button:not(:disabled):not([hidden])')?.focus();
    },
    transcriptHost: $('videoTranscriptSlot'),
    transcriptChanged: subs.transcriptChanged,
    dispose() {
      disposed = true; onPageHide(); video.pause();
      layout.disconnect(); cancelAnimationFrame(demoFrame); if (videoFrame !== undefined) video.cancelVideoFrameCallback?.(videoFrame);
      trimmer.dispose(); cropper?.dispose(); video.controls = nativeControls; stage.replaceWith(video); controls.before(player); controls.remove(); saveBar.remove();
      for (const [event, handler] of events) video.removeEventListener(event, handler);
      window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('pagehide', onPageHide);
    }
  };
}
