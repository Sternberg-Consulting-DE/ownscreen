import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";

test("Usage is opt-in and shared sign-out requires fresh confirmation even across provider switches", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(4500);
  await page.addInitScript(() => {
    window.actions = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "assistant_status")
            return data.provider === "codex" ? "ChatGPT" : "Claude.ai";
          if (cmd === "local_only") return !!data?.enabled;
          if (cmd === "codex_usage" || cmd === "assistant_logout") {
            window.actions.push({ cmd, data });
            if (window.fail) throw Error("Unavailable");
            return {
              allowed: false,
              windows: [
                { used: 82, minutes: 300, reset: 1800000000 },
                { used: 20, minutes: 10080, reset: null },
              ],
            };
          }
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() => window.openNotes("fixture.mp4"));
  await page.fill("#transcript", "Keep these notes local");
  await page.selectOption("#provider", "codex");
  assert.deepEqual(await page.evaluate(() => window.actions), []);
  await page.click("#checkUsage");
  assert.match(
    await page.innerText("#planUsage"),
    /unavailable.*5 h · 82% used · resets.*7 d · 20% used/s,
  );
  assert.deepEqual(await page.evaluate(() => window.actions), [
    { cmd: "codex_usage", data: undefined },
  ]);
  await page.evaluate(() => (window.fail = true));
  await page.click("#checkUsage");
  assert.equal(await page.innerText("#planUsage"), "");
  await page.click("#logoutPlan");
  assert.match(await page.innerText("#logoutWarning"), /other apps/);
  await page.click("#keepPlan");
  await page.click("#logoutPlan");
  await page.selectOption("#provider", "claude");
  assert.ok(await page.isHidden("#logoutConfirm"));
  assert.ok(await page.isHidden("#checkUsage"));
  assert.match(await page.innerText("#planHint"), /\/usage/);
  assert.equal(await page.evaluate(() => window.actions.length), 2);
  await page.click("#logoutPlan");
  await page.click("#confirmLogout");
  assert.match(await page.innerText("#notesState"), /Unavailable/);
  assert.ok(await page.isDisabled("#summarize"));
  await page.evaluate(() => (window.fail = false));
  await page.click("#retryPlan");
  assert.ok(await page.isEnabled("#summarize"));
  await page.click("#logoutPlan");
  await page.click("#confirmLogout");
  assert.match(await page.innerText("#notesState"), /Signed out of Claude Code/);
  assert.equal(await page.inputValue("#transcript"), "Keep these notes local");
  assert.deepEqual(await page.evaluate(() => window.actions.at(-1)), {
    cmd: "assistant_logout",
    data: { provider: "claude", confirmed: true },
  });
  await page.check("#localOnly");
  assert.ok(await page.isHidden("#planPanel"));
});
