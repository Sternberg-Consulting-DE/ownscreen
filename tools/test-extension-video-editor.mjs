// Actual local video editing in an isolated MV3 extension: synthetic pixels
// and a sine wave only; no user content or production endpoints are accessed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
const root = resolve(import.meta.dirname, '..');
const manifest = JSON.parse(await readFile(join(root, 'chrome-extension/manifest.json'), 'utf8'));
const format = process.env.VIDEO_EDITOR_FORMAT || 'mp4';
const run = await mkdtemp(join(tmpdir(), 'recorder-video-edit-'));
const report = { time: new Date().toISOString(), version: manifest.version, status: 'running', requestedFormat: format, isolatedProfile: true, source: 'Four-second synthetic green video plus 1000Hz tone only', checks: [], pageErrors: [], externalRequests: [] };
let context;
try {
  const fixture = join(run, 'fixture.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x20a070:s=640x360:r=30:d=4', '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', fixture]);
  const source = await readFile(fixture), sourceHash = createHash('sha256').update(source).digest('hex');
  const extension = join(root, 'chrome-extension');
  context = await chromium.launchPersistentContext(join(run, 'profile'), { channel: 'chromium', headless: true, args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker'); const id = new URL(worker.url()).hostname;
  context.on('request', request => { if (/^https?:/.test(request.url())) report.externalRequests.push(request.url()); });
  const page = await context.newPage(); page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(`chrome-extension://${id}/editor.html?mode=import`);
  const original = await page.evaluate(async base64 => {
    const { ExtensionStore } = await import('./capture-core.js'); const data = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    return ExtensionStore.putBlob({ name: 'Synthetic original video', kind: 'video', mimeType: 'video/mp4', width: 640, height: 360, durationMs: 4000, saveDestination: 'local' }, new Blob([data], { type: 'video/mp4' }));
  }, source.toString('base64'));
  await page.goto(`chrome-extension://${id}/editor.html?id=${original.id}`);
  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.locator('#exportVideoButton').waitFor({ state: 'visible' });
  await page.evaluate(() => {
    window.__aiHandoffs = [];
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (message, ...args) => {
      if (message.target === 'background' && message.type === 'OPEN_AI_ASSISTANT') { window.__aiHandoffs.push(message); return Promise.resolve({ ok: true }); }
      return send(message, ...args);
    };
  });
  await page.locator('#aiAssistantButton').click();
  await page.locator('#videoTranscriptButton').click();
  assert.deepEqual(await page.evaluate(() => window.__aiHandoffs.map(message => ({ id: message.id, mode: message.mode }))), [{ id: original.id, mode: 'analyze' }, { id: original.id, mode: 'transcript' }]);
  await page.locator('#videoTrimStart').fill('0.5'); await page.locator('#videoTrimEnd').fill('2.5');
  await page.locator('summary').filter({ hasText: 'Text einblenden' }).click(); await page.locator('#videoCaptionText').fill('Recorded clip'); await page.locator('#videoCaptionStart').fill('0.6'); await page.locator('#videoCaptionEnd').fill('1.6');
  await page.locator('summary').filter({ hasText: 'Markierungen' }).click(); await page.locator('#videoShapeType').selectOption('redact'); await page.locator('#videoShapeStart').fill('0.3'); await page.locator('#videoShapeEnd').fill('1.2');
  await page.locator('#videoExportFormat').selectOption(format);
  await page.locator('#exportVideoButton').click(); await page.locator('#videoExportResult').waitFor({ state: 'visible', timeout: 30000 });
  const result = await page.evaluate(async originalId => { const { ExtensionStore } = await import('./capture-core.js'); const records = await ExtensionStore.list(); const edited = records.find(record => record.id !== originalId); const encoded = async id => { const bytes = new Uint8Array(await (await ExtensionStore.blob(id)).arrayBuffer()); let string = ''; for (let offset = 0; offset < bytes.length; offset += 32768) string += String.fromCharCode(...bytes.subarray(offset, offset + 32768)); return btoa(string); }; return { edited, count: records.length, original: await encoded(originalId), output: await encoded(edited.id) }; }, original.id);
  assert.equal(result.count, 2); assert.equal(createHash('sha256').update(Buffer.from(result.original, 'base64')).digest('hex'), sourceHash);
  assert.equal(result.edited.sourceId, original.id); assert.equal(result.edited.durationMs, 2000); assert.equal(result.edited.width, 640); assert.equal(result.edited.height, 360);
  await page.locator('#analyzeEditedVideoButton').click();
  assert.deepEqual(await page.evaluate(() => { const message = window.__aiHandoffs.at(-1); return { id: message.id, mode: message.mode }; }), { id: result.edited.id, mode: 'analyze' });
  report.checks.push('Original video analysis/transcript and edited-copy AI links hand off only their intended recording IDs; no provider requests run');
  const editedPath = join(run, result.edited.mimeType.includes('mp4') ? 'edited.mp4' : 'edited.webm'); await writeFile(editedPath, Buffer.from(result.output, 'base64'));
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', editedPath], { encoding: 'utf8' }));
  const duration = Number(probe.format.duration); assert.ok(duration > 1.7 && duration < 2.3, 'Trimmed output has two-second duration'); assert.ok(probe.streams.some(stream => stream.codec_type === 'audio'));
  // MediaRecorder timestamps are variable-rate. Preserve the demuxer timebase
  // while decoding, instead of rounding them into the null muxer's 30fps grid.
  const decode = spawnSync('ffmpeg', ['-v', 'error', '-i', editedPath, '-enc_time_base:v', 'demux', '-fps_mode', 'passthrough', '-f', 'null', '-'], { encoding: 'utf8' }); assert.equal(decode.status, 0); report.decode = { exitCode: decode.status, stderr: decode.stderr };
  const sample = (time, x = 100, y = 60) => [...execFileSync('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', editedPath, '-an', '-vf', `crop=1:1:${x}:${y}:exact=1,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'])];
  const before = sample(.1), during = sample(.8), after = sample(1.7);
  assert.ok(before[1] > 140 && after[1] > 140); assert.ok(during.every(value => value < 8), 'Privacy rectangle is opaque only during its configured interval');
  const caption = { before: sample(.1, 60, 315), during: sample(.8, 60, 315), after: sample(1.7, 60, 315) }; assert.ok(caption.before[1] > 140 && caption.during[1] < 60 && caption.after[1] > 140, 'Caption background follows its configured time range');
  report.captionPixels = caption;
  const audio = execFileSync('ffmpeg', ['-v', 'error', '-i', editedPath, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-']);
  let sum = 0; for (let index = 0; index < audio.length; index += 4) sum += audio.readFloatLE(index) ** 2; const rms = Math.sqrt(sum / (audio.length / 4)); assert.ok(rms > .01, 'Original source tone remains audible in export');
  report.output = { duration, width: 640, height: 360, mimeType: result.edited.mimeType, audioRMS: rms, privacyPixels: { before, during, after } };
  await page.locator('#recordedVideo').evaluate(video => { video.currentTime = 1.3; });
  await page.waitForFunction(() => document.getElementById('videoOverlayCanvas').getContext('2d').getImageData(100, 60, 1, 1).data[3] === 255);
  await page.screenshot({ path: join(root, 'artifacts/ScreenRecorder-VideoEditor.png'), fullPage: true });
  report.checks.push('Real local trim/export creates a separate playable two-second video while original bytes remain unchanged');
  report.checks.push('Timed opaque privacy pixels appear only during their configured interval; original audio remains in export');
  await page.locator('#videoTrimEnd').fill('3.5'); await page.locator('#exportVideoButton').click(); await page.locator('#cancelVideoExportButton').waitFor({ state: 'visible' }); await page.locator('#cancelVideoExportButton').click();
  await page.waitForFunction(() => document.getElementById('videoEditStatus').textContent.includes('Export abgebrochen'));
  assert.equal(await page.evaluate(async () => (await (await import('./capture-core.js')).ExtensionStore.list()).length), 2);
  report.checks.push('Cancelling a subsequent export leaves no partial recording and retains the original and completed copy');
  assert.deepEqual(report.externalRequests, []); assert.deepEqual(report.pageErrors, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = error.stack; process.exitCode = 1; }
finally { await context?.close(); await rm(run, { recursive: true, force: true }); await writeFile(join(root, 'verification', `extension-video-editor${format === 'mp4' ? '' : '-' + format}-${manifest.version}.json`), JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report, null, 2)); }
