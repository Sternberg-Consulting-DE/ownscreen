import { initializeTheme } from "./theme.js";
import { localizeDocument } from "./i18n.js";

const query = new URLSearchParams(location.search), $ = id => document.getElementById(id);
const missing = (query.get("missing") || "").split(","), source = query.get("source");
const texts = {
  window: ["Für ein einzelnes Fenster liefert Chrome keinen Ton. Ohne Änderung ist in der Aufnahme nur dein Mikrofon zu hören.",
    ["Wähle im Chrome-Dialog „Gesamter Bildschirm“.", "Schalte dort „Systemaudio ebenfalls teilen“ ein."]],
  screen: ["Im Chrome-Dialog war der Systemton nicht freigegeben. Ohne Änderung ist in der Aufnahme nur dein Mikrofon zu hören.",
    ["Wähle erneut „Gesamter Bildschirm“.", "Schalte unten im Dialog „Systemaudio ebenfalls teilen“ ein."]],
  tab: ["Im Chrome-Dialog war der Ton des Tabs nicht freigegeben. Ohne Änderung ist in der Aufnahme nur dein Mikrofon zu hören.",
    ["Wähle erneut den Tab mit der Besprechung.", "Schalte unten im Dialog „Tab-Audio ebenfalls teilen“ ein."]],
};
const [text, steps] = texts[source] || texts.screen;
const silent = query.get("silent") === "1", microphoneOff = query.get("microphoneOff") === "1";
if (silent || (missing.includes("source") && (missing.includes("microphone") || microphoneOff))) {
  $("warningTitle").textContent = "Achtung: Es wird gar kein Ton aufgenommen";
  $("warningText").textContent = microphoneOff ? "Dein Mikrofon ist ausgeschaltet und der Ton der Quelle kommt nicht an. Die Aufnahme wäre stumm."
    : "Weder der Ton der anderen noch dein Mikrofon kommt an. Die Aufnahme wäre stumm.";
  $("warningSteps").replaceChildren(...steps.map(step => Object.assign(document.createElement("li"), { textContent: step })),
    ...(microphoneOff ? [] : [Object.assign(document.createElement("li"), { textContent: "Prüfe, ob Chrome dein Mikrofon verwenden darf." })]));
  if (silent) $("continueButton").hidden = true;
} else if (!missing.includes("source")) {
  $("warningTitle").textContent = "Achtung: Dein Mikrofon fehlt";
  $("warningText").textContent = "Dein Mikrofon wird nicht aufgenommen. Deine Stimme ist in der Aufnahme nicht zu hören.";
} else {
  $("warningText").textContent = text;
  $("warningSteps").replaceChildren(...steps.map(step => Object.assign(document.createElement("li"), { textContent: step })));
}
// Explain why the source sound matters wherever it is the missing part.
const sourceMissing = missing.includes("source") && !silent;
$("warningReason").hidden = !sourceMissing;
$("dontShowAgainRow").hidden = !sourceMissing || query.get("optional") !== "1";
initializeTheme().catch(() => {});
localizeDocument(document);
// One answer only: a second click would reach a worker that already moved on.
const answer = choice => {
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  return chrome.runtime.sendMessage({ target: "background", type: "AUDIO_WARNING_CHOICE", token: query.get("token"), choice,
    dontShowAgain: !$("dontShowAgainRow").hidden && $("dontShowAgain").checked });
};
$("retryButton").onclick = () => answer("retry");
$("continueButton").onclick = () => answer("continue");
$("cancelButton").onclick = () => answer("cancel");
$("retryButton").focus();
