(() => {
  const providers = ["google", "outlook"];
  const invoke = window.__TAURI__.core.invoke;
  const controls = new Map(),
    links = new Map();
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
    let revision = 0,
      checking = false,
      problem = "";
    function report(active, text = "") {
      checking = active;
      problem = text;
      window.dispatchEvent(new CustomEvent("ownscreen-agenda", { detail: source }));
    }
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
        if (id === revision)
          status.textContent =
            String(error) +
            (mac ? " Easier on a Mac: choose Add Google or Microsoft account above." : "");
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
      report(!!account);
      try {
        await invoke("agenda_set", { source, account });
        if (id !== revision) return;
        status.textContent = account ? "Calendar updated" : "Disconnected";
        report(false);
      } catch (error) {
        if (id !== revision) return;
        status.textContent = String(error);
        report(false, String(error));
      }
    }
    button.onclick = () => {
      if (saved()) return set("");
      if (input.reportValidity()) return set(input.value.trim());
    };
    window.addEventListener("ownscreen-" + source + "-updated", () => {
      if (!saved()) return;
      status.textContent = "Calendar updated";
      report(false);
    });
    window.addEventListener("ownscreen-" + source + "-failed", () => {
      if (!saved()) return;
      status.textContent = "Refresh failed. Check your login. Retrying automatically.";
      report(false, status.textContent);
    });
    controls.set(source, () => (saved() ? set("") : cancel()));
    links.set(source, {
      state: () => ({ address: saved(), checking, problem }),
      connect(address) {
        input.value = address;
        return set(address);
      },
    });
    if (saved()) {
      input.value = saved();
      set(input.value);
    }
  }
  // The setup guide signs in and connects with one click.
  window.agendaLink = {
    state: source => links.get(source).state(),
    connect: (source, address) => links.get(source).connect(address),
  };
  window.disconnectAgendas = () =>
    Promise.all([...controls.values()].map(disconnect => disconnect()));
})();
