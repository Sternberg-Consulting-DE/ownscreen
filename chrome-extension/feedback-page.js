import { initializeTheme } from "./theme.js";
import { localizeDocument, translateText, languageReady } from "./i18n.js";
import { feedbackMail, feedbackUrl, browserName, sendFeedback, loadDiagnostics, FEEDBACK_EMAIL } from "./feedback.js";
import { fitDiagnosticLog } from "./error-log.js";
import { FEEDBACK_ENDPOINT, FEEDBACK_CHECK_URL } from "./app-config.js";
import { startDotField } from "./dot-field.js";

const $ = id => document.getElementById(id);
const themeReady = initializeTheme().catch(() => {});
localizeDocument(document);
startDotField();

const form = $("feedbackForm");
// With a feedback service the form sends itself; without one (private
// builds) it hands a prefilled mail to the mail app.
const direct = Boolean(FEEDBACK_ENDPOINT && FEEDBACK_CHECK_URL);
const details = { version: globalThis.chrome?.runtime?.getManifest?.().version || "", browser: browserName(navigator.userAgent) };
const kind = () => form.elements.kind.value;
const update = () => {
  $("stepsField").hidden = kind() !== "bug";
  $("logField").hidden = !direct || kind() !== "bug";
  $("issueLink").href = feedbackUrl({ kind: kind(), ...details });
};
const say = (text, error = false) => {
  $("status").textContent = text ? translateText(text) : "";
  $("status").dataset.error = String(error);
};

const mailButton = form.querySelector("button[value=mail]");
for (const node of form.querySelectorAll("[data-mode]")) node.hidden = node.dataset.mode !== (direct ? "send" : "mail");

if (new URLSearchParams(location.search).get("kind") === "bug") form.elements.kind.value = "bug";
update();
form.addEventListener("change", update);
// Empty or only spaces: the form shows its own (translated) message, not the browser's.
$("description").addEventListener("input", () => $("description").setCustomValidity(""));
// The log is read anew for the preview and for each message, so it follows
// a language switch and a "Log leeren" in the settings. It is labelled in the
// interface language and stays below the feedback service's limit (24,000
// characters) by leaving out the oldest entries.
const MAX_SENT_LOG = 20000;
const diagnosticLog = async () => {
  if (!direct) return "";
  await languageReady;
  const log = await loadDiagnostics().catch(() => null);
  return log ? fitDiagnosticLog(log, MAX_SENT_LOG, translateText) : "";
};
const showLog = async () => { $("logPreview").textContent = await diagnosticLog(); };
void showLog();
new MutationObserver(showLog).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
$("logPreview").closest("details").addEventListener("toggle", showLog);
$("details").textContent = [details.version && `OwnScreen ${details.version}`, details.browser].filter(Boolean).join(", ");

// The bot check (Cloudflare Turnstile) runs on the OwnScreen website in a
// frame, because extension pages may not load Cloudflare's script.
let token = "";
const tokenWaiters = new Set();
const check = $("botCheck");
const checkOrigin = direct ? new URL(FEEDBACK_CHECK_URL).origin : "";
if (direct) {
  // The check speaks the saved language and theme, so wait until both are known.
  Promise.all([themeReady, languageReady]).then(() => {
    const theme = document.documentElement.dataset.theme || "";
    check.src = `${FEEDBACK_CHECK_URL}#${new URLSearchParams({ origin: location.origin, theme, lang: document.documentElement.lang })}`;
    check.hidden = false;
  });
  addEventListener("message", event => {
    if (event.origin !== checkOrigin || event.source !== check.contentWindow || event.data?.source !== "ownscreen-feedback-check") return;
    const { type } = event.data;
    if (type === "token" && typeof event.data.token === "string") {
      token = event.data.token;
      for (const resolve of tokenWaiters) resolve(token);
      tokenWaiters.clear();
    } else if (type === "expired" || type === "error") token = "";
    else if (type === "size") check.style.height = `${Math.min(Math.max(Number(event.data.height) || 0, 0), 400)}px`;
  });
}
const nextToken = (wait = 15000) => token ? Promise.resolve(token) : new Promise(resolve => {
  tokenWaiters.add(resolve);
  setTimeout(() => { tokenWaiters.delete(resolve); resolve(""); }, wait);
});
// Tokens are single-use; ask for a fresh one after every attempt.
const renewToken = () => { token = ""; check.contentWindow?.postMessage({ type: "reset" }, checkOrigin); };

const FAILURES = {
  rate: "Zu viele Nachrichten in kurzer Zeit. Versuch es in einer Minute noch einmal.",
  verification: "Die Sicherheitsprüfung hat nicht geklappt. Versuch es noch einmal oder schreib uns per Mail.",
  network: "Keine Verbindung zum Server. Prüfe deine Internetverbindung oder schreib uns per Mail.",
  message: "Die Nachricht ist zu lang. Kürze sie oder schreib uns per Mail.",
  send: "Senden hat nicht geklappt. Schreib uns stattdessen per Mail.",
};

async function send() {
  // Locked while sending, so nothing typed now is lost when the form clears.
  const controls = [...form.elements].filter(control => !control.disabled);
  const lock = locked => { for (const control of controls) control.disabled = locked; };
  lock(true);
  say("Wird gesendet …");
  const message = {
    kind: kind(), description: $("description").value, steps: kind() === "bug" ? $("steps").value : "",
    email: $("email").value.trim(), website: form.elements.website.value, ...details,
  };
  const withLog = kind() === "bug" && $("includeLog").checked;
  try {
    const current = await nextToken();
    // Read only now: the log may have been cleared while the check ran.
    const log = withLog ? await diagnosticLog() : "";
    const result = current
      ? await sendFeedback({ ...message, log, token: current }, { endpoint: FEEDBACK_ENDPOINT })
      : { ok: false, reason: "verification" };
    renewToken();
    if (result.ok) {
      form.elements.description.value = "";
      form.elements.steps.value = "";
      mailButton.hidden = true;
      say("Danke! Deine Nachricht ist angekommen.");
      return;
    }
    say(FAILURES[result.reason] || FAILURES.send, true);
    // The mail app stays as a way out when sending does not work.
    mailButton.hidden = false;
    mailButton.classList.replace("primary", "secondary");
  } finally {
    lock(false);
    // Back to where the next step is: a new message, or the mail app as a way out.
    (mailButton.hidden ? $("description") : mailButton).focus();
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  if (!$("description").value.trim()) {
    $("description").setCustomValidity(translateText("Bitte beschreibe kurz, worum es geht."));
    $("description").reportValidity();
    $("description").focus();
    return;
  }
  if (event.submitter?.value === "mail" || !direct) {
    location.href = feedbackMail({ kind: kind(), description: $("description").value, steps: kind() === "bug" ? $("steps").value : "", ...details });
    return;
  }
  void send();
});
// Filled in at runtime: the address is not in the page source or the repository.
$("mailAddress").textContent = FEEDBACK_EMAIL;
$("mailAddress").href = `mailto:${FEEDBACK_EMAIL}`;
$("description").focus();
