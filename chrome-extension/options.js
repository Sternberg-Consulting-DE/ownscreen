import { defaultPreferences, normalizePreferences, safeDownloadDirectory, updateCapturePreferences, updatePreferences } from "./preferences.js";
import { clearRecordingFolder, getRecordingFolder, pickRecordingFolder } from "./recording-folder.js";
import { ECHO_CANCELLATION_KEY, RECORDING_RETENTION_KEY, echoCancellationEnabled, browserStorageEstimate, browserStorageWarning, normalizeRecordingRetention, screenshotSaveDestination, hideMissingFeatures } from "./capture-core.js";
import { initializeTheme, setTheme } from "./theme.js";
import { openAssistant } from "./assist-panel.js";
import { AI_PROVIDERS, aiEndpoint, aiModel, usesHelper } from "./ai-providers.js";
import { HELPER_GUIDE, helperInstallCommand, helperRequest, helperSetupPrompt, requestHelperPermission } from "./ai-helper.js";
import { loadAISettings, normalizeAISettings, saveAISettings } from "./ai-settings.js";
import { enableLanguagePicker, translateText } from "./i18n.js";
import { CLOUD_PROVIDERS, requestCloudPermissions } from "./cloud-storage.js";
import { wireFeedbackLinks } from "./feedback.js";
import { cloudErrorText } from "./cloud-share.js";
import { chooseCloudFolder, FOLDER_PICKER_PROVIDERS, renderCloudFolder } from "./cloud-folder-picker.js";
import { CONTACTS_KEY, deleteContact, loadContacts, renameContact } from "./share-contacts.js";

const $ = id => document.getElementById(id);
const form = $("preferencesForm");
wireFeedbackLinks();
hideMissingFeatures();
$("assistantButton").onclick = () => openAssistant();
enableLanguagePicker($("uiLanguage")).catch(() => {});
let busy = false;
let recordingFolder;
const themeReady = initializeTheme({ onChange: ({ preference }) => { $("theme").value = preference; } }).catch(() => null);

