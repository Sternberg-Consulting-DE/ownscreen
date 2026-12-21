import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

test("Metered analysis needs a session key and fresh approval per reviewed request", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    const keys = new Map();
    window.requests = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "local_only") {
            if (data?.enabled) keys.clear();
            return !!data?.enabled;
          }
          if (cmd === "api_key") {
            if (data.key === "") keys.delete(data.provider);
            else if (data.key) keys.set(data.provider, data.key);
            return keys.has(data.provider);
          }
          if (["api_summary", "summarize", "local_summary"].includes(cmd)) {
            window.requests.push([cmd, data]);
            if (data.request?.provider === "gemini") throw Error("Usage limit");
            return "API answer";
          }
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() => window.openNotes("demo.mp4"));
  assert.ok(await page.isHidden("#apiApproval"));
  await page.fill("#transcript", "Private fixture");
  for (const [index, provider] of ["openai", "anthropic", "gemini", "openrouter"].entries()) {
    await page.selectOption("#provider", provider);
    assert.ok(await page.isDisabled("#summarize"));
    await page.fill("#apiKey", "fake-private-" + provider);
    await page.click("#setApiKey");
    assert.equal(await page.inputValue("#apiKey"), "");
    assert.ok(await page.isDisabled("#apiConsent"));
    await page.fill("#aiModel", "provider/demo");
    await page.check("#apiConsent");
    await page.fill("#aiQuestion", "Question " + index);
    assert.ok(await page.isDisabled("#summarize"));
    assert.equal(await page.evaluate(() => window.requests.length), index);
    await page.check("#apiConsent");
    await page.click("#summarize");
    assert.ok(await page.isDisabled("#summarize"));
    assert.deepEqual(await page.evaluate(() => window.requests.at(-1)), [
      "api_summary",
      {
        request: {
          provider,
          model: "provider/demo",
          text: "Private fixture",
          question: "Question " + index,
          consent: true,
        },
      },
    ]);
    if (provider === "gemini") assert.match(await page.innerText("#notesState"), /Usage limit/);
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes("fake-private"));
  }
  await page.selectOption("#provider", "openai");
  await page.click("#forgetApiKey");
  assert.ok(await page.isDisabled("#apiConsent"));
  await page.selectOption("#provider", "anthropic");
  await page.check("#apiConsent");
  await page.fill("#transcript", "Changed");
  assert.ok(await page.isDisabled("#summarize"));
  await page.check("#localOnly");
  assert.ok(await page.isHidden("#apiSettings"));
  assert.ok(await page.isDisabled('#provider option[value="anthropic"]'));
  await page.uncheck("#localOnly");
  await page.selectOption("#provider", "anthropic");
  assert.ok(await page.isDisabled("#apiConsent"));
  assert.equal(await page.evaluate(() => window.requests.length), 4);
});
