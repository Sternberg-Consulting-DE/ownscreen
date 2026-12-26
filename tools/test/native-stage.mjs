import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ui = new URL("../../standalone/native/ui/", import.meta.url);
let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

const LIST = [
  { id: "display-1", name: "Display 1 · 1600 × 900" },
  { id: "display-2", name: "Display 2 · 1600 × 900" },
  { id: "window-7", name: "Notes · Agenda" },
  { id: "window-8", name: "Safari · Report" },
];

async function open(t, { preview, sources = LIST, platform = "MacIntel" } = {}) {
  const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.addInitScript(
    ([preview, sources, platform]) => {
      Object.defineProperty(navigator, "platform", { value: platform });
      localStorage.setItem("desktop.guide", "done");
      if (preview && !localStorage.getItem("desktop.preview"))
        localStorage.setItem("desktop.preview", preview);
      window.shots = [];
      window.starts = [];
      window.__TAURI__ = {
        core: {
          Channel: class {},
          invoke: async (cmd, data) => {
            if (cmd === "sources" && typeof sources === "string") throw Error(sources);
            if (cmd === "sources") return window.found || sources;
            if (cmd === "start") window.starts.push(data.options.id);
            if (cmd === "stop") return "recording.mp4";
            if (cmd !== "screenshot") return false;
            window.shots.push(data.id);
            if (window.failShots) throw Error("Closed");
            const canvas = document.createElement("canvas");
            canvas.width = 1600;
            canvas.height = 900;
            return (await new Promise(resolve => canvas.toBlob(resolve))).arrayBuffer();
          },
        },
      };
    },
    [preview, sources, platform],
  );
  // A file URL has no stable storage origin across renderer changes.
  await page.route("https://studio.test/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({ path: fileURLToPath(new URL(path, ui)) });
  });
  await page.goto("https://studio.test/index.html");
  await page.waitForSelector('body[data-status="idle"]');
  return page;
}
const dock = (page, name) => page.locator("#dock").getByText(name, { exact: true }).click();
const shot = page => page.waitForSelector('#stage[data-shot="true"]');
const shots = page => page.evaluate(() => window.shots);

test("The main display is ready at launch without taking a picture", async t => {
  const page = await open(t);
  assert.equal(await page.inputValue("#source"), "display-1");
  assert.ok(await page.isChecked("#dock input[value=screen]"));
  await page.click("#record");
  await page.waitForSelector("body.live");
  assert.deepEqual(await page.evaluate(() => window.starts), ["display-1"]);
  assert.deepEqual(await shots(page), []);
});

test("Pictures start with a dock click, can be hidden, and stay hidden", async t => {
  const page = await open(t);
  await dock(page, "Screen");
  await shot(page);
  assert.deepEqual(await shots(page), ["display-1"]);
  await page.selectOption("#source", "display-2");
  await page.waitForFunction(() => window.shots.length === 2);
  await page.click("#togglePreview");
  assert.equal(await page.getAttribute("#stage", "data-shot"), "false");
  await dock(page, "Window");
  await page.waitForSelector(".window-card");
  await page.locator(".window-card").first().click();
  const saved = () => page.evaluate(() => localStorage.getItem("desktop.preview"));
  assert.equal(await saved(), "off");
  await page.reload();
  await page.waitForSelector('body[data-status="idle"]');
  assert.equal(await saved(), "off");
  await dock(page, "Screen");
  assert.deepEqual(await shots(page), []);
  await page.click("#togglePreview");
  await shot(page);
});

test("The dock follows the source list and offers each window with its picture", async t => {
  const page = await open(t);
  await dock(page, "Window");
  assert.ok(await page.isDisabled("#record"));
  await page.waitForFunction(() => document.querySelectorAll(".thumb canvas").length === 2);
  assert.deepEqual(await shots(page), ["window-7", "window-8"]);
  await page.locator(".window-card", { hasText: "Report" }).click();
  assert.equal(await page.inputValue("#source"), "window-8");
  assert.ok(await page.isEnabled("#record"));
  assert.ok(await page.isHidden("#windowPicker"));
  await dock(page, "Window");
  assert.ok(await page.isVisible("#windowPicker"));
  await dock(page, "Screen");
  await page.selectOption("#source", "display-2");
  assert.ok(await page.isChecked("#dock input[value=screen]"));
});

