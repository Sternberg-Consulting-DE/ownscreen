// Real MV3 editor/OCR verification in an isolated Chromium profile. Every
// image is synthetic and every OCR runtime/language request is extension-local.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
const root = resolve(import.meta.dirname, '../..');
const manifest = JSON.parse(await readFile(join(root, 'chrome-extension/manifest.json'), 'utf8'));
const profile = await mkdtemp(join(tmpdir(), 'recorder-editor-'));
const report = { time: new Date().toISOString(), version: manifest.version, status: 'running', isolatedProfile: true, source: 'Synthetic image only', checks: [], externalRequests: [], pageErrors: [] };
let context;
try {
  const extension = join(root, 'chrome-extension');
  context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).hostname; report.extensionId = id;
  context.on('request', request => { if (/^https?:/.test(request.url())) report.externalRequests.push(request.url()); });
  const page = await context.newPage(); page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(`chrome-extension://${id}/editor.html?mode=import`);
  await page.locator('#importPanel').waitFor({ state: 'visible' });
  const base64 = await page.evaluate(() => { const image = document.createElement('canvas'); image.width = 1000; image.height = 600; const context = image.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0, 0, 1000, 600); context.fillStyle = '#111'; context.font = 'bold 55px Arial'; context.fillText('STERNBERG RECORDER', 40, 110); context.font = '42px Arial'; context.fillText('Invoice 4278', 40, 200); context.fillText('Quality and safety', 40, 280); context.font = '36px Arial'; context.fillText('Größe und Übermaß für Bäcker', 40, 340); context.fillText('Le café du garçon est très élégant', 40, 390); context.fillText('¿Dónde está el niño? Mañana.', 40, 440); context.fillStyle = '#20a070'; context.fillRect(100, 480, 500, 100); return image.toDataURL().split(',')[1]; });
  await page.locator('#imageFile').setInputFiles({ name: 'Local OCR fixture.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
  await page.locator('#imageEditor').waitFor({ state: 'visible' });
  const originalId = new URL(page.url()).searchParams.get('id'); assert.ok(originalId);
  const original = await page.evaluate(async id => { const { ExtensionStore } = await import('./capture-core.js'); const blob = await ExtensionStore.blob(id); return { count: (await ExtensionStore.list()).length, bytes: blob.size, type: blob.type }; }, originalId);
  assert.equal(original.count, 1); assert.equal(original.type, 'image/png'); assert.ok(original.bytes > 0);
  report.checks.push('A local image imported into real extension IndexedDB without opening a website or uploading bytes');
  await page.locator('#showOCRButton').click(); assert.equal(await page.locator('#ocrLanguage').inputValue(), 'deu+fra+spa+eng');
  const ocrStart = Date.now(); await page.locator('#runOCRButton').click();
  await page.waitForFunction(() => document.getElementById('ocrText').value.includes('STERNBERG RECORDER'), null, { timeout: 90000 });
  const text = await page.locator('#ocrText').inputValue(); assert.ok(text.includes('4278')); for (const line of ['Größe und Übermaß für Bäcker', 'Le café du garçon est très élégant', '¿Dónde está el niño? Mañana.']) assert.ok(text.includes(line), line);
  report.ocr = { text, languages: await page.locator('#ocrLanguage').inputValue(), localRuntime: true, ms: Date.now() - ocrStart };
  report.checks.push('Automatic English/German/French/Spanish OCR runs under the MV3 CSP using bundled worker, WebAssembly and language files');
  await page.locator('button[data-tool=redact]').click();
  const rect = await page.locator('#overlayCanvas').boundingBox();
  await page.mouse.move(rect.x + rect.width * .1, rect.y + rect.height * .82); await page.mouse.down(); await page.mouse.move(rect.x + rect.width * .6, rect.y + rect.height * .96); await page.mouse.up();
  assert.deepEqual(await page.locator('#editorCanvas').evaluate(canvas => [...canvas.getContext('2d').getImageData(300, 530, 1, 1).data]), [0, 0, 0, 255]);
  await page.locator('#moreMenu > summary').click(); await page.locator('#saveCopyButton').click(); await page.waitForFunction(() => /Bildkopie|Image copy/.test(document.getElementById('editorStatus').textContent));
  const copies = await page.evaluate(async id => { const { ExtensionStore } = await import('./capture-core.js'); const records = await ExtensionStore.list(); const original = await createImageBitmap(await ExtensionStore.blob(id)); const originalCanvas = document.createElement('canvas'); originalCanvas.width = original.width; originalCanvas.height = original.height; originalCanvas.getContext('2d').drawImage(original, 0, 0); const edited = await createImageBitmap(await ExtensionStore.blob(records.find(record => record.id !== id).id)); const editedCanvas = document.createElement('canvas'); editedCanvas.width = edited.width; editedCanvas.height = edited.height; editedCanvas.getContext('2d').drawImage(edited, 0, 0); return { count: records.length, originalPixel: [...originalCanvas.getContext('2d').getImageData(300, 530, 1, 1).data], editedPixel: [...editedCanvas.getContext('2d').getImageData(300, 530, 1, 1).data] }; }, originalId);
  assert.equal(copies.count, 2); assert.deepEqual(copies.originalPixel, [32, 160, 112, 255]); assert.deepEqual(copies.editedPixel, [0, 0, 0, 255]);
  report.savedCopies = copies; report.checks.push('Flattened redaction saves as a separate image while original pixels remain unchanged');
  assert.deepEqual(report.externalRequests, []); assert.deepEqual(report.pageErrors, []);
  report.checks.push('No remote image, OCR code, language data or other HTTP requests occurred');
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = error.stack; process.exitCode = 1; }
finally { await context?.close(); await rm(profile, { recursive: true, force: true }); await writeFile(join(root, 'verification', `extension-editor-${manifest.version}.json`), JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report, null, 2)); }
