// The list of recordings kept in this browser, shared by the toolbar popup
// and the "Meine Aufnahmen" page. Both pages provide the same element IDs.
import { browserStorageEstimate, browserStorageWarning, ExtensionStore, hasFolderCopy, inSharedFolder, isFinishedVideo } from "./capture-core.js";
import { confirmingClick } from "./confirm-button.js";
import { createRecordingThumbnail, isImageRecording, needsThumbnail } from "./recording-thumbnail.js";
import { createCloudShare } from "./cloud-share.js";
import { createLibraryOrganizer } from "./library-organize.js";
import { createLibraryFilter } from "./library-filter.js";
import { createCleanup } from "./library-cleanup.js";
import { translateText } from "./i18n.js";

// Lucide SVG files are masks, so every icon takes the current text color.
export function showIcons(root = document) {
  for (const icon of root.querySelectorAll("[data-icon]"))
    icon.style.setProperty("--icon", `url("${chrome.runtime.getURL(`icons/${icon.dataset.icon}.svg`)}")`);
}
export function size(bytes) {
  if (!(bytes > 0)) return "0 KB";
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes > 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function createRecordingLibrary({ $, api, action, message, resize = () => {}, onDeleted = () => {}, folderName = () => "", cloudProviders = () => [], cards = false }) {
  // Browser recordings: one row per recording, grouped by day, filtered by type.
  let libraryRecordings = [], libraryFilter = "all";
  // "Nur im Browser" is what Chrome loses when its data is cleared, so it gets the warning colour.
  // A cloud copy without a link is a private backup; only a share link makes it shared.
  const LOCATIONS = { local: ["hard-drive", "Nur im Browser"], folder: ["folder", "Im Ordner"], online: ["cloud", "Online gespeichert"], shared: ["share", "Geteilt"] };
  function recordingLocation(recording) {
    const copies = Object.values(recording.cloud || {});
    if (copies.some(item => item?.shareUrl)) return "shared";
    if (copies.some(item => item?.itemId)) return "online";
    return hasFolderCopy(recording) ? "folder" : "local";
  }
  const uiLocale = () => document.documentElement.lang || "de";
  const startOfDay = time => new Date(time).setHours(0, 0, 0, 0);
  function recordingDay(time) {
    const days = Math.round((startOfDay(Date.now()) - startOfDay(time)) / 86400000);
    if (days === 0) return "Heute";
    if (days === 1) return "Gestern";
    const sameYear = new Date(time).getFullYear() === new Date().getFullYear();
    return new Date(time).toLocaleDateString(uiLocale(), { weekday: "short", day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
  }
  function recordingTime(time) {
    const minutes = Math.floor((Date.now() - time) / 60000);
    if (startOfDay(time) === startOfDay(Date.now()) && minutes < 60) return minutes < 1 ? "Gerade eben" : `vor ${minutes} Min.`;
    return new Date(time).toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit" });
  }
  function recordingDuration(ms) {
    const seconds = Math.round(ms / 1000), hours = Math.floor(seconds / 3600), pad = value => String(value).padStart(2, "0");
    return hours ? `${hours}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}` : `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
  }
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function icon(name, size = "i16") {
    const node = element("span", `i ${size}`);
    node.dataset.icon = name;
    node.setAttribute("aria-hidden", "true");
    return node;
  }
  function iconButton(iconName, label, run) {
    const button = element("button", "ib row-action");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.append(icon(iconName, "i18"));
    button.onclick = () => action(run);
    return button;
  }
  function recordingItem(recording) {
    const item = element("div", "recording-item");
    item.dataset.id = recording.id;
    item.append(recordingRow(recording, item));
    organizer?.decorate(item, recording);
    if (cards && isFinishedVideo(recording)) hoverPreview(recording, item);
    return item;
  }
  // Uploads and links made in the open cloud panel update this row at once:
  // the stored record gets the same receipt the worker saved.
  // A list reload while the request runs replaces the card and its record, so both are found by ID.
  function cloudShareApi(recording) {
    return async (type, values = {}) => {
      const result = await api(type, values);
      const receipt = type === "UPLOAD_TO_CLOUD" && result.item ? result.item
        : type === "CREATE_CLOUD_LINK" && result.url ? { ...result.item, shareUrl: result.url, scope: values.scope, openScope: values.scope, expiresAt: values.expiresAt || null }
        : type === "CLOUD_INVITE" && result.url ? { ...result.item, shareUrl: result.url, scope: "people" } : null;
      // Unsent means unchanged: the service worker keeps the earlier download block.
      if (receipt && "blockDownload" in values) receipt.blockDownload = values.blockDownload;
      if (receipt) {
        const current = libraryRecordings.find(entry => entry.id === recording.id);
        for (const entry of new Set([recording, current].filter(Boolean)))
          entry.cloud = { ...entry.cloud, [values.provider]: { ...entry.cloud?.[values.provider], ...receipt } };
        // The panel that made this change already shows it. The worker may store the
        // receipt with other details (an invitation clears the expiry date), so the
        // baseline comes from the stored record.
        const panel = busySharePanels.get(recording.id);
        // Only this provider: a change made meanwhile through the other one must still count.
        if (panel) {
          const stored = (await api("GET_RECORDINGS").catch(() => null))?.recordings?.find(entry => entry.id === recording.id);
          const baseline = JSON.parse(panel.dataset.cloud);
          const copy = (stored || current || recording).cloud?.[values.provider];
          if (copy) baseline[values.provider] = providerKey(copy);
          else delete baseline[values.provider];
          panel.dataset.cloud = JSON.stringify(baseline);
        }
        // Only the location changes; a playing video and the share button stay.
        const pill = locationPill(current || recording);
        document.querySelector(`.recording-item[data-id="${CSS.escape(recording.id)}"] .location-pill`)?.replaceWith(pill);
        showIcons(pill);
      }
      return result;
    };
  }
  function locationPill(recording) {
    const location = recordingLocation(recording), [pillIcon, pillLabel] = LOCATIONS[location];
    const pill = element("span", "location-pill");
    pill.dataset.location = location;
    pill.append(icon(pillIcon, "i12"), element("span", "", pillLabel));
    return pill;
  }
  // A button outside the page-wide action lock, so it works while a recording loads.
  function plainIconButton(iconName, label, onclick) {
    const button = iconButton(iconName, label);
    button.onclick = onclick;
    return button;
  }
  // Share panels on "Meine Aufnahmen". A panel with an upload or invitation running is
  // registered from the moment it starts until it ends, so reopening the dialog shows
  // that request and its lock. Otherwise each opening starts fresh from the latest
  // stored record and the current sign-in state.
  const busySharePanels = new Map();
  // Who can open a recording and how, per provider: its online copy, link and settings.
  const providerKey = (copy = {}) => [copy.itemId || "", copy.shareUrl || "", copy.scope || "", copy.openScope || "", copy.expiresAt || "", Boolean(copy.blockDownload)];
  const sharingKeys = record => Object.fromEntries(Object.entries(record.cloud || {}).filter(([, copy]) => copy).map(([provider, copy]) => [provider, providerKey(copy)]));
  const sameSharing = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
  function sharePanel(record, providers) {
    const panel = createCloudShare({ recording: record, api: cloudShareApi(record), providers });
    panel.addEventListener("cloud-share-busy", () => busySharePanels.set(record.id, panel));
    panel.addEventListener("cloud-share-idle", () => { if (busySharePanels.get(record.id) === panel) busySharePanels.delete(record.id); });
    panel.dataset.cloud = JSON.stringify(sharingKeys(record));
    return panel;
  }
  const isBusy = panel => panel.getAttribute("aria-busy") === "true";
  function forgetSharePanel(id) {
    busySharePanels.delete(id);
    document.querySelector(`dialog.share-dialog[data-id="${CSS.escape(id)}"]`)?.close();
  }
  // After a reload: close dialogs of removed recordings. A panel whose sharing changed
  // elsewhere (such as a link made in the editor) keeps what it shows, including the
  // result of its own request, and its dialog offers to refresh.
  function reconcileShareDialogs() {
    const byId = new Map(libraryRecordings.map(entry => [entry.id, entry]));
    for (const id of busySharePanels.keys()) if (!byId.has(id)) forgetSharePanel(id);
    for (const dialog of document.querySelectorAll("dialog.share-dialog")) if (!byId.has(dialog.dataset.id)) forgetSharePanel(dialog.dataset.id);
    const markChanged = (id, panel) => { if (panel && byId.has(id) && !sameSharing(JSON.parse(panel.dataset.cloud), sharingKeys(byId.get(id)))) panel.dataset.stale = "true"; };
    for (const [id, panel] of busySharePanels) markChanged(id, panel);
    for (const dialog of document.querySelectorAll("dialog.share-dialog")) markChanged(dialog.dataset.id, dialog.querySelector(".cloud-share"));
    for (const dialog of document.querySelectorAll("dialog.share-dialog")) showStaleNotice(dialog);
  }
  function showStaleNotice(dialog) {
    const panel = dialog.querySelector(".cloud-share"), notice = dialog.querySelector(".share-dialog-stale");
    notice.hidden = !panel?.dataset.stale;
    // An outdated panel could copy a link and describe access that no longer holds,
    // so it only shows its last result until the user refreshes it. It stays marked
    // even if its own request finishes meanwhile: only a fresh panel knows the access.
    if (panel) panel.inert = Boolean(panel.dataset.stale);
    notice.querySelector("button").disabled = Boolean(panel && isBusy(panel));
  }
  let openingShare = false;
  async function openShareDialog(recording, providers) {
    if (openingShare || document.querySelector("dialog.share-dialog[open]")) return;
    openingShare = true;
    let panel = busySharePanels.get(recording.id);
    try {
      if (!panel) {
        // Sharing may have changed in another tab since this list was loaded.
        const response = await api("GET_RECORDINGS").catch(() => null);
        const latest = response?.recordings?.find(entry => entry.id === recording.id);
        // Removed meanwhile, here or by a reload: there is nothing left to share.
        if ((response && !latest) || !libraryRecordings.some(entry => entry.id === recording.id)) return;
        panel = busySharePanels.get(recording.id) || sharePanel(latest || recording, providers);
      }
    } finally { openingShare = false; }
    const dialog = element("dialog", "share-dialog");
    dialog.dataset.id = recording.id;
    dialog.setAttribute("aria-labelledby", "shareDialogTitle");
    const head = element("div", "share-dialog-head");
    const title = element("h2", "", "Online teilen");
    title.id = "shareDialogTitle";
    head.append(title, plainIconButton("x", "Schließen", () => dialog.close()));
    // Shown when sharing changed elsewhere; refreshing waits until no request runs.
    const notice = element("div", "share-dialog-stale");
    const refresh = element("button", "button secondary", "Aktualisieren");
    refresh.type = "button";
    // Every panel shown here keeps the notice's button in step with its requests.
    let requests = 0;
    const mount = shown => {
      const update = () => { if (dialog.contains(shown)) showStaleNotice(dialog); };
      shown.addEventListener("cloud-share-busy", () => { requests++; });
      shown.addEventListener("cloud-share-busy", update);
      shown.addEventListener("cloud-share-idle", update);
      return shown;
    };
    refresh.onclick = async () => {
      const current = dialog.querySelector(".cloud-share");
      if (!current || isBusy(current)) return;
      refresh.disabled = true;
      const before = requests;
      // The stored record, not the list's snapshot: sharing may have changed again.
      const latest = (await api("GET_RECORDINGS").catch(() => null))?.recordings?.find(entry => entry.id === recording.id);
      // A request started meanwhile shows a newer result than this answer.
      if (dialog.open && latest && requests === before && dialog.querySelector(".cloud-share") === current && !isBusy(current))
        current.replaceWith(mount(sharePanel(latest, providers)));
      showStaleNotice(dialog);
    };
    notice.append(element("span", "", "Die Freigabe wurde inzwischen an anderer Stelle geändert. Die Angaben unten sind vielleicht nicht mehr aktuell."), refresh);
    dialog.append(head, notice, mount(panel));
    showStaleNotice(dialog);
    dialog.onclose = () => {
      dialog.remove();
      // A reload while the dialog was open replaced the card and its share button.
      if (document.activeElement === document.body)
        document.querySelector(`.recording-item[data-id="${CSS.escape(recording.id)}"] [aria-haspopup=dialog]`)?.focus();
    };
    // A click on the backdrop closes it, but not one that starts or ends inside the dialog's padding.
    const outside = event => {
      const box = dialog.getBoundingClientRect();
      return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
    };
    let pressedOutside = false;
    dialog.onpointerdown = event => { pressedOutside = event.target === dialog && outside(event); };
    dialog.onclick = event => { if (pressedOutside && event.target === dialog && outside(event)) dialog.close(); };
    document.body.append(dialog);
    showIcons(dialog);
    dialog.showModal();
  }
  function recordingRow(recording, item) {
    const image = isImageRecording(recording);
    const row = element("div", "recording-row");
    const open = element("button", "recording-open");
    open.type = "button";
    const openEditor = () => api("OPEN_EDITOR", { id: recording.id });
    open.onclick = () => action(openEditor);
    const thumb = element("span", "thumb");
    if (recording.thumbnail) thumb.append(thumbnailImage(recording.thumbnail));
    thumb.append(icon(image ? "image" : "video", "i18"), element("span", "sr-only", image ? "Screenshot" : "Video"));
    if (!image && recording.durationMs > 0) thumb.append(element("span", "recording-duration", recordingDuration(recording.durationMs)));
    const userTitle = recording.name || recording.displayName || "";
    const title = element("span", "recording-title", userTitle || "Aufnahme");
    title.title = userTitle || "Aufnahme";
    // A title the user gave is never translated; the default name is.
    if (userTitle) title.dataset.userTitle = "";
    const meta = element("span", "recording-meta");
    for (const part of [recording.createdAt ? recordingTime(recording.createdAt) : "", recording.bytes ? size(recording.bytes) : "",
      recording.status === "interrupted" ? "Unterbrochen · Gespeicherter Teil" : ""]) if (part) meta.append(element("span", "", part));
    meta.append(locationPill(recording));
    const text = element("span", "recording-text");
    text.append(title, meta);
    open.append(thumb, text);
    const actions = element("div", "recording-actions");
    if (cards) {
      // On the cards the pen sits right after the title; a button may not hold
      // another button, so the text leaves the open button and opens the editor itself.
      const line = element("span", "recording-title-line");
      const pen = iconButton("pen", "Umbenennen", () => startRename(recording, item));
      pen.classList.add("title-rename");
      line.append(title, pen);
      text.prepend(line);
      text.onclick = event => { if (!event.target.closest("button,input,a")) open.click(); };
      // Named by the title element itself, so a user's title is never translated.
      title.id = `recording-title-${recording.id}`;
      open.setAttribute("aria-labelledby", title.id);
      row.append(open, text);
      actions.append(iconButton("scissors", "Bearbeiten", openEditor));
      // F2 renames the card that has focus, as in a file manager.
      item.addEventListener("keydown", event => {
        if (event.key === "F2" && !event.target.closest("input,textarea,select")) { event.preventDefault(); startRename(recording, item); }
      });
    }
    actions.append(iconButton("download", "Herunterladen", () => api("DOWNLOAD_RECORDING", { id: recording.id })));
    if (isFinishedVideo(recording) && folderName() && !recording.folderSavedAt) {
      actions.append(iconButton("folder", "Im Aufnahmeordner speichern", async () => {
        const { filename } = await api("SAVE_RECORDING_TO_FOLDER", { id: recording.id });
        await load();
        message(`Im Aufnahmeordner gespeichert: ${filename}`);
      }));
    }
    const providers = cloudProviders();
    if (providers.length) {
      const share = iconButton("share", "Online teilen…");
      // The cards open a dialog, so the card does not grow; the popup opens the panel below the row.
      if (cards) {
        share.setAttribute("aria-haspopup", "dialog");
        share.onclick = () => void openShareDialog(recording, providers);
      } else {
        share.setAttribute("aria-expanded", String(Boolean(item.querySelector(".cloud-share"))));
        share.onclick = () => {
          const panel = item.querySelector(".cloud-share");
          if (panel) panel.remove();
          else item.append(createCloudShare({ recording, api: cloudShareApi(recording), providers }));
          share.setAttribute("aria-expanded", String(!panel));
          resize();
        };
      }
      actions.append(share);
    }
    // The label shows only while the button asks for confirmation; the icon is CSS.
    const remove = element("button", "ib row-action row-delete", "Aufnahme löschen");
    remove.type = "button";
    remove.onclick = confirmingClick(remove, () => action(async () => {
      await api("DELETE_RECORDING", { id: recording.id });
      forgetSharePanel(recording.id);
      await load();
      void onDeleted();
      message(inSharedFolder(recording) ? "Aufnahme gelöscht. Die Datei liegt im OwnScreen-Papierkorb." : "Aufnahme gelöscht.");
    }));
    actions.append(remove);
    if (!cards) row.append(open);
    if (isFinishedVideo(recording)) row.append(playButton(recording, item));
    row.append(actions);
    return row;
  }
  // Renaming on a card: a field over the title. Enter or clicking away saves,
  // Escape cancels; an empty or unchanged name changes nothing.
  function startRename(recording, item) {
    const row = item.querySelector(".recording-row"), title = item.querySelector(".recording-title");
    if (!row || !title || row.querySelector(".rename-field")) return;
    const field = element("input", "rename-field");
    Object.assign(field, { type: "text", value: recording.name || recording.displayName || "", maxLength: 200, spellcheck: false });
    field.setAttribute("aria-label", "Name der Aufnahme");
    // The field spans the whole title line, also for a short title, and covers the pen beside it.
    const rowBox = row.getBoundingClientRect(), box = title.getBoundingClientRect();
    const area = (title.closest(".recording-title-line") || title).getBoundingClientRect();
    Object.assign(field.style, { top: `${box.top - rowBox.top + (box.height - 28) / 2}px`, left: `${box.left - rowBox.left - 7}px`, width: `${area.right - box.left + 14}px` });
    title.style.visibility = "hidden";
    row.append(field);
    field.focus();
    field.select();
    let done = false;
    const finish = async save => {
      if (done) return;
      done = true;
      const name = field.value.replace(/\s+/g, " ").trim();
      const refocus = field === document.activeElement;
      field.remove();
      title.style.visibility = "";
      if (refocus) item.querySelector(".recording-open")?.focus();
      if (!save || !name || name === (recording.name || recording.displayName || "")) return;
      await action(async () => {
        const { recording: renamed } = await api("RENAME_RECORDING", { id: recording.id, name });
        recording.name = renamed?.name || name;
        renderLibrary();
      });
    };
    field.onkeydown = event => {
      if (event.key === "Enter") { event.preventDefault(); void finish(true); }
      else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); void finish(false); }
    };
    field.onblur = () => void finish(true);
    // A click in the field must not start a drag or open the editor.
    field.onclick = event => event.stopPropagation();
  }
  // The play button lies over the preview, so the rest of the row still opens the editor.
  // On the large cards of "Meine Aufnahmen" (cards) the video plays in place of the
  // preview and the card never grows; the popup's small rows open it below the row.
  function closePlayer(item) {
    const player = item.querySelector(".recording-player");
    if (!player) return false;
    player.querySelector("video")?.pause();
    player.remove();
    // The helper page can let go of the video once no page shows it.
    Promise.resolve(api("RELEASE_RECORDING", { id: item.dataset.id })).catch(() => {});
    const button = item.querySelector(".thumb-play");
    if (button) showPlayButton(button, false);
    return true;
  }
  function showPlayButton(button, open) {
    const label = open ? "Video schließen" : "Video abspielen";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-expanded", String(open));
    button.replaceChildren(icon(open ? "x" : "play-filled", open && cards ? "i16" : "i18"));
    showIcons(button);
  }
  function playButton(recording, item) {
    const button = element("button", "thumb-play");
    button.type = "button";
    showPlayButton(button, false);
    button.onclick = () => action(async () => {
      if (closePlayer(item)) return resize();
      for (const other of document.querySelectorAll(".recording-item")) closePlayer(other);
      stopPreview(item);
      const { objectUrl } = await api("GET_RECORDING", { id: recording.id });
      // The list may have been redrawn or filtered while the recording loaded.
      if (!button.isConnected) { Promise.resolve(api("RELEASE_RECORDING", { id: recording.id })).catch(() => {}); return; }
      const player = element("div", "recording-player");
      const video = element("video");
      Object.assign(video, { controls: true, playsInline: true, src: objectUrl });
      player.append(video);
      if (cards) {
        if (document.fullscreenEnabled && video.requestFullscreen) {
          const fullscreen = plainIconButton("maximize", "Vollbild", () => video.requestFullscreen().catch(() => message("Der Browser hat den Vollbildmodus nicht erlaubt.", true)));
          fullscreen.className = "player-fullscreen";
          player.append(fullscreen);
        }
        showIcons(player);
        button.before(player);
      } else {
        video.onloadedmetadata = resize;
        item.append(player);
      }
      showPlayButton(button, true);
      resize();
      video.play().catch(() => {});
    });
    return button;
  }
  // Resting the pointer on a video card plays it muted in the preview, like a
  // video site. A quick pass loads nothing; leaving, opening the player, the card
  // going away or reduced motion stops it. Only the start of the video is read,
  // here in the page, and freed again when the preview stops.
  const PREVIEW_DELAY = 600;
  const PREVIEW_BYTES = 8 * 1024 * 1024;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const canPreview = () => matchMedia("(hover: hover)").matches && !reducedMotion.matches;
  if (cards) reducedMotion.addEventListener?.("change", () => { if (reducedMotion.matches) document.querySelectorAll(".recording-item").forEach(stopPreview); });
  function stopPreview(item) {
    clearTimeout(item.previewTimer);
    item.previewTimer = 0;
    item.previewToken = (item.previewToken || 0) + 1;
    const video = item.querySelector(".hover-preview");
    if (!video) return;
    video.pause();
    if (video.src.startsWith("blob:")) URL.revokeObjectURL(video.src);
    video.remove();
  }
  // WebM plays from its start alone; other formats only when small enough to read whole.
  async function previewUrl(recording) {
    if (recording.external) return URL.createObjectURL(await ExtensionStore.blob(recording.id)); // Read from disk as it plays.
    const bytes = recording.bytes || 0;
    if (!bytes || (!/webm/i.test(recording.mimeType || "") && bytes > PREVIEW_BYTES)) return "";
    const data = await ExtensionStore.readRange(recording.id, 0, Math.min(bytes, PREVIEW_BYTES));
    return data.byteLength ? URL.createObjectURL(new Blob([data], { type: recording.mimeType || "video/webm" })) : "";
  }
  function hoverPreview(recording, item) {
    item.addEventListener("pointerenter", event => {
      if (event.pointerType !== "mouse" || !canPreview()) return;
      stopPreview(item);
      const token = item.previewToken;
      const current = () => token === item.previewToken && item.isConnected && canPreview() && !item.querySelector(".recording-player");
      item.previewTimer = setTimeout(async () => {
        if (!current()) return;
        const src = await previewUrl(recording).catch(() => "");
        const thumb = item.querySelector(".thumb");
        if (!src) return;
        if (!current() || !thumb) { URL.revokeObjectURL(src); return; }
        const video = element("video", "hover-preview");
        Object.assign(video, { muted: true, loop: true, playsInline: true, src });
        video.setAttribute("aria-hidden", "true");
        thumb.append(video);
        video.play().catch(() => {});
      }, PREVIEW_DELAY);
    });
    item.addEventListener("pointerleave", () => stopPreview(item));
  }
  function thumbnailImage(src) {
    const image = element("img", "thumb-image");
    image.alt = "";
    image.draggable = false;
    image.src = src;
    return image;
  }
  // Older recordings have no preview yet, or a smaller one from an earlier version.
  // One at a time keeps a long list from reading many recordings at once;
  // a recording that cannot be read keeps its icon or its old preview.
  const thumbnailsTried = new Set();
  let thumbnailQueue = Promise.resolve();
  function fillThumbnails() {
    for (const recording of libraryRecordings) {
      if (!needsThumbnail(recording) || recording.status === "recording" || thumbnailsTried.has(recording.id)) continue;
      const { id } = recording;
      thumbnailsTried.add(id);
      // A refresh replaces the records while the queue waits, so each step
      // looks up the current one by ID and gives the result to that one.
      const current = () => libraryRecordings.find(item => item.id === id);
      thumbnailQueue = thumbnailQueue.then(async () => {
        const before = current();
        if (!before || !needsThumbnail(before)) return;
        const saved = await createRecordingThumbnail(before).catch(() => null);
        if (!saved) return;
        Object.assign(current() || {}, saved);
        const { thumbnail } = saved;
        const thumb = document.querySelector(`.recording-item[data-id="${CSS.escape(id)}"] .thumb`);
        const shown = thumb?.querySelector(".thumb-image");
        if (shown) shown.src = thumbnail;
        else thumb?.prepend(thumbnailImage(thumbnail));
        if (saved.durationMs) thumb?.append(element("span", "recording-duration", recordingDuration(saved.durationMs)));
      });
    }
  }
  function renderLibrary() {
    organizer?.update(libraryRecordings);
    const inPlace = organizer ? libraryRecordings.filter(organizer.visible) : libraryRecordings;
    const ofType = inPlace.filter(recording => libraryFilter === "all" || (libraryFilter === "image") === isImageRecording(recording));
    const shown = filter ? filter.apply(ofType) : ofType;
    const byDay = !filter || filter.byDate();
    const list = $("recordingsList");
    // Cards about to be replaced must not start a preview later.
    // Players about to be replaced give their video back.
    for (const old of list.querySelectorAll(".recording-item")) { stopPreview(old); closePlayer(old); }
    list.replaceChildren();
    list.classList.toggle("as-list", filter?.layout() === "list");
    let day = "";
    for (const recording of shown) {
      const label = byDay && recording.createdAt ? recordingDay(recording.createdAt) : "";
      if (label !== day) { day = label; list.append(element("h2", "recording-day", label)); }
      list.append(recordingItem(recording));
    }
    if (libraryRecordings.length && !shown.length) list.append(element("p", "empty", (!inPlace.length && organizer?.emptyText()) || "Keine passenden Aufnahmen."));
    for (const button of document.querySelectorAll("[data-filter]")) button.setAttribute("aria-pressed", String(button.dataset.filter === libraryFilter));
    $("libraryCount").textContent = String(libraryRecordings.length);
    $("libraryToolbar").hidden = !libraryRecordings.length;
    if (cleanup) $("cleanupButton").hidden = !libraryRecordings.length;
    $("libraryEmpty").hidden = Boolean(libraryRecordings.length);
    showIcons(list);
    organizer?.rendered(shown);
    cleanup?.sync();
    resize();
  }
  for (const button of document.querySelectorAll("[data-filter]")) button.onclick = () => { libraryFilter = button.dataset.filter; renderLibrary(); };
  async function renderLibraryStorage() {
    const estimate = await browserStorageEstimate();
    $("libraryStorage").hidden = !estimate;
    if (!estimate) return;
    $("libraryStorageText").textContent = size(estimate.usage);
    $("libraryStorageBar").style.width = `${Math.min(100, estimate.usage / estimate.quota * 100)}%`;
    $("libraryStorage").dataset.tone = browserStorageWarning(estimate) ? "warn" : "ok";
  }
  // Collections, selection and drag and drop exist only on the "Meine Aufnahmen" page.
  const organizer = cards && $("collectionsNav") ? createLibraryOrganizer({ $, api, action, message, element, icon, showIcons, translate: translateText, cloudProviders }) : null;
  const filter = organizer && $("queryBar") ? createLibraryFilter({ $, element, icon, showIcons, collections: organizer.collections, tags: organizer.tags, redraw: renderLibrary }) : null;
  const cleanup = organizer && $("cleanupButton") ? createCleanup({ api, action, message, element, icon, showIcons, size, translate: translateText, recordings: () => libraryRecordings, reload: () => load() }) : null;
  if (cleanup) $("cleanupButton").onclick = cleanup.open;
  let organizerReady;
  async function load() {
    await (organizerReady ||= Promise.all([organizer?.init({ load, redraw: renderLibrary }), filter?.init()]));
    const response = await api("GET_RECORDINGS");
    libraryRecordings = [...(response.recordings || [])].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    reconcileShareDialogs();
    renderLibrary();
    fillThumbnails();
    void renderLibraryStorage();
  }
  return { load, recordings: () => libraryRecordings };
}
