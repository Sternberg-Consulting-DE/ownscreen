import { test, expect } from "@playwright/test";
import { cloudStatus, colorsBehind, contrast, googleManifest, openMoreOptions, popup } from "./extension-popup-fixture.js";

// The Studio menu: stage, source dock, settings row, shutter and pills.
const idle = { status: "idle", recordingId: null };
const tabPicture = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="40"><rect width="64" height="40" fill="teal"/></svg>');
const scale = locator => locator.evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a);
const dockItem = (page, value) => page.locator(".dock-item").filter({ has: page.locator(`input[value="${value}"]`) });
const started = page => page.evaluate(() => window.__extensionMessages.find(message => message.type === "START_RECORDING")?.options);

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 420, height: 600 }); });

test("hovering a dock button magnifies it from the bottom, its neighbours a little, and shows its tooltip", async ({ page }) => {
  await popup(page, idle);
  await dockItem(page, "tab").hover();
  await expect.poll(() => scale(dockItem(page, "tab"))).toBeCloseTo(1.4, 2);
  await expect.poll(() => scale(dockItem(page, "window"))).toBeCloseTo(1.14, 2);
  await expect.poll(() => scale(dockItem(page, "area"))).toBeCloseTo(1.14, 2);
  expect(await scale(dockItem(page, "screen"))).toBeCloseTo(1, 2);
  expect(await dockItem(page, "tab").evaluate(element => getComputedStyle(element).transformOrigin)).toMatch(/ \d+(\.\d+)?px$/);
  const tip = dockItem(page, "tab").locator(".dock-tip");
  await expect(tip).toHaveCSS("opacity", "1");
  await expect(tip).toHaveText("Dieser Browser-TabMit Tab-Ton, bleibt scharf");
  // The tooltip stays inside the menu, also for the buttons at the edges.
  for (const value of ["screen", "camera"]) {
    await dockItem(page, value).hover();
    const box = await dockItem(page, value).locator(".dock-tip").boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(420);
    expect(box.y).toBeGreaterThanOrEqual(0);
  }
  // The same words reach screen readers as name and description.
  await expect(page.getByRole("radio", { name: "Ausgewählter Bereich" })).toHaveAccessibleDescription("Rahmen auf der Seite aufziehen");
});

test("keyboard focus magnifies like hover, and the arrows move through the dock", async ({ page }) => {
  await popup(page, { ...idle, captureSettings: { source: "screen", microphone: true, systemAudio: true } });
  await page.locator('input[name="source"][value="screen"]').focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('input[name="source"][value="window"]')).toBeChecked();
  await expect(page.locator('input[name="source"][value="window"]')).toBeFocused();
  await expect.poll(() => scale(dockItem(page, "window"))).toBeCloseTo(1.4, 2);
  await expect(dockItem(page, "window").locator(".dock-tip")).toHaveCSS("opacity", "1");
  for (const value of ["tab", "area", "audio", "camera"]) {
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(`input[name="source"][value="${value}"]`)).toBeChecked();
  }
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('input[name="source"][value="screen"]')).toBeChecked();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('input[name="source"][value="camera"]')).toBeChecked();
  await expect(page.locator("#stage")).toHaveAttribute("data-scene", "camera");
});

test("Area starts a region of the tab by default, or of the screen or a window chosen in More options", async ({ page }) => {
  await popup(page, idle);
  await page.getByRole("radio", { name: "Ausgewählter Bereich" }).check();
  await expect(page.locator("#stage")).toHaveAttribute("data-area", "true");
  await expect(page.locator("#stage")).toHaveAttribute("data-scene", "tab");
  await page.locator("#startButton").click();
  await expect.poll(() => started(page)).toMatchObject({ source: "tab", regionCapture: true, audioOnly: false });
});

test("a region of the screen stored before keeps its source when Area is chosen", async ({ page }) => {
  await popup(page, { ...idle, captureSettings: { source: "screen", regionCapture: true, microphone: true, systemAudio: true } });
  await page.getByRole("radio", { name: "Ausgewählter Bereich" }).check();
  await expect(page.locator("#stage")).toHaveAttribute("data-scene", "screen");
  await openMoreOptions(page);
  await expect(page.locator("#areaSource")).toHaveValue("screen");
  await page.locator("#closeMoreOptions").click();
  await page.locator("#startButton").click();
  await expect.poll(() => started(page)).toMatchObject({ source: "screen", regionCapture: true });
});

test("Area remembers a window as its source and leaves a plain source without region", async ({ page }) => {
  await popup(page, idle);
  await page.getByRole("radio", { name: "Ausgewählter Bereich" }).check();
  await openMoreOptions(page);
  await page.locator("#areaSource").selectOption("window");
  await page.locator("#closeMoreOptions").click();
  await expect(page.locator("#stage")).toHaveAttribute("data-scene", "window");
  await page.locator("#startButton").click();
  await expect.poll(() => started(page)).toMatchObject({ source: "window", regionCapture: true });
  await page.evaluate(() => { window.__extensionMessages.length = 0; });
  await page.evaluate(() => window.__setExtensionState({ status: "idle" }));
  await page.getByRole("radio", { name: "App-Fenster" }).check();
  await page.locator("#startButton").click();
  await expect.poll(() => started(page)).toMatchObject({ source: "window", regionCapture: false });
});

test("the tab stage shows a snapshot of the tab with a badge", async ({ page }) => {
  await popup(page, { ...idle, snapshot: tabPicture });
  await page.getByRole("radio", { name: "Dieser Browser-Tab" }).check();
  await expect(page.locator("#stage")).toHaveAttribute("data-scene", "tab");
  await expect(page.locator("#stageSnapshot")).toBeVisible();
  await expect(page.locator("#snapshotBadge")).toHaveText("Schnappschuss dieses Tabs");
  await expect(page.locator("#snapshotBadge")).toBeVisible();
  // One picture per opening, not one per change.
  await page.getByRole("radio", { name: "Gesamter Bildschirm" }).check();
  await page.getByRole("radio", { name: "Dieser Browser-Tab" }).check();
  expect(await page.evaluate(() => window.__snapshots)).toBe(1);
});

