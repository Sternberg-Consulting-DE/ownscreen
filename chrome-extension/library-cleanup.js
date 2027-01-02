// "Aufräumen" on "Meine Aufnahmen": suggestions to free browser storage, chosen
// and deleted in one dialog. Favorites and running recordings are never suggested.
import { hasFolderCopy, inSharedFolder } from "./capture-core.js";
import { confirmingClick } from "./confirm-button.js";

const DAY = 86400000;
const OLD_DAYS = 30;
// In the units the page shows sizes in (size() in recording-library.js).
const LARGE_BYTES = 100 * 1024 * 1024;
const ACTIVE = new Set(["recording", "paused", "stopping"]);
const online = recording => Object.values(recording.cloud || {}).some(copy => copy?.itemId);

const GROUPS = [
  { id: "old", label: `Älter als ${OLD_DAYS} Tage`, test: (recording, now) => recording.createdAt < now - OLD_DAYS * DAY },
  { id: "large", label: "Größer als 100 MB", test: recording => recording.bytes >= LARGE_BYTES },
  // Deleting a recording also deletes its online copy, so only a folder copy counts as safe.
  { id: "folder", label: "Schon im Aufnahmeordner", test: recording => hasFolderCopy(recording) && !online(recording) },
  { id: "interrupted", label: "Unterbrochene Aufnahmen", test: recording => recording.status === "interrupted" },
];

export function cleanupGroups(recordings, { now = Date.now() } = {}) {
  // What is only in the folder shared with the desktop app takes no space in the browser.
  const candidates = recordings.filter(recording => recording.favorite !== true && !recording.external && !ACTIVE.has(recording.status));
  return GROUPS.map(({ id, label, test }) => {
    const list = candidates.filter(recording => test(recording, now)).sort((a, b) => (b.bytes || 0) - (a.bytes || 0));
    return { id, label, recordings: list, bytes: list.reduce((sum, recording) => sum + (recording.bytes || 0), 0) };
  }).filter(group => group.recordings.length);
}

// In this group only the browser copy of a synced recording goes; it stays listed in both apps.
const onlyCopy = (groupId, recording) => groupId === "folder" && inSharedFolder(recording);

// One after another; a failure does not stop the rest. free names those that lose only their browser copy.
export async function deleteRecordings(api, ids, free = new Set()) {
  const deleted = [];
  let failure = null;
  for (const id of ids) {
    try { await api(free.has(id) ? "FREE_RECORDING" : "DELETE_RECORDING", { id }); deleted.push(id); }
    catch (error) { failure ||= error; }
  }
  return { deleted, failure };
}

const count = n => n === 1 ? "1 Aufnahme" : `${n} Aufnahmen`;

// The IDs the group still suggests on the latest list, e.g. not one starred,
// deleted or saved online in another tab since the dialog opened.
export function stillSuggested(ids, groupId, latest, options) {
  const group = cleanupGroups(latest, options).find(entry => entry.id === groupId);
  const allowed = new Set(group?.recordings.map(recording => recording.id));
  return ids.filter(id => allowed.has(id));
}

// The error comes from elsewhere, so it is translated before it goes into the sentence.
export function deletionMessage({ deleted, total, freed, failure }, translate = text => text) {
  if (failure) return `${deleted} von ${total} Aufnahmen gelöscht. ${translate(failure.message)}`;
  return `${count(deleted)} gelöscht. ${freed} frei.`;
}

