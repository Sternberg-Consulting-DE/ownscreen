import test from "node:test";
import assert from "node:assert/strict";
import {
  BUG_REPORT_EMAIL,
  BUG_REPORT_TEXTS,
  bugReportMailtoUrl,
  buildBugReportText,
  feedbackUrl,
  PROJECT_URL,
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

test("bugReportMailtoUrl targets info@sternberg-consulting.com with description, steps, and log", () => {
  const mailto = bugReportMailtoUrl({
    version: "0.1.0",
    description: "Whisper konnte nicht geladen werden",
    steps: "1. Transkript erstellen geklickt",
    diagnostics: "=== OwnScreen Diagnose-Log ===\n[ERROR] Failed to fetch",
    includeLog: true,
  });
  assert.ok(mailto.startsWith(`mailto:${BUG_REPORT_EMAIL}?`));
  const parsed = new URL(mailto);
  assert.equal(parsed.pathname, "info@sternberg-consulting.com");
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