test("without a snapshot the tab stage falls back to a drawn page and no badge", async ({ page }) => {
  await popup(page, { ...idle, snapshotError: "Cannot access a chrome:// URL" });
  await page.getByRole("radio", { name: "Dieser Browser-Tab" }).check();
  await expect(page.locator("#stage")).toHaveAttribute("data-snapshot", "failed");
  await expect(page.locator("#stageSnapshot")).toBeHidden();
  await expect(page.locator("#snapshotBadge")).toBeHidden();
  await expect(page.locator(".page-skeleton")).toBeVisible();
});

test("opening the menu never asks for the microphone or camera", async ({ page }) => {
  await popup(page, { ...idle, captureSettings: { source: "tab", microphone: true, systemAudio: true, camera: true } });
  for (const name of ["Nur Ton", "Nur Kamera"]) {
    await page.getByRole("radio", { name }).check();
    await expect(page.locator("#stage")).not.toHaveAttribute("data-live", /.+/);
  }
  await expect.poll(() => page.evaluate(() => window.__permissionQueries)).toEqual(expect.arrayContaining(["microphone", "camera"]));
  expect(await page.evaluate(() => [window.__mediaRequests, window.__permissionRequests])).toEqual([[], []]);
});

test("the sound level and camera picture go live only when already allowed", async ({ page }) => {
  await popup(page, { ...idle, mediaPermissions: { microphone: "granted", camera: "granted" } });
  await page.getByRole("radio", { name: "Nur Ton" }).check();
  await expect.poll(() => page.evaluate(() => window.__mediaRequests.length)).toBe(1);
  expect(await page.evaluate(() => window.__mediaRequests[0])).toHaveProperty("audio");
  await page.getByRole("radio", { name: "Nur Kamera" }).check();
  await expect.poll(() => page.evaluate(() => window.__mediaRequests.at(-1))).toHaveProperty("video");
  expect(await page.evaluate(() => window.__permissionRequests)).toEqual([]);
});

test("the camera bubble sits where the camera is set to appear", async ({ page }) => {
  await popup(page, { ...idle, captureSettings: { source: "screen", microphone: true, systemAudio: true, camera: true, cameraPosition: "top-left" } });
  await page.getByRole("radio", { name: "Gesamter Bildschirm" }).check();
  const bubble = page.locator("#stageBubble"), stage = await page.locator("#stage").boundingBox();
  await expect(bubble).toBeVisible();
  await expect(bubble).toHaveAttribute("data-position", "top-left");
  const box = await bubble.boundingBox();
  expect(box.x + box.width / 2).toBeLessThan(stage.x + stage.width / 2);
  expect(box.y + box.height / 2).toBeLessThan(stage.y + stage.height / 2);
  await page.getByRole("radio", { name: "Nur Ton" }).check();
  await expect(bubble).toBeHidden();
});

test("each save button picks the same save location as before", async ({ page }) => {
  await popup(page, { ...idle, manifest: googleManifest, cloud: cloudStatus(true, true) });
  for (const [name, value] of [["Google Drive Kundenvideos", "gdrive"], ["OneDrive Kundenvideos", "onedrive"], ["Im Browser", "local"]]) {
    const radio = page.getByRole("radio", { name, exact: true });
    await radio.check({ force: true });
    await expect(page.locator(`input[name="saveDestination"][value="${value}"]`)).toBeChecked();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fixtureCaptureSettings"))?.saveDestination)).toBe(value);
  }
  await page.getByRole("radio", { name: "Gesamter Bildschirm" }).check();
  await page.locator("#startButton").click();
  await expect.poll(() => started(page)).toMatchObject({ saveDestination: "local" });
});

test("the settings row opens quality and format, one at a time, and shows the choice", async ({ page }) => {
  await popup(page, idle);
  await page.locator("#qualityButton").click();
  await expect(page.locator("#qualityPanel")).toBeVisible();
  await expect(page.locator("#qualityButton")).toHaveAttribute("aria-expanded", "true");
  await page.locator("#resolution").selectOption("720");
  await expect(page.locator("#qualityValue")).toHaveText("720p");
  await page.locator("#formatButton").click();
  await expect(page.locator("#qualityPanel")).toBeHidden();
  await expect(page.locator("#formatPanel")).toBeVisible();
  await page.locator("#recordingFormat").selectOption("webm");
  await expect(page.locator("#formatValue")).toHaveText("WebM");
  await page.keyboard.press("Escape");
  await expect(page.locator("#formatPanel")).toBeHidden();
});

for (const height of [600, 360]) {
  test(`at 420×${height} the shutter is fully visible and nothing scrolls sideways`, async ({ page }) => {
    await page.setViewportSize({ width: 420, height });
    await popup(page, idle);
    await expect(page.locator("#startButton")).toBeInViewport({ ratio: 1 });
    for (const id of ["#microphoneControl", "#moreOptionsButton"]) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
    // The magnified dock and its tooltip fit without a sideways scroll.
    await dockItem(page, "camera").hover();
    expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.querySelector("#settingsForm").scrollWidth <= document.querySelector("#settingsForm").clientWidth])).toEqual([420, true]);
    if (height === 360) expect((await page.locator("#stage").boundingBox()).height).toBeLessThanOrEqual(112);
  });
}

