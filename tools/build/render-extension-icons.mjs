import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// Chrome's manifest requires raster icons. Keep one editable vector source.
const directory = new URL("../../chrome-extension/icons/", import.meta.url);
const svg = await readFile(new URL("recorder.svg", directory), "utf8");
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:100vw;height:100vh}</style>${svg}`);
  for (const size of [16, 24, 32, 48, 128]) {
    await page.setViewportSize({ width: size, height: size });
    await page.screenshot({ path: fileURLToPath(new URL(`recorder-${size}.png`, directory)), omitBackground: true });
  }
} finally {
  await browser.close();
}

// Keep the website's favicon and header on the same editable icon source.
const indexUrl = new URL("../../companion/web/index.html", import.meta.url);
const index = await readFile(indexUrl, "utf8");
const iconUrl = `data:image/svg+xml,${encodeURIComponent(svg.trim())}`;
await writeFile(indexUrl, index
  .replace(/(<link\s+rel="icon"\s+href=")[^"]*("\s*\/>)/, `$1${iconUrl}$2`)
  .replace(/(<div class="app-mark" aria-hidden="true">)\s*(?:<span><\/span>|<img[^>]*>)\s*(<\/div>)/,
    `$1\n            <img src="${iconUrl}" alt="" width="38" height="38" />\n          $2`));
