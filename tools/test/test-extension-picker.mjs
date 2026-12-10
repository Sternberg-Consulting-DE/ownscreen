// Exercise Chrome's actual picker cancellation without acquiring any media.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { attachActionPopup } from "./extension-popup-driver.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { version } = JSON.parse(await readFile(join(project, "chrome-extension", "manifest.json"), "utf8"));
const profile = await mkdtemp(join(tmpdir(), "recorder-picker-cancel-"));
const server = createServer((_request, response) => response.end("<title>Picker cancellation fixture</title><p>Local test only.</p>"));
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const fixtureUrl = `http://127.0.0.1:${server.address().port}/`;
const report = { time: new Date().toISOString(), extensionVersion: version, status: "running", noMediaAcquired: true, results: [] };
let context;
try {
  const extension = join(project, "chrome-extension");
  context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--enable-unsafe-extension-debugging", "--auto-reject-capture"] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const id = new URL(worker.url()).hostname;
  await worker.evaluate(() => new Promise((resolve, reject) => {
    const until = Date.now() + 10000;
    const poll = () => chrome.action.onClicked.hasListeners() ? resolve() : Date.now() >= until ? reject(new Error("Toolbar did not initialize")) : setTimeout(poll, 25);
    poll();
  }));
  const fixture = context.pages()[0];
  await fixture.goto(fixtureUrl);
  const probe = await context.newPage(); await probe.goto(`chrome-extension://${id}/editor.html`);
  const cdp = await context.browser().newBrowserCDPSession();
  const { targetInfos } = await cdp.send("Target.getTargets", { filter: [{}] });
  const target = targetInfos.find(target => target.type === "tab" && target.url === fixtureUrl);
  assert.ok(target);
  const open = async () => {
    const popups = await worker.evaluate(() => chrome.runtime.getContexts({ contextTypes: ["POPUP"] }));
    if (!popups.length) {
      await fixture.bringToFront();
      await cdp.send("Extensions.triggerAction", { id, targetId: target.targetId });
    }
    const popup = await attachActionPopup(cdp, id);
    await popup.waitForLoadState();
    await popup.waitForFunction(() => document.body.style.visibility === "visible");
    await popup.waitForFunction(() => innerWidth === 320 && innerHeight >= Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue("--popup-height")));
    return popup;
  };
  let page = await open();
  assert.equal(await page.evaluate(() => document.getElementById("startButton").disabled), true);
  const denied = await probe.evaluate(() => chrome.runtime.sendMessage({ target: "background", type: "START_RECORDING", options: {} }));
  assert.equal(denied.ok, false);
  report.missingSourceRejected = true;
  for (const source of ['tab', 'window', 'screen']) {
    page = await open();
    await page.locator(`input[name=source][value=${source}]`).check();
    await page.locator("#microphone").uncheck();
    await page.locator("#settingsButton").click();
    await page.locator("#systemAudio").uncheck();
    await page.locator("#microphoneReminder").uncheck();
    await page.locator("#closeSettingsButton").click();
    await page.locator("#startButton").click();
    const until = Date.now() + 30000;
    while (true) {
      const { state } = await probe.evaluate(() => chrome.runtime.sendMessage({ target: "background", type: "GET_STATE" }));
      if (state.status === "idle" && state.settings?.source === source && !state.popupHidden && state.notice?.includes("abgebrochen")) break;
      if (Date.now() >= until) throw new Error("Chrome picker did not return to idle after cancellation");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const result = await probe.evaluate(async () => ({
      state: (await chrome.runtime.sendMessage({ target: "background", type: "GET_STATE" })).state,
      records: (await chrome.runtime.sendMessage({ target: "background", type: "GET_RECORDINGS" })).recordings.length,
      badge: await chrome.action.getBadgeText({}),
    }));
    assert.equal(result.state.sourceReady, false);
    assert.equal(result.state.popupHidden, false);
    assert.equal(result.records, 0);
    assert.equal(result.badge, "");
    const hostInfo = await worker.evaluate(async () => {
      const values = await chrome.storage.session.get(["controlsTabId", "controlsHostMode", "controlsWindowId"]);
      return { ...values, tab: await chrome.tabs.get(values.controlsTabId) };
    });
    assert.equal(hostInfo.controlsHostMode, "tab");
    assert.equal(hostInfo.controlsWindowId, undefined);
    assert.equal(hostInfo.tab.active, false);
    const host = context.pages().find(candidate => candidate.url() === 'chrome-extension://' + id + '/controls.html');
    assert.ok(host);
    assert.equal(await host.evaluate(() => document.body.style.visibility), "hidden");
    const retry = await open();
    await retry.locator(`input[name=source][value=${source}]`).check();
    assert.equal(await retry.evaluate(() => document.getElementById("startButton").disabled), false);
    report.results.push({ source, status: "idle", recordings: 0, retryEnabled: true, startClicks: 1, duplicateSetupVisible: false });
  }
  report.status = "passed";
} catch (error) {
  report.status = "failed"; report.error = error.stack;
  report.state = await context?.serviceWorkers()[0]?.evaluate(() => chrome.storage.session.get('captureState'));
  report.diagnostics = await Promise.all((context?.pages() || []).filter(page => page.url().includes('/controls.html')).map(page => page.evaluate(() => ({
    visibility: document.body.style.visibility, status: document.body.dataset.status,
    startDisabled: document.getElementById('startButton')?.disabled, selectedSource: document.querySelector('input[name=source]:checked')?.value,
    message: document.getElementById('message')?.textContent, activeMessage: document.getElementById('activeMessage')?.textContent,
  }))));
  process.exitCode = 1;
} finally {
  await context?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
  await writeFile(join(project, "verification", `extension-cancel-${version}.json`), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
