import { DEFAULT_TEXT_SIZE, effects, fonts } from './video-text.js';
import { railButton } from './editor-rail.js';

const option = ([key, label]) => `<option value="${key}">${label}</option>`;
const select = (id, label, options) => `<label>${label}<select id="${id}">${options.map(option).join('')}</select></label>`;
const field = (id, label, value, min, max, step = 1) => `<label>${label}<input id="${id}" type="number" value="${value}" min="${min}" max="${max}" step="${step}"></label>`;
const checkbox = (id, label) => `<label class="video-check"><input id="${id}" type="checkbox">${label}</label>`;
const color = (id, label, value) => `<label>${label}<input id="${id}" type="color" value="${value}"></label>`;
export const button = (id, label, primary = false, icon = '') => `<button id="${id}" type="button" class="button ${primary ? 'primary' : 'secondary'}">${icon ? `<span class="ico ico-${icon}" aria-hidden="true"></span>` : ''}${label}</button>`;
const row = content => `<div class="video-fields">${content}</div>`;
const advanced = content => `<details class="video-advanced"><summary>Erweitert</summary>${content}</details>`;
const languages = [['de', 'Deutsch'], ['en', 'Englisch'], ['fr', 'Französisch'], ['es', 'Spanisch'], ['it', 'Italienisch'], ['nl', 'Niederländisch'], ['pl', 'Polnisch'], ['pt', 'Portugiesisch']];
const sizes = [['32', 'Klein'], [String(DEFAULT_TEXT_SIZE), 'Mittel'], ['60', 'Groß']];
const weight = [['700', 'Fett'], ['400', 'Normal']];

export const tools = [
  ['trim', 'Kürzen', 'scissors'], ['crop', 'Zuschneiden', 'crop'], ['audio', 'Ton', 'volume-x'],
  ['text', 'Text', 'type'], ['subs', 'Untertitel', 'message-square'], ['mark', 'Markieren', 'square'],
  ['transcript', 'Transkript', 'scan-text'], ['ai', 'KI', 'sparkles'], ['export', 'Exportieren', 'download']
];

const styleFields = (prefix, subtitle = false) => row(
  select(prefix + 'Font', 'Schriftart', fonts) + select(prefix + 'Weight', 'Stil', weight) +
  field(prefix + 'FontSize', 'Größe (px bei 1080p)', DEFAULT_TEXT_SIZE, 12, 160) + color(prefix + 'Color', 'Textfarbe', '#ffffff') +
  color(prefix + 'Box', 'Kastenfarbe', '#000000') + field(prefix + 'Opacity', 'Deckkraft (%)', 78, 0, 100) +
  field(prefix + 'Radius', 'Ecken (px)', 0, 0, 32) + checkbox(prefix + 'Outline', 'Textkontur') +
  (subtitle ? '' : select(prefix + 'Enter', 'Einblenden', effects) + select(prefix + 'Exit', 'Ausblenden', effects)) +
  field(prefix + 'EffectDuration', 'Effektdauer (s)', .5, .1, 5, .1)
);
const timing = prefix => row(field(prefix + 'Start', 'Ab Sek.', 0, 0, 0, .1) + field(prefix + 'End', 'Bis Sek.', 0, 0, 0, .1));

