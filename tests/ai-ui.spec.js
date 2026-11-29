import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const video = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=green:s=160x90:r=10", "-t", "4", "-c:v", "libvpx", "-threads", "2", "-f", "webm", "pipe:1"]);
const image = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=16x16", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"]);
const recording = { filename: "fixture-ai.webm", displayName: "Planning meeting", mediaType: "video", bytes: video.length, createdAt: "2026-10-30T10:00:00Z", visibility: "private", mediaUrl: "/api/recordings/fixture-ai.webm/media" };
const screenshot = { ...recording, filename: "fixture-ai.png", displayName: "Screenshot", mediaType: "image", mediaUrl: "/api/recordings/fixture-ai.png/media" };
const transcript = { text: "We agreed to send the proposal. Jonathan will review the budget.", segments: [{ start: 0, end: 1.5, text: "We agreed to send the proposal." }, { start: 1.5, end: 3.75, text: "Jonathan will review the budget." }] };
const summary = { title: "Proposal planning", summary: "The team agreed to send the proposal.", keyPoints: ["Budget review is pending."], actionItems: ["Jonathan: review the budget."], chapters: [{ start: 1.5, title: "Budget review" }], createdAt: "2026-10-30T10:00:00Z" };

async function fixture(page, options = {}) {
  const calls = [], requests = [];
  let saved = options.saved || null, hasTranscript = options.transcript !== false;
  await page.route("**/api/**", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    if (path === "/api/ai/config") return route.fulfill({ json: { provider: options.provider || "openrouter", model: options.model || "openai/gpt-4.1-mini", configured: options.configured !== false, transcriptionConfigured: true } });
    if (path === "/api/recordings" && method === "GET") return route.fulfill({ json: { recordings: [recording, screenshot], nextCursor: null } });
    if (/\/api\/recordings\/[^/]+\/media$/.test(path)) return route.fulfill({ body: path.includes(".png/") ? image : video, contentType: path.includes(".png/") ? "image/png" : "video/webm" });
    if (/\/api\/recordings\/[^/]+\/transcript\.json$/.test(path)) return route.fulfill(hasTranscript ? { json: transcript } : { status: 404, json: { error: "Transcript not found" } });
    if (/\/api\/recordings\/[^/]+\/transcript$/.test(path) && method === "POST") {
      requests.push({ path, method }); hasTranscript = true;
      return route.fulfill({ json: { recording: { ...recording, transcript: { status: "ready" } } } });
    }
    if (/\/api\/recordings\/[^/]+\/ai$/.test(path)) {
      if (method === "GET") return route.fulfill({ json: { analysis: saved } });
      const body = request.postDataJSON(); calls.push(body);
      if (options.respond) return options.respond(route, body, calls);
      if (body.action === "analyze") saved = { ...summary, action: "analyze", answerCitations: [] };
      if (body.action === "ask") {
        const citations = [{ start: 1.5, end: 3.75, text: "Jonathan will review the budget." }];
        saved = { ...saved, action: "ask", answer: "Jonathan will review the budget.", citations, answerCitations: citations };
      }
      if (body.action === "translate") saved = { ...saved, translation: { language: body.language, text: "Wir senden das Angebot. Jonathan prüft das Budget.", segments: [{ start: 0, end: 1.5, text: "Wir senden das Angebot." }, { start: 1.5, end: 3.75, text: "Jonathan prüft das Budget." }] } };
      return route.fulfill({ json: { analysis: saved } });
    }
    if (/\/api\/recordings\/[^/]+$/.test(path) && method === "PATCH") {
      requests.push({ path, method, body: request.postDataJSON() }); return route.fulfill({ json: { recording: { ...recording, ...request.postDataJSON() } } });
    }
    return route.continue();
  });
  return { calls, requests };
}
async function open(page, item = recording, tab = "analyze") {
  await page.evaluate(({ item, tab }) => window.RecorderAI.open(item, { tab }), { item, tab });
  await expect(page.locator("#aiDialog")).toBeVisible();
  await expect(page.locator("#aiDialog")).toHaveAttribute("aria-busy", "false");
}

