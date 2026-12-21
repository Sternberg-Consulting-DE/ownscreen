(() => {
  const get = id => document.getElementById(id);
  const scope = get("autoSpeech");
  const status = get("autoSpeechStatus");
  const cancel = get("cancelSpeech");
  const { invoke, Channel } = window.__TAURI__.core;
  const key = "ownscreen.autoSpeech";
  const saved = localStorage.getItem(key);
  if (["meetings", "all"].includes(saved)) scope.value = saved;
  scope.onchange = () => localStorage.setItem(key, scope.value);
  const jobs = new Set();
  let last = "";
  const failures = [];
  function render() {
    const running = [...jobs.values()].find(item => item.minute !== null);
    const current = running
      ? running.name + " · minute " + running.minute
      : "Waiting for local transcription";
    const message = jobs.size ? current + " · " + jobs.size + " pending" : last;
    status.textContent = [message, ...failures].filter(Boolean).join(" · ");
    status.hidden = !status.textContent;
    cancel.hidden = jobs.size === 0;
  }
  cancel.onclick = async () => {
    cancel.disabled = true;
    try {
      await invoke("cancel_automatic");
    } catch (error) {
      status.textContent = String(error);
    } finally {
      cancel.disabled = false;
    }
  };
  let selected;
  window.automaticSpeech = {
    begin() {
      const mode = get("captureMode").value;
      const mic =
        mode === "screen" ? get("mic").checked : mode === "audio" || get("cameraMic").checked;
      const system = mode === "screen" && get("audio").checked;
      selected = { mic, system, scope: scope.value };
    },
    async saved(path) {
      const take = selected;
      selected = null;
      if (!path || !take || (!take.mic && !take.system)) return;
      const allowed = value => value === "all" || (value === "meetings" && take.mic && take.system);
      if (!allowed(take.scope) || !allowed(scope.value)) return;
      const job = { name: path.split(/[\\/]/).pop(), minute: null };
      if (!jobs.size) {
        last = "";
        failures.length = 0;
      }
      jobs.add(job);
      render();
      try {
        const progress = new Channel();
        progress.onmessage = offset => {
          if (!jobs.has(job)) return;
          job.minute = offset / 60;
          render();
        };
        const output = await invoke("automatic_transcript", {
          path,
          language: get("speechLanguage").value,
          timestamps: get("speechTimes").checked,
          progress,
        });
        last = "Transcript saved to " + output;
      } catch (error) {
        failures.push(job.name + " · " + String(error) + " Retry in Notes.");
        if (failures.length > 3) failures.shift();
      } finally {
        jobs.delete(job);
        render();
      }
    },
  };
})();
