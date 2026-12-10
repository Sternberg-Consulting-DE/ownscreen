import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { CLOUD_CLIENT_IDS } from "../../chrome-extension/app-config.js";
import { remoteCodeReferences } from "./remote-code.mjs";
import { appConfig, companionOrigin as checkedOrigin, withCompanion } from "./companion-build.mjs";
import { storeVersion, versionName } from "./store-version.mjs";
import { firefoxManifest } from "./firefox-manifest.mjs";
import { stageFirefoxVendor } from "./firefox-vendor.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const extension = join(project, "chrome-extension");
let manifest = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
const storeRelease = process.argv.includes("--store");
const storePreview = process.argv.includes("--store-preview");
assert.ok(!(storeRelease && storePreview), "Choose either --store or --store-preview");
// Firefox gets the same files for addons.mozilla.org, for now without online
// storage: its sign-in needs app registrations for Firefox's redirect address.
const firefox = process.argv.includes("--firefox");
assert.ok(!(firefox && (storeRelease || storePreview)), "Choose either --firefox or a Chrome store build");
const storeBuild = storeRelease || storePreview || firefox;
// A store package after an upload needs a higher version; see tools/build/store-version.mjs.
const uploadedFile = join(project, "artifacts", "chrome-web-store-uploaded.json");
const uploaded = storeRelease ? JSON.parse(await readFile(uploadedFile, "utf8").catch(() => "{}")).version : undefined;
const nextVersion = storeVersion(manifest.version, uploaded);
if (nextVersion.bumped) {
  manifest.version = nextVersion.version;
  manifest.version_name = versionName(manifest.version_name, nextVersion.version);
}
const cloudClientIds = firefox ? { onedrive: "", gdrive: "" } : {
  onedrive: (process.env.CAPTURE_DESK_ONEDRIVE_CLIENT_ID ?? CLOUD_CLIENT_IDS.onedrive ?? "").trim(),
  gdrive: CLOUD_CLIENT_IDS.gdrive || "",
};
const googleClientId = firefox ? "" : (process.env.CAPTURE_DESK_GDRIVE_CLIENT_ID ?? manifest.oauth2?.client_id ?? "").trim();
if (cloudClientIds.onedrive) {
  assert.match(cloudClientIds.onedrive, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i,
    "Expected a Microsoft Entra application (client) ID");
}
if (googleClientId) {
  assert.match(googleClientId, /^\d+-[\w-]+\.apps\.googleusercontent\.com$/,
    "Expected a Google OAuth client ID registered as a Chrome Extension");
  manifest.oauth2 = { client_id: googleClientId, scopes: ["https://www.googleapis.com/auth/drive.file"] };
} else {
  delete manifest.oauth2;
}
if (storeRelease) {
  const missing = [!cloudClientIds.onedrive && "CAPTURE_DESK_ONEDRIVE_CLIENT_ID", !googleClientId && "CAPTURE_DESK_GDRIVE_CLIENT_ID"].filter(Boolean);
  assert.ok(!missing.length, `The OwnScreen store release requires ${missing.join(" and ")}. Use --store-preview for local QA.`);
}
let companionOrigin = "";
if (process.env.CAPTURE_DESK_APP_ORIGIN) {
  assert.ok(!storeBuild, "The public store package does not include a deployment-specific companion");
  companionOrigin = checkedOrigin(process.env.CAPTURE_DESK_APP_ORIGIN);
  manifest = withCompanion(manifest, companionOrigin);
}
const storeKey = manifest.key;
// The key only pins the store ID for unpacked development builds; the store rejects it.
if (storeBuild) delete manifest.key;
if (firefox) manifest = firefoxManifest(manifest);
const firefoxDescriptions = {
  de: "Nimm deinen Bildschirm oder ein Fenster auf, bearbeite Screenshots und speichere deine Dateien lokal. Kein OwnScreen-Konto erforderlich.",
  en: "Record your screen or a window, capture and edit screenshots, and save your files locally. No OwnScreen account required.",
  en_GB: "Record your screen or a window, capture and edit screenshots, and save your files locally. No OwnScreen account required.",
  es: "Graba tu pantalla o una ventana, captura y edita pantallas y guarda los archivos localmente. No necesitas una cuenta de OwnScreen.",
  fr: "Enregistrez votre écran ou une fenêtre, modifiez vos captures et sauvegardez vos fichiers localement. Aucun compte OwnScreen requis.",
};
assert.equal(manifest.manifest_version, 3);
assert.ok(manifest.name && manifest.version);
const required = [
  manifest.background?.service_worker, ...(manifest.background?.scripts || []),
  manifest.action?.default_popup,
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
  "controls.html", "controls-view.html", "controls.js", "controls.css", "select.css",
  "floatingbar.html", "floatingbar.js", "floatingbar.css", "bar-host.js", "page-bar.js",
  "audio-warning.html", "audio-warning.js", "audio-warning.css", "audio-only-info.html", "audio-only-info.js", "meeting-probe.js", "meeting-prompt.js",
  "recording-countdown.js", "recording-links.js",
  "background-cloud.js", "background-screenshots.js", "background-retention.js",
  "editor.html", "editor.js", "editor.css", "editor-ocr.js", "video-editor.js", "video-fast-export.js",
  "options.html", "options.js", "options.css", "preferences.js", "theme.js", "recording-overlay.js", "recording-folder.js", "error-log.js", "bug-report.css",
  "feedback.html", "feedback-page.js", "feedback.css", "feedback.js", "setup-page.css",
  "vendor/ocr/tesseract.min.js", "vendor/ocr/worker.min.js", "vendor/ocr/eng.traineddata.gz", "vendor/ocr/deu.traineddata.gz", "vendor/ocr/fra.traineddata.gz", "vendor/ocr/spa.traineddata.gz",
  ...["lstm", "simd-lstm", "relaxedsimd-lstm"].map(variant => `vendor/ocr/tesseract-core-${variant}.wasm.js`),
  ...(!firefox ? ["echo-canceller-worklet.js", "vendor/aec3/webrtcaec3.mjs", "vendor/aec3/webrtcaec3.wasm",
    "vendor/aec3/LICENSE.txt", "vendor/aec3/LICENSE-Apache-2.0.txt"] : []),
  "offscreen.html", "offscreen.js", "playback-file.js", "capture-core.js", "bridge.js",
  "app-config.js", "confirm-button.js", "recording-thumbnail.js", "recording-library.js", "recording-collections.js", "names.js", "recording-tags.js", "library-query.js", "library-filter.js", "library-popover.js", "library-cleanup.js", "library-share-collection.js", "library-tags.js", "cloud-storage.js",
  "library.html", "library.js", "library.css", "app-bar.js",
  "cloud-share.js", "cloud-share.css", "share-contacts.js",
  "assist-panel.js", "assist-panel.css", "ai-providers.js", "ai-settings.js", "ai-helper.js", "ai-models.js", "ai-setup.js",
  "audio-windows.js", "vendor/mediabunny/mediabunny.min.mjs", "vendor/mediabunny/LICENSE", "vendor/mediabunny/README.txt", "ai-transcribe.js", "transcript-core.js", "transcriber.js", "transcript-settings.js", "transcript-panel.js", "whisper-worker.js", "i18n-transcript.js", "ai-access.js", "speaker-tracks.js",
  "vendor/whisper/transformers.min.js", "vendor/whisper/ort-wasm-simd-threaded.asyncify.mjs", "vendor/whisper/ort-wasm-simd-threaded.asyncify.wasm",
  "vendor/whisper/LICENSE-transformers.txt", "vendor/whisper/LICENSE-onnxruntime.txt", "vendor/whisper/README.txt", "i18n.js", "i18n-capture.js", "i18n-editing.js",
  ...(manifest.content_scripts || []).flatMap((entry) => entry.js || []),
].filter(Boolean);
for (const icons of [manifest.icons, manifest.action?.default_icon]) {
  assert.ok(icons && icons[16] && icons[32], "Declare extension and toolbar icons at 16 and 32 pixels");
  for (const [size, relative] of Object.entries(icons)) {
    const png = await readFile(join(extension, relative));
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `Icon must be PNG: ${relative}`);
    assert.equal(png.readUInt32BE(16), Number(size), `Wrong icon width: ${relative}`);
    assert.equal(png.readUInt32BE(20), Number(size), `Wrong icon height: ${relative}`);
  }
}
async function listFiles(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const name = join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(join(directory, entry.name), name));
    else if (entry.isFile()) files.push(name);
    else throw new Error(`Unsupported extension entry: ${name}`);
  }
  return files.sort();
}
const outputDirectory = join(project, "artifacts");
await mkdir(outputDirectory, { recursive: true });
const output = join(outputDirectory, firefox ? "OwnScreen-Firefox.zip" : storePreview ? "OwnScreen-Chrome-Web-Store-Preview.zip" :
  storeRelease ? "OwnScreen-Chrome-Web-Store.zip" : "ScreenRecorder-Chrome.zip");
