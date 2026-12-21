(() => {
  const get = id => document.getElementById(id);
  get("feedbackAddress").textContent = ["feedback", "sternberg-consulting.com"].join("@");
  const { invoke } = window.__TAURI__.core;
  const dialog = get("feedbackDialog"),
    message = get("feedbackText"),
    include = get("feedbackInclude"),
    preview = get("feedbackPreview"),
    result = get("feedbackResult"),
    copy = get("copyFeedback"),
    draft = get("draftFeedback");
  let diagnostics = "",
    revision = 0;
  function refresh() {
    revision++;
    result.textContent = "";
    copy.disabled = draft.disabled = !message.value.trim();
    preview.value = [message.value.trim(), include.checked && diagnostics]
      .filter(Boolean)
      .join("\n\n");
  }
  get("feedbackButton").onclick = async () => {
    dialog.showModal();
    message.focus();
    refresh();
    try {
      diagnostics = await invoke("feedback_info");
      include.disabled = !diagnostics;
    } catch {
      include.disabled = true;
      result.textContent = "System details unavailable. You can still write a report.";
    }
  };
  message.oninput = include.onchange = refresh;
  get("closeFeedback").onclick = () => dialog.close();
  dialog.onclose = () => {
    message.value = "";
    include.checked = false;
    include.disabled = true;
    refresh();
  };
  async function submit(mail) {
    const text = preview.value,
      id = revision;
    if (!message.value.trim() || draft.disabled) return;
    copy.disabled = draft.disabled = true;
    try {
      if (mail) await invoke("feedback_draft", { text });
      else await navigator.clipboard.writeText(text);
      if (id === revision)
        result.textContent = mail ? "Draft handed to your mail app." : "Report copied.";
    } catch (error) {
      if (id === revision) {
        preview.select();
        result.textContent = mail ? String(error) : "Copy the selected text manually.";
      }
    } finally {
      if (id === revision) copy.disabled = draft.disabled = false;
    }
  }
  copy.onclick = () => submit(false);
  draft.onclick = () => submit(true);
})();
