import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
const root = new URL("../../", import.meta.url);
test("desktop reminder fits, treats the invitation as text and sends only one decision", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [locale, action, joined] of [
    ["de", "record", false],
    ["fr", "join", false],
    ["es", "later", false],
    ["en", "dismiss", true],
    ["de", "already", false],
  ]) {
    const page = await browser.newPage({
      locale,
      viewport: { width: 440, height: 392 },
      colorScheme: locale === "de" ? "dark" : "light",
    });
    page.setDefaultTimeout(4000);
    await page.route("https://studio.test/*", route => {
      const name = new URL(route.request().url()).pathname.slice(1);
      const path =
        {
          "tokens.css": "chrome-extension/tokens.css",
          "recorder.svg": "chrome-extension/icons/recorder.svg",
        }[name] || "standalone/native/meetings/ui/" + name;
      return route.fulfill({ path: fileURLToPath(new URL(path, root)) });
    });
    await page.addInitScript(
      ([joined, possible]) => {
        window.actions = [];
        window.__TAURI__ = {
          core: {
            invoke: async (cmd, data) => {
              if (cmd === "meeting_details")
                return {
                  id: "test",
                  title:
                    "<b>Planning</b> 2027 • Product status and upcoming milestones for the entire department",
                  platform: "Microsoft Teams",
                  start: Date.now() / 1000 + 117,
                  end: Date.now() / 1000 + 3717,
                  detail: "Screen + microphone",
                  joined,
                  possible,
                };
              window.actions.push(data);
            },
          },
        };
      },
      [joined, action === "already"],
    );
    await page.goto("https://studio.test/meeting.html");
    await page.waitForSelector("main");
    assert.equal(await page.locator("#title b").count(), 0);
    assert.equal(await page.isVisible("#already"), action === "already");
    assert.equal(await page.locator("#join").isHidden(), joined);
    assert.equal(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          document.documentElement.scrollHeight <= innerHeight,
      ),
      true,
    );
    if (action === "dismiss") await page.keyboard.press("Escape");
    else await page.click("#" + action);
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(() => window.actions), [{ id: "test", action }]);
    await page.close();
  }
});