function status(text = "", error = false) {
  $("saveStatus").textContent = text;
  $("saveStatus").dataset.error = String(error);
}
function formatStorageBytes(bytes) {
  const gb = bytes >= 1e9;
  const format = new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 1 });
  return `${format.format(bytes / (gb ? 1e9 : 1e6))} ${gb ? "GB" : "MB"}`;
}
async function refreshStorageUsage() {
  const estimate = await browserStorageEstimate();
  const meter = $("browserStorageMeter");
  meter.hidden = !estimate;
  if (estimate) meter.value = 100 * estimate.usage / estimate.quota;
  $("browserStorageUsage").textContent = estimate
    ? `Ca. ${formatStorageBytes(estimate.usage)} von ${formatStorageBytes(estimate.quota)} belegt`
    : "Chrome hat keinen Speicherstand gemeldet.";
  const warning = browserStorageWarning(estimate);
  $("browserStorageWarning").textContent = warning;
  $("browserStorageWarning").hidden = !warning;
}
window.addEventListener("focus", refreshStorageUsage);
chrome.runtime?.onMessage?.addListener((message, sender) => {
  if (message.type === "RECORDINGS_REMOVED" && sender.id === chrome.runtime.id) void refreshStorageUsage();
});
function fill(preferences, capture = {}) {
  for (const key of Object.keys(defaultPreferences)) {
    const input = $(key);
    if (input.type === "checkbox") input.checked = preferences[key];
    else input.value = String(preferences[key]);
  }
  $("countdown").value = String([0, 3, 5, 10].includes(Number(capture.countdown)) ? Number(capture.countdown) : 3);
  const seconds = Number(capture.autoStopSeconds);
  $("autoStopMinutes").value = Number.isFinite(seconds) && seconds > 0 ? String(Number((Math.min(21600, seconds) / 60).toFixed(2))) : "0";
  $("microphoneReminder").checked = capture.microphoneReminder !== false;
  $("sourceAudioWarning").checked = capture.sourceAudioWarning !== false;
}
// AI setup: edits for every provider stay in this draft until Speichern.
let aiDraft = normalizeAISettings();
for (const [id, provider] of Object.entries(AI_PROVIDERS)) $("aiProvider").append(new Option(provider.label, id));
function aiStatus(text = "", error = false) {
  $("aiStatus").textContent = text;
  $("aiStatus").dataset.error = String(error);
}
function keepAIInput() {
  const id = aiDraft.provider;
  aiDraft = { ...aiDraft, models: { ...aiDraft.models, [id]: $("aiModel").value.trim() }, baseUrl: $("aiBaseUrl").value.trim() };
  if (id !== "ollama" && !usesHelper(id)) aiDraft.keys = { ...aiDraft.keys, [id]: $("aiKey").value.trim() };
}
// The helper's answer to "status", or the error code why it did not answer.
let helper = null;
const CLI_NAMES = { claude: ["Claude Code", "claude"] };
function showHelper() {
  const route = AI_PROVIDERS[aiDraft.provider].helper;
  $("aiHelperPanel").hidden = !route;
  if (!route) return;
  const ready = helper && !helper.error, chatgpt = ready && route === "chatgpt" ? helper.chatgpt : null;
  const cli = ready && route !== "chatgpt" ? helper[route] : null;
  $("aiHelperConnect").hidden = helper?.error !== "permission";
  $("aiHelperInstall").hidden = helper?.error !== "missing";
  $("aiHelperInstall").open = helper?.error === "missing";
  $("aiHelperCheck").hidden = !helper || helper.error === "permission" || helper.pending;
  // Until the plan works, offer a prompt that lets the user's own AI assistant guide the setup.
  // Not while the next step is just "Allow helper".
  $("aiHelperPromptRow").hidden = !helper || helper.pending || helper.error === "permission" || Boolean(chatgpt || cli?.found);
  $("aiChatGPTSignIn").hidden = !chatgpt || chatgpt.signedIn;
  $("aiChatGPTSignOut").hidden = !chatgpt?.signedIn;
  $("aiPlanUsage").hidden = !chatgpt?.signedIn;
  $("aiModelList").replaceChildren(...(chatgpt?.models || []).map(model => new Option(model)));
  const [name, command] = CLI_NAMES[route] || [];
  $("aiHelperState").textContent = !helper ? ""
    : helper.pending ? "Helfer wird geprüft…"
    : helper.error === "permission" ? "Erlaube OwnScreen, den Helfer auf diesem Computer zu verwenden."
    : helper.error === "missing" ? "Der OwnScreen-Helfer ist auf diesem Computer noch nicht installiert."
    : helper.error ? "Der Helfer hat nicht geantwortet. Prüfe die Installation und versuche es erneut."
    : chatgpt ? (chatgpt.signedIn ? "Mit deinem ChatGPT-Abo angemeldet." : "Melde dich mit deinem ChatGPT-Konto an (Plus oder Pro).")
    : cli?.found ? `${name} ${cli.version} gefunden. Falls nötig, melde dich einmal im Terminal mit „${command}“ an.`
    : `${name} wurde nicht gefunden. Installiere es und melde dich im Terminal mit „${command}“ an.`;
}
async function refreshHelper() {
  helper = { pending: true };
  showHelper();
  try { helper = await helperRequest({ type: "status" }); }
  catch (error) { helper = { error: error.code || "failed" }; }
  showHelper();
}
$("aiHelperGuide").href = HELPER_GUIDE;
const helperOs = (globalThis.chrome?.runtime?.getPlatformInfo?.() || Promise.reject()).then(info => info.os, () => null)
  .then(os => os || (/Win/.test(navigator.platform) ? "win" : /Mac/.test(navigator.platform) ? "mac" : "linux"));
helperOs.then(os => { $("aiHelperCommand").textContent = helperInstallCommand(os); });
const browserName = () => /Firefox\//.test(navigator.userAgent) ? "Firefox" : /Edg\//.test(navigator.userAgent) ? "Microsoft Edge"
  : navigator.brave ? "Brave" : "Chrome";
