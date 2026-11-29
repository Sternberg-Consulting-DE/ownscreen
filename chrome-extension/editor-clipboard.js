import { showClipboardNotice } from "./screenshot-clipboard.js";
import { translateText } from "./i18n.js";

// A new screenshot opens here on top of the captured page, so the editor
// confirms the copy the worker made for it.
const id = new URLSearchParams(location.search).get("id");
(async () => {
  const { screenshotClipboard } = await chrome.storage.session.get("screenshotClipboard");
  if (!id || screenshotClipboard?.id !== id) return;
  await chrome.storage.session.remove("screenshotClipboard");
  showClipboardNotice(translateText(screenshotClipboard.copied ? "In die Zwischenablage kopiert"
    : "Der Screenshot konnte nicht in die Zwischenablage kopiert werden."), screenshotClipboard.copied);
})().catch(() => {});
