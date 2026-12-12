import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const extension = new URL('../chrome-extension/', import.meta.url);

// recording: fields merged into the video fixture, such as saveDestination, folderSavedAt or cloud.
// The theme is chosen in Settings; here it changes the stored preference, as Settings does.
const chooseTheme = (page, theme) => page.evaluate(theme => window.__setPreferences({ quality: '1080p', theme }), theme);

async function editor(page, { imported = false, ocr = false, video = false, unavailable = false, storageFails = false, recording = {}, finished = false, googleReview = '', starPrompt } = {}) {
  await page.route('**/extension-ui/**', async route => {
    const name = new URL(route.request().url()).pathname.replace('/extension-ui/', '');
    if (name.includes('..') || !/^[a-z0-9/_.-]+$/i.test(name)) return route.abort();
    if (googleReview && name === 'star-prompt.js') {
      const source = await readFile(new URL(name, extension), 'utf8');
      return route.fulfill({ contentType: 'application/javascript', body: source.replace(/GOOGLE_REVIEW_URL = "[^"]*"/, `GOOGLE_REVIEW_URL = ${JSON.stringify(googleReview)}`) });
    }
    const contentType = /\.m?js$/.test(name) ? 'application/javascript' : name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : name.endsWith('.svg') ? 'image/svg+xml' : name.endsWith('.webp') ? 'image/webp' : 'application/octet-stream';
    await route.fulfill({ contentType, body: await readFile(new URL(name, extension)) });
  });
  // starPrompt: saved prompt state before this page's first load, such as { finished: 9 }.
  if (starPrompt) await page.addInitScript(starPrompt => {
    if (sessionStorage.getItem('starPromptSeeded')) return;
    sessionStorage.setItem('starPromptSeeded', '1');
    localStorage.setItem('editorTestStore', JSON.stringify({ ...JSON.parse(localStorage.getItem('editorTestStore') || '{}'), starPrompt }));
  }, starPrompt);
  await page.addInitScript(({ video, unavailable, storageFails, recording }) => {
    window.__downloads = []; window.__messages = []; window.__printCalls = 0; window.__clipboard = [];
    // One pixel inside the redacted area (20–200) and one outside it.
    window.samplePixels = async blob => {
      const bitmap = await createImageBitmap(blob), canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const context = canvas.getContext('2d'); context.drawImage(bitmap, 0, 0); bitmap.close();
      return { redacted: [...context.getImageData(100, 100, 1, 1).data], untouched: [...context.getImageData(300, 250, 1, 1).data] };
    };
    const storageListeners = new Set();
    const preferences = () => JSON.parse(localStorage.getItem('editorTestPreferences') || '{"quality":"1080p"}');
    window.__stored = () => JSON.parse(localStorage.getItem('editorTestStore') || '{}');
    window.__setPreferences = value => {
      const oldValue = preferences(); localStorage.setItem('editorTestPreferences', JSON.stringify(value));
      for (const listener of storageListeners) listener({ recorderPreferences: { oldValue, newValue: value } }, 'local');
    };
    // Another editor tab writing the shared store reaches this tab like chrome.storage.onChanged.
    addEventListener('storage', event => {
      if (event.key !== 'editorTestStore') return;
      const before = JSON.parse(event.oldValue || '{}'), after = JSON.parse(event.newValue || '{}');
      const changes = Object.fromEntries(Object.keys({ ...before, ...after })
        .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
        .map(key => [key, { oldValue: before[key], newValue: after[key] }]));
      for (const listener of storageListeners) listener(changes, 'local');
    });
    window.print = () => window.__printCalls++;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.__clipboard.push(text); },
      write: async items => { window.__clipboard.push(await (await items[0].getType('image/png')).text()); },
    } });
    window.chrome = {
      storage: {
        local: {
          get: async () => { if (storageFails) throw new Error('Storage unavailable'); return { ...window.__stored(), recorderPreferences: preferences() }; },
          set: async ({ recorderPreferences, ...rest }) => {
            if (storageFails) throw new Error('Storage unavailable');
            if (recorderPreferences) window.__setPreferences(recorderPreferences);
            localStorage.setItem('editorTestStore', JSON.stringify({ ...window.__stored(), ...rest }));
          },
        },
        onChanged: { addListener: listener => storageListeners.add(listener), removeListener: listener => storageListeners.delete(listener) },
      },
      runtime: {
        id: 'a'.repeat(32), getURL: path => `${location.origin}/extension-ui/${path}`,
        sendMessage: async message => {
          window.__messages.push(message);
          if (message.type === 'RENAME_RECORDING') await new Promise(resolve => setTimeout(resolve, 300));
          if (message.type === 'GET_RECORDING') {
            if (unavailable) return { ok: false, error: 'Die Testaufnahme ist nicht verfügbar.' };
            if (video) {
              const fixture = document.createElement('canvas'); fixture.width = 320; fixture.height = 180;
              const context = fixture.getContext('2d'); context.fillStyle = '#16a56c'; context.fillRect(0, 0, 320, 180);
              // recording.withAudio: a tone as WAV, so the transcript has something to hear.
              if (recording.withAudio) {
                const durationMs = (recording.audioSeconds || 1) * 1000;
                const samples = durationMs * 16, wav = new DataView(new ArrayBuffer(44 + samples * 2)), text = (at, value) => [...value].forEach((char, index) => wav.setUint8(at + index, char.charCodeAt(0)));
                text(0, 'RIFF'); wav.setUint32(4, 36 + samples * 2, true); text(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
                wav.setUint32(24, 16000, true); wav.setUint32(28, 32000, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); text(36, 'data'); wav.setUint32(40, samples * 2, true);
                for (let index = 0; index < samples; index++) wav.setInt16(44 + index * 2, Math.sin(index / 5) * 10000, true);
                const blob = new Blob([wav.buffer], { type: 'audio/wav' });
                const { ExtensionStore } = await import('/extension-ui/capture-core.js');
                const stored = await ExtensionStore.putBlob({ name: 'Video fixture', kind: 'video', durationMs, ...recording }, blob);
                window.__fixtureVideoURL = URL.createObjectURL(blob);
                return { ok: true, recording: stored, objectUrl: window.__fixtureVideoURL };
              }
              const stream = fixture.captureStream(20), recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('video/mp4') ? 'video/mp4' : 'video/webm' }), chunks = [];
              recorder.ondataavailable = event => chunks.push(event.data);
              const stopped = new Promise(resolve => { recorder.onstop = resolve; });
              const frames = setInterval(() => context.fillRect(0, 0, 320, 180), 50);
              recorder.start(); await new Promise(resolve => setTimeout(resolve, recording.fixtureMs || 350)); recorder.stop(); await stopped; clearInterval(frames); stream.getTracks().forEach(track => track.stop());
              window.__fixtureVideoURL = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType }));
              return { ok: true, recording: { id: message.id, name: 'Video fixture', kind: 'video', mimeType: recorder.mimeType, width: 320, height: 180, durationMs: 1000, ...recording }, objectUrl: window.__fixtureVideoURL };
            }
            const fixture = document.createElement('canvas'); fixture.width = 800; fixture.height = 600;
            const context = fixture.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0, 0, 800, 600);
            context.fillStyle = '#111'; context.font = 'bold 48px Arial'; context.fillText('STERNBERG RECORDER', 35, 100);
            context.font = '38px Arial'; context.fillText('Invoice 4278', 35, 180); context.fillText('Quality and safety', 35, 250);
            for (let x = 0; x < 800; x += 4) { context.fillStyle = x % 8 ? '#222' : '#eee'; context.fillRect(x, 350, 4, 160); }
            window.__fixtureURL = fixture.toDataURL();
            return { ok: true, recording: { id: message.id, name: 'Editor fixture', kind: 'image', mimeType: 'image/png', width: 800, height: 600 }, objectUrl: window.__fixtureURL };
          }
          if (message.type === 'CLOUD_STATUS') return { ok: true, providers: { onedrive: { name: 'OneDrive', configured: true, connected: true, folder: window.__noCloudFolder ? null : { id: 'f1', name: 'Videos' } }, ...(window.__stored().cloudClientIds?.gdrive ? { gdrive: { name: 'Google Drive', configured: true, connected: true, folder: { id: 'g1', name: 'Videos' } } } : {}) } };
          if (message.type === 'UPLOAD_TO_CLOUD') return { ok: true, item: { itemId: 'uploaded', webUrl: 'https://onedrive.example/uploaded', name: 'Video fixture.webm' } };
          return { ok: true };
        },
      },
      permissions: { request: async () => true, contains: async () => true },
      downloads: { download: async options => {
        const blob = await fetch(options.url).then(response => response.blob());
        const entry = { filename: options.filename, type: blob.type, bytes: blob.size };
        if (blob.type.startsWith('image/')) {
          const image = await createImageBitmap(blob), output = document.createElement('canvas'); output.width = image.width; output.height = image.height; output.getContext('2d').drawImage(image, 0, 0);
          entry.width = image.width; entry.height = image.height; entry.pixel = [...output.getContext('2d').getImageData(180, 390, 1, 1).data]; image.close();
        } else entry.text = await blob.text();
        window.__downloads.push(entry); return window.__downloads.length;
      } },
    };
  }, { video, unavailable, storageFails, recording });
  await page.goto(`/extension-ui/editor.html?${imported ? 'mode=import' : 'id=fixture-image'}${ocr ? '&tool=ocr' : ''}${finished ? '&finished=1' : ''}`);
  await expect(page.locator(unavailable ? '#errorPanel' : imported ? '#importPanel' : video ? '.video-edit-controls' : '#imageEditor')).toBeVisible();
}
async function draw(page, tool, start, end) {
  await page.locator(`button[data-tool="${tool}"]`).click();
  const box = await page.locator('#overlayCanvas').boundingBox();
  const dimensions = await page.locator('#editorCanvas').evaluate(canvas => ({ width: canvas.width, height: canvas.height }));
  const xy = point => ({ x: box.x + point[0] * box.width / dimensions.width, y: box.y + point[1] * box.height / dimensions.height });
  await page.mouse.move(xy(start).x, xy(start).y); await page.mouse.down(); await page.mouse.move(xy(end).x, xy(end).y, { steps: 8 }); await page.mouse.up();
}
// A screenshot keeps the less used actions in the "…" menu: open it and return the action.
async function menuAction(page, id) { if (!await page.locator('#moreMenu').evaluate(menu => menu.open)) await page.getByLabel('Weitere Aktionen').click(); return page.locator('.more-list #' + id); }
const pixel = (page, x, y) => page.locator('#editorCanvas').evaluate((canvas, { x, y }) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data], { x, y });
const dimensions = page => page.locator('#editorCanvas').evaluate(canvas => ({ width: canvas.width, height: canvas.height }));

test('annotation tools flatten pixel effects, filled shapes and history into exported pixels', async ({ page }) => {
  await editor(page);
  const before = await pixel(page, 180, 390);
  await draw(page, 'redact', [120, 360], [240, 450]);
  expect(await pixel(page, 180, 390)).toEqual([0, 0, 0, 255]);
  await page.locator('#undoButton').click(); expect(await pixel(page, 180, 390)).toEqual(before);
  await page.locator('#redoButton').click(); expect(await pixel(page, 180, 390)).toEqual([0, 0, 0, 255]);
  await page.locator('button[data-tool="rectangle"]').click(); await page.locator('#drawColor').fill('#ef4444'); await page.locator('#fillShape').check();
  await draw(page, 'rectangle', [400, 270], [500, 320]); expect(await pixel(page, 450, 300)).toEqual([239, 68, 68, 255]);
  await draw(page, 'ellipse', [600, 270], [700, 320]); expect(await pixel(page, 650, 295)).toEqual([239, 68, 68, 255]);
  await draw(page, 'line', [50, 300], [200, 300]); expect(await pixel(page, 120, 300)).toEqual([239, 68, 68, 255]);
  await draw(page, 'pixelate', [300, 350], [450, 500]);
  expect(await pixel(page, 370, 400)).not.toEqual([0, 0, 0, 255]);
  await page.locator('#downloadButton').click();
  await expect.poll(() => page.evaluate(() => window.__downloads.length)).toBe(1);
  expect(await page.evaluate(() => window.__downloads[0])).toMatchObject({ type: 'image/png', width: 800, height: 600, pixel: [0, 0, 0, 255] });
});

test('crop, rotation, resize, flip, zoom and undo use the current image coordinates', async ({ page }) => {
  // At 50 % every image pixel maps to a whole screen pixel, so the crop lands exactly.
  await editor(page); await page.locator('#zoomSelect').selectOption('0.5'); await draw(page, 'crop', [20, 20], [620, 420]);
  expect(await dimensions(page)).toEqual({ width: 600, height: 400 });
  await (await menuAction(page, 'rotateRightButton')).click(); expect(await dimensions(page)).toEqual({ width: 400, height: 600 });
  await (await menuAction(page, 'resizeButton')).click(); await page.locator('#resizeWidth').fill('200');
  await expect(page.locator('#resizeHeight')).toHaveValue('300'); await page.locator('#resizePanel button[type=submit]').click();
  expect(await dimensions(page)).toEqual({ width: 200, height: 300 });
  await (await menuAction(page, 'flipHorizontalButton')).click(); await page.locator('#undoButton').click(); await page.locator('#undoButton').click();
  expect(await dimensions(page)).toEqual({ width: 400, height: 600 });
  await page.locator('#zoomSelect').selectOption('2'); expect((await page.locator('#editorCanvas').boundingBox()).width).toBe(800);
  await (await menuAction(page, 'resetButton')).click(); expect(await dimensions(page)).toEqual({ width: 800, height: 600 });
  await page.locator('#zoomSelect').selectOption('fit');
  await page.screenshot({ path: 'artifacts/ScreenRecorder-ImageEditor.png' });
});

