// "Feedback" links open the extension's own feedback form (feedback.html),
// which sends the message to the feedback service (feedback-worker/), a bug
// report with the diagnostic log unless it is unticked; without a service it
// hands a prefilled mail to the user's mail app. data-feedback="bug" opens the
// in-extension bug report dialog with prefilled diagnostic logs, an email
// (mailto:) action, log file download, copy, and GitHub; with a modifier key it
// opens the feedback form with "bug" preselected.
import { translateText } from "./i18n.js";
import { clearDiagnostics, collectEnvironmentInfo, detectBrowserAndOS, formatDiagnosticLog, readDiagnostics } from "./error-log.js";
import { loadAISettings } from "./ai-settings.js";

export const PROJECT_URL = "https://github.com/Sternberg-Consulting-DE/ownscreen";
// Assembled at runtime so address harvesters scanning the public source miss it.
export const FEEDBACK_EMAIL = ["feedback", "sternberg-consulting.com"].join(String.fromCharCode(64));
export const BUG_REPORT_EMAIL = FEEDBACK_EMAIL;

// Options of the "kind" dropdown in .github/ISSUE_TEMPLATE/feedback.yml.
const KINDS = { bug: "Something doesn't work (bug)", idea: "Idea or feature request" };
const SUBJECTS = { bug: "OwnScreen: Fehler", idea: "OwnScreen: Idee" };
const MAX_MAILTO_BODY = 1500;
const MAX_GITHUB_TEXT = 3500;

const TEXT = Object.freeze({
  title: "Fehler melden",
  intro: "Beschreibe kurz, was passiert ist. Das Diagnose-Log wird automatisch bereinigt und enthält keine API-Schlüssel, Passwörter, Transkripte oder Aufnahmen.",
  descriptionLabel: "Was ist passiert?",
  descriptionPlaceholder: "Was hast du versucht und welche Fehlermeldung kam?",
  stepsLabel: "Schritte zum Nachstellen (optional)",
  stepsPlaceholder: "1. Aufnahme gestartet\n2. …",
  includeLog: "Diagnose-Log beifügen",
  privacyNote: "Keine API-Schlüssel, Tokens, Transkripte oder E-Mail-Adressen enthalten.",
  previewLabel: "Diagnose-Log anzeigen",
  clearLog: "Log leeren",
  cleared: "Diagnose-Log geleert.",
  openEmail: "E-Mail öffnen",
  downloadLog: "Log-Datei herunterladen",
  openGithub: "Auf GitHub melden",
  copyReport: "Bericht kopieren",
  close: "Schließen",
  emailOpened: "E-Mail-Programm geöffnet. Bei langen Logs kannst du die heruntergeladene Datei anhängen.",
  downloaded: "Log-Datei „ownscreen-diagnostics.txt“ heruntergeladen.",
  copied: "Fehlerbericht und Diagnose-Log kopiert.",
  copyFailed: "Kopieren hat nicht geklappt. Lade stattdessen die Log-Datei herunter.",
  needDescription: "Bitte beschreibe kurz, was passiert ist.",
});
export const BUG_REPORT_TEXTS = Object.freeze(Object.values(TEXT));

export function feedbackUrl({ version = "", browser = "", kind = "", description = "", steps = "" } = {}) {
  const url = new URL(`${PROJECT_URL}/issues/new`);
  url.searchParams.set("template", "feedback.yml");
  if (KINDS[kind]) url.searchParams.set("kind", KINDS[kind]);
  if (version) url.searchParams.set("version", version);
  if (browser) url.searchParams.set("browser", browser);
  if (description) url.searchParams.set("description", String(description).slice(0, MAX_GITHUB_TEXT));
  if (steps) url.searchParams.set("steps", String(steps).slice(0, 1500));
  return url.href;
}

export function feedbackPageUrl(kind = "") {
  return kind === "bug" ? "feedback.html?kind=bug" : "feedback.html";
}

export function feedbackMail({ kind = "idea", description = "", steps = "", version = "", browser = "" } = {}) {
  const sections = [
    description.trim(),
    steps.trim() && `${translateText("Schritte zum Nachstellen")}:\n${steps.trim()}`,
    [version && `${translateText("Version")}: OwnScreen ${version}`, browser && `${translateText("Browser")}: ${browser}`].filter(Boolean).join("\n"),
  ].filter(Boolean);
  // RFC 6068 wants CRLF line breaks, and %20 rather than + for spaces.
  const body = sections.join("\n\n").replace(/\r?\n/g, "\r\n");
  const query = new URLSearchParams({ subject: translateText(SUBJECTS[kind] || SUBJECTS.idea), body });
  return `mailto:${FEEDBACK_EMAIL}?${query.toString().replaceAll("+", "%20")}`;
}