async function copyForUser(text, done) {
  try { await navigator.clipboard.writeText(text); aiStatus(done); }
  catch { aiStatus("Kopieren hat nicht geklappt. Markiere den Text und kopiere ihn selbst.", true); }
}
$("aiHelperCopyCommand").addEventListener("click", () => copyForUser($("aiHelperCommand").textContent, "Befehl kopiert."));
$("aiHelperCopyPrompt").addEventListener("click", async () => {
  const labels = { section: translateText("KI-Assistent"), check: translateText("Erneut prüfen"), signIn: translateText("Mit ChatGPT anmelden") };
  const prompt = helperSetupPrompt({ route: AI_PROVIDERS[aiDraft.provider].helper, os: await helperOs, browser: browserName(), language: document.documentElement.lang, labels });
  await copyForUser(prompt, "Anleitung kopiert. Füge sie in ChatGPT, Claude oder Gemini ein.");
});
$("aiHelperConnect").addEventListener("click", async () => {
  if (await requestHelperPermission().catch(() => false)) await refreshHelper();
});
$("aiHelperCheck").addEventListener("click", refreshHelper);
$("aiChatGPTSignIn").addEventListener("click", async () => {
  aiStatus("Melde dich im geöffneten Browser-Tab bei ChatGPT an.");
  try { await helperRequest({ type: "chatgpt.signIn" }); aiStatus(); }
  catch (error) { aiStatus(error.code === "signin_cancelled" ? "Die Anmeldung wurde abgebrochen."
    : error.code === "not_eligible" ? "Dieses ChatGPT-Konto kann sein Abo nicht mit Apps teilen." : "Die Anmeldung bei ChatGPT hat nicht geklappt.", true); }
  await refreshHelper();
});
$("aiChatGPTSignOut").addEventListener("click", async () => {
  try { await helperRequest({ type: "chatgpt.signOut" }); aiStatus("Bei ChatGPT abgemeldet."); }
  catch { aiStatus("Die Abmeldung hat nicht geklappt.", true); }
  await refreshHelper();
});
function showAIProvider(id = aiDraft.provider) {
  const provider = AI_PROVIDERS[id], local = id === "ollama", viaHelper = usesHelper(id);
  aiDraft = { ...aiDraft, provider: id };
  $("aiProvider").value = id;
  $("aiModel").placeholder = provider.model;
  $("aiModel").value = aiDraft.models[id] || "";
  $("aiKey").value = aiDraft.keys[id] || "";
  $("aiBaseUrl").value = aiDraft.baseUrl;
  $("aiKeyField").hidden = local || viaHelper;
  $("aiBaseUrlField").hidden = !local;
  $("aiBaseUrl").disabled = !local; // a hidden, invalid address must not block saving
  $("aiKeyHint").querySelector("a").href = provider.keyUrl || "";
  $("aiRemoveKey").hidden = local || viaHelper || !$("aiKey").value;
  if (viaHelper && !helper) void refreshHelper();
  else showHelper();
  for (const input of [$("aiModel"), $("aiBaseUrl")]) input.setCustomValidity("");
}
function validateAI() {
  const id = $("aiProvider").value, model = $("aiModel").value.trim();
  $("aiModel").setCustomValidity(model && !aiModel(id, model) ? "Gib einen gültigen Modellnamen für diesen Anbieter an." : "");
  let address = "";
  if (id === "ollama") {
    try { aiEndpoint("ollama", $("aiBaseUrl").value.trim()); }
    catch { address = "Nutze eine Ollama-Adresse auf diesem Computer, zum Beispiel http://127.0.0.1:11434."; }
  }
  $("aiBaseUrl").setCustomValidity(address);
}
$("aiProvider").addEventListener("change", () => {
  const next = $("aiProvider").value;
  $("aiProvider").value = aiDraft.provider;
  keepAIInput();
  showAIProvider(next);
});
$("aiKey").addEventListener("input", () => { $("aiRemoveKey").hidden = !$("aiKey").value; });
// Removing a key saves at once, without saving other changes on the page.
$("aiRemoveKey").addEventListener("click", async () => {
  const id = aiDraft.provider;
  try {
    const saved = await loadAISettings();
    delete saved.keys[id];
    await saveAISettings(saved);
    aiDraft = { ...aiDraft, keys: { ...aiDraft.keys, [id]: "" } };
    showAIProvider(id);
    aiStatus("Schlüssel entfernt.");
  } catch (error) { aiStatus(error.message || "Der Schlüssel konnte nicht entfernt werden.", true); }
});
showAIProvider();
function readPreferences() {
  return normalizePreferences(Object.fromEntries(Object.keys(defaultPreferences).map(key => {
    const input = $(key);
    return [key, input.type === "checkbox" ? input.checked : input.value];
  })));
}
async function api(type, values = {}) {
  const result = await chrome.runtime.sendMessage({ target: "background", type, ...values });
  if (!result?.ok) throw new Error(result?.error || "Die Funktion konnte nicht geöffnet werden.");
  return result;
}
function setBusy(value) {
  busy = value;
  for (const control of form.querySelectorAll("button, input, select")) {
    control.disabled = value || (control.dataset.action === "connect" && control.closest(".cloud-provider")?.dataset.connection === "unconfigured");
  }
  $("saveButton").textContent = value ? "Speichern…" : "Speichern";
}
function showFolder(folder) {
  recordingFolder = folder;
  const name = folder?.name;
  $("recordingFolderName").textContent = name || "Kein Ordner ausgewählt.";
  $("recordingFolderLabel").hidden = !name;
  $("chooseRecordingFolder").textContent = name ? "Ordner ändern" : "Ordner auswählen";
  $("removeRecordingFolder").hidden = !name;
  $("grantRecordingFolder").hidden = true;
}
function folderStatus(text = "", error = false) {
  $("recordingFolderStatus").textContent = text;
  $("recordingFolderStatus").dataset.error = String(error);
}
async function setFolderDestination(selected) {
  const { captureSettings = {} } = await chrome.storage.local.get("captureSettings");
  const wasSelected = captureSettings.saveDestination === "folder";
  if (wasSelected === selected) return;
  const settings = { ...captureSettings, saveDestination: selected ? "folder" : "local" };
  if (selected && !settings.screenshotDestination)
    settings.screenshotDestination = screenshotSaveDestination(captureSettings);
  await chrome.storage.local.set({ captureSettings: settings });
}
async function removeFolder() {
  await setFolderDestination(false);
  await clearRecordingFolder();
  showFolder(null);
}
$("grantRecordingFolder").addEventListener("click", async () => {
  if (busy || !recordingFolder) return;
  setBusy(true);
  let granted = false;
  try {
    // Ask directly from the click, while Chrome still sees a user gesture.
    granted = await recordingFolder.requestPermission?.({ mode: "readwrite" }) === "granted";
  } catch { /* An expired handle can still be replaced through the chooser. */ }
  $("grantRecordingFolder").hidden = granted;
  folderStatus(granted ? "Schreibzugriff erlaubt."
    : "Chrome hat den Schreibzugriff nicht erteilt. Wähle den Ordner über „Ordner ändern“ erneut aus.", !granted);
  setBusy(false);
});
$("chooseRecordingFolder").addEventListener("click", async () => {
  if (busy) return;
  setBusy(true);
  folderStatus();
  let name;
  try {
    name = await pickRecordingFolder();
    if (!name) return;
    showFolder(await getRecordingFolder());
    await setFolderDestination(true);
    folderStatus("Neue Videos werden in diesem Ordner gespeichert.");
  } catch (error) {
    if (error.name !== "AbortError") folderStatus(name
      ? "Der Ordner wurde ausgewählt. Der Speicherort für neue Videos konnte nicht aktiviert werden."
      : error.message || "Der Ordner konnte nicht ausgewählt werden.", true);
  } finally { setBusy(false); }
});
$("removeRecordingFolder").addEventListener("click", async () => {
  if (busy) return;
  setBusy(true);
  try {
    await removeFolder();
    folderStatus("Ordnerauswahl aufgehoben.");
  } catch (error) { folderStatus(error.message || "Die Ordnerauswahl konnte nicht aufgehoben werden.", true); }
  finally { setBusy(false); }
});
async function save(preferences, capture, resetFolder = false, ai = null) {
  if (busy) return;
  setBusy(true);
  try {
    const normalized = await updatePreferences(chrome.storage.local, preferences);
    const recording = await updateCapturePreferences(chrome.storage.local, capture);
    fill(normalized, recording);
    if (resetFolder) {
      await removeFolder();
      folderStatus();
      await chrome.storage.local.set({ [ECHO_CANCELLATION_KEY]: true });
      $("echoCancellation").checked = true;
    }
    const retention = normalizeRecordingRetention(resetFolder ? undefined : $(RECORDING_RETENTION_KEY).value);
    await chrome.storage.local.set({ [RECORDING_RETENTION_KEY]: retention });
    $(RECORDING_RETENTION_KEY).value = String(retention);
    if (ai) {
      aiDraft = await saveAISettings(ai);
      showAIProvider();
      aiStatus();
    }
    void refreshStorageUsage();
    status("Gespeichert.");
  } catch (error) { status(error.message || "Die Einstellungen konnten nicht gespeichert werden.", true); }
  finally { setBusy(false); }
}
form.addEventListener("submit", event => {
  event.preventDefault();
  const directory = $("downloadDirectory").value.trim();
  $("downloadDirectory").setCustomValidity(directory && !safeDownloadDirectory(directory)
    ? "Gib einen Unterordner ohne Laufwerk, führenden Schrägstrich oder .. an." : "");
  validateAI();
  if (!form.reportValidity()) return;
  keepAIInput();
  save(readPreferences(), {
    countdown: Number($("countdown").value),
    autoStopSeconds: Number($("autoStopMinutes").value) * 60,
    microphoneReminder: $("microphoneReminder").checked,
  }, false, aiDraft);
});
form.addEventListener("input", () => {
  for (const input of [$("downloadDirectory"), $("aiModel"), $("aiBaseUrl")]) input.setCustomValidity("");
  status("Noch nicht gespeichert.");
});
$("theme").addEventListener("change", () => setTheme($("theme").value)
  .then(() => status("Darstellung gespeichert."))
  .catch(error => status(error.message || "Die Darstellung konnte nicht gespeichert werden.", true)));