test('image import and paste persist originals, and saving an edited copy never overwrites them', async ({ page }) => {
  await editor(page, { imported: true });
  const data = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300; const context = canvas.getContext('2d'); context.fillStyle = '#1a9d6c'; context.fillRect(0, 0, 400, 300); return canvas.toDataURL().split(',')[1]; });
  await page.locator('#imageFile').setInputFiles({ name: 'Original.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
  await expect(page.locator('#imageEditor')).toBeVisible();
  const original = await page.evaluate(async () => { const { ExtensionStore } = await import('/extension-ui/capture-core.js'); const records = await ExtensionStore.list(); return { id: records[0].id, bytes: [...new Uint8Array(await (await ExtensionStore.blob(records[0].id)).arrayBuffer())] }; });
  await draw(page, 'redact', [20, 20], [200, 200]); await (await menuAction(page, 'saveCopyButton')).click();
  await expect(page.locator('#editorStatus')).toContainText('Bildkopie'); await (await menuAction(page, 'saveCopyButton')).click();
  const saved = await page.evaluate(async id => { const { ExtensionStore } = await import('/extension-ui/capture-core.js'); return { records: await ExtensionStore.list(), originalBytes: [...new Uint8Array(await (await ExtensionStore.blob(id)).arrayBuffer())] }; }, original.id);
  expect(saved.records.length).toBe(2); expect(saved.originalBytes).toEqual(original.bytes);
  await expect(page.locator('#openRecorderButton')).toHaveCount(0);
  await page.evaluate(async data => { const blob = await fetch('data:image/png;base64,' + data).then(response => response.blob()); const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'Paste.png', { type: 'image/png' })); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer })); }, data);
  await expect(page.locator('#recordingName')).toHaveValue('Paste');
});

test('JPEG/WebP export, clipboard copy and print actions work', async ({ page }) => {
  await editor(page);
  for (const [format, mime] of [['jpeg', 'image/jpeg'], ['webp', 'image/webp']]) {
    await page.locator('#imageFormat').selectOption(format); await page.locator('#downloadButton').click();
    await expect.poll(() => page.evaluate(() => window.__downloads.at(-1)?.type)).toBe(mime);
  }
  await page.locator('#copyImageButton').click(); await expect.poll(() => page.evaluate(() => window.__clipboard.length)).toBe(1);
  await (await menuAction(page, 'printButton')).click(); expect(await page.evaluate(() => window.__printCalls)).toBe(1);
});

test('bundled OCR recognizes screenshot text entirely locally and exports editable text', async ({ page }) => {
  test.setTimeout(120000);
  const remote = []; page.on('request', request => { const url = new URL(request.url()); if (url.protocol.startsWith('http') && !['127.0.0.1', 'localhost'].includes(url.hostname)) remote.push(request.url()); });
  await editor(page, { ocr: true }); await expect(page.locator('#ocrPanel')).toBeVisible();
  await expect(page.locator('#ocrText')).toHaveValue(/STERNBERG RECORDER/, { timeout: 90000 });
  await expect(page.locator('#ocrText')).toHaveValue(/4278/);
  await page.screenshot({ path: 'artifacts/ScreenRecorder-OCR.png' });
  await page.locator('#copyTextButton').click(); expect(await page.evaluate(() => window.__clipboard.at(-1))).toContain('STERNBERG RECORDER');
  await page.locator('#ocrText').fill('Corrected text'); await page.locator('#downloadTextButton').click();
  await expect.poll(() => page.evaluate(() => window.__downloads.at(-1)?.text)).toBe('Corrected text'); expect(remote).toEqual([]);
});

test('OCR can be cancelled during setup and retried without a stuck worker', async ({ page }) => {
  test.setTimeout(120000);
  await editor(page); await page.locator('#showOCRButton').click();
  await page.locator('#runOCRButton').click(); await expect(page.locator('#cancelOCRButton')).toBeVisible();
  await page.locator('#cancelOCRButton').click(); await expect(page.locator('#ocrStatus')).toHaveText('Texterkennung abgebrochen.');
  await expect(page.locator('#runOCRButton')).toBeEnabled(); await page.locator('#runOCRButton').click();
  await expect(page.locator('#ocrText')).toHaveValue(/STERNBERG RECORDER/, { timeout: 90000 });
});

test('the AI assistant analyses the edited image in the browser and leaves the original untouched', async ({ page }) => {
  const requests = [];
  await page.route('https://api.anthropic.com/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'content-type,anthropic-version,x-api-key,anthropic-dangerous-direct-browser-access' } });
    requests.push(route.request().postDataJSON());
    await route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ summary: 'Fixture summary' }) }] } });
  });
  // The assistant uses the setup saved in the settings.
  await page.addInitScript(() => localStorage.setItem('editorTestStore', JSON.stringify({ ...JSON.parse(localStorage.getItem('editorTestStore') || '{}'), aiSettings: { provider: 'anthropic', keys: { anthropic: 'synthetic-test-key' }, models: {} } })));
  await editor(page, { imported: true });
  await expect(page.locator('#aiAssistantButton')).toBeDisabled();
  const data = await page.evaluate(() => { const image = document.createElement('canvas'); image.width = 400; image.height = 300; const context = image.getContext('2d'); context.fillStyle = '#20a070'; context.fillRect(0, 0, 400, 300); return image.toDataURL().split(',')[1]; });
  await page.locator('#imageFile').setInputFiles({ name: 'Private source.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
  await expect(page.locator('#imageEditor')).toBeVisible();
  const original = await page.evaluate(async () => { const { ExtensionStore } = await import('/extension-ui/capture-core.js'); const records = await ExtensionStore.list(); return { id: records[0].id, bytes: [...new Uint8Array(await (await ExtensionStore.blob(records[0].id)).arrayBuffer())] }; });
  await draw(page, 'redact', [20, 20], [200, 200]);
  await (await menuAction(page, 'aiAssistantButton')).click();
  await expect(page.locator('dialog.cd-assistant')).toBeVisible();
  await expect(page.locator('dialog.cd-assistant [data-image]')).toBeVisible();
  await expect(page.locator('dialog.cd-assistant [data-connection]')).toContainText('Anthropic');
  expect(requests).toHaveLength(0);
  await page.locator('dialog.cd-assistant [data-run]').click();
  await expect.poll(() => requests.length).toBe(1);
  await expect(page.locator('dialog.cd-assistant [data-result]')).toContainText('Fixture summary');
  // The request carries the flattened edit: the redacted area is black.
  const sent = requests[0].messages.at(-1).content.find(part => part.type === 'image').source.data;
  expect(await page.evaluate(async data => samplePixels(await fetch('data:image/png;base64,' + data).then(response => response.blob())), sent)).toEqual({ redacted: [0, 0, 0, 255], untouched: [32, 160, 112, 255] });
  const saved = await page.evaluate(async id => { const { ExtensionStore } = await import('/extension-ui/capture-core.js'); return { records: await ExtensionStore.list(), originalBytes: [...new Uint8Array(await (await ExtensionStore.blob(id)).arrayBuffer())] }; }, original.id);
  expect(saved.records.length).toBe(1); expect(saved.originalBytes).toEqual(original.bytes);
  expect(await page.evaluate(() => window.__messages.some(message => message.type === 'OPEN_AI_ASSISTANT'))).toBe(false);
});

test('editor follows Chrome, remembers overrides and preserves image/export pixels in both themes', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await editor(page);
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  const original = await page.locator('#editorCanvas').evaluate(canvas => canvas.toDataURL());
  await page.emulateMedia({ colorScheme: 'light' }); await expect(root).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' }); await expect(root).toHaveAttribute('data-theme', 'dark');
  await chooseTheme(page, 'light'); await expect(root).toHaveAttribute('data-theme', 'light');
  await page.reload(); await expect(page.locator('#imageEditor')).toBeVisible();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await chooseTheme(page, 'dark'); await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' }); await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.locator('#showOCRButton').click();
  expect(await page.locator('#ocrText').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(30, 33, 40)');
  expect(await page.locator('#canvasViewport').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(15, 17, 21)');
  expect(await page.locator('body').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(22, 24, 29)');
  expect(await page.locator('#runOCRButton').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(61, 107, 235)');
  expect(await page.locator('#editorCanvas').evaluate(canvas => ({ filter: getComputedStyle(canvas).filter, image: canvas.toDataURL() }))).toEqual({ filter: 'none', image: original });
  await page.locator('#downloadButton').click();
  await expect.poll(() => page.evaluate(() => window.__downloads.length)).toBe(1);
  expect(await page.evaluate(() => window.__downloads[0].pixel)).toEqual(await pixel(page, 180, 390));
  await page.screenshot({ path: 'artifacts/ScreenRecorder-ImageEditor-Dark.png' });
  await page.emulateMedia({ media: 'print' });
  expect(await page.locator('body').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(255, 255, 255)');
  expect(await root.evaluate(element => getComputedStyle(element).colorScheme)).toBe('light');
  await expect(page.locator('.topbar')).toBeHidden();
  await page.emulateMedia({ media: 'screen', colorScheme: 'light' });
  await chooseTheme(page, 'system'); await expect(root).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' }); await expect(root).toHaveAttribute('data-theme', 'dark');
});

test('the tenth finished video asks for Chrome Web Store and Google reviews, and later waits ten recordings', async ({ page }) => {
  await editor(page, { video: true, finished: true, starPrompt: { finished: 9 } });
  const prompt = page.getByRole('dialog', { name: 'Gefällt dir OwnScreen?' });
  await expect(prompt).toBeVisible();
  await expect(prompt.getByRole('link', { name: 'Im Chrome Web Store bewerten' })).toHaveAttribute('href', 'https://chromewebstore.google.com/detail/ndmbcajobcjkchmnjnncojfpiokcijfk/reviews');
  await expect(prompt.getByRole('link', { name: 'Auf Google bewerten' })).toHaveAttribute('href', 'https://share.google/MzoXx5j0nuk9owzUE');
  await expect(prompt.getByRole('link', { name: 'oder Stern auf GitHub geben' })).toHaveAttribute('href', 'https://github.com/Sternberg-Consulting-DE/ownscreen');
  await expect(prompt.getByRole('link', { name: 'Mehr auf sternberg-consulting.com' })).toHaveAttribute('href', 'https://sternberg-consulting.com/');
  await expect(prompt.getByRole('checkbox', { name: 'Nicht mehr fragen' })).not.toBeChecked();
  await expect(prompt.getByRole('button', { name: 'Nicht mehr fragen' })).toHaveCount(0);
  await expect(page).not.toHaveURL(/finished=/);
  await prompt.getByRole('button', { name: 'Später' }).click();
  await expect(prompt).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__stored().starPrompt)).toEqual({ finished: 10, nextAt: 20, done: false, store: false, reviewed: false, starred: false });
  await page.reload();
  await expect(page.locator('.video-edit-controls')).toBeVisible();
  await expect(page.locator('dialog.star-prompt')).toHaveCount(0);
});

test('the first finished video does not ask yet', async ({ page }) => {
  await editor(page, { video: true, finished: true });
  await expect(page.locator('.video-edit-controls')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__stored().starPrompt?.finished)).toBe(1);
  await expect(page.locator('dialog.star-prompt')).toHaveCount(0);
});

test('the small "Don\'t ask again" checkbox ends the asking', async ({ page }) => {
  await editor(page, { video: true, finished: true, starPrompt: { finished: 9 } });
  const prompt = page.getByRole('dialog', { name: 'Gefällt dir OwnScreen?' });
  await prompt.getByRole('checkbox', { name: 'Nicht mehr fragen' }).check();
  await prompt.getByRole('button', { name: 'Später' }).click();
  await expect(prompt).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__stored().starPrompt)).toEqual({ finished: 10, nextAt: 20, done: true, store: false, reviewed: false, starred: false });
});

test('with a Google review link, the prompt offers both and remembers the Google review', async ({ page }) => {
  const googleReview = 'https://g.page/r/example/review';
  await editor(page, { video: true, finished: true, googleReview, starPrompt: { finished: 9 } });
  const prompt = page.getByRole('dialog', { name: 'Gefällt dir OwnScreen?' });
  await expect(prompt).toContainText('eine Bewertung im Chrome Web Store oder auf Google');
  await expect(prompt.getByRole('link', { name: 'Im Chrome Web Store bewerten' })).toBeVisible();
  const google = prompt.getByRole('link', { name: 'Auf Google bewerten' });
  await expect(google).toHaveAttribute('href', googleReview);
  await page.context().route(googleReview, route => route.fulfill({ body: 'review' }));
  await google.click();
  await expect(prompt).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__stored().starPrompt)).toEqual({ finished: 10, nextAt: 20, done: false, store: false, reviewed: true, starred: false });
});

test('closing an older prompt keeps "Don\'t ask again" from another tab', async ({ page }) => {
  await editor(page, { video: true, finished: true, starPrompt: { finished: 9 } });
  const prompt = page.getByRole('dialog', { name: 'Gefällt dir OwnScreen?' });
  await expect(prompt).toBeVisible();
  // Meanwhile a second tab finished a recording and the user chose "Don't ask again" there.
  await page.evaluate(() => localStorage.setItem('editorTestStore', JSON.stringify({ ...window.__stored(), starPrompt: { finished: 11, nextAt: 10, done: true, store: false, reviewed: false, starred: false } })));
  await page.keyboard.press('Escape');
  await expect(prompt).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__stored().starPrompt)).toEqual({ finished: 11, nextAt: 21, done: true, store: false, reviewed: false, starred: false });
});

test('a finished screenshot never asks for a star', async ({ page }) => {
  await editor(page, { finished: true });
  await expect(page.locator('dialog.star-prompt')).toHaveCount(0);
  expect(await page.evaluate(() => window.__stored().starPrompt)).toBeUndefined();
});

test('the video editor offers and adds a frame annotation', async ({ page }) => {
  await editor(page, { video: true });
  await page.locator('[data-video-tool=mark]').click();
  await page.getByRole('button', { name: 'Markierung: Auswählen' }).click();
  await page.locator('#videoShapeType-options').getByRole('button', { name: 'Rahmen', exact: true }).click();
  const marker = page.locator('#videoShapeType');
  await expect(marker).toHaveValue('rectangle');
  await page.getByRole('button', { name: 'Markierung hinzufügen' }).click();
  await expect(page.locator('#videoShapeList')).toContainText('Rahmen');
});