test("Screen lists only displays and Window lists only windows", async t => {
  const page = await open(t);
  const names = () => page.locator("#source option").allTextContents();
  const displays = ["Choose a source", "Display 1 · 1600 × 900", "Display 2 · 1600 × 900"];
  const windows = ["Choose a source", "Notes · Agenda", "Safari · Report"];
  assert.deepEqual(await names(), displays);
  await dock(page, "Window");
  assert.deepEqual(await names(), windows);
  await page.selectOption("#source", "window-8");
  await page.click("#refresh");
  await page.waitForSelector('body[data-status="idle"]');
  assert.equal(await page.inputValue("#source"), "window-8");
  assert.deepEqual(await names(), windows);
  await dock(page, "Screen");
  assert.deepEqual(await names(), displays);
  assert.equal(await page.inputValue("#source"), "display-1");
  await page.click("#record");
  await page.waitForSelector("body.live");
  assert.deepEqual(await page.evaluate(() => window.starts), ["display-1"]);
});

test("Window opens the list of windows from Audio as well", async t => {
  const page = await open(t);
  await dock(page, "Audio");
  await dock(page, "Window");
  assert.ok(await page.isChecked("#dock input[value=window]"));
  assert.equal(await page.locator(".window-card").count(), 2);
});

test("Without a display the list still offers every source", async t => {
  const page = await open(t, { sources: LIST.slice(2) });
  assert.equal(await page.locator("#source option").count(), 3);
  await page.selectOption("#source", "window-7");
  assert.ok(await page.isChecked("#dock input[value=window]"));
  await dock(page, "Screen");
  assert.ok(await page.isChecked("#dock input[value=screen]"));
  assert.equal(await page.inputValue("#source"), "");
  assert.equal(await page.locator("#source option").count(), 3);
});

test("A meeting search refreshes the whole list, so every source stays available", async t => {
  const page = await open(t, { sources: [] });
  const scan = found => page.evaluate(found => (window.found = found), found);
  const join = () =>
    page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("ownscreen-meeting-armed", { detail: "Zoom" })),
    );
  await page.clock.install();
  await join();
  await scan([...LIST, { id: "window-9", name: "Zoom Meeting" }]);
  await page.clock.runFor(1100);
  assert.equal(await page.inputValue("#source"), "window-9");
  await dock(page, "Screen");
  assert.equal(await page.inputValue("#source"), "display-1");
  await scan(LIST);
  await join();
  await scan([
    ...LIST,
    { id: "window-9", name: "Zoom Meeting" },
    { id: "window-10", name: "Zoom Webinar" },
  ]);
  await page.clock.runFor(1100);
  assert.equal(await page.locator(".window-card").count(), 4);
  await page.selectOption("#source", "window-7");
  assert.equal(await page.inputValue("#source"), "window-7");
  assert.ok(await page.isEnabled("#record"));
});

test("Keyboard focus in Settings never hides behind the header", async t => {
  const page = await open(t);
  await page.click("#settingsButton");
  await page.evaluate(() => {
    for (const item of document.querySelectorAll("#desktop details")) item.open = true;
  });
  await page.focus("#restoreDefaults");
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("Shift+Tab");
    const hidden = await page.evaluate(() => {
      const item = document.activeElement;
      if (item.closest(".head")) return false;
      const head = document.querySelector("#desktop .head").getBoundingClientRect();
      return item.getBoundingClientRect().top < head.bottom - 1 && item.id;
    });
    assert.equal(hidden, false);
  }
});

test("Settings uses the width of the window and stays in one column when narrow", async t => {
  const page = await open(t);
  await page.click("#settingsButton");
  const box = selector => page.locator(selector).first().boundingBox();
  assert.ok((await box("#desktop")).width >= 860);
  assert.ok((await box("#desktop .group")).x > (await box("#desktop h3")).x + 180);
  await page.setViewportSize({ width: 520, height: 550 });
  assert.ok((await box("#desktop .group")).y > (await box("#desktop h3")).y);
  assert.ok(
    await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.getElementById("desktop");
      return scrollWidth <= clientWidth;
    }),
  );
});

