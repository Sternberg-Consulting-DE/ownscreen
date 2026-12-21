// Only loaded in the toolbar popup, after the normal menu has initialized.
import "./controls.js";
import { helperRequest, requestHelperPermission } from "./ai-helper.js";

const get = id => document.getElementById(id);
const button = document.createElement("button");
button.type = "button";
button.className = "listrow";
button.id = "desktopCapture";
button.textContent = "OwnScreen Desktop";
const notice = document.createElement("p");
notice.className = "hint";
notice.setAttribute("role", "status");
notice.hidden = true;
get("optionsButton").parentElement.append(button, notice);
function explain(en, de) {
  notice.hidden = false;
  notice.textContent = document.documentElement.lang.startsWith("de") ? de : en;
}
button.onclick = async () => {
  if (button.disabled || get("settingsButton").disabled) return;
  button.disabled = true;
  try {
    if (!(await requestHelperPermission())) {
      explain(
        "Allow access to the OwnScreen helper first.",
        "Erlaube zuerst den Zugriff auf den OwnScreen Helper.",
      );
      return;
    }
    const { mode } = await helperRequest({ type: "capture.claim" });
    if (get("settingsButton").disabled || get("settingsPanel").hidden) return;
    if (!["tab", "visible", "fullpage"].includes(mode)) {
      explain(
        "Prepare a new request in OwnScreen Desktop.",
        "Bereite einen neuen Auftrag in OwnScreen Desktop vor.",
      );
      return;
    }
    const tab = mode === "tab";
    const selection = document.querySelector(
      tab ? 'input[name="source"][value="tab"]' : '[data-capture="' + mode + '"]',
    );
    if (!selection || selection.disabled || selection.hidden) {
      explain("This tab cannot be captured.", "Dieser Tab kann nicht aufgenommen werden.");
      return;
    }
    get(tab ? "recordTab" : "screenshotTab").click();
    if (tab) selection.click();
    const target = tab ? get("startButton") : selection;
    // Chrome requires an explicit action in this tab. Never invoke the shutter.
    target.focus();
    target.scrollIntoView({ block: "nearest" });
    target.animate([{ outline: "3px solid currentColor" }, { outline: "3px solid transparent" }], {
      duration: 1200,
      iterations: 2,
    });
  } catch {
    explain(
      "Check the installed helper and reopen the extension.",
      "Prüfe den installierten Helper und öffne die Erweiterung erneut.",
    );
  } finally {
    button.disabled = false;
  }
};