test('the video editor page bar spans the window with a line under it, like the screenshot editor page bar', async ({ page }) => {
  await editor(page, { video: true });
  const borders = await page.evaluate(() => ['.app-bar', '.topbar'].map(selector => getComputedStyle(document.querySelector(selector)).borderBottomStyle));
  expect(borders).toEqual(['solid', 'solid']);
  const [bar, shell] = await page.evaluate(() => ['.app-bar', '.editor-shell'].map(selector => document.querySelector(selector).getBoundingClientRect().width));
  expect(bar).toBeGreaterThan(shell - 60);
  // On a phone the header text lines up with the player's 16px gutter.
  await page.setViewportSize({ width: 390, height: 800 });
  const [brand, player] = await page.evaluate(() => ['.brand-block', '#recordedVideo'].map(selector => document.querySelector(selector).getBoundingClientRect().left));
  expect(Math.abs(brand - player)).toBeLessThan(2);
});

test('the video timeline cuts a part out of the middle, and Undo, Redo and its × take it back', async ({ page }) => {
  await editor(page, { video: true });
  const length = page.locator('#videoNewLength'), full = await length.textContent();
  await page.getByRole('button', { name: 'Ausschneiden' }).click();
  await expect(page.locator('#videoModeCut')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#videoTrimStart').fill('0.2'); await page.locator('#videoTrimStart').dispatchEvent('change');
  await page.locator('#videoTrimEnd').fill('0.5'); await page.locator('#videoTrimEnd').dispatchEvent('change');
  await page.getByRole('button', { name: 'Abschnitt entfernen' }).click();
  await expect(page.locator('.trimmer-part.cuts')).toHaveCount(1);
  await expect(length).not.toHaveText(full);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.locator('.trimmer-part.cuts')).toHaveCount(0); await expect(length).toHaveText(full);
  await page.getByRole('button', { name: 'Wiederholen' }).click();
  await expect(page.locator('.trimmer-part.cuts')).toHaveCount(1);
  await page.getByRole('button', { name: /^Schnitt .* zurücknehmen$/ }).click();
  await expect(page.locator('.trimmer-part.cuts')).toHaveCount(0); await expect(length).toHaveText(full);
});

async function dragCut(page, from, to) {
  const track = page.locator('.trimmer-track');
  await track.scrollIntoViewIfNeeded();
  const box = await track.boundingBox(), y = box.y + box.height / 2;
  await page.mouse.move(box.x + from * box.width, y);
  await page.mouse.down();
  await page.mouse.move(box.x + to * box.width, y, { steps: 4 });
  await page.mouse.up();
  await page.locator('#videoApplyButton').click();
}

test('dragging two separate cuts in either direction keeps both and undo removes only the last', async ({ page }) => {
  await editor(page, { video: true, recording: { withAudio: true, audioSeconds: 10, audioOnly: true, width: 0, height: 0 } });
  await page.locator('#videoModeCut').click();
  const cuts = page.locator('.trimmer-part.cuts');
  await dragCut(page, .3, .5);
  await expect(page.locator('#videoNewLength')).toHaveText('0:08.0');
  await dragCut(page, .8, .6);
  await expect(cuts).toHaveCount(2);
  await expect(page.locator('#videoNewLength')).toHaveText('0:06.0');
  await page.locator('#videoApplyButton').click(); // Reapplying the same cut takes no undo step.
  await page.locator('#videoUndoButton').click();
  await expect(cuts).toHaveCount(1);
  await expect(page.locator('#videoNewLength')).toHaveText('0:08.0');
  await page.locator('#videoRedoButton').click();
  await expect(cuts).toHaveCount(2);
});

test('a saved video skips both sections selected on the timeline', async ({ page }) => {
  await editor(page, { video: true, recording: { fixtureMs: 3000, durationMs: 3000 } });
  await page.locator('#videoModeCut').click();
  await expect(page.locator('#videoCutHint')).toBeVisible();
  await dragCut(page, .1, .3);
  await dragCut(page, .6, .8);
  await expect(page.locator('.trimmer-part.cuts')).toHaveCount(2);
  await page.locator('#saveVideoButton').click();
  await expect(page.locator('#videoEditStatus')).toHaveText('In „Meine Aufnahmen“ gespeichert. Das Original bleibt erhalten.', { timeout: 20000 });
  const duration = await page.evaluate(async () => {
    const { ExtensionStore } = await import('/extension-ui/capture-core.js');
    const record = (await ExtensionStore.list()).find(item => item.name.endsWith('– bearbeitet'));
    const mb = await import('/extension-ui/vendor/mediabunny/mediabunny.min.mjs');
    const input = new mb.Input({ source: new mb.BlobSource(await ExtensionStore.blob(record.id)), formats: mb.ALL_FORMATS });
    return input.computeDuration();
  });
  expect(duration).toBeGreaterThan(1.55);
  expect(duration).toBeLessThan(2.05);
});

