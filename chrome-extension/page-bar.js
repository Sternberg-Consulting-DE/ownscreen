// OwnScreen's own pages refuse injected scripts, so they carry the recording
// bar's host themselves. The worker asks this page by its tab to show or
// remove the bar, just as it injects bar-host.js into web pages.
import "./bar-host.js";
import { sentByBackground } from "./capture-core.js";

// Known once the page has loaded; until then the page has no bar to offer.
let ownTabId;
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Every OwnScreen page hears the message; only the asked tab answers, since
  // the first answer is the one the worker gets.
  if (message?.target !== "page-bar" || !Number.isInteger(ownTabId) || message.tabId !== ownTabId || !sentByBackground(sender)) return;
  const host = globalThis.__ownscreenBarHost;
  if (message.action === "show" && typeof message.url === "string") sendResponse({ result: host.show(message.url) });
  else if (message.action === "destroy") { host.destroy(); sendResponse({ result: true }); }
});
// A recording may be waiting for a page that can hold its bar.
chrome.tabs.getCurrent().then(tab => {
  if (!Number.isInteger(tab?.id)) return;
  ownTabId = tab.id;
  chrome.runtime.sendMessage({ target: "background", type: "BAR_HOST_READY" }).catch(() => {});
}).catch(() => {});
