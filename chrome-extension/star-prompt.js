// After a finished video, ask for a review in the Chrome Web Store and on
// Google Business Profile, plus an optional GitHub star link. Clicking one
// counts it as given: none of those sites tells the extension whether the user
// really did it. It asks first after the tenth recording; "Later" and a given
// rating ask again ten recordings later, for what is still open. The small
// "Don't ask again" checkbox ends the asking.
import { PROJECT_URL } from "./feedback.js";

export const STAR_URL = PROJECT_URL;
export const CHROME_STORE_REVIEW_URL = "https://chromewebstore.google.com/detail/ndmbcajobcjkchmnjnncojfpiokcijfk/reviews";
// Google Business Profile review link (can be updated to https://g.page/r/<id>/review).
export const GOOGLE_REVIEW_URL = "https://share.google/MzoXx5j0nuk9owzUE";
export const CONSULTING_URL = "https://sternberg-consulting.com/";
const STORAGE_KEY = "starPrompt";
const GAP = 10;
const PRIMARY_RATINGS = ["store", "reviewed"];
const RATINGS = ["store", "reviewed", "starred"];
const defaultStoreUrl = () => typeof navigator !== "undefined" && /Firefox\//.test(navigator.userAgent) ? "" : CHROME_STORE_REVIEW_URL;
const TEXT = Object.freeze({
  title: "Gefällt dir OwnScreen?",
  byline: "Jonathan Sternberg · Entwickler von OwnScreen",
  // The whole sentence per case, so each one has its own translation row.
  body: Object.freeze({
    store: "Ich entwickle und pflege OwnScreen komplett kostenlos – das kostet viel Zeit, die mir für andere Projekte fehlt. Wenn dir das Tool im Alltag hilft, freue ich mich riesig über eine Bewertung im Chrome Web Store. Das dauert nur wenige Sekunden und gibt mir den Rückhalt, OwnScreen langfristig weiterzuentwickeln.",
    reviewed: "Ich entwickle und pflege OwnScreen komplett kostenlos – das kostet viel Zeit, die mir für andere Projekte fehlt. Wenn dir das Tool im Alltag hilft, freue ich mich riesig über eine Bewertung auf Google. Das dauert nur wenige Sekunden und gibt mir den Rückhalt, OwnScreen langfristig weiterzuentwickeln.",
    both: "Ich entwickle und pflege OwnScreen komplett kostenlos – das kostet viel Zeit, die mir für andere Projekte fehlt. Wenn dir das Tool im Alltag hilft, freue ich mich riesig über eine Bewertung im Chrome Web Store oder auf Google. Das dauert nur wenige Sekunden und gibt mir den Rückhalt, OwnScreen langfristig weiterzuentwickeln.",
  }),
  store: "Im Chrome Web Store bewerten",
  reviewed: "Auf Google bewerten",
  starred: "oder Stern auf GitHub geben",
  later: "Später",
  never: "Nicht mehr fragen",
  isoNote: "Sie planen eine ISO-Zertifizierung?",
  isoLink: "Mehr auf sternberg-consulting.com",
});
export const STAR_PROMPT_TEXTS = Object.freeze(Object.values(TEXT).flatMap(text => typeof text === "string" ? [text] : Object.values(text)));

const count = (value, fallback) => Number.isInteger(value) && value >= 0 ? value : fallback;
function normalize(saved) {
  const state = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  return { finished: count(state.finished, 0), nextAt: count(state.nextAt, GAP) || GAP, done: state.done === true, store: state.store === true, reviewed: state.reviewed === true, starred: state.starred === true };
}
export function openReviewTargets(saved, { storeUrl = defaultStoreUrl(), googleUrl = GOOGLE_REVIEW_URL } = {}) {
  const state = normalize(saved);
  const urls = { store: storeUrl, reviewed: googleUrl };
  const icons = { store: "icons/logo-chrome-web-store.svg", reviewed: "icons/logo-google.svg" };
  return PRIMARY_RATINGS.filter(key => urls[key] && !state[key]).map(key => ({ key, url: urls[key], label: TEXT[key], icon: icons[key] }));
}
export const countFinishedRecording = saved => { const state = normalize(saved); return { ...state, finished: state.finished + 1 }; };
export function starPromptDue(saved, urls) {
  const state = normalize(saved);
  return !state.done && state.finished >= state.nextAt && openReviewTargets(state, urls).length > 0;
}
// choice: "store", "reviewed", "starred" or "later"; stopAsking: the "Don't ask again" checkbox.
export function answerStarPrompt(saved, choice, stopAsking = false) {
  const state = normalize(saved);
  return { ...state, ...(RATINGS.includes(choice) ? { [choice]: true } : {}), ...(stopAsking ? { done: true } : {}), nextAt: state.finished + GAP };
}

