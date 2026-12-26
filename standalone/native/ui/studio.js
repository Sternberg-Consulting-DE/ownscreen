const el = id => document.getElementById(id);
const invoke = window.__TAURI__.core.invoke;
let currentChannel,
  timer,
  automaticCountdown = false,
  startedAt,
  elapsed = 0,
  phase = "idle",
  confirmDiscard = false;
const settings = ["height", "fps", "bitrate", "cursor", "limit", "countdown"];
for (const key of settings) {
  const field = el(key);
  const stored = localStorage.getItem("record." + key);
  if (stored !== null) {
    if (field.type === "checkbox") field.checked = stored === "true";
    else if ([...field.options].some(o => o.value === stored)) field.value = stored;
  }
  field.onchange = () =>
    localStorage.setItem(
      "record." + key,
      field.type === "checkbox" ? String(field.checked) : field.value,
    );
}
function rateNotice() {
  el("rateNotice").hidden = !navigator.platform.startsWith("Mac") || el("bitrate").value === "Auto";
}
el("bitrate").addEventListener("change", rateNotice);
rateNotice();
function resetDiscard() {
  confirmDiscard = false;
  el("discard").textContent = "Discard";
}
function show(next, message) {
  phase = next;
  const taking = ["live", "paused"].includes(next);
  // The setup guide never covers the controls of a recording that begins.
  if (taking && !document.body.classList.contains("taking")) window.closeGuide?.();
  document.body.dataset.status = next === "live" ? "recording" : next;
  document.body.classList.toggle("live", taking);
  // The recording layout also stays in place while a clip closes and the next one starts.
  const between = next === "pausing" || next === "starting";
  document.body.classList.toggle(
    "taking",
    taking || (between && document.body.classList.contains("taking")),
  );
  el("recLabel").textContent = next === "paused" ? "Paused" : "REC";
  if (next !== "counting") window.stageCountdown();
  window.facecam.phase(next);
  window.inkPhase(next);
  window.compactPhase(next);
  window.callStopPhase(next);
  const sourceId = el("source").value;
  el("captureNotice").hidden =
    navigator.platform.startsWith("Mac") ||
    !(sourceId.startsWith("display-") || sourceId === "portal");
  resetDiscard();
  for (const set of document.querySelectorAll("fieldset[data-setup]"))
    set.disabled = next !== "idle";
  window.updatePreview();
  el("photo").disabled = next !== "idle";
  el("browse").disabled = next !== "idle";
  el("liveActions").hidden = el("liveLabel").hidden = !taking;
  el("pause").textContent = next === "paused" ? "Resume" : "Pause";
  el("record").disabled =
    !taking &&
    next !== "counting" &&
    (next !== "idle" || (window.deviceCapture.screen() && !el("source").value));
  el("record").textContent = {
    idle: "Start recording",
    counting: "Cancel countdown",
    loading: "Loading…",
    starting: "Starting…",
    live: "Stop and save",
    paused: "Stop and save",
    pausing: "Pausing…",
    saving: "Finishing…",
  }[next];
  el("status").textContent = message;
}
async function refresh(first = false) {
  const current = el("source").value;
  show("loading", "Checking available sources…");
  window.listSources([]);
  try {
    window.listSources(await invoke("sources"), current);
    el("accessIntro").hidden = true;
    if (first) window.preselectSource();
    const next = el("source").value ? "" : "Select a screen or window. ";
    show("idle", next + "Videos are saved locally as MP4.");
  } catch (error) {
    // macOS reports a missing permission as "The user declined TCCs …".
    const denied = /declined TCC/i.test(String(error));
    el("accessIntro").hidden = !denied;
    show(
      "idle",
      denied
        ? "Allow OwnScreen in System Settings under Privacy & Security, Screen & System Audio Recording. Then reopen OwnScreen."
        : String(error),
    );
  }
}
function displayTime(ms) {
  const seconds = Math.floor(ms / 1000);
  el("timer").textContent = [Math.floor(seconds / 60), seconds % 60]
    .map(n => String(n).padStart(2, "0"))
    .join(":");
  el("compactTimer").textContent = el("timer").textContent;
  // The dot blinks with the seconds. An animation would redraw the window 60 times a second.
  el("recDot").classList.toggle("dim", seconds % 2 === 1);
}
function live() {
  const start = (startedAt = performance.now());
  let spaceChecked = performance.now();
  displayTime(elapsed);
  const limit = Number(el("limit").value) * 60000;
  timer = setInterval(() => {
    const ms = elapsed + performance.now() - start;
    if (performance.now() - spaceChecked >= 60000) {
      spaceChecked = performance.now();
      window.storageInfo("status").catch(error => {
        el("spaceWarning").hidden = false;
        el("spaceWarning").textContent = String(error);
      });
    }
    displayTime(ms);
    if (limit && ms >= limit) finish(false);
  }, 250);
  show("live", "Recording. Stop and save before closing the window.");
}
el("source").onchange = () => show("idle", "Videos are saved locally as MP4.");
el("refresh").onclick = () => refresh();
async function capture(resuming = false, meeting) {
  if (!resuming) {
    window.takeNaming.begin();
    window.automaticSpeech.begin();
  }
  show("starting", "Starting capture…");
  try {
    if (!window.deviceCapture.screen()) {
      let finished = false;
      if (resuming) window.deviceCapture.resume();
      else {
        elapsed = 0;
        await window.deviceCapture.begin(() => {
          finished = true;
          if (["live", "paused"].includes(phase)) finish(false);
        });
      }
      live();
      if (finished) finish(false);
      return;
    }
    await window.facecam.prepare();
    if (meeting && !(await meeting.verify()))
      throw Error("Meeting window changed. Start manually.");
    const ended = new window.__TAURI__.core.Channel();
    let finished = false;
    ended.onmessage = () => {
      finished = true;
      if (phase === "live" && currentChannel === ended) finish(false);
    };
    currentChannel = ended;
    if (resuming) await invoke("resume", { ended });
    else {
      elapsed = 0;
      await invoke("start", {
        ...(meeting ? { meetingTicket: meeting.meetingTicket } : {}),
        ended,
        name: el("takeName").value,
        options: {
          id: el("source").value,
          ...window.captureRegion(),
          ...(el("bitrate").value === "Auto" ? {} : { bitrate: el("bitrate").value }),
          fps: Number(el("fps").value),
          height: Number(el("height").value),
          mic: el("mic").checked,
          audio: el("audio").checked,
          ...(el("separate").checked && el("mic").checked && el("audio").checked
            ? { separate: true }
            : {}),
          cursor: el("cursor").checked,
        },
      });
    }
    await window.facecam.start();
    live();
    if (finished) finish(false);
  } catch (error) {
    window.facecam.cancel();
    show(resuming ? "paused" : "idle", String(error));
  }
}
function cancel() {
  clearInterval(timer);
  window.deviceCapture.release();
  window.facecam.cancel();
  show("idle", "Countdown cancelled.");
}
const warning = el("warnAudio");
warning.checked = localStorage.getItem("desktop.warnAudio") === "true";
warning.onchange = () => localStorage.setItem("desktop.warnAudio", String(warning.checked));
function updateTracks() {
  const hidden = !el("mic").checked || !el("audio").checked;
  el("trackOption").hidden = hidden;
  if (hidden) el("separate").checked = false;
}
for (const id of ["mic", "audio"]) el(id).addEventListener("change", updateTracks);
updateTracks();

