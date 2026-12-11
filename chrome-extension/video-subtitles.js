import { captionCues, clamp, subtitleFile, textStyle } from './video-text.js';
import { styleValues } from './video-editor-ui.js';
import { askVideoAI } from './video-editor-ai.js';
import { clock } from './video-trimmer.js';

// Each built-in look starts from the editor's default values (see `defaults` below), so it looks the same after reopening.
const presets = {
  classic: { Highlight: 'none', Opacity: '78', Radius: '0', Outline: false },
  karaoke: { Highlight: 'color', Opacity: '65', Radius: '8', Outline: false },
  marked: { Highlight: 'box', Opacity: '80', Radius: '12', Outline: false },
  minimal: { Highlight: 'none', Opacity: '0', Radius: '0', Outline: true }
};
const pageSize = 20;
// Saved templates keep every look and position setting, in chrome.storage.local:
// subtitleProfiles holds [{ name, values }], subtitleProfile the template chosen last.
const profileFields = ['Size', 'Font', 'Weight', 'FontSize', 'Color', 'Box', 'Opacity', 'Radius', 'Outline', 'EffectDuration',
  'Highlight', 'HighlightColor', 'Position', 'X', 'Y', 'Width', 'Lines', 'WordsPerLine', 'Enter', 'Keywords'];
const validProfiles = list => (Array.isArray(list) ? list : [])
  .filter(profile => typeof profile?.name === 'string' && profile.values && typeof profile.values === 'object');
const custom = name => 'custom:' + name;
const storage = () => globalThis.chrome?.storage?.local;