test("saved results open from result and private library without paid requests; generated title is applied only explicitly", async ({ page }) => {
  const { calls, requests } = await fixture(page, { saved: summary });
  await page.goto("/");
  await page.evaluate(item => {
    state.lastRecording = item; state.lastMediaType = "video"; state.lastBlob = new Blob(["fixture"], { type: "video/webm" });
    document.getElementById("resultPanel").hidden = false; setControls();
  }, recording);
  await page.locator("#resultAIButton").click();
  await expect(page.locator("#aiAnalysis")).toContainText("Proposal planning");
  await expect(page.locator("#aiDisclosure")).toContainText("the saved transcript is sent to OpenRouter and its model provider");
  expect(calls).toHaveLength(0); expect(requests).toHaveLength(0);
  await page.locator("#aiApplyTitle").click();
  await expect(page.locator("#aiStatus")).toHaveText("Recording title updated.");
  expect(requests).toContainEqual({ path: "/api/recordings/fixture-ai.webm", method: "PATCH", body: { displayName: summary.title } });
  await page.keyboard.press("Escape"); await expect(page.locator("#aiDialog")).not.toBeVisible();
  await page.locator("#recordingsButton").click();
  await page.locator('[data-filename="fixture-ai.png"] .recording-more > summary').click();
  await page.locator('[data-filename="fixture-ai.png"] .recording-ai-button').click();
  await expect(page.locator("#aiImage")).toBeVisible();
  await expect(page.locator("#aiTabTranscript")).toBeHidden();
  expect(calls).toHaveLength(0);
});

test("unconfigured OpenRouter shows setup status while explicit Deepgram transcript and four caption downloads remain available", async ({ page }) => {
  const { calls, requests } = await fixture(page, { configured: false, transcript: false });
  await page.goto("/"); await open(page, recording, "transcript");
  await expect(page.locator("#aiConnection")).toContainText("OpenRouter connection not ready");
  await expect(page.locator("#aiConnection")).toContainText("OPENROUTER_API_KEY");
  await page.locator("#aiTabAnalyze").click(); await expect(page.locator("#aiAnalyze")).toBeDisabled();
  await page.locator("#aiTabTranscript").click();
  await expect(page.locator("#aiCreateTranscript")).toBeEnabled();
  expect(requests).toHaveLength(0);
  await page.locator("#aiCreateTranscript").click();
  await expect(page.locator("#aiStatus")).toHaveText("Transcript and captions are ready.");
  await expect(page.locator("#aiTranscript")).toContainText("Jonathan will review the budget.");
  for (const format of ["docx", "srt", "vtt", "md"])
    await expect(page.locator("#aiTranscriptFormats").getByText(`Download ${format.toUpperCase()}`, { exact: true })).toHaveAttribute("href", `/api/recordings/fixture-ai.webm/transcript.${format}`);
  expect(calls).toHaveLength(0); expect(requests.filter(r => r.method === "POST")).toHaveLength(1);
  await page.locator("#aiTranscriptSearch").fill("budget");
  await expect(page.locator("#aiTranscript .ai-time-link")).toHaveCount(1);
});

