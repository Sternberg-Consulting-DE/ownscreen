import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

test("Rename a full filtered collection, reject collisions and stale folders, roll back failed writes", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(5000);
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
    window.names = Array.from({ length: 36 }, (_, i) => i + ".m4a");
    window.names.forEach((name, i) =>
      localStorage.setItem(
        "ownscreen.media." + name,
        JSON.stringify({ group: i === 35 ? "Taken" : "Work", tags: "tag" + i, favorite: true }),
      ),
    );
    for (const key of ["ownscreen.trash.1.m4a", "ownscreen.media./home/elsewhere|1.m4a"])
      localStorage.setItem(key, JSON.stringify({ group: "Work" }));
    window.__TAURI__ = {
      core: {
        invoke: async cmd => {
          if (cmd === "sources") return [];
          if (cmd === "recordings")
            return window.names.map(name => ({ name, size: 100, modified: 1 }));
          if (cmd === "trash_items") return [{ name: "1.m4a", size: 100, modified: 1 }];
          return false;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.click("#browse");
  const button = page.locator("#renameCollection");
  const dialog = page.locator("#collectionRename");
  const groups = () =>
    page.evaluate(() =>
      window.names.map(name => JSON.parse(localStorage.getItem("ownscreen.media." + name)).group),
    );
  const submit = async value => {
    await dialog.locator("input").fill(value);
    await dialog.locator('[type="submit"]').click();
  };
  assert.equal(await button.isVisible(), false);
  await page.selectOption("#fileCollection", "Work");
  await page.fill("#find", "tag24");
  assert.equal(await page.locator("#results button").count(), 1);
  await button.click();
  assert.match(await dialog.locator("p").innerText(), /35 items/);
  await dialog.getByText("Cancel").click();
  const before = await groups();
  await button.click();
  await submit("   ");
  assert.match(await dialog.locator("output").innerText(), /different/);
  await submit("Taken");
  assert.match(await dialog.locator("output").innerText(), /already exists/);
  await page.evaluate(() => {
    window.oldKey = window.libraryKey;
    window.libraryKey = () => "another|";
  });
  await submit("Changed");
  assert.match(await dialog.locator("output").innerText(), /Library changed/);
  await page.evaluate(() => {
    window.libraryKey = window.oldKey;
    window.names.shift();
  });
  await submit("Changed");
  assert.match(await dialog.locator("output").innerText(), /Collection changed/);
  await page.evaluate(() => {
    window.names.unshift("0.m4a");
    window.names.push("late.m4a");
    localStorage.setItem("ownscreen.media.late.m4a", JSON.stringify({ group: "Work" }));
  });
  await submit("Changed");
  assert.match(await dialog.locator("output").innerText(), /Collection changed/);
  await page.evaluate(() => {
    window.names.pop();
    localStorage.removeItem("ownscreen.media.late.m4a");
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "ownscreen.media.19.m4a") {
        Storage.prototype.setItem = original;
        throw Error("Quota exceeded");
      }
      return original.call(this, key, value);
    };
  });
  await submit("Changed");
  assert.match(await dialog.locator("output").innerText(), /restored/);
  assert.deepEqual(await groups(), before);
  await submit("  New & <team>  ");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForSelector("#results button");
  assert.equal(await page.inputValue("#fileCollection"), "New & <team>");
  assert.equal(await page.inputValue("#find"), "tag24");
  assert.deepEqual(await groups(), [...Array(35).fill("New & <team>"), "Taken"]);
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(localStorage.getItem("ownscreen.media.24.m4a"))),
    { group: "New & <team>", tags: "tag24", favorite: true },
  );
  assert.equal(
    await page.evaluate(() => localStorage.getItem("ownscreen.media./home/elsewhere|1.m4a")),
    JSON.stringify({ group: "Work" }),
  );
  await page.selectOption("#fileCollection", "Taken");
  await button.click();
  assert.match(await dialog.locator("p").innerText(), /one item/);
  await dialog.getByText("Cancel").click();
  await page.click("#showTrash");
  await page.selectOption("#fileCollection", "Work");
  assert.equal(await button.isVisible(), false);
});