const panels = {
  trim: `<div id="videoTrimTools"></div><details class="video-advanced"><summary>Übergänge</summary>
    ${checkbox('videoFadeIn', 'Am Anfang einblenden')}${checkbox('videoFadeOut', 'Am Ende ausblenden')}
    ${checkbox('videoFadeCuts', 'An Schnitten über Schwarz blenden')}${field('videoFadeDuration', 'Dauer (s)', .5, .1, 3, .1)}</details>`,
  crop: '<div id="videoCropSlot"></div>',
  audio: `${field('videoVolume', 'Lautstärke (%)', 100, 0, 200)}
    ${select('videoSpeed', 'Geschwindigkeit', [['1', '1×'], ['0.75', '0,75×'], ['1.25', '1,25×'], ['1.5', '1,5×'], ['2', '2×']])}
    ${checkbox('videoNoise', 'Tieffrequentes Rauschen reduzieren')}${checkbox('videoNormalize', 'Lautstärke angleichen')}
    ${checkbox('videoFastPauses', 'Tempo nur in Sprechpausen ändern')}
    <label>Hintergrundmusik<input id="videoMusic" type="file" accept="audio/*"></label>
    ${button('removeVideoMusic', 'Musik entfernen')}${field('videoMusicVolume', 'Musiklautstärke (%)', 20, 0, 100)}
    ${checkbox('videoDuckMusic', 'Musik bei Sprache absenken')}`,
  text: `<label>Text<textarea id="videoCaptionText" rows="3" maxlength="500"></textarea></label>
    ${timing('videoCaption')}${select('videoCaptionSize', 'Größe', sizes)}${select('videoCaptionEffect', 'Effekt', effects)}
    ${button('videoCaptionPreview', 'Effekt ansehen')}${advanced(styleFields('videoCaption'))}
    ${button('addVideoCaption', 'Weiteren Text hinzufügen')}<div id="videoCaptionList"></div>`,
  subs: `${row(select('videoSubsLanguage', 'Sprache', [['auto', 'Automatisch'], ...languages]) + select('videoSubsTranslate', 'Übersetzen in', [['none', 'Nicht übersetzen'], ...languages]))}
    ${button('createVideoSubs', 'Untertitel erstellen', true)}${button('cancelVideoSubs', 'Abbrechen')}
    <p id="videoSubsStatus" role="status" class="status"></p>
    ${row(select('videoSubsPreset', 'Vorlage', [['classic', 'Klassisch'], ['karaoke', 'Karaoke'], ['marked', 'Markiert'], ['minimal', 'Minimal']]) + select('videoSubsSize', 'Größe', sizes))}
    <div class="video-fields video-subtitle-profile"><label>Name der Vorlage<input id="videoSubsProfileName" type="text" maxlength="40" placeholder="z. B. Kundenvideo"></label>
      ${button('saveVideoSubsProfile', 'Als Vorlage speichern', false, 'save')}${button('deleteVideoSubsProfile', 'Vorlage löschen', false, 'trash')}</div>
    ${select('videoSubsHighlight', 'Gesprochenes Wort', [['none', 'Aus'], ['color', 'Farbe'], ['box', 'Markiert'], ['build', 'Aufbauen']])}
    ${color('videoSubsHighlightColor', 'Farbe der Hervorhebung', '#ffe45c')}
    <p class="muted" id="videoSubsTiming" hidden>Wortzeiten werden aus den Sprechabschnitten geschätzt.</p>
    ${select('videoSubsPosition', 'Position', [['bottom', 'Unten'], ['center', 'Mitte'], ['top', 'Oben'], ['free', 'Frei']])}
    <div id="videoSubsPositionFields" hidden>${row(field('videoSubsX', 'Links (%)', 5, 0, 85) + field('videoSubsY', 'Höhe der Mitte (%)', 93, 0, 100) + field('videoSubsWidth', 'Breite (%)', 90, 15, 100))}</div>
    ${advanced(styleFields('videoSubs', true) + row(select('videoSubsLines', 'Zeilen', [['2', '2'], ['1', '1']]) + select('videoSubsWordsPerLine', 'Wörter je Zeile', [['7', '7'], ['5', '5'], ['3', '3']])) +
      '<label>Wörter hervorheben (mit Komma trennen)<input id="videoSubsKeywords" type="text" maxlength="300"></label>' +
      select('videoSubsEnter', 'Einblenden je Zeile', effects))}
    <details id="videoSubsEdit" class="video-advanced"><summary>Zeilen bearbeiten</summary><div id="videoSubsLinesEdit"></div>${row(button('videoSubsPrevious', 'Zurück') + button('videoSubsNext', 'Weiter'))}</details>
    ${checkbox('videoSubsBurn', 'Ins Video einbrennen')}${row(button('videoSubsSrt', 'SRT herunterladen') + button('videoSubsVtt', 'VTT herunterladen'))}`,
  mark: `${select('videoShapeType', 'Markierung', [['none', 'Auswählen'], ['rectangle', 'Rahmen'], ['arrow', 'Pfeil'], ['redact', 'Schwärzen'], ['blur', 'Weichzeichnen']])}
    ${color('videoShapeColor', 'Farbe', '#ef4444')}<div id="videoBlurFields" hidden>${field('videoBlurStrength', 'Unschärfe', 16, 4, 40)}${button('trackVideoBlur', 'Bewegung verfolgen')}${button('cancelVideoTracking', 'Verfolgung abbrechen')}</div>
    ${timing('videoShape')}${row(field('videoShapeX', 'Links (%)', 10, 0, 99) + field('videoShapeY', 'Oben (%)', 10, 0, 99) + field('videoShapeWidth', 'Breite (%)', 30, 1, 100) + field('videoShapeHeight', 'Höhe (%)', 20, 1, 100))}
    ${button('addVideoShapeButton', 'Markierung hinzufügen')}<div id="videoShapeList" class="video-shape-list"></div>`,
  transcript: '<div id="videoTranscriptSlot"></div>',
  ai: `<label>Eigener Prompt<textarea id="aiPrompt" rows="3" maxlength="1500" placeholder="Schreib eine kurze Anleitung in Schritten aus diesem Video"></textarea></label>
    ${checkbox('videoAIProposals', 'Darf Änderungen vorschlagen')}${row(button('videoAIRun', 'Ausführen', true) + button('videoAICancel', 'Abbrechen'))}
    <div class="video-ai-presets">${button('videoAICuts', 'Füllwörter und Pausen finden')}${button('videoAIPrivate', 'Vertrauliches finden')}${button('videoAIChapters', 'Kapitel erstellen')}${button('videoAITitle', 'Titel und Beschreibung')}${button('videoAISummary', 'Zusammenfassung und Aufgaben')}</div>
    <p id="videoAIStatus" class="status" role="status"></p><div id="videoAIResult"></div><div id="videoAIProposalList"></div>`,
  export: `<div id="videoChangeList"></div>${select('videoExportFormat', 'Format', [['auto', 'Automatisch']])}
    ${button('downloadVideoButton', 'Als Datei herunterladen', true)}
    <div id="videoExportResult" class="video-export-result" hidden>${button('videoSaveOneDrive', 'In OneDrive')}${button('videoSaveGoogleDrive', 'In Google Drive')}${button('analyzeEditedVideoButton', 'KI für diese Kopie')}</div>`
};
// Exportieren opens from the "…" menu, so the sidebar lists only the editing tools.
const menuTools = new Set(['export']);

