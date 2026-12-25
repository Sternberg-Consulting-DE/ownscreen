(() => {
  const get = id => document.getElementById(id);
  const dialog = get("guide");
  const key = "desktop.guide";
  const mac = navigator.platform.startsWith("Mac");
  const steps = [
    {
      title: "Choose what to record",
      text: "Use a single window to keep other apps out of view. Choose a display for drawing or a selected area. Check the preview before starting.",
      hint: mac
        ? "Allow screen recording in System Settings under Privacy & Security. If prompted, restart OwnScreen. The microphone requires separate permission."
        : "Allow screen sharing when prompted. Screen and camera recordings require FFmpeg. Check system privacy settings if a device is missing.",
      action: "Choose a source",
      focus: "source",
    },
    {
      title: "Check where recordings go",
      text: "OwnScreen saves files in your recordings folder. A synced folder may upload them automatically. Choose a local folder for private recordings.",
      hint: "Changing folders keeps existing recordings in their original location. You can also ask for a destination each time.",
      action: "Review recordings folder",
      settings: "storageSettings",
    },
    {
      title: "Catch your next meeting",
      text: "Open Meetings to connect a calendar or turn on call detection. Keep OwnScreen running for reminders. Join & record lets you check the source. Google Meet can start automatically with consent, the Chrome extension and helper.",
      hint: mac
        ? "Choose calendars from your Mac or connect Google or Outlook."
        : "Google Calendar uses gws. Outlook uses PowerShell and Microsoft Graph. Both require calendar read access.",
      action: "Open Meetings",
      meetings: true,
    },
    {
      title: "Try a short recording",
      text: "Choose a source, turn on the audio you need and click Start recording. After a few seconds, stop and save. Open Recordings to check the picture and sound.",
      hint: "For local transcripts, open Settings and check Local speech models. Automatic transcription starts off.",
      action: "Check speech tools",
      settings: "speechModels",
    },
  ];
  const saved = localStorage.getItem(key);
  let step = steps[Number(saved)] ? Number(saved) : 0;
  const intro = get("guideIntro");
  intro.hidden = saved === "done";
  function render() {
    const current = steps[step];
    get("guideStep").textContent = "Setup · " + (step + 1) + " of " + steps.length;
    get("guideTitle").textContent = current.title;
    get("guideText").textContent = current.text;
    get("guideHint").textContent = current.hint;
    get("guideAction").textContent = current.action;
    get("guideBack").disabled = step === 0;
    get("guideNext").textContent = step === steps.length - 1 ? "Finish" : "Next";
    get("openGuide").textContent = "Continue setup";
    localStorage.setItem(key, String(step));
    if (!dialog.open) dialog.showModal();
    get("guideTitle").focus();
  }
  if (saved !== null) get("openGuide").textContent = "Continue setup";
  const focusDock = () => document.querySelector("#dock input:checked")?.focus();
  function finish() {
    localStorage.setItem(key, "done");
    intro.hidden = true;
    dialog.close();
    focusDock();
  }
  get("skipGuide").onclick = finish;
  get("guideLater").onclick = () => dialog.close();
  get("openGuide").onclick = render;
  get("replayGuide").onclick = () => {
    get("desktop").close();
    intro.hidden = false;
    step = 0;
    render();
  };
  get("guideBack").onclick = () => {
    if (step > 0) {
      step--;
      render();
    }
  };
  get("guideNext").onclick = () => {
    if (step === steps.length - 1) return finish();
    step++;
    render();
  };
  get("guideAction").onclick = () => {
    const current = steps[step];
    dialog.close();
    if (current.meetings) return get("calendarButton").click();
    if (current.settings) return window.openDesktopSettings(get(current.settings));
    if (get("deviceOptions").hidden) get(current.focus).focus();
    else focusDock();
  };
})();
