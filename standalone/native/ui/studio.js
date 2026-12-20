const el = id => document.getElementById(id);
const invoke = window.__TAURI__.core.invoke;
let currentChannel;
let phase = "idle",
  timer;
function show(next, message) {
  phase = next;
  document.body.classList.toggle("live", phase === "live");
  document.querySelector("fieldset").disabled = phase !== "idle";
  el("record").disabled = phase !== "live" && (phase !== "idle" || !el("source").value);
  el("record").textContent = {
    idle: "Start recording",
    loading: "Loading…",
    starting: "Starting…",
    live: "Stop and save",
    saving: "Saving…",
  }[phase];
  el("status").textContent = message;
}
async function refresh() {
  const current = el("source").value;
  show("loading", "Checking available sources…");
  el("source").replaceChildren(new Option("Choose a source", ""));
  try {
    for (const item of await invoke("sources"))
      el("source").add(new Option(item.name, item.id, false, current === item.id));
    show("idle", "Select a screen or window. Videos are saved locally as MP4.");
  } catch (error) {
    show("idle", String(error));
  }
}
function live() {
  const start = Date.now();
  el("timer").textContent = "00:00";
  timer = setInterval(() => {
    const seconds = Math.floor((Date.now() - start) / 1000);
    el("timer").textContent = [Math.floor(seconds / 60), seconds % 60]
      .map(n => String(n).padStart(2, "0"))
      .join(":");
  }, 500);
  show("live", "Recording. Stop and save before closing the window.");
}
el("source").onchange = () => show("idle", "Videos are saved locally as MP4.");
el("refresh").onclick = refresh;
document.querySelector("form").onsubmit = async event => {
  event.preventDefault();
  if (phase === "idle" && el("source").value) {
    show("starting", "Starting capture…");
    try {
      const ended = new window.__TAURI__.core.Channel();
      let finished = false;
      ended.onmessage = () => {
        finished = true;
        if (phase === "live" && currentChannel === ended)
          document.querySelector("form").requestSubmit();
      };
      currentChannel = ended;
      await invoke("start", {
        ended,
        options: {
          id: el("source").value,
          fps: Number(el("fps").value),
          height: Number(el("height").value),
          mic: el("mic").checked,
          audio: el("audio").checked,
          cursor: el("cursor").checked,
        },
      });
      live();
      if (finished) document.querySelector("form").requestSubmit();
    } catch (error) {
      show("idle", String(error));
    }
  } else if (phase === "live") {
    clearInterval(timer);
    show("saving", "Finishing your recording…");
    try {
      show("idle", "Saved to " + (await invoke("stop")));
    } catch (error) {
      show("idle", String(error));
    }
  }
};
invoke("active")
  .then(active => (active ? live() : refresh()))
  .catch(error => show("idle", String(error)));