// In the page bar before the "…" menu: saves the edited video as a new recording in the library.
export const saveBarMarkup = () => `<progress id="videoSaveProgress" max="1" value="0" hidden aria-label="Fortschritt beim Speichern"></progress>
  ${button('cancelVideoSaveButton', 'Abbrechen')}
  <button id="saveVideoButton" type="button" class="button primary"><span class="ico ico-save" aria-hidden="true"></span><span>Speichern</span></button>`;

export function editorMarkup() {
  return `<nav class="video-tool-nav tool-rail" aria-label="Video-Werkzeuge">${tools.filter(([id]) => !menuTools.has(id)).map(([id, label, icon]) =>
    railButton({ className: 'video-tool', attributes: `data-video-tool="${id}" aria-controls="video-pane-${id}" aria-pressed="false"`, icon, label })).join('')}</nav>
    <div class="video-tool-panel tool-panel">${tools.map(([id, label]) => `<section hidden class="video-pane" id="video-pane-${id}" aria-labelledby="video-title-${id}">
    <h2 id="video-title-${id}">${label}</h2>${panels[id]}</section>`).join('')}
    <p id="videoEditStatus" class="status" role="status"></p></div>
    <div class="video-editor-main work-area"><div id="videoPlayerSlot"></div><div id="videoTrimmerSlot"></div></div>`;
}

export function styleValues($, prefix) {
  return Object.fromEntries(['Font', 'Weight', 'FontSize', 'Color', 'Box', 'Opacity', 'Radius', 'Outline', 'Enter', 'Exit',
    'EffectDuration', 'X', 'Y', 'Width', 'Highlight', 'HighlightColor', 'Keywords'].flatMap(key => {
    const field = $(prefix + key);
    return field ? [[key[0].toLowerCase() + key.slice(1), field.type === 'checkbox' ? field.checked : field.value]] : [];
  }));
}

