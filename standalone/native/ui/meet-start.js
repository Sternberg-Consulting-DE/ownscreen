// A single opt-in applies only to the invited room and the suggested window.
(() => {
  const get = id => document.getElementById(id);
  const button = get("cancelMeet");
  const invoke = window.__TAURI__.core.invoke;
  const status = get("status");
  let revision = 0;

  function cancel() {
    revision++;
    if (button.hidden) return;
    button.hidden = true;
    invoke("wait_for_meet", { code: null }).catch(() => {});
    status.textContent = "Automatic start cancelled. Start manually when ready.";
  }
  button.onclick = cancel;
  for (const name of ["pagehide", "ownscreen-cancel-meet", "ownscreen-meeting-armed"])
    window.addEventListener(name, cancel);
  for (const name of ["input", "change", "submit"])
    document.querySelector("form").addEventListener(name, cancel, true);
  for (const id of ["photo", "browse", "refresh", "calendarButton"])
    get(id).addEventListener("click", cancel, true);

  window.waitForMeet = async ({ code, ticket: meetingTicket }, id, pattern) => {
    cancel();
    if (!Number.isSafeInteger(meetingTicket) || meetingTicket <= 0) {
      status.textContent = "Automatic start unavailable. Start manually when ready.";
      return;
    }
    const ticket = revision;
    const same = () =>
      ticket === revision &&
      get("captureMode").value === "screen" &&
      get("source").value === id &&
      !document.querySelector("dialog[open]");
    const verify = async () => {
      if (!same()) return false;
      const windows = (await invoke("sources")).filter(
        item => item.id.startsWith("window-") && pattern.test(item.name),
      );
      return same() && windows.length === 1 && windows[0].id === id;
    };
    if (!same() || get("record").disabled) return;
    button.hidden = false;
    status.textContent =
      "Waiting up to 90 seconds for Chrome and the OwnScreen helper to confirm this call.";
    try {
      const joined = await invoke("wait_for_meet", { code });
      if (!same() || get("record").disabled) return;
      if (joined !== true) {
        status.textContent = "Join not confirmed. Check the selected window and start manually.";
        return;
      }
      if (
        get("askStorage").checked ||
        (get("warnAudio").checked && (!get("mic").checked || !get("audio").checked))
      ) {
        status.textContent = "Joined. Start manually to review your audio or recording folder.";
        return;
      }
      button.hidden = true;
      const confirmedAt = Date.now();
      const limit = 5000 + 1000 * Number(get("countdown").value);
      await window.start({
        verify: async () => (await verify()) && Date.now() - confirmedAt < limit,
        meetingTicket,
      });
    } catch (error) {
      if (same()) status.textContent = String(error);
    } finally {
      if (ticket === revision) button.hidden = true;
    }
  };
})();