for (const scheme of ["light", "dark"]) {
  test(`the ${scheme} Studio takes its colors from the tokens and all its text keeps AA contrast`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await popup(page, { ...idle, captureSettings: { source: "tab", microphone: true, systemAudio: true, camera: true } });
    await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
    const token = name => page.evaluate(name => {
      const probe = document.createElement("i");
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, name);
    expect(await page.locator(".controller").evaluate(element => getComputedStyle(element).backgroundImage)).toContain("radial-gradient");
    await expect(page.locator("#actionArea")).toHaveCSS("background-color", await token("--studio-base"));
    await expect(page.locator(".brand-dot")).toHaveCSS("background-color", await token("--brand-dot"));
    await expect(page.locator(".dock-tip").first()).toHaveCSS("background-color", await token("--tip-bg"));
    await page.getByRole("radio", { name: "Dieser Browser-Tab" }).check();
    await dockItem(page, "screen").hover();
    for (const selector of [".dock-item:not(:has(input:checked)) .dock-name", ".dock-item:has(input:checked) .dock-name", ".dock-item:hover .dock-tip b", ".dock-item:hover .dock-tip small",
      "#stage .scene[data-scene=tab] .stage-tag", "#qualityButton .quick-label", "#qualityValue", "#saveDestinationLabel", "#microphoneControl .pill-name", "#moreOptionsButton .pill-name"]) {
      // Colors fade for a moment after a change, so wait for the settled ones.
      await expect.poll(async () => { const { text, layers } = await colorsBehind(page.locator(selector).first()); return contrast(text, ...layers); }, { message: selector }).toBeGreaterThanOrEqual(4.5);
    }
  });
}

test("with reduced motion nothing in the dock or on the shutter grows", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await popup(page, idle);
  await dockItem(page, "tab").hover();
  await expect(dockItem(page, "tab").locator(".dock-tip")).toHaveCSS("opacity", "1");
  expect(await scale(dockItem(page, "tab"))).toBe(1);
  expect(await scale(dockItem(page, "window"))).toBe(1);
  await page.locator("#startButton").hover();
  expect(await scale(page.locator("#startButton"))).toBe(1);
  expect(await page.locator(".recdot").evaluate(element => getComputedStyle(element).animationName)).toBe("none");
});

test("while recording the menu shows a big timer with a pulsing dot, Pause and a red Stop", async ({ page }) => {
  await popup(page, { status: "recording", sourceMode: "screen", settings: { source: "screen", microphone: true, systemAudio: true } });
  await expect(page.locator("#timer")).toHaveText("00:12");
  expect(parseFloat(await page.locator("#timer").evaluate(element => getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(36);
  expect(await page.locator("#recordingIndicator").evaluate(element => getComputedStyle(element).animationName)).not.toBe("none");
  await expect(page.locator("#pauseButton")).toBeVisible();
  await expect(page.locator("#stopButton")).toBeVisible();
  const red = await page.locator("#stopButton").evaluate(element => getComputedStyle(element).backgroundColor.match(/\d+/g).map(Number));
  expect(red[0]).toBeGreaterThan(red[1] + 80);
  await expect(page.locator("#stage")).toBeHidden();
});

const liveStreams = page => page.evaluate(() => window.__mediaStreams.filter(stream => stream.getTracks().some(track => track.readyState === "live")).length);

test("the sound preview opens the microphone only while Mic is on", async ({ page }) => {
  await popup(page, { ...idle, mediaPermissions: { microphone: "granted", camera: "granted" }, captureSettings: { source: "tab", microphone: false, systemAudio: true } });
  await page.getByRole("radio", { name: "Nur Ton" }).check();
  await expect(page.locator("#stage")).toHaveAttribute("data-scene", "audio");
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__mediaRequests)).toEqual([]);
  await expect(page.locator("#stage")).not.toHaveAttribute("data-live", /.+/);
  await page.locator("#microphone").check();
  await expect(page.locator("#stage")).toHaveAttribute("data-live", "microphone");
  expect(await page.evaluate(() => window.__mediaRequests)).toEqual([{ audio: true }]);
  await page.locator("#microphone").uncheck();
  await expect(page.locator("#stage")).not.toHaveAttribute("data-live", /.+/);
  expect(await liveStreams(page)).toBe(0);
});

test("while Start is pending no preview stream is open or asked for", async ({ page }) => {
  await popup(page, { ...idle, startWaits: true, mediaPermissions: { microphone: "granted", camera: "granted" }, captureSettings: { source: "screen", microphone: true, systemAudio: true, camera: true } });
  await page.getByRole("radio", { name: "Nur Kamera" }).check();
  await expect(page.locator("#stage")).toHaveAttribute("data-live", "camera");
  const asked = await page.evaluate(() => window.__mediaRequests.length);
  await page.locator("#startButton").click();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "START_RECORDING"))).toBe(true);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__mediaRequests.length)).toBe(asked);
  expect(await liveStreams(page)).toBe(0);
  await expect(page.locator("#stage")).not.toHaveAttribute("data-live", /.+/);
  await page.evaluate(() => window.__finishStart());
});

// Parts of the setup that show through the footer: their box, cut by every scrolling ancestor, meets the footer.
const coveredByFooter = page => page.evaluate(() => {
  const footer = document.getElementById("actionArea").getBoundingClientRect();
  const visiblePart = element => {
    let { top, bottom } = element.getBoundingClientRect();
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (getComputedStyle(node).overflowY === "visible") continue;
      const box = node.getBoundingClientRect();
      top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom);
    }
    return { top, bottom };
  };
  return [...document.querySelectorAll("#setupBody *")]
    .filter(element => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getClientRects().length)
    .filter(element => { const { top, bottom } = visiblePart(element); return bottom - top > 0.5 && bottom > footer.top + 0.5; })
    .map(element => element.id || element.className || element.tagName);
});

for (const height of [600, 440, 360]) {
  test(`at 420×${height} the footer never covers the setup or More options`, async ({ page }) => {
    await page.setViewportSize({ width: 420, height });
    await popup(page, { ...idle, captureSettings: { source: "screen", microphone: true, systemAudio: true } });
    await page.getByRole("radio", { name: "Gesamter Bildschirm" }).check();
    await expect(page.locator("#echoHint")).toBeVisible();
    for (const more of [false, true]) {
      if (more) await openMoreOptions(page);
      for (const end of [false, true]) {
        await page.evaluate(end => { for (const id of ["settingsForm", "setupBody"]) document.getElementById(id).scrollTop = end ? 1e6 : 0; }, end);
        expect(await coveredByFooter(page), `${more ? "More options" : "setup"}, scrolled to the ${end ? "end" : "start"}`).toEqual([]);
      }
    }
  });
}

