import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remoteCodeReferences, stripRemoteCodeDefaults } from "../tools/build/remote-code.mjs";

const root = resolve(import.meta.dirname, "..");
const extension = join(root, "chrome-extension");

test("remote code defaults are found and replaced by empty local paths", () => {
  const source = 'w={workerPath:"https://cdn.jsdelivr.net/npm/tesseract.js@v".concat(c,"/dist/worker.min.js")};u=\'//unpkg.com/x\';';
  assert.deepEqual(remoteCodeReferences(source), ["https://cdn.jsdelivr.net/npm/tesseract.js@v", "//unpkg.com/x"]);
  const stripped = stripRemoteCodeDefaults(source);
  assert.equal(stripped, 'w={workerPath:"".concat(c,"/dist/worker.min.js")};u="";');
  assert.deepEqual(remoteCodeReferences(stripped), []);
});

test("the extension package names no remotely hosted code", async () => {
  const entries = await readdir(extension, { recursive: true, withFileTypes: true });
  const sources = entries.filter(entry => entry.isFile() && /\.(?:js|mjs|html|css|json)$/.test(entry.name));
  for (const entry of sources) {
    const file = join(entry.parentPath, entry.name);
    assert.deepEqual(remoteCodeReferences(await readFile(file, "utf8")), [], file);
  }
});

test("the OCR bundler removes exactly the three Tesseract.js CDN defaults", async () => {
  const upstream = await Promise.all(["tesseract.min.js", "worker.min.js"].map(name =>
    readFile(join(root, "node_modules/tesseract.js/dist", name), "utf8")));
  assert.equal(upstream.flatMap(remoteCodeReferences).length, 3);
  assert.deepEqual(upstream.map(stripRemoteCodeDefaults).flatMap(remoteCodeReferences), []);
});