test('arrow keys move the focused timeline handle, and a 0.1 s part from 0.2 s can be cut', async ({ page }) => {
  await editor(page, { video: true });
  const time = page.locator('#recordedVideo');
  await time.evaluate(video => { video.currentTime = .25; });
  await page.getByRole('button', { name: 'Anfang verschieben' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#videoTrimStart')).toHaveValue('0.1');
  expect(await time.evaluate(video => video.currentTime)).toBeLessThan(.3);
  await page.getByRole('button', { name: 'Ausschneiden' }).click();
  // 0.3 − 0.2 is 0.0999… in floating point; the cut must still count as 0.1 s.
  for (const [id, value] of [['#videoTrimStart', '0.2'], ['#videoTrimEnd', '0.3']]) { await page.locator(id).fill(value); await page.locator(id).dispatchEvent('change'); }
  await page.getByRole('button', { name: 'Abschnitt entfernen' }).click();
  await expect(page.locator('.trimmer-part.cuts')).toHaveCount(1);
});

test('the clip preview stops at the end, inside a muted part, and gives the player its own mute setting back', async ({ page }) => {
  await editor(page, { video: true });
  const video = page.locator('#recordedVideo');
  await expect.poll(() => video.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(2);
  await page.locator('#videoTrimEnd').fill('0.25'); await page.locator('#videoTrimEnd').dispatchEvent('change');
  await page.getByRole('button', { name: 'Stumm', exact: true }).click();
  for (const [id, value] of [['#videoTrimStart', '0.15'], ['#videoTrimEnd', '0.3']]) { await page.locator(id).fill(value); await page.locator(id).dispatchEvent('change'); }
  await page.getByRole('button', { name: 'Ton stummschalten' }).click();
  for (const muted of [false, true]) {
    await video.evaluate((element, muted) => { element.muted = muted; }, muted);
    await page.getByRole('button', { name: 'Ausschnitt abspielen' }).click();
    await expect.poll(() => video.evaluate(element => element.paused), { timeout: 5000 }).toBe(true);
    expect(await video.evaluate(element => element.currentTime)).toBeLessThan(.28);
    expect(await video.evaluate(element => element.muted)).toBe(muted);
  }
});

test('the crop panel fits 1:1, moves the frame by mouse and keys, and resets to the whole picture', async ({ page }) => {
  await editor(page, { video: true });
  const size = await page.locator('#recordedVideo').evaluate(video => ({ width: video.videoWidth, height: video.videoHeight }));
  test.skip(!size.width, 'The fixture has no picture');
  await page.locator('[data-video-tool=crop]').click();
  await expect(page.locator('.crop-overlay')).toBeVisible();
  // Playback stays available in the editor's timeline while cropping.
  expect(await page.locator('#recordedVideo').evaluate(video => video.controls)).toBe(false);
  await expect(page.locator('#videoCropWidth')).toHaveAttribute('max', String(size.width));
  await page.getByRole('button', { name: '1:1' }).click();
  const side = Math.min(size.width, size.height) - Math.min(size.width, size.height) % 2;
  await expect(page.locator('#videoCropWidth')).toHaveValue(String(side));
  await expect(page.locator('#videoCropHeight')).toHaveValue(String(side));
  await expect(page.locator('#videoCropResult')).toHaveText(`${side} × ${side} · 1:1`);
  const x = Number(await page.locator('#videoCropX').inputValue());
  const frame = page.locator('.crop-frame'); await frame.scrollIntoViewIfNeeded(); const box = await frame.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - box.width / 4, box.y + box.height / 2, { steps: 4 }); await page.mouse.up();
  expect(Number(await page.locator('#videoCropX').inputValue())).toBeLessThan(x);
  // Clicking the frame gives it the keyboard.
  const before = Number(await page.locator('#videoCropX').inputValue()); await frame.click();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#videoCropX')).toHaveValue(String(before + 2));
  await page.locator('#videoCropScale').selectOption('720');
  await page.getByRole('button', { name: 'Zurücksetzen' }).click();
  await expect(page.locator('#videoCropWidth')).toHaveValue(String(size.width - size.width % 2));
  await expect(page.locator('#videoCropX')).toHaveValue('0');
  await expect(page.locator('#videoCropScale')).toHaveValue('source');
  await page.locator('[data-video-tool=trim]').click();
  await expect(page.locator('.crop-overlay')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Ausschnitt abspielen' })).toBeVisible();
});

// The video URL belongs to the extension's shared cache, which hands it to the next editor tab.
test('closing a video editor leaves the shared video URL usable for the next tab', async ({ page }) => {
  await editor(page, { video: true });
  await page.evaluate(() => { window.__revoked = []; const revoke = URL.revokeObjectURL; URL.revokeObjectURL = url => { window.__revoked.push(url); revoke(url); }; });
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  expect(await page.evaluate(() => window.__revoked.includes(window.__fixtureVideoURL))).toBe(false);
});

test('dark import, errors and video controls use the UI palette without filtering video media', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' }); await editor(page, { imported: true });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.locator('#importPanel').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(30, 33, 40)');
  await page.evaluate(() => document.body.classList.add('dragging'));
  await expect(page.locator('.drop-overlay')).toBeVisible();
  expect(await page.locator('.drop-overlay').evaluate(element => getComputedStyle(element).color)).toBe('rgb(143, 176, 255)');
  await page.evaluate(() => document.body.classList.remove('dragging'));
  await page.screenshot({ path: 'artifacts/ScreenRecorder-Import-Dark.png' });
  const errorPage = await page.context().newPage(); await errorPage.emulateMedia({ colorScheme: 'dark' }); await editor(errorPage, { unavailable: true });
  expect(await errorPage.locator('#errorPanel').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(30, 33, 40)');
  expect(await errorPage.locator('#editorStatus').evaluate(element => getComputedStyle(element).color)).toBe('rgb(255, 128, 144)');
  const videoPage = await page.context().newPage(); await videoPage.emulateMedia({ colorScheme: 'dark' }); await editor(videoPage, { video: true });
  await expect.poll(() => videoPage.locator('#videoTrimEnd').inputValue().then(Number)).toBeGreaterThan(.1);
  await expect.poll(() => videoPage.locator('#recordedVideo').evaluate(video => video.readyState)).toBeGreaterThanOrEqual(2);
  await videoPage.locator('#recordedVideo').evaluate(async video => { await video.play(); video.pause(); });
  const source = await videoPage.locator('#recordedVideo').evaluate(async video => ({ src: video.src, bytes: [...new Uint8Array(await (await fetch(video.src)).arrayBuffer())] }));
  await videoPage.locator('[data-video-tool=text]').click();
  expect(await videoPage.locator('#videoCaptionText').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(30, 33, 40)');
  await chooseTheme(videoPage, 'light');
  await expect(videoPage.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await videoPage.locator('#videoCaptionText').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(255, 255, 255)');
  await chooseTheme(videoPage, 'dark');
  await expect(videoPage.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await videoPage.locator('#recordedVideo').evaluate(async video => ({ src: video.src, bytes: [...new Uint8Array(await (await fetch(video.src)).arrayBuffer())] }))).toEqual(source);
  for (const selector of ['#recordedVideo', '#videoOverlayCanvas']) expect(await videoPage.locator(selector).evaluate(element => getComputedStyle(element).filter)).toBe('none');
  await videoPage.screenshot({ path: 'artifacts/ScreenRecorder-VideoEditor-Dark.png', fullPage: true });
  await errorPage.close(); await videoPage.close();
});

test('unavailable theme storage does not block image editing', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' }); await editor(page, { storageFails: true });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await draw(page, 'redact', [120, 360], [240, 450]); expect(await pixel(page, 180, 390)).toEqual([0, 0, 0, 255]);
  await page.locator('#downloadButton').click(); await expect.poll(() => page.evaluate(() => window.__downloads.length)).toBe(1);
});

test('the editor uses the web app design: brand header, tokens and primary button', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' }); await editor(page);
  await expect(page.locator('.topbar .app-mark img')).toBeVisible();
  expect(await page.locator('body').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(255, 255, 255)');
  expect(await page.locator('.topbar').evaluate(element => getComputedStyle(element).borderBottomColor)).toBe('rgb(230, 233, 240)');
  await page.locator('#showOCRButton').click();
  expect(await page.locator('#runOCRButton').evaluate(element => ({ background: getComputedStyle(element).backgroundColor, radius: getComputedStyle(element).borderRadius }))).toEqual({ background: 'rgb(42, 98, 240)', radius: '12px' });
  await page.screenshot({ path: 'artifacts/ScreenRecorder-ImageEditor-Light.png' });
});

test('the screenshot card reaches down to the bottom of the window at every height', async ({ page }) => {
  for (const height of [800, 1200]) {
    await page.setViewportSize({ width: 1400, height });
    await editor(page);
    const gap = await page.locator('#imageEditor').evaluate(card => innerHeight - card.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(0); expect(gap).toBeLessThanOrEqual(24);
    expect(await page.evaluate(() => document.scrollingElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  }
  await page.locator('#showOCRButton').click();
  expect(await page.evaluate(() => document.scrollingElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  const boardHeight = () => page.locator('#canvasViewport').evaluate(viewport => viewport.clientHeight);
  const viewing = await boardHeight();
  for (const tool of ['crop', 'redact', 'move']) { await page.locator(`button[data-tool="${tool}"]`).click(); expect(await boardHeight()).toBe(viewing); }
  await page.screenshot({ path: 'artifacts/ScreenRecorder-ImageEditor-FullHeight.png' });
  await page.setViewportSize({ width: 1400, height: 500 }); await page.locator('[data-tool="pen"]').click();
  expect(await page.locator('#canvasViewport').evaluate(viewport => viewport.getBoundingClientRect().height)).toBeGreaterThanOrEqual(360);
  await page.locator('#recordingName').fill('Kurzes Fenster'); await expect(page.locator('#recordingName')).toHaveValue('Kurzes Fenster');
  await page.locator('#closeOCRButton').click(); await page.locator('#showOCRButton').click(); await expect(page.locator('#ocrPanel')).toBeVisible();
});

test('a video saved in the recording folder says so in the side panel, with no info line under the title', async ({ page }) => {
  await editor(page, { video: true, recording: { saveDestination: 'folder', folderSavedAt: Date.now() } });
  await expect(page.locator('#recordingInfo')).toBeEmpty();
  await expect(page.locator('.result-heading p')).toHaveText('Video im Aufnahmeordner gespeichert.');
});

test('a video kept in the browser says so, and saving it to OneDrive updates the side panel', async ({ page }) => {
  await editor(page, { video: true });
  await expect(page.locator('#recordingInfo')).toBeEmpty();
  await expect(page.locator('.result-heading p')).toHaveText('Video im Browser gespeichert.');
  await openOriginalActions(page);
  await page.getByRole('button', { name: 'In OneDrive speichern' }).click();
  await expect(page.locator('#recordingInfo')).toBeEmpty();
  await expect(page.locator('.result-heading p')).toHaveText('Video in OneDrive gespeichert.');
  expect(await page.evaluate(() => window.__messages.filter(message => message.type === 'UPLOAD_TO_CLOUD').map(message => message.provider))).toEqual(['onedrive']);
});

test('saving to OneDrive without a chosen folder opens the folder choice instead of uploading', async ({ page }) => {
  await page.addInitScript(() => { window.__noCloudFolder = true; });
  await editor(page, { video: true });
  await openOriginalActions(page);
  await page.getByRole('button', { name: 'In OneDrive speichern' }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.find(message => message.type === 'OPEN_OPTIONS'))).toMatchObject({ section: 'cloudFolder', provider: 'onedrive' });
  expect(await page.evaluate(() => window.__messages.some(message => message.type === 'UPLOAD_TO_CLOUD'))).toBe(false);
});

test('a video already saved to Google Drive and the folder names the online place in the side panel', async ({ page }) => {
  await editor(page, { video: true, recording: { folderSavedAt: Date.now(), cloud: { gdrive: { itemId: 'file1', webUrl: 'https://drive.example/file1' } } } });
  await expect(page.locator('.result-heading p')).toHaveText('Video in Google Drive gespeichert.');
});

async function openExport(page) {
  await page.locator('#moreMenu summary').click();
  await page.locator('#moreExportButton').click();
  await expect(page.locator('#video-pane-export')).toBeVisible();
}

async function openOriginalActions(page) {
  await openExport(page);
  // The heading reads "Originalaufnahme" in German and follows the interface language.
  await page.locator('#video-pane-export details.video-advanced:has(#videoSidePanel) > summary').click();
}

// Saving keeps the edited video as a new recording in the library; the original stays.
test('the always visible Speichern button saves the edited video in the library', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await editor(page, { video: true });
  await expect.poll(() => page.locator('#videoTrimEnd').inputValue().then(Number)).toBeGreaterThan(.1);
  const save = page.locator('#saveVideoButton');
  for (const tool of ['trim', 'crop', 'text', 'ai']) {
    await page.locator(`.video-tool[data-video-tool=${tool}]`).click();
    await expect(save).toBeInViewport();
  }
  // Nothing changed yet: there is nothing new to keep.
  await expect(save).toBeDisabled();
  await page.locator('.video-tool[data-video-tool=trim]').click();
  await page.locator('#videoTrimEnd').fill('0.2'); await page.locator('#videoTrimEnd').dispatchEvent('change');
  await expect(save).toBeEnabled();
  await expect(save).toHaveText('Speichern');
  await page.locator('#videoTrimEnd').fill('0.18');
  // Strg+S while the field still has focus saves the value just typed.
  await expect(page.locator('#videoTrimEnd')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('#videoEditStatus')).toHaveText('In „Meine Aufnahmen“ gespeichert. Das Original bleibt erhalten.', { timeout: 20000 });
  await expect(save).toHaveText('Gespeichert');
  await expect(save).toBeDisabled();
  const records = await page.evaluate(async () => { const { ExtensionStore } = await import('/extension-ui/capture-core.js'); return ExtensionStore.list(); });
  // The editor opened the recording "fixture-image"; the copy points back to it.
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ sourceId: 'fixture-image', kind: 'video', status: 'finished', name: 'Video fixture – bearbeitet' });
  expect(records[0].videoEdit.end).toBeCloseTo(.18, 2);
  // A further change can be saved again; undoing it is the saved state once more.
  await page.locator('#videoTrimEnd').fill('0.25'); await page.locator('#videoTrimEnd').dispatchEvent('change');
  await expect(save).toBeEnabled();
  await page.locator('#videoTrimEnd').fill('0.18'); await page.locator('#videoTrimEnd').dispatchEvent('change');
  await expect(save).toHaveText('Gespeichert');
});

// Saving decodes and encodes with WebCodecs instead of playing the video once
// in real time; cuts, mutes and the sound stay as in the real-time export.
for (const format of ['webm', 'mp4']) test(`saving a ${format} edit is faster than playing it and keeps cuts, mutes and sound`, async ({ page }) => {
  await editor(page);
  const result = await page.evaluate(async format => {
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
    const context = canvas.getContext('2d'), audio = new AudioContext(), tone = audio.createOscillator(), sink = audio.createMediaStreamDestination();
    tone.connect(sink); tone.start();
    const stream = canvas.captureStream(30); stream.addTrack(sink.stream.getAudioTracks()[0]);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus' }), chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    // The picture stands still from 1.2 to 5.2 s, as on a screen where nothing moves.
    let frame = 0; const begun = performance.now();
    const paint = setInterval(() => { const at = performance.now() - begun; if (at > 1200 && at < 5200) return; context.fillStyle = `hsl(${frame++ * 9}, 70%, 50%)`; context.fillRect(0, 0, 320, 180); }, 33);
    recorder.start(); await new Promise(resolve => setTimeout(resolve, 6000)); recorder.stop(); await stopped;
    clearInterval(paint); stream.getTracks().forEach(track => track.stop()); await audio.close();
    const source = new Blob(chunks, { type: 'video/webm' });
    const { ExtensionStore } = await import('/extension-ui/capture-core.js');
    const { exportVideoEdit, normalizeVideoEdit } = await import('/extension-ui/video-editor.js');
    // Keeps 0–1 s and 2–5.5 s; the second half second of the first part is muted.
    const edit = normalizeVideoEdit({ start: 0, end: 5.5, cuts: [{ start: 1, end: 2 }], mutes: [{ start: .5, end: 1 }], format }, 6, { width: 320, height: 180 });
    const copy = await ExtensionStore.begin({ name: 'Copy', kind: 'video', status: 'exporting' });
    const started = performance.now();
    const saved = await exportVideoEdit({ objectUrl: URL.createObjectURL(source), edit, recordId: copy.id });
    const seconds = (performance.now() - started) / 1000;
    const mb = await import('/extension-ui/vendor/mediabunny/mediabunny.min.mjs');
    const input = new mb.Input({ source: new mb.BlobSource(await ExtensionStore.blob(copy.id)), formats: mb.ALL_FORMATS });
    const loudness = async (from, to) => {
      let sum = 0, count = 0;
      for await (const { buffer } of new mb.AudioBufferSink(await input.getPrimaryAudioTrack()).buffers(from, to))
        for (const value of buffer.getChannelData(0)) { sum += value * value; count++; }
      return Math.sqrt(sum / count);
    };
    // The duration a player sees, which also counts the video track's own timing.
    const player = document.createElement('video'); player.muted = true; player.src = URL.createObjectURL(await ExtensionStore.blob(copy.id));
    await new Promise(resolve => { player.onloadedmetadata = resolve; });
    if (!Number.isFinite(player.duration)) { player.currentTime = 1e6; await new Promise(resolve => { player.ondurationchange = resolve; }); }
    return { seconds, saved, played: player.duration, duration: await input.computeDuration(), video: Boolean(await input.getPrimaryVideoTrack()),
      sound: await loudness(.1, .4), muted: await loudness(.6, .9), after: await loudness(1.2, 4.3) };
  }, format);
  expect(result.saved).toMatchObject({ width: 320, height: 180, durationMs: 4500 });
  expect(result.saved.mimeType).toContain(`video/${format}`);
  expect(result.seconds).toBeLessThan(2.5);
  expect(result.video).toBe(true);
  expect(result.duration).toBeGreaterThan(4.4); expect(result.duration).toBeLessThan(4.6);
  expect(result.played).toBeGreaterThan(4.4); expect(result.played).toBeLessThan(4.6);
  expect(result.sound).toBeGreaterThan(.1); expect(result.after).toBeGreaterThan(.1);
  expect(result.muted).toBeLessThan(.01);
});

// An audio recording has no picture: the editor shows no player area and no
// picture tools, and saving keeps it a sound file without a video track.
test('an audio recording opens without a picture and saves an audio-only copy', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await editor(page, { video: true, recording: { withAudio: true, audioOnly: true, audioSeconds: 2, width: 0, height: 0 } });
  await expect(page.locator('.video-stage')).toBeHidden();
  await expect(page.locator('#videoPlayerSlot')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Vollbild' })).toBeHidden();
  for (const tool of ['crop', 'text', 'mark']) await expect(page.locator(`.video-tool[data-video-tool=${tool}]`)).toBeHidden();
  for (const tool of ['trim', 'audio', 'subs', 'transcript']) await expect(page.locator(`.video-tool[data-video-tool=${tool}]`)).toBeVisible();
  // The timeline has no thumbnail strip, only the waveform.
  await expect(page.locator('.trimmer-frames')).toBeHidden();
  await expect(page.locator('.trimmer-wave')).toBeVisible();
  // Subtitles can only be downloaded as files, not burned into a picture.
  await page.locator('.video-tool[data-video-tool=subs]').click();
  await expect(page.locator('#videoSubsBurn')).toBeHidden();
  await expect(page.locator('#videoSubsSrt')).toBeVisible();
  await page.locator('.video-tool[data-video-tool=trim]').click();
  await page.locator('#videoTrimEnd').fill('1'); await page.locator('#videoTrimEnd').dispatchEvent('change');
  await page.locator('#saveVideoButton').click();
  await expect(page.locator('#videoEditStatus')).toHaveText('In „Meine Aufnahmen“ gespeichert. Das Original bleibt erhalten.', { timeout: 20000 });
  const copy = await page.evaluate(async () => {
    const { ExtensionStore } = await import('/extension-ui/capture-core.js');
    const record = (await ExtensionStore.list()).find(item => item.name.endsWith('– bearbeitet'));
    const mb = await import('/extension-ui/vendor/mediabunny/mediabunny.min.mjs');
    const input = new mb.Input({ source: new mb.BlobSource(await ExtensionStore.blob(record.id)), formats: mb.ALL_FORMATS });
    return { record, video: Boolean(await input.getPrimaryVideoTrack()), audio: Boolean(await input.getPrimaryAudioTrack()), duration: await input.computeDuration() };
  });
  expect(copy.record).toMatchObject({ audioOnly: true, width: 0, height: 0, durationMs: 1000 });
  expect(copy.record.mimeType).toMatch(/^audio\//);
  expect(copy.video).toBe(false); expect(copy.audio).toBe(true);
  expect(copy.duration).toBeGreaterThan(.9); expect(copy.duration).toBeLessThan(1.1);
});

// The AI's proposed redactions mute the part of an audio recording, which has no picture to cover.
test('a proposed part can be muted on the timeline, once', async ({ page }) => {
  await editor(page, { video: true, recording: { withAudio: true, audioOnly: true, audioSeconds: 3, width: 0, height: 0 } });
  const result = await page.evaluate(async () => {
    const { createTrimmer } = await import('/extension-ui/video-trimmer.js');
    const video = document.getElementById('recordedVideo');
    let changes = 0;
    const trimmer = createTrimmer({ video, duration: 3, recording: {}, objectUrl: video.src, onChange: () => changes++ });
    trimmer.addMute({ start: 1, end: 2 });
    let again = '';
    try { trimmer.addMute({ start: 1.2, end: 1.8 }); } catch (error) { again = error.message; }
    let outside = '';
    try { trimmer.addMute({ start: 4, end: 5 }); } catch (error) { outside = error.message; }
    const value = trimmer.value(); trimmer.dispose();
    return { mutes: value.mutes, cuts: value.cuts, changes, again, outside };
  });
  expect(result.mutes).toEqual([{ start: 1, end: 2 }]);
  expect(result.cuts).toEqual([]);
  expect(result.changes).toBe(1);
  expect(result.again).toBe('Dieser Abschnitt ist schon stummgeschaltet oder zu kurz.');
  expect(result.outside).toBe('Der Vorschlag liegt außerhalb des Ausschnitts.');
});

// A speed change needs the real-time export; it also records sound only.
test('an audio recording with a speed change saves in real time as sound only', async ({ page }) => {
  await editor(page);
  const result = await page.evaluate(async () => {
    const audio = new AudioContext(), tone = audio.createOscillator(), sink = audio.createMediaStreamDestination();
    tone.connect(sink); tone.start();
    const recorder = new MediaRecorder(sink.stream, { mimeType: 'audio/webm;codecs=opus' }), chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start(); await new Promise(resolve => setTimeout(resolve, 2000)); recorder.stop(); await stopped; await audio.close();
    const { ExtensionStore } = await import('/extension-ui/capture-core.js');
    const { exportVideoEdit, normalizeVideoEdit } = await import('/extension-ui/video-editor.js');
    const edit = normalizeVideoEdit({ start: 0, end: 1.5, audio: { speed: 1.5 } }, 2);
    const copy = await ExtensionStore.begin({ name: 'Copy', kind: 'video', status: 'exporting' });
    const saved = await exportVideoEdit({ objectUrl: URL.createObjectURL(new Blob(chunks, { type: 'audio/webm' })), edit, recordId: copy.id });
    const mb = await import('/extension-ui/vendor/mediabunny/mediabunny.min.mjs');
    const input = new mb.Input({ source: new mb.BlobSource(await ExtensionStore.blob(copy.id)), formats: mb.ALL_FORMATS });
    return { saved, video: Boolean(await input.getPrimaryVideoTrack()), audio: Boolean(await input.getPrimaryAudioTrack()) };
  });
  expect(result.saved).toMatchObject({ width: 0, height: 0, audioOnly: true, durationMs: 1000 });
  expect(result.saved.mimeType).toMatch(/^audio\//);
  expect(result.video).toBe(false); expect(result.audio).toBe(true);
});

test('a saved text overlay moved into the list stays saved', async ({ page }) => {
  await editor(page, { video: true });
  await expect.poll(() => page.locator('#videoTrimEnd').inputValue().then(Number)).toBeGreaterThan(.1);
  await page.locator('.video-tool[data-video-tool=text]').click();
  await page.locator('#videoCaptionText').fill('Hallo');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('#saveVideoButton')).toHaveText('Gespeichert', { timeout: 20000 });
  await page.locator('#addVideoCaption').click();
  await expect(page.locator('#videoCaptionList')).toContainText('Hallo');
  await expect(page.locator('#saveVideoButton')).toHaveText('Gespeichert');
});

test('while saving, "Abbrechen" beside Speichern stays usable', async ({ page }) => {
  await editor(page, { video: true });
  await expect.poll(() => page.locator('#videoTrimEnd').inputValue().then(Number)).toBeGreaterThan(.1);
  await page.locator('#videoTrimEnd').fill('0.2'); await page.locator('#videoTrimEnd').dispatchEvent('change');
  // Checked in the same task as the click: saving locks at once and may finish soon after.
  const cancel = await page.evaluate(() => {
    document.getElementById('saveVideoButton').click();
    const button = document.getElementById('cancelVideoSaveButton');
    const usable = !button.hidden && !button.closest('[inert]');
    button.click();
    return usable;
  });
  expect(cancel).toBe(true);
  await expect(page.locator('#videoEditStatus')).toHaveText(/abgebrochen|gespeichert/);
});

test('Exportieren is in the "…" menu, not in the tool sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await editor(page, { video: true });
  await expect(page.locator('.video-tool-nav')).toBeVisible();
  await expect(page.locator('.video-tool-nav')).not.toContainText('Exportieren');
  await page.locator('#moreMenu summary').focus();
  await page.keyboard.press('Enter');
  await page.locator('#moreExportButton').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#video-pane-export')).toContainText('Als Datei herunterladen');
  // The keyboard continues in the pane that opened.
  expect(await page.evaluate(() => document.getElementById('video-pane-export').contains(document.activeElement))).toBe(true);
  await page.locator('.video-tool[data-video-tool=trim]').click();
  await expect(page.locator('#video-pane-export')).toBeHidden();
});

test('a video opens with the selected tool beside the player and the original actions in Export', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 1400, height: 900 });
  await editor(page, { video: true });
  await expect(page.locator('#video-pane-trim')).toBeVisible();
  await expect(page.locator('#video-pane-crop')).toBeHidden();
  const player = await page.locator('#recordedVideo').boundingBox(), trim = await page.locator('#video-pane-trim').boundingBox();
  expect(player.x).toBeGreaterThanOrEqual(trim.x + trim.width);
  await openOriginalActions(page);
  const panel = page.locator('#videoSidePanel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.result-heading p')).toHaveText('Video im Browser gespeichert.');
  await expect(page.locator('#editorStatus')).toBeHidden();
  await expect(page.locator('#importImageButton')).toBeHidden();
  for (const id of ['downloadButton', 'aiAssistantButton', 'deleteRecordingButton']) {
    await expect(panel.locator('#' + id)).toBeVisible();
    await expect(page.locator('.topbar #' + id)).toHaveCount(0);
  }
  await expect(panel.getByRole('button', { name: 'In OneDrive speichern' })).toBeVisible();
  await panel.getByRole('button', { name: 'Schneiden oder bearbeiten' }).click();
  await expect(page.locator('#videoTrimStart')).toBeFocused();
  await page.setViewportSize({ width: 2000, height: 1000 });
  // The editor fills the page like the main window instead of a centred card.
  const wide = await page.locator('#videoResult').boundingBox(), shell = await page.locator('.editor-body').boundingBox();
  expect(Math.abs(wide.width - shell.width)).toBeLessThan(2);
  expect(await page.locator('.video-editor-layout').evaluate(element => getComputedStyle(element).borderTopStyle)).toBe('none');
  await page.setViewportSize({ width: 390, height: 900 });
  const narrowPlayer = await page.locator('#recordedVideo').boundingBox();
  expect((await page.locator('#video-pane-trim').boundingBox()).y).toBeGreaterThan(narrowPlayer.y + narrowPlayer.height - 1);
});

test('a video header has no appearance switch and no image import', async ({ page }) => {
  await editor(page, { video: true });
  await expect(page.locator('#recordedVideo')).toBeVisible();
  await expect(page.locator('#importImageButton')).toBeHidden();
  await expect(page.locator('.topbar select:visible')).toHaveCount(0);
  await expect(page.getByRole('radiogroup', { name: 'Darstellung' })).toHaveCount(0);
  await expect(page.locator('.topbar')).not.toContainText('Chrome');
  await page.locator('.topbar').screenshot({ path: 'test-results/editor-video-header.png' });
});

test('the header has the app bar with the extension pages and a title row with date and more menu', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await editor(page, { video: true, recording: { createdAt: Date.UTC(2026, 10, 29, 9) } });
  const bar = page.locator('.app-bar');
  for (const name of ['Meine Aufnahmen', 'Feedback', 'Einstellungen', 'Neue Aufnahme']) await expect(bar.getByRole(name === 'Feedback' ? 'link' : 'button', { name, exact: true })).toBeVisible();
  await expect(bar.getByRole('link', { name: 'Feedback' })).toHaveAttribute('href', 'feedback.html');
  await bar.getByRole('button', { name: 'Einstellungen' }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.some(message => message.type === 'OPEN_OPTIONS'))).toBe(true);
  await bar.getByRole('button', { name: 'Meine Aufnahmen' }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.some(message => message.type === 'OPEN_LIBRARY'))).toBe(true);
  await bar.getByRole('button', { name: 'Neue Aufnahme' }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.some(message => message.type === 'SHOW_CONTROLS'))).toBe(true);
  await expect(page.locator('#recordingDate')).toHaveText(/2026/);
  // The page bar above the editor: the title, its pencil and the date on the left, Speichern and "…" on the right,
  // all above the tool rail and the player; no export shortcut there.
  await expect(page.locator('.title-bar')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(1);
  for (const selector of ['#recordingTitle', '#renameButton', '#recordingDate', '#saveVideoButton', '#moreMenu']) await expect(page.locator('.title-bar ' + selector)).toBeVisible();
  const [title, date, save, more, rail, video] = await Promise.all(['#recordingTitle', '#recordingDate', '#saveVideoButton', '#moreMenu > summary', '.video-tool-nav', '#recordedVideo'].map(selector => page.locator(selector).boundingBox()));
  for (const box of [title, date, save, more]) expect(box.y + box.height).toBeLessThanOrEqual(Math.min(rail.y, video.y));
  expect(Math.abs((date.y + date.height / 2) - (title.y + title.height / 2))).toBeLessThan(title.height / 2);
  expect(date.x).toBeGreaterThan(title.x + title.width);
  // Speichern is the rightmost action, the "…" menu after it.
  expect(more.x).toBeGreaterThan(save.x + save.width);
  expect(save.x).toBeGreaterThan(date.x + date.width);
  // On a large screen the title row is in view without scrolling.
  await page.setViewportSize({ width: 2000, height: 1000 });
  const wideMore = await page.getByLabel('Weitere Aktionen').boundingBox();
  expect(wideMore.y + wideMore.height).toBeLessThanOrEqual(1000);
  await page.setViewportSize({ width: 1400, height: 900 });
  // The "…" menu opens fully on screen, runs its item and closes again.
  await page.getByLabel('Weitere Aktionen').click();
  for (const name of ['Exportieren', 'Bild öffnen', 'Tastenkürzel']) {
    const item = page.locator('.more-list').getByRole('button', { name }), box = await item.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    expect(await item.evaluate(element => { const r = element.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === element; })).toBe(true);
  }
  await page.getByRole('button', { name: 'Tastenkürzel' }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.some(message => message.type === 'OPEN_SHORTCUTS'))).toBe(true);
  await expect(page.getByRole('button', { name: 'Tastenkürzel' })).toBeHidden();
  await expect(page.getByRole('link', { name: 'Fehler melden' })).toHaveCount(0);
});