// Meeting detection is saved at once and on unless the user switched it off;
// the meeting sites are covered by the recorder's access to web pages.
chrome.storage.local.get("meetingDetection").then(saved => { $("meetingDetection").checked = saved.meetingDetection !== false; });
$("meetingDetection").addEventListener("change", async event => {
  event.stopPropagation();
  const box = $("meetingDetection");
  try {
    await chrome.storage.local.set({ meetingDetection: box.checked });
    await api("UPDATE_MEETING_DETECTION");
    status(box.checked ? "Besprechungen werden erkannt. Lade bereits geöffnete Besprechungsseiten neu." : "Besprechungen werden nicht mehr erkannt.");
  } catch (error) { box.checked = !box.checked; status(error.message, true); }
});
// Saved at once and outside the form, so a form save never carries an old value.
$("sourceAudioWarning").addEventListener("input", event => event.stopPropagation());
$("sourceAudioWarning").addEventListener("change", async event => {
  event.stopPropagation();
  const box = $("sourceAudioWarning");
  try {
    const stored = await chrome.storage.local.get("captureSettings");
    // Saved quietly: the page status keeps telling about other unsaved changes.
    await chrome.storage.local.set({ captureSettings: { ...stored.captureSettings, sourceAudioWarning: box.checked } });
  } catch (error) { box.checked = !box.checked; status(error.message, true); }
});
// "Nicht mehr anzeigen" in the warning window saves while this page is open;
// show it here so a later save does not switch the warning back on.
chrome.storage.onChanged?.addListener((changes, area) => {
  const settings = area === "local" ? changes.captureSettings?.newValue : null;
  if (settings && typeof settings.sourceAudioWarning === "boolean") $("sourceAudioWarning").checked = settings.sourceAudioWarning;
});
// Echo removal is saved at once and quietly, like the missing-sound warning,
// so the page status keeps telling about other unsaved changes.
chrome.storage.local.get(ECHO_CANCELLATION_KEY).then(saved => { $("echoCancellation").checked = echoCancellationEnabled(saved); })
  .catch(error => status(error.message, true));
