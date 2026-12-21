import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

test("Feedback previews exactly what is copied or passed to the mail app", async t => {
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
    window.sent = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async text => {
          if (window.failed) throw Error();
          window.copied = text;
        },
      },
    });
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "feedback_info") {
            if (window.failed) throw Error();
            return "Desktop 1 · Test OS · arm64";
          }
          if (cmd === "feedback_draft") {
            if (window.failed) throw Error("No mail client");
            window.sent.push(data.text);
          }
          if (cmd === "sources") return [];
          return false;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.click("#settingsButton");
  await page.click("#feedbackButton");
  assert.equal(
    await page.textContent("#feedbackAddress"),
    ["feedback", "sternberg-consulting.com"].join("@"),
  );
  assert.ok(await page.isDisabled("#draftFeedback"));
  await page.fill("#feedbackText", "Hello & test");
  assert.equal(await page.inputValue("#feedbackPreview"), "Hello & test");
  await page.check("#feedbackInclude");
  const text = "Hello & test\n\nDesktop 1 · Test OS · arm64";
  assert.equal(await page.inputValue("#feedbackPreview"), text);
  await page.click("#copyFeedback");
  assert.equal(await page.evaluate(() => window.copied), text);
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  await page.click("#draftFeedback");
  assert.deepEqual(await page.evaluate(() => window.sent), [text]);
  await page.evaluate(() => (window.failed = true));
  await page.click("#copyFeedback");
  assert.match(await page.textContent("#feedbackResult"), /manually/);
  await page.click("#draftFeedback");
  assert.match(await page.textContent("#feedbackResult"), /No mail/);
  await page.click("#closeFeedback");
  await page.click("#feedbackButton");
  assert.equal(await page.inputValue("#feedbackPreview"), "");
  assert.ok(await page.isDisabled("#feedbackInclude"));
  assert.equal(await page.isChecked("#feedbackInclude"), false);
});
