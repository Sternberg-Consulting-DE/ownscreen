// Verify an in-place unpacked extension update in a disposable Chromium profile.
// Never reads or changes the user's Chrome profile or recordings.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const baseline = process.argv[2];
assert.ok(baseline, "Pass the previous extension ZIP to test an actual version update");
const currentSource = join(project, "chrome-extension");
const currentManifest = JSON.parse(await readFile(join(currentSource, "manifest.json"), "utf8"));
const reportPath = resolve(process.argv[3] || join(project, "verification", `extension-update-${currentManifest.version}.json`));
const run = await mkdtemp(join(tmpdir(), "recorder-update-"));
const extension = join(run, "chrome-extension");
const profile = join(run, "profile");
const launch = () => chromium.launchPersistentContext(profile, {
  channel: "chromium", headless: true,
  args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`],
});
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const report = { time: new Date().toISOString(), status: "running", profile: "Disposable isolated Chromium profile", checks: [], userProfileChanged: false };
let context;
try {
  execFileSync("unzip", ["-q", resolve(baseline), "-d", run]);
  const previousManifest = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
  report.fromVersion = previousManifest.version;
  report.toVersion = currentManifest.version;
  assert.notEqual(previousManifest.version, currentManifest.version, "Use a previous version as the baseline");
  context = await launch();
  let worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 20000 });
  const extensionId = new URL(worker.url()).hostname;
  report.extensionId = extensionId;
  assert.equal(await worker.evaluate(() => chrome.runtime.getManifest().version), previousManifest.version);
  const videoPath = join(run, "fixture.webm");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x120:r=12", "-t", "1", "-c:v", "libvpx-vp9", "-threads", "2", videoPath]);
  const video = await readFile(videoPath);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/editor.html`);
  const saved = await page.evaluate(async bytes => {
    const { ExtensionStore } = await import(chrome.runtime.getURL("capture-core.js"));
    const record = await ExtensionStore.putBlob({ name: "Saved before extension update", kind: "video", width: 160, height: 120, durationMs: 1000 }, new Blob([new Uint8Array(bytes)], { type: "video/webm" }));
    await chrome.storage.local.set({ captureSettings: { microphone: false, controlBar: true }, updateVerification: record.id });
    return record;
  }, [...video]);
  assert.equal(saved.bytes, video.length);
  await page.close();

  // Restart the disposable browser after replacing code in the same folder.
  // Command-line-loaded unpacked extensions are reactivated by launch flags;
  // their runtime.reload() lifecycle differs from a user-installed extension.
  await context.close();
  await cp(currentSource, extension, { recursive: true, force: true });
  context = await launch();
  const reopened = await context.newPage();
  await reopened.goto(`chrome-extension://${extensionId}/editor.html`);
  const identity = await reopened.evaluate(() => ({ id: chrome.runtime.id, version: chrome.runtime.getManifest().version }));
  assert.equal(identity.id, extensionId);
  assert.equal(identity.version, currentManifest.version);
  report.checks.push("After a browser restart, the new version loaded from the same extension folder with the same extension ID");
  const after = await reopened.evaluate(async id => {
    const { ExtensionStore } = await import(chrome.runtime.getURL("capture-core.js"));
    const record = await ExtensionStore.get(id);
    const bytes = [...new Uint8Array(await (await ExtensionStore.blob(id)).arrayBuffer())];
    return { record, bytes, settings: await chrome.storage.local.get(["captureSettings", "updateVerification"]) };
  }, saved.id);
  assert.deepEqual(after.record, saved);
  assert.equal(digest(Buffer.from(after.bytes)), digest(video));
  assert.equal(after.settings.updateVerification, saved.id);
  assert.equal(after.settings.captureSettings.microphone, false);
  assert.equal(after.settings.captureSettings.controlBar, true);
  report.checks.push("Saved recording metadata, every video byte, and user settings survived the update");
  report.savedVideoBytes = video.length;
  report.savedVideoSha256 = digest(video);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = error.stack || String(error);
  process.exitCode = 1;
} finally {
  await context?.close().catch(() => {});
  await rm(run, { recursive: true, force: true });
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