test("analysis, grounded questions and timestamp citations require explicit actions and seek the original video", async ({ page }) => {
  const { calls } = await fixture(page);
  await page.goto("/"); await open(page);
  expect(calls).toHaveLength(0);
  await page.locator("#aiAnalyze").click();
  await expect(page.locator("#aiAnalysis")).toContainText("Budget review is pending.");
  await expect(page.locator("#aiAnalysis")).toContainText("AI-generated");
  await page.screenshot({ path: "artifacts/ScreenRecorder-AI-Assistant.png", fullPage: true });
  await page.locator("#aiTabAsk").click();
  await expect(page.locator("#aiQuestionSubmit")).toBeDisabled();
  await page.locator("#aiQuestion").fill("Who will review the budget?");
  await page.locator("#aiQuestionSubmit").click();
  await expect(page.locator("#aiAnswer")).toContainText("Jonathan will review the budget.");
  expect(calls.map(c => c.action)).toEqual(["analyze", "ask"]);
  expect(calls[1].question).toBe("Who will review the budget?");
  await expect.poll(() => page.locator("#aiVideo").evaluate(v => Number.isFinite(v.duration))).toBe(true);
  await page.locator("#aiAnswer .ai-time-link").click();
  await expect.poll(() => page.locator("#aiVideo").evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(1.5);
  await page.locator("#aiTabAnalyze").click(); await page.locator("#aiAnalyze").click();
  await expect(page.locator("#aiStatus")).toHaveText("AI result saved privately.");
  await page.locator("#aiTabAsk").click();
  await expect(page.locator("#aiAnswer")).toBeEmpty();
  expect(calls.map(c => c.action)).toEqual(["analyze", "ask", "analyze"]);
});

test("translations preserve timestamps in real SRT and VTT files and can be copied", async ({ page }) => {
  const { calls } = await fixture(page);
  // Firefox and WebKit have no clipboard permissions to grant; record the copied text instead.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.__copied = text; } } });
  });
  await page.goto("/"); await open(page, recording, "translate");
  await page.locator("#aiLanguage").selectOption("de");
  await page.locator("#aiTranslate").click();
  await expect(page.locator("#aiTranslation")).toContainText("Wir senden das Angebot.");
  expect(calls).toEqual([{ action: "translate", language: "de" }]);
  for (const format of ["srt", "vtt"]) {
    const pending = page.waitForEvent("download");
    await page.locator("#aiTranslation").getByRole("button", { name: `Download ${format.toUpperCase()}`, exact: true }).click();
    const download = await pending, body = readFileSync(await download.path(), "utf8");
    expect(download.suggestedFilename()).toBe(`fixture-ai.webm.translation-de.${format}`);
    expect(body).toContain(format === "srt" ? "1\n00:00:00,000 --> 00:00:01,500\nWir senden das Angebot." : "WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nWir senden das Angebot.");
    expect(body).toContain(format === "srt" ? "00:00:01,500 --> 00:00:03,750" : "00:00:01.500 --> 00:00:03.750");
  }
  await page.getByRole("button", { name: "Copy translation", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__copied)).toContain("Jonathan prüft das Budget.");
});

test("saved native translation downloads use authenticated backend links", async ({ page }) => {
  await fixture(page, { saved: { ...summary, translation: { text: "Hallo", language: "de", segments: [{ start: 0, end: 1, text: "Hallo" }], downloadUrls: { srt: "/api/recordings/fixture-ai.webm/ai/translation.srt?language=de", vtt: "/api/recordings/fixture-ai.webm/ai/translation.vtt?language=de" } } } });
  await page.goto("/"); await open(page, recording, "translate");
  await expect(page.locator("#aiTranslation").getByRole("link", { name: "Download SRT" })).toHaveAttribute("href", /\/api\/recordings\/fixture-ai.webm\/ai\/translation\.srt\?language=de$/);
  await expect(page.locator("#aiTranslation").getByRole("link", { name: "Download VTT" })).toHaveAttribute("href", /\/api\/recordings\/fixture-ai.webm\/ai\/translation\.vtt\?language=de$/);
});

test("saved answers use their own citations and fresh Analyze clears omitted Q&A fields", async ({ page }) => {
  const saved = { ...summary, action: "analyze", answer: "Jonathan reviews the budget.", answerCitations: [{ start: 1.5, end: 3.75, text: "Budget answer source" }], citations: [{ start: 0, end: 1.5, text: "Summary source" }] };
  await fixture(page, { saved, respond: route => route.fulfill({ json: { analysis: { ...summary, action: "analyze", summary: "Updated summary", answerCitations: [], citations: [{ start: 0.5, end: 1, text: "Another summary source" }] } } }) });
  await page.goto("/"); await open(page, recording, "ask");
  await expect(page.locator("#aiAnswer .ai-time-link")).toHaveText("00:01  Budget answer source");
  await expect(page.locator("#aiAnswer .ai-time-link")).toHaveAttribute("data-start", "1.5");
  await page.locator("#aiTabAnalyze").click(); await page.locator("#aiAnalyze").click();
  await expect(page.locator("#aiAnalysis")).toContainText("Updated summary");
  await page.locator("#aiTabAsk").click();
  await expect(page.locator("#aiAnswer")).toBeEmpty();
});

