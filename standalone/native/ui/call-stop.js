// Only an explicit choice for this recording can arm a stop. Calendar times
// and single-direction audio signals are never evidence that a call ended.
(() => {
  const get = id => document.getElementById(id);
  const option = get("callOption"),
    enabled = get("callStop"),
    keep = get("continueCall");
  let platform,
    live = false,
    revision = 0,
    timer;
  const detection = () => get("detectCalls").checked && !get("detectCalls").disabled;
  function cancel() {
    revision++;
    clearTimeout(timer);
    keep.hidden = true;
  }
  function reset() {
    cancel();
    enabled.checked = false;
    option.hidden = true;
    platform = null;
  }
  window.offerCallStop = name => {
    reset();
    if (
      !detection() ||
      !["Zoom", "Microsoft Teams", "Webex", "Slack", "Discord", "FaceTime"].includes(name)
    )
      return;
    platform = name;
    option.hidden = false;
    get("callStopLabel").textContent =
      "Stop after the " + name + " desktop call ends, with a 30-second warning";
  };
  window.callStopPhase = phase => {
    live = phase === "live";
    if (!live) cancel();
    if (phase === "saving" || (phase === "idle" && option.hidden)) reset();
    if (live) option.hidden = true;
  };
  keep.onclick = () => {
    reset();
    get("status").textContent = "Recording continues. Meeting auto-stop is off.";
  };
  const armed = () => live && enabled.checked && platform && detection();
  async function confirmEnd(id, final) {
    if (id !== revision || !armed()) return;
    let absent;
    try {
      absent = (await window.__TAURI__.core.invoke("call_present", { platform })) === false;
    } catch {
      absent = false;
    }
    if (id !== revision) return;
    if (!armed() || !absent || document.hidden) return cancel();
    if (final) {
      reset();
      get("record").click();
      return;
    }
    keep.hidden = false;
    keep.scrollIntoView({ block: "nearest" });
    let remaining = 30;
    function tick() {
      if (id !== revision) return;
      if (!armed() || document.hidden) return cancel();
      if (!remaining) return confirmEnd(id, true);
      keep.textContent = platform + " ended? Stop in " + remaining + "s · Keep recording";
      remaining--;
      timer = setTimeout(tick, 1000);
    }
    tick();
  }
  window.addEventListener("ownscreen-call-ended", event => {
    if (event.detail !== platform || !armed()) return;
    cancel();
    const id = revision;
    timer = setTimeout(() => confirmEnd(id, false), 15000);
  });
  window.addEventListener("ownscreen-call-returned", event => {
    if (event.detail === platform) cancel();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancel();
  });
  get("detectCalls").addEventListener("change", reset);
  get("source").addEventListener("change", () => {
    enabled.checked = false;
  });
  get("captureMode").addEventListener("change", reset);
})();