// Posts a feedback message to the feedback service (feedback-worker/), which
// mails it to the feedback inbox. Answers { ok } or { ok: false, reason }.
export async function sendFeedback(message, { endpoint, fetch = globalThis.fetch.bind(globalThis) }) {
  try {
    const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(message) });
    if (response.ok) return { ok: true };
    const { error } = await response.json().catch(() => ({}));
    return { ok: false, reason: ["rate", "verification", "message"].includes(error) ? error : "send" };
  } catch {
    return { ok: false, reason: "network" };
  }
}

export function buildBugReportText({ description = "", steps = "", diagnostics = "", includeLog = true } = {}) {
  const parts = [];
  if (description.trim()) parts.push(`Fehlerbeschreibung:\n${description.trim()}`);
  if (steps.trim()) parts.push(`Schritte zum Nachstellen:\n${steps.trim()}`);
  if (includeLog && diagnostics.trim()) parts.push(diagnostics.trim());
  return parts.join("\n\n");
}

export function bugReportMailtoUrl({
  to = BUG_REPORT_EMAIL,
  version = "",
  description = "",
  steps = "",
  diagnostics = "",
  includeLog = true,
} = {}) {
  const subject = version ? `OwnScreen Fehlerbericht (v${version})` : "OwnScreen Fehlerbericht";
  let body = buildBugReportText({ description, steps, diagnostics, includeLog });
  if (body.length > MAX_MAILTO_BODY) {
    body = `${body.slice(0, MAX_MAILTO_BODY - 90).trimEnd()}\n\n[Gekürzt – vollständiges Log bitte als Datei ownscreen-diagnostics.txt anhängen]`;
  }
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export function browserName(agent = "") {
  const { browser, os } = detectBrowserAndOS(agent);
  return browser && os ? `${browser} (${os})` : browser;
}

function ensureDialogStyles() {
  if (typeof document === "undefined" || document.querySelector('link[data-ownscreen-bug-report-css]')) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "bug-report.css";
  link.dataset.ownscreenBugReportCss = "1";
  document.head?.append(link);
}

// Button label with a leading icon; the icon files are masks set in bug-report.css.
function labelWithIcon(button, icon, text) {
  const mark = document.createElement("span");
  mark.className = "bug-report-icon";
  mark.dataset.icon = icon;
  mark.setAttribute("aria-hidden", "true");
  button.replaceChildren(mark, text);
}

function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The stored log entries and the environment they are reported with.
export async function loadDiagnostics({
  version = globalThis.chrome?.runtime?.getManifest?.().version || "",
  storage = globalThis.chrome?.storage?.local,
  aiSettings,
} = {}) {
  const [entries, loadedAI] = await Promise.all([
    readDiagnostics(storage),
    aiSettings !== undefined ? Promise.resolve(aiSettings) : loadAISettings().catch(() => null),
  ]);
  const env = collectEnvironmentInfo({
    manifest: globalThis.chrome?.runtime?.getManifest?.() || (version ? { version } : {}),
    aiSettings: loadedAI,
  });
  return { entries, env };
}

export async function openBugReportDialog({
  version = globalThis.chrome?.runtime?.getManifest?.().version || "",
  browser = browserName(globalThis.navigator?.userAgent || ""),
  storage = globalThis.chrome?.storage?.local,
  aiSettings,
  onMailto,
  onGithub,
} = {}) {
  if (typeof document === "undefined") return null;
  document.querySelector("dialog.bug-report-dialog")?.remove();
  ensureDialogStyles();

  const { entries, env } = await loadDiagnostics({ version, storage, aiSettings });
  let currentEntries = entries;
  let diagnosticsText = formatDiagnosticLog({ env, entries: currentEntries });

  const dialog = document.createElement("dialog");
  dialog.className = "bug-report-dialog";
  dialog.setAttribute("aria-labelledby", "bugReportTitle");

  const header = document.createElement("div");
  header.className = "bug-report-header";
  const headingWrap = document.createElement("div");
  const title = document.createElement("h2");
  title.id = "bugReportTitle";
  title.textContent = TEXT.title;
  const intro = document.createElement("p");
  intro.className = "bug-report-intro";
  intro.textContent = TEXT.intro;
  headingWrap.append(title, intro);
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bug-report-close";
  closeBtn.setAttribute("aria-label", TEXT.close);
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", () => dialog.close());
  header.append(headingWrap, closeBtn);

  const form = document.createElement("form");
  form.className = "bug-report-form";
  form.noValidate = true;

  const descField = document.createElement("label");
  descField.className = "bug-report-field";
  const descLabel = document.createElement("span");
  descLabel.textContent = TEXT.descriptionLabel;
  const descInput = document.createElement("textarea");
  descInput.name = "description";
  descInput.required = true;
  descInput.placeholder = TEXT.descriptionPlaceholder;
  descField.append(descLabel, descInput);

  const stepsField = document.createElement("label");
  stepsField.className = "bug-report-field";
  const stepsLabel = document.createElement("span");
  stepsLabel.textContent = TEXT.stepsLabel;
  const stepsInput = document.createElement("textarea");
  stepsInput.name = "steps";
  stepsInput.className = "bug-report-steps";
  stepsInput.placeholder = TEXT.stepsPlaceholder;
  stepsField.append(stepsLabel, stepsInput);

  const logRow = document.createElement("div");
  logRow.className = "bug-report-log-row";
  const checkLabel = document.createElement("label");
  checkLabel.className = "bug-report-check";
  const includeLog = document.createElement("input");
  includeLog.type = "checkbox";
  includeLog.checked = true;
  checkLabel.append(includeLog, TEXT.includeLog);
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "button bug-report-clear";
  labelWithIcon(clearBtn, "eraser", TEXT.clearLog);
  logRow.append(checkLabel, clearBtn);

  const privacyNote = document.createElement("p");
  privacyNote.className = "bug-report-privacy";
  privacyNote.textContent = TEXT.privacyNote;

  const details = document.createElement("details");
  details.className = "bug-report-details";
  const summary = document.createElement("summary");
  summary.textContent = TEXT.previewLabel;
  const preview = document.createElement("pre");
  preview.className = "bug-report-preview";
  preview.textContent = diagnosticsText;
  details.append(summary, preview);

  const actions = document.createElement("div");
  actions.className = "bug-report-actions";
  const emailBtn = document.createElement("button");
  emailBtn.type = "submit";
  emailBtn.className = "button primary";
  labelWithIcon(emailBtn, "mail", TEXT.openEmail);

  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "button";
  labelWithIcon(downloadBtn, "download", TEXT.downloadLog);

  const githubBtn = document.createElement("button");
  githubBtn.type = "button";
  githubBtn.className = "button";
  labelWithIcon(githubBtn, "external-link", TEXT.openGithub);

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "button";
  labelWithIcon(copyBtn, "copy", TEXT.copyReport);

  actions.append(emailBtn, downloadBtn, githubBtn, copyBtn);

  const status = document.createElement("p");
  status.className = "bug-report-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const setStatus = (message, error = false) => {
    status.textContent = message;
    status.dataset.error = String(error);
  };

  clearBtn.addEventListener("click", async () => {
    await clearDiagnostics(storage);
    currentEntries = [];
    diagnosticsText = formatDiagnosticLog({ env, entries: currentEntries });
    preview.textContent = diagnosticsText;
    setStatus(TEXT.cleared);
  });

  const payload = () => ({
    version,
    browser,
    description: descInput.value.trim(),
    steps: stepsInput.value.trim(),
    diagnostics: diagnosticsText,
    includeLog: includeLog.checked,
  });

  form.addEventListener("submit", event => {
    event.preventDefault();
    const data = payload();
    if (!data.description) {
      setStatus(TEXT.needDescription, true);
      descInput.focus();
      return;
    }
    const mailto = bugReportMailtoUrl(data);
    if (onMailto) onMailto(mailto);
    else {
      const link = document.createElement("a");
      link.href = mailto;
      document.body.append(link);
      link.click();
      link.remove();
    }
    setStatus(TEXT.emailOpened);
  });

  downloadBtn.addEventListener("click", () => {
    const data = payload();
    const fullText = buildBugReportText({ ...data, includeLog: true });
    downloadTextFile("ownscreen-diagnostics.txt", fullText + "\n");
    setStatus(TEXT.downloaded);
  });

  githubBtn.addEventListener("click", () => {
    const data = payload();
    const descriptionWithLog = data.includeLog
      ? [data.description, "```text\n" + data.diagnostics + "\n```"].filter(Boolean).join("\n\n")
      : data.description;
    const url = feedbackUrl({
      version: data.version,
      browser: data.browser,
      kind: "bug",
      description: descriptionWithLog,
      steps: data.steps,
    });
    if (onGithub) onGithub(url);
    else window.open(url, "_blank", "noopener");
  });

  copyBtn.addEventListener("click", async () => {
    const fullText = buildBugReportText(payload());
    try {
      await navigator.clipboard.writeText(fullText);
      setStatus(TEXT.copied);
    } catch {
      setStatus(TEXT.copyFailed, true);
    }
  });

  form.append(descField, stepsField, logRow, privacyNote, details, actions, status);
  dialog.append(header, form);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  descInput.focus();
  return dialog;
}

export function wireFeedbackLinks(root = document) {
  const details = { version: globalThis.chrome?.runtime?.getManifest?.().version, browser: browserName(navigator.userAgent) };
  for (const link of root.querySelectorAll("a[data-feedback]")) {
    const kind = link.dataset.feedback;
    link.href = feedbackPageUrl(kind);
    link.target = "_blank";
    link.rel = "noopener";
    if (kind === "bug" && !link.dataset.bugDialogWired) {
      link.dataset.bugDialogWired = "1";
      link.addEventListener("click", event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        void openBugReportDialog(details);
      });
    }
  }
}
