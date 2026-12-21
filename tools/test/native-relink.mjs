import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

test("Relink missing library details only by explicit selection in the current folder", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(6000);
  await page.route("https://studio.test/**", route =>
    route.fulfill({
      path: fileURLToPath(
        new URL(
          "../../standalone/native/ui/" + new URL(route.request().url()).pathname.slice(1),
          import.meta.url,
        ),
      ),
    }),
  );
  await page.addInitScript(() => {
    window.files = ["New.mp4", "Present.mp4"];
    window.__TAURI__ = {
      core: {
        invoke: async cmd =>
          cmd === "recordings"
            ? window.files.map(name => ({ name, size: 300, modified: 120 }))
            : cmd === "sources"
              ? []
              : false,
      },
    };
    for (const name of ["Other|Moved.mp4", "Old.mp4", "Picture.jpg", "Present.mp4"])
      localStorage.setItem(
        "ownscreen.media." + name,
        JSON.stringify({ tags: "interview", group: "December" }),
      );
  });
  await page.goto("https://studio.test/index.html");
  await page.click("#browse");
  async function choose(name = "New.mp4") {
    await page.check('[aria-label="Select ' + name + '"]');
    await page.click("#relinkFile");
  }
  await page.check('[aria-label="Select New.mp4"]');
  for (const mode of ["tagFiles", "groupFiles", "renameFile"]) {
    await page.click("#" + mode);
    assert.ok(await page.isHidden("#missingFile"));
    assert.ok((await page.locator("#fileValue").boundingBox()).width > 240);
    await page.click("#cancelFiles");
  }
  await choose();
  assert.ok(await page.isHidden("#fileValue"));
  assert.ok((await page.locator("#missingFile").boundingBox()).width > 240);
  assert.deepEqual(await page.locator("#missingFile option").allTextContents(), [
    "Old.mp4 · December · interview",
  ]);
  await page.click("#cancelFiles");
  await page.click("#clearFiles");
  await choose("Present.mp4");
  await page.click("#applyFiles");
  await page.waitForFunction(() =>
    document.querySelector("#fileMessage").textContent.includes("already"),
  );
  await choose();
  await page.evaluate(() => window.files.push("Old.mp4"));
  await page.click("#applyFiles");
  await page.waitForFunction(() =>
    document.querySelector("#fileMessage").textContent.includes("changed"),
  );
  await page.evaluate(() => window.files.pop());
  await page.click("#closeLibrary");
  await page.click("#browse");
  await choose();
  await page.click("#applyFiles");
  await page.waitForFunction(() => !localStorage.getItem("ownscreen.media.Old.mp4"));
  await page.fill("#find", "interview");
  assert.equal(await page.locator("#results button").count(), 2);
  assert.ok(await page.evaluate(() => localStorage.getItem("ownscreen.media.Other|Moved.mp4")));
  await choose();
  assert.match(await page.textContent("#fileMessage"), /No missing/);
});
