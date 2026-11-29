import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const nonce = "a".repeat(64), extensionId = "a".repeat(32);
const png = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=16x16", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"]);
// A real 16×16 Chrome canvas export; no optional FFmpeg WebP encoder needed.
const webp = Buffer.from("UklGRv4BAABXRUJQVlA4WAoAAAAgAAAADwAADwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDhMDwAAAC8PwAMABxD9j/4HIqL/AQA=", "base64");
const webm = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x120:r=24", "-t", "1", "-c:v", "libvpx-vp9", "-threads", "2", "-f", "webm", "pipe:1"]);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function installBridge(page, { bytes = png, kind = "image", mimeType, malformed = false, invalidSignature = false } = {}) {
  const fixture = { data: bytes.toString("base64"), kind, mimeType: mimeType || (kind === "image" ? "image/png" : "video/webm"), malformed, invalidSignature, extensionId };
  await page.addInitScript((fixture) => {
    window.__extensionRequests = [];
    const data = Uint8Array.from(atob(fixture.data), (character) => character.charCodeAt(0));
    window.addEventListener("message", (event) => {
      const request = event.data;
      if (event.source !== window || request?.source !== "sternberg-recorder-app") return;
      window.__extensionRequests.push({ type: request.type, offset: request.offset, length: request.length });
      let response = { ok: true };
      if (request.type === "IMPORT_METADATA") response = { ok: true,
        recording: { id: "fixture-extension-media", name: fixture.kind === "image" ? "Extension screenshot" : "Extension recording", kind: fixture.kind,
          mimeType: fixture.mimeType, bytes: data.length,
          width: fixture.kind === "image" ? 16 : 160, height: fixture.kind === "image" ? 16 : 120, durationMs: fixture.kind === "image" ? undefined : 1000 }, chunkSize: 32 };
      if (request.type === "IMPORT_CHUNK") {
        const bytes = data.slice(request.offset, request.offset + request.length);
        if (fixture.invalidSignature && request.offset === 0) bytes[0] = 0;
        response = { ok: true, data: btoa(String.fromCharCode(...bytes)), offset: request.offset,
          nextOffset: request.offset + bytes.length + (fixture.malformed && request.offset > 0 ? 1 : 0),
          done: request.offset + bytes.length === data.length };
      }
      window.postMessage({ ...response, source: "sternberg-recorder-extension", requestId: request.requestId, extensionId: fixture.extensionId }, window.location.origin);
    });
  }, fixture);
}

test.beforeEach(async ({ page }) => {
  const recordings = await page.request.get("/api/recordings").then((response) => response.json());
  for (const recording of recordings.recordings || []) await page.request.delete(`/api/recordings/${recording.filename}`);
});

test("an extension screenshot automatically saves privately in the shared library", async ({ page }) => {
  await installBridge(page);
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "success");
  await expect(page.locator("#recordedImage")).toBeVisible();
  await expect(page.locator("#recordedVideo")).toBeHidden();
  await expect(page.locator("#transcribeButton")).toBeHidden();
  await expect(page.locator("#uploadButton")).toBeDisabled();
  await expect(page.locator("#resultShareButton")).toBeEnabled();
  const stored = await page.evaluate(async () => {
    const manifest = await RecordingStore.get(state.recoveryId), blob = await RecordingStore.blob(state.recoveryId);
    return { manifest, bytes: [...new Uint8Array(await blob.arrayBuffer())], mediaType: state.lastMediaType, saved: state.lastRecording,
      requests: window.__extensionRequests, search: location.search };
  });
  expect(stored.manifest.status).toBe("uploaded"); expect(stored.manifest.importComplete).toBe(true);
  expect(stored.manifest.extensionId).toBe(extensionId);
  expect(stored.manifest.durationMs).toBe(0);
  expect(stored.manifest.bytes).toBe(png.length); expect(hash(Buffer.from(stored.bytes))).toBe(hash(png));
  expect(stored.mediaType).toBe("image"); expect(stored.saved.visibility).toBe("private"); expect(stored.search).toBe("");
  expect(stored.requests.filter((request) => request.type === "IMPORT_DONE")).toHaveLength(1);
  await expect(page.locator("#uploadStatus")).toContainText("Saved privately");
  expect(await page.evaluate(() => state.lastRecording.visibility)).toBe("private");
  await expect(page.locator("#shareBox")).toBeHidden();
  const filename = await page.evaluate(() => state.lastRecording.filename);
  const saved = await page.request.get(`/api/recordings/${filename}/media`);
  expect(hash(await saved.body())).toBe(hash(png));
  await page.reload();
  await expect(page.locator("#recoveryNotice")).toBeHidden();
});

