(() => {
  const get = id => document.getElementById(id);
  const date = get("filenameDate"),
    clock = get("filenameClock"),
    live = get("liveName");
  for (const input of [date, clock]) {
    const key = "record." + input.id;
    const saved = localStorage.getItem(key);
    if ([...input.options].some(option => option.value === saved)) input.value = saved;
    input.onchange = () => localStorage.setItem(key, input.value);
  }
  const pad = n => String(n).padStart(2, "0");
  function suffix(time) {
    const y = time.getFullYear(),
      m = pad(time.getMonth() + 1),
      d = pad(time.getDate());
    const day = { ymd: [y, m, d], mdy: [m, d, y], dmy: [d, m, y] }[date.value];
    if (!day) return "";
    const hour = time.getHours(),
      twelve = clock.value === "12";
    const stamp = [
      pad(twelve ? hour % 12 || 12 : hour),
      pad(time.getMinutes()),
      pad(time.getSeconds()),
    ].join("-");
    return day.join("-") + " " + stamp + (twelve ? (hour < 12 ? " AM" : " PM") : "");
  }
  let original = "",
    stamp = "";
  window.takeNaming = {
    begin(now = new Date()) {
      original = live.value = get("takeName").value.trim();
      stamp = suffix(now);
    },
    async saved(path) {
      const value = live.value.trim();
      if (!stamp && original === value) return { path, message: "Saved to " + path };
      const prefix = value.replace(/\.mp4$/i, "").trim() || "OwnScreen";
      const title = stamp ? prefix + " " + stamp : prefix;
      try {
        const renamed = await window.__TAURI__.core.invoke("name_saved_take", { path, title });
        return { path: renamed, message: "Saved to " + renamed };
      } catch (error) {
        return { path, message: "Saved to " + path + ". Could not rename. " + String(error) };
      }
    },
  };
})();
