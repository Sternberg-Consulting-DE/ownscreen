import test from "node:test";
import assert from "node:assert/strict";
import {
  BUG_REPORT_EMAIL,
  BUG_REPORT_TEXTS,
  bugReportMailtoUrl,
  buildBugReportText,
  browserName,
  feedbackMail,
  feedbackPageUrl,
  feedbackUrl,
  FEEDBACK_EMAIL,
  PROJECT_URL,
  sendFeedback,
} from "../chrome-extension/feedback.js";
import { translateText } from "../chrome-extension/i18n.js";

test("feedback opens the prefilled issue form of the public repository", () => {
  const url = new URL(feedbackUrl({ version: "1.4.0", browser: "Chrome 131" }));
  assert.equal(url.origin + url.pathname, `${PROJECT_URL}/issues/new`);
  assert.equal(url.searchParams.get("template"), "feedback.yml");
  assert.equal(url.searchParams.get("version"), "1.4.0");
  assert.equal(url.searchParams.get("browser"), "Chrome 131");
});

test("feedback omits unknown details", () => {
  const url = new URL(feedbackUrl());
  assert.equal(url.searchParams.has("version"), false);
  assert.equal(url.searchParams.has("browser"), false);
});

test("the bug report link preselects the bug kind in the same issue form", () => {
  const url = new URL(feedbackUrl({ kind: "bug" }));
  assert.equal(url.searchParams.get("template"), "feedback.yml");
  assert.equal(url.searchParams.get("kind"), "Something doesn't work (bug)");
  assert.equal(new URL(feedbackUrl()).searchParams.has("kind"), false);
});

test("bugReportMailtoUrl targets the feedback address with description, steps, and log", () => {
  const mailto = bugReportMailtoUrl({
    version: "0.1.0",
    description: "Whisper konnte nicht geladen werden",
    steps: "1. Transkript erstellen geklickt",
    diagnostics: "=== OwnScreen Diagnose-Log ===\n[ERROR] Failed to fetch",
    includeLog: true,
  });
  assert.ok(mailto.startsWith(`mailto:${BUG_REPORT_EMAIL}?`));
  const parsed = new URL(mailto);
  assert.equal(parsed.pathname, FEEDBACK_EMAIL);
  assert.equal(parsed.searchParams.get("subject"), "OwnScreen Fehlerbericht (v0.1.0)");
  const body = parsed.searchParams.get("body");
  assert.match(body, /Whisper konnte nicht geladen werden/);
  assert.match(body, /1\. Transkript erstellen geklickt/);
  assert.match(body, /OwnScreen Diagnose-Log/);
});

test("bugReportMailtoUrl omits logs when disabled and truncates very long logs safely", () => {
  const withoutLog = new URL(bugReportMailtoUrl({
    description: "Nur Text",
    diagnostics: "=== OwnScreen Diagnose-Log ===",
    includeLog: false,
  }));
  assert.doesNotMatch(withoutLog.searchParams.get("body"), /Diagnose-Log/);

  const huge = bugReportMailtoUrl({
    description: "Langer Fehler",
    diagnostics: "x".repeat(4000),
    includeLog: true,
  });
  const body = new URL(huge).searchParams.get("body");
  assert.ok(body.length <= 1500);
  assert.match(body, /ownscreen-diagnostics\.txt/);
});

test("buildBugReportText keeps full diagnostic log for download and copy", () => {
  const full = buildBugReportText({
    description: "Crash",
    steps: "1. Klick",
    diagnostics: "LOG_LINE",
    includeLog: true,
  });
  assert.match(full, /Fehlerbeschreibung:\nCrash/);
  assert.match(full, /Schritte zum Nachstellen:\n1\. Klick/);
  assert.match(full, /LOG_LINE/);
});

test("all bug report dialog texts have English, French and Spanish translations", () => {
  for (const text of BUG_REPORT_TEXTS) {
    for (const lang of ["en", "fr", "es"]) {
      const translated = translateText(text, lang);
      assert.notEqual(translated, text, `Missing ${lang} translation for: ${text}`);
    }
  }
});

test("feedback links open the extension's own mail form", () => {
  assert.equal(feedbackPageUrl(), "feedback.html");
  assert.equal(feedbackPageUrl("bug"), "feedback.html?kind=bug");
  assert.equal(feedbackPageUrl("anything else"), "feedback.html");
});

