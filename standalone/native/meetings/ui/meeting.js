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
let revision = 0,
  busy = false,
  meeting = null;
function reminderLocale() {
  const saved = localStorage.getItem("ownscreen.reminderLanguage");
  if (Object.hasOwn(words, saved)) return saved;
  // WebKitGTK may return the POSIX locale "C", which Intl rejects.
  try {
    return Intl.getCanonicalLocales(navigator.language)[0] || "en";
  } catch {
    return "en";
  }
}
function display(data) {
  if (meeting?.id !== data.id) el("autoStart").checked = false;
  meeting = data;
  const locale = reminderLocale();
  const lang = locale.split("-")[0];
  const labels = words[lang] || words.en;
  document.documentElement.lang = words[lang] ? lang : "en";
  el("title").textContent = data.title;
  el("title").title = data.title;
  el("platform").textContent = data.platform;
  el("source").textContent = data.detail;
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  el("time").textContent = data.start
    ? time.format(data.start * 1000) + " – " + time.format(data.end * 1000)
    : "";
  const minutes = Math.ceil((data.start * 1000 - Date.now()) / 60000);
  el("when").textContent =
    minutes > 0 ? new Intl.RelativeTimeFormat(locale).format(minutes, "minute") : labels[4];
  el("record").querySelector("span").textContent = labels[data.joined ? 5 : 0];
  el("already").hidden = !data.possible || data.joined;
  el("already").textContent = labels[6];
  el("autoOption").hidden = data.platform !== "Google Meet" || data.joined || !data.start;
  el("autoOption").querySelector("span").textContent = {
    de: "Alle stimmen zu. Nach Beitritt automatisch aufnehmen (Chrome + Helper).",
    en: "Everyone agrees. Start automatically after joining (Chrome + helper).",
    es: "Todos aceptan. Grabar al entrar (Chrome + helper).",
    fr: "Tout le monde accepte. Enregistrer dès mon arrivée (Chrome + helper).",
  }[document.documentElement.lang];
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
  revision++;
  el("status").textContent = "";
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  try {
    if (action === "record" && !el("autoOption").hidden && el("autoStart").checked) action = "auto";
    await invoke("meeting_action", { id: meeting.id, action });
  } catch (error) {
    busy = false;
    el("status").textContent = String(error);
    // The host may have replaced the invitation while opening the old link.
    reloadCard(meeting.id);
    for (const button of document.querySelectorAll("button")) button.disabled = false;
  }
}
for (const name of ["record", "already", "join", "later", "dismiss"])
  el(name).onclick = () => choose(name);
window.addEventListener("storage", event => {
  if (meeting && (event.key === "ownscreen.reminderLanguage" || event.key === null))
    display(meeting);
});
window.addEventListener("keydown", event => {
  if (event.key === "Escape") choose("dismiss");
});
async function reloadCard(failedId) {
  if (busy) return;
  const request = ++revision;
  try {
    const data = await invoke("meeting_details");
    if (request !== revision) return;
    if (data.id !== failedId) el("status").textContent = "";
    display(data);
  } catch (error) {
    if (request === revision) el("status").textContent = String(error);
  }
}
window.addEventListener("ownscreen-card-refresh", () => reloadCard());
reloadCard();
