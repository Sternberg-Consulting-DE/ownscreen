const el = id => document.getElementById(id);
const invoke = window.__TAURI__.core.invoke;
const words = {
  en: [
    "Join & record",
    "Join only",
    "Remind me later",
    "Dismiss",
    "Now",
    "Start recording",
    "I’m already in the meeting",
  ],
  de: [
    "Beitreten & aufnehmen",
    "Nur beitreten",
    "Später erinnern",
    "Schließen",
    "Jetzt",
    "Aufnahme starten",
    "Ich bin bereits im Meeting",
  ],
  fr: [
    "Rejoindre et enregistrer",
    "Rejoindre uniquement",
    "Me le rappeler",
    "Fermer",
    "Maintenant",
    "Enregistrer",
    "Déjà en réunion",
  ],
  es: [
    "Unirme y grabar",
    "Solo unirme",
    "Recordar más tarde",
    "Cerrar",
    "Ahora",
    "Grabar",
    "Ya estoy en la reunión",
  ],
};
let busy = false,
  meeting = null;
function display(data) {
  meeting = data;
  const lang = navigator.language.split("-")[0];
  const labels = words[lang] || words.en;
  document.documentElement.lang = words[lang] ? lang : "en";
  el("title").textContent = data.title;
  el("title").title = data.title;
  el("platform").textContent = data.platform;
  el("source").textContent = data.detail;
  const time = new Intl.DateTimeFormat(navigator.language, { hour: "2-digit", minute: "2-digit" });
  el("time").textContent = data.start
    ? time.format(data.start * 1000) + " – " + time.format(data.end * 1000)
    : "";
  const minutes = Math.ceil((data.start * 1000 - Date.now()) / 60000);
  el("when").textContent =
    minutes > 0
      ? new Intl.RelativeTimeFormat(navigator.language).format(minutes, "minute")
      : labels[4];
  el("record").querySelector("span").textContent = labels[data.joined ? 5 : 0];
  el("already").hidden = !data.possible || data.joined;
  el("already").textContent = labels[6];
  el("join").textContent = labels[1];
  el("join").hidden = data.joined;
  el("later").hidden = data.joined;
  el("later").textContent = labels[2];
  el("dismiss").setAttribute("aria-label", labels[3]);
  document.querySelector("main").hidden = false;
}
async function choose(action) {
  if (busy || !meeting) return;
  busy = true;
  el("status").textContent = "";
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  try {
    await invoke("meeting_action", { id: meeting.id, action });
  } catch (error) {
    el("status").textContent = String(error);
    busy = false;
    for (const button of document.querySelectorAll("button")) button.disabled = false;
  }
}
for (const name of ["record", "already", "join", "later", "dismiss"])
  el(name).onclick = () => choose(name);
window.addEventListener("keydown", event => {
  if (event.key === "Escape") choose("dismiss");
});
function reloadCard() {
  if (busy) return;
  invoke("meeting_details").then(display, error => {
    el("status").textContent = String(error);
  });
}
window.addEventListener("ownscreen-card-refresh", reloadCard);
reloadCard();