for (const height of [600, 360]) {
  test(`at 420×${height} the microphone picker leaves the shutter free`, async ({ page }) => {
    await page.setViewportSize({ width: 420, height });
    await popup(page, { ...idle, captureSettings: { source: "screen", microphone: true, systemAudio: true } });
    await page.locator("#microphoneDeviceButton").click();
    const picker = await page.locator("#microphoneDeviceMenu").boundingBox(), shutter = await page.locator("#startButton").boundingBox();
    const header = await page.locator("#appHeading").boundingBox();
    expect(picker.y + picker.height).toBeLessThanOrEqual(shutter.y);
    expect(picker.y).toBeGreaterThanOrEqual(header.y + header.height);
    expect(await page.evaluate(({ x, y }) => document.getElementById("startButton").contains(document.elementFromPoint(x, y)), { x: shutter.x + shutter.width / 2, y: shutter.y + shutter.height / 2 })).toBe(true);
    await expect(page.locator("#microphoneDevice")).toBeInViewport({ ratio: 1 });
  });
}

test("More options takes the focus into its first field and gives it back to More when it closes", async ({ page }) => {
  await popup(page, idle);
  await page.locator("#moreOptionsButton").click();
  await expect(page.locator("#recordingName")).toBeFocused();
  // Tab goes through the sheet and on to the footer, never to the hidden setup or out of the menu.
  const order = [];
  while (order.length < 20 && order.at(-1)?.id !== "moreOptionsButton") {
    await page.keyboard.press("Tab");
    order.push(await page.evaluate(() => {
      const element = document.activeElement;
      return { id: element.id, inMore: Boolean(element.closest("#moreOptions")), inFooter: Boolean(element.closest("#actionArea")), visible: element.checkVisibility() };
    }));
  }
  expect(order.at(-1).id).toBe("moreOptionsButton");
  expect(order.filter(step => !step.visible || !(step.inMore || step.inFooter))).toEqual([]);
  expect(order.findIndex(step => step.inFooter)).toBeGreaterThan(order.findIndex(step => step.inMore));
  await page.keyboard.press("Escape");
  await expect(page.locator("#moreOptions")).toBeHidden();
  await expect(page.locator("#moreOptionsButton")).toBeFocused();
  await page.locator("#moreOptionsButton").click();
  await expect(page.locator("#recordingName")).toBeFocused();
  await page.locator("#closeMoreOptions").click();
  await expect(page.locator("#moreOptionsButton")).toBeFocused();
});

test("Quality, Format and the device pickers give the focus back to their button when they close", async ({ page }) => {
  await popup(page, idle);
  for (const [button, panel, field] of [["#qualityButton", "#qualityPanel", "#frameRate"], ["#formatButton", "#formatPanel", "#recordingFormat"], ["#microphoneDeviceButton", "#microphoneDeviceMenu", "#microphoneDevice"]]) {
    // Escape
    await page.locator(button).click();
    await page.locator(field).focus();
    await page.keyboard.press("Escape");
    await expect(page.locator(panel)).toBeHidden();
    await expect(page.locator(button)).toBeFocused();
    // A click outside, on nothing that takes the focus
    await page.locator(button).click();
    await page.locator(field).focus();
    await page.locator(".brand-name").click();
    await expect(page.locator(panel)).toBeHidden();
    await expect(page.locator(button)).toBeFocused();
    await expect(page.locator(button)).toHaveAttribute("aria-expanded", "false");
  }
});

const tipInside = async (page, item) => {
  await item.hover();
  const tip = item.locator(".dock-tip");
  await expect(tip).toHaveCSS("opacity", "1");
  // The tip settles after its short transition.
  await page.waitForTimeout(250);
  const box = await tip.boundingBox(), area = await page.locator("#setupBody").boundingBox();
  const width = await page.evaluate(() => document.documentElement.clientWidth), height = await page.evaluate(() => innerHeight);
  return { left: box.x >= 0, right: box.x + box.width <= width, top: box.y >= Math.max(0, area.y), bottom: box.y + box.height <= Math.min(height, area.y + area.height) };
};
const inside = { left: true, right: true, top: true, bottom: true };

test("at 420×360 in French every dock tooltip stays inside the scroll area, below its button when there is no room above", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 360 });
  await popup(page, idle);
  await page.evaluate(() => window.__setLanguage("fr"));
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  for (const position of ["start", "end"]) {
    await page.locator("#sourceDock").evaluate((dock, block) => dock.scrollIntoView({ block }), position);
    for (const value of ["screen", "window", "tab", "area", "audio", "camera"])
      expect(await tipInside(page, dockItem(page, value)), `${value}, dock at the ${position}`).toEqual(inside);
  }
});

test("in the 320 px controls view every dock tooltip stays inside the window", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await popup(page, idle, { host: true });
  for (const value of ["screen", "window", "tab", "area", "audio", "camera"])
    expect(await tipInside(page, dockItem(page, value)), value).toEqual(inside);
});

test("at 420×360 the start shortcut shows beside the shutter without crowding the footer", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 360 });
  await popup(page, { ...idle, commandShortcuts: [{ name: "start-recording", shortcut: "Alt+Shift+R" }] });
  // The widest footer: the tab region adds the source-sound pill.
  await page.getByRole("radio", { name: "Ausgewählter Bereich" }).check();
  await expect(page.locator("#systemAudioControl")).toBeVisible();
  const shortcut = page.locator("#startShortcut");
  await expect(shortcut).toBeVisible();
  await expect(shortcut).toBeInViewport({ ratio: 1 });
  const key = await shortcut.boundingBox(), shutter = await page.locator("#startButton").boundingBox();
  expect(key.y + key.height / 2).toBeGreaterThan(shutter.y);
  expect(key.y + key.height / 2).toBeLessThan(shutter.y + shutter.height);
  for (const id of ["#microphoneControl", "#systemAudioControl", "#cameraControl", "#moreOptionsButton"]) {
    const pill = await page.locator(id).boundingBox();
    expect(pill.x >= key.x + key.width || pill.x + pill.width <= key.x, id).toBe(true);
  }
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.getElementById("actionArea").scrollWidth <= document.getElementById("actionArea").clientWidth])).toEqual([420, true]);
});

