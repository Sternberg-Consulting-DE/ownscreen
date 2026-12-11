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
