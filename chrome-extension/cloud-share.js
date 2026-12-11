// Save a recording to the user's own OneDrive or Google Drive and create a
// share link. Used by the editor and by the recordings list in the menu.
import { CLOUD_PROVIDERS, INVITE_MESSAGE_MAX, configuredCloudProviderIds, requestCloudPermissions } from "./cloud-storage.js";
import { contactOptions, isEmail, isExternal, loadContacts, normalizeEmail, rememberContacts } from "./share-contacts.js";
import { translateText } from "./i18n.js";

const ACCESS = [["anyone", "Jeder mit dem Link", "Ohne Anmeldung"], ["organization", "Nur meine Organisation", "Kollegen melden sich an"], ["people", "Bestimmte Personen", "Per Einladung"]];
const EXPIRY_DAYS = [[0, "Nie"], [1, "1 Tag"], [7, "7 Tage"], [30, "30 Tage"]];
const COMPANY = { onedrive: "Microsoft", gdrive: "Google" };
const LOGOS = { onedrive: "icons/logo-onedrive.svg", gdrive: "icons/logo-google-drive.svg" };
// Used when the account could not be checked: only what every account can do.
const BASIC_FEATURES = { account: "unknown", domain: "", organization: true, link: { expiry: false, blockDownload: false }, people: { expiry: false, blockDownload: false } };
let panels = 0;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function button(text, className = "button secondary") {
  const node = element("button", className, text);
  node.type = "button";
  return node;
}
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const initials = text => text.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join("");
function radio(name, value, label, sub) {
  const wrap = element("label", "cloud-access-option");
  const input = element("input");
  input.type = "radio"; input.name = name; input.value = String(value);
  const text = element("span");
  text.append(element("strong", "", label));
  if (sub) text.append(element("small", "", sub));
  wrap.append(input, text);
  return { wrap, input };
}
// What a provider cannot do for this account and choice, as German sentences the page translates one by one.
function missingFeatures(provider, features, people) {
  if (features.account === "unknown") return ["Ablaufdatum und Download-Sperre konnten für dieses Konto nicht geprüft werden."];
  const notes = [];
  if (provider === "onedrive") {
    if (features.account === "personal") notes.push("Ablaufdatum und Download-Sperre gibt es bei OneDrive nur mit Microsoft 365 Business.");
    else if (people) notes.push("OneDrive kann bei Einladungen weder ein Ablaufdatum setzen noch Downloads sperren. Wähle dafür einen Link.");
  } else {
    if (!people) notes.push("Google Drive kennt für Links kein Ablaufdatum, nur für eingeladene Personen.");
    notes.push("Die Download-Sperre gilt für alle, die die Datei sehen dürfen.");
  }
  return notes;
}
// Safari allows the clipboard only inside the click, so the link may arrive later as a promise.
function copyPendingLink(link) {
  if (typeof ClipboardItem === "function" && navigator.clipboard?.write) {
    const written = navigator.clipboard.write([new ClipboardItem({ "text/plain": link.then(url => new Blob([url], { type: "text/plain" })) })]);
    return written.then(() => true, () => link.then(url => navigator.clipboard.writeText(url)).then(() => true, () => false));
  }
  return link.then(url => navigator.clipboard.writeText(url)).then(() => true, () => false);
}

// Providers with a client ID; only these can sign in.
export async function configuredCloudProviders() {
  return (await configuredCloudProviderIds()).map(id => ({ id, name: CLOUD_PROVIDERS[id].name }));
}

// Signs in only when needed. The permission request must stay the first await,
// so it runs inside the user's click. Returns the CLOUD_STATUS providers.
export async function connectCloudProvider(api, id, { onSignIn } = {}) {
  await requestCloudPermissions(id);
  const { providers } = await api("CLOUD_STATUS");
  if (providers?.[id]?.connected) return providers;
  onSignIn?.();
  return (await api("CLOUD_CONNECT", { provider: id })).providers;
}

