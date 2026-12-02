// The crop panel of the video editor and its frame over the video. The crop is
// in pixels of the original video; null means the whole picture.
import { MIN_CROP, contentBox, fitRatio, normalizeCrop } from './video-crop.js';

const RATIOS = [['free', 'Frei', 0], ['16:9', '16:9', 16 / 9], ['9:16', '9:16', 9 / 16], ['1:1', '1:1', 1], ['4:3', '4:3', 4 / 3], ['4:5', '4:5', 4 / 5]];
const CORNERS = [['nw', 'Ecke oben links'], ['ne', 'Ecke oben rechts'], ['sw', 'Ecke unten links'], ['se', 'Ecke unten rechts']];
const FIELDS = [['videoCropWidth', 'width', 'Breite'], ['videoCropHeight', 'height', 'Höhe'], ['videoCropX', 'x', 'Links'], ['videoCropY', 'y', 'Oben']];
const gcd = (a, b) => b ? gcd(b, a % b) : a;
export const ratioLabel = (width, height) => { const d = gcd(width, height) || 1; return width / d <= 32 && height / d <= 32 ? `${width / d}:${height / d}` : `${(width / height).toFixed(2)}:1`; };

export function createCropper({ video, stage, size, outputSize, onChange, onStatus }) {
  const full = { x: 0, y: 0, width: size.width, height: size.height };
  const panel = document.createElement('details'); panel.id = 'videoCropDetails'; panel.className = 'video-edit-details';
  const field = ([id, , label]) => `<label>${label}<span class="crop-field"><input id="${id}" type="number" min="0" step="2"><span aria-hidden="true">px</span></span></label>`;
  panel.innerHTML = `<summary>Zuschneiden</summary>
    <div class="crop-fields">
      <div class="crop-ratios" role="group" aria-label="Seitenverhältnis">${RATIOS.map(([key, label, ratio]) => `<button class="crop-ratio" type="button" data-ratio="${key}" aria-pressed="false"><span class="crop-ratio-icon" style="${ratio ? `width:${ratio >= 1 ? 14 : Math.round(14 * ratio)}px;height:${ratio >= 1 ? Math.round(14 / ratio) : 14}px` : 'width:14px;height:14px;border-style:dashed'}" aria-hidden="true"></span>${label}</button>`).join('')}</div>
      <div class="crop-grid">${field(FIELDS[0])}<button id="videoCropLock" class="crop-lock" type="button" aria-pressed="false" aria-label="Seitenverhältnis beibehalten" title="Seitenverhältnis beibehalten"><span class="ico ico-link" aria-hidden="true"></span></button>${field(FIELDS[1])}${field(FIELDS[2])}<span></span>${field(FIELDS[3])}</div>
      <div class="crop-actions"><button id="videoCropCenter" class="button secondary" type="button">Zentrieren</button><button id="videoCropBars" class="button secondary" type="button">Schwarze Ränder entfernen</button><button id="videoCropReset" class="button secondary" type="button">Zurücksetzen</button></div>
      <div class="crop-output"><label>Auflösung <select id="videoCropScale"><option value="source">Wie Ausschnitt</option><option value="1080">1080p</option><option value="720">720p</option></select></label><span>Ergebnis <b id="videoCropResult"></b></span></div>
    </div>`;
  const frame = document.createElement('div'); frame.className = 'crop-overlay'; frame.hidden = true;
  frame.innerHTML = `<div class="crop-shade"></div><div class="crop-frame" role="group" aria-label="Ausschnitt verschieben" tabindex="0"><span class="crop-third" data-third="v1"></span><span class="crop-third" data-third="v2"></span><span class="crop-third" data-third="h1"></span><span class="crop-third" data-third="h2"></span><span class="crop-size"></span>${CORNERS.map(([corner, label]) => `<button class="crop-corner" type="button" data-corner="${corner}" aria-label="${label}"></button>`).join('')}</div>`;
  stage.append(frame);
  const $ = selector => panel.querySelector(selector), box = frame.querySelector('.crop-frame');
  let crop = { ...full }, ratioKey = 'free', lock = false, drag = null;

  const ratio = () => lock ? (RATIOS.find(item => item[0] === ratioKey)?.[2] || crop.width / crop.height) : 0;
  const value = () => normalizeCrop(crop, size);
  function set(next, { keepRatio = true } = {}) {
    const rv = keepRatio ? ratio() : 0;
    let { x, y, width, height } = next;
    width = Math.min(size.width, Math.max(MIN_CROP, width)); height = Math.min(size.height, Math.max(MIN_CROP, height));
    if (rv) { if (width / rv > size.height) width = size.height * rv; height = width / rv; }
    crop = { ...(normalizeCrop({ x, y, width, height }, size) || full) };
    render(); onChange();
  }
  function render() {
    for (const button of panel.querySelectorAll('.crop-ratio')) button.setAttribute('aria-pressed', String(button.dataset.ratio === ratioKey));
    $('#videoCropLock').setAttribute('aria-pressed', String(lock));
    for (const [id, key] of FIELDS) { const input = $('#' + id); if (document.activeElement !== input) input.value = crop[key]; }
    const out = outputSize({ crop: value(), scale: $('#videoCropScale').value }, size);
    $('#videoCropResult').textContent = `${out.width} × ${out.height} · ${ratioLabel(out.width, out.height)}`;
    const percent = (v, total) => `${v / total * 100}%`;
    Object.assign(box.style, { left: percent(crop.x, size.width), top: percent(crop.y, size.height), width: percent(crop.width, size.width), height: percent(crop.height, size.height) });
    frame.querySelector('.crop-size').textContent = `${crop.width} × ${crop.height}`;
    frame.hidden = !panel.open;
  }

  panel.addEventListener('toggle', render);
  for (const button of panel.querySelectorAll('.crop-ratio')) button.onclick = () => {
    const entry = RATIOS.find(item => item[0] === button.dataset.ratio); ratioKey = entry[0];
    if (!entry[2]) { lock = false; render(); return; }
    lock = true; crop = fitRatio(entry[2], size); render(); onChange();
  };
  $('#videoCropLock').onclick = () => { lock = !lock; if (!lock) ratioKey = 'free'; render(); };
  for (const [id, key] of FIELDS) $('#' + id).addEventListener('change', event => {
    const number = Math.round(Number(event.target.value)); if (!Number.isFinite(number)) { render(); return; }
    // With a kept ratio, a new height sets the width, which then sets the height again.
    const next = { ...crop, [key]: number }; if (key === 'height' && ratio()) next.width = number * ratio();
    set(next);
  });
  $('#videoCropCenter').onclick = () => set({ ...crop, x: (size.width - crop.width) / 2, y: (size.height - crop.height) / 2 }, { keepRatio: false });
  $('#videoCropReset').onclick = () => { ratioKey = 'free'; lock = false; set({ ...full }, { keepRatio: false }); };
  $('#videoCropScale').addEventListener('change', () => { render(); onChange(); });
  // Black bars: the current frame, scaled down, is searched from its edges.
  $('#videoCropBars').onclick = () => {
    const canvas = document.createElement('canvas'), scale = Math.min(1, 480 / size.width); canvas.width = Math.round(size.width * scale); canvas.height = Math.round(size.height * scale);
    const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const found = contentBox(context.getImageData(0, 0, canvas.width, canvas.height));
    if (found.width >= canvas.width - 1 && found.height >= canvas.height - 1) { onStatus('Keine schwarzen Ränder gefunden.'); return; }
    ratioKey = 'free'; lock = false;
    const inset = 1 / scale; // One preview pixel inwards, so no dark edge remains.
    set({ x: found.x / scale + inset, y: found.y / scale + inset, width: found.width / scale - 2 * inset, height: found.height / scale - 2 * inset }, { keepRatio: false });
  };

  // Dragging the frame moves it; a corner resizes it, keeping the ratio when it is locked.
  box.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    drag = { corner: event.target.closest('.crop-corner')?.dataset.corner, x: event.clientX, y: event.clientY, start: { ...crop }, pointer: event.pointerId };
    box.setPointerCapture(event.pointerId); event.preventDefault();
  });
  box.addEventListener('pointermove', event => {
    if (drag?.pointer !== event.pointerId) return;
    const factor = size.width / stage.getBoundingClientRect().width, dx = (event.clientX - drag.x) * factor, dy = (event.clientY - drag.y) * factor, o = drag.start;
    if (!drag.corner) { set({ ...o, x: o.x + dx, y: o.y + dy }, { keepRatio: false }); return; }
    const west = drag.corner[1] === 'w', north = drag.corner[0] === 'n', right = o.x + o.width, bottom = o.y + o.height, rv = ratio();
    let width = Math.max(MIN_CROP, Math.min(west ? o.width - dx : o.width + dx, west ? right : size.width - o.x));
    let height = rv ? width / rv : Math.max(MIN_CROP, Math.min(north ? o.height - dy : o.height + dy, north ? bottom : size.height - o.y));
    const room = north ? bottom : size.height - o.y;
    if (rv && height > room) { height = room; width = height * rv; }
    set({ x: west ? right - width : o.x, y: north ? bottom - height : o.y, width, height }, { keepRatio: false });
  });
  const endDrag = event => { if (drag?.pointer === event.pointerId) drag = null; };
  box.addEventListener('pointerup', endDrag); box.addEventListener('pointercancel', endDrag);
  // Arrow keys move the focused frame by 2 px (Shift: 20 px).
  box.addEventListener('keydown', event => {
    const step = event.shiftKey ? 20 : 2, move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!move || event.target !== box) return; event.preventDefault(); event.stopPropagation();
    set({ ...crop, x: crop.x + move[0], y: crop.y + move[1] }, { keepRatio: false });
  });

  render();
  return {
    element: panel,
    value,
    scale: () => $('#videoCropScale').value,
    setDisabled(disabled) { for (const element of panel.querySelectorAll('button,input,select')) element.disabled = disabled; frame.inert = disabled; },
    dispose() { frame.remove(); },
  };
}