const temporary = join(outputDirectory, `extension-${Date.now()}.zip`);
// Unpacked without the key, a Chrome store ZIP gets an ID from its folder, and Microsoft
// and Google then refuse the sign-in. The test ZIP is the same package with the key, for local checks.
const testOutput = !firefox && storeBuild && storeKey ? output.replace(/\.zip$/, "-Test.zip") : "";
const testTemporary = `${temporary}.test`;
const staging = await mkdtemp(join(tmpdir(), "capture-desk-build-"));
let packagedFileCount;
try {
  const stagedExtension = join(staging, "chrome-extension");
  await cp(extension, stagedExtension, { recursive: true });
  await writeFile(join(stagedExtension, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  await writeFile(join(stagedExtension, "app-config.js"), appConfig(companionOrigin, cloudClientIds));
  if (firefox) {
    await stageFirefoxVendor(stagedExtension);
    for (const [locale, message] of Object.entries(firefoxDescriptions)) {
      const path = join(stagedExtension, "_locales", locale, "messages.json");
      const strings = JSON.parse(await readFile(path, "utf8"));
      strings.description = { message };
      await writeFile(path, JSON.stringify(strings, null, 2) + "\n");
    }
  }
  for (const relative of required) {
    assert.ok(!relative.includes("..") && !relative.startsWith("/"));
    assert.ok((await stat(join(stagedExtension, relative))).isFile(), `Missing extension file: ${relative}`);
  }
  const stagedFiles = await listFiles(stagedExtension);
  // Check the exact bytes that go into the ZIP.
  for (const file of stagedFiles.filter(file => /\.(?:js|mjs|html|css|json)$/.test(file))) {
    const path = join(stagedExtension, file);
    if (/\.m?js$/.test(file)) execFileSync(process.execPath, ["--check", path], { stdio: "pipe" });
    // Firefox uses the original Tesseract files for AMO checksum verification.
    // editor-ocr.js supplies local paths for the worker, core, and language data.
    if (firefox && file.startsWith("vendor/ocr/")) continue;
    assert.deepEqual(remoteCodeReferences(await readFile(path, "utf8")), [],
      `Manifest V3 forbids remotely hosted code: ${file}. Run npm run ocr:extension for OCR files.`);
  }
  const paths = storeBuild ? stagedFiles : stagedFiles.map(file => join("chrome-extension", file));
  execFileSync("zip", ["-q", "-X", temporary, ...paths], { cwd: storeBuild ? stagedExtension : staging, stdio: "pipe" });
  const contents = execFileSync("unzip", ["-Z1", temporary], { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(contents, paths);
  execFileSync("unzip", ["-tqq", temporary], { stdio: "pipe" });
  await rename(temporary, output);
  packagedFileCount = paths.length;
  if (testOutput) {
    await writeFile(join(stagedExtension, "manifest.json"), JSON.stringify({ ...manifest, key: storeKey }, null, 2) + "\n");
    execFileSync("zip", ["-q", "-X", testTemporary, ...paths], { cwd: stagedExtension, stdio: "pipe" });
    await rename(testTemporary, testOutput);
  }
} finally {
  await rm(staging, { recursive: true, force: true });
  await rm(temporary, { force: true });
  await rm(testTemporary, { force: true });
}
if (nextVersion.bumped) {
  const manifestFile = join(extension, "manifest.json");
  const source = await readFile(manifestFile, "utf8");
  const updated = source.replace(/("version"\s*:\s*")[^"]*(")/, `$1${manifest.version}$2`)
    .replace(/("version_name"\s*:\s*")[^"]*(")/, `$1${manifest.version_name}$2`);
  assert.notEqual(updated, source, "Could not update the version in manifest.json");
  await writeFile(manifestFile, updated);
  console.error(`Version ${uploaded} is already in the Chrome Web Store, so manifest.json now says ${nextVersion.version}. Commit it with this package.`);
}
const bytes = await readFile(output);
const report = {
  name: manifest.name,
  version: manifest.version,
  ...(firefox ? { minimumFirefoxVersion: manifest.browser_specific_settings.gecko.strict_min_version }
    : { minimumChromeVersion: manifest.minimum_chrome_version }),
  files: packagedFileCount,
  bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  cloudProviders: { onedrive: Boolean(cloudClientIds.onedrive), gdrive: Boolean(googleClientId) },
};
const reportName = firefox ? "firefox-package.json" : storePreview ? "chrome-web-store-preview.json" : storeRelease ? "chrome-web-store-package.json" : "extension-package.json";
await writeFile(join(outputDirectory, reportName), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ path: output, ...(testOutput && { testPath: testOutput }), ...report }, null, 2));
