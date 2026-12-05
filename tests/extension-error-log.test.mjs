import test from "node:test";
import assert from "node:assert/strict";
import {
  clearDiagnostics,
  collectEnvironmentInfo,
  DIAGNOSTIC_LOG_KEY,
  fitDiagnosticLog,
  formatDiagnosticLog,
  installGlobalErrorLogging,
  MAX_LOG_ENTRIES,
  readDiagnostics,
  recordDiagnostic,
  sanitizeLogText,
} from "../chrome-extension/error-log.js";

function memoryStorage() {
  const data = {};
  return {
    data,
    async get(key) { return { [key]: data[key] }; },
    async set(patch) { Object.assign(data, patch); },
    async remove(key) { delete data[key]; },
  };
}

test("sanitizeLogText redacts keys, tokens, emails, query strings, and local user paths", () => {
  const fakeOpenAI = ["sk", "proj", "1234567890abcdef"].join("-");
  const fakeGoogle = ["AIza", "SyD1234567890abcdef"].join("");
  const raw = [
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123",
    `key=${fakeOpenAI}`,
    fakeGoogle,
    "https://example.com/callback?code=secret123&state=xyz",
    "user alice@example.com",
    "/Users/alice/Documents/secret.webm",
    "C:\\Users\\Bob\\Videos\\clip.mp4",
  ].join(" ");
  const cleaned = sanitizeLogText(raw);
  assert.doesNotMatch(cleaned, /eyJhbGciOiJIUzI1NiJ9/);
  assert.equal(cleaned.includes(fakeOpenAI), false);
  assert.equal(cleaned.includes(fakeGoogle), false);
  assert.doesNotMatch(cleaned, /secret123/);
  assert.doesNotMatch(cleaned, /alice@example\.com/);
  assert.doesNotMatch(cleaned, /\/Users\/alice/);
  assert.doesNotMatch(cleaned, /C:\\Users\\Bob/);
  assert.match(cleaned, /\[redacted/);
});

test("sanitizeLogText also redacts quoted JSON secrets and user paths with spaces", () => {
  const raw = '{"apiKey":"abc123secretvalue","token": "tok_456789xyz", "password":\'hunter2pass\'} at /Users/Jane Doe/My Videos/secret clip.webm and C:\\Users\\Jane Doe\\My Videos\\clip one.mp4';
  const cleaned = sanitizeLogText(raw);
  for (const secret of ["abc123secretvalue", "tok_456789xyz", "hunter2pass", "Jane", "Doe", "My Videos", "secret clip", "clip one"]) {
    assert.equal(cleaned.includes(secret), false, `${secret} in ${cleaned}`);
  }
  assert.match(cleaned, /"apiKey":"\[redacted\]"/);
});

test("sanitizeLogText redacts whole quoted values, escaped JSON, and everything after a user folder", () => {
  const cases = [
    ['{"password":"correct horse battery"}', ["correct", "horse", "battery"]],
    ['{"token":"ab\\"cd secretrest"}', ["secretrest"]],
    ['"{\\"apiKey\\":\\"nested secret value\\"}"', ["nested", "secret value"]],
    ["open /Users/Tom and Jerry/Rock 'n' Roll/take.webm failed", ["Tom", "Jerry", "Rock", "Roll", "take.webm"]],
    ['{"path":"C:\\\\Users\\\\Jane Doe\\\\Videos\\\\clip.mp4"}', ["Jane", "Doe", "Videos", "clip.mp4"]],
    ["at read (/home/kim lee/app/main.js:10:5)", ["kim", "lee", "main.js"]],
    ['{"password":"synthetic \\"quoted\\" marker-tail"}', ["synthetic", "quoted", "marker-tail"]],
    ['"{\\"password\\":\\"synthetic \\\\\\"quoted\\\\\\" marker-tail\\"}"', ["synthetic", "quoted", "marker-tail"]],
    ["cannot open c:\\users\\jane doe\\videos\\clip.mp4", ["jane", "doe", "videos", "clip.mp4"]],
    ["cannot open /users/jane/clip.mp4", ["jane", "clip.mp4"]],
  ];
  for (const [raw, secrets] of cases) {
    const cleaned = sanitizeLogText(raw);
    for (const secret of secrets) assert.equal(cleaned.includes(secret), false, `${secret} in ${cleaned}`);
    assert.match(cleaned, /\[redacted/);
  }
});

test("fitDiagnosticLog drops the oldest entries until the log fits, and says so", () => {
  const entries = Array.from({ length: MAX_LOG_ENTRIES }, (_, i) => ({
    time: "2026-12-05T08:00:00.000Z", source: "s".repeat(40), level: "error", code: "c".repeat(48), message: `${i} ${"x".repeat(296)}`,
  }));
  const env = { version: "0.1.0", browser: "Chrome 131 / macOS", language: "en" };
  assert.ok(formatDiagnosticLog({ env, entries }).length > 20000);
  const text = fitDiagnosticLog({ env, entries }, 20000);
  assert.ok(text.length <= 20000, String(text.length));
  assert.match(text, new RegExp(`\\] ${MAX_LOG_ENTRIES - 1} x`)); // the newest stays
  assert.doesNotMatch(text, /\] 0 x/);
  assert.match(text, /ältere Einträge weggelassen/);
  assert.equal(fitDiagnosticLog({ env, entries: entries.slice(0, 2) }, 20000), formatDiagnosticLog({ env, entries: entries.slice(0, 2) }));
});

test("formatDiagnosticLog can label the log in the interface language", () => {
  const english = { "Sprache": "Language", "Letzte Ereignisse": "Recent events" };
  const text = formatDiagnosticLog({ env: { language: "en" }, entries: [{ time: "2026-12-05T08:00:00.000Z", source: "x", level: "warn", message: "y" }] }, text => english[text] || text);
  assert.match(text, /^Language: en$/m);
  assert.match(text, /^Recent events \(1\):$/m);
});

test("recordDiagnostic keeps a bounded ring buffer and clearDiagnostics empties it", async () => {
  const storage = memoryStorage();
  for (let i = 0; i < MAX_LOG_ENTRIES + 12; i++) {
    await recordDiagnostic({ source: "transcript", level: "error", code: "E_TEST", message: `Failure #${i}` }, storage);
  }
  const entries = await readDiagnostics(storage);
  assert.equal(entries.length, MAX_LOG_ENTRIES);
  assert.equal(entries[0].message, "Failure #12");
  assert.equal(entries.at(-1).message, `Failure #${MAX_LOG_ENTRIES + 11}`);

  await clearDiagnostics(storage);
  assert.deepEqual(await readDiagnostics(storage), []);
  assert.equal(DIAGNOSTIC_LOG_KEY in storage.data, false);
});

test("installGlobalErrorLogging captures error and unhandledrejection once per target", async () => {
  const storage = memoryStorage();
  const listeners = new Map();
  const target = {
    addEventListener(type, fn) {
      listeners.set(type, [...(listeners.get(type) || []), fn]);
    },
  };
  installGlobalErrorLogging("options", { target, storage });
  installGlobalErrorLogging("options", { target, storage }); // idempotent
  assert.equal(listeners.get("error").length, 1);
  assert.equal(listeners.get("unhandledrejection").length, 1);

  const fakeAnthropic = ["sk", "ant", "1234567890abcdef"].join("-");
  listeners.get("error")[0]({ error: new TypeError("Boom for alice@example.com") });
  listeners.get("unhandledrejection")[0]({ reason: new Error(`Rejected ${fakeAnthropic}`) });
  await recordDiagnostic({ source: "options", level: "info", message: "flush" }, storage);

  const entries = await readDiagnostics(storage);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].source, "options");
  assert.equal(entries[0].code, "TypeError");
  assert.doesNotMatch(entries[0].message, /alice@example\.com/);
  assert.equal(entries[1].message.includes(fakeAnthropic), false);
});

test("collectEnvironmentInfo and formatDiagnosticLog include safe metadata without secrets", () => {
  const env = collectEnvironmentInfo({
    manifest: { version: "0.1.0", version_name: "0.1.0 Alpha" },
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36",
    language: "de",
    aiSettings: {
      provider: "openai",
      keys: { openai: "sk-super-secret-value-123456" },
      transcription: { engine: "local", localModel: "small" },
    },
  });
  const text = formatDiagnosticLog({
    env,
    entries: [{ time: "2026-12-04T00:00:00.000Z", source: "whisper", level: "error", code: "NetworkError", message: "Failed to fetch" }],
  });
  assert.match(text, /Version: 0\.1\.0 Alpha/);
  assert.match(text, /Chrome 131 \/ macOS/);
  assert.match(text, /KI-Anbieter: openai/);
  assert.match(text, /Transkription: local \(small\)/);
  assert.match(text, /\[ERROR\] \[whisper\/NetworkError\] Failed to fetch/);
  assert.doesNotMatch(text, /sk-super-secret-value-123456/);
});
