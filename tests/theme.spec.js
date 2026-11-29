import { test, expect } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const themeKey = "screenrecorder-theme";
const root = fileURLToPath(new URL("..", import.meta.url));
const recording = { filename: "theme-fixture.webm", displayName: "Planning meeting", mediaType: "video", bytes: 1000, createdAt: "2026-10-30T10:00:00Z", visibility: "private" };
const transcript = { text: "We agreed to review the proposal. Jonathan will check the budget.", segments: [{ start: 0, end: 1.5, text: "We agreed to review the proposal." }, { start: 1.5, end: 3, text: "Jonathan will check the budget." }] };
const analysis = { title: "Proposal planning", summary: "The team agreed to review the proposal and budget.", keyPoints: ["The proposal needs a review."], actionItems: ["Jonathan: check the budget."], chapters: [{ start: 1.5, title: "Budget review" }], createdAt: "2026-10-30T10:00:00Z" };
const image = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=teal:s=32x24", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"]);
const video = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=teal:s=160x90:r=10", "-t", "3", "-c:v", "libvpx", "-threads", "2", "-f", "webm", "pipe:1"]);

async function ready(page) {
  await page.goto("/");
  await expect(page.locator("#statusText")).toHaveText("Ready");
}

async function expectTheme(page, preference, resolved) {
  await expect(page.locator("html")).toHaveAttribute("data-theme-preference", preference);
  await expect(page.locator("html")).toHaveAttribute("data-theme", resolved);
  expect(await page.evaluate(() => ({ preference: RecorderTheme.preference, resolved: RecorderTheme.resolved }))).toEqual({ preference, resolved });
  expect(await page.locator("html").evaluate(node => getComputedStyle(node).colorScheme)).toBe(resolved);
}

// Compute foreground/background contrast from the rendered ancestor stack,
// including alpha backgrounds. These selected controls use solid fills.
async function expectContrast(page, selectors) {
  for (const selector of selectors) {
    const element = page.locator(selector).first();
    await expect(element, selector).toBeVisible();
    await element.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))));
    const result = await element.evaluate(node => {
      const parse = value => {
        const channels = value.match(/[\d.]+/g)?.map(Number) || [];
        return [channels[0] || 0, channels[1] || 0, channels[2] || 0, channels[3] ?? 1];
      };
      const over = (top, bottom) => [...top.slice(0, 3).map((n, i) => n * top[3] + bottom[i] * (1 - top[3])), 1];
      const ancestors = [];
      for (let parent = node; parent; parent = parent.parentElement) ancestors.unshift(parent);
      let background = [255, 255, 255, 1];
      for (const parent of ancestors) background = over(parse(getComputedStyle(parent).backgroundColor), background);
      const style = getComputedStyle(node), foreground = over(parse(style.color), background);
      const luminance = color => color.slice(0, 3).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
      const a = luminance(foreground), b = luminance(background);
      return { ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05), foreground: style.color, background, opacity: style.opacity };
    });
    expect(result.opacity, `${selector} must be an enabled text sample`).toBe("1");
    expect(result.ratio, `${selector}: ${JSON.stringify(result)}`).toBeGreaterThanOrEqual(4.5);
  }
}

async function expectFits(page, dialogSelector) {
  const width = page.viewportSize().width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  if (dialogSelector) {
    const dialog = page.locator(dialogSelector), box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  }
}

async function installDialogFixtures(page) {
  const providerPosts = [];
  await page.route("**/api/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() !== "GET") {
      providerPosts.push({ path, method: request.method() });
      return route.fulfill({ status: 503, json: { error: "Theme fixture does not run providers or modify media" } });
    }
    if (path === "/api/auth/session") return route.fulfill({ json: { authEnabled: false, configured: true, authenticated: true, allowedDomain: "sternberg-consulting.com", transcriptionConfigured: true, canCreateTranscripts: true, canDownloadTranscripts: true } });
    if (path === "/api/contacts") return route.fulfill({ json: { contacts: [{ id: "fixture-contact", name: "Alex Example", email: "alex@sternberg-consulting.com" }] } });
    if (path === "/api/users") return route.fulfill({ json: { users: [{ name: "Alex Example", email: "alex@sternberg-consulting.com" }], allowedDomain: "sternberg-consulting.com" } });
    if (path === "/api/recordings") return route.fulfill({ json: { recordings: [recording], nextCursor: null } });
    if (path === "/api/ai/config") return route.fulfill({ json: { provider: "openrouter", model: "openai/gpt-4.1-mini", configured: false, transcriptionConfigured: true } });
    if (path.endsWith("/ai")) return route.fulfill({ json: { analysis } });
    if (path.endsWith("/share")) return route.fulfill({ json: { share: null, shares: [] } });
    if (path.endsWith("/transcript.json")) return route.fulfill({ json: transcript });
    if (path.endsWith("/media")) return route.fulfill({ body: video, contentType: "video/webm" });
    return route.continue();
  });
  return providerPosts;
}

