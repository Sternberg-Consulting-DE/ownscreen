// The browser reports Chrome's preferred color scheme, including changes while
// the page is open. A manual choice is local to this browser and can be reset.
(() => {
  const key = "screenrecorder-theme";
  const values = new Set(["system", "light", "dark"]);
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  let preference = "system";
  try { const saved = localStorage.getItem(key); if (values.has(saved)) preference = saved; } catch {}
  const resolve = () => preference === "system" ? media.matches ? "dark" : "light" : preference;
  function apply() {
    const root = document.documentElement;
    root.dataset.theme = resolve();
    root.dataset.themePreference = preference;
    document.dispatchEvent(new CustomEvent("recorder-theme-change", { detail: { preference, resolved: resolve() } }));
  }
  function set(value) {
    if (!values.has(value)) throw new Error("Choose Chrome, Light or Dark.");
    preference = value;
    try { localStorage.setItem(key, value); } catch {}
    apply();
  }
  media.addEventListener("change", apply);
  window.addEventListener("storage", event => {
    if (event.key !== key && event.key !== null) return;
    preference = values.has(event.newValue) ? event.newValue : "system";
    apply();
  });
  window.RecorderTheme = { set, get preference() { return preference; }, get resolved() { return resolve(); } };
  apply();
})();