export function createCleanup({ api, action, message, element, icon, showIcons, size, translate, recordings, reload }) {
  let current = null;
  const bytesOf = list => list.reduce((sum, recording) => sum + (recording.bytes || 0), 0);

  function open() {
    const dialog = element("dialog", "cleanup-dialog");
    dialog.setAttribute("aria-labelledby", "cleanupTitle");
    const head = element("div", "share-dialog-head");
    const title = element("h2", "", "Speicher aufräumen");
    title.id = "cleanupTitle";
    const close = element("button", "ib");
    close.type = "button";
    close.setAttribute("aria-label", "Schließen");
    close.title = "Schließen";
    close.append(icon("x", "i18"));
    close.onclick = () => dialog.close();
    head.append(title, close);
    const body = element("div", "cleanup-body");
    dialog.append(head, body);
    // Unticked recordings stay unticked while switching between groups.
    const excluded = new Set();
    let groupId = "", busy = false, note = "";

    function render() {
      const groups = cleanupGroups(recordings());
      if (!groups.length) {
        body.replaceChildren(element("p", "cleanup-empty", "Nichts aufzuräumen. Favoriten werden nie vorgeschlagen."));
        return;
      }
      const group = groups.find(entry => entry.id === groupId) || groups[0];
      groupId = group.id;
      const intro = element("p", "cleanup-intro", "Wähle, was weg kann. Favoriten werden nie vorgeschlagen.");
      const notice = note ? element("p", "cleanup-note", note) : "";
      note = "";
      const choices = element("div", "cleanup-groups");
      choices.setAttribute("role", "radiogroup");
      choices.setAttribute("aria-label", "Vorschläge");
      const buttons = groups.map(entry => {
        const button = element("button", "cleanup-group");
        button.type = "button";
        button.dataset.group = entry.id;
        button.setAttribute("role", "radio");
        button.setAttribute("aria-checked", String(entry.id === groupId));
        button.tabIndex = entry.id === groupId ? 0 : -1;
        button.disabled = busy;
        button.append(element("strong", "", entry.label), element("span", "", `${count(entry.recordings.length)} · ${size(entry.bytes)}`));
        button.onclick = () => { groupId = entry.id; render(); body.querySelector(`[data-group="${entry.id}"]`)?.focus(); };
        return button;
      });
      // Arrow keys move between the suggestions, as in any radio group.
      choices.onkeydown = event => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step || busy) return;
        event.preventDefault();
        const index = groups.findIndex(entry => entry.id === groupId);
        buttons[(index + step + groups.length) % groups.length].click();
      };
      choices.append(...buttons);
      const picked = group.recordings.filter(recording => !excluded.has(recording.id));
      const list = element("div", "cleanup-list");
      list.append(...group.recordings.map(recording => {
        const row = element("label", "cleanup-row");
        const box = element("input");
        box.type = "checkbox";
        box.checked = !excluded.has(recording.id);
        box.disabled = busy;
        box.onchange = () => { box.checked ? excluded.delete(recording.id) : excluded.add(recording.id); render(); body.querySelector(`[data-id="${CSS.escape(recording.id)}"]`)?.focus(); };
        box.dataset.id = recording.id;
        const name = element("span", "cleanup-name", recording.name || recording.displayName || "Aufnahme");
        if (recording.name || recording.displayName) name.dataset.userTitle = "";
        const when = recording.createdAt ? new Date(recording.createdAt).toLocaleDateString(document.documentElement.lang || "de") : "";
        row.append(box, name, element("span", "cleanup-size", [when, size(recording.bytes || 0)].filter(Boolean).join(" · ")));
        return row;
      }));
      const warns = picked.some(online);
      const warning = element("p", "cleanup-warning", "Auch die Kopien in OneDrive oder Google Drive werden gelöscht.");
      warning.hidden = !warns;
      const shared = picked.filter(inSharedFolder);
      const files = element("p", "cleanup-intro", group.id === "folder"
        ? "Aufnahmen im Ordner der Desktop-App bleiben in der Liste. Nur ihre Kopie im Browser wird gelöscht."
        : "Auch die Dateien im Ordner der Desktop-App werden gelöscht. Sie liegen danach im OwnScreen-Papierkorb.");
      files.hidden = !shared.length;
      const remove = element("button", "button danger cleanup-delete", `${count(picked.length)} löschen (${size(bytesOf(picked))})`);
      remove.type = "button";
      remove.disabled = busy || !picked.length;
      remove.onclick = confirmingClick(remove, () => action(() => confirm(picked, warns)));
      const footer = element("div", "cleanup-footer");
      footer.append(warning, remove);
      body.replaceChildren(intro, ...(notice ? [notice] : []), choices, files, list, footer);
      showIcons(body);
    }

    // Checked once more on the latest list, so nothing changed elsewhere is deleted
    // unseen; the choices stay locked while it runs.
    async function confirm(picked, warned) {
      busy = true;
      render();
      try {
        const { recordings: latest = [] } = await api("GET_RECORDINGS");
        const ids = picked.map(recording => recording.id);
        const keep = stillSuggested(ids, groupId, latest);
        const chosen = latest.filter(recording => keep.includes(recording.id));
        if (keep.length !== ids.length || chosen.some(online) !== warned) {
          await reload();
          note = "Die Liste hat sich geändert. Prüfe die Auswahl.";
          return;
        }
        const { deleted, failure } = await deleteRecordings(api, keep, new Set(chosen.filter(recording => onlyCopy(groupId, recording)).map(recording => recording.id)));
        dialog.close();
        await reload();
        message(deletionMessage({ deleted: deleted.length, total: keep.length, freed: size(bytesOf(chosen.filter(recording => deleted.includes(recording.id)))), failure }, translate), Boolean(failure));
      } finally {
        busy = false;
        if (dialog.open) render();
      }
    }

    dialog.addEventListener("close", () => { dialog.remove(); current = null; });
    render();
    document.body.append(dialog);
    showIcons(dialog);
    dialog.showModal();
    current = { render: () => { if (!busy) render(); } };
  }
  // The list was read again: the open dialog shows the new state.
  return { open, sync: () => current?.render() };
}