test("a WebP extension screenshot keeps its original bytes and MIME type in cloud storage", async ({ page }) => {
  await installBridge(page, { bytes: webp, mimeType: "image/webp" });
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "success");
  await expect(page.locator("#recordedImage")).toBeVisible();
  await expect(page.locator("#recordedVideo")).toBeHidden();
  const stored = await page.evaluate(async () => ({
    manifest: await RecordingStore.get(state.recoveryId),
    type: (await RecordingStore.blob(state.recoveryId)).type,
    saved: state.lastRecording,
  }));
  expect(stored.manifest).toMatchObject({ extension: "webp", mimeType: "image/webp", mediaType: "image", importComplete: true, status: "uploaded" });
  expect(stored.type).toBe("image/webp");
  expect(stored.saved.filename).toMatch(/\.webp$/);
  expect(stored.saved.visibility).toBe("private");
  const media = await page.request.get(`/api/recordings/${stored.saved.filename}/media`);
  expect(media.headers()["content-type"]).toBe("image/webp");
  expect(hash(await media.body())).toBe(hash(webp));
  const library = (await page.request.get("/api/recordings").then(response => response.json())).recordings;
  expect(library).toHaveLength(1);
  expect(library[0].filename).toBe(stored.saved.filename);
});

test("WebP imports reject a RIFF body without the WEBP marker before upload", async ({ page }) => {
  const wave = Buffer.from(webp); wave.write("WAVE", 8, "ascii");
  await installBridge(page, { bytes: wave, mimeType: "image/webp" });
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "error");
  await expect(page.locator("#extensionImportStatus")).toContainText("does not match its media type");
  expect(await page.evaluate(() => window.__extensionRequests.some(request => request.type === "IMPORT_DONE"))).toBe(false);
  expect((await page.request.get("/api/recordings").then(response => response.json())).recordings).toEqual([]);
});

test("an extension video automatically saves to the same private library opened from Chrome", async ({ page }) => {
  await installBridge(page, { bytes: webm, kind: "video" });
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "success");
  await expect(page.locator("#recordedVideo")).toBeVisible();
  await expect(page.locator("#recordedImage")).toBeHidden();
  await expect(page.locator("#recordedVideo")).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => page.locator("#recordedVideo").evaluate(video => Number.isFinite(video.duration) && video.duration > 0)).toBe(true);
  const stored = await page.evaluate(async () => ({
    bytes: [...new Uint8Array(await (await RecordingStore.blob(state.recoveryId)).arrayBuffer())],
    mediaType: state.lastMediaType, saved: state.lastRecording,
  }));
  expect(hash(Buffer.from(stored.bytes))).toBe(hash(webm)); expect(stored.mediaType).toBe("video"); expect(stored.saved.visibility).toBe("private");
  const library = (await page.request.get("/api/recordings").then((response) => response.json())).recordings;
  expect(library).toHaveLength(1);
  expect(library[0].filename).toBe(stored.saved.filename);
  const saved = await page.request.get(`/api/recordings/${stored.saved.filename}/media`);
  expect(saved.ok()).toBe(true);
  expect((await saved.body()).length).toBeGreaterThan(0);
  await page.goto("/?view=recordings");
  await expect(page.locator("#recordingsDialog")).toBeVisible();
  await expect(page.locator("#recordingsList")).toContainText("Extension recording");
});

test("failed automatic saving keeps a complete backup and Save Online retries it", async ({ page }) => {
  await installBridge(page, { bytes: webm, kind: "video" });
  await page.route("**/api/uploads", route => route.fulfill({ status: 507, contentType: "application/json", body: JSON.stringify({ error: "Storage temporarily unavailable" }) }));
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "error", { timeout: 20000 });
  await expect(page.locator("#extensionImportStatus")).toContainText("Save Online");
  await expect(page.locator("#recordedVideo")).toBeVisible();
  const manifest = await page.evaluate(() => RecordingStore.get(state.recoveryId));
  expect(manifest.status).toBe("finished");
  expect(manifest.importComplete).toBe(true);
  expect(manifest.bytes).toBe(webm.length);
  expect((await page.request.get("/api/recordings").then(response => response.json())).recordings).toEqual([]);
  await page.unroute("**/api/uploads");
  await page.locator("#uploadButton").click();
  await expect(page.locator("#uploadStatus")).toContainText("Saved privately");
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "success");
  await expect(page.locator("#extensionImportStatus")).not.toContainText("failed");
  expect((await page.request.get("/api/recordings").then(response => response.json())).recordings).toHaveLength(1);
});

