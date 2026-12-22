(() => {
  const providers = ["google", "outlook"];
  const invoke = window.__TAURI__.core.invoke;
  const controls = new Map();
  const dialog = document.getElementById("calendars");
  const mac = navigator.platform.startsWith("Mac");
  document.getElementById("macAccounts").hidden = !mac;
  document.getElementById("internetAccounts").onclick = async () => {
    const message = document.getElementById("calendarMessage");
    try {
      await invoke("calendar_accounts");
      message.textContent = "When Calendars is enabled, click Choose calendars.";
    } catch (error) {
      message.textContent = String(error);
    }
    message.scrollIntoView({ block: "nearest" });
  };
  for (const source of providers) {
    const group = document.getElementById(source + "Agenda");
    const input = group.querySelector("input");
    const button = group.querySelector("button");
    const status = group.querySelector("output");
    const key = "ownscreen.agenda." + source;
    const saved = () => localStorage.getItem(key) || "";
    let revision = 0;
    const login = document.getElementById(source + "Login");
    const label = login.textContent;
    function pending(active) {
      login.textContent = active ? "Cancel sign-in" : label;
      button.disabled = active;
      input.disabled = active || !!saved();
    }
    async function cancel() {
      if (!button.disabled) return;
      ++revision;
      pending(false);
      status.textContent = "Sign-in cancelled. You can close the browser tab.";
      await invoke("calendar_login", { source, cancel: true }).catch(() => {});
    }
    dialog.addEventListener("close", cancel);
    window.addEventListener("pagehide", cancel);
    login.onclick = async () => {
      if (button.disabled) return cancel();
      if (saved()) return;
      const id = ++revision;
      pending(true);
      status.textContent = "Complete sign-in in your browser. No calendar is connected yet.";
      try {
        const email = await invoke("calendar_login", { source, cancel: false });
        if (id !== revision || !dialog.open) return;
        input.value = email;
        status.textContent = "Check this address, then click Connect to enable reminders.";
      } catch (error) {
        if (id === revision) status.textContent = String(error);
      } finally {
        if (id === revision) pending(false);
      }
    };
    async function set(account) {
      const id = ++revision;
      if (account && !input.reportValidity()) return;
      login.hidden = !!account;
      input.disabled = !!account;
      button.textContent = account ? "Disconnect" : "Connect";
      status.textContent = account ? "Checking calendar…" : "";
      if (account) localStorage.setItem(key, account);
      else localStorage.removeItem(key);
      try {
        await invoke("agenda_set", { source, account });
        if (id === revision) status.textContent = account ? "Calendar updated" : "Disconnected";
      } catch (error) {
        if (id === revision) status.textContent = String(error);
      }
    }
    button.onclick = () => {
      if (saved()) return set("");
      if (input.reportValidity()) return set(input.value.trim());
    };
    window.addEventListener("ownscreen-" + source + "-updated", () => {
      if (saved()) status.textContent = "Calendar updated";
    });
    window.addEventListener("ownscreen-" + source + "-failed", () => {
      if (saved()) status.textContent = "Refresh failed. Check your login. Retrying automatically.";
    });
    controls.set(source, () => (saved() ? set("") : cancel()));
    if (saved()) {
      input.value = saved();
      set(input.value);
    }
  }
  window.disconnectAgendas = () =>
    Promise.all([...controls.values()].map(disconnect => disconnect()));
})();