test('without its own server the app bar still offers My recordings', async ({ page }) => {
  await editor(page, { video: true });
  const bar = page.locator('.app-bar');
  await expect(bar.getByRole('button', { name: 'Einstellungen' })).toBeVisible();
  await bar.getByRole('button', { name: 'Meine Aufnahmen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.some(message => message.type === 'OPEN_LIBRARY'))).toBe(true);
});

test('a screenshot shows copy, download and a share panel in the header and the other actions in the "…" menu', async ({ page }) => {
  await editor(page);
  // Copy and download are icon buttons named by their tooltip text; sharing opens a panel.
  for (const id of ['copyImageButton', 'imageFormat', 'downloadButton']) await expect(page.locator('.title-bar #' + id)).toBeVisible();
  await expect(page.locator('.title-bar').getByRole('button', { name: 'Bild kopieren' })).toBeVisible();
  // The page bar holds the name field instead of a big title; the tools sit in the rail, zoom and size in the footer.
  await expect(page.locator('.title-bar #recordingName')).toBeVisible();
  await expect(page.locator('#recordingTitle')).toBeHidden();
  await expect(page.locator('.title-bar button[data-tool]')).toHaveCount(0);
  const [name, share] = await Promise.all(['#recordingName', '#shareMenu > summary'].map(selector => page.locator(selector).boundingBox()));
  expect(Math.abs((name.y + name.height / 2) - (share.y + share.height / 2))).toBeLessThan(2);
  for (const id of ['zoomSelect', 'recordingInfo']) await expect(page.locator('.editor-footer #' + id)).toBeVisible();
  // The hint sits in the options panel beside the rail, also in "Ansehen", so the board keeps its height when a tool is picked.
  await expect(page.locator('.tool-panel #toolHint')).toHaveText(/Wähle ein Werkzeug oder ziehe ein anderes Bild/);
  await menuAction(page, 'rotateRightButton');
  for (const name of ['90° rechts', 'Bildgröße', 'Original wiederherstellen']) await expect(page.locator('.more-list').getByRole('button', { name, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#openRecorderButton')).toHaveCount(0);
  await page.locator('#shareMenu > summary').click();
  await expect(page.locator('#shareMenu').getByRole('button', { name: 'In OneDrive speichern' })).toBeVisible();
  await page.locator('#shareMenu > summary').click();
  const moved = ['importImageButton', 'printButton', 'saveCopyButton', 'aiAssistantButton', 'deleteRecordingButton'];
  for (const id of moved) await expect(page.locator('.more-list #' + id)).toBeHidden();
  await page.getByLabel('Weitere Aktionen').click();
  for (const id of moved) await expect(page.locator('.more-list #' + id)).toBeVisible();
  // The file picker opens images here, so the menu shows "Bild öffnen" only once.
  await expect(page.locator('.more-list').getByRole('button', { name: 'Bild öffnen' })).toHaveCount(1);
  // Deleting asks again inside the open menu.
  await page.locator('#deleteRecordingButton').click();
  await expect(page.locator('#deleteRecordingButton')).toHaveText('Wirklich löschen?');
  await expect(page.locator('#deleteRecordingButton')).toBeVisible();
  await expect(page.locator('#videoSidePanel')).toBeHidden();
});

test('the screenshot tools sit in a vertical rail left of the canvas, with icon and name', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await editor(page);
  const rail = page.locator('#imageToolRail');
  await expect(rail.locator('button[data-tool]')).toHaveCount(13);
  const boxes = await rail.locator('button[data-tool]').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().toJSON()));
  for (const [index, box] of boxes.entries()) {
    expect(Math.abs(box.x - boxes[0].x)).toBeLessThan(1);
    if (index) expect(box.y).toBeGreaterThanOrEqual(boxes[index - 1].y + boxes[index - 1].height);
  }
  await expect(rail.getByRole('button', { name: 'Stift', exact: true })).toHaveText('Stift');
  await expect(rail.getByRole('button', { name: 'Stift', exact: true })).toHaveAttribute('title', 'Stift (P)');
  const [railBox, panel, board] = await Promise.all(['#imageToolRail', '.tool-panel', '#canvasViewport'].map(selector => page.locator(selector).boundingBox()));
  expect(railBox.x + railBox.width).toBeLessThanOrEqual(panel.x + 1);
  expect(panel.x + panel.width).toBeLessThanOrEqual(board.x + 1);
  // Narrow windows show only the icons; the name stays the button's accessible name.
  await page.setViewportSize({ width: 800, height: 900 });
  const pen = rail.getByRole('button', { name: 'Stift', exact: true });
  await expect(pen.locator('.rail-label')).toHaveCSS('position', 'absolute');
  expect((await pen.boundingBox()).width).toBeLessThanOrEqual(48);
  await pen.click(); await expect(pen).toHaveAttribute('aria-pressed', 'true');
  // Phones put the rail in a row above the canvas and the options under it.
  await page.setViewportSize({ width: 390, height: 900 });
  const [row, canvas, options] = await Promise.all(['#imageToolRail', '#canvasViewport', '.tool-panel'].map(selector => page.locator(selector).boundingBox()));
  expect(row.y + row.height).toBeLessThanOrEqual(canvas.y + 1);
  expect(options.y).toBeGreaterThanOrEqual(canvas.y + canvas.height);
  expect(await page.evaluate(() => document.scrollingElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('the options panel beside the rail shows the options of the selected tool', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await editor(page);
  const panel = page.locator('.tool-panel'), title = page.locator('#toolPanelTitle');
  await expect(title).toHaveText('Ansehen'); await expect(page.locator('#drawingOptions')).toBeHidden();
  const options = { pen: ['Stift', ['drawColor', 'lineWidth'], ['textValue', 'fillShape', 'effectStrength']],
    rectangle: ['Rechteck', ['drawColor', 'lineWidth', 'fillShape'], ['textValue', 'effectStrength']],
    text: ['Text', ['drawColor', 'textValue', 'textSize'], ['fillShape', 'effectStrength']],
    step: ['Schritte', ['textSize'], ['textValue']],
    blur: ['Weichzeichnen', ['effectStrength'], ['textValue', 'fillShape']] };
  for (const [tool, [name, shown, hidden]] of Object.entries(options)) {
    await page.locator(`button[data-tool="${tool}"]`).click();
    await expect(title).toHaveText(name);
    for (const id of shown) await expect(panel.locator('#' + id)).toBeVisible();
    for (const id of hidden) await expect(panel.locator('#' + id)).toBeHidden();
    await expect(panel.locator('#toolHint')).not.toBeEmpty();
  }
  await page.locator('button[data-tool="text"]').click();
  await expect(page.locator('#textValue')).toBeFocused();
  await expect(panel.locator('#toolHint')).toHaveText('Gib deinen Text ein und klicke auf die gewünschte Position.');
  // "Bildgröße" from the "…" menu opens its form in the same panel.
  await (await menuAction(page, 'resizeButton')).click();
  await expect(panel.locator('#resizePanel')).toBeVisible();
  await expect(panel.locator('#resizeWidth')).toHaveValue('800');
  // The panel follows the interface language.
  await page.evaluate(() => chrome.storage.local.set({ captureDeskLanguage: 'en' }));
  await page.reload(); await page.locator('button[data-tool="pen"]').click();
  await expect(title).toHaveText('Pen');
});

test('both editors keep the name, Share or Speichern and "…" in the page bar above the work area', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await editor(page);
  const above = async (selectors, below) => {
    const limit = Math.min(...await Promise.all(below.map(selector => page.locator(selector).boundingBox().then(box => box.y))));
    for (const selector of selectors) {
      await expect(page.locator('.title-bar ' + selector)).toBeVisible();
      const box = await page.locator(selector).boundingBox();
      expect(box.y + box.height).toBeLessThanOrEqual(limit);
    }
  };
  await above(['#recordingName', '#undoButton', '#copyImageButton', '#downloadButton', '#shareMenu > summary', '#moreMenu > summary'], ['#canvasViewport', '#imageToolRail']);
  const [share, more] = await Promise.all(['#shareMenu > summary', '#moreMenu > summary'].map(selector => page.locator(selector).boundingBox()));
  expect(more.x).toBeGreaterThan(share.x + share.width);
  const imageBar = await page.locator('.title-bar').boundingBox();
  await editor(page, { video: true, recording: { createdAt: Date.UTC(2026, 10, 29, 9) } });
  await above(['#recordingTitle', '#recordingDate', '#saveVideoButton', '#moreMenu > summary'], ['#recordedVideo', '.video-tool-nav']);
  // The same page bar in both editors.
  const videoBar = await page.locator('.title-bar').boundingBox();
  expect(Math.abs(videoBar.y - imageBar.y)).toBeLessThan(1); expect(Math.abs(videoBar.x - imageBar.x)).toBeLessThan(1);
  expect(Math.abs(videoBar.height - imageBar.height)).toBeLessThan(2);
  // A narrow window shows the video rail as icons too, still named and selectable.
  await page.setViewportSize({ width: 800, height: 900 });
  const subtitles = page.locator('.video-tool-nav').getByRole('button', { name: 'Untertitel', exact: true });
  expect((await subtitles.boundingBox()).width).toBeLessThanOrEqual(48);
  await subtitles.click(); await expect(page.locator('#video-pane-subs')).toBeVisible();
});

// Nothing covers a control: the topmost element at its centre is the control or inside it.
const uncovered = locator => locator.evaluate(element => {
  const box = element.getBoundingClientRect(), top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return element.contains(top);
});

test('up to 800 px the text recognition panel sits under the image and the footer follows it', async ({ page }) => {
  for (const width of [768, 651]) {
    await page.setViewportSize({ width, height: 768 });
    await editor(page); await page.locator('#showOCRButton').click();
    await expect(page.locator('#ocrPanel')).toBeVisible();
    const [board, panel, footer] = await Promise.all(['#canvasViewport', '#ocrPanel', '.editor-footer'].map(selector => page.locator(selector).boundingBox()));
    expect(panel.y).toBeGreaterThanOrEqual(board.y + board.height - 1);
    expect(footer.y).toBeGreaterThanOrEqual(panel.y + panel.height - 1);
    for (const selector of ['#ocrLanguage', '#runOCRButton']) {
      await page.locator(selector).scrollIntoViewIfNeeded();
      expect(await uncovered(page.locator(selector))).toBe(true);
    }
  }
});

test('on a phone the tools are one scrolling row, the name ends with "…" and "Bildgröße" opens in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await editor(page);
  const rail = page.locator('#imageToolRail'), name = page.locator('#recordingName');
  const [first, last] = await Promise.all([rail.locator('button[data-tool]').first(), rail.locator('button[data-tool]').last()].map(button => button.boundingBox()));
  expect(Math.abs(last.y - first.y)).toBeLessThan(1);
  expect((await rail.boundingBox()).height).toBeLessThan(60);
  expect(await rail.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  await rail.locator('button[data-tool="redact"]').click();
  await expect(rail.locator('button[data-tool="redact"]')).toHaveAttribute('aria-pressed', 'true');
  // A long name stays inside the page bar and ends with "…".
  await name.fill('A very long screenshot name that does not fit on a phone');
  await name.blur();
  const field = await name.boundingBox();
  expect(field.x + field.width).toBeLessThanOrEqual(390 - 16 + 1);
  await expect(name).toHaveCSS('text-overflow', 'ellipsis');
  expect(await page.evaluate(() => document.scrollingElement.scrollWidth)).toBeLessThanOrEqual(390);
  // "Bildgröße" from the "…" menu opens its form in view, with the width field focused.
  await (await menuAction(page, 'resizeButton')).click();
  await expect(page.locator('#resizeWidth')).toBeFocused();
  await expect(page.locator('#resizeWidth')).toBeInViewport();
});

test('on a phone Speichern stays in the video page bar and nothing covers the export options', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await editor(page, { video: true });
  await expect(page.locator('.title-bar #saveVideoButton')).toBeVisible();
  await expect(page.locator('.video-save-bar')).not.toHaveCSS('position', 'fixed');
  await openExport(page);
  const focused = page.locator(':focus');
  await expect(focused).toHaveCount(1);
  await focused.scrollIntoViewIfNeeded();
  expect(await uncovered(focused)).toBe(true);
  await page.locator('#downloadVideoButton').scrollIntoViewIfNeeded();
  expect(await uncovered(page.locator('#downloadVideoButton'))).toBe(true);
});

test('deleting a screenshot shows a toast at the bottom centre and "Aufnahme gelöscht" as the title', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await editor(page);
  await (await menuAction(page, 'deleteRecordingButton')).click();
  await page.locator('#deleteRecordingButton').click();
  const toast = page.locator('#editorToast');
  await expect(toast).toHaveText('Die Aufnahme wurde gelöscht. Du kannst diesen Tab schließen.');
  await expect(toast).toBeInViewport();
  const box = await toast.boundingBox();
  expect(Math.abs(box.x + box.width / 2 - 195)).toBeLessThan(2);
  expect(box.y + box.height).toBeGreaterThan(844 - 60);
  await expect(page.locator('#recordingName')).toBeHidden();
  await expect(page.locator('#renameButton')).toBeHidden();
  await expect(page.locator('#recordingTitle')).toHaveText('Aufnahme gelöscht');
  await expect(page.locator('#recordingTitle')).toBeVisible();
  // Like every toast it goes after 4 seconds.
  await expect(toast).toBeHidden({ timeout: 6000 });
});

test('an image opened after a deletion shows its name field and the footer status again', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await editor(page);
  await (await menuAction(page, 'deleteRecordingButton')).click();
  await page.locator('#deleteRecordingButton').click();
  await expect(page.locator('#editorToast')).toBeVisible();
  const data = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300; canvas.getContext('2d').fillRect(0, 0, 400, 300); return canvas.toDataURL().split(',')[1]; });
  await page.locator('#imageFile').setInputFiles({ name: 'Next.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
  await expect(page.locator('#imageEditor')).toBeVisible();
  await expect(page.locator('#recordingName')).toBeVisible();
  await expect(page.locator('#editorToast')).toBeHidden();
  await expect(page.locator('.editor-footer #editorStatus')).toHaveCount(1);
});

test('on a phone the screenshot actions and ⋯ stay on one row at the right', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await editor(page);
  const share = await page.locator('#shareMenu > summary').boundingBox(), more = await page.locator('#moreMenu > summary').boundingBox();
  expect(Math.abs((share.y + share.height / 2) - (more.y + more.height / 2))).toBeLessThan(2);
  expect(more.x).toBeGreaterThan(share.x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('the pencil after a video name renames it in place, and Escape keeps the old name', async ({ page }) => {
  await editor(page, { video: true });
  const title = page.locator('#recordingTitle'), pencil = page.getByRole('button', { name: 'Namen ändern' });
  await expect(title).toHaveText('Video fixture');
  await pencil.click();
  const field = page.getByRole('textbox', { name: 'Name der Aufnahme' });
  await expect(field).toBeFocused(); await expect(field).toHaveValue('Video fixture');
  await field.fill('Wegwerfname'); await field.press('Escape');
  await expect(title).toHaveText('Video fixture'); await expect(field).toBeHidden();
  await pencil.click(); await field.fill('  Kundendemo  '); await field.press('Enter');
  await expect(title).toHaveText('Kundendemo'); await expect(field).toBeHidden();
  await expect(page.locator('#editorStatus')).toContainText('umbenannt');
  const renames = await page.evaluate(() => window.__messages.filter(message => message.type === 'RENAME_RECORDING'));
  expect(renames).toEqual([{ target: 'background', type: 'RENAME_RECORDING', id: 'fixture-image', name: 'Kundendemo' }]);
  // An empty name keeps the old one and saves nothing.
  await pencil.click(); await field.fill('   '); await field.press('Enter');
  await expect(title).toHaveText('Kundendemo');
  expect(await page.evaluate(() => window.__messages.filter(message => message.type === 'RENAME_RECORDING').length)).toBe(1);
  // Typing a name and clicking Download straight away saves the name and downloads with one click.
  await openOriginalActions(page);
  await pencil.click(); await field.fill('Direkt laden'); await page.locator('#downloadButton').click();
  await expect(title).toHaveText('Direkt laden');
  await expect.poll(() => page.evaluate(() => window.__messages.filter(message => message.type === 'DOWNLOAD_RECORDING').length)).toBe(1);
});

test('a rename after an online save works, and the English editor translates the pencil', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('editorTestStore', JSON.stringify({ captureDeskLanguage: 'en' })));
  await editor(page, { video: true });
  await openOriginalActions(page);
  await page.locator('#videoShareSlot').getByRole('button', { name: /OneDrive/ }).first().click();
  await expect(page.locator('#editorStatus')).toContainText('OneDrive');
  const pencil = page.getByRole('button', { name: 'Rename' });
  await expect(pencil).toHaveAttribute('title', 'Rename');
  await pencil.click(); await page.getByRole('textbox', { name: 'Recording name' }).fill('Kundendemo'); await page.keyboard.press('Enter');
  await expect(page.locator('#editorStatus')).toHaveText('Renamed the recording to “Kundendemo”.');
  await expect(page.locator('#recordingTitle')).toHaveText('Kundendemo');
});

test('pasting an image while renaming a video closes the rename field', async ({ page }) => {
  await editor(page, { video: true });
  await page.getByRole('button', { name: 'Namen ändern' }).click();
  await page.getByRole('textbox', { name: 'Name der Aufnahme' }).fill('Videoentwurf');
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 40; canvas.height = 30;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const data = new DataTransfer(); data.items.add(new File([blob], 'paste.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  });
  await expect(page.locator('#imageEditor')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Name der Aufnahme' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Namen ändern' })).toBeHidden();
  expect(await page.evaluate(() => window.__messages.filter(message => message.type === 'RENAME_RECORDING'))).toEqual([]);
});

test('a screenshot keeps its name field and shows no title pencil', async ({ page }) => {
  await editor(page);
  await expect(page.getByRole('button', { name: 'Namen ändern' })).toBeHidden();
});

test('the "…" menu stays on screen in a narrow window and Escape only closes it', async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 900 });
  await editor(page);
  await page.locator('button[data-tool="pen"]').click();
  await (await menuAction(page, 'resizeButton')).click();
  await expect(page.locator('#resizePanel')).toBeVisible();
  await expect(page.locator('button[data-tool="pen"]')).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Weitere Aktionen').click();
  await expect(page.locator('button[data-tool="pen"]')).toHaveAttribute('aria-pressed', 'true');
  const list = await page.locator('.more-list').boundingBox();
  expect(list.x).toBeGreaterThanOrEqual(0);
  expect(list.x + list.width).toBeLessThanOrEqual(560);
  await page.keyboard.press('Escape');
  await expect(page.locator('.more-list')).toBeHidden();
  // The editor keeps its tool and the open resize panel.
  await expect(page.locator('button[data-tool="pen"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#resizePanel')).toBeVisible();
});

