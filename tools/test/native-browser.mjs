import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

test("Desktop prepares only a capture mode and permits cancellation without starting", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    window.claims = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, args) => {
          if (cmd === "sources") return [];
          if (cmd === "browser_capture") {
            if (window.unavailable) throw Error("Install helper");
            window.claims.push(args);
          }
          if (cmd === "start" || cmd === "screenshot") window.claims.push(cmd);
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.click("#browserButton");
  for (const mode of ["tab", "visible", "fullpage"]) {
    await page.selectOption("#browserMode", mode);
    await page.click("#queueBrowser");
    await page.waitForSelector("#cancelBrowser:visible");
    assert.ok(await page.isDisabled("#browserMode"));
    await page.click("#closeBrowser");
    await page.click("#browserButton");
    await page.click("#cancelBrowser");
  }
  assert.deepEqual(
    await page.evaluate(() => window.claims),
    ["tab", null, "visible", null, "fullpage", null].map(mode => ({ mode })),
  );
  await page.evaluate(() => {
    window.unavailable = true;
  });
  await page.click("#queueBrowser");
  assert.match(await page.innerText("#browserStatus"), /Install helper/);
  assert.ok(await page.isEnabled("#browserMode"));
});
