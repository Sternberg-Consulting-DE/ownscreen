(() => {
  const providers = ["google", "outlook"];
  const invoke = window.__TAURI__.core.invoke;
  const controls = new Map();
  for (const source of providers) {
    const group = document.getElementById(source + "Agenda");
    const input = group.querySelector("input");
    const button = group.querySelector("button");
    const status = group.querySelector("output");
    const key = "ownscreen.agenda." + source;
    const saved = () => localStorage.getItem(key) || "";
    let revision = 0;
    async function set(account) {
      const id = ++revision;
      if (account && !input.reportValidity()) return;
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
      if (saved())
        status.textContent = "Refresh failed. Check your login. Retrying in five minutes.";
    });
    controls.set(source, () => (saved() ? set("") : Promise.resolve()));
    if (saved()) {
      input.value = saved();
      set(input.value);
    }
  }
  window.disconnectAgendas = () =>
    Promise.all([...controls.values()].map(disconnect => disconnect()));
})();