test('a menu action by keyboard returns focus to "…", and a narrow footer keeps size and status readable', async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 900 });
  await editor(page);
  await page.locator('#moreMenu summary').focus(); await page.keyboard.press('Enter');
  await page.locator('#rotateRightButton').focus(); await page.keyboard.press('Enter');
  expect(await dimensions(page)).toEqual({ width: 600, height: 800 });
  await expect(page.locator('#moreMenu summary')).toBeFocused();
  await expect(page.locator('.editor-footer #recordingInfo')).toBeVisible();
  // The status wraps onto its own line instead of shrinking under the zoom controls.
  const [status, zoom] = await Promise.all(['.editor-footer .status', '.editor-footer .zoom-controls'].map(selector => page.locator(selector).boundingBox()));
  expect(status.width).toBeGreaterThan(200);
  expect(status.y + status.height <= zoom.y || zoom.y + zoom.height <= status.y || status.x + status.width <= zoom.x).toBe(true);
});

test('the recording date follows a change of the interface language', async ({ page }) => {
  await editor(page, { video: true, recording: { createdAt: Date.UTC(2026, 4, 19, 9) } });
  await page.evaluate(() => { document.documentElement.lang = 'en'; });
  await expect(page.locator('#recordingDate')).toHaveText('May 19, 2026');
  await page.evaluate(() => { document.documentElement.lang = 'fr'; });
  await expect(page.locator('#recordingDate')).toHaveText('19 mai 2026');
});