for (const scheme of ["light", "dark"]) {
  test(`default System follows Chrome ${scheme} and updates while the page remains open`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await ready(page);
    await expectTheme(page, "system", scheme);
    expect(await page.evaluate(key => localStorage.getItem(key), themeKey)).toBeNull();
    await expectContrast(page, ["h1", "#statusText", "#settingsButton", "#sourceButton"]);
    await page.screenshot({ path: `artifacts/ScreenRecorder-Web-${scheme}.png`, fullPage: true });
    const opposite = scheme === "light" ? "dark" : "light";
    await page.emulateMedia({ colorScheme: opposite });
    await expectTheme(page, "system", opposite);
    await expectContrast(page, ["h1", "#statusText", "#settingsButton", "#sourceButton"]);
  });
}

test("Appearance choices persist through reload and returning to System resumes live Chrome preference", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await ready(page);
  for (const value of ["light", "dark"]) {
    await page.locator("#settingsButton").click();
    await page.locator("#appearanceTheme").selectOption(value);
    await expectTheme(page, value, value);
    await page.emulateMedia({ colorScheme: value === "light" ? "dark" : "light" });
    await expectTheme(page, value, value);
    await page.reload();
    await expectTheme(page, value, value);
    await page.locator("#settingsButton").click();
    await expect(page.locator("#appearanceTheme")).toHaveValue(value);
    await page.locator("#settingsBackButton").click();
  }
  await page.locator("#settingsButton").click();
  await page.locator("#appearanceTheme").selectOption("system");
  await expectTheme(page, "system", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expectTheme(page, "system", "dark");
  await page.reload();
  await expectTheme(page, "system", "dark");
});

test("manual preference and reset synchronize across browser tabs", async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await ready(page);
  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: "dark" });
  await ready(other);
  await page.locator("#settingsButton").click();
  await page.locator("#appearanceTheme").selectOption("dark");
  await expectTheme(other, "dark", "dark");
  await other.locator("#settingsButton").click();
  await other.locator("#appearanceTheme").selectOption("light");
  await expectTheme(page, "light", "light");
  await other.locator("#appearanceTheme").selectOption("system");
  await expectTheme(page, "system", "light");
  await expectTheme(other, "system", "dark");
  await other.evaluate(key => localStorage.removeItem(key), themeKey);
  await expectTheme(page, "system", "light");
  await other.close();
});

for (const scheme of ["light", "dark"]) {
  test(`Settings, private Share, AI and transcript stay readable in ${scheme} at desktop and 390px`, async ({ page, browserName }) => {
    const providerPosts = await installDialogFixtures(page);
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1366, height: 900 });
    await ready(page);
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expectFits(page);
      await page.locator("#settingsButton").click();
      await expect(page.locator("#saveContactButton")).toBeEnabled();
      await expectContrast(page, ["#settingsViewTitle", "#settingsView .contacts-intro", "#appearanceTheme", "#contactName", "#saveContactButton", "#contactsList .contact-person span"]);
      await expectFits(page, "#settingsView");
      if (width === 1366) await page.screenshot({ path: `artifacts/ScreenRecorder-Settings-${scheme}.png` });
      await page.locator("#settingsBackButton").click();
      await page.evaluate(item => {
        state.lastRecording = item; state.lastBlob = new Blob(["fixture"], { type: "video/webm" }); state.lastDisplayName = item.displayName;
        document.getElementById("resultPanel").hidden = false; setControls();
      }, recording);
      await page.locator("#resultShareButton").click();
      await expect(page.locator("#createShareButton")).toBeEnabled();
      await expectContrast(page, ["#shareDialogTitle", "#shareDialog .share-intro", "#shareDialog .share-access-card small", "#createShareButton"]);
      await page.getByRole("radio", { name: "Selected people", exact: false }).check();
      await page.locator("#sharePeopleSearch").fill("Alex");
      await expect(page.locator("#sharePeopleList")).toContainText("Alex Example");
      await expectContrast(page, ["#shareAccessHint", "#sharePeopleSearch"]);
      await expectFits(page, "#shareDialog");
      await page.locator('#shareDialog [aria-label="Close"]').click();
      await page.evaluate(item => window.RecorderAI.open(item), recording);
      await expect(page.locator("#aiDialog")).toHaveAttribute("aria-busy", "false");
      await expect(page.locator("#aiAnalysis")).toContainText("Proposal planning");
      if (!(await page.locator("#aiConnectionDetails").evaluate(node => node.open))) await page.locator("#aiConnectionDetails > summary").click();
      await expectContrast(page, ["#aiConnection strong", "#aiConnection span", "#aiConnection p", "#aiRefreshConnection"]);
      await page.locator("#aiConnectionDetails > summary").click();
      await expectContrast(page, ["#aiDialogTitle", "#aiRecordingName", "#aiDisclosure", "#aiAnalysis h3", "#aiAnalysis .ai-prose", "#aiAnalysis .ai-generated", "#aiCopyAnalysis"]);
      await expectFits(page, "#aiDialog");
      // Safari loads only the metadata of a paused video until it is played, so it stops at readyState 1.
      if (browserName !== "webkit") await expect.poll(() => page.locator("#aiVideo").evaluate(node => node.readyState)).toBeGreaterThanOrEqual(2);
      if (width === 1366) await page.screenshot({ path: `artifacts/ScreenRecorder-AI-${scheme}.png` });
      else await page.screenshot({ path: `artifacts/ScreenRecorder-AI-${scheme}-mobile.png` });
      await page.locator("#aiTabTranscript").click();
      await expect(page.locator("#aiTranscript")).toContainText("Jonathan will check the budget.");
      await expectContrast(page, ["#aiPanelTranscript .ai-hint", "#aiCreateTranscript", "#aiTranscriptFormats a", "#aiTranscript .ai-time-link"]);
      await expectFits(page, "#aiDialog");
      await page.locator("#aiClose").click();
      await page.evaluate(filename => window.showTranscript(filename), recording.filename);
      await expect(page.locator("#transcriptSegments")).toContainText("Jonathan will check the budget.");
      await expectContrast(page, ["#transcriptDialogTitle", "#transcriptSearch", "#regenerateTranscript", "#transcriptSegments .transcript-segment"]);
      await expectFits(page, "#transcriptDialog");
      await page.locator('#transcriptDialog [aria-label="Close"]').click();
      await page.evaluate(() => { document.getElementById("resultPanel").hidden = true; state.lastRecording = null; state.lastBlob = null; setControls(); });
    }
    expect(providerPosts).toEqual([]);
  });
}