test("the form becomes a prefilled mail to the OwnScreen address", () => {
  const url = new URL(feedbackMail({ kind: "bug", description: "Der Ton fehlt & bricht ab", steps: "1. Fenster\n2. Start", version: "0.1.0", browser: "Chrome 131" }));
  assert.equal(url.protocol, "mailto:");
  assert.equal(decodeURIComponent(url.pathname), FEEDBACK_EMAIL);
  assert.equal(url.searchParams.get("subject"), "OwnScreen: Fehler");
  const body = url.searchParams.get("body");
  assert.match(body, /Der Ton fehlt & bricht ab/);
  assert.match(body, /1\. Fenster\r\n2\. Start/);
  assert.doesNotMatch(body, /[^\r]\n/, "line breaks are CRLF as RFC 6068 asks");
  assert.match(body, /0\.1\.0/);
  assert.match(body, /Chrome 131/);
  assert.equal(url.href.includes("+"), false, "spaces are %20, so mail apps don't show plus signs");
});

test("an idea has its own subject and leaves out empty details", () => {
  const url = new URL(feedbackMail({ kind: "idea", description: "Dunkles Symbol" }));
  assert.equal(url.searchParams.get("subject"), "OwnScreen: Idee");
  const body = url.searchParams.get("body");
  assert.match(body, /Dunkles Symbol/);
  assert.doesNotMatch(body, /Schritte|Version|Browser/);
});

test("the browser and system are named for the mail", () => {
  assert.equal(browserName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"), "Chrome 131 (macOS)");
  assert.equal(browserName("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"), "Firefox 133 (Windows)");
  assert.equal(browserName(""), "");
});

test("the address is nowhere in the public repository as plain text, so harvesters miss it", async () => {
  const { execFileSync } = await import("node:child_process");
  // git grep exits with 1 when nothing matches.
  let hits = "";
  try { hits = execFileSync("git", ["grep", "-lIiF", FEEDBACK_EMAIL], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim(); }
  catch (error) { if (error.status !== 1) throw error; }
  assert.equal(hits, "");
  assert.equal(FEEDBACK_EMAIL, ["feedback", "sternberg-consulting.com"].join(String.fromCharCode(64)));
});

test("the GitHub fallback keeps the prefilled issue form", () => {
  const url = new URL(feedbackUrl({ kind: "bug", version: "0.1.0", browser: "Chrome 131 (macOS)" }));
  assert.equal(url.origin + url.pathname, `${PROJECT_URL}/issues/new`);
  assert.equal(url.searchParams.get("template"), "feedback.yml");
  assert.equal(url.searchParams.get("kind"), "Something doesn't work (bug)");
  assert.equal(url.searchParams.get("version"), "0.1.0");
  assert.equal(url.searchParams.get("browser"), "Chrome 131 (macOS)");
  const idea = new URL(feedbackUrl({ kind: "idea" }));
  assert.equal(idea.searchParams.get("kind"), "Idea or feature request");
  assert.equal(idea.searchParams.has("version"), false);
});

test("sending posts the message as JSON to the feedback service and reports its answer", async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, init }); return Response.json({ ok: true }); };
  const message = { kind: "idea", description: "Dunkles Symbol", steps: "", email: "", version: "0.1.0", browser: "Chrome 131", token: "t", website: "" };
  assert.deepEqual(await sendFeedback(message, { endpoint: "https://feedback.example.test/", fetch }), { ok: true });
  assert.equal(calls[0].url, "https://feedback.example.test/");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), message);
});

test("sending names the reason when the service refuses or cannot be reached", async () => {
  const answer = (status, body) => async () => Response.json(body, { status });
  assert.deepEqual(await sendFeedback({}, { endpoint: "https://x.test/", fetch: answer(429, { error: "rate" }) }), { ok: false, reason: "rate" });
  assert.deepEqual(await sendFeedback({}, { endpoint: "https://x.test/", fetch: answer(403, { error: "verification" }) }), { ok: false, reason: "verification" });
  assert.deepEqual(await sendFeedback({}, { endpoint: "https://x.test/", fetch: answer(502, {}) }), { ok: false, reason: "send" });
  assert.deepEqual(await sendFeedback({}, { endpoint: "https://x.test/", fetch: async () => { throw new TypeError("offline"); } }), { ok: false, reason: "network" });
});