test('a transcript, text overlays and template names stay as written in another interface language', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('editorTestStore', JSON.stringify({ captureDeskLanguage: 'en',
    subtitleProfiles: [{ name: 'Klassisch', values: { FontSize: '40' } }] })));
  await editor(page, { video: true, recording: { transcript: { language: 'de', segments: [{ start: 0, end: .4, text: 'Klassisch' }] } } });
  await page.locator('[data-video-tool=transcript]').click();
  const segment = page.locator('#videoTranscript li');
  await expect(segment).toContainText('Klassisch');
  await page.locator('#videoTranscript input[type=search]').fill('Klassisch');
  await expect(segment).toHaveCount(1);
  await expect(segment).toContainText('Klassisch');
  await page.locator('[data-video-tool=text]').click();
  await page.locator('#videoCaptionText').fill('Klassisch');
  await page.locator('#addVideoCaption').click();
  await expect(page.locator('#videoCaptionList')).toContainText('Klassisch');
  await expect(page.locator('#videoCaptionList')).not.toContainText('Classic');
  await page.locator('[data-video-tool=subs]').click();
  await expect(page.locator('#videoSubsPreset option[translate=no]')).toHaveText('Klassisch');
});

// German left in another language shows as a source text from the tables or as an umlaut.
async function untranslatedTexts(page, root, language) {
  return page.evaluate(async ({ root, language }) => {
    const { translateText } = await import('/extension-ui/i18n.js');
    const found = new Set();
    const check = text => {
      const value = text?.trim();
      if (value && (/[äöüßÄÖÜ]/.test(value) || translateText(value, language) !== value)) found.add(value);
    };
    for (const node of document.querySelectorAll(root)) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let item = walker.currentNode; item; item = walker.nextNode()) {
        const element = item.nodeType === Node.TEXT_NODE ? item.parentElement : item;
        if (element.closest('[translate=no],[data-user-title],script,style,textarea')) continue;
        if (item.nodeType === Node.TEXT_NODE) check(item.data);
        else for (const name of ['aria-label', 'title', 'placeholder']) check(item.getAttribute(name));
      }
    }
    return [...found];
  }, { root, language });
}

for (const [language, original] of [['en', 'Original recording'], ['fr', 'Enregistrement d’origine'], ['es', 'Grabación original']]) {
  test(`the video editor in ${language} leaves no German in texts or accessible names`, async ({ page }) => {
    await page.addInitScript(language => localStorage.setItem('editorTestStore', JSON.stringify({ captureDeskLanguage: language })), language);
    await editor(page, { video: true, recording: { transcript: { language: 'de', segments: [{ start: 0, end: .4, text: 'Hallo' }] } } });
    const tools = await page.locator('[data-video-tool]').evaluateAll(nodes => nodes.filter(node => !node.hidden).map(node => node.dataset.videoTool));
    for (const tool of tools) {
      await page.locator(`[data-video-tool=${tool}]`).click();
      expect(await untranslatedTexts(page, '.video-editor-layout, .video-save-bar', language), tool).toEqual([]);
    }
    // Export and the original recording's actions open from the "…" menu.
    await openExport(page);
    await page.locator('#video-pane-export summary').filter({ hasText: original }).click();
    expect(await untranslatedTexts(page, '.video-editor-layout, .video-save-bar', language), 'export').toEqual([]);
    if (language === 'en') await expect(page.locator('#videoSubsTranslate + .video-select-trigger')).toHaveAttribute('aria-label', 'Translate into: Don’t translate');
  });
}

test('the video tool rail keeps every label inside its button in French and Spanish', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const language of ['fr', 'es']) {
    await page.addInitScript(language => localStorage.setItem('editorTestStore', JSON.stringify({ captureDeskLanguage: language })), language);
    await editor(page, { video: true });
    await page.locator('[data-video-tool=transcript]').click();
    await expect(page.locator('[data-video-tool=transcript]')).toContainText(language === 'fr' ? 'Transcription' : 'Transcripción');
    const outside = await page.locator('.video-tool:not([hidden])').evaluateAll(buttons => buttons.flatMap(button => {
      const box = button.getBoundingClientRect(), label = button.querySelector('.rail-label').getBoundingClientRect();
      return label.left < box.left || label.right > box.right || label.top < box.top || label.bottom > box.bottom ? [button.textContent] : [];
    }));
    expect(outside, language).toEqual([]);
  }
});

test('a cut-off French subtitle choice shows its whole value as a tooltip', async ({ page }) => {
  await page.setViewportSize({ width: 850, height: 900 });
  await page.addInitScript(() => localStorage.setItem('editorTestStore', JSON.stringify({ captureDeskLanguage: 'fr' })));
  await editor(page, { video: true });
  await page.locator('[data-video-tool=subs]').click();
  const trigger = page.locator('#videoSubsTranslate + .video-select-trigger');
  await expect(trigger).toHaveAttribute('title', 'Ne pas traduire');
  await expect(trigger).toHaveAttribute('aria-label', 'Traduire en: Ne pas traduire');
});

// Switches the interface language as another tab saving the settings would.
const switchLanguage = (page, language) => page.evaluate(language => {
  const oldValue = localStorage.getItem('editorTestStore');
  const newValue = JSON.stringify({ ...JSON.parse(oldValue || '{}'), captureDeskLanguage: language });
  localStorage.setItem('editorTestStore', newValue);
  dispatchEvent(new StorageEvent('storage', { key: 'editorTestStore', oldValue, newValue }));
}, language);

test('an open subtitle dropdown shows its choices in the new interface language', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('editorTestStore', JSON.stringify({ captureDeskLanguage: 'en' })));
  await editor(page, { video: true });
  await page.locator('[data-video-tool=subs]').click();
  await page.locator('#videoSubsTranslate + .video-select-trigger').click();
  const menu = page.locator('#videoSubsTranslate-options');
  await expect(menu.getByRole('button', { name: 'Don’t translate' })).toBeVisible();
  await switchLanguage(page, 'fr');
  await expect(menu.getByRole('button', { name: 'Ne pas traduire' })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Ne pas traduire' })).toHaveAttribute('aria-pressed', 'true');
  await expect(menu).not.toContainText('Don’t translate');
});

test('speech pauses found here and an unsupported AI answer follow the interface language, the transcript stays as written', async ({ page }) => {
  await page.route('https://openrouter.ai/api/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => route.fulfill({ json: { choices: [{ finish_reason: 'stop',
    message: { content: JSON.stringify({ answer: 'Keine Belege.', citations: [] }) } }] } }));
  await page.addInitScript(() => localStorage.setItem('editorTestStore', JSON.stringify({ captureDeskLanguage: 'en',
    aiSettings: { provider: 'openrouter', keys: { openrouter: 'router-key' }, models: {} } })));
  await editor(page, { video: true, recording: { withAudio: true, audioSeconds: 3,
    transcript: { language: 'de', segments: [{ start: 0, end: .5, text: 'Klassisch' }, { start: 2, end: 2.5, text: 'Tschüss' }] } } });
  await page.locator('[data-video-tool=ai]').click();
  await page.getByRole('button', { name: 'Find filler words and pauses' }).click();
  await expect(page.locator('#videoAIProposalList')).toContainText('Speech pause');
  await expect(page.locator('#videoAIResult')).toHaveText('The source does not provide enough information to answer this question.');
  await switchLanguage(page, 'es');
  await expect(page.locator('#videoAIProposalList')).toContainText('Pausa al hablar');
  await expect(page.locator('#videoAIResult')).toHaveText('La fuente no ofrece información suficiente para responder a esta pregunta.');
  await page.locator('[data-video-tool=transcript]').click();
  await expect(page.locator('#videoTranscript li').first()).toContainText('Klassisch');
});

test.describe('in Firefox', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:140.0) Gecko/20100101 Firefox/140.0' });
  test('the "…" menu leaves out the Chrome-only shortcuts page', async ({ page }) => {
    await editor(page, { video: true });
    await page.getByLabel('Weitere Aktionen').click();
    await expect(page.getByRole('button', { name: 'Bild öffnen' })).toBeVisible();
    await expect(page.locator('#moreShortcutsButton')).toBeHidden();
  });
});

test('the "…" menu stays inside a 320px window and follows a resize while open', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await editor(page, { video: true });
  await page.getByLabel('Weitere Aktionen').click();
  // The browser fires the menu's toggle event after the click, so the position settles a moment later.
  await expect.poll(async () => (await page.locator('.more-list').boundingBox()).x).toBeGreaterThanOrEqual(8);
  let list = await page.locator('.more-list').boundingBox();
  expect(list.x + list.width).toBeLessThanOrEqual(312);
  await page.setViewportSize({ width: 1280, height: 800 }); await page.keyboard.press('Escape');
  await page.getByLabel('Weitere Aktionen').click();
  await page.setViewportSize({ width: 560, height: 800 });
  await expect.poll(async () => (await page.locator('.more-list').boundingBox()).x).toBeGreaterThanOrEqual(8);
  list = await page.locator('.more-list').boundingBox();
  expect(list.x + list.width).toBeLessThanOrEqual(552);
});

test('saving to Google Drive a video already in OneDrive confirms Google Drive', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('editorTestStore', JSON.stringify({ cloudClientIds: { gdrive: 'test-client.apps.googleusercontent.com' } })));
  await editor(page, { video: true, recording: { cloud: { onedrive: { itemId: 'item1', webUrl: 'https://onedrive.example/item1' } } } });
  await openOriginalActions(page);
  await page.getByRole('button', { name: 'In Google Drive speichern' }).click();
  await expect(page.locator('#editorStatus')).toHaveText('Video in Google Drive gespeichert.');
});

test('the arrow keys jump the video 5 seconds forward and back, but not while typing', async ({ page }) => {
  await editor(page, { video: true });
  // A stand-in clock on the player: the fixture video is shorter than one jump.
  await page.locator('#recordedVideo').evaluate(video => {
    let time = 20;
    Object.defineProperty(video, 'duration', { configurable: true, get: () => 49 });
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => time, set: value => { time = value; } });
  });
  const time = () => page.locator('#recordedVideo').evaluate(video => video.currentTime);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ArrowRight'); expect(await time()).toBe(25);
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); expect(await time()).toBe(15);
  await page.locator('#recordedVideo').focus();
  await page.keyboard.press('ArrowRight'); expect(await time()).toBe(20);
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
  expect(await time()).toBe(49);
  await page.getByRole('button', { name: 'Namen ändern' }).click();
  await page.keyboard.press('ArrowLeft'); expect(await time()).toBe(49);
});

test('a video gets a transcript with speakers that jumps to moments, searches, copies and downloads', async ({ page }) => {
  const requests = [];
  await page.route('https://openrouter.ai/api/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('https://openrouter.ai/api/v1/chat/completions', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ segments: [
      { start: 0, end: 0.2, speaker: 'Speaker 1', text: 'Guten Morgen zusammen.' }, { start: 0.2, end: 0.4, speaker: 'Speaker 2', text: 'Das Budget steht.' },
    ] }) } }] } });
  });
  await page.addInitScript(() => {
    if (!localStorage.getItem('editorTestStore')) localStorage.setItem('editorTestStore', JSON.stringify({
      aiSettings: { provider: 'openrouter', keys: { openrouter: 'router-key' }, models: {}, transcription: { engine: 'cloud', cloudProvider: 'openrouter', language: 'de' } },
    }));
  });
  await editor(page, { video: true, recording: { withAudio: true } });
  const panel = page.locator('#videoTranscript');
  await page.locator('[data-video-tool=transcript]').click();
  await expect(page.locator('#video-title-transcript')).toBeVisible();
  await expect(panel).toContainText('Über OpenRouter mit deinem API-Schlüssel');
  await panel.getByRole('button', { name: 'Transkript erstellen' }).click();
  await expect(panel.getByRole('status')).toHaveText('Transkript erstellt und bei der Aufnahme gespeichert.');
  expect(requests).toHaveLength(1);
  expect(requests[0].messages[0].content[1].input_audio.format).toBe('wav');
  expect(requests[0].messages[0].content[0].text).toMatch(/German/);
  await expect(panel.locator('li')).toHaveText(['00:00Speaker 1: Guten Morgen zusammen.', '00:00Speaker 2: Das Budget steht.']);

  await panel.getByRole('searchbox').fill('budget');
  await expect(panel.locator('li')).toHaveCount(1);
  await panel.getByRole('searchbox').fill('');
  await panel.getByRole('button', { name: 'Protokoll kopieren' }).click();
  expect(await page.evaluate(() => window.__clipboard.at(-1))).toBe('[00:00] Speaker 1: Guten Morgen zusammen.\n\n[00:00] Speaker 2: Das Budget steht.');
  await panel.getByRole('button', { name: 'SRT' }).click();
  await expect.poll(() => page.evaluate(() => window.__downloads.at(-1)?.filename)).toBe('Video fixture.srt');
  expect(await page.evaluate(() => window.__downloads.at(-1).text)).toContain('00:00:00,000 --> 00:00:00,500\nSpeaker 1: Guten Morgen zusammen.');

  await page.locator('[data-video-tool=trim]').click();
  await expect(panel).toBeHidden();
  await page.locator('[data-video-tool=transcript]').click();
  await expect(panel).toBeVisible();
  await expect(page.locator('dialog.cd-assistant')).toHaveCount(0);
});

