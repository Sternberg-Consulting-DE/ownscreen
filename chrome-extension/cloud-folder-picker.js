// Folder chooser for the online storage. Runs on extension pages and talks to
// the service worker, which owns the cloud tokens.
import { CLOUD_FOLDER as DEFAULT_CLOUD_FOLDER } from "./cloud-storage.js";

export const FOLDER_PICKER_PROVIDERS = ["onedrive", "gdrive"];

function stylesheet(doc) {
  if (doc.querySelector('link[data-cloud-folder-picker]')) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = "cloud-folder-picker.css";
  link.dataset.cloudFolderPicker = "";
  doc.head.append(link);
}

// Resolves with the updated provider status once a folder is chosen, or with
// null when the user closes the dialog.
export function chooseCloudFolder({ provider, name, api, doc = document }) {
  stylesheet(doc);
  const dialog = doc.createElement("dialog");
  dialog.className = "cloud-folder-picker";
  dialog.setAttribute("aria-labelledby", "cloudFolderTitle");
  dialog.innerHTML = `<form method="dialog">
    <h2 id="cloudFolderTitle"></h2>
    <p class="cloud-folder-hint">Hier speichert OwnScreen deine Videos. Du kannst den Ordner später jederzeit ändern.</p>
    <div class="cloud-folder-browser">
      <div class="cloud-folder-path"><button type="button" data-action="up" aria-label="Übergeordneter Ordner" title="Übergeordneter Ordner"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg></button><strong class="cloud-folder-current" translate="no"></strong></div>
      <ul class="cloud-folder-list" aria-label="Unterordner"></ul>
    </div>
    <button type="button" class="cloud-folder-suggest primary" data-action="suggest" hidden></button>
    <button type="button" class="cloud-folder-google" data-action="google" hidden>Anderen Ordner in Google Drive wählen…</button>
    <p class="cloud-folder-hint cloud-folder-google-how" hidden>Google lässt in seinem Fenster nur einen vorhandenen Ordner auswählen, keinen neuen anlegen. Wähle dort den Ordner, in dem der neue liegen soll. Im nächsten Schritt legst du ihn hier an.</p>
    <div class="cloud-folder-new cloud-folder-browser"><label><span>Neuer Ordner hier</span><input type="text" autocomplete="off" spellcheck="false" maxlength="200"></label><button type="button" data-action="create">Anlegen</button></div>
    <p class="cloud-folder-message" role="status" aria-live="polite"></p>
    <div class="cloud-folder-actions"><button type="submit" value="cancel">Abbrechen</button><button type="button" class="primary" data-action="choose">Diesen Ordner verwenden</button></div>
  </form>`;
  dialog.querySelector("h2").textContent = `Ordner in ${name} wählen`;
  const $ = selector => dialog.querySelector(selector);
  const input = $(".cloud-folder-new input");
  const trail = [];
  let open = null;
  let working = false;
  const say = (text = "", error = false) => { $(".cloud-folder-message").textContent = text; $(".cloud-folder-message").dataset.error = String(error); };
  function setWorking(value) {
    working = value;
    // Also the close button: a folder change in flight must finish first.
    for (const control of dialog.querySelectorAll("button, input")) control.disabled = value;
    if (!value) $('[data-action="up"]').disabled = trail.length < 2;
  }
  async function run(task) {
    if (working) return;
    setWorking(true);
    say();
    try { await task(); } catch (error) { say(error.message, true); } finally { setWorking(false); }
  }
  function render({ folder, folders }) {
    open = folder;
    $(".cloud-folder-current").textContent = folder.path;
    const list = $(".cloud-folder-list");
    list.replaceChildren(...folders.map(child => {
      const item = doc.createElement("li");
      const button = doc.createElement("button");
      button.type = "button";
      button.textContent = child.name;
      button.setAttribute("translate", "no");
      button.onclick = () => run(() => browse(child.id));
      item.append(button);
      return item;
    }));
    if (!folders.length) {
      const empty = doc.createElement("li");
      empty.className = "cloud-folder-empty";
      empty.textContent = "Keine Unterordner";
      list.append(empty);
    }
    // At the top level, suggest the usual folder until it exists.
    const suggest = $('[data-action="suggest"]');
    const existing = folders.find(child => child.name.toLowerCase() === DEFAULT_CLOUD_FOLDER.toLowerCase());
    suggest.hidden = trail.length !== 1;
    suggest.textContent = existing ? `„${existing.name}“ verwenden` : `Ordner „${DEFAULT_CLOUD_FOLDER}“ anlegen und verwenden`;
    suggest.onclick = () => run(async () => finish(existing ? existing.id : (await create(DEFAULT_CLOUD_FOLDER)).id));
    input.value = "";
  }
  async function browse(id, back = false) {
    const result = await api("CLOUD_FOLDERS", { provider, parentId: id });
    if (back) trail.pop(); else trail.push(id);
    render(result);
  }
  async function create(folderName) {
    return (await api("CLOUD_CREATE_FOLDER", { provider, parentId: open?.id, name: folderName })).folder;
  }
  let resolveChoice;
  const choice = new Promise(resolve => { resolveChoice = resolve; });
  function done(providers) {
    resolveChoice(providers);
    dialog.close();
  }
  async function finish(id) { done((await api("CLOUD_SET_FOLDER", { provider, folderId: id })).providers); }
  $('[data-action="up"]').onclick = () => run(() => browse(trail.at(-2), true));
  $('[data-action="choose"]').onclick = () => run(() => finish(open.id));
  $('[data-action="create"]').onclick = () => run(async () => {
    const folder = await create(input.value);
    // Google Drive cannot be browsed here, so the new folder is used right away.
    if (provider === "gdrive") await finish(folder.id); else await browse(folder.id);
  });
  input.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); $('[data-action="create"]').click(); }
  });
  // A folder picked in Google's picker is already saved, also when the dialog closes.
  let pickedProviders = null;
  dialog.addEventListener("cancel", event => { if (working) event.preventDefault(); });
  dialog.addEventListener("close", () => { resolveChoice(pickedProviders); dialog.remove(); });
  doc.body.append(dialog);
  dialog.showModal();
  // OneDrive is browsed here. Google Drive shows OwnScreen only the folders it
  // made, so any other folder comes from Google's own picker.
  const browsing = provider === "onedrive";
  for (const part of dialog.querySelectorAll(".cloud-folder-browser")) part.hidden = !browsing;
  $('[data-action="choose"]').hidden = !browsing;
  if (browsing) run(() => browse(undefined));
  else {
    const suggest = $('[data-action="suggest"]');
    suggest.hidden = false;
    suggest.textContent = `Ordner „${DEFAULT_CLOUD_FOLDER}“ in „Meine Ablage“ anlegen und verwenden`;
    suggest.onclick = () => run(async () => finish((await create(DEFAULT_CLOUD_FOLDER)).id));
    // Google's picker cannot create folders, so offer a new subfolder after the pick.
    $('[data-action="google"]').onclick = () => run(async () => {
      const { picked, providers } = await api("CLOUD_PICK_FOLDER", { provider });
      if (!picked) return;
      pickedProviders = providers;
      open = picked;
      suggest.hidden = true;
      $(".cloud-folder-browser").hidden = false;
      $(".cloud-folder-list").hidden = true;
      $('[data-action="up"]').hidden = true;
      $(".cloud-folder-current").textContent = picked.name;
      $(".cloud-folder-new").hidden = false;
      input.value = DEFAULT_CLOUD_FOLDER;
      $('[data-action="choose"]').hidden = false;
      // The pick is already saved, so there is nothing left to cancel.
      $("[value=cancel]").textContent = "Schließen";
    });
    run(async () => {
      const picker = Boolean((await api("CLOUD_STATUS")).providers[provider]?.folderPicker);
      $('[data-action="google"]').hidden = $(".cloud-folder-google-how").hidden = !picker;
    });
  }
  return choice;
}

// The folder line under a connected provider, with a button to change it.
export function renderCloudFolder(block, id, provider, onChange) {
  let line = block.querySelector(".cloud-folder");
  if (!line) {
    line = block.ownerDocument.createElement("div");
    line.className = "cloud-folder folder-actions";
    line.innerHTML = '<p class="folder-current"></p><button type="button" data-action="folder"></button>';
    line.querySelector("button").onclick = onChange;
    block.querySelector(".cloud-state").after(line);
  }
  line.hidden = !provider.connected || !FOLDER_PICKER_PROVIDERS.includes(id);
  const text = provider.folder ? `Speichert in: ${provider.folder.path}` : "Noch kein Ordner gewählt.";
  if (line.firstChild.textContent !== text) line.firstChild.textContent = text;
  line.querySelector("button").textContent = provider.folder ? "Ändern" : "Ordner wählen";
}