test("Many windows are all listed, and only the visible ones are pictured", async t => {
  const windows = Array.from({ length: 40 }, (_, i) => ({ id: "window-" + i, name: "App · " + i }));
  const page = await open(t, { sources: [...LIST.slice(0, 1), ...windows] });
  await dock(page, "Window");
  await page.waitForSelector(".thumb canvas");
  assert.equal(await page.locator(".window-card").count(), 40);
  await page.locator(".window-card").last().scrollIntoViewIfNeeded();
  await page.waitForFunction(() => window.shots.includes("window-39"));
  assert.ok((await shots(page)).length < 40);
});

test("Arrow keys follow the dock's order and Tab leads on to the windows", async t => {
  const page = await open(t);
  const focus = () =>
    page.evaluate(() => document.activeElement.value || document.activeElement.id);
  await page.focus("#dock input[value=screen]");
  const visited = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("ArrowRight");
    visited.push(await focus());
  }
  assert.deepEqual(visited, ["window", "areaButton", "browserButton", "audio", "camera", "screen"]);
  assert.equal(await page.locator("dialog[open]").count(), 0);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Tab");
  assert.equal(await focus(), "window-7");
  await page.keyboard.press("Enter");
  assert.equal(await page.inputValue("#source"), "window-7");
});

test("A pause is marked as paused and keeps the recording layout in place", async t => {
  const page = await open(t);
  await page.click("#record");
  await page.waitForSelector("body.live");
  assert.equal(await page.innerText("#recLabel"), "REC");
  // Endless animations would take processor time away from the recording.
  const endless = () =>
    document
      .getAnimations()
      .filter(a => a.playState === "running" && a.effect.getTiming().iterations === Infinity)
      .length;
  assert.equal(await page.evaluate(endless), 0);
  await page.evaluate(() => {
    window.layouts = [];
    new MutationObserver(() => window.layouts.push(document.body.className)).observe(
      document.body,
      { attributes: true, attributeFilter: ["data-status"] },
    );
  });
  await page.click("#pause");
  await page.waitForSelector('body[data-status="paused"]');
  assert.equal(await page.innerText("#recLabel"), "Paused");
  await page.click("#pause");
  await page.waitForSelector('body[data-status="recording"]');
  assert.equal(await page.innerText("#recLabel"), "REC");
  assert.ok(await page.evaluate(() => window.layouts.every(name => name.includes("taking"))));
  await page.click("#record");
  await page.waitForSelector("body:not(.taking)");
});

test("Audio and camera replace the screen options and lead back to a display", async t => {
  const page = await open(t);
  await dock(page, "Audio");
  assert.equal(await page.inputValue("#captureMode"), "audio");
  assert.ok(await page.isHidden("#screenOptions"));
  assert.ok(await page.isVisible("#testDevices"));
  await dock(page, "Camera");
  assert.equal(await page.inputValue("#captureMode"), "camera");
  await dock(page, "Screen");
  assert.equal(await page.inputValue("#captureMode"), "screen");
  assert.equal(await page.inputValue("#source"), "display-1");
  assert.ok(await page.isVisible("#screenOptions"));
});

test("Area opens the selection, stays marked, and Screen returns to the full display", async t => {
  const page = await open(t);
  await page.click("#areaButton");
  await page.waitForSelector("#previewCanvas");
  await page.fill("#regionWidth", "800");
  await page.fill("#regionHeight", "450");
  await page.click("#applyRegion");
  assert.equal(await page.getAttribute("#areaButton", "aria-pressed"), "true");
  assert.match(await page.innerText("#previewSource"), /800 × 450/);
  await dock(page, "Screen");
  assert.equal(await page.getAttribute("#areaButton", "aria-pressed"), "false");
  assert.deepEqual(await page.evaluate(() => window.captureRegion()), {});
});

