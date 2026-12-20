import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

test("Transcript review is local, each provider requires an explicit send and notes clear on close", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "sources") return [];
          if (cmd === "local_transcript") return "Meet on Monday.";
          if (cmd === "assistant_status")
            return data.provider === "codex" ? "ChatGPT" : "Claude.ai";
          if (cmd === "summarize") return "Test summary";
          if (cmd === "save_notes") return "Notes-test.txt";
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  for (const provider of ["codex", "claude"]) {
    await page.evaluate(() => {
      window.calls = [];
      window.openNotes("fixture.mp4");
    });
    assert.equal(await page.inputValue("#transcript"), "");
    await page.click("#transcribe");
    assert.equal(await page.inputValue("#transcript"), "Meet on Monday.");
    assert.equal(await page.isDisabled("#summarize"), true);
    await page.fill("#transcript", "Edited");
    await page.selectOption("#provider", provider);
    assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "summarize")), false);
    await page.click("#summarize");
    assert.deepEqual(
      await page.evaluate(() => window.calls.find(c => c.cmd === "summarize").data),
      { provider, account: provider === "codex" ? "ChatGPT" : "Claude.ai", text: "Edited" },
    );
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible("#notes"), true);
    await page.click("#saveNotes");
    assert.deepEqual(
      await page.evaluate(() => window.calls.find(c => c.cmd === "save_notes").data),
      { name: "fixture.mp4", transcript: "Edited", summary: "Test summary" },
    );
    await page.click("#closeNotes");
    assert.equal(await page.isVisible("#notes"), false);
  }
});
