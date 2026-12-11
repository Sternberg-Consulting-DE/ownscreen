// Collections, selection and drag and drop on "Meine Aufnahmen". The recordings
// list (recording-library.js) asks this module which cards to show and lets it
// add a checkbox, dragging and a "Verschieben nach…" menu to every card.
import { confirmingClick } from "./confirm-button.js";
import { deleteRecordings, deletionMessage } from "./library-cleanup.js";
import { collectionOf, loadCollections, normalizeCollections } from "./recording-collections.js";
import { safeFolderName } from "./capture-core.js";
import { closePopover, openPopover, popoverOpen, popoverOpenFor } from "./library-popover.js";
import { createTagEditor } from "./library-tags.js";
import { createCollectionShare } from "./library-share-collection.js";
import { cloudErrorText, connectCloudProvider } from "./cloud-share.js";

const RECORDINGS_TYPE = "application/x-ownscreen-recordings";
const COLLECTION_TYPE = "application/x-ownscreen-collection";

export function createLibraryOrganizer({ $, api, action, message, element, icon, showIcons, translate, cloudProviders = () => [] }) {
  let collections = [], current = "all", recordings = [], shown = [], reload = async () => {};
  const selected = new Set();
  let lastChecked = "";

  const tagEditor = createTagEditor({ api, action, message, element, icon, showIcons, recordings: () => recordings, reload: () => reload() });
  const collectionShare = createCollectionShare({ api, element, icon, showIcons, providers: cloudProviders, translate, errorText: cloudErrorText,
    collection: id => collections.find(item => item.id === id), members: id => recordings.filter(entry => collectionOf(entry, collections) === id),
    collectionIdOf: recording => collectionOf(recording, collections), reload: () => reload(), connect: provider => connectCloudProvider(api, provider) });
  const nameOf = id => collections.find(item => item.id === id)?.name || "";
  const visible = recording => current === "all" || (current === "favorites" ? recording.favorite === true
    : collectionOf(recording, collections) === (current === "none" ? "" : current));

  // The service worker applies every change to the latest stored list, so another
  // open tab's changes are kept; this page then shows the list it returns.
  async function edit(change) {
    const { collections: list } = await api("EDIT_COLLECTIONS", { edit: change });
    collections = normalizeCollections(list);
    render();
  }
  function clearSelection() {
    selected.clear();
    lastChecked = "";
  }
  // Moves the recordings and keeps the page's selection in step.
  async function move(ids, collectionId) {
    if (!ids.length) return;
    const { moved } = await api("MOVE_RECORDINGS", { ids, collectionId });
    for (const id of ids) selected.delete(id);
    await reload();
    message(!moved ? "Die Aufnahmen sind nicht mehr verfügbar." : collectionId ? `In „${nameOf(collectionId)}“ verschoben.` : "Aus der Sammlung genommen.");
  }

  // Every recording of a collection, one after another, into a folder named after it.
  async function downloadCollection(collection) {
    const ids = recordings.filter(entry => collectionOf(entry, collections) === collection.id).map(entry => entry.id);
    if (!ids.length) { message("Diese Sammlung ist leer."); return; }
    let failed = 0;
    for (const id of ids) await api("DOWNLOAD_RECORDING", { id, folder: collection.name }).catch(() => failed++);
    if (failed) message(`${failed} von ${ids.length} Aufnahmen konnten nicht heruntergeladen werden.`, true);
    else {
      // The folder as the service worker names it, which may differ from the collection's name.
      const folder = safeFolderName(collection.name);
      message(ids.length === 1 ? `1 Aufnahme wird in den Ordner „${folder}“ heruntergeladen.` : `${ids.length} Aufnahmen werden in den Ordner „${folder}“ heruntergeladen.`);
    }
  }

  // Favorites: a star on every card and in the selection bar.
  async function setFavorite(ids, favorite) {
    if (!ids.length) return;
    const { changed } = await api("SET_FAVORITE", { ids, favorite });
    await reload();
    if (!changed) message("Die Aufnahmen sind nicht mehr verfügbar.");
  }
  const isFavorite = id => recordings.find(entry => entry.id === id)?.favorite === true;
  const favoriteLabel = on => on ? "Aus Favoriten" : "Zu Favoriten";
  function favoriteButton(on, run, className) {
    const button = element("button", className);
    button.type = "button";
    button.setAttribute("aria-pressed", String(on));
    button.setAttribute("aria-label", favoriteLabel(on));
    button.title = favoriteLabel(on);
    button.append(icon(on ? "star-filled" : "star", className.includes("ib") ? "i18" : "i16"));
    button.onclick = () => action(run);
    return button;
  }

  // The sidebar: every collection is a place to open and to drop recordings on.
  function sidebarItem(id, label, iconName, count, { user = false } = {}) {
    const item = element("div", "collection-item");
    item.dataset.collectionId = id;
    const open = element("button", "collection-open");
    open.type = "button";
    open.setAttribute("aria-pressed", String(current === id));
    const name = element("span", "collection-name", label);
    if (user) { name.dataset.userTitle = ""; name.title = label; }
    open.append(icon(iconName, "i16"), name, element("span", "count", String(count)));
    open.onclick = () => { current = id; clearSelection(); render(); };
    item.append(open);
    if (id !== "all" && id !== "favorites") dropTarget(item, id === "none" ? "" : id);
    return item;
  }
  function dropTarget(item, collectionId) {
    const accepts = event => event.dataTransfer.types.includes(RECORDINGS_TYPE)
      || (collectionId && event.dataTransfer.types.includes(COLLECTION_TYPE));
    item.addEventListener("dragover", event => {
      if (!accepts(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      item.classList.add("drop-target");
    });
    item.addEventListener("dragleave", event => { if (!item.contains(event.relatedTarget)) item.classList.remove("drop-target"); });
    item.addEventListener("drop", event => {
      item.classList.remove("drop-target");
      if (!accepts(event)) return;
      event.preventDefault();
      const dragged = event.dataTransfer.getData(COLLECTION_TYPE);
      if (dragged) {
        if (dragged === collectionId) return;
        action(() => edit({ op: "move", id: dragged, index: collections.findIndex(entry => entry.id === collectionId) }));
        return;
      }
      let ids;
      try { ids = JSON.parse(event.dataTransfer.getData(RECORDINGS_TYPE)); } catch { return; }
      if (Array.isArray(ids)) action(() => move(ids.filter(id => recordings.some(entry => entry.id === id)), collectionId));
    });
  }
  // A text field in place of a name; Enter saves, Escape or an empty field cancels.
  function nameField(value, save, cancel) {
    const form = element("form", "collection-form");
    const input = element("input", "collection-input");
    Object.assign(input, { value, maxLength: 60, autocomplete: "off" });
    input.setAttribute("aria-label", "Name der Sammlung");
    let done = false;
    const finish = run => { if (!done) { done = true; run(); } };
    form.onsubmit = event => { event.preventDefault(); finish(() => input.value.trim() ? action(() => save(input.value)) : cancel()); };
    input.onkeydown = event => { if (event.key === "Escape") { event.preventDefault(); finish(cancel); } };
    input.onblur = () => input.value.trim() ? form.requestSubmit() : finish(cancel);
    form.append(input);
    queueMicrotask(() => { input.focus(); input.select(); });
    return form;
  }
  function collectionItem(collection, count) {
    const item = sidebarItem(collection.id, collection.name, "folder", count, { user: true });
    item.draggable = true;
    item.addEventListener("dragstart", event => {
      event.dataTransfer.setData(COLLECTION_TYPE, collection.id);
      event.dataTransfer.effectAllowed = "move";
    });
    const actions = element("span", "collection-actions");
    const share = element("button", "ib collection-action collection-share-button");
    share.type = "button";
    share.title = "Sammlung teilen…";
    share.setAttribute("aria-label", "Sammlung teilen…");
    share.setAttribute("aria-haspopup", "dialog");
    share.append(icon("share", "i16"));
    share.onclick = () => collectionShare.open(collection.id);
    const download = element("button", "ib collection-action collection-download-button");
    download.type = "button";
    download.title = "Sammlung herunterladen";
    download.setAttribute("aria-label", "Sammlung herunterladen");
    download.append(icon("download", "i16"));
    download.onclick = () => action(() => downloadCollection(collection));
    const rename = element("button", "ib collection-action");
    rename.type = "button";
    rename.title = "Umbenennen";
    rename.setAttribute("aria-label", "Umbenennen");
    rename.append(icon("pen", "i16"));
    rename.onclick = () => {
      item.draggable = false;
      item.replaceChildren(nameField(collection.name, name => edit({ op: "rename", id: collection.id, name }), render));
    };
    const remove = element("button", "ib collection-action row-delete", "Sammlung löschen");
    remove.type = "button";
    remove.title = "Sammlung löschen";
    remove.setAttribute("aria-label", "Sammlung löschen");
    remove.onclick = confirmingClick(remove, () => action(async () => {
      // The recordings stay as they are: without their collection they count as unsorted.
      await edit({ op: "delete", id: collection.id });
      message("Sammlung gelöscht. Die Aufnahmen sind weiter da.");
    }));
    actions.append(share, download, rename, remove);
    item.append(actions);
    return item;
  }
  function renderSidebar() {
    const nav = $("collectionsNav");
    const counts = new Map();
    for (const recording of recordings) {
      const id = collectionOf(recording, collections) || "none";
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    const list = element("div", "collection-list");
    list.append(sidebarItem("all", "Alle Aufnahmen", "library", recordings.length), sidebarItem("none", "Ohne Sammlung", "inbox", counts.get("none") || 0),
      sidebarItem("favorites", "Favoriten", "star", recordings.filter(entry => entry.favorite === true).length));
    const heading = element("h2", "collections-title", "Sammlungen");
    list.append(heading);
    for (const collection of collections) list.append(collectionItem(collection, counts.get(collection.id) || 0));
    const add = element("button", "collection-new");
    add.type = "button";
    add.append(icon("folder-plus", "i16"), element("span", "", "Neue Sammlung"));
    add.onclick = () => add.replaceWith(nameField("", name => edit({ op: "create", name }), render));
    nav.replaceChildren(list, add);
    nav.hidden = false;
    showIcons(nav);
  }

  // "Verschieben nach…": the same menu for one card and for the selection.
  function openMoveMenu(anchor, ids) {
    const menu = moveMenu = element("div", "move-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Verschieben nach…");
    const here = new Set(ids.map(id => collectionOf(recordings.find(entry => entry.id === id) || {}, collections)));
    const entry = (label, collectionId, iconName, user) => {
      const item = element("button", "move-menu-item");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      const name = element("span", "", label);
      if (user) name.dataset.userTitle = "";
      item.append(icon(iconName, "i16"), name);
      if (here.size === 1 && here.has(collectionId)) item.append(icon("check", "i16"));
      item.onclick = () => { closePopover(); action(() => move(ids, collectionId)); };
      return item;
    };
    menu.append(entry("Ohne Sammlung", "", "inbox"));
    for (const collection of collections) menu.append(entry(collection.name, collection.id, "folder", true));
    if (!collections.length) menu.append(element("p", "move-menu-empty", "Noch keine Sammlungen. Lege links eine an."));
    document.body.append(menu);
    showIcons(menu);
    openPopover(anchor, menu);
  }
  let moveMenu = null;
  function moveButton(ids) {
    const button = element("button", "ib row-action");
    button.type = "button";
    button.title = "Verschieben nach…";
    button.setAttribute("aria-label", "Verschieben nach…");
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.append(icon("folder-input", "i18"));
    button.onclick = () => popoverOpenFor(button) ? closePopover() : openMoveMenu(button, ids());
    return button;
  }

  // Selection: a checkbox on every card; Shift picks the whole range in between.
  const selectedIds = () => shown.filter(entry => selected.has(entry.id)).map(entry => entry.id);
  function toggle(id, on, range) {
    const order = shown.map(entry => entry.id);
    const from = order.indexOf(lastChecked), to = order.indexOf(id);
    if (range && from >= 0 && to >= 0) for (const other of order.slice(Math.min(from, to), Math.max(from, to) + 1)) on ? selected.add(other) : selected.delete(other);
    else on ? selected.add(id) : selected.delete(id);
    lastChecked = id;
    syncSelection();
  }
  // "Alle auswählen" and Ctrl/Cmd+A: every card shown now, never those filtered out.
  function selectAll() {
    for (const entry of shown) selected.add(entry.id);
    lastChecked = "";
    syncSelection();
  }
  function selectAllKey(event) {
    if (event.key.toLowerCase() !== "a" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !shown.length) return;
    // Text fields keep their own Ctrl+A; a card's checkbox does not count as one.
    const typing = event.target.closest?.("textarea,select,[contenteditable],input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=reset])");
    if (typing || popoverOpen() || document.querySelector("dialog[open],[role=dialog]")) return;
    event.preventDefault();
    selectAll();
  }
  function syncSelection() {
    for (const box of document.querySelectorAll(".recording-item .select-box input")) {
      box.checked = selected.has(box.closest(".recording-item").dataset.id);
      box.closest(".recording-item").classList.toggle("selected", box.checked);
    }
    const count = selectedIds().length;
    document.body.classList.toggle("selecting", count > 0);
    renderSelectionBar(count);
  }
  function renderSelectionBar(count) {
    const bar = $("selectionBar");
    bar.hidden = !count;
    if (!count) { bar.replaceChildren(); return; }
    const button = (label, iconName, run, className = "") => {
      const node = element("button", `button secondary ${className}`.trim());
      node.type = "button";
      node.append(icon(iconName, "i16"), element("span", "", label));
      if (run) node.onclick = run;
      return node;
    };
    const moveTo = moveButton(selectedIds);
    moveTo.className = "button secondary";
    moveTo.append(element("span", "", "Verschieben nach…"));
    const download = button("Herunterladen", "download", () => action(async () => {
      for (const id of selectedIds()) await api("DOWNLOAD_RECORDING", { id });
    }));
    const tags = tagEditor.button(selectedIds, "button secondary", () => document.querySelector("#selectionBar .tag-button"), true);
    const allStarred = selectedIds().every(isFavorite);
    const star = favoriteButton(allStarred, () => setFavorite(selectedIds(), !allStarred), "button secondary favorite-button");
    star.append(element("span", "", favoriteLabel(allStarred)));
    star.removeAttribute("title");
    const remove = element("button", "button secondary selection-delete", "Aufnahmen löschen");
    remove.type = "button";
    remove.onclick = confirmingClick(remove, () => action(async () => {
      const ids = selectedIds();
      const { deleted, failure } = await deleteRecordings(api, ids);
      for (const id of deleted) selected.delete(id);
      // The list always shows what is left; recordings that could not be deleted stay selected.
      await reload();
      if (failure) message(deletionMessage({ deleted: deleted.length, total: ids.length, failure }, translate), true);
      else message(ids.length === 1 ? "Aufnahme gelöscht." : `${ids.length} Aufnahmen gelöscht.`);
    }));
    const clear = button("Auswahl aufheben", "x", () => { clearSelection(); syncSelection(); }, "selection-clear");
    bar.replaceChildren(element("strong", "selection-count", `${count} ausgewählt`), moveTo, star, tags, download, remove, clear);
    showIcons(bar);
  }

  // Every card: a checkbox, the move menu and dragging (the selection, or this card alone).
  function decorate(item, recording) {
    const row = item.querySelector(".recording-row");
    const label = element("label", "select-box");
    const box = element("input");
    box.type = "checkbox";
    box.setAttribute("aria-label", "Auswählen");
    box.checked = selected.has(recording.id);
    box.onclick = event => toggle(recording.id, box.checked, event.shiftKey);
    label.append(box);
    row.prepend(label);
    item.classList.toggle("selected", box.checked);
    const on = recording.favorite === true;
    const chips = tagEditor.chipList(recording);
    if (chips) item.querySelector(".recording-text")?.append(chips);
    item.querySelector(".recording-actions").prepend(tagEditor.button(() => [recording.id], "ib row-action", () => document.querySelector(`.recording-item[data-id="${CSS.escape(recording.id)}"] .tag-button`)), favoriteButton(on, () => setFavorite([recording.id], !on), "ib row-action favorite-button"), moveButton(() => [recording.id]));
    item.draggable = true;
    // The card is the drag's target, so where the pointer went down tells a drag
    // from the video's timeline or the checkbox apart from a drag of the card.
    let pressed = null;
    item.addEventListener("pointerdown", event => { pressed = event.target; }, true);
    item.addEventListener("dragstart", event => {
      if (pressed?.closest?.("video,input,.recording-player,.select-box")) { event.preventDefault(); return; }
      const ids = selected.has(recording.id) ? selectedIds() : [recording.id];
      event.dataTransfer.setData(RECORDINGS_TYPE, JSON.stringify(ids));
      event.dataTransfer.effectAllowed = "move";
      if (ids.length > 1) {
        const badge = element("div", "drag-badge", `${ids.length} Aufnahmen`);
        document.body.append(badge);
        event.dataTransfer.setDragImage(badge, 16, 16);
        setTimeout(() => badge.remove());
      }
      document.body.classList.add("dragging-recordings");
    });
    item.addEventListener("dragend", () => document.body.classList.remove("dragging-recordings"));
  }

  function render() { void reloadView(); }
  let reloadView = async () => {};
  return {
    async init({ load, redraw }) {
      collections = await loadCollections().catch(() => []);
      reload = load;
      reloadView = redraw;
      const selectAllButton = $("selectAllButton");
      if (selectAllButton) selectAllButton.onclick = selectAll;
      document.addEventListener("keydown", selectAllKey);
      // Collections changed in another tab show up here at once.
      chrome.storage.onChanged?.addListener((changes, area) => {
        if (area !== "local" || !changes.recordingCollections) return;
        collections = normalizeCollections(changes.recordingCollections.newValue);
        render();
      });
    },
    visible,
    decorate,
    collections: () => collections,
    tags: tagEditor.allTags,
    // Before every redraw of the cards: all recordings, so stale choices are dropped.
    update(all) {
      // A menu for cards that are about to be replaced would act on stale recordings.
      if (moveMenu?.isConnected) closePopover();
      recordings = all;
      for (const id of [...selected]) if (!all.some(entry => entry.id === id)) selected.delete(id);
      if (!["all", "none", "favorites"].includes(current) && !collections.some(item => item.id === current)) current = "all";
    },
    // After every redraw: the cards now shown.
    rendered(visibleRecordings) {
      shown = visibleRecordings;
      const selectAllButton = $("selectAllButton");
      if (selectAllButton) selectAllButton.hidden = !shown.length;
      renderSidebar();
      syncSelection();
      tagEditor.sync();
      collectionShare.sync();
    },
    emptyText: () => current === "all" ? "" : current === "favorites" ? "Noch keine Favoriten. Markiere Aufnahmen mit dem Stern." : current === "none" ? "Alle Aufnahmen sind einsortiert." : "Diese Sammlung ist leer. Zieh Aufnahmen auf ihren Namen.",
  };
}