const userText = option => Boolean(option?.closest('[translate=no],[data-user-title]'));
// The native element holds the value and remains usable without Popover support.
export function styleSelect(select) {
  if (!HTMLElement.prototype.showPopover) return;
  const control = document.createElement('button'), menu = document.createElement('div');
  // The native select keeps the label association; the new trigger names itself.
  // The label's own text, read when needed: the page translates it in place.
  const labelText = Array.from(select.closest('label')?.childNodes || []).filter(node => node.nodeType === Node.TEXT_NODE);
  const name = () => labelText.map(node => node.data).join('').trim() || select.getAttribute('aria-label');
  control.type = 'button'; control.className = 'video-select-trigger';
  menu.popover = 'auto'; menu.className = 'video-select-menu'; menu.id = select.id + '-options';
  menu.setAttribute('role', 'group');
  control.setAttribute('aria-controls', menu.id); control.setAttribute('aria-expanded', 'false');
  select.after(control, menu);
  select.classList.add('video-native-select'); select.tabIndex = -1; select.setAttribute('aria-hidden', 'true');
  function sync() {
    // A span lets a long value end in "…" instead of widening the field.
    const text = select.selectedOptions[0]?.text || '';
    // The title shows a value cut off with "…" in full; a user's own value stays as written.
    control.replaceChildren(Object.assign(document.createElement('span'), { textContent: text }));
    control.translate = !userText(select.selectedOptions[0]);
    control.title = text;
    control.setAttribute('aria-label', `${name()}: ${text}`);
    menu.setAttribute('aria-label', name() || 'Optionen');
    control.disabled = select.disabled;
  }
  select.addEventListener('change', sync);
  // The options changed elsewhere: an open menu would offer stale entries.
  select.addEventListener('sync', () => { sync(); if (menu.matches(':popover-open')) menu.hidePopover(); });
  // Also after the page translates the label or the options to another interface language;
  // an open menu then lists the options in the new language.
  const observer = new MutationObserver(() => { sync(); if (menu.matches(':popover-open')) fill(); });
  observer.observe(select, { attributes: true, attributeFilter: ['disabled', 'aria-label'], subtree: true, characterData: true });
  for (const node of labelText) observer.observe(node, { characterData: true });
  function fill() {
    const focused = Array.from(menu.querySelectorAll('button')).indexOf(document.activeElement);
    menu.replaceChildren(...Array.from(select.options).flatMap(item => {
      const group = item.parentElement.tagName === 'OPTGROUP' && item === item.parentElement.firstElementChild
        ? [Object.assign(document.createElement('p'), { className: 'video-select-group', textContent: item.parentElement.label })] : [];
      const entry = document.createElement('button');
      entry.type = 'button'; entry.textContent = item.text; entry.translate = !userText(item);
      entry.disabled = item.disabled;
      entry.setAttribute('aria-pressed', String(item.selected));
      entry.onclick = () => {
        if (item.parentElement?.closest('select') !== select) { menu.hidePopover(); control.focus(); return; }
        select.value = item.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        menu.hidePopover(); control.focus();
      };
      return [...group, entry];
    }));
    if (focused >= 0) menu.querySelectorAll('button')[focused]?.focus();
  }
  control.onclick = event => {
    event.preventDefault();
    if (menu.matches(':popover-open')) { menu.hidePopover(); return; }
    fill();
    menu.showPopover();
    const rect = control.getBoundingClientRect();
    menu.style.minWidth = `${rect.width}px`;
    const maxHeight = Math.max(64, Math.max(rect.top, innerHeight - rect.bottom) - 8);
    menu.style.maxHeight = `${Math.min(240, maxHeight)}px`;
    const height = menu.offsetHeight;
    menu.style.top = `${rect.bottom + height + 4 <= innerHeight ? rect.bottom + 4 : Math.max(4, rect.top - height - 4)}px`;
    menu.style.left = `${Math.max(4, Math.min(rect.left, innerWidth - menu.offsetWidth - 4))}px`;
    (menu.querySelector('[aria-pressed="true"]:not(:disabled)') || menu.querySelector('button:not(:disabled)'))?.focus();
  };
  menu.addEventListener('toggle', () => control.setAttribute('aria-expanded', String(menu.matches(':popover-open'))));
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      menu.hidePopover(); control.focus();
      if (event.key === 'Escape') event.preventDefault();
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const entries = Array.from(menu.querySelectorAll('button:not(:disabled)'));
      const index = entries.indexOf(document.activeElement);
      entries[event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 :
        (index + entries.length + (event.key === 'ArrowDown' ? 1 : -1)) % entries.length]?.focus();
    }
  });
  sync();
}