test('generating subtitles in another source language keeps the original transcript', async ({ page }) => {
  await page.route('https://openrouter.ai/api/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => route.fulfill({
    json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ segments: [
      { start: 0, end: .4, text: 'Nouvelle piste.' },
    ] }) } }] },
  }));
  await page.addInitScript(() => localStorage.setItem('editorTestStore', JSON.stringify({
    aiSettings: { provider: 'openrouter', keys: { openrouter: 'fixture-key' }, transcription: { engine: 'cloud', cloudProvider: 'openrouter' } },
  })));
  await editor(page, { video: true, recording: { withAudio: true, transcript: {
    language: 'en', segments: [{ start: 0, end: .4, text: 'Original transcript.' }],
  } } });
  await page.locator('[data-video-tool=subs]').click();
  await page.locator('#videoSubsLanguage').selectOption('fr');
  await page.locator('#createVideoSubs').click();
  await expect(page.locator('#videoSubsStatus')).toHaveText('1 Sprechabschnitte');
  await page.locator('#videoSubsEdit summary').click();
  await expect(page.locator('#videoSubsLinesEdit textarea')).toHaveValue('Nouvelle piste.');
  await page.locator('[data-video-tool=transcript]').click();
  await expect(page.locator('#videoTranscript li')).toContainText('Original transcript.');
});

test('subtitle settings can be saved as a template that the next editor opens with', async ({ page }) => {
  await editor(page, { video: true, recording: { withAudio: true } });
  await page.locator('[data-video-tool=subs]').click();
  await expect(page.locator('#videoSubsFontSize')).toHaveValue('44');
  await page.locator('#videoSubsSize').selectOption('60');
  await page.locator('#videoSubsPosition').selectOption('top');
  await page.locator('#video-pane-subs').getByText('Erweitert').click();
  await page.locator('#videoSubsBox').fill('#1e3a8a');
  await page.locator('#videoSubsKeywords').fill('Review');
  await expect(page.locator('#deleteVideoSubsProfile')).toBeHidden();
  await page.locator('#videoSubsProfileName').fill('Kunde A');
  await page.getByRole('button', { name: 'Als Vorlage speichern' }).click();
  await expect(page.locator('#videoSubsPreset')).toHaveValue('custom:Kunde A');
  await expect.poll(() => page.evaluate(() => window.__stored().subtitleProfiles?.[0]?.name)).toBe('Kunde A');

  await page.reload();
  await expect(page.locator('.video-edit-controls')).toBeVisible();
  await page.locator('[data-video-tool=subs]').click();
  await expect(page.locator('#videoSubsPreset')).toHaveValue('custom:Kunde A');
  await expect(page.locator('#videoSubsFontSize')).toHaveValue('60');
  await expect(page.locator('#videoSubsPosition')).toHaveValue('top');
  await expect(page.locator('#videoSubsBox')).toHaveValue('#1e3a8a');
  await expect(page.locator('#videoSubsKeywords')).toHaveValue('Review');

  // A built-in look is complete: it does not keep parts of the custom template.
  await page.locator('#videoSubsPreset').selectOption('karaoke');
  await expect(page.locator('#deleteVideoSubsProfile')).toBeHidden();
  await expect(page.locator('#videoSubsFontSize')).toHaveValue('44');
  await expect(page.locator('#videoSubsPosition')).toHaveValue('bottom');
  await page.locator('#videoSubsPreset').selectOption('custom:Kunde A');
  await page.locator('#deleteVideoSubsProfile').focus();
  await page.keyboard.press('Space');
  await expect(page.locator('#videoSubsPreset + .video-select-trigger')).toBeFocused();
  await expect(page.locator('#videoSubsPreset option[value="custom:Kunde A"]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__stored().subtitleProfiles)).toEqual([]);
});

test('templates saved in two open editors are both kept', async ({ page, context }) => {
  await editor(page, { video: true, recording: { withAudio: true } });
  const other = await context.newPage();
  await editor(other, { video: true, recording: { withAudio: true } });
  for (const [tab, name] of [[page, 'Erste'], [other, 'Zweite']]) {
    await tab.locator('[data-video-tool=subs]').click();
    await tab.locator('#videoSubsProfileName').fill(name);
    await tab.getByRole('button', { name: 'Als Vorlage speichern' }).click();
    await expect(tab.locator('#videoSubsStatus')).toHaveText(`Vorlage „${name}“ gespeichert.`);
  }
  expect(await page.evaluate(() => window.__stored().subtitleProfiles.map(profile => profile.name))).toEqual(['Erste', 'Zweite']);
});

test('a template keeps its own pixel size, and a template deleted in another editor falls back there too', async ({ page, context }) => {
  // Chrome may return the fields in any order; the pixel size must still win over the size choice.
  await page.addInitScript(() => {
    if (localStorage.getItem('editorTestStore')) return;
    localStorage.setItem('editorTestStore', JSON.stringify({ subtitleProfile: 'custom:Groß',
      subtitleProfiles: [{ name: 'Groß', values: { FontSize: '68', Size: '44', Font: 'Georgia' } }] }));
  });
  await editor(page, { video: true, recording: { withAudio: true } });
  await page.locator('[data-video-tool=subs]').click();
  await expect(page.locator('#videoSubsPreset')).toHaveValue('custom:Groß');
  await expect(page.locator('#videoSubsFontSize')).toHaveValue('68');
  await expect(page.locator('#deleteVideoSubsProfile')).toBeVisible();

  const other = await context.newPage();
  await editor(other, { video: true, recording: { withAudio: true } });
  await other.locator('[data-video-tool=subs]').click();
  await other.locator('#videoSubsProfileName').fill('Neu');
  await other.getByRole('button', { name: 'Als Vorlage speichern' }).click();
  await expect(other.locator('#videoSubsStatus')).toHaveText('Vorlage „Neu“ gespeichert.');
  await expect(page.locator('#videoSubsPreset option[value="custom:Neu"]')).toHaveCount(1);
  await expect(page.locator('#videoSubsPreset')).toHaveValue('custom:Groß');
  await expect(page.locator('#deleteVideoSubsProfile')).toBeVisible();

  await other.locator('#videoSubsPreset').selectOption('custom:Groß');
  await other.locator('#deleteVideoSubsProfile').click();
  await expect(other.locator('#videoSubsStatus')).toHaveText('Vorlage „Groß“ gelöscht.');
  await expect(page.locator('#videoSubsPreset')).toHaveValue('classic');
  await expect(page.locator('#videoSubsFontSize')).toHaveValue('44');
  await expect(page.locator('#videoSubsFont')).toHaveValue('system-ui');
});

test('a template that cannot be stored is not reported as saved', async ({ page }) => {
  await editor(page, { video: true, recording: { withAudio: true }, storageFails: true });
  await page.locator('[data-video-tool=subs]').click();
  await page.locator('#videoSubsProfileName').fill('Voll');
  await page.getByRole('button', { name: 'Als Vorlage speichern' }).click();
  await expect(page.locator('#videoSubsStatus')).toHaveText('Die Vorlage konnte nicht gespeichert werden.');
  await expect(page.locator('#videoSubsProfileName')).toHaveValue('Voll');
  await expect(page.locator('#videoSubsPreset option[value="custom:Voll"]')).toHaveCount(0);
});

test('a long transcript keeps timestamps across audio windows', async ({ page }) => {
  let requests = 0;
  await page.route('https://openrouter.ai/api/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => {
    const segment = ++requests === 1
      ? { start: 0.1, end: 0.7, text: 'Der erste Abschnitt.' }
      : { start: 1.2, end: 1.8, text: 'Der nächste Abschnitt.' };
    return route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ segments: [segment] }) } }] } });
  });
  await page.addInitScript(() => {
    localStorage.setItem('editorTestStore', JSON.stringify({
      aiSettings: { provider: 'openrouter', keys: { openrouter: 'router-key' }, models: {}, transcription: { engine: 'cloud', cloudProvider: 'openrouter' } },
    }));
  });
  await editor(page, { video: true, recording: { withAudio: true, audioSeconds: 122 } });
  await page.locator('[data-video-tool=transcript]').click();
  const panel = page.locator('#videoTranscript');
  await panel.getByRole('button', { name: 'Transkript erstellen' }).click();
  await expect(panel.getByRole('status')).toHaveText('Transkript erstellt und bei der Aufnahme gespeichert.');
  expect(requests).toBe(2);
  const segments = panel.locator('li');
  await expect(segments).toHaveCount(2);
  await expect(segments.first()).toContainText('00:00');
  await expect(segments.last()).toContainText('01:59');
});

test('the AI assistant of a video makes the transcript first, works on it and keeps the summary', async ({ page }) => {
  const requests = [];
  await page.route('https://openrouter.ai/api/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('https://openrouter.ai/api/v1/chat/completions', async route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const transcribing = Array.isArray(body.messages[0].content);
    const content = transcribing
      ? { segments: [{ start: 0, end: 0.4, speaker: 'Speaker 1', text: 'Bitte schickt mir bis Freitag die Zahlen.' }] }
      : { title: 'Budget', summary: 'Die Zahlen kommen bis Freitag.', keyPoints: ['Budget'], actionItems: ['Zahlen bis Freitag schicken'], chapters: [{ segmentId: 0, title: 'Start' }] };
    await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] } });
  });
  await page.addInitScript(() => {
    if (!localStorage.getItem('editorTestStore')) localStorage.setItem('editorTestStore', JSON.stringify({
      aiSettings: { provider: 'openrouter', keys: { openrouter: 'router-key' }, models: {}, transcription: { engine: 'cloud', cloudProvider: 'openrouter' } },
    }));
  });
  await editor(page, { video: true, recording: { withAudio: true } });
  await openOriginalActions(page);
  await page.locator('#aiAssistantButton').click();
  const dialog = page.locator('dialog.cd-assistant');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#videoTranscript li')).toHaveText(['00:00Speaker 1: Bitte schickt mir bis Freitag die Zahlen.']);
  await expect(dialog.locator('[data-transcript]')).toHaveText('Quelle: das Transkript dieses Videos · 1 Abschnitte');
  await expect(dialog.locator('[name="source"]')).toBeHidden();
  await dialog.locator('[data-run]').click();
  await expect(dialog.locator('[data-result] p')).toHaveText('Die Zahlen kommen bis Freitag.');
  await expect(dialog.locator('[data-section="actionItems"] li')).toHaveText(['Zahlen bis Freitag schicken']);
  await expect(dialog.locator('[data-section="chapters"]')).toContainText('Kapitel');
  await expect(dialog.locator('[data-section="chapters"] li')).toHaveText(['00:00 Start']);
  const sent = JSON.parse(requests.at(-1).messages[1].content);
  expect(sent.SOURCE_DATA).toMatchObject({ kind: 'video', segments: [{ id: 0, text: 'Speaker 1: Bitte schickt mir bis Freitag die Zahlen.' }] });
  await dialog.getByRole('button', { name: 'Schließen' }).click();
  await expect(page.locator('#videoTranscript [data-summary]')).toBeVisible();
  await expect(page.locator('#videoTranscript [data-summary-text]')).toContainText('Die Zahlen kommen bis Freitag.');
});

test('after a meeting the transcript and summary are made on their own when the settings ask for it', async ({ page }) => {
  const requests = [];
  await page.route('https://openrouter.ai/api/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('https://openrouter.ai/api/v1/chat/completions', async route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const content = Array.isArray(body.messages[0].content)
      ? { segments: [{ start: 0, end: 0.4, speaker: 'Speaker 1', text: 'Wir starten am Montag.' }] }
      : { title: 'Start', summary: 'Start am Montag.', keyPoints: [], actionItems: [] };
    await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] } });
  });
  await page.addInitScript(() => {
    if (!localStorage.getItem('editorTestStore')) localStorage.setItem('editorTestStore', JSON.stringify({
      aiSettings: { provider: 'openrouter', keys: { openrouter: 'router-key' }, models: {}, transcription: { engine: 'cloud', cloudProvider: 'openrouter', auto: 'summary', autoScope: 'meetings' } },
    }));
  });
  await editor(page, { video: true, finished: true, recording: { withAudio: true, hasMicrophone: true, hasDisplayAudio: true } });
  const panel = page.locator('#videoTranscript');
  await page.locator('[data-video-tool=transcript]').click();
  await expect(panel.getByRole('status')).toHaveText('Transkript und Zusammenfassung erstellt.');
  await expect(panel.locator('li')).toHaveText(['00:00Speaker 1: Wir starten am Montag.']);
  await expect(panel.locator('[data-summary-text]')).toContainText('Start am Montag.');
  expect(requests).toHaveLength(2);
});

test('a recording without the other side is not transcribed on its own when only meetings are chosen', async ({ page }) => {
  let requests = 0;
  await page.route('https://openrouter.ai/**', route => { requests++; return route.abort(); });
  await page.addInitScript(() => {
    if (!localStorage.getItem('editorTestStore')) localStorage.setItem('editorTestStore', JSON.stringify({
      aiSettings: { provider: 'openrouter', keys: { openrouter: 'router-key' }, models: {}, transcription: { engine: 'cloud', auto: 'transcript', autoScope: 'meetings' } },
    }));
  });
  await editor(page, { video: true, finished: true, recording: { withAudio: true, hasMicrophone: true, hasDisplayAudio: false } });
  await page.locator('[data-video-tool=transcript]').click();
  await expect(page.locator('#videoTranscript').getByRole('button', { name: 'Transkript erstellen' })).toBeVisible();
  await page.waitForTimeout(500);
  expect(requests).toBe(0);
});




