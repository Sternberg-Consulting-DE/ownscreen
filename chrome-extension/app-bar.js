// The app header shared by every full extension page (docs/design-rules.md §1):
// the logo at the left page edge, then My recordings, Feedback, Settings and a
// new recording. Pages hold an empty element with data-app-bar="<current page>"
// (library, settings, feedback or empty); this file fills it, so the header is
// written once. The theme is chosen in Settings.
import { initializeTheme } from "./theme.js";
import { wireFeedbackLinks } from "./feedback.js";

const ITEMS = [
  { page: "library", tag: "button", id: "navLibraryButton", icon: "library", label: "Meine Aufnahmen" },
  { page: "feedback", tag: "a", icon: "feedback", label: "Feedback", title: "Idee vorschlagen oder Rückmeldung geben" },
  { page: "settings", tag: "button", id: "navSettingsButton", icon: "settings", label: "Einstellungen" },
];

function element(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined) node.setAttribute(name, value);
  node.append(...children);
  return node;
}
const icon = name => element("span", { class: `ico ico-${name}`, "aria-hidden": "true" });

// Fills the header element and returns it. Safe to call again (it rebuilds).
export function renderAppBar(bar = document.querySelector("[data-app-bar]")) {
  if (!bar) return null;
  const current = bar.dataset.appBar || "";
  const brand = element("div", { class: "brand-block" }, [
    element("div", { class: "app-mark", "aria-hidden": "true" }, [element("img", { src: "icons/recorder.svg", alt: "", width: "30", height: "30" })]),
    element("strong", { class: "brand-name" }, ["OwnScreen"]),
  ]);
  const nav = element("nav", { class: "app-nav", "aria-label": "OwnScreen" }, ITEMS.map(item => element(item.tag, {
    id: item.id,
    class: "nav-button",
    type: item.tag === "button" ? "button" : undefined,
    href: item.tag === "a" ? "#" : undefined,
    "data-feedback": item.tag === "a" ? "" : undefined,
    title: item.title,
    "aria-current": item.page === current ? "page" : undefined,
  }, [icon(item.icon), item.label])));
  nav.append(element("button", { id: "newRecordingButton", class: "nav-button nav-primary", type: "button" }, [icon("record"), "Neue Aufnahme"]));
  bar.classList.add("app-bar");
  bar.replaceChildren(brand, nav);
  return bar;
}

export function wireAppBar({ api, status }) {
  const bar = renderAppBar();
  if (!bar) return;
  const $ = id => bar.querySelector(`#${id}`);
  const run = (type, values) => () => api(type, values).catch(error => status(error.message, true));
  wireFeedbackLinks();
  $("navLibraryButton").onclick = run("OPEN_LIBRARY");
  $("navSettingsButton").onclick = run("OPEN_OPTIONS");
  $("newRecordingButton").onclick = run("SHOW_CONTROLS");
  // Apply the theme chosen in Settings and follow later changes.
  initializeTheme().catch(() => {});
}
