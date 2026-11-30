import { rm } from "node:fs/promises";
import { join } from "node:path";
import { bundleExtensionOCR } from "./bundle-extension-ocr.mjs";

export async function stageFirefoxVendor(stagedExtension) {
  const ocr = join(stagedExtension, "vendor/ocr");
  await Promise.all([
    rm(ocr, { recursive: true, force: true }),
    // Firefox capture has no source audio track to feed the AEC3 worklet.
    rm(join(stagedExtension, "vendor/aec3"), { recursive: true, force: true }),
    rm(join(stagedExtension, "echo-canceller-worklet.js"), { force: true }),
  ]);
  await bundleExtensionOCR(ocr, { stripCdnDefaults: false });
}