for (const scheme of ["light", "dark"]) {
  test(`the ${scheme} recording view: a live stage with timer and REC, then Pause, a round Stop and a small Delete`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await popup(page, { status: "recording", sourceMode: "screen", cameraAvailable: true, settings: { source: "screen", microphone: true, systemAudio: true } });
    const panel = page.locator("#recPanel");
    await expect(panel).toBeVisible();
    expect(await panel.evaluate(element => getComputedStyle(element).backgroundImage)).toContain("gradient");
    const box = await panel.boundingBox(), timer = await page.locator("#timer").boundingBox();
    expect(Math.abs(timer.x + timer.width / 2 - (box.x + box.width / 2))).toBeLessThan(2);
    expect(Math.abs(timer.y + timer.height / 2 - (box.y + box.height / 2))).toBeLessThan(12);
    const tag = panel.locator(".rec-tag");
    await expect(tag).toHaveText("REC");
    await expect(tag.locator("#recordingIndicator")).toBeVisible();
    expect(await page.locator("#recordingIndicator").evaluate(element => getComputedStyle(element).animationName)).not.toBe("none");
    // The live microphone and camera switches and their pickers stay.
    for (const id of ["#liveMicrophone", "#liveCamera", "#liveMicrophoneDevice", "#liveCameraDevice"]) await expect(page.locator(id)).toBeAttached();
    await expect(page.locator("#liveAudioPanel")).toBeVisible();
    const pause = page.locator("#pauseButton"), stop = page.locator("#stopButton"), discard = page.locator("#discardButton");
    for (const button of [pause, stop, discard]) expect((await button.boundingBox()).y).toBeGreaterThanOrEqual(box.y + box.height);
    const glass = await page.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--glass)"; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; });
    await expect(pause).toHaveCSS("background-color", glass);
    const round = await stop.boundingBox();
    expect(round.width).toBeGreaterThanOrEqual(64);
    expect(Math.abs(round.width - round.height)).toBeLessThan(1);
    await expect(stop).toHaveCSS("border-radius", "50%");
    expect(Math.abs(round.x + round.width / 2 - (box.x + box.width / 2))).toBeLessThan(2);
    const square = await stop.locator(".stop-square").boundingBox();
    expect(Math.abs(square.width - square.height)).toBeLessThan(1);
    await expect(stop).toHaveAccessibleName("Beenden und speichern");
    expect((await discard.boundingBox()).width).toBeLessThanOrEqual(44);
    await expect(discard).toHaveAccessibleName("Aufnahme verwerfen");
    await page.evaluate(() => window.__setExtensionState({ status: "paused" }));
    await expect(page.locator("#resumeButton")).toBeVisible();
    await expect(pause).toBeHidden();
  });
}

test("More options ends with a Feedback link that opens the feedback page", async ({ page }) => {
  await popup(page, idle);
  await openMoreOptions(page);
  const link = page.locator("#moreOptions a[data-feedback]");
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "feedback.html");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link.locator(".i")).toHaveCount(1);
  expect(await link.evaluate(element => [...document.querySelectorAll("#moreOptions a, #moreOptions button, #moreOptions input, #moreOptions select")].filter(node => node.checkVisibility()).at(-1) === element)).toBe(true);
});

// Review fixes: long shortcut, warning focus and previews, hidden tooltips, REC contrast, Save to.
const clipped = page => page.evaluate(() => {
  const footer = document.getElementById("actionArea").getBoundingClientRect(), width = document.documentElement.clientWidth;
  const parts = ["#microphoneControl .pill-name", "#systemAudioControl .pill-name", "#cameraControl .pill-name", "#moreOptionsButton .pill-name", "#startButton", "#startShortcut"];
  return parts.flatMap(selector => {
    const element = document.querySelector(selector);
    if (!element?.checkVisibility()) return [];
    const box = element.getBoundingClientRect();
    const out = box.left < Math.max(0, footer.left) - 0.5 || box.right > Math.min(width, footer.right) + 0.5;
    const cut = element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).textOverflow !== "ellipsis";
    return out || cut ? [selector] : [];
  });
});

for (const height of [360, 440]) {
  test(`at 420×${height} a long start shortcut never clips the footer, in every language`, async ({ page }) => {
    await page.setViewportSize({ width: 420, height });
    await popup(page, { ...idle, commandShortcuts: [{ name: "start-recording", shortcut: "Ctrl+Shift+PageDown" }] });
    await page.getByRole("radio", { name: "Ausgewählter Bereich" }).check();
    await expect(page.locator("#systemAudioControl")).toBeVisible();
    for (const language of ["de", "en", "fr", "es"]) {
      await page.evaluate(language => window.__setLanguage(language), language);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      expect(await clipped(page), language).toEqual([]);
      // The key's full text stays readable on hover and to screen readers.
      await expect(page.locator("#startShortcut")).toHaveAttribute("title", "Ctrl+Shift+PageDown");
      const [key, shutter] = [await page.locator("#startShortcut").boundingBox(), await page.locator("#startButton").boundingBox()];
      expect(key.x >= shutter.x + shutter.width || key.y >= shutter.y + shutter.height, language).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), language).toBe(420);
    }
  });
}

