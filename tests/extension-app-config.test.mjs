import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { appConfig } from "../tools/build/companion-build.mjs";
import * as source from "../chrome-extension/app-config.js";

const extension = new URL("../chrome-extension/", import.meta.url);

// Load a generated app-config.js the way the packaged extension does.
async function loadGenerated(text) {
  const folder = await mkdtemp(join(tmpdir(), "ownscreen-app-config-"));
  try {
    const file = join(folder, "app-config.js");
    await writeFile(file, text);
    return await import(pathToFileURL(file).href);
  } finally { await rm(folder, { recursive: true, force: true }); }
}
async function namesImportedFromAppConfig() {
  const names = new Set();
  for (const entry of await readdir(extension, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.m?js$/.test(entry.name)) continue;
    const code = await readFile(join(entry.parentPath, entry.name), "utf8");
    for (const [, list] of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']\.\/app-config\.js["']/g))
      for (const name of list.split(",").map(part => part.trim().split(/\s+as\s+/)[0]).filter(Boolean)) names.add(name);
  }
  return names;
}

test("a packaged app-config.js keeps every export of the source and changes only the build settings", async () => {
  const generated = await loadGenerated(appConfig("https://companion.example", { onedrive: "ms", gdrive: "g" }));
  assert.deepEqual(Object.keys(generated).sort(), Object.keys(source).sort());
  assert.equal(generated.APP_ORIGIN, "https://companion.example");
  assert.deepEqual(generated.CLOUD_CLIENT_IDS, { onedrive: "ms", gdrive: "g" });
  for (const name of Object.keys(source).filter(name => !["APP_ORIGIN", "CLOUD_CLIENT_IDS"].includes(name)))
    assert.deepEqual(generated[name], source[name], name);
});

test("everything the extension imports from app-config.js exists in a packaged build", async () => {
  const generated = await loadGenerated(appConfig("", source.CLOUD_CLIENT_IDS));
  const imported = await namesImportedFromAppConfig();
  assert.ok(imported.has("GOOGLE_FOLDER_PICKER_URL"), "the scan finds the cloud storage import");
  for (const name of imported) assert.ok(Object.hasOwn(generated, name), `packaged app-config.js lacks ${name}`);
});

test("the packager writes app-config.js with the shared generator", async () => {
  const code = await readFile(new URL("../tools/build/package-extension.mjs", import.meta.url), "utf8");
  assert.match(code, /import \{[^}]*\bappConfig\b[^}]*\} from "\.\/companion-build\.mjs"/);
  assert.doesNotMatch(code, /export const APP_ORIGIN/);
});

test("a store build also writes a test ZIP that keeps the key, so an unpacked copy signs in with the store ID", async () => {
  const code = await readFile(new URL("../tools/build/package-extension.mjs", import.meta.url), "utf8");
  assert.match(code, /const storeKey = manifest\.key;\s*\n[^\n]*\nif \(storeBuild\) delete manifest\.key;/);
  assert.match(code, /const testOutput = [^\n]*-Test\.zip/);
  assert.match(code, /JSON\.stringify\(\{ \.\.\.manifest, key: storeKey \}/);
  assert.doesNotMatch(code, /firefox[^\n]*testOutput = /);
});
