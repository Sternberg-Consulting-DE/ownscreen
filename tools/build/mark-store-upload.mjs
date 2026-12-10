// Run after uploading artifacts/OwnScreen-Chrome-Web-Store.zip to the Chrome Web Store.
// The next store package then gets a higher version (tools/build/store-version.mjs).
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { uploadedRecord } from "./store-version.mjs";

const artifacts = join(resolve(dirname(fileURLToPath(import.meta.url)), "../.."), "artifacts");
const report = JSON.parse(await readFile(join(artifacts, "chrome-web-store-package.json"), "utf8").catch(() => "null"));
const record = uploadedRecord(report);
await writeFile(join(artifacts, "chrome-web-store-uploaded.json"), JSON.stringify(record, null, 2) + "\n");
console.log(`Recorded ${record.version} as uploaded to the Chrome Web Store.`);