test("regenerating the source transcript clears old analysis, answers and translated captions", async ({ page }) => {
  const saved = { ...summary, answer: "Old answer", translation: { text: "Alte Übersetzung", language: "de", segments: [{ start: 0, end: 1, text: "Alte Übersetzung" }] } };
  const { requests } = await fixture(page, { saved });
  await page.goto("/"); await open(page, recording, "transcript");
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#aiCreateTranscript").click();
  await expect(page.locator("#aiStatus")).toHaveText("Transcript and captions are ready.");
  expect(requests.filter(request => request.method === "POST")).toHaveLength(1);
  await page.locator("#aiTabAnalyze").click(); await expect(page.locator("#aiAnalysis")).not.toContainText(summary.title);
  await page.locator("#aiTabAsk").click(); await expect(page.locator("#aiAnswer")).not.toContainText("Old answer");
  await page.locator("#aiTabTranslate").click(); await expect(page.locator("#aiTranslation")).toBeEmpty();
});

test("image explain, Q&A and translation render provider strings as text without script or markup execution", async ({ page }) => {
  const malicious = '<img src=x onerror="window.__aiXSS=1"><script>window.__aiXSS=2</script>';
  const { calls } = await fixture(page, { respond: (route, body) => route.fulfill({ json: { analysis: { title: malicious, summary: malicious, answer: malicious, keyPoints: [malicious], actionItems: [malicious], translation: { text: malicious, language: body.language, segments: [] } } } }) });
  await page.goto("/"); await open(page, screenshot);
  await expect(page.locator("#aiVideo")).toBeHidden(); await expect(page.locator("#aiTabTranscript")).toBeHidden();
  await page.locator("#aiAnalyze").click();
  await expect(page.locator("#aiAnalysis")).toContainText(malicious);
  await expect(page.locator("#aiAnalysis img, #aiAnalysis script")).toHaveCount(0);
  await page.locator("#aiTabAsk").click(); await page.locator("#aiQuestion").fill("Explain this image"); await page.locator("#aiQuestionSubmit").click();
  await expect(page.locator("#aiAnswer")).toContainText(malicious);
  await page.locator("#aiTabTranslate").click(); await page.locator("#aiTranslate").click();
  await expect(page.locator("#aiTranslation")).toContainText(malicious);
  await expect(page.locator("#aiTranslation").getByRole("button", { name: "Download TXT" })).toBeVisible();
  await expect(page.locator("#aiTranslation").getByText("Download SRT", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.__aiXSS)).toBeUndefined();
  expect(calls.map(c => c.action)).toEqual(["analyze", "ask", "translate"]);
});

test("provider errors can retry; cancel and reopening prevent late results from replacing another recording", async ({ page }) => {
  let finishLate;
  const { calls } = await fixture(page, { respond: async (route, body, calls) => {
    if (calls.length === 1) return route.fulfill({ status: 502, json: { error: "OpenRouter is temporarily unavailable." } });
    if (calls.length === 2) return route.fulfill({ json: { analysis: summary } });
    await new Promise(resolve => { finishLate = resolve; });
    await route.fulfill({ json: { analysis: { title: "Stale result" } } }).catch(() => {});
  } });
  await page.goto("/"); await open(page);
  await page.locator("#aiAnalyze").click();
  await expect(page.locator("#aiStatus")).toHaveText("OpenRouter is temporarily unavailable.");
  await page.locator("#aiRetry").click();
  await expect(page.locator("#aiAnalysis")).toContainText(summary.title);
  await page.locator("#aiAnalyze").click();
  await expect(page.locator("#aiCancel")).toBeVisible();
  await page.locator("#aiCancel").click();
  await expect(page.locator("#aiStatus")).toContainText("may continue processing");
  await open(page, screenshot); finishLate();
  await expect(page.locator("#aiRecordingName")).toHaveText("Screenshot");
  await expect(page.locator("#aiAnalysis")).not.toContainText("Stale result");
  await page.keyboard.press("Escape"); await expect(page.locator("#aiDialog")).not.toBeVisible();
  expect(calls).toHaveLength(3);
});

