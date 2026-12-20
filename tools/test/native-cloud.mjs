import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
test("Cloud upload requires account and explicit action and retries only on request", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    window.uploads = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "cloud_accounts")
            return [
              { name: "Work", type: "onedrive" },
              { name: "Private", type: "drive" },
            ];
          if (cmd === "upload_recording") {
            window.uploads.push(data);
            if (window.uploads.length === 1) throw Error("Offline");
          }
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() => window.openCloud("fixture.mp4"));
  assert.equal(await page.isDisabled("#sendFile"), true);
  await page.selectOption("#destination", "1");
  await page.fill("#uploadFolder", "My recordings");
  assert.equal(await page.evaluate(() => window.uploads.length), 0);
  await page.click("#sendFile");
  assert.match(await page.innerText("#uploadState"), /Offline/);
  await page.click("#sendFile");
  assert.equal(await page.isDisabled("#sendFile"), true);
  assert.deepEqual(await page.evaluate(() => window.uploads[1]), {
    remote: { name: "Private", type: "drive" },
    folder: "My recordings",
    name: "fixture.mp4",
  });
  await page.click("#closeCloud");
});