$("echoCancellation").addEventListener("input", event => event.stopPropagation());
$("echoCancellation").addEventListener("change", async event => {
  event.stopPropagation();
  const box = $("echoCancellation");
  try { await chrome.storage.local.set({ [ECHO_CANCELLATION_KEY]: box.checked }); }
  catch (error) { box.checked = !box.checked; status(error.message, true); }
});
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local" && Object.hasOwn(changes, ECHO_CANCELLATION_KEY))
    $("echoCancellation").checked = echoCancellationEnabled({ [ECHO_CANCELLATION_KEY]: changes[ECHO_CANCELLATION_KEY].newValue });
});
$("resetButton").addEventListener("click", () => save(defaultPreferences, { countdown: 3, autoStopSeconds: 0, microphoneReminder: true, sourceAudioWarning: true }, true));
$("shortcutsButton").addEventListener("click", () => api("OPEN_SHORTCUTS").catch(error => status(error.message, true)));
$("libraryButton").addEventListener("click", () => api("OPEN_LIBRARY").catch(error => status(error.message, true)));

const ACCOUNT_PERMISSIONS = {
  gdrive: { name: "Google", links: [{ href: "https://myaccount.google.com/permissions", text: "Kontoberechtigungen öffnen" }] },
  // Personal accounts and work or school accounts manage app consent on different pages.
  onedrive: { name: "Microsoft", links: [
    { href: "https://account.live.com/consent/Manage", text: "Privates Konto" },
    { href: "https://myapps.microsoft.com", text: "Arbeits- oder Schulkonto" },
  ] },
};
const cloudBlocks = new Map();
let cloudAction = 0;
let cloudBusy = false;
let cloudStatusPending = false;