function checkSound() {
  const mode = el("captureMode").value;
  const screen = mode === "screen";
  const mic = el(screen ? "mic" : "cameraMic");
  const voice = !mic.checked,
    system = screen && !el("audio").checked;
  if (!warning.checked || mode === "audio" || (!voice && !system)) return start();
  const dialog = el("soundCheck");
  if (dialog.open) return;
  const missing =
    voice && system ? "microphone and system audio" : voice ? "microphone" : "system audio";
  el("soundTitle").textContent =
    voice && system ? "Record a silent video?" : "Record without " + missing + "?";
  el("soundHelp").textContent = [
    voice ? "Your microphone is off. Your voice may be missing." : "",
    system ? "System audio is off. Other participants may be missing from the recording." : "",
  ]
    .filter(Boolean)
    .join(" ");
  el("soundEnable").textContent = "Enable " + missing;
  el("soundCancel").onclick = () => dialog.close();
  const selected = el("source").value;
  function proceed(enable) {
    dialog.close();
    if (
      phase !== "idle" ||
      el("captureMode").value !== mode ||
      (screen && el("source").value !== selected)
    )
      return;
    if (enable) {
      if (voice) {
        mic.checked = true;
        mic.dispatchEvent(new Event("change"));
      }
      if (system) el("audio").checked = true;
      updateTracks();
    }
    start();
  }
  el("soundContinue").onclick = () => proceed(false);
  el("soundEnable").onclick = () => proceed(true);
  dialog.showModal();
}
window.addEventListener("ownscreen-cancel-meet", () => {
  if (phase === "counting" && automaticCountdown) cancel();
});
async function start(meeting) {
  if (el("askStorage").checked) {
    show("loading", "Choose the recording folder…");
    try {
      if (!(await window.storageInfo("choose"))) return cancel();
    } catch (error) {
      window.deviceCapture.release();
      show("idle", String(error));
      return;
    }
  }
  let seconds = Number(el("countdown").value);
  if (!seconds) return capture(false, meeting);
  automaticCountdown = Boolean(meeting);
  const tick = () => {
    show("counting", "Recording starts in " + seconds + "…");
    window.stageCountdown(seconds);
  };
  tick();
  timer = setInterval(() => {
    if (--seconds) {
      tick();
      return;
    }
    clearInterval(timer);
    capture(false, meeting);
  }, 1000);
}
async function finish(discard) {
  if (!["live", "paused"].includes(phase)) return;
  clearInterval(timer);
  show("saving", "Finishing your recording…");
  try {
    if (window.deviceCapture.screen()) await window.facecam.stop(discard, true);
    const path = window.deviceCapture.screen()
      ? await invoke("stop", { discard })
      : await window.deviceCapture.finish(discard);
    if (discard) show("idle", "Recording discarded.");
    else {
      const saved = await window.takeNaming.saved(path);
      show("idle", saved.message);
      void window.automaticSpeech.saved(saved.path);
    }
  } catch (error) {
    show("idle", String(error));
  }
  window.dispatchEvent(new Event("ownscreen-meeting-changed"));
}
el("pause").onclick = async () => {
  if (phase === "paused") return capture(true);
  if (phase !== "live") return;
  clearInterval(timer);
  show("pausing", "Closing capture devices…");
  try {
    if (!window.deviceCapture.screen()) {
      window.deviceCapture.pause();
      elapsed += performance.now() - startedAt;
      displayTime(elapsed);
      show("paused", "Paused. Device preview stays active.");
      return;
    }
    await window.facecam.stop(false, false);
    elapsed = await invoke("pause");
    displayTime(elapsed);
    show("paused", "Paused. Resuming requires FFmpeg to join the clips.");
  } catch (error) {
    show("idle", String(error));
  }
};
el("discard").onclick = () => {
  if (confirmDiscard) return finish(true);
  confirmDiscard = true;
  el("discard").textContent = "Confirm discard";
  el("status").textContent = "Click again to delete this recording permanently.";
};
el("discard").onblur = resetDiscard;
document.querySelector("form").onsubmit = event => {
  event.preventDefault();
  if (phase === "counting") cancel();
  else if (phase === "idle" && (!window.deviceCapture.screen() || el("source").value)) checkSound();
  else if (phase === "live" || phase === "paused") finish(false);
};
window.addEventListener("keydown", event => {
  if (event.key === "Escape" && phase === "counting") cancel();
});
window.deviceModeChanged = () => {
  if (phase === "idle")
    show(
      "idle",
      window.deviceCapture.screen()
        ? "Select a screen or window."
        : "Preview your devices or start recording.",
    );
};
invoke("active")
  .then(async active => {
    if (!active) return refresh(true);
    const state = await invoke("take_state");
    if (!state) {
      // The webview restarted and the browser device stream cannot survive reload.
      const path = await invoke("device_finish", { discard: false });
      await refresh();
      show("idle", "Recovered device recording at " + path);
      return;
    }
    elapsed = state[1];
    if (state[0]) {
      displayTime(elapsed);
      show("paused", "Paused.");
    } else live();
  })
  .catch(error => show("idle", String(error)));
