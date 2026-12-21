(() => {
  const get = id => document.getElementById(id);
  const dialog = get("cloud"),
    select = get("destination"),
    folder = get("uploadFolder"),
    send = get("sendFile"),
    close = get("closeCloud");
  const status = message => {
    get("uploadState").textContent = message;
  };
  const { invoke } = window.__TAURI__.core;
  let generation = 0,
    accounts = [],
    name,
    busy = false;
  const access = get("linkAccess"),
    create = get("createLink"),
    url = get("sharedUrl"),
    notice = get("linkState");
  let receipt, uploadedAccount;
  function clearLink() {
    receipt = uploadedAccount = null;
    get("linkOptions").hidden = true;
    access.replaceChildren();
    access.onchange();
  }
  access.onchange = () => {
    window.linkContactsUI.reset();
    url.value = "";
    notice.textContent = "";
    get("linkResult").hidden = true;
    create.disabled = !access.value || busy;
    get("accessInfo").textContent =
      access.value === "anyone"
        ? "Anyone with this link can view and download the original without signing in. Existing permissions remain."
        : access.value === "organization"
          ? "People signed in to your organization can use this link. Existing links and permissions remain."
          : "Optional. You can manage or revoke access in your cloud account.";
  };
  function offerLink(id, remote) {
    if (!Number.isSafeInteger(id) || id < 1) return;
    receipt = id;
    uploadedAccount = remote;
    access.replaceChildren(new Option("Choose access", ""));
    if (remote.type === "onedrive")
      access.add(new Option("My organization (work or school)", "organization"));
    access.add(new Option("Anyone with the link", "anyone"));
    get("linkOptions").hidden = false;
    access.onchange();
  }
  create.onclick = async () => {
    if (!receipt || !access.value || busy || create.disabled) return;
    busy = true;
    access.disabled = create.disabled = true;
    update();
    notice.textContent =
      "Checking the original against the uploaded copy and requesting a view link…";
    try {
      url.value = await invoke("cloud_link", { id: receipt, access: access.value });
      window.linkContactsUI.setAccount(uploadedAccount);
      get("linkResult").hidden = false;
      notice.textContent = "View link ready. Nothing has been sent to other people.";
    } catch (error) {
      notice.textContent = String(error);
      create.disabled = false;
    } finally {
      busy = access.disabled = false;
      update();
    }
  };
  get("copyLink").onclick = async () => {
    const value = url.value;
    if (!value || busy) return;
    try {
      await navigator.clipboard.writeText(value);
      if (url.value === value) notice.textContent = "Link copied.";
    } catch {
      if (url.value !== value) return;
      url.select();
      notice.textContent = "Copy the selected link manually.";
    }
  };
  function update() {
    select.disabled = folder.disabled = close.disabled = busy;
    send.disabled = busy || !select.value || !folder.value.trim();
  }
  select.onchange = folder.oninput = () => {
    clearLink();
    status("");
    update();
  };
  close.onclick = () => dialog.close();
  dialog.oncancel = event => {
    if (busy) event.preventDefault();
  };
  dialog.onclose = () => {
    generation++;
    clearLink();
    accounts = [];
    select.replaceChildren();
  };
  window.openCloud = async file => {
    if (busy) return;
    const version = ++generation;
    clearLink();
    name = file;
    get("uploadName").textContent = name;
    select.replaceChildren(new Option("Choose an account", ""));
    folder.value = "OwnScreen";
    update();
    dialog.showModal();
    status("Looking for configured accounts…");
    try {
      const items = await invoke("cloud_accounts");
      if (generation !== version) return;
      accounts = items;
      items.forEach((item, index) =>
        select.add(
          new Option(
            (item.type === "drive" ? "Google Drive" : "OneDrive") + " · " + item.name,
            String(index),
          ),
        ),
      );
      status(
        items.length ? "" : "Connect an account using rclone config, then reopen this window.",
      );
    } catch (error) {
      if (generation === version) status(String(error));
    }
  };
  send.onclick = async () => {
    const remote = accounts[select.value];
    if (!remote || busy) return;
    busy = true;
    update();
    const meter = get("uploadProgress");
    const version = ++generation;
    meter.removeAttribute("value");
    meter.hidden = false;
    status("Uploading…");
    try {
      const request = { remote, name, folder: folder.value };
      const Channel = window.__TAURI__.core.Channel;
      if (Channel) {
        request.progress = new Channel();
        request.progress.onmessage = value => {
          if (
            !busy ||
            generation !== version ||
            !Number.isInteger(value) ||
            value < 0 ||
            value > 99
          )
            return;
          meter.value = value;
          status("Uploading… " + value + "%");
        };
      }
      const id = await invoke("upload_recording", request);
      generation++;
      offerLink(id, remote);
      status("Copy saved to " + remote.name + " / " + folder.value);
      select.value = "";
    } catch (error) {
      status(String(error));
    } finally {
      meter.hidden = true;
      busy = false;
      update();
    }
  };
})();