// canBurn: false for a recording without a picture; it offers only the subtitle files.
export function initVideoSubtitles({ $, getTranscriptPanel, recording, stage, download, getEdit, onChange, canBurn = true }) {
  let segments = getTranscriptPanel()?.transcript?.segments || [], controller, page = 0, drag, currentStyle, customized = false;
  const status = message => { $('videoSubsStatus').textContent = message; };
  const pane = $('video-pane-subs'), frame = document.createElement('div');
  frame.className = 'video-subtitle-frame'; frame.hidden = true;
  frame.innerHTML = '<button type="button" class="video-subtitle-move" aria-label="Untertitel verschieben"></button><button type="button" class="video-subtitle-resize" aria-label="Untertitelbreite ändern"></button>';
  stage.append(frame);
  $('cancelVideoSubs').hidden = true;
  $('videoSubsBurn').checked = false;
  $('videoSubsBurn').closest('label').hidden = !canBurn;

  const values = () => ({
    segments, burn: $('videoSubsBurn').checked, wordsPerLine: Number($('videoSubsWordsPerLine').value),
    lines: Number($('videoSubsLines').value),
    style: { ...styleValues($, 'videoSubs'),
      y: { top: 12, center: 50, bottom: 93 }[$('videoSubsPosition').value] ?? $('videoSubsY').value }
  });
  function updateFrame(visible, box) {
    const style = currentStyle = textStyle(values().style);
    frame.hidden = !visible || !box || $('videoSubsPosition').value !== 'free';
    if (frame.hidden) return;
    Object.assign(frame.style, { left: `${box.left + box.width * style.x / 100}px`,
      top: `${box.top + box.height * clamp(style.y, 5, 95) / 100}px`, width: `${box.width * style.width / 100}px` });
  }
  const refresh = () => {
    $('videoSubsPositionFields').hidden = $('videoSubsPosition').value !== 'free';
    $('videoSubsTiming').hidden = $('videoSubsHighlight').value === 'none';
  };
  const change = (suffix, value) => {
    const element = $('videoSubs' + suffix);
    if (element.type === 'checkbox') element.checked = value;
    else element.value = value;
    if (element instanceof HTMLSelectElement) element.dispatchEvent(new Event('change'));
  };
  let profiles = [];
  const preset = $('videoSubsPreset'), profileGroup = Object.assign(document.createElement('optgroup'), { label: 'Eigene Vorlagen' });
  preset.append(profileGroup);
  const showDelete = () => { $('deleteVideoSubsProfile').hidden = !preset.value.startsWith('custom:'); };
  const showProfiles = () => {
    // The user's template names are shown as written.
    profileGroup.replaceChildren(...profiles.map(({ name }) => Object.assign(new Option(name, custom(name)), { translate: false })));
    profileGroup.hidden = !profiles.length;
    showDelete();
  };
  const store = values => storage()?.set(values).catch(() => status('Die Vorlage konnte nicht gespeichert werden.'));
  const current = () => Object.fromEntries(profileFields.map(suffix => {
    const element = $('videoSubs' + suffix);
    return [suffix, element.type === 'checkbox' ? element.checked : element.value];
  }));
  const defaults = current();
  // Another open editor may change the list at the same time: a shared lock lets one editor
  // read and write at a time, and each starts from the stored list.
  async function updateProfiles(edit) {
    const update = async () => {
      try { profiles = validProfiles((await storage()?.get('subtitleProfiles'))?.subtitleProfiles); } catch {}
      const next = edit(profiles);
      await storage()?.set({ subtitleProfiles: next });
      profiles = next;
    };
    await (navigator.locks ? navigator.locks.request('ownscreen-subtitle-profiles', update) : update());
    showProfiles();
  }
  const selectPreset = value => {
    preset.value = value;
    preset.dispatchEvent(new Event('change'));
  };
  preset.onchange = () => {
    const chosen = profiles.find(profile => custom(profile.name) === preset.value);
    const values = chosen ? chosen.values : presets[preset.value] && { ...defaults, ...presets[preset.value] };
    // In field order: the size choice first, so a saved pixel size is applied after it.
    for (const suffix of profileFields) if (values && suffix in values) change(suffix, values[suffix]);
    showDelete(); refresh(); onChange();
    store({ subtitleProfile: preset.value });
  };
  $('saveVideoSubsProfile').onclick = async () => {
    const name = $('videoSubsProfileName').value.trim().slice(0, 40);
    if (!name) { status('Gib der Vorlage einen Namen.'); $('videoSubsProfileName').focus(); return; }
    const values = current();
    try { await updateProfiles(list => [...list.filter(profile => profile.name !== name), { name, values }]); }
    catch { status('Die Vorlage konnte nicht gespeichert werden.'); return; }
    $('videoSubsProfileName').value = '';
    selectPreset(custom(name));
    status(`Vorlage „${name}“ gespeichert.`);
  };
  $('deleteVideoSubsProfile').onclick = async () => {
    const name = preset.value.slice('custom:'.length);
    // Keep the keyboard focus on the template menu, since the delete button hides.
    preset.nextElementSibling?.focus();
    try { await updateProfiles(list => list.filter(profile => profile.name !== name)); }
    catch { status('Die Vorlage konnte nicht gelöscht werden.'); return; }
    selectPreset('classic');
    status(`Vorlage „${name}“ gelöscht.`);
  };
  // When another editor deletes the chosen template, fall back to Klassisch with its full look.
  const keepSelection = () => {
    const value = preset.value;
    showProfiles();
    if (Array.from(preset.options).some(option => option.value === value)) { preset.value = value; showDelete(); }
    else selectPreset('classic');
    preset.dispatchEvent(new Event('sync'));
  };
  const storageChanged = (changes, area) => {
    if (area !== 'local' || !changes.subtitleProfiles) return;
    profiles = validProfiles(changes.subtitleProfiles.newValue);
    keepSelection();
  };
  globalThis.chrome?.storage?.onChanged?.addListener(storageChanged);
  showProfiles();
  storage()?.get(['subtitleProfiles', 'subtitleProfile']).then(saved => {
    profiles = validProfiles(saved.subtitleProfiles);
    showProfiles();
    const last = saved.subtitleProfile;
    if (typeof last === 'string' && Array.from(preset.options).some(option => option.value === last)) selectPreset(last);
  }).catch(() => {});
  $('videoSubsSize').onchange = () => change('FontSize', $('videoSubsSize').value);
  $('videoSubsPosition').onchange = refresh;
  $('videoSubsHighlight').onchange = refresh;
  function render() {
    const list = $('videoSubsLinesEdit');
    list.replaceChildren();
    $('videoSubsEdit').hidden = !segments.length;
    $('videoSubsSrt').disabled = $('videoSubsVtt').disabled = !segments.length;
    $('videoSubsPrevious').disabled = page === 0;
    $('videoSubsNext').disabled = (page + 1) * pageSize >= segments.length;
    for (const segment of segments.slice(page * pageSize, (page + 1) * pageSize)) {
      const label = document.createElement('label');
      label.textContent = clock(segment.start);
      const input = Object.assign(document.createElement('textarea'), { rows: 2, maxLength: 4000, value: segment.text });
      input.oninput = () => {
        segment.text = input.value; customized = true;
        onChange();
      };
      label.append(input); list.append(label);
    }
  }
  function load(transcript, burn = false, custom = false) {
    customized = custom;
    segments = (transcript?.segments || []).map(item => ({ ...item }));
    $('videoSubsBurn').checked = canBurn && burn && Boolean(segments.length);
    page = 0; render(); onChange();
  }
  $('videoSubsPrevious').onclick = () => { page--; render(); };
  $('videoSubsNext').onclick = () => { page++; render(); };
  $('createVideoSubs').onclick = async () => {
    if (controller) return;
    controller = new AbortController();
    $('cancelVideoSubs').hidden = false; $('createVideoSubs').disabled = true;
    const selectedLanguage = $('videoSubsLanguage').value, target = $('videoSubsTranslate').value;
    try {
      const panel = getTranscriptPanel();
      if (!panel) throw new Error('Transkription ist für diese Aufnahme nicht verfügbar.');
      // Reuse the existing transcript for an automatic language choice.
      let transcript = panel.transcript;
      const hasTranscript = Boolean(transcript?.segments.length);
      const separate = hasTranscript && selectedLanguage !== 'auto' && transcript.language !== selectedLanguage;
      if (!hasTranscript || separate) {
        status('Ton wird transkribiert …');
        transcript = await panel.create({ language: selectedLanguage, onStatus: status, signal: controller.signal, saveResult: !separate });
      }
      controller.signal.throwIfAborted();
      if (!transcript?.segments.length) throw new Error(panel.status() || 'Keine Sprache erkannt.');
      if (target === 'none') load(transcript, true, separate);
      else {
        status('Untertitel werden übersetzt …');
        const result = await askVideoAI(() => ({ kind: 'video', name: recording.name, segments: transcript.segments }),
          { action: 'translate', language: target, signal: controller.signal });
        controller.signal.throwIfAborted();
        load({ segments: result.translation.segments }, true, true);
      }
      status(`${segments.length} Sprechabschnitte`);
    } catch (error) {
      status(error.name === 'AbortError' ? 'Abgebrochen.' : error.message);
    } finally {
      controller = undefined; $('cancelVideoSubs').hidden = true; $('createVideoSubs').disabled = false;
    }
  };
  $('cancelVideoSubs').onclick = () => controller?.abort();
  for (const format of ['srt', 'vtt']) {
    $('videoSubs' + (format === 'srt' ? 'Srt' : 'Vtt')).onclick = async () => {
      try {
        const edit = getEdit(), current = values();
        const cues = captionCues(segments, edit.plan, current.wordsPerLine, current.lines);
        if (!cues.length) throw new Error('Im gewählten Ausschnitt liegen keine Untertitel.');
        await download(subtitleFile(cues, format), format);
      } catch (error) { status(error.message); }
    };
  }
  const setPosition = (x, y, width) => {
    change('Width', Math.round(clamp(width, 15, 100)));
    change('X', Math.round(clamp(x, 0, 100 - Number($('videoSubsWidth').value))));
    change('Y', Math.round(clamp(y, 0, 100)));
    onChange();
  };
  frame.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pane.hidden) return;
    const span = frame.offsetWidth * 100 / currentStyle.width, box = stage.querySelector('canvas').getBoundingClientRect();
    if (!span || !box.height) return;
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, style: currentStyle, span, height: box.height,
      widthOnly: event.target.classList.contains('video-subtitle-resize') };
    frame.setPointerCapture(event.pointerId);
  });
  frame.addEventListener('pointermove', event => {
    if (drag?.pointer !== event.pointerId) return;
    const dx = (event.clientX - drag.x) * 100 / drag.span, dy = (event.clientY - drag.y) * 100 / drag.height;
    const { x, y, width } = drag.style;
    if (drag.widthOnly) setPosition(x, y, Math.min(100 - x, width + dx));
    else setPosition(x + dx, y + dy, width);
  });
  frame.addEventListener('lostpointercapture', () => { drag = null; });
  frame.addEventListener('keydown', event => {
    const dx = { ArrowLeft: -1, ArrowRight: 1 }[event.key] || 0, dy = { ArrowUp: -1, ArrowDown: 1 }[event.key] || 0;
    if (!dx && !dy) return;
    event.preventDefault();
    const { x, y, width } = currentStyle;
    if (event.target.classList.contains('video-subtitle-resize')) setPosition(x, y, Math.min(100 - x, width + dx + dy));
    else setPosition(x + dx, y + dy, width);
  });
  render(); refresh();
  return { values, updateFrame,
    transcriptChanged(value) {
      if (!customized) load(value, $('videoSubsBurn').checked);
      else onChange();
    },
    isRunning: () => Boolean(controller),
    dispose() { controller?.abort(); frame.remove(); globalThis.chrome?.storage?.onChanged?.removeListener(storageChanged); } };
}
