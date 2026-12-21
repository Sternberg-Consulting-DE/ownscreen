(() => {
  const get = id => document.getElementById(id);
  const dialog = get("retention"),
    age = get("reviewAge"),
    scan = get("reviewScan"),
    list = get("reviewList"),
    options = get("reviewOptions"),
    all = get("reviewAll"),
    apply = get("reviewApply"),
    close = get("reviewClose");
  const { invoke } = window.__TAURI__.core;
  let version = 0,
    plan,
    eligible = [],
    confirm = false,
    busy = false,
    applying = false,
    after,
    protectedFile;
  const selected = new Set();
  const format = n =>
    n < 1048576 ? Math.ceil(n / 1024) + " KiB" : (n / 1048576).toFixed(1) + " MiB";
  const status = message => {
    get("reviewStatus").textContent = message;
  };
  function update() {
    confirm = false;
    apply.textContent = "Move selected to trash";
    apply.disabled = !selected.size;
    all.checked = selected.size > 0 && selected.size === eligible.length;
    all.indeterminate = selected.size > 0 && !all.checked;
    const bytes = eligible.reduce(
      (sum, item) => (selected.has(item.name) ? sum + item.size : sum),
      0,
    );
    get("reviewTotal").textContent = selected.size + " selected · " + format(bytes);
  }
  function reset() {
    plan = null;
    eligible = [];
    selected.clear();
    list.replaceChildren();
    options.hidden = true;
    get("reviewLocation").textContent = "";
    status("");
    update();
  }
  function lock(value) {
    busy = value;
    age.disabled = scan.disabled = options.inert = value;
    close.textContent = value ? "Cancel comparison" : "Close";
    close.disabled = applying;
  }
  function cancel() {
    if (applying) return;
    version++;
    invoke("cancel_review").catch(() => {});
    reset();
    lock(false);
    dialog.close();
  }
  close.onclick = cancel;
  dialog.oncancel = e => {
    e.preventDefault();
    cancel();
  };
  window.reviewBackups = (onMoved, isProtected) => {
    after = onMoved;
    protectedFile = isProtected;
    version++;
    reset();
    lock(false);
    const stored = localStorage.getItem("review.days." + window.libraryKey());
    age.value = ["7", "30", "90"].includes(stored) ? stored : "30";
    dialog.showModal();
  };
  age.onchange = () => {
    localStorage.setItem("review.days." + window.libraryKey(), age.value);
    reset();
  };
  scan.onclick = async () => {
    if (busy) return;
    const request = ++version;
    reset();
    lock(true);
    status("Choose a backup folder. Comparing large recordings can take a while.");
    try {
      const result = await invoke("review_copies", { days: Number(age.value) });
      if (request !== version) return;
      if (!result) {
        status("Comparison cancelled.");
        return;
      }
      plan = result;
      get("reviewLocation").textContent = result.folder;
      eligible = result.items.filter(item => !protectedFile(item.name));
      if (!eligible.length) {
        status("No matching backup copies for this age range.");
        return;
      }
      const fragment = document.createDocumentFragment();
      for (const item of eligible) {
        const label = document.createElement("label"),
          input = document.createElement("input"),
          text = document.createElement("span"),
          detail = document.createElement("small");
        input.type = "checkbox";
        input.onchange = () => {
          if (input.checked) selected.add(item.name);
          else selected.delete(item.name);
          update();
        };
        text.textContent = item.name;
        detail.textContent =
          new Date(item.modified * 1000).toLocaleDateString() + " · " + format(item.size);
        text.append(detail);
        label.append(input, text);
        fragment.append(label);
      }
      list.append(fragment);
      options.hidden = false;
      update();
      status(eligible.length + " verified. Select the recordings to move.");
    } catch (error) {
      if (request === version) status(String(error));
    } finally {
      if (request === version) lock(false);
    }
  };
  all.onchange = () => {
    selected.clear();
    [...list.querySelectorAll("input")].forEach((input, i) => {
      input.checked = all.checked;
      if (input.checked) selected.add(eligible[i].name);
    });
    update();
  };
  apply.onclick = async () => {
    if (busy || !plan || !selected.size) return;
    if (!confirm) {
      confirm = true;
      apply.textContent = "Confirm move to trash (" + selected.size + ")";
      return;
    }
    const names = [...selected].filter(name => !protectedFile(name));
    if (!names.length) {
      reset();
      status("Selection changed. Compare again.");
      return;
    }
    applying = true;
    lock(true);
    status("Rechecking backup copies before moving files…");
    try {
      const moved = await invoke("archive_copies", { id: plan.id, names });
      const skipped = selected.size - moved.length;
      reset();
      if (moved.length) await after(moved);
      status(moved.length + " moved to trash. " + skipped + " skipped.");
    } catch (error) {
      reset();
      status(String(error));
    } finally {
      applying = false;
      lock(false);
    }
  };
})();