test("the sound warning closes an open picker, so one Escape returns to Start, and cancelling restores the camera picture", async ({ page }) => {
  await popup(page, { ...idle, mediaPermissions: { microphone: "granted", camera: "granted" },
    captureSettings: { source: "camera", microphone: false, systemAudio: true, microphoneReminder: true } });
  await page.getByRole("radio", { name: "Nur Kamera" }).check();
  await expect(page.locator("#stage")).toHaveAttribute("data-live", "camera");
  await page.locator("#cameraDeviceButton").click();
  await expect(page.locator("#cameraDeviceMenu")).toBeVisible();
  await page.locator("#startButton").focus();
  await page.keyboard.press("Space");
  await expect(page.locator("#microphoneReminderPanel")).toBeVisible();
  await expect(page.locator("#cameraDeviceMenu")).toBeHidden();
  await expect(page.locator("#cameraDeviceButton")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");
  await expect(page.locator("#microphoneReminderPanel")).toBeHidden();
  await expect(page.locator("#startButton")).toBeFocused();
  await expect(page.locator("#stage")).toHaveAttribute("data-live", "camera");
  expect(await liveStreams(page)).toBe(1);
  // The Cancel button restores it the same way.
  await page.keyboard.press("Space");
  await expect(page.locator("#microphoneReminderPanel")).toBeVisible();
  await expect(page.locator("#stage")).not.toHaveAttribute("data-live", /.+/);
  await page.locator("#cancelMicrophoneButton").click();
  await expect(page.locator("#startButton")).toBeFocused();
  await expect(page.locator("#stage")).toHaveAttribute("data-live", "camera");
  expect(await liveStreams(page)).toBe(1);
  expect(await page.evaluate(() => window.__extensionMessages.some(message => message.type === "START_RECORDING"))).toBe(false);
});

for (const [width, host] of [[320, true], [420, false]]) {
  test(`at ${width} px a hidden dock tooltip never makes the setup scroll sideways, in every language`, async ({ page }) => {
    await page.setViewportSize({ width, height: 360 });
    await popup(page, idle, { host });
    const wide = () => page.evaluate(() => [...document.querySelectorAll(".scroll, #setupBody, #settingsForm, html")]
      .filter(element => element.scrollWidth > element.clientWidth).map(element => element.id || element.className || element.tagName));
    for (const language of ["de", "en", "fr", "es"]) {
      await page.evaluate(language => window.__setLanguage(language), language);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      // Before any hover, and again after the tooltips were shown and hidden.
      await expect.poll(wide, { message: `${language}, untouched` }).toEqual([]);
      for (const value of ["screen", "camera"]) await dockItem(page, value).hover();
      await page.locator(".brand-name").hover();
      await page.waitForTimeout(250);
      expect(await wide(), `${language}, after a hover`).toEqual([]);
    }
  });
}

test("the light REC label keeps AA contrast", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await popup(page, { status: "recording", sourceMode: "screen", settings: { source: "screen", microphone: true, systemAudio: true } });
  const { text, layers } = await colorsBehind(page.locator(".rec-tag"));
  expect(contrast(text, ...layers)).toBeGreaterThanOrEqual(4.5);
});

for (const width of [420, 320]) {
  test(`at ${width} px all four save places fit in Save to, each with its tooltip, in every language`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 });
    await popup(page, { ...idle, manifest: googleManifest, cloud: cloudStatus(true, true) }, { host: width === 320 });
    for (const language of ["de", "en", "fr", "es"]) {
      await page.evaluate(language => window.__setLanguage(language), language);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      const card = await page.locator(".save-card").boundingBox();
      const tiles = page.locator("#saveDestinations .dest:not([hidden])");
      await expect(tiles).toHaveCount(4);
      for (const tile of await tiles.all()) {
        const icon = await tile.locator("img, .i").first().boundingBox();
        expect(icon.x >= card.x && icon.x + icon.width <= card.x + card.width, language).toBe(true);
        await expect(tile.locator(".dest-tip b")).not.toBeEmpty();
      }
    }
  });
}

for (const scheme of ["light", "dark"]) {
  test(`in ${scheme} OneDrive and Google Drive take the theme's icon color, and the settings row stays slim`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 420, height: 600 });
    await popup(page, { ...idle, manifest: googleManifest, cloud: cloudStatus(true, true) });
    await page.getByRole("radio", { name: "Dieser Browser-Tab" }).check();
    await expect(page.locator("#saveDestinations img")).toHaveCount(0);
    const colors = await page.locator("#saveDestinations .dest:not([hidden])").evaluateAll(tiles => tiles.map(tile => {
      const icon = tile.querySelector(".i");
      return { value: tile.querySelector("input").value, icon: getComputedStyle(icon).backgroundColor, text: getComputedStyle(tile).color };
    }));
    expect(colors.map(color => color.value)).toEqual(["folder", "local", "onedrive", "gdrive"].filter(value => colors.some(color => color.value === value)));
    for (const color of colors) expect(color.icon, color.value).toBe(color.text);
    for (const card of await page.locator(".quick-row > .quick-card").all()) expect((await card.boundingBox()).height).toBeLessThanOrEqual(50);
    await expect(page.locator("#qualityButton .quick-label")).toHaveCSS("text-transform", "none");
  });
}

test("without a Google client, Save to leaves Google Drive out, as before", async ({ page }) => {
  await popup(page, { ...idle, cloud: cloudStatus(false, true) });
  await expect(page.locator('input[name="saveDestination"][value="gdrive"]').locator("xpath=..")).toBeHidden();
  await expect(page.locator('input[name="saveDestination"][value="onedrive"]').locator("xpath=..")).toBeVisible();
});

// Second review: hidden host previews, the 320 px header and Save to tips, picker focus, Delete confirmation.
for (const [name, source] of [["camera-only", "camera"], ["audio-only", "audio"]]) {
  test(`after a ${name} recording the hidden capture host opens no microphone or camera preview`, async ({ page }) => {
    await popup(page, { status: "recording", sourceMode: source, hostOnly: true, controlsHidden: true, mediaPermissions: { microphone: "granted", camera: "granted" },
      settings: { source, audioOnly: source === "audio", microphone: true, systemAudio: true }, captureSettings: { source, audioOnly: source === "audio", microphone: true, systemAudio: true } }, { host: true });
    await page.evaluate(() => window.__setExtensionState({ status: "idle", hostOnly: true, controlsHidden: true, recordingId: null }));
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => window.__mediaRequests)).toEqual([]);
    expect(await liveStreams(page)).toBe(0);
  });
}

