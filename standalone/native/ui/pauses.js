(() => {
  const get = id => document.getElementById(id);
  const player = get("player"),
    button = get("speedPauses"),
    status = get("pauseInfo");
  const speed = get("effectFields").querySelector("[name=speed]");
  const invoke = window.__TAURI__.core.invoke;
  let busy = false,
    request = 0,
    gaps = [],
    plan = [],
    timer,
    previousSpeed,
    shared;
  function sync() {
    clearTimeout(timer);
    const part = shared?.playbackPart(player.currentTime, plan);
    const rate = part?.rate ?? (gaps.length ? 1 : Number(speed.value));
    if (player.playbackRate !== rate) player.playbackRate = rate;
    if (part && !player.paused && !player.seeking)
      timer = setTimeout(sync, Math.max(30, ((part.end - player.currentTime) * 1000) / rate));
  }
  for (const type of ["play", "seeked", "timeupdate", "pause"])
    player.addEventListener(type, () => {
      if (gaps.length) sync();
    });
  function reset() {
    if (busy) invoke("cancel_pauses", { id: request }).catch(() => {});
    request++;
    busy = false;
    gaps = [];
    plan = [];
    if (previousSpeed != null) speed.value = previousSpeed;
    previousSpeed = undefined;
    speed.disabled = false;
    status.textContent = "";
    button.textContent = "Find and speed up pauses";
    sync();
  }
  function update(parts) {
    if (!gaps.length) return;
    let offset = 0;
    // Keep sub-50 ms speech edges after a trim. The regular timeline merges
    // those away, but the Rust export preserves the exact sample boundaries.
    plan = [];
    let duration = 0;
    function add(start, end, rate) {
      if (end - start < 1e-6) return;
      plan.push({ start, end, rate, offset: duration });
      duration += (end - start) / rate;
    }
    for (const { start, end } of parts) {
      let from = start;
      for (const gap of gaps) {
        if (gap.end <= start || gap.start >= end) continue;
        const a = Math.ceil((offset + Math.max(start, gap.start) - start) * 100 - 1e-6);
        const b = Math.floor((offset + Math.min(end, gap.end) - start) * 100 + 1e-6);
        const len = Math.floor((b - a) / 2) * 2;
        if (len < 10) continue;
        const left = start + a / 100 - offset;
        add(from, left, 1);
        add(left, left + len / 100, 2);
        from = left + len / 100;
      }
      add(from, end, 1);
      offset += end - start;
    }
    const count = plan.filter(p => p.rate === 2).length;
    status.textContent = count
      ? count +
        (count === 1 ? " quiet section" : " quiet sections") +
        " at 2× · " +
        (offset - duration).toFixed(2) +
        " s shorter · " +
        duration.toFixed(2) +
        " s total"
      : "No long pauses remain in this selection.";
    sync();
  }
  window.pauseEdit = {
    reset,
    update,
    timeline: () => (gaps.length ? plan : null),
    configure(result) {
      if (busy) return false;
      if (gaps.length) {
        result.speed = 1;
        result.pauses = gaps;
      }
      return true;
    },
    async toggle(name, segments) {
      if (busy || gaps.length) {
        reset();
        return;
      }
      player.pause();
      const id = ++request;
      busy = true;
      button.textContent = "Cancel analysis";
      status.textContent = "Checking the original audio locally…";
      try {
        const [found, module] = await Promise.all([
          invoke("find_pauses", { name, id }),
          import("./shared/video-audio.js"),
        ]);
        if (request !== id) return;
        busy = false;
        if (!found.length) {
          reset();
          status.textContent = "No pauses of at least one second found.";
          return;
        }
        gaps = found;
        shared = module;
        previousSpeed = speed.value;
        speed.value = "1";
        speed.disabled = true;
        button.textContent = "Restore normal timing";
        update(segments());
      } catch (error) {
        if (request === id) {
          reset();
          status.textContent = String(error);
        }
      }
    },
  };
})();
