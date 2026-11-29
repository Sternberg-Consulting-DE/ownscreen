import { requestedKinds } from "./media-permission-state.js";

// The recorder runs in pages that cannot show Chrome's permission question
// (the offscreen document, a hidden capture tab). They ask the worker to open
// the permission page in a visible tab. The answer comes only once the page
// reports the requested kinds as allowed, or as a refusal when it is closed.
export const MEDIA_PERMISSION_PAGE = "media-permission.html";

export function registerMediaPermissionOpener(chrome) {
  const page = () => chrome.runtime.getURL(MEDIA_PERMISSION_PAGE);
  const urlFor = kinds => `${page()}?kinds=${kinds.join(",")}`;
  let waiting = [], queue = Promise.resolve();
  // Opens the page, or reuses an open one with the new kinds added. Returns its tab.
  const open = async kinds => {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
    const existing = contexts.find(context => context.documentUrl?.startsWith(page()) && Number.isInteger(context.tabId));
    if (!existing) return (await chrome.tabs.create({ url: urlFor(kinds), active: true })).id;
    const shown = requestedKinds(new URL(existing.documentUrl).searchParams.get("kinds"));
    const url = urlFor(requestedKinds([...shown, ...kinds].join(",")));
    await chrome.tabs.update(existing.tabId, url === existing.documentUrl ? { active: true } : { url, active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
    return existing.tabId;
  };
  const settle = (done, answer) => {
    waiting = waiting.filter(waiter => !done(waiter) || (waiter.reply(answer), false));
  };
  chrome.tabs.onRemoved.addListener(tabId => settle(waiter => waiter.tabId === tabId,
    { ok: false, error: "Der Zugriff wurde nicht erlaubt." }));
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.target !== "media-permission" || sender?.id !== chrome.runtime.id) return;
    if (message.type === "MEDIA_PERMISSION_GRANTED") {
      if (!sender.url?.startsWith(page())) return;
      const granted = Array.isArray(message.kinds) ? message.kinds : [];
      settle(waiter => waiter.kinds.every(kind => granted.includes(kind)), { ok: true });
      return;
    }
    if (message.type !== "OPEN_MEDIA_PERMISSION") return;
    if (!["offscreen.html", "controls.html"].map(path => chrome.runtime.getURL(path)).includes(sender.url)) return;
    const kinds = requestedKinds((Array.isArray(message.kinds) ? message.kinds : []).join(","));
    // Microphone and camera can fail together: one tab, opened one after the other.
    queue = queue.then(() => open(kinds)).then(
      tabId => { waiting.push({ kinds, tabId, reply: sendResponse }); },
      error => sendResponse({ ok: false, error: error.message }));
    return true;
  });
}

if (typeof ServiceWorkerGlobalScope !== "undefined" && globalThis.chrome?.runtime?.onMessage) registerMediaPermissionOpener(globalThis.chrome);
