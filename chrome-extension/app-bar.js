// The app bar shared by the editor and the "Meine Aufnahmen" page:
// my recordings, feedback, settings, the theme switch and a new recording.
import { initializeTheme, setTheme } from "./theme.js";
import { wireFeedbackLinks } from "./feedback.js";

export function wireAppBar({ api, status }) {
  const $ = id => document.getElementById(id);
  const run = (type, values) => () => api(type, values).catch(error => status(error.message, true));
  wireFeedbackLinks();
  $("navLibraryButton").onclick = run("OPEN_LIBRARY");
  $("navSettingsButton").onclick = run("OPEN_OPTIONS");
  $("newRecordingButton").onclick = run("SHOW_CONTROLS");
  // Theme changes affect the interface only. Image and video pixels stay untouched.
  const theme = $("appTheme");
  const showTheme = value => { for (const radio of theme.querySelectorAll("input")) radio.checked = radio.value === value; };
  initializeTheme({ onChange: ({ preference }) => showTheme(preference) }).catch(() => {});
  theme.onchange = async event => {
    try { await setTheme(event.target.value); }
    catch {
      showTheme(document.documentElement.dataset.themePreference || "system");
      status("Die Darstellung konnte nicht gespeichert werden. Versuche es erneut.", true);
    }
  };
}
