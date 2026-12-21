import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

test("Sharing contacts stay local to one account and draft only on request", async t => {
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
    window.drafts = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, args) => {
          if (cmd === "sources") return [];
          if (cmd === "cloud_accounts")
            return [
              { type: "drive", name: "Personal" },
              { type: "onedrive", name: "Work" },
            ];
          if (cmd === "upload_recording") return 7;
          if (cmd === "cloud_link") return "https://drive.google.com/open?id=demo";
          if (cmd === "link_draft") {
            if (window.denied) throw Error("No mail app");
            window.drafts.push(args);
          }
          return false;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.evaluate(() => window.openCloud("demo.mp4"));
  async function share(index) {
    await page.selectOption("#destination", index);
    await page.click("#sendFile");
    await page.selectOption("#linkAccess", "anyone");
    await page.click("#createLink");
    await page.click("#linkContacts summary");
    await page.waitForSelector("#linkSaved:enabled");
    await page.waitForFunction(() => document.querySelector("#linkSaved").options.length >= 1);
  }
  await share("0");
  assert.ok(await page.isDisabled("#draftLink"));
  for (const invalid of [
    "name@example",
    "name@example.org,other@example.org",
    "a..b@example.org",
  ]) {
    await page.fill("#linkRecipient", invalid);
    assert.ok(await page.isDisabled("#saveContact"));
    assert.ok(await page.isDisabled("#draftLink"));
  }
  await page.fill("#linkRecipient", "ALICE@example.org");
  await page.fill("#linkPerson", "Alice");
  await page.click("#saveContact");
  await page.waitForFunction(
    () => document.querySelector("#linkSaved").value === "alice@example.org",
  );
  await page.fill("#linkPerson", "Alice Test");
  await page.click("#saveContact");
  await page.waitForFunction(() =>
    document.querySelector("#linkSaved").textContent.includes("Alice Test"),
  );
  assert.deepEqual(await page.evaluate(() => window.drafts), []);
  await share("1");
  assert.equal(await page.locator("#linkSaved option").count(), 1);
  assert.equal(await page.inputValue("#linkRecipient"), "");
  await share("0");
  await page.selectOption("#linkSaved", "alice@example.org");
  assert.equal(await page.inputValue("#linkPerson"), "Alice Test");
  await page.evaluate(() => (window.denied = true));
  await page.click("#draftLink");
  assert.match(await page.textContent("#contactStatus"), /No mail app/);
  await page.evaluate(() => (window.denied = false));
  await page.click("#draftLink");
  assert.deepEqual(await page.evaluate(() => window.drafts), [
    { recipient: "alice@example.org", url: "https://drive.google.com/open?id=demo" },
  ]);
  await page.click("#forgetContact");
  await page.waitForFunction(() => document.querySelector("#linkSaved").options.length === 1);
  assert.equal(await page.inputValue("#linkRecipient"), "");
  assert.ok(await page.isDisabled("#draftLink"));
  assert.ok(
    await page.evaluate(
      () =>
        !JSON.stringify(localStorage).includes("alice@example.org") &&
        !JSON.stringify(localStorage).includes("open?id=demo"),
    ),
  );
});
