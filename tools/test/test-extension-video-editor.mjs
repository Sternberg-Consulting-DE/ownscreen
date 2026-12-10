// Actual local video editing in an isolated MV3 extension: synthetic pixels
// and a sine wave only; no user content or production endpoints are accessed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
const root = resolve(import.meta.dirname, '../..');
const manifest = JSON.parse(await readFile(join(root, 'chrome-extension/manifest.json'), 'utf8'));
const format = process.env.VIDEO_EDITOR_FORMAT || 'mp4';
const run = await mkdtemp(join(tmpdir(), 'recorder-video-edit-'));
const report = { time: new Date().toISOString(), version: manifest.version, status: 'running', requestedFormat: format, isolatedProfile: true, source: 'Four-second synthetic green and blue video plus 1000Hz tone only', checks: [], pageErrors: [], externalRequests: [] };
let context;
try {
  const fixture = join(run, 'fixture.mp4');
  // Green, with a blue part from 1.5 to 2.5 seconds, which the middle cut below must remove,
  // and a red stripe on the right quarter for the crop test.
  execFileSync('ffmpeg', ['-v', 'error', '-filter_complex', "color=c=0x20a070:s=640x360:r=30:d=4[a];color=c=0x20a0f0:s=640x360:r=30:d=4[b];[a][b]overlay=enable='between(t,1.5,2.49)',drawbox=x=480:y=0:w=160:h=360:color=0xe02020:t=fill[v];sine=frequency=1000:sample_rate=48000:duration=4[s]", '-map', '[v]', '-map', '[s]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', fixture]);
  const source = await readFile(fixture), sourceHash = createHash('sha256').update(source).digest('hex');
  const extension = join(root, 'chrome-extension');
  context = await chromium.launchPersistentContext(join(run, 'profile'), { channel: 'chromium', headless: true, args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker'); const id = new URL(worker.url()).hostname;
  context.on('request', request => { if (/^https?:/.test(request.url())) report.externalRequests.push(request.url()); });
  const page = await context.newPage(); page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(`chrome-extension://${id}/editor.html?mode=import`);
  const original = await page.evaluate(async base64 => {
    await chrome.storage.local.set({ captureDeskLanguage: 'de' });
    const { ExtensionStore } = await import('./capture-core.js'); const data = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    return ExtensionStore.putBlob({ name: 'Synthetic original video', kind: 'video', mimeType: 'video/mp4', width: 640, height: 360, durationMs: 4000, saveDestination: 'local', transcript: { language: 'en', segments: [{ start: .55, end: 1.45, text: 'First synthetic subtitle' }, { start: 2.55, end: 3.9, text: 'Second synthetic subtitle' }] } }, new Blob([data], { type: 'video/mp4' }));
  }, source.toString('base64'));
  await page.goto(`chrome-extension://${id}/editor.html?id=${original.id}`);
  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.locator('#video-pane-trim').waitFor({ state: 'visible' });
  const tool = id => page.locator(`[data-video-tool=${id}]`).click();
  const startExport = async () => { await tool('export'); await page.locator('#exportVideoButton').click(); };
  await tool('transcript');
  await page.getByText('First synthetic subtitle').waitFor();
  await tool('ai');
  await page.locator('#aiPrompt').fill('Write a brief guide.');
  await page.locator('#videoAIProposals').check();
  await page.locator('#videoAIRun').click();
  await page.getByText('Richte zuerst einen KI-Anbieter in den Einstellungen ein.').waitFor();
  await tool('trim');
  await page.locator('#videoTrimStart').fill('0.5'); await page.locator('#videoTrimEnd').fill('2.5');
  await tool('text'); await page.locator('#videoCaptionText').fill('Recorded clip'); await page.locator('#videoCaptionStart').fill('0.6'); await page.locator('#videoCaptionEnd').fill('1.6');
  await tool('mark'); await page.locator('#videoShapeType').selectOption('redact'); await page.locator('#videoShapeStart').fill('0.3'); await page.locator('#videoShapeEnd').fill('1.2');
  await tool('export');
  await page.getByRole('button', { name: /Format: Automatisch/ }).click();
  await page.locator('#videoExportFormat-options').getByRole('button', { name: format.toUpperCase() }).click();
  await page.locator('#exportVideoButton').click(); await page.locator('#videoExportResult').waitFor({ state: 'visible', timeout: 30000 });
  const result = await page.evaluate(async originalId => { const { ExtensionStore } = await import('./capture-core.js'); const records = await ExtensionStore.list(); const edited = records.find(record => record.id !== originalId); const encoded = async id => { const bytes = new Uint8Array(await (await ExtensionStore.blob(id)).arrayBuffer()); let string = ''; for (let offset = 0; offset < bytes.length; offset += 32768) string += String.fromCharCode(...bytes.subarray(offset, offset + 32768)); return btoa(string); }; return { edited, count: records.length, original: await encoded(originalId), output: await encoded(edited.id) }; }, original.id);
  assert.equal(result.count, 2); assert.equal(createHash('sha256').update(Buffer.from(result.original, 'base64')).digest('hex'), sourceHash);
  assert.equal(result.edited.sourceId, original.id); assert.equal(result.edited.durationMs, 2000); assert.equal(result.edited.width, 640); assert.equal(result.edited.height, 360);
  report.checks.push('Transcript, custom prompt setup, and format picker work without requesting a provider');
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
  if (process.env.EDITOR_SCREENSHOTS) await page.screenshot({ path: join(process.env.EDITOR_SCREENSHOTS, 'export.png'), fullPage: true });
  report.checks.push('Real local trim/export creates a separate playable two-second video while original bytes remain unchanged');
  report.checks.push('Timed opaque privacy pixels appear only during their configured interval; original audio remains in export');
  await tool('trim'); await page.locator('#videoTrimEnd').fill('3.5'); await startExport(); await page.locator('#cancelVideoExportButton').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#videoSidePanel').evaluate(panel => panel.closest('details').inert), true);
  await page.locator('#cancelVideoExportButton').click();
  await page.waitForFunction(() => document.getElementById('videoEditStatus').textContent.includes('Export abgebrochen'));
  assert.equal(await page.evaluate(async () => (await (await import('./capture-core.js')).ExtensionStore.list()).length), 2);
  report.checks.push('Cancelling a subsequent export leaves no partial recording and retains the original and completed copy');
  // Cut the blue part out of the middle and mute 3.0 to 3.5 seconds.
  await tool('mark'); await page.locator('#videoShapeType').selectOption('none'); await tool('text'); await page.locator('#videoCaptionText').fill('');
  await tool('trim');
  await page.locator('#videoTrimStart').fill('0'); await page.locator('#videoTrimEnd').fill('4');
  await page.locator('#videoModeCut').click(); await page.locator('#videoTrimStart').fill('1.5'); await page.locator('#videoTrimEnd').fill('2.5'); await page.locator('#videoApplyButton').click();
  await page.locator('#videoModeMute').click(); await page.locator('#videoTrimStart').fill('3'); await page.locator('#videoTrimEnd').fill('3.5'); await page.locator('#videoApplyButton').click();
  assert.equal(await page.locator('#videoNewLength').textContent(), '0:03.0');
  await startExport();
  await page.waitForFunction(() => document.getElementById('videoEditStatus').textContent === 'Bearbeitete Kopie gespeichert.', null, { timeout: 30000 });
  const cut = await page.evaluate(async () => { const { ExtensionStore } = await import('./capture-core.js'); const records = await ExtensionStore.list(); const edited = records.sort((a, b) => b.createdAt - a.createdAt)[0]; const bytes = new Uint8Array(await (await ExtensionStore.blob(edited.id)).arrayBuffer()); let string = ''; for (let offset = 0; offset < bytes.length; offset += 32768) string += String.fromCharCode(...bytes.subarray(offset, offset + 32768)); return { edited, count: records.length, output: btoa(string) }; });
  assert.equal(cut.count, 3); assert.equal(cut.edited.durationMs, 3000);
  assert.deepEqual(cut.edited.videoEdit.segments, [{ start: 0, end: 1.5 }, { start: 2.5, end: 4 }]);
  const cutPath = join(run, cut.edited.mimeType.includes('mp4') ? 'cut.mp4' : 'cut.webm'); await writeFile(cutPath, Buffer.from(cut.output, 'base64'));
  const cutDuration = Number(JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-of', 'json', cutPath], { encoding: 'utf8' })).format.duration);
  assert.ok(cutDuration > 2.9 && cutDuration < 3.1, `Middle cut leaves three seconds, got ${cutDuration}`);
  const cutDecode = spawnSync('ffmpeg', ['-v', 'error', '-i', cutPath, '-enc_time_base:v', 'demux', '-fps_mode', 'passthrough', '-f', 'null', '-'], { encoding: 'utf8' }); assert.equal(cutDecode.status, 0);
  const pixel = time => [...execFileSync('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', cutPath, '-an', '-vf', 'crop=1:1:100:60:exact=1,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-'])];
  const cutPixels = [.3, 1.2, 1.45, 1.55, 1.8, 2.4, 2.8].map(time => ({ time, rgb: pixel(time) }));
  for (const { time, rgb } of cutPixels) assert.ok(rgb[1] > 140 && rgb[2] < 170, `No blue frame from the cut part at ${time}s: ${rgb}`);
  const cutAudio = execFileSync('ffmpeg', ['-v', 'error', '-i', cutPath, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-']);
  const rmsBetween = (from, to) => { let total = 0, count = 0; for (let index = Math.floor(from * 48000) * 4; index < Math.min(cutAudio.length, Math.floor(to * 48000) * 4); index += 4) { total += cutAudio.readFloatLE(index) ** 2; count++; } return Math.sqrt(total / Math.max(1, count)); };
  const loud = rmsBetween(.2, 1.3), quiet = rmsBetween(2.1, 2.4);
  assert.ok(loud > .01, `Tone stays audible before the mute: ${loud}`); assert.ok(quiet < loud / 10, `Muted part is silent: ${quiet} vs ${loud}`);
  report.cut = { duration: cutDuration, pixels: cutPixels, loudRMS: loud, mutedRMS: quiet };
  report.checks.push('A cut in the middle removes exactly that part: three-second copy without a frame of it, and a muted part stays silent');
  // Many short kept parts: eleven 0.25 s cuts with 0.1 s kept between them must not lose time at each jump.
  await tool('trim');
  while (await page.locator('.trimmer-part-remove').count()) await page.locator('.trimmer-part-remove').first().click();
  await page.locator('#videoModeCut').click();
  for (let index = 0; index < 11; index++) { const start = .1 + index * .35; await page.locator('#videoTrimStart').fill(start.toFixed(2)); await page.locator('#videoTrimStart').dispatchEvent('change'); await page.locator('#videoTrimEnd').fill((start + .25).toFixed(2)); await page.locator('#videoTrimEnd').dispatchEvent('change'); await page.locator('#videoApplyButton').click(); }
  await startExport();
  await page.waitForFunction(() => document.getElementById('videoEditStatus').textContent === 'Bearbeitete Kopie gespeichert.', null, { timeout: 30000 });
  const many = await page.evaluate(async () => { const { ExtensionStore } = await import('./capture-core.js'); const edited = (await ExtensionStore.list()).sort((a, b) => b.createdAt - a.createdAt)[0]; const bytes = new Uint8Array(await (await ExtensionStore.blob(edited.id)).arrayBuffer()); let string = ''; for (let offset = 0; offset < bytes.length; offset += 32768) string += String.fromCharCode(...bytes.subarray(offset, offset + 32768)); return { durationMs: edited.durationMs, mimeType: edited.mimeType, output: btoa(string) }; });
  const manyPath = join(run, many.mimeType.includes('mp4') ? 'many.mp4' : 'many.webm'); await writeFile(manyPath, Buffer.from(many.output, 'base64'));
  const manyDuration = Number(JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-of', 'json', manyPath], { encoding: 'utf8' })).format.duration);
  assert.ok(Math.abs(manyDuration - many.durationMs / 1000) < .12, `Eleven cuts keep the stored length ${many.durationMs} ms, got ${manyDuration}`);
  report.many = { expected: many.durationMs / 1000, duration: manyDuration };
  report.checks.push('Eleven short cuts in a row keep the copy at its stored length');
  // Crop the right half: the copy is 320 × 180 and shows the red stripe at its right.
  await tool('trim');
  while (await page.locator('.trimmer-part-remove').count()) await page.locator('.trimmer-part-remove').first().click();
  await tool('crop');
  for (const [id, value] of [['#videoCropWidth', '320'], ['#videoCropHeight', '180'], ['#videoCropX', '320'], ['#videoCropY', '0']]) { await page.locator(id).fill(value); await page.locator(id).dispatchEvent('change'); }
  assert.equal(await page.locator('#videoCropResult').textContent(), '320 × 180 · 16:9');
  await startExport();
  await page.waitForFunction(() => document.getElementById('videoEditStatus').textContent === 'Bearbeitete Kopie gespeichert.', null, { timeout: 30000 });
  const cropped = await page.evaluate(async () => { const { ExtensionStore } = await import('./capture-core.js'); const edited = (await ExtensionStore.list()).sort((a, b) => b.createdAt - a.createdAt)[0]; const bytes = new Uint8Array(await (await ExtensionStore.blob(edited.id)).arrayBuffer()); let string = ''; for (let offset = 0; offset < bytes.length; offset += 32768) string += String.fromCharCode(...bytes.subarray(offset, offset + 32768)); return { width: edited.width, height: edited.height, crop: edited.videoEdit.crop, mimeType: edited.mimeType, output: btoa(string) }; });
  assert.deepEqual([cropped.width, cropped.height], [320, 180]); assert.deepEqual(cropped.crop, { x: 320, y: 0, width: 320, height: 180 });
  const cropPath = join(run, cropped.mimeType.includes('mp4') ? 'crop.mp4' : 'crop.webm'); await writeFile(cropPath, Buffer.from(cropped.output, 'base64'));
  const cropStream = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'json', cropPath], { encoding: 'utf8' })).streams[0];
  assert.deepEqual([cropStream.width, cropStream.height], [320, 180]);
  const cropPixel = (x, y) => [...execFileSync('ffmpeg', ['-v', 'error', '-ss', '0.5', '-i', cropPath, '-an', '-vf', `crop=1:1:${x}:${y}:exact=1,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'])];
  const left = cropPixel(20, 60), right = cropPixel(250, 60);
  assert.ok(left[1] > 140 && left[0] < 80, `Left of the crop is green: ${left}`); assert.ok(right[0] > 180 && right[1] < 80, `Right of the crop is the red stripe: ${right}`);
  report.crop = { width: cropStream.width, height: cropStream.height, left, right };
  report.checks.push('Cropping the right half exports a 320 × 180 copy that shows exactly that part');
  // Captions make real pixels, support keyboard position and remain usable on a phone.
  await tool('crop'); await page.locator('#videoCropReset').click();
  await tool('subs');
  await page.locator('#createVideoSubs').click();
  await page.getByText('2 Sprechabschnitte').waitFor();
  await page.locator('#videoSubsPreset').selectOption('karaoke');
  await page.locator('#videoSubsPosition').selectOption('free');
  await page.getByRole('button', { name: 'Untertitel verschieben', exact: true }).press('ArrowUp');
  assert.equal(await page.locator('#videoSubsY').inputValue(), '92');
  assert.equal(await page.locator('#recordedVideo').evaluate(video => video.controls), false);
  const downloadEvent = page.waitForEvent('download');
  await page.locator('#videoSubsSrt').click();
  const subtitle = await downloadEvent;
  assert.match(await readFile(await subtitle.path(), 'utf8'), /00:00:00,550 --> 00:00:01,450\s+First synthetic subtitle/);
  await page.locator('#recordedVideo').evaluate(video => { video.currentTime = .9; });
  await page.waitForFunction(() => {
    const canvas = document.getElementById('videoOverlayCanvas');
    return canvas.getContext('2d').getImageData(320, 330, 1, 1).data[3] > 0;
  });
  if (process.env.EDITOR_SCREENSHOTS) {
    await page.screenshot({ path: join(process.env.EDITOR_SCREENSHOTS, 'subtitles.png') });
    await page.setViewportSize({ width: 390, height: 880 });
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'The workspace fits a phone viewport');
    await page.screenshot({ path: join(process.env.EDITOR_SCREENSHOTS, 'mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 1024 });
  }
  await tool('audio');
  await page.locator('#videoSpeed').selectOption('2');
  await page.locator('#videoVolume').fill('50');
  await startExport();
  await page.waitForFunction(() => document.getElementById('videoEditStatus').textContent === 'Bearbeitete Kopie gespeichert.', null, { timeout: 30000 });
  const captioned = await page.evaluate(async () => {
    const { ExtensionStore } = await import('./capture-core.js');
    const item = (await ExtensionStore.list()).sort((a, b) => b.createdAt - a.createdAt)[0];
    return { duration: item.durationMs, subtitle: item.videoEdit.subtitles, volume: item.videoEdit.audio.volume };
  });
  assert.deepEqual(captioned, { duration: 2000, subtitle: { burnedIn: true }, volume: .5 });
  report.checks.push('Existing transcript generates positioned subtitle pixels and an SRT file, and a 2× export stores a two-second captioned copy');
  assert.deepEqual(report.externalRequests, []); assert.deepEqual(report.pageErrors, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = error.stack; process.exitCode = 1; }
finally { await context?.close(); await rm(run, { recursive: true, force: true }); console.log(JSON.stringify(report, null, 2)); }