test("real password-protected public share follows Chrome themes at 390px", async ({ page, request }) => {
  const upload = await request.post("/api/screenshots", { headers: { "content-type": "image/png", "x-recording-extension": "png", "x-recording-name": "Synthetic theme fixture" }, data: image });
  expect(upload.status(), await upload.text()).toBe(201);
  const { filename } = await upload.json();
  try {
    const shared = await request.post(`/api/recordings/${filename}/share`, { data: { password: "fixture-password-only", includeTranscript: false } });
    expect(shared.status(), await shared.text()).toBe(201);
    const { shareUrl } = await shared.json();
    await page.setViewportSize({ width: 390, height: 844 });
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(shareUrl);
      await expectTheme(page, "system", scheme);
      await expect(page.locator("#unlockForm")).toBeVisible();
      await expectContrast(page, ["h1", "#unlockForm label", "#sharePassword", "#unlockForm button"]);
      await expectFits(page);
      await page.screenshot({ path: `artifacts/ScreenRecorder-Public-share-${scheme}.png` });
    }
    await page.locator("#sharePassword").fill("fixture-password-only");
    await page.locator("#unlockForm button").click();
    await expect(page.locator("img.shared-media")).toBeVisible();
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await expectTheme(page, "system", scheme);
      await expectContrast(page, ["h1"]);
      await expectFits(page);
    }
  } finally {
    await request.delete(`/api/recordings/${filename}`);
  }
});

test("actual authentication error page loads its theme before showing readable light/dark text", async ({ page }) => {
  const portProbe = createServer();
  portProbe.listen(0, "127.0.0.1"); await once(portProbe, "listening");
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const directory = await mkdtemp(join(tmpdir(), "screenrec-theme-auth-")), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server.mjs", "--port", String(port)], { cwd: root, env: { PATH: process.env.PATH, LOCAL_MODE: "0", AUTH_ENABLED: "1", DISK_RESERVE_GB: "0", RECORDINGS_DIR: directory, PUBLIC_APP_URL: base, MICROSOFT_TENANT_ID: "11111111-1111-4111-8111-111111111111", MICROSOFT_CLIENT_ID: "22222222-2222-4222-8222-222222222222", MICROSOFT_CLIENT_SECRET: "synthetic-no-login-request", AUTH_COOKIE_SECRET: "synthetic-theme-test-secret-not-production" }, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await expect.poll(async () => fetch(`${base}/api/auth/session`).then(r => r.status).catch(() => 0)).toBe(200);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      const response = await page.goto(`${base}/auth/callback?error=access_denied&error_description=Synthetic%20login%20was%20cancelled.`);
      expect(response.status()).toBe(403);
      await expectTheme(page, "system", scheme);
      await expect(page.locator("h1")).toHaveText("Login failed");
      await expectContrast(page, ["h1", "main p"]);
      await expectFits(page);
      await page.screenshot({ path: `artifacts/ScreenRecorder-Login-error-${scheme}.png` });
    }
  } finally {
    child.kill("SIGTERM"); await once(child, "exit").catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});
