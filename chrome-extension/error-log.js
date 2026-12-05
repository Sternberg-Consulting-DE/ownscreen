// Local diagnostic ring buffer for bug reports.
// Keeps only the most recent sanitized errors and warnings in chrome.storage.local
// so users can inspect and include them when reporting a bug. Never stores API keys,
// tokens, passwords, email addresses, query strings, transcripts, or local user paths.

export const DIAGNOSTIC_LOG_KEY = "diagnosticLog";
export const MAX_LOG_ENTRIES = 60;
const MAX_MESSAGE_LENGTH = 300;
const LEVELS = new Set(["error", "warn", "info"]);

let writeChain = Promise.resolve();

// A secret's name and its separator, then its value. A quoted value may hold
// escaped quotes at any depth, so it and the rest of the message go; a bare
// value ends at a space or delimiter.
const SECRET_VALUE = /\b(access_token|refresh_token|id_token|api[_-]?key|token|secret|password|passwd|code|client_secret)((?:\\*["'])?\s*[=:]\s*)(\\*["'][\s\S]*|[^\s&;,)}"']+)/gi;
const quoteOf = value => value.match(/^\\*["']/)?.[0] || "";

export function sanitizeLogText(value) {
  if (value === null || value === undefined) return "";
  let text = value instanceof Error ? (value.message || value.name || "Error") : String(value);
  text = text
    // Strip Bearer / Basic / token authorization headers.
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
    // Strip common API keys and JWTs.
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted-jwt]")
    .replace(/\b(?:sk-[a-z0-9-]*|AIza|gh[pousr]_|xox[baprs]-)[A-Za-z0-9_-]{10,}\b/g, "[redacted-key]")
    // Strip key/value secret parameters (token=..., api_key=..., password=..., etc.).
    // A quoted value goes as a whole, also with escaped quotes and as JSON
    // inside a string ("{\"apiKey\":\"…\"}").
    .replace(SECRET_VALUE, (match, name, separator, value) => `${name}${separator}${quoteOf(value)}[redacted]${quoteOf(value)}`)
    // Strip query strings and fragments from URLs (which may contain OAuth codes or share secrets).
    .replace(/(https?:\/\/[^\s?#)"']+)[?#][^\s)"']*/gi, "$1?[redacted]")
    // Strip email addresses.
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]")
    // Strip local user home directory paths (macOS, Linux, Windows, also with
    // JSON-escaped backslashes). Folder names may hold spaces, quotes or
    // " and ", so everything from the user folder to the end goes.
    .replace(/(?:\/Users\/|\/home\/|[A-Za-z]:\\{1,2}Users\\{1,2})[\s\S]*/gi, "[redacted-path]")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > MAX_MESSAGE_LENGTH) text = `${text.slice(0, MAX_MESSAGE_LENGTH - 1)}…`;
  return text;
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const message = sanitizeLogText(entry.message);
  if (!message) return null;
  const source = sanitizeLogText(entry.source || "extension").slice(0, 40) || "extension";
  const level = LEVELS.has(entry.level) ? entry.level : "error";
  const time = typeof entry.time === "string" && /^\d{4}-\d{2}-\d{2}T/.test(entry.time)
    ? entry.time
    : new Date().toISOString();
  const code = entry.code ? sanitizeLogText(entry.code).slice(0, 48) : "";
  return code ? { time, source, level, code, message } : { time, source, level, message };
}

export async function readDiagnostics(storage = globalThis.chrome?.storage?.local) {
  if (!storage?.get) return [];
  try {
    const stored = (await storage.get(DIAGNOSTIC_LOG_KEY))?.[DIAGNOSTIC_LOG_KEY];
    if (!Array.isArray(stored)) return [];
    return stored.map(normalizeEntry).filter(Boolean).slice(-MAX_LOG_ENTRIES);
  } catch {
    return [];
  }
}

export function recordDiagnostic(entry, storage = globalThis.chrome?.storage?.local) {
  const normalized = normalizeEntry(entry);
  if (!normalized || !storage?.get || !storage?.set) return Promise.resolve(null);
  writeChain = writeChain.catch(() => {}).then(async () => {
    try {
      const current = await readDiagnostics(storage);
      const next = [...current, normalized].slice(-MAX_LOG_ENTRIES);
      await storage.set({ [DIAGNOSTIC_LOG_KEY]: next });
      return normalized;
    } catch {
      return null;
    }
  });
  return writeChain;
}

export function clearDiagnostics(storage = globalThis.chrome?.storage?.local) {
  if (!storage?.remove && !storage?.set) return Promise.resolve(false);
  writeChain = writeChain.catch(() => {}).then(async () => {
    try {
      if (storage.remove) await storage.remove(DIAGNOSTIC_LOG_KEY);
      else await storage.set({ [DIAGNOSTIC_LOG_KEY]: [] });
      return true;
    } catch {
      return false;
    }
  });
  return writeChain;
}

const installedTargets = new WeakSet();

export function installGlobalErrorLogging(source, { target = globalThis, storage } = {}) {
  if (!target?.addEventListener || installedTargets.has(target)) return;
  installedTargets.add(target);
  target.addEventListener("error", event => {
    const error = event?.error;
    const message = error?.message || event?.message || "Uncaught error";
    void recordDiagnostic({ source, level: "error", code: error?.name || "Error", message }, storage);
  });
  target.addEventListener("unhandledrejection", event => {
    const reason = event?.reason;
    const message = reason instanceof Error ? reason.message : String(reason || "Unhandled promise rejection");
    const code = reason instanceof Error ? reason.name : "UnhandledRejection";
    void recordDiagnostic({ source, level: "error", code, message }, storage);
  });
}

export function detectBrowserAndOS(agent = globalThis.navigator?.userAgent || "") {
  const edge = agent.match(/Edg\/(\d+)/);
  const firefox = agent.match(/Firefox\/(\d+)/);
  const chrome = agent.match(/Chrome\/(\d+)/);
  const browser = edge ? `Edge ${edge[1]}` : firefox ? `Firefox ${firefox[1]}` : chrome ? `Chrome ${chrome[1]}` : "";
  const os = /Mac OS X|Macintosh/.test(agent) ? "macOS"
    : /Windows/.test(agent) ? "Windows"
    : /CrOS/.test(agent) ? "ChromeOS"
    : /Linux/.test(agent) ? "Linux"
    : "";
  return { browser, os };
}

export function collectEnvironmentInfo({ manifest, userAgent, language, aiSettings } = {}) {
  const currentManifest = manifest || globalThis.chrome?.runtime?.getManifest?.() || {};
  const { browser, os } = detectBrowserAndOS(userAgent ?? globalThis.navigator?.userAgent ?? "");
  const uiLang = language || globalThis.document?.documentElement?.lang || globalThis.navigator?.language || "";
  const info = {
    version: currentManifest.version_name || currentManifest.version || "",
    browser: [browser, os].filter(Boolean).join(" / "),
    language: uiLang,
  };
  if (aiSettings && typeof aiSettings === "object") {
    if (aiSettings.provider) info.aiProvider = String(aiSettings.provider);
    if (aiSettings.transcription?.engine) {
      info.transcription = aiSettings.transcription.engine === "cloud"
        ? `cloud (${aiSettings.transcription.cloudProvider || "unknown"})`
        : `local (${aiSettings.transcription.localModel || "base"})`;
    }
  }
  return info;
}

// `translate` labels the log in the interface language; the entries stay as they are.
export function formatDiagnosticLog({ env = {}, entries = [], omitted = 0 } = {}, translate = text => text) {
  const t = translate;
  const lines = [`=== ${t("OwnScreen Diagnose-Log")} ===`];
  if (env.version) lines.push(`${t("Version")}: ${env.version}`);
  if (env.browser) lines.push(`${t("Browser / OS")}: ${env.browser}`);
  if (env.language) lines.push(`${t("Sprache")}: ${env.language}`);
  if (env.aiProvider) lines.push(`${t("KI-Anbieter")}: ${env.aiProvider}`);
  if (env.transcription) lines.push(`${t("Transkription")}: ${env.transcription}`);
  lines.push(`${t("Zeitpunkt")}: ${new Date().toISOString()}`);
  lines.push("");
  if (!entries.length) {
    lines.push(t("Keine gespeicherten Fehler oder Warnungen."));
  } else {
    lines.push(`${t("Letzte Ereignisse")} (${entries.length}):`);
    if (omitted) lines.push(`(${omitted} ${t("ältere Einträge weggelassen")})`);
    for (const item of entries) {
      const tag = item.code ? `${item.source}/${item.code}` : item.source;
      lines.push(`[${item.time}] [${item.level.toUpperCase()}] [${tag}] ${item.message}`);
    }
  }
  return lines.join("\n");
}

// The log at most `max` characters long: the oldest entries go first.
export function fitDiagnosticLog({ env = {}, entries = [] } = {}, max, translate) {
  let kept = entries;
  let text = formatDiagnosticLog({ env, entries: kept }, translate);
  while (text.length > max && kept.length) {
    kept = kept.slice(Math.max(1, Math.ceil((text.length - max) / 300)));
    text = formatDiagnosticLog({ env, entries: kept, omitted: entries.length - kept.length }, translate);
  }
  return text.slice(0, max);
}