function button(label, className) {
  const element = document.createElement("button");
  element.type = "button"; element.className = `button ${className}`; element.textContent = label;
  return element;
}

// Counts one finished recording and shows the dialog when it is due. Storage
// failures only skip the prompt: they must never get in the way of the video.
export async function askForStarAfterRecording(storage = globalThis.chrome?.storage?.local) {
  if (!storage) return;
  let state;
  try {
    state = countFinishedRecording((await storage.get(STORAGE_KEY))?.[STORAGE_KEY]);
    await storage.set({ [STORAGE_KEY]: state });
  } catch { return; }
  if (!starPromptDue(state)) return;
  const targets = openReviewTargets(state);
  const dialog = document.createElement("dialog");
  dialog.className = "star-prompt"; dialog.setAttribute("aria-labelledby", "starPromptTitle");
  const header = document.createElement("div"); header.className = "star-prompt-header";
  const avatar = document.createElement("img");
  avatar.className = "star-prompt-avatar"; avatar.src = "icons/jonathan-avatar.webp"; avatar.alt = ""; avatar.setAttribute("aria-hidden", "true");
  const heading = document.createElement("div"); heading.className = "star-prompt-heading";
  const title = document.createElement("h2"); title.id = "starPromptTitle"; title.textContent = TEXT.title;
  const byline = document.createElement("div"); byline.className = "star-prompt-byline"; byline.textContent = TEXT.byline;
  heading.append(title, byline);
  header.append(avatar, heading);
  const body = document.createElement("p"); body.textContent = TEXT.body[targets.length > 1 ? "both" : targets[0].key];
  let choice = "later";
  const answer = value => () => { choice = value; dialog.close(); };
  const links = targets.map(target => {
    const link = document.createElement("a");
    link.className = "button primary"; link.href = target.url; link.target = "_blank"; link.rel = "noopener";
    if (target.icon) {
      const icon = document.createElement("img");
      icon.className = "star-prompt-icon"; icon.src = target.icon; icon.alt = ""; icon.setAttribute("aria-hidden", "true");
      link.append(icon);
    }
    const label = document.createElement("span"); label.textContent = target.label;
    link.append(label);
    link.addEventListener("click", answer(target.key));
    return link;
  });
  const later = button(TEXT.later, "secondary");
  later.addEventListener("click", answer("later"));
  const actions = document.createElement("div"); actions.className = "star-prompt-actions"; actions.append(...links, later);
  const meta = document.createElement("div"); meta.className = "star-prompt-meta";
  const stop = document.createElement("input"); stop.type = "checkbox";
  const stopLabel = document.createElement("label"); stopLabel.className = "star-prompt-stop"; stopLabel.append(stop, TEXT.never);
  meta.append(stopLabel);
  if (!state.starred) {
    const github = document.createElement("a");
    github.className = "star-prompt-github"; github.href = STAR_URL; github.target = "_blank"; github.rel = "noopener"; github.textContent = TEXT.starred;
    github.addEventListener("click", answer("starred"));
    meta.append(github);
  }
  const footer = document.createElement("div"); footer.className = "star-prompt-iso";
  const isoNote = document.createElement("span"); isoNote.textContent = TEXT.isoNote;
  const isoLink = document.createElement("a");
  isoLink.href = CONSULTING_URL; isoLink.target = "_blank"; isoLink.rel = "noopener"; isoLink.textContent = TEXT.isoLink;
  footer.append(isoNote, " ", isoLink);
  dialog.append(header, body, actions, meta, footer);
  // Escape counts as "Later". The answer goes onto the latest saved state, so
  // a prompt left open in another tab cannot undo "Don't ask again" there.
  dialog.addEventListener("close", async () => {
    dialog.remove();
    try {
      const latest = (await storage.get(STORAGE_KEY))?.[STORAGE_KEY];
      await storage.set({ [STORAGE_KEY]: answerStarPrompt(latest ?? state, choice, stop.checked) });
    } catch { /* Asked again next time. */ }
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  links[0].focus();
}
