import { initializeTheme } from "./theme.js";
import { localizeDocument, translateText } from "./i18n.js";
import { feedbackMail, feedbackUrl, browserName, FEEDBACK_EMAIL } from "./feedback.js";

const $ = id => document.getElementById(id);
initializeTheme().catch(() => {});
localizeDocument(document);

const form = $("feedbackForm");
const details = { version: globalThis.chrome?.runtime?.getManifest?.().version || "", browser: browserName(navigator.userAgent) };
const kind = () => form.elements.kind.value;
const update = () => {
  $("stepsField").hidden = kind() !== "bug";
  $("issueLink").href = feedbackUrl({ kind: kind(), ...details });
};

if (new URLSearchParams(location.search).get("kind") === "bug") form.elements.kind.value = "bug";
update();
form.addEventListener("change", update);
// Only spaces count as empty too; the browser alone would accept them.
$("description").addEventListener("input", () => $("description").setCustomValidity(""));
$("details").textContent = [details.version && `OwnScreen ${details.version}`, details.browser].filter(Boolean).join(", ");

form.addEventListener("submit", event => {
  event.preventDefault();
  if (!$("description").value.trim()) {
    $("description").setCustomValidity(translateText("Bitte beschreibe kurz, worum es geht."));
    $("description").reportValidity();
    $("description").focus();
    return;
  }
  location.href = feedbackMail({ kind: kind(), description: $("description").value, steps: kind() === "bug" ? $("steps").value : "", ...details });
  // The address appears only after a real submit, never in the page as loaded.
  $("mailAddress").textContent = FEEDBACK_EMAIL;
  $("mailAddress").href = `mailto:${FEEDBACK_EMAIL}`;
  $("sentNote").hidden = false;
});
$("description").focus();
