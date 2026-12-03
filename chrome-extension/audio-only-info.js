import { initializeTheme } from "./theme.js";
import { localizeDocument } from "./i18n.js";

const $ = id => document.getElementById(id);
initializeTheme().catch(() => {});
localizeDocument(document);
// One answer only: the worker forgets the question after the first one.
// A refused answer stays readable here: a running recording keeps the window
// usable for later, an outdated question closes.
const answer = async choice => {
  const controls = document.querySelectorAll("button, input");
  for (const control of controls) control.disabled = true;
  const reply = await chrome.runtime.sendMessage({ target: "background", type: "AUDIO_ONLY_INFO_CHOICE", token: new URLSearchParams(location.search).get("token"),
    choice, dontShowAgain: $("dontShowAgain").checked }).catch(() => null);
  if (reply?.ok) return;
  if (!reply?.error || /Invalid/.test(reply.error)) { window.close(); return; }
  $("infoError").textContent = reply.error;
  $("infoError").hidden = false;
  for (const control of controls) control.disabled = false;
};
$("continueButton").onclick = () => answer("continue");
$("cancelButton").onclick = () => answer("cancel");
addEventListener("keydown", event => { if (event.key === "Escape") answer("cancel"); });
$("continueButton").focus();
