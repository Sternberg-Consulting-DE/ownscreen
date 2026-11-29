// Shows a short confirmation in a page (the captured tab or the editor).
// chrome.scripting sends only this function's source, so it stays self-contained.
export function showClipboardNotice(text, ok) {
  if (!text) return;
  const host = document.createElement("div");
  host.setAttribute("data-ownscreen-clipboard", "");
  const root = host.attachShadow({ mode: "open" });
  // Constructed style sheets also work on pages whose CSP forbids styles.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`:host{all:initial;position:fixed;z-index:2147483647;left:50%;bottom:28px;transform:translateX(-50%);pointer-events:none}
    div{display:flex;align-items:center;gap:8px;padding:10px 16px;border-radius:999px;background:${ok ? "#137a4b" : "#9b2335"};color:#fff;
      font:600 14px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25);animation:in .18s ease-out}
    @keyframes in{from{opacity:0;transform:translateY(8px)}}`);
  root.adoptedStyleSheets = [sheet];
  const message = document.createElement("div");
  message.setAttribute("role", "status");
  message.textContent = (ok ? "✓ " : "") + text;
  root.append(message);
  (document.body || document.documentElement).append(host);
  setTimeout(() => host.remove(), 2400);
}
// --- end of showClipboardNotice

// Runs in the offscreen document, so it works whatever page is in front, even
// plain HTTP pages without a clipboard API. The async clipboard needs a focused
// page; instead the image opens as its own document in a frame, where Chrome's
// copy command puts the picture itself on the clipboard.
export async function copyImageToClipboard(blob, doc = document) {
  // Chrome's clipboard only takes PNG images.
  if (blob.type !== "image/png") {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close();
    blob = await canvas.convertToBlob({ type: "image/png" });
  }
  const url = URL.createObjectURL(blob), frame = doc.createElement("iframe");
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The image did not load")), 10000);
      frame.onload = resolve; frame.onerror = reject;
      frame.src = url; doc.body.append(frame);
    });
    const image = frame.contentDocument?.querySelector("img");
    // The frame's load already means the image loaded; decode() never settles
    // in an offscreen document, which is not rendered.
    if (!image?.complete || !image.naturalWidth) return false;
    return frame.contentDocument.execCommand("copy") === true;
  } catch { return false; }
  finally {
    clearTimeout(timer);
    // Chrome writes the picture after the command returns: removing the frame
    // at once would leave the clipboard unchanged.
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 5000);
  }
}