function cloudBlock(id, provider) {
  const block = document.createElement("section");
  block.className = "recording-folder wide cloud-provider";
  block.innerHTML = `<h3></h3><p class="cloud-state"></p><div class="folder-actions"><button type="button" data-action="connect"></button><button type="button" data-action="disconnect" hidden>Trennen</button></div>
    <p class="cloud-message" role="status" aria-live="polite"></p>`;
  block.querySelector("h3").textContent = provider.name;
  block.querySelector('[data-action="connect"]').textContent = `Mit ${provider.name} verbinden`;
  const say = (text = "", error = false, links = []) => {
    const node = block.querySelector(".cloud-message"); node.textContent = text; node.dataset.error = String(error);
    links.forEach(({ href, text }, index) => node.append(index ? " · " : " ", Object.assign(document.createElement("a"), { href, target: "_blank", rel: "noopener", textContent: text })));
  };
  const run = task => async () => {
    if (cloudBusy || busy) return;
    cloudBusy = true;
    cloudAction++;
    say();
    try { say(...(await task() || [])); }
    catch (error) { say(error.message, true); }
    finally { cloudBusy = false; }
  };
  block.querySelector('[data-action="connect"]').onclick = run(async () => {
    try {
      await requestCloudPermissions(id);
      say(`Anmeldung bei ${provider.name}…`);
      renderCloud((await api("CLOUD_CONNECT", { provider: id })).providers);
    } catch (error) { throw new Error(cloudErrorText(error, provider.name)); }
    say();
    if (FOLDER_PICKER_PROVIDERS.includes(id)) await chooseFolder();
  });
  const chooseFolder = async () => {
    const providers = await chooseCloudFolder({ provider: id, name: provider.name, api });
    if (providers) renderCloud(providers);
  };
  block.chooseFolder = run(chooseFolder);
  block.querySelector('[data-action="disconnect"]').onclick = run(async () => {
    const { revoked, providers } = await api("CLOUD_DISCONNECT", { provider: id });
    renderCloud(providers);
    // Microsoft has no per-app revocation, and Google's can fail offline: point to the account page instead.
    const account = ACCOUNT_PERMISSIONS[id];
    if (revoked) return [`Getrennt. Der Zugriff wurde auch in deinem ${account.name}-Konto entfernt.`];
    return [`Getrennt. Den Zugriff kannst du zusätzlich in deinem ${account.name}-Konto entfernen.`, false, account.links];
  });
  return block;
}
function renderCloud(providers) {
  for (const id of Object.keys(CLOUD_PROVIDERS)) {
    const provider = providers[id];
    if (!cloudBlocks.has(id)) {
      const block = cloudBlock(id, provider);
      cloudBlocks.set(id, block);
      $("cloudProviders").append(block);
    }
    const block = cloudBlocks.get(id);
    const connection = !provider.configured ? "unconfigured" : provider.connected ? "connected" : provider.reconnectRequired ? "expired" : "disconnected";
    if (block.dataset.connection !== connection) {
      block.dataset.connection = connection;
      block.querySelector(".cloud-state").textContent = {
        unconfigured: "Noch nicht eingerichtet. Diese Version enthält keine App-ID für diesen Dienst.",
        connected: "Verbunden.",
        expired: "Anmeldung konnte nicht erneuert werden. Verbinde dein Konto erneut.",
        disconnected: "Nicht verbunden.",
      }[connection];
    }
    block.querySelector('[data-action="connect"]').disabled = busy || !provider.configured;
    block.querySelector('[data-action="connect"]').hidden = provider.connected;
    block.querySelector('[data-action="disconnect"]').hidden = !(provider.connected || provider.reconnectRequired);
    renderCloudFolder(block, id, provider, block.chooseFolder);
  }
}
async function refreshCloud(showError = false) {
  if (cloudBusy || cloudStatusPending || (document.hidden && !showError)) return;
  cloudStatusPending = true;
  const revision = cloudAction;
  try {
    const { providers } = await api("CLOUD_STATUS");
    if (revision === cloudAction) renderCloud(providers);
  } catch (error) {
    if (showError) status(error.message, true);
  } finally { cloudStatusPending = false; }
}
// Saved share contacts: renamed on Enter or when leaving the field, deleted at once.
async function renderContacts() {
  const contacts = await loadContacts(chrome.storage.local).catch(() => []);
  $("shareContactsEmpty").hidden = contacts.length > 0;
  $("shareContactList").replaceChildren(...contacts.map(({ name: savedName, email }) => {
    let name = savedName;
    const row = document.createElement("li");
    row.className = "share-contact";
    const input = document.createElement("input");
    Object.assign(input, { type: "text", value: name, placeholder: "Name", maxLength: 120, autocomplete: "off" });
    input.setAttribute("aria-label", `Name für ${email}`);
    const rename = async () => {
      if (input.value.trim() === name) return;
      try { await renameContact(chrome.storage.local, email, input.value); name = input.value.trim(); status("Kontakt gespeichert."); }
      catch { status("Der Kontakt konnte nicht gespeichert werden.", true); }
    };
    input.onchange = rename;
    input.onkeydown = event => { if (event.key === "Enter") { event.preventDefault(); void rename(); } };
    const address = document.createElement("span");
    address.className = "share-contact-email";
    address.textContent = email;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Löschen";
    remove.setAttribute("aria-label", `${name || email} löschen`);
    remove.onclick = async () => {
      try { await deleteContact(chrome.storage.local, email); await renderContacts(); status("Kontakt gelöscht."); }
      catch { status("Der Kontakt konnte nicht gelöscht werden.", true); }
    };
    row.append(input, address, remove);
    return row;
  }));
}
void renderContacts();
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes[CONTACTS_KEY] && !$("shareContactList").contains(document.activeElement)) void renderContacts();
});

