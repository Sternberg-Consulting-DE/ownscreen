import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

async function open(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const p = await browser.newPage({ viewport: { width: 520, height: 550 } });
  p.setDefaultTimeout(5000);
  await p.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "sources" || cmd === "recordings" || cmd === "trash_items") return [];
          if (cmd === "review_copies") {
            if (window.delay) await new Promise(resolve => (window.done = resolve));
            if (window.error) throw Error("Choose a separate folder");
            return {
              id: 3,
              folder: "Backup",
              items: ["One.mp4", "Two.webm", "Fav.mp4"].map(name => ({
                name,
                size: 7340032,
                modified: 1700000000,
              })),
            };
          }
          if (cmd === "archive_copies") return ["One.mp4"];
          return false;
        },
      },
    };
  });
  await p.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await p.evaluate(() => {
    localStorage.setItem(
      "ownscreen.media." + window.libraryKey() + "One.mp4",
      JSON.stringify({ tags: "demo", group: "Group" }),
    );
    localStorage.setItem(
      "ownscreen.media." + window.libraryKey() + "Fav.mp4",
      JSON.stringify({ favorite: true }),
    );
  });
  await p.click("#browse");
  await p.click("#reviewBackup");
  return p;
}
test("Backup review excludes favorites, requires an explicit selection and re-confirms changes", async t => {
  const p = await open(t);
  await p.selectOption("#reviewAge", "90");
  await p.click("#reviewScan");
  assert.equal(await p.locator("#reviewList input").count(), 2);
  assert.ok(await p.isDisabled("#reviewApply"));
  await p.check("#reviewAll");
  assert.match(await p.textContent("#reviewTotal"), /14.0 MiB/);
  await p.click("#reviewApply");
  await p.locator("#reviewList input").last().uncheck();
  assert.equal(await p.textContent("#reviewApply"), "Move selected to trash");
  await p.check("#reviewAll");
  await p.click("#reviewApply");
  assert.equal(
    await p.evaluate(() => window.calls.filter(c => c.cmd === "archive_copies").length),
    0,
  );
  assert.ok(
    await p.evaluate(
      () =>
        document.querySelector("#retention").scrollWidth <=
        document.querySelector("#retention").clientWidth,
    ),
  );
  await p.click("#reviewApply");
  await p.waitForFunction(() =>
    document.getElementById("reviewStatus").textContent.includes("1 skipped"),
  );
  const result = await p.evaluate(() => ({
    review: window.calls.find(c => c.cmd === "review_copies").data,
    apply: window.calls.find(c => c.cmd === "archive_copies").data,
    kept: localStorage.getItem("ownscreen.trash." + window.libraryKey() + "One.mp4"),
  }));
  assert.deepEqual(result.review, { days: 90 });
  assert.deepEqual(result.apply, { id: 3, names: ["One.mp4", "Two.webm"] });
  assert.equal(JSON.parse(result.kept).tags, "demo");
  await p.click("#reviewClose");
  await p.click("#showTrash");
  assert.ok(await p.isHidden("#reviewBackup"));
});
test("Escape cancels a pending review and late results cannot populate the reopened dialog", async t => {
  const p = await open(t);
  await p.evaluate(() => (window.delay = true));
  await p.click("#reviewScan");
  await p.waitForFunction(() => !!window.done);
  await p.keyboard.press("Escape");
  await p.click("#reviewBackup");
  await p.evaluate(() => {
    window.delay = false;
    window.done();
  });
  assert.equal(await p.locator("#reviewList input").count(), 0);
  assert.ok(await p.evaluate(() => window.calls.some(c => c.cmd === "cancel_review")));
  await p.evaluate(() => (window.error = true));
  await p.click("#reviewScan");
  assert.match(await p.textContent("#reviewStatus"), /separate folder/);
  assert.ok(await p.isEnabled("#reviewScan"));
  assert.ok(await p.isHidden("#reviewOptions"));
});