// Overlapping boxes, or text cut off without an ellipsis that shows all of it.
const crowdedHeader = page => page.evaluate(() => {
  const box = id => document.querySelector(id).getBoundingClientRect();
  const overlap = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const parts = [".brand-name", "#modeTabs", "#libraryButton", "#settingsButton"];
  const overlaps = parts.flatMap((a, index) => parts.slice(index + 1).filter(b => overlap(box(a), box(b))).map(b => `${a} × ${b}`));
  const cut = ["#recordTab > span:last-child", "#screenshotTab > span:last-child", "#qualityValue", "#formatValue", ".brand-name"]
    .filter(id => { const element = document.querySelector(id); return element.scrollWidth > element.clientWidth + 0.5; });
  return [...overlaps, ...cut];
});

test("from 320 to 420 px the header and settings row fit without overlap or cut text, in every language", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await popup(page, idle, { host: true });
  await page.getByRole("radio", { name: "Dieser Browser-Tab" }).check();
  // Also just above the narrow layout, where French mode labels were cut at 400 px.
  for (const width of [320, 360, 398, 399, 400, 402, 405, 408, 410, 414, 420]) {
    await page.setViewportSize({ width, height: 600 });
    for (const language of ["de", "en", "fr", "es"]) {
      await page.evaluate(language => window.__setLanguage(language), language);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      await expect(page.locator("#qualityValue")).toHaveText("1080p");
      expect(await crowdedHeader(page), `${width} px, ${language}`).toEqual([]);
    }
  }
  await page.setViewportSize({ width: 320, height: 600 });
  // The switch below the logo row comes after the header buttons, as it is seen.
  await expect(page.locator("#appHeading")).toHaveAttribute("data-wrap", "");
  await page.locator("#settingsButton").focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("#recordTab")).toBeFocused();
});

test("wrapped French screenshot label can use spare width from the shorter recording label", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await popup(page, idle, { host: true });
  await page.evaluate(() => window.__setLanguage("fr"));
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  // Exercise wider glyph metrics even on hosts with narrow system fonts.
  await page.addStyleTag({ content: "#screenshotTab > span:last-child { letter-spacing: 1.6px }" });
  await expect(page.locator("#appHeading")).toHaveAttribute("data-wrap", "");
  expect(await crowdedHeader(page)).toEqual([]);
  const tabs = await page.locator("#modeTabs button").evaluateAll(items => items.map(item => item.getBoundingClientRect().width));
  expect(tabs[1]).toBeGreaterThan(tabs[0]);
});

test("French mode labels still fit after only the window height changes", async ({ page }) => {
  await page.setViewportSize({ width: 414, height: 360 });
  await popup(page, idle, { host: true });
  await page.evaluate(() => window.__setLanguage("fr"));
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  for (const width of [411, 414, 418]) {
    await page.setViewportSize({ width, height: 360 });
    await page.setViewportSize({ width, height: 600 });
    await expect.poll(() => crowdedHeader(page), `${width} px`).toEqual([]);
  }
});

test("a focused mode tab keeps the focus when the header is measured again", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await popup(page, idle, { host: true });
  await page.evaluate(() => window.__setLanguage("fr"));
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await page.locator("#recordTab").focus();
  await page.setViewportSize({ width: 330, height: 360 });
  await expect(page.locator("#appHeading")).toHaveAttribute("data-wrap", "");
  await expect(page.locator("#recordTab")).toBeFocused();
  await page.evaluate(() => window.__setLanguage("de"));
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.locator("#recordTab")).toBeFocused();
});

test("at 320×360 Quality opened from the keyboard keeps its focused field in view", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await popup(page, idle, { host: true });
  await page.evaluate(() => window.__setLanguage("es"));
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await page.getByRole("radio", { name: /pestaña/i }).first().check();
  await page.locator("#qualityButton").focus();
  await page.keyboard.press("Enter");
  const field = page.locator("#qualityPanel").locator("select, input, button").first();
  await expect(field).toBeFocused();
  await expect.poll(async () => {
    const box = await field.boundingBox(), area = await page.locator("#setupBody").boundingBox();
    return box.y >= area.y - 0.5 && box.y + box.height <= area.y + area.height + 0.5;
  }).toBe(true);
});

test("keyboard pickers stay clear of the footer after the opening animation", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await popup(page, idle, { host: true });
  await page.evaluate(() => window.__setLanguage("es"));
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await page.getByRole("radio", { name: /pestaña/i }).first().check();
  for (const picker of ["quality", "format"]) {
    await page.locator(`#${picker}Button`).focus();
    await page.keyboard.press("Enter");
    const panel = page.locator(`#${picker}Panel`);
    const field = panel.locator("select, input, button").first();
    await expect(field).toBeFocused();
    await panel.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    await expect.poll(() => field.evaluate(element => {
      const area = document.getElementById("setupBody").getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      return Math.min(rect.top - area.top, area.bottom - rect.bottom);
    }), picker).toBeGreaterThanOrEqual(-0.5);
    await page.keyboard.press("Escape");
  }
});

const destTipInside = async (page, tile) => {
  await tile.hover();
  const tip = tile.locator(".dest-tip");
  await expect(tip).toHaveCSS("opacity", "1");
  await page.waitForTimeout(250);
  const box = await tip.boundingBox(), area = await page.locator("#setupBody").boundingBox();
  const width = await page.evaluate(() => document.documentElement.clientWidth), height = await page.evaluate(() => innerHeight);
  return { left: box.x >= 0, right: box.x + box.width <= width, top: box.y >= Math.max(0, area.y), bottom: box.y + box.height <= Math.min(height, area.y + area.height) };
};

for (const [height, languages] of [[600, ["de", "en", "fr", "es"]], [360, ["de"]]]) {
  test(`in the 320×${height} controls view every Save to tooltip stays inside the scroll area`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height });
    await popup(page, { ...idle, manifest: googleManifest, cloud: cloudStatus(true, true) }, { host: true });
    for (const language of languages) {
      await page.evaluate(language => window.__setLanguage(language), language);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      await page.locator(".save-card").scrollIntoViewIfNeeded();
      for (const tile of await page.locator("#saveDestinations .dest:not([hidden])").all())
        expect(await destTipInside(page, tile), `${language}, ${await tile.locator("input").getAttribute("value")}`).toEqual(inside);
    }
  });
}