test("Settings exposes read-only provider status and assistant tabs fit a mobile screen", async ({ page }) => {
  await fixture(page, { configured: false });
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto("/");
  await page.locator("#settingsButton").click();
  await page.locator("#aiConnectionButton").click();
  await expect(page.locator("#aiConnection")).toContainText("openai/gpt-4.1-mini");
  await expect(page.locator("#aiWorkspace")).toBeHidden();
  await expect(page.locator('#aiDialog input[type="password"]')).toHaveCount(0);
  await open(page);
  const bounds = await page.locator("#aiDialog").evaluate(node => ({ width: node.getBoundingClientRect().width, scroll: node.scrollWidth, client: node.clientWidth }));
  expect(bounds.width).toBeLessThanOrEqual(390); expect(bounds.scroll).toBeLessThanOrEqual(bounds.client);
  await page.screenshot({ path: "artifacts/ScreenRecorder-AI-Mobile.png", fullPage: true });
  await page.locator("#aiTabAnalyze").focus(); await page.keyboard.press("ArrowRight");
  await expect(page.locator("#aiTabAsk")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#aiQuestion")).toBeVisible();
});

test("AI deep links wait for successful extension import and never start paid processing", async ({ page }) => {
  const { calls } = await fixture(page);
  await page.goto("/?ai=transcript");
  await expect(page.locator("#aiDialog")).toHaveCount(0);
  await page.evaluate(item => {
    state.isImporting = true; state.lastRecording = item;
    const banner = document.getElementById("extensionImportStatus"); banner.hidden = false; banner.dataset.state = "progress";
  }, recording);
  await expect(page.locator("#aiDialog")).toHaveCount(0);
  await page.evaluate(() => { state.isImporting = false; document.getElementById("extensionImportStatus").dataset.state = "success"; });
  await expect(page.locator("#aiDialog")).toBeVisible();
  await expect(page.locator("#aiTabTranscript")).toHaveAttribute("aria-selected", "true");
  expect(calls).toHaveLength(0); expect(new URL(page.url()).searchParams.has("ai")).toBe(false);
});

test("an actual extension import with AI intent opens only after private saving and does not analyze automatically", async ({ page }) => {
  const { calls } = await fixture(page);
  const nonce = "b".repeat(64), extensionId = "a".repeat(32);
  await page.addInitScript(({ encoded, extensionId }) => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    window.addEventListener("message", event => {
      const request = event.data;
      if (event.source !== window || request?.source !== "sternberg-recorder-app") return;
      const send = response => window.postMessage({ ...response, source: "sternberg-recorder-extension", requestId: request.requestId, extensionId }, location.origin);
      if (request.type === "IMPORT_METADATA") {
        window.__releaseExtensionMetadata = () => send({ ok: true, recording: { id: "ai-extension-fixture", name: "Screenshot from Chrome", kind: "image", mimeType: "image/png", bytes: bytes.length, width: 16, height: 16 }, chunkSize: 32 });
      } else if (request.type === "IMPORT_CHUNK") {
        const part = bytes.slice(request.offset, request.offset + request.length);
        send({ ok: true, data: btoa(String.fromCharCode(...part)), offset: request.offset, nextOffset: request.offset + part.length, done: request.offset + part.length === bytes.length });
      } else if (request.type === "IMPORT_DONE") send({ ok: true });
    });
  }, { encoded: image.toString("base64"), extensionId });
  await page.goto(`/?extensionImport=${nonce}&extensionId=${extensionId}&ai=1`);
  await expect.poll(() => page.evaluate(() => typeof window.__releaseExtensionMetadata)).toBe("function");
  await expect(page.locator("#aiDialog")).toHaveCount(0);
  await page.evaluate(() => window.__releaseExtensionMetadata());
  await expect(page.locator("#extensionImportStatus")).toHaveAttribute("data-state", "success");
  await expect(page.locator("#aiDialog")).toBeVisible();
  await expect(page.locator("#aiRecordingName")).toHaveText("Screenshot from Chrome");
  await expect(page.locator("#aiImage")).toBeVisible();
  expect(calls).toHaveLength(0);
  const imported = await page.evaluate(() => ({ filename: state.lastRecording.filename, isImporting: state.isImporting, visibility: state.lastRecording.visibility }));
  expect(imported.isImporting).toBe(false); expect(imported.visibility).toBe("private");
  expect(new URL(page.url()).search).toBe("");
  await page.request.delete(`/api/recordings/${imported.filename}`);
});
