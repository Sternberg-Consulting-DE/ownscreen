// The list of recordings kept in this browser, shared by the toolbar popup
// and the "Meine Aufnahmen" page. Both pages provide the same element IDs.
import { APP_ORIGIN } from "./app-config.js";
import { browserStorageEstimate, browserStorageWarning, isFinishedVideo } from "./capture-core.js";
import { confirmingClick } from "./confirm-button.js";
import { createRecordingThumbnail, isImageRecording } from "./recording-thumbnail.js";
import { createCloudShare } from "./cloud-share.js";

// Lucide SVG files are masks, so every icon takes the current text color.
export function showIcons(root = document) {
  for (const icon of root.querySelectorAll("[data-icon]"))
    icon.style.setProperty("--icon", `url("${chrome.runtime.getURL(`icons/${icon.dataset.icon}.svg`)}")`);
}
export function size(bytes) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes > 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function createRecordingLibrary({ $, api, action, message, resize = () => {}, onDeleted = () => {}, folderName = () => "", cloudProviders = () => [] }) {
  // Browser recordings: one row per recording, grouped by day, filtered by type.
  let libraryRecordings = [], libraryFilter = "all";
  // "Nur im Browser" is what Chrome loses when its data is cleared, so it gets the warning colour.
  // A cloud copy without a link is a private backup; only a share link makes it shared.
  const LOCATIONS = { local: ["hard-drive", "Nur im Browser"], folder: ["folder", "Im Ordner"], online: ["cloud", "Online gespeichert"], shared: ["share", "Geteilt"] };
  function recordingLocation(recording) {
    const copies = Object.values(recording.cloud || {});
    if (copies.some(item => item?.shareUrl)) return "shared";
    if (copies.some(item => item?.itemId)) return "online";
    return recording.folderSavedAt ? "folder" : "local";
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
    return item;
  }
  // Uploads and links made in the open cloud panel update this row at once:
  // the stored record gets the same receipt the worker saved.
  function cloudShareApi(recording, item) {
    return async (type, values = {}) => {
      const result = await api(type, values);
      const receipt = type === "UPLOAD_TO_CLOUD" && result.item ? result.item
        : type === "CREATE_CLOUD_LINK" && result.url ? { ...result.item, shareUrl: result.url, scope: values.scope, openScope: values.scope, expiresAt: values.expiresAt || null }
        : type === "CLOUD_INVITE" && result.url ? { ...result.item, shareUrl: result.url, scope: "people" } : null;
      // Unsent means unchanged: the service worker keeps the earlier download block.
      if (receipt && "blockDownload" in values) receipt.blockDownload = values.blockDownload;
      if (receipt) {
        recording.cloud = { ...recording.cloud, [values.provider]: { ...recording.cloud?.[values.provider], ...receipt } };
        const row = item.querySelector(".recording-row");
        row.replaceWith(recordingRow(recording, item));
        showIcons(item);
      }
      return result;
    };
  }
  function recordingRow(recording, item) {
    const image = isImageRecording(recording), location = recordingLocation(recording);
    const row = element("div", "recording-row");
    const open = element("button", "recording-open");
    open.type = "button";
    open.onclick = () => action(() => api("OPEN_EDITOR", { id: recording.id }));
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
    const [pillIcon, pillLabel] = LOCATIONS[location];
    const pill = element("span", "location-pill");
    pill.dataset.location = location;
    pill.append(icon(pillIcon, "i12"), element("span", "", pillLabel));
    meta.append(pill);
    const text = element("span", "recording-text");
    text.append(title, meta);
    open.append(thumb, text);
    const actions = element("div", "recording-actions");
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
      share.setAttribute("aria-expanded", String(Boolean(item.querySelector(".cloud-share"))));
      share.onclick = () => {
        const panel = item.querySelector(".cloud-share");
        if (panel) panel.remove();
        else item.append(createCloudShare({ recording, api: cloudShareApi(recording, item), providers }));
        share.setAttribute("aria-expanded", String(!panel));
        resize();
      };
      actions.append(share);
    }
    if (APP_ORIGIN) actions.append(iconButton("cloud", "Online speichern & teilen", () => api("OPEN_RECORDER", { id: recording.id })));
    // The label shows only while the button asks for confirmation; the icon is CSS.
    const remove = element("button", "ib row-action row-delete", "Aufnahme löschen");
    remove.type = "button";
    remove.onclick = confirmingClick(remove, () => action(async () => {
      await api("DELETE_RECORDING", { id: recording.id });
      await load();
      void onDeleted();
      message("Aufnahme gelöscht.");
    }));
    actions.append(remove);
    row.append(open);
    if (isFinishedVideo(recording)) row.append(playButton(recording, item));
    row.append(actions);
    return row;
  }
  // The play button lies over the preview, so the rest of the row still opens the editor.
  function closePlayer(item) {
    const player = item.querySelector(".recording-player");
    if (!player) return false;
    player.querySelector("video")?.pause();
    player.remove();
    const button = item.querySelector(".thumb-play");
    if (button) showPlayButton(button, false);
    return true;
  }
  function showPlayButton(button, open) {
    const label = open ? "Video schließen" : "Video abspielen";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-expanded", String(open));
    button.replaceChildren(icon(open ? "x" : "play-filled", "i18"));
    showIcons(button);
  }
  function playButton(recording, item) {
    const button = element("button", "thumb-play");
    button.type = "button";
    showPlayButton(button, false);
    button.onclick = () => action(async () => {
      if (closePlayer(item)) return resize();
      for (const other of document.querySelectorAll(".recording-item")) closePlayer(other);
      const { objectUrl } = await api("GET_RECORDING", { id: recording.id });
      const player = element("div", "recording-player");
      const video = element("video");
      Object.assign(video, { controls: true, playsInline: true, src: objectUrl });
      video.onloadedmetadata = resize;
      player.append(video);
      item.append(player);
      showPlayButton(button, true);
      resize();
      await video.play().catch(() => {});
    });
    return button;
  }
  function thumbnailImage(src) {
    const image = element("img", "thumb-image");
    image.alt = "";
    image.src = src;
    return image;
  }
  // Older recordings have no preview yet. One at a time keeps a long list from
  // reading many recordings at once; a recording that cannot be read keeps its icon.
  const thumbnailsTried = new Set();
  let thumbnailQueue = Promise.resolve();
  function fillThumbnails() {
    for (const recording of libraryRecordings) {
      if (recording.thumbnail || recording.status === "recording" || thumbnailsTried.has(recording.id)) continue;
      thumbnailsTried.add(recording.id);
      thumbnailQueue = thumbnailQueue.then(async () => {
        if (!libraryRecordings.includes(recording)) return;
        recording.thumbnail = await createRecordingThumbnail(recording).catch(() => "");
        const thumb = recording.thumbnail && document.querySelector(`.recording-item[data-id="${CSS.escape(recording.id)}"] .thumb`);
        if (thumb && !thumb.querySelector(".thumb-image")) thumb.prepend(thumbnailImage(recording.thumbnail));
      });
    }
  }
  function renderLibrary() {
    const shown = libraryRecordings.filter(recording => libraryFilter === "all" || (libraryFilter === "image") === isImageRecording(recording));
    const list = $("recordingsList");
    list.replaceChildren();
    let day = "";
    for (const recording of shown) {
      const label = recording.createdAt ? recordingDay(recording.createdAt) : "";
      if (label !== day) { day = label; list.append(element("h2", "recording-day", label)); }
      list.append(recordingItem(recording));
    }
    if (libraryRecordings.length && !shown.length) list.append(element("p", "empty", "Keine passenden Aufnahmen."));
    for (const button of document.querySelectorAll("[data-filter]")) button.setAttribute("aria-pressed", String(button.dataset.filter === libraryFilter));
    $("libraryCount").textContent = String(libraryRecordings.length);
    $("libraryToolbar").hidden = !libraryRecordings.length;
    $("libraryEmpty").hidden = Boolean(libraryRecordings.length);
    showIcons(list);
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
  async function load() {
    const response = await api("GET_RECORDINGS");
    libraryRecordings = [...(response.recordings || [])].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    renderLibrary();
    fillThumbnails();
    void renderLibraryStorage();
  }
  return { load, recordings: () => libraryRecordings };
}
