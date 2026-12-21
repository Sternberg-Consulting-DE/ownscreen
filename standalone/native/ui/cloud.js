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
  function update() {
    select.disabled = folder.disabled = close.disabled = busy;
    send.disabled = busy || !select.value || !folder.value.trim();
  }
  select.onchange = folder.oninput = update;
  close.onclick = () => dialog.close();
  dialog.oncancel = event => {
    if (busy) event.preventDefault();
  };
  dialog.onclose = () => {
    generation++;
    accounts = [];
    select.replaceChildren();
  };
  window.openCloud = async file => {
    const version = ++generation;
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
      await invoke("upload_recording", request);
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
