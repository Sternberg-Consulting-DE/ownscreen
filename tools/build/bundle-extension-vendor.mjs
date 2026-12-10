// Build all generated extension vendor bundles (OCR, AEC3, Whisper, Mediabunny)
// from pinned devDependencies in node_modules.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const ifAvailable = process.argv.includes("--if-available");

const requiredPackages = [
  "node_modules/tesseract.js/package.json",
  "node_modules/@ennuicastr/webrtcaec3.js/package.json",
  "node_modules/@huggingface/transformers/package.json",
  "node_modules/mediabunny/package.json",
];

if (ifAvailable && requiredPackages.some(pkg => !existsSync(join(root, pkg)))) {
  process.exit(0);
}

for (const script of [
  "bundle-extension-ocr.mjs",
  "bundle-extension-aec.mjs",
  "bundle-extension-whisper.mjs",
]) {
  execFileSync(process.execPath, [join(here, script)], { cwd: root, stdio: "inherit" });
}

const mediabunnyPkg = join(root, "node_modules/mediabunny");
const { version } = JSON.parse(await readFile(join(mediabunnyPkg, "package.json"), "utf8"));
const mediabunnyDest = join(root, "chrome-extension/vendor/mediabunny");
await mkdir(mediabunnyDest, { recursive: true });
await copyFile(join(mediabunnyPkg, "dist/bundles/mediabunny.min.mjs"), join(mediabunnyDest, "mediabunny.min.mjs"));
await copyFile(join(mediabunnyPkg, "LICENSE"), join(mediabunnyDest, "LICENSE"));
await writeFile(
  join(mediabunnyDest, "README.txt"),
  `Mediabunny ${version}, licensed under MPL 2.0 (see LICENSE).\n` +
    `The bundled module is the unmodified dist/bundles/mediabunny.min.mjs\n` +
    `from the pinned npm package. The same package includes the TypeScript\n` +
    `source under src/ and is available at:\n` +
    `https://registry.npmjs.org/mediabunny/-/mediabunny-${version}.tgz\n`,
);