// Chrome and the identity providers report sign-in failures in English.
// Show a plain German sentence instead; German messages pass through.
export function cloudErrorText(error, name = "dem Online-Speicher") {
  const text = String(error?.message || error || "");
  const company = { "Google Drive": "Google", OneDrive: "Microsoft" }[name] || name;
  // Google answers an unverified or test-only app with access_denied (403).
  if (/access[_ ]?blocked|blocked|unverified|not (?:been )?verified|admin_policy_enforced|org_internal|disallowed_useragent|unauthorized_client/i.test(text)
    || (company === "Google" && /access_denied|\b403\b/i.test(text)))
    return `${company} hat die Anmeldung blockiert, weil die App noch nicht freigegeben ist. Wähle vorerst einen anderen Speicherort.`;
  if (/did not approve|not approved|cancel|closed|access_denied|denied|interaction required/i.test(text))
    return `Die Anmeldung bei ${name} wurde abgebrochen. Versuche es erneut, wenn du bereit bist.`;
  if (/could not be loaded|failed to fetch|network|offline|timed? ?out|ERR_/i.test(text))
    return `${name} ist gerade nicht erreichbar. Prüfe die Internetverbindung und versuche es erneut.`;
  if (/[äöüß]|\b(?:der|die|das|nicht|bei|mit|und|dein|deine|wurde|konnte)\b/i.test(text)) return text;
  return `Die Anmeldung bei ${name} hat nicht geklappt. Versuche es erneut.`;
}