test("a picker opened from the keyboard takes the focus to its first field next, and Escape returns it", async ({ page }) => {
  await popup(page, idle);
  for (const [button, field] of [["#microphoneDeviceButton", "#microphoneDevice"], ["#cameraDeviceButton", "#cameraDevice"], ["#qualityButton", "#resolution"], ["#formatButton", "#recordingFormat"]]) {
    await page.locator(button).focus();
    await page.keyboard.press("Enter");
    // Either the focus moves into the picker at once, or Tab from its button leads there.
    if (await page.locator(button).evaluate(element => element === document.activeElement)) await page.keyboard.press("Tab");
    await expect(page.locator(field), button).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(button)).toBeFocused();
  }
});

test("in the 320 px controls view the Delete confirmation has the transport row to itself", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await popup(page, { status: "paused", sourceMode: "tab", settings: { source: "tab", microphone: true, systemAudio: true } }, { host: true });
  await page.locator("#discardButton").click();
  const discard = page.locator("#discardButton");
  await expect(discard).toHaveAttribute("data-armed", "true");
  const box = await discard.boundingBox(), row = await page.locator(".transport").boundingBox();
  expect(box.width).toBeGreaterThan(row.width - 2);
  expect(await discard.evaluate(element => element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().height <= 50.5)).toBe(true);
});

// Third review: the shutter keeps its own room, Quality keeps its label in view, Stop stays centred.
// Other controls whose box meets the shutter's, and points just inside its ring that hit something else.
const crowdedShutter = page => page.evaluate(() => {
  const shutter = document.getElementById("startButton"), box = shutter.getBoundingClientRect();
  const overlap = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const others = [...document.querySelectorAll("#actionArea :is(button, input, select, label, a, kbd)")]
    .filter(element => element !== shutter && !shutter.contains(element) && element.checkVisibility() && overlap(box, element.getBoundingClientRect()))
    .map(element => element.id || element.closest("[id]").id);
  const x = box.left + box.width / 2, y = box.top + box.height / 2, radius = box.width / 2 - 3;
  const missed = Array.from({ length: 16 }, (_, index) => index * 22.5)
    .filter(angle => !shutter.contains(document.elementFromPoint(x + radius * Math.cos(angle * Math.PI / 180), y + radius * Math.sin(angle * Math.PI / 180))))
    .map(angle => `ring at ${angle}°`);
  return [...others, ...missed];
});

for (const height of [360, 440]) {
  test(`from 320 to 420 px at height ${height} no control overlaps the shutter, for every source and language`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height });
    await popup(page, { ...idle, commandShortcuts: [{ name: "start-recording", shortcut: "Alt+Shift+R" }] }, { host: true });
    for (const width of [320, 340, 360, 380, 400, 420]) {
      await page.setViewportSize({ width, height });
      for (const language of ["de", "en", "fr", "es"]) {
        await page.evaluate(language => window.__setLanguage(language), language);
        await expect(page.locator("html")).toHaveAttribute("lang", language);
        for (const source of ["screen", "window", "tab", "area", "audio", "camera"]) {
          await page.locator(`input[name="source"][value="${source}"]`).check();
          await expect(page.locator("#startButton")).toBeEnabled();
          expect(await crowdedShutter(page), `${width}×${height}, ${language}, ${source}`).toEqual([]);
        }
      }
    }
  });
}

test("in the 320×360 controls view a click on the shutter's ring of the French Area footer starts, not the camera", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await popup(page, idle, { host: true });
  await page.evaluate(() => window.__setLanguage("fr"));
  await page.locator('input[name="source"][value="area"]').check();
  const box = await page.locator("#startButton").boundingBox();
  await page.mouse.click(box.x + box.width - 5, box.y + box.height / 2);
  await expect(page.locator("#camera")).not.toBeChecked();
  await expect.poll(() => page.evaluate(() => window.__extensionMessages.some(message => message.type === "START_RECORDING"))).toBe(true);
});

test("in the 320×360 controls view a mouse click on Quality keeps its label in view and shows as much of the panel as fits", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await popup(page, idle, { host: true });
  await page.locator("#qualityButton").scrollIntoViewIfNeeded();
  await page.locator("#qualityButton").click();
  await expect(page.locator("#qualityPanel")).toBeVisible();
  await expect(page.locator("#resolution")).toBeFocused();
  await page.waitForTimeout(300);
  const [area, opener, panel] = await Promise.all(["#setupBody", "#qualityButton", "#qualityPanel"].map(id => page.locator(id).boundingBox()));
  const visibleTop = Math.max(0, area.y), visibleBottom = Math.min(360, area.y + area.height);
  expect(opener.y, "Quality stays in view").toBeGreaterThanOrEqual(visibleTop - 0.5);
  expect(opener.y + opener.height).toBeLessThanOrEqual(visibleBottom + 0.5);
  // The panel shows whole, or the setup scrolled as far as the opener allows.
  expect(panel.y + panel.height <= visibleBottom + 0.5 || opener.y <= visibleTop + 12, "as much of the panel as fits").toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator("#qualityButton")).toBeFocused();
});

test("in the 320×360 controls view Stop stays centred under the timer when the recording pauses, in every language", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await popup(page, { status: "recording", sourceMode: "tab", settings: { source: "tab", microphone: true, systemAudio: true } }, { host: true });
  const centre = async id => { const box = await page.locator(id).boundingBox(); return box.x + box.width / 2; };
  for (const language of ["de", "en", "fr", "es"]) {
    await page.evaluate(language => window.__setLanguage(language), language);
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    for (const status of ["recording", "paused"]) {
      await page.evaluate(status => window.__setExtensionState({ status }), status);
      await expect(page.locator(status === "paused" ? "#resumeButton" : "#pauseButton")).toBeVisible();
      expect(Math.abs(await centre("#stopButton") - await centre("#timer")), `${language}, ${status}`).toBeLessThan(2);
    }
  }
});
