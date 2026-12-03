// The app bar shared by the editor and the "Meine Aufnahmen" page:
// my recordings, feedback, settings and a new recording. The theme is chosen in Settings.
import { initializeTheme } from "./theme.js";
import { wireFeedbackLinks } from "./feedback.js";

export function wireAppBar({ api, status }) {
  const $ = id => document.getElementById(id);
  const run = (type, values) => () => api(type, values).catch(error => status(error.message, true));
  wireFeedbackLinks();
  $("navLibraryButton").onclick = run("OPEN_LIBRARY");
  $("navSettingsButton").onclick = run("OPEN_OPTIONS");
  $("newRecordingButton").onclick = run("SHOW_CONTROLS");
  // Apply the theme chosen in Settings and follow later changes.
  initializeTheme().catch(() => {});
}
