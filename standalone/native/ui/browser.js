(() => {
  const get = id => document.getElementById(id);
  const dialog = get("browserDialog"),
    mode = get("browserMode"),
    start = get("queueBrowser"),
    cancel = get("cancelBrowser"),
    message = get("browserStatus");
  let expiry;
  get("browserButton").onclick = () => dialog.showModal();
  get("closeBrowser").onclick = () => dialog.close();
  async function update(action) {
    start.disabled = cancel.disabled = mode.disabled = true;
    try {
      await window.__TAURI__.core.invoke("browser_capture", { mode: action });
      clearTimeout(expiry);
      cancel.hidden = !action;
      message.textContent = action
        ? "Ready for two minutes. Closing this window keeps the request available."
        : "Any unclaimed request has been cancelled.";
      if (action)
        expiry = setTimeout(() => {
          cancel.hidden = true;
          mode.disabled = start.disabled = false;
          message.textContent = "The request window has ended. Prepare another if needed.";
        }, 120000);
    } catch (error) {
      message.textContent = String(error);
    } finally {
      cancel.disabled = false;
      start.disabled = mode.disabled = !cancel.hidden;
    }
  }
  start.onclick = () => update(mode.value);
  cancel.onclick = () => update(null);
})();