setBusy(true);
try {
  await themeReady;
  const values = await chrome.storage.local.get(["recorderPreferences", "captureSettings", RECORDING_RETENTION_KEY]);
  fill(normalizePreferences(values.recorderPreferences), values.captureSettings);
  $(RECORDING_RETENTION_KEY).value = String(normalizeRecordingRetention(values[RECORDING_RETENTION_KEY]));
  aiDraft = await loadAISettings();
  showAIProvider();
  void refreshStorageUsage();
  try {
    showFolder(await getRecordingFolder());
    if (recordingFolder) {
      let permission;
      try { permission = await recordingFolder.queryPermission?.({ mode: "readwrite" }); }
      catch { /* The saved handle may need to be authorized or selected again. */ }
      $("grantRecordingFolder").hidden = permission === "granted";
    }
  }
  catch { folderStatus("Der gespeicherte Aufnahmeordner konnte nicht geladen werden.", true); }
} catch (error) { status(error.message || "Die Einstellungen konnten nicht geladen werden.", true); }
finally { setBusy(false); }
// The menu's Folder tile opens options.html#recordingFolder: point at the chooser.
function revealFolderChooser() {
  if (location.hash !== "#recordingFolder") return;
  const section = $("recordingFolder");
  section.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  section.classList.remove("highlight");
  void section.offsetWidth;
  section.classList.add("highlight");
  clearTimeout(revealFolderChooser.timer);
  revealFolderChooser.timer = setTimeout(() => section.classList.remove("highlight"), 5000);
  $("chooseRecordingFolder").focus({ preventScroll: true });
}
window.addEventListener("hashchange", revealFolderChooser);
revealFolderChooser();
// After setBusy(false), so unconfigured providers stay disabled.
// The menu opens #cloudFolder-<provider> when a connected drive has no folder yet.
const requestedCloudFolder = /^#cloudFolder-(\w+)$/.exec(location.hash)?.[1];
refreshCloud(true).then(() => {
  const block = cloudBlocks.get(requestedCloudFolder);
  if (block?.dataset.connection === "connected") block.chooseFolder();
});
document.addEventListener("visibilitychange", () => refreshCloud());
setInterval(refreshCloud, 60_000);