// onSaved(provider, item) runs after each finished upload, so the page can say where the file is.
// contacts: chrome.storage.local, where the people the user shared with are kept.
export function createCloudShare({ recording, providers, api, autoProvider = null, onSaved, contacts = globalThis.chrome?.storage?.local }) {
  const uid = `cloud-share-${++panels}`;
  const root = element("section", "cloud-share");
  root.setAttribute("aria-label", "Online speichern und teilen");
  const status = element("p", "cloud-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  // Sharing needs an online copy; until there is one, say so above the storage choices.
  const intro = element("p", "cloud-intro", "Speichere die Aufnahme zuerst online, dann kannst du sie teilen.");
  intro.hidden = Object.values(recording.cloud || {}).some(copy => copy?.itemId || copy?.shareUrl);
  const saveButtons = element("div", "cloud-actions");

  // Who may open it.
  const options = element("div", "cloud-options");
  options.hidden = true;
  const accessLabel = element("span", "cloud-choice-label", "Wer darf es öffnen?");
  accessLabel.id = `${uid}-access`;
  const access = element("div", "cloud-access");
  access.setAttribute("role", "radiogroup");
  access.setAttribute("aria-labelledby", accessLabel.id);
  const accessRadios = {};
  for (const [value, label, sub] of ACCESS) {
    const { wrap, input } = radio(`${uid}-access`, value, label, sub);
    accessRadios[value] = { wrap, input };
    access.append(wrap);
  }

  // Selected people: chips and a combobox with suggestions from the saved contacts.
  const peoplePanel = element("div", "cloud-people");
  const peopleLabel = element("label", "cloud-choice-label", "Personen hinzufügen");
  const field = element("div", "share-token-field");
  const chips = element("div", "share-chips");
  const search = element("input", "share-search");
  Object.assign(search, { type: "text", id: `${uid}-people`, autocomplete: "off", placeholder: "Name oder E-Mail-Adresse" });
  search.setAttribute("role", "combobox");
  search.setAttribute("aria-autocomplete", "list");
  search.setAttribute("aria-expanded", "false");
  search.setAttribute("aria-controls", `${uid}-list`);
  search.setAttribute("enterkeyhint", "done");
  peopleLabel.htmlFor = search.id;
  const list = element("ul", "share-suggestions");
  list.id = `${uid}-list`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Vorschläge");
  list.hidden = true;
  field.append(chips, search);
  const combo = element("div", "share-combo");
  combo.append(field, list);
  const messageLabel = element("label", "cloud-message");
  messageLabel.append(element("span", "cloud-choice-label", "Nachricht (optional)"));
  const message = element("textarea");
  message.rows = 2; message.maxLength = INVITE_MESSAGE_MAX;
  message.placeholder = "Wird mit der Einladung verschickt";
  messageLabel.append(message);
  peoplePanel.append(peopleLabel, combo, messageLabel);

  // Link settings, shown only where the account supports them.
  const expiryLabel = element("span", "cloud-choice-label", "Ablaufdatum");
  expiryLabel.id = `${uid}-expiry`;
  const expiry = element("div", "cloud-expiry");
  expiry.setAttribute("role", "radiogroup");
  expiry.setAttribute("aria-labelledby", expiryLabel.id);
  const expiryRow = element("div", "cloud-setting");
  for (const [days, label] of EXPIRY_DAYS) {
    const { wrap, input } = radio(`${uid}-expiry`, days, label);
    wrap.className = "cloud-expiry-option";
    if (!days) input.checked = true;
    expiry.append(wrap);
  }
  expiryRow.append(expiryLabel, expiry);
  const blockRow = element("label", "cloud-setting cloud-switch");
  const block = element("input");
  block.type = "checkbox";
  block.setAttribute("role", "switch");
  blockRow.append(element("span", "", "Downloads sperren"), block);
  const note = element("p", "cloud-share-note");
  const buttons = element("div", "cloud-share-buttons");
  const inviteButton = button("Einladen", "button primary");
  const copy = button("Link kopieren", "button primary");
  buttons.append(inviteButton, copy);
  options.append(accessLabel, access, peoplePanel, expiryRow, blockRow, note, buttons);

  const result = element("div", "cloud-result");
  const link = element("input", "cloud-link");
  link.readOnly = true;
  link.setAttribute("aria-label", "Freigabelink");
  const open = element("a", "button secondary", "Im Speicher öffnen");
  open.target = "_blank"; open.rel = "noopener";
  result.append(link, open);
  result.hidden = true;
  root.append(intro, saveButtons, status, options, result);

  let provider = null, item = null, busy = false, features = BASIC_FEATURES, featuresReady = false, featureRequest = 0;
  let saved = [], recipients = [], active = 0;
  // openLink: the open link and what it really has (days -1: an expiry the choices cannot show).
  // peopleLink: the file link invited people open.
  let openLink = null, peopleLink = null;
  // text: a German message, which the page translates, or a function that builds the
  // message in the current language from several sentences: built again after a language change.
  let said = "";
  const show = () => { status.textContent = typeof said === "function" ? said() : said; };
  const say = (text, error = false) => { said = text; show(); status.hidden = !text; status.classList.toggle("error", error); };
  new MutationObserver(() => { if (typeof said === "function") show(); })
    .observe(status.ownerDocument.documentElement, { attributes: true, attributeFilter: ["lang"] });
  const mode = () => Object.entries(accessRadios).find(([, { input }]) => input.checked)?.[0] || "anyone";
  const allowed = () => features[mode() === "people" ? "people" : "link"];
  const days = () => allowed().expiry ? Number(expiry.querySelector("input:checked")?.value || 0) : 0;
  const blockChosen = () => allowed().blockDownload && block.checked;
  const person = email => saved.find(contact => contact.email === email) || { name: "", email };
  const suggestions = () => contactOptions(search.value, saved, recipients);

  function setBusy(value) {
    busy = value;
    // The recordings page keeps track of a panel while a request runs.
    root.setAttribute("aria-busy", String(value));
    root.dispatchEvent(new Event(value ? "cloud-share-busy" : "cloud-share-idle"));
    for (const control of root.querySelectorAll("button, input, textarea")) if (control !== link) control.disabled = value;
    if (!value) render();
  }
  async function run(task) {
    if (busy) return;
    setBusy(true);
    try { await task(); } catch (error) { say(error.message, true); } finally { setBusy(false); }
  }
  const stored = () => recording.cloud?.[provider] || {};
  // An invitation does not remove an open link made before.
  const openScope = () => stored().openScope || (["anyone", "organization"].includes(stored().scope) ? stored().scope : null);
  // Messages joined from several sentences are translated sentence by sentence.
  const openLinkWarning = () => openScope() ? translateText(`Achtung: Der frühere Link „${translateText(ACCESS.find(([value]) => value === openScope())[1])}“ funktioniert weiterhin.`) : "";
  // Google's download block applies to the whole file, OneDrive's to each link.
  // A null block is unknown: a refused invitation may have changed it.
  const blockUnknown = () => stored().blockDownload === null;
  const fitsChoice = candidate => Boolean(candidate) && candidate.scope === mode() && candidate.days === days()
    && (provider === "gdrive" ? !blockUnknown() && blockChosen() === Boolean(stored().blockDownload) : blockChosen() === candidate.block);
  const reusableLink = () => mode() === "people" ? null : fitsChoice(openLink) ? openLink.url : null;
  function showResult() {
    const url = mode() === "people" ? peopleLink : reusableLink();
    result.hidden = !url;
    if (!url) return;
    link.value = url;
    open.href = item?.webUrl || url;
    open.textContent = `In ${providers.find(entry => entry.id === provider)?.name || "Speicher"} öffnen`;
  }
  function renderPeople() {
    chips.replaceChildren(...recipients.map(email => {
      const { name } = person(email), external = isExternal(email, features.domain);
      const chip = element("span", `share-chip${external ? " is-external" : ""}`);
      const avatar = element("span", "share-avatar", initials(name || email));
      avatar.setAttribute("aria-hidden", "true");
      const text = element("span", "share-chip-text");
      const label = element("strong", "", name || email);
      label.title = email;
      text.append(label);
      if (external) text.append(element("small", "share-tag is-external", "Extern"));
      const remove = button("×", "share-chip-remove");
      remove.setAttribute("aria-label", `${name || email} entfernen`);
      remove.onclick = () => { recipients = recipients.filter(entry => entry !== email); render(); search.focus(); };
      chip.append(avatar, text, remove);
      return chip;
    }));
    const found = suggestions();
    active = Math.min(active, Math.max(0, found.length - 1));
    list.replaceChildren(...found.map((option, index) => {
      const row = element("li", `share-suggestion${option.typed ? " share-add-row" : ""}`);
      row.id = `${uid}-option-${index}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(index === active));
      row.onmousedown = event => event.preventDefault();
      row.onclick = () => addPerson(option.email);
      if (option.typed) {
        const plus = element("span", "share-avatar", "+");
        plus.setAttribute("aria-hidden", "true");
        row.append(plus, element("span", "share-suggestion-text", `${option.email} einladen`));
        return row;
      }
      const external = isExternal(option.email, features.domain);
      const avatar = element("span", `share-avatar${external ? " is-external" : ""}`, initials(option.name || option.email));
      avatar.setAttribute("aria-hidden", "true");
      const text = element("span", "share-suggestion-text");
      text.append(element("strong", "", option.name || option.email));
      if (option.name) text.append(element("small", "", option.email));
      row.append(avatar, text);
      if (external) row.append(element("span", "share-tag is-external", "Extern"));
      return row;
    }));
    const visible = Boolean(found.length) && document.activeElement === search;
    list.hidden = !visible;
    search.setAttribute("aria-expanded", String(visible));
    const highlighted = list.querySelector('[aria-selected="true"]');
    if (visible && highlighted) search.setAttribute("aria-activedescendant", highlighted.id);
    else search.removeAttribute("aria-activedescendant");
    search.placeholder = recipients.length ? "Weitere Personen hinzufügen" : "Name oder E-Mail-Adresse";
  }
  function render() {
    // A link made with other settings would be misleading next to the new ones.
    if (provider) showResult();
    accessRadios.organization.wrap.hidden = !features.organization;
    if (!features.organization && accessRadios.organization.input.checked) accessRadios.anyone.input.checked = true;
    const people = mode() === "people", can = allowed();
    peoplePanel.hidden = !people;
    expiryRow.hidden = !can.expiry;
    blockRow.hidden = !can.blockDownload;
    const notes = missingFeatures(provider, features, people);
    note.replaceChildren(...notes.flatMap((text, index) => index ? [" ", element("span", "", text)] : [element("span", "", text)]));
    note.hidden = !notes.length;
    inviteButton.hidden = !people;
    inviteButton.textContent = recipients.length ? `${plural(recipients.length, "Person", "Personen")} einladen` : "Einladen";
    copy.className = `button ${people ? "secondary" : "primary"}`;
    // Until the account is checked, a link could get settings it cannot have.
    if (!busy) { inviteButton.disabled = !recipients.length || !featuresReady; copy.disabled = !featuresReady; }
    if (people) renderPeople();
  }
  function addPerson(value) {
    const email = normalizeEmail(value);
    if (!isEmail(email)) { say(`„${String(value).trim()}“ ist keine gültige E-Mail-Adresse.`, true); return; }
    say("");
    if (!recipients.includes(email)) recipients.push(email);
    search.value = ""; active = 0;
    render(); search.focus();
  }
  search.oninput = () => { active = 0; render(); };
  search.onclick = () => render();
  search.onfocus = () => render();
  function hideList() {
    list.hidden = true; active = 0;
    search.setAttribute("aria-expanded", "false");
    search.removeAttribute("aria-activedescendant");
  }
  search.onblur = hideList;
  field.onclick = event => { if (!event.target.closest("button")) search.focus(); };
  search.onkeydown = event => {
    const count = suggestions().length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      active = Math.max(0, Math.min(count - 1, active + (event.key === "ArrowDown" ? 1 : -1)));
      render();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!search.value.trim()) return;
      // Only a suggestion the user can see counts.
      addPerson(!list.hidden && suggestions()[active]?.email || search.value);
    } else if (event.key === "Escape" && !list.hidden) {
      event.preventDefault(); event.stopPropagation();
      hideList();
    } else if (event.key === "Backspace" && !search.value && recipients.length) {
      recipients.pop(); render();
    }
  };
  for (const input of [...access.querySelectorAll("input"), ...expiry.querySelectorAll("input"), block]) input.onchange = () => render();
  async function refreshContacts() {
    try { saved = contacts ? await loadContacts(contacts) : []; } catch { saved = []; }
    render();
  }

  // A check mark on each storage the user is signed in to, shown as soon as the status arrives.
  function showConnected(state = {}) {
    for (const badge of saveButtons.querySelectorAll("[data-connected]")) badge.hidden = !state[badge.dataset.connected]?.connected;
  }
  async function connect(id) {
    const name = providers.find(entry => entry.id === id).name;
    try {
      const state = await connectCloudProvider(api, id, { onSignIn: () => say(`Anmeldung bei ${name}…`) });
      showConnected(state);
      return state;
    }
    catch (error) { throw new Error(cloudErrorText(error, name)); }
  }
  async function loadFeatures() {
    // Only the answer for the provider shown now counts.
    const request = ++featureRequest, asked = provider;
    let answer;
    try { answer = (await api("CLOUD_SHARING_FEATURES", { provider: asked })).features || BASIC_FEATURES; }
    catch { answer = BASIC_FEATURES; }
    if (request !== featureRequest || asked !== provider) return;
    features = answer;
    featuresReady = true;
    render();
  }
  function showOptions() {
    // An unknown block starts on, so Copy link sets it instead of lifting it.
    block.checked = stored().blockDownload !== false && stored().blockDownload !== undefined;
    features = BASIC_FEATURES;
    featuresReady = false;
    options.hidden = false;
    render();
    void loadFeatures();
    void refreshContacts();
  }
  async function upload(id, interactive = false) {
    provider = id;
    openLink = peopleLink = null;
    const name = providers.find(entry => entry.id === id).name;
    options.hidden = true;
    result.hidden = true;
    if (interactive) {
      const state = await connect(id);
      if (!state?.[id]?.folder) {
        await api("OPEN_OPTIONS", { section: "cloudFolder", provider: id });
        throw new Error(`Wähle zuerst einen Ordner in ${name}. Die Einstellungen sind geöffnet.`);
      }
    }
    say(`Wird in ${name} gespeichert…`);
    ({ item } = await api("UPLOAD_TO_CLOUD", { id: recording.id, provider: id }));
    intro.hidden = true;
    say(`In ${name} gespeichert. Wer darf es öffnen?`);
    onSaved?.(id, item);
    open.href = item.webUrl;
    showOptions();
  }
  // Only the settings the account supports go to the provider.
  function linkSettings() {
    const can = allowed(), values = {};
    if (days()) values.expiresAt = new Date(Date.now() + days() * 86400000).toISOString();
    // Sent when on, to lift a block set before, or when the block is unknown.
    if (can.blockDownload && (block.checked || stored().blockDownload || blockUnknown())) values.blockDownload = block.checked;
    return values;
  }
  function remember(receipt) {
    recording.cloud = { ...recording.cloud, [provider]: { ...recording.cloud?.[provider], ...receipt } };
  }
  async function createLink() {
    await connect(provider);
    const settings = linkSettings(), made = { scope: mode(), days: days(), block: blockChosen() };
    const { url, item: shared } = await api("CREATE_CLOUD_LINK", { id: recording.id, provider, scope: made.scope, ...settings });
    item = shared || item;
    remember({ shareUrl: url, scope: made.scope, openScope: made.scope, ...("blockDownload" in settings ? { blockDownload: settings.blockDownload } : {}) });
    openLink = { url, ...made };
    showResult();
    return url;
  }
  copy.onclick = () => run(async () => {
    if (mode() === "people") {
      await navigator.clipboard.writeText(item.webUrl).then(() => say(() => `${translateText("Link kopiert.")} ${openLinkWarning() || translateText("Nur Personen, die du eingeladen hast, können ihn öffnen.")}`),
        () => { peopleLink ||= item.webUrl; showResult(); link.select(); say("Drücke ⌘ / Strg + C, um den markierten Link zu kopieren."); });
      return;
    }
    if (reusableLink()) {
      const copied = await copyPendingLink(Promise.resolve(reusableLink()));
      if (copied) say("Link kopiert.");
      else { link.select(); say("Drücke ⌘ / Strg + C, um den markierten Link zu kopieren."); }
      return;
    }
    // The clipboard write starts first, inside the click; the link follows.
    let deliver, refuse;
    const pending = new Promise((resolve, reject) => { deliver = resolve; refuse = reject; });
    pending.catch(() => {});
    const copied = copyPendingLink(pending);
    try { deliver(await createLink()); }
    catch (error) { refuse(error); throw error; }
    if (await copied) say("Link erstellt und kopiert.");
    else { link.select(); say("Link erstellt. Drücke ⌘ / Strg + C, um ihn zu kopieren."); }
  });
  inviteButton.onclick = () => run(async () => {
    if (!recipients.length) return;
    await connect(provider);
    const text = message.value.trim();
    const settings = linkSettings();
    let answer;
    try {
      answer = await api("CLOUD_INVITE", { id: recording.id, provider, recipients: [...recipients], ...(text ? { message: text } : {}), ...settings });
    } catch (error) {
      // The provider may have changed the download block before refusing; ask again next time.
      if ("blockDownload" in settings) remember({ blockDownload: null });
      throw error;
    }
    const { url, item: shared, invited = [], failed = [] } = answer;
    item = shared || item;
    remember({ shareUrl: url, scope: "people", ...("blockDownload" in settings ? { blockDownload: settings.blockDownload } : {}) });
    peopleLink = url;
    showResult();
    try { if (contacts) await rememberContacts(contacts, invited); } catch { /* The invitation counts even if the contacts cannot be saved. */ }
    recipients = recipients.filter(email => failed.includes(email));
    message.value = "";
    const company = COMPANY[provider];
    say(() => [`${company} hat ${plural(invited.length, "Person", "Personen")} eine Einladung geschickt.`,
      failed.length && `Nicht eingeladen: ${failed.join(", ")}.`].filter(Boolean).map(text => translateText(text))
      .concat(openLinkWarning() || (failed.length ? [] : translateText("Nur sie können den Link öffnen."))).join(" "));
    await refreshContacts();
  });
  for (const entry of providers) {
    const save = button("", "button secondary cloud-save");
    if (LOGOS[entry.id]) {
      const logo = element("img", "cloud-logo");
      Object.assign(logo, { src: LOGOS[entry.id], alt: "", width: 18, height: 16 });
      save.append(logo);
    }
    const connected = element("span", "cloud-connected");
    Object.assign(connected, { hidden: true, title: "Verbunden" });
    connected.dataset.connected = entry.id;
    connected.setAttribute("role", "img");
    connected.setAttribute("aria-label", "Verbunden");
    save.append(element("span", "", `In ${entry.name} speichern`), connected);
    save.onclick = () => run(() => upload(entry.id, true));
    saveButtons.append(save);
  }
  api("CLOUD_STATUS").then(answer => showConnected(answer?.providers), () => {});

  // Show an existing link instead of uploading again.
  const existing = providers.map(entry => [entry.id, recording.cloud?.[entry.id]]).find(([, saved]) => saved?.shareUrl);
  if (existing) {
    [provider, item] = existing;
    if (accessRadios[item.scope]) accessRadios[item.scope].input.checked = true;
    else accessRadios.anyone.input.checked = true;
    // A stored link counts only for the sharing it really has; its expiry date cannot be one of the choices.
    if (item.scope === "people") peopleLink = item.shareUrl;
    else openLink = { url: item.shareUrl, scope: item.scope, days: item.expiresAt ? -1 : 0, block: Boolean(item.blockDownload) };
    showOptions();
  } else {
    accessRadios.anyone.input.checked = true;
    if (autoProvider && providers.some(entry => entry.id === autoProvider)) run(() => upload(autoProvider));
  }
  return root;
}