test("A source that cannot be pictured keeps the illustration and can still be recorded", async t => {
  const page = await open(t);
  await page.evaluate(() => (window.failShots = true));
  await dock(page, "Screen");
  await page.waitForFunction(
    () => window.shots.length === 1 && document.getElementById("stage").dataset.shot === "false",
  );
  assert.ok(await page.isEnabled("#record"));
});

test("A missing Mac permission is explained in plain words, other errors stay as they are", async t => {
  const denied = await open(t, {
    sources: "Content unavailable: The user declined TCCs for application, window, display capture",
  });
  assert.match(await denied.textContent("#status"), /^Allow OwnScreen in System Settings/);
  const other = await open(t, { sources: "Display server unavailable" });
  assert.match(await other.textContent("#status"), /Display server unavailable/);
});

test("Wayland offers only the system picker, and Area explains that it needs a display", async t => {
  const page = await open(t, {
    platform: "Linux x86_64",
    sources: [{ id: "portal", name: "Choose with the system picker" }],
  });
  assert.equal(await page.inputValue("#source"), "");
  await dock(page, "Window");
  assert.equal(await page.inputValue("#source"), "portal");
  await page.click("#areaButton");
  assert.match(await page.textContent("#status"), /need a display/);
  assert.deepEqual(await shots(page), []);
});

test("The countdown is shown on the stage and disappears when cancelled", async t => {
  const page = await open(t);
  await page.click("#timing summary");
  await page.selectOption("#countdown", "5");
  await page.click("#record");
  await page.waitForSelector("#countdownNumber");
  assert.equal(await page.textContent("#countdownNumber"), "5");
  assert.ok(await page.isDisabled("#dock input[value=screen]"));
  await page.click("#record");
  assert.ok(await page.isHidden("#countdownNumber"));
  assert.ok(await page.isEnabled("#dock input[value=screen]"));
});

test("The save card opens the recordings folder in Settings", async t => {
  const page = await open(t);
  await page.click("#saveFolder");
  await page.waitForSelector("#desktop[open]");
  assert.ok(await page.evaluate(() => document.getElementById("storageSettings").open));
});

test("Every icon the desktop interface names is declared and can be copied", () => {
  const sources = readdirSync(ui).filter(name => /\.(html|js)$/.test(name));
  const text = sources.map(name => readFileSync(new URL(name, ui), "utf8")).join("\n");
  const styles = readFileSync(new URL("icons.css", ui), "utf8");
  const named = [...text.matchAll(/(?:data-icon="|dataset\.icon = ")([\w-]+)"/g)].map(m => m[1]);
  const copied = [...styles.matchAll(/url\(shared\/icons\/([\w-]+)\.svg\)/g)].map(m => m[1]);
  assert.ok(named.length > 40);
  assert.deepEqual(
    named.filter(name => !styles.includes(`[data-icon="${name}"]`)),
    [],
  );
  assert.deepEqual(
    copied.filter(
      name => !existsSync(new URL(`../../chrome-extension/icons/${name}.svg`, import.meta.url)),
    ),
    [],
  );
});

test("The window opens finished, without controls fading in from another colour", async t => {
  const page = await open(t);
  await page.addInitScript(() => {
    window.fades = [];
    document.addEventListener("transitionrun", e =>
      window.fades.push(e.target.id || e.target.className),
    );
  });
  await page.reload();
  await page.waitForSelector("html[data-ready]", { state: "attached" });
  assert.deepEqual(await page.evaluate(() => window.fades), []);
  await dock(page, "Audio");
  await page.waitForFunction(() => window.fades.length > 0);
});

test("A Mac window can be moved by its header, never by a button", async t => {
  const mac = await open(t);
  assert.equal(await mac.getAttribute("header", "data-tauri-drag-region"), "deep");
  assert.equal(await mac.locator("dialog:not([data-tauri-drag-region])").count(), 0);
  const windows = await open(t, { platform: "Win32" });
  assert.equal(await windows.locator("dialog[data-tauri-drag-region]").count(), 0);
});
