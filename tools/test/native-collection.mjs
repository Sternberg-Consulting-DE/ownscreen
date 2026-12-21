import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

test("Collection sharing reviews all files and skips changes without broadening access", async t => {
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
    const names = ["first.mp4", "next.png", "last.m4a", "another.mp4", "private.mp4"];
    for (const name of names.slice(0, -1))
      localStorage.setItem(
        "ownscreen.media." + name,
        JSON.stringify({ group: "Review", tags: "" }),
      );
    window.calls = [];
    window.__TAURI__ = {
      core: {
        convertFileSrc: () => "",
        Channel: class {},
        invoke: async (cmd, args) => {
          if (cmd === "recordings") return names.map(name => ({ name, size: 10, modified: 20 }));
          if (cmd === "sources") return [];
          if (cmd === "cloud_accounts")
            return [
              { type: "drive", name: "Personal" },
              { type: "onedrive", name: "Work" },
            ];
          if (cmd === "upload_recording") {
            window.calls.push([args.name, args.selection, args.remote.name]);
            args.progress.onmessage(50);
            if (window.holdUpload)
              await new Promise(resolve => {
                window.releaseUpload = resolve;
              });
            else
              localStorage.removeItem(
                "ownscreen.media." + (args.name === "another.mp4" ? args.name : "next.png"),
              );
            return args.name;
          }
          if (cmd === "cloud_link") {
            window.calls.push([args.id, args.access]);
            if (args.id === "last.m4a") throw Error("Denied");
            return "https://example.org/view";
          }
          return false;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.click("#browse");
  await page.selectOption("#fileCollection", "Review");
  await page.fill("#find", "first");
  await page.click("#shareCollection");
  assert.equal(await page.locator("#collectionList li").count(), 4);
  await page.selectOption("#collectionAccount", "1");
  assert.ok(await page.isDisabled("#startCollection"));
  await page.selectOption("#collectionAccess", "organization");
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await page.click("#startCollection");
  await page.waitForSelector("#collectionResult:visible");
  const selection = { size: 10, modified: 20 };
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ["first.mp4", selection, "Work"],
    ["first.mp4", "organization"],
    ["last.m4a", selection, "Work"],
    ["last.m4a", "organization"],
    ["another.mp4", selection, "Work"],
  ]);
  assert.match(await page.innerText("#collectionErrors"), /Denied/);
  assert.match(await page.innerText("#collectionErrors"), /Link skipped/);
  assert.match(await page.innerText("#collectionErrors"), /next.png/);
  assert.equal(
    await page.inputValue("#collectionLinks"),
    "Review\n\nfirst.mp4: https://example.org/view",
  );
  await page.click("#copyCollection");
  await page.waitForFunction(() =>
    document.querySelector("#collectionStatus").textContent.includes("manually"),
  );
  await page.click("#closeCollection");
  await page.waitForFunction(() => !document.querySelector("#collectionLinks").value);
  await page.evaluate(() => {
    window.holdUpload = true;
    window.calls = [];
  });
  await page.click("#shareCollection");
  await page.selectOption("#collectionAccount", "0");
  assert.equal(await page.locator("#collectionAccess option").count(), 2);
  await page.selectOption("#collectionAccess", "anyone");
  await page.click("#startCollection");
  await page.waitForFunction(() => !!window.releaseUpload);
  await page.keyboard.press("Escape");
  await page.click("#stopCollection");
  await page.evaluate(() => window.releaseUpload());
  await page.waitForSelector("#collectionResult:visible");
  assert.equal(await page.innerText("#collectionStatus"), "1 link ready · 0 failed · 3 skipped");
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ["first.mp4", selection, "Personal"],
    ["first.mp4", "anyone"],
  ]);
});
