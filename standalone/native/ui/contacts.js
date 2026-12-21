(() => {
  const get = id => document.getElementById(id);
  const panel = get("linkContacts"),
    saved = get("linkSaved"),
    email = get("linkRecipient"),
    name = get("linkPerson"),
    status = get("contactStatus");
  const save = get("saveContact"),
    forget = get("forgetContact"),
    draft = get("draftLink");
  let account,
    entries = [],
    version = 0,
    pending = false;
  function update() {
    saved.disabled = email.disabled = name.disabled = pending;
    const [local, domain] = email.value.split("@");
    const invalid =
      !email.validity.valid ||
      !domain?.includes(".") ||
      !/^[a-z0-9_+.-]{1,64}$/i.test(local) ||
      local.startsWith(".") ||
      local.endsWith(".") ||
      local.includes("..");
    if (email.value && invalid) status.textContent = "Enter one complete email address.";
    save.disabled = draft.disabled = pending || invalid;
    forget.disabled = pending || !saved.value;
    save.textContent = saved.value ? "Update contact" : "Save contact";
  }
  function select() {
    const contact = entries.find(entry => entry.email === saved.value);
    email.value = contact?.email || "";
    name.value = contact?.name || "";
    status.textContent = "";
    update();
  }
  saved.onchange = select;
  email.oninput = () => {
    const address = email.value.trim().toLowerCase();
    const match = entries.find(entry => entry.email === address);
    if (saved.value && !match) name.value = "";
    saved.value = match?.email || "";
    if (match) name.value = match.name;
    status.textContent = "";
    update();
  };
  function reset() {
    version++;
    pending = false;
    panel.open = false;
    account = null;
    entries = [];
    saved.replaceChildren();
    select();
  }
  window.linkContactsUI = {
    reset,
    setAccount(remote) {
      reset();
      account = JSON.stringify([remote.type, remote.name]);
    },
  };
  async function action(mode) {
    if (!account || pending || !panel.open) return;
    if ((mode === "save" || mode === "draft") && !email.reportValidity()) return;
    const key = "ownscreen.contacts." + account;
    const id = version;
    const storage = {
      get: async field => ({ [field]: JSON.parse(localStorage.getItem(key) || "[]") }),
      set: async data => localStorage.setItem(key, JSON.stringify(data.shareContacts)),
    };
    const recipient = email.value.trim(),
      person = name.value.trim();
    pending = true;
    status.textContent = "";
    update();
    try {
      if (mode === "draft") {
        await window.__TAURI__.core.invoke("link_draft", {
          recipient,
          url: get("sharedUrl").value,
        });
        if (id === version) status.textContent = "Draft handed to your mail app.";
        return;
      }
      const api = await import("./shared/share-contacts.js");
      if (id !== version) return;
      if (mode === "save") {
        await api.rememberContacts(storage, [recipient]);
        await api.renameContact(storage, recipient, person);
      } else if (mode === "forget") await api.deleteContact(storage, saved.value);
      const list = await api.loadContacts(storage);
      if (id !== version) return;
      entries = list;
      saved.replaceChildren(
        new Option("New recipient", ""),
        ...entries.map(
          entry =>
            new Option(entry.name ? entry.name + " · " + entry.email : entry.email, entry.email),
        ),
      );
      if (mode === "save") saved.value = api.normalizeEmail(recipient);
      select();
      if (mode !== "load")
        status.textContent = mode === "save" ? "Contact saved." : "Contact forgotten.";
    } catch (error) {
      if (id === version)
        status.textContent =
          mode === "draft"
            ? String(error)
            : "Cannot access saved contacts. You can still enter an address.";
    } finally {
      if (id === version) {
        pending = false;
        update();
      }
    }
  }
  panel.ontoggle = () => {
    if (panel.open) action("load");
  };
  save.onclick = () => action("save");
  forget.onclick = () => action("forget");
  draft.onclick = () => action("draft");
})();
