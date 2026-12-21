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

test("Progress never confirms a failed upload and ignores late events on retry", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    window.attempts = [];
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "cloud_accounts") return [{ name: "Test", type: "drive" }];
          if (cmd === "upload_recording")
            return new Promise((resolve, reject) => {
              window.attempts.push({ resolve, reject, progress: data.progress });
            });
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() => window.openCloud("fixture.mp4"));
  await page.selectOption("#destination", "0");
  await page.click("#sendFile");
  const meter = page.locator("#uploadProgress");
  assert.equal(await meter.getAttribute("value"), null);
  await page.evaluate(() => {
    window.attempts[0].progress.onmessage(65);
    window.attempts[0].progress.onmessage(100);
  });
  assert.equal(await meter.getAttribute("value"), "65");
  assert.match(await page.innerText("#uploadState"), /65%/);
  await page.evaluate(() => window.attempts[0].reject(Error("Offline")));
  assert.ok(await meter.isHidden());
  assert.match(await page.innerText("#uploadState"), /Offline/);
  await page.click("#sendFile");
  await page.evaluate(() => window.attempts[0].progress.onmessage(99));
  assert.equal(await meter.getAttribute("value"), null);
  await page.evaluate(() => window.attempts[1].resolve());
  assert.ok(await meter.isHidden());
  assert.match(await page.innerText("#uploadState"), /Copy saved/);
});

test("View links require a completed upload, explicit access and a separate copy action", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.links = [];
    window.copies = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async value => {
          if (window.blocked) throw Error("Denied");
          window.copies.push(value);
        },
      },
    });
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "cloud_accounts")
            return [
              { name: "Work", type: "onedrive" },
              { name: "Personal", type: "drive" },
            ];
          if (cmd === "upload_recording") return data.remote.name === "Work" ? 1 : 2;
          if (cmd === "cloud_link") {
            window.links.push(data);
            if (window.links.length === 1) throw Error("Permission denied");
            return data.id === 1
              ? "https://work.sharepoint.com/view/demo"
              : "https://drive.google.com/open?id=demo";
          }
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() => window.openCloud("example.mp4"));
  assert.ok(await page.isHidden("#linkOptions"));
  await page.selectOption("#destination", "0");
  await page.click("#sendFile");
  assert.ok(await page.isDisabled("#createLink"));
  await page.selectOption("#linkAccess", "organization");
  assert.deepEqual(await page.evaluate(() => window.links), []);
  await page.click("#createLink");
  assert.match(await page.textContent("#linkState"), /Permission denied/);
  assert.ok(await page.isHidden("#linkResult"));
  assert.deepEqual(await page.evaluate(() => window.links), [{ id: 1, access: "organization" }]);
  await page.click("#createLink");
  assert.equal(await page.inputValue("#sharedUrl"), "https://work.sharepoint.com/view/demo");
  assert.deepEqual(await page.evaluate(() => window.copies), []);
  await page.click("#copyLink");
  assert.deepEqual(await page.evaluate(() => window.copies), [
    "https://work.sharepoint.com/view/demo",
  ]);
  await page.selectOption("#linkAccess", "anyone");
  assert.ok(await page.isHidden("#linkResult"));
  assert.equal(await page.inputValue("#sharedUrl"), "");
  await page.fill("#uploadFolder", "Other");
  assert.ok(await page.isHidden("#linkOptions"));
  await page.selectOption("#destination", "1");
  await page.click("#sendFile");
  assert.equal(await page.locator("#linkAccess option").count(), 2);
  await page.selectOption("#linkAccess", "anyone");
  assert.match(await page.textContent("#accessInfo"), /without signing in/);
  await page.click("#createLink");
  assert.deepEqual(await page.evaluate(() => window.links.at(-1)), { id: 2, access: "anyone" });
  await page.evaluate(() => (window.blocked = true));
  await page.click("#copyLink");
  assert.match(await page.textContent("#linkState"), /manually/);
  assert.equal(
    await page.locator("#sharedUrl").evaluate(el => el.selectionEnd - el.selectionStart),
    "https://drive.google.com/open?id=demo".length,
  );
  await page.click("#closeCloud");
  await page.waitForFunction(() => document.querySelector("#sharedUrl").value === "");
});