test("opening an already saved extension recording reuses its backup and server upload", async ({ page }) => {
  await installBridge(page);
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "success");
  const original = await page.evaluate(async () => ({
    manifest: await RecordingStore.get(state.recoveryId), filename: state.lastRecording.filename,
  }));
  const newUploads = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/uploads") newUploads.push(request.url());
  });
  await page.goto(`/?extensionImport=${"b".repeat(64)}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "success");
  const reopened = await page.evaluate(async () => ({
    manifest: await RecordingStore.get(state.recoveryId), filename: state.lastRecording.filename,
    requests: window.__extensionRequests,
  }));
  expect(reopened.manifest.id).toBe(original.manifest.id);
  expect(reopened.manifest.uploadId).toBe(original.manifest.uploadId);
  expect(reopened.filename).toBe(original.filename);
  expect(reopened.requests.some(request => request.type === "IMPORT_CHUNK")).toBe(false);
  expect(newUploads).toEqual([]);
  expect((await page.request.get("/api/recordings").then(response => response.json())).recordings).toHaveLength(1);
});

test("reopening a complete import after online failure resumes the same upload", async ({ page }) => {
  await installBridge(page);
  await page.route("**/api/uploads/*/complete", route => route.fulfill({ status: 409, json: { error: "Please retry saving" } }));
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "error");
  const original = await page.evaluate(() => RecordingStore.get(state.recoveryId));
  expect(original.importComplete).toBe(true);
  expect(original.uploadId).toBeTruthy();
  await page.unroute("**/api/uploads/*/complete");
  await page.goto(`/?extensionImport=${"b".repeat(64)}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "success");
  const resumed = await page.evaluate(async () => ({ manifest: await RecordingStore.get(state.recoveryId), requests: window.__extensionRequests }));
  expect(resumed.manifest.id).toBe(original.id);
  expect(resumed.manifest.uploadId).toBe(original.uploadId);
  expect(resumed.requests.some(request => request.type === "IMPORT_CHUNK")).toBe(false);
  expect((await page.request.get("/api/recordings").then(response => response.json())).recordings).toHaveLength(1);
});

test("incomplete imports and backups from another owner or extension are never reused", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  const unsuitableIds = await page.evaluate(async ({ bytes, extensionId }) => {
    const ids = [];
    const metadata = { owner: "local@localhost", name: "Extension screenshot", mimeType: "image/png", extension: "png", mediaType: "image",
      width: 16, height: 16, durationMs: 0, source: "chrome-extension", extensionId,
      extensionRecordingId: "fixture-extension-media", expectedBytes: bytes.length, importComplete: true };
    for (const mismatch of [{ importComplete: false }, { owner: "another@example.com" }, { extensionId: "b".repeat(32) }, { source: "website" }, { extensionId: undefined }]) {
      const manifest = await RecordingStore.begin({ ...metadata, ...mismatch });
      await RecordingStore.append(manifest.id, new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
      await RecordingStore.update(manifest.id, { status: "finished" });
      ids.push(manifest.id);
    }
    return ids;
  }, { bytes: [...png], extensionId });
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "success");
  const imported = await page.evaluate(() => ({ id: state.recoveryId, requests: window.__extensionRequests }));
  expect(unsuitableIds).not.toContain(imported.id);
  expect(imported.requests.some(request => request.type === "IMPORT_CHUNK")).toBe(true);
  expect((await page.request.get("/api/recordings").then(response => response.json())).recordings).toHaveLength(1);
});

test("a malformed later chunk leaves a recoverable browser backup and the extension original", async ({ page }) => {
  const posts = [];
  page.on("request", (request) => { if (request.method() === "POST") posts.push(request.url()); });
  await installBridge(page, { malformed: true });
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "error");
  await expect(page.locator("#extensionImportStatus")).toContainText("Your original is still saved in the Chrome extension");
  await expect(page.locator("#resultPanel")).toBeHidden();
  const backups = await page.evaluate(() => RecordingStore.list("local@localhost", { recoverableOnly: true }));
  expect(backups).toHaveLength(1); expect(backups[0].bytes).toBe(32);
  expect(backups[0].expectedBytes).toBe(png.length); expect(backups[0].status).toBe("interrupted");
  expect(await page.evaluate(() => window.__extensionRequests.some((request) => request.type === "IMPORT_DONE"))).toBe(false);
  expect(posts).toEqual([]);
});

test("an invalid file signature is rejected without uploading or consuming the import grant", async ({ page }) => {
  await installBridge(page, { invalidSignature: true });
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}`);
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "error");
  await expect(page.locator("#extensionImportStatus")).toContainText("does not match its media type");
  expect(await page.evaluate(() => state.lastBlob)).toBeNull();
  expect(await page.evaluate(() => window.__extensionRequests.some((request) => request.type === "IMPORT_DONE"))).toBe(false);
  expect((await page.request.get("/api/recordings").then((response) => response.json())).recordings).toEqual([]);
});
