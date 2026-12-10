const byId = (id) => document.getElementById(id);
function featureDialog(id, title, html) {
  const dialog = document.createElement("dialog");
  dialog.id = id;
  dialog.className = "feature-dialog";
  dialog.setAttribute("aria-labelledby", `${id}Title`);
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="${id}Title">${title}</h2><button type="button" class="icon-button" aria-label="Close">×</button></div>${html}<p class="feature-status" role="status"></p>`;
  dialog.querySelector('[aria-label="Close"]').onclick = () => dialog.close();
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        dialog.close();
    }
  });
  document.body.append(dialog);
  return dialog;
}
async function featureRequest(path, options = {}) {
  const r = await fetch(path, options);
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || "Request failed");
  return data;
}
const jsonRequest = (data) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});
let shareDialog,
  shareFilename,
  editDialog,
  editFilename,
  editDuration = 0,
  editRedactions = [],
  editCuts = [];
let screenshotDialog,
  shotBase,
  shotCanvas,
  shotShapes = [],
  shotDraft,
  shotUndo = [];
let transcriptDialog;
let shareUsers = [], shareRecipients = new Set(), shareDomain = "", shareCurrent = null, shareMailConfigured = false,
  shareBusy = false, shareLoading = false, shareChanged = false, shareOpenVersion = 0;
let contactsDialog, savedContacts = [], contactEditingId = null, contactsBusy = false,
  contactsOpenVersion = 0;

function showFeatureDialog(dialog) {
  for (const other of document.querySelectorAll("dialog[open]"))
    if (other !== dialog) other.close();
  if (!dialog.open) dialog.showModal();
}
function updateContactControls() {
  if (!contactsDialog) return;
  for (const control of contactsDialog.querySelectorAll(".contacts-card input, .contacts-card button"))
    if (control.getAttribute("aria-label") !== "Close") control.disabled = contactsBusy;
  byId("saveContactButton").textContent = contactsBusy ? "Saving…" : contactEditingId ? "Save changes" : "Save contact";
  byId("cancelContactEdit").hidden = !contactEditingId;
}
function resetContactForm() {
  contactEditingId = null;
  byId("contactForm").reset();
  byId("contactFormTitle").textContent = "Add a contact";
  updateContactControls();
}
function renderContacts() {
  const list = byId("contactsList"), query = byId("contactSearch").value.trim().toLowerCase();
  list.replaceChildren();
  const matches = savedContacts.filter((contact) => `${contact.name} ${contact.email}`.toLowerCase().includes(query));
  byId("contactsCount").textContent = `${savedContacts.length} saved ${savedContacts.length === 1 ? "contact" : "contacts"}`;
  for (const contact of matches) {
    const row = document.createElement("article"); row.className = "contact-row"; row.dataset.contactId = contact.id;
    const person = document.createElement("div"); person.className = "contact-person";
    const name = document.createElement("strong"), email = document.createElement("span");
    name.textContent = contact.name; email.textContent = contact.email; person.append(name, email);
    const actions = document.createElement("div"); actions.className = "contact-actions";
    const edit = document.createElement("button"); edit.type = "button"; edit.className = "button button-secondary";
    edit.textContent = "Edit"; edit.setAttribute("aria-label", `Edit ${contact.name}`);
    edit.onclick = () => {
      contactEditingId = contact.id; byId("contactName").value = contact.name; byId("contactEmail").value = contact.email;
      byId("contactFormTitle").textContent = "Edit contact";
      contactsDialog.querySelector(".feature-status").textContent = "";
      updateContactControls(); byId("contactName").focus();
    };
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "button button-quiet";
    remove.textContent = "Remove"; remove.setAttribute("aria-label", `Remove ${contact.name}`);
    remove.onclick = async () => {
      if (contactsBusy) return;
      const version = contactsOpenVersion;
      contactsBusy = true; updateContactControls();
      try {
        await featureRequest(`/api/contacts/${contact.id}`, { method: "DELETE" });
        const result = await featureRequest("/api/contacts");
        if (version !== contactsOpenVersion) return;
        savedContacts = result.contacts || [];
        if (contactEditingId === contact.id) resetContactForm();
        renderContacts(); contactsDialog.querySelector(".feature-status").textContent = "Contact removed.";
      } catch (error) { if (version === contactsOpenVersion) contactsDialog.querySelector(".feature-status").textContent = error.message; }
      finally { if (version === contactsOpenVersion) { contactsBusy = false; updateContactControls(); } }
    };
    actions.append(edit, remove); row.append(person, actions); list.append(row);
  }
  if (!matches.length) {
    const empty = document.createElement("p"); empty.className = "contacts-empty";
    empty.textContent = query ? "No matching contacts." : "No saved contacts yet. Add a name and email above.";
    list.append(empty);
  }
  updateContactControls();
}
window.openContactSettings = async () => {
  const version = ++contactsOpenVersion;
  if (!contactsDialog) {
    // Settings is a page view (index.html); contacts and appearance live there.
    contactsDialog = byId("settingsView");
    byId("contactSearch").oninput = renderContacts;
    byId("appearanceTheme").onchange = () => window.RecorderTheme?.set(byId("appearanceTheme").value);
    byId("aiConnectionButton").onclick = () => window.RecorderAI?.open(null, { setup: true });
    byId("cancelContactEdit").onclick = () => { resetContactForm(); byId("contactName").focus(); };
    byId("contactForm").onsubmit = async (event) => {
      event.preventDefault();
      if (contactsBusy || !byId("contactForm").reportValidity()) return;
      const version = contactsOpenVersion, editing = contactEditingId;
      const payload = { name: byId("contactName").value.trim(), email: byId("contactEmail").value.trim() };
      contactsBusy = true; updateContactControls();
      try {
        await featureRequest(editing ? `/api/contacts/${editing}` : "/api/contacts", { ...jsonRequest(payload), method: editing ? "PATCH" : "POST" });
        const result = await featureRequest("/api/contacts");
        if (version !== contactsOpenVersion) return;
        savedContacts = result.contacts || []; byId("contactSearch").value = "";
        resetContactForm(); renderContacts(); contactsDialog.querySelector(".feature-status").textContent = "Contact saved.";
        byId("contactName").focus();
      } catch (error) { if (version === contactsOpenVersion) contactsDialog.querySelector(".feature-status").textContent = error.message; }
      finally { if (version === contactsOpenVersion) { contactsBusy = false; updateContactControls(); } }
    };
  }
  savedContacts = []; contactsBusy = true;
  byId("appearanceTheme").value = window.RecorderTheme?.preference || "system";
  resetContactForm(); byId("contactSearch").value = ""; renderContacts();
  contactsDialog.querySelector(".feature-status").textContent = "Loading contacts…";
  for (const open of document.querySelectorAll("dialog[open]")) open.close();
  window.showView?.("settings");
  try {
    const result = await featureRequest("/api/contacts");
    if (version !== contactsOpenVersion) return;
    savedContacts = result.contacts || []; renderContacts();
    contactsDialog.querySelector(".feature-status").textContent = "";
  } catch (error) { if (version === contactsOpenVersion) contactsDialog.querySelector(".feature-status").textContent = error.message; }
  finally { if (version === contactsOpenVersion) { contactsBusy = false; updateContactControls(); } }
};
function shareAccess() {
  return shareDialog.querySelector('input[name="shareAccess"]:checked').value;
}
function shareExpiryDays() {
  return Number(shareDialog.querySelector('input[name="shareExpiry"]:checked').value);
}
const validShareEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const isExternalEmail = (email) => Boolean(shareDomain) && email.split("@")[1] !== shareDomain;
const shareIcon = (paths) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const shareInitials = (name) => name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join("");
let shareActive = 0;
function sharePerson(email) {
  const person = shareUsers.find(item => item.email === email) || {email, name: email};
  return {...person, external: person.external ?? isExternalEmail(email)};
}
function updateShareControls() {
  const access = shareAccess(), selected = access === "selected";
  byId("sharePeoplePanel").hidden = !selected;
  byId("sharePasswordOptions").hidden = access !== "anyone";
  const protect = access === "anyone" && byId("sharePasswordToggle").checked;
  byId("sharePasswordField").hidden = !protect;
  byId("newSharePassword").required = protect;
  byId("shareAccessHint").textContent = {
    anyone: "Anyone who gets the link can watch. Add a password or an expiry below.",
    organization: `Everyone with a ${shareDomain || "company"} Microsoft account can watch after signing in.`,
    selected: shareMailConfigured
      ? "Only the people you add. Colleagues sign in with Microsoft, external people get a one-time code by email."
      : "Only the people you add. They sign in with their Microsoft account.",
  }[access];
  byId("sharePeopleHint").textContent = "Type a name or email address. New addresses are saved to your contacts.";
  byId("shareNotifyOptions").hidden = !shareMailConfigured;
  byId("shareMessageField").hidden = !byId("shareNotify").checked;
  const waiting = shareBusy || shareLoading;
  for (const control of shareDialog.querySelectorAll("input, select, button, textarea"))
    if (control.getAttribute("aria-label") !== "Close") control.disabled = waiting || control.dataset.unselectable === "true";
  const count = shareRecipients.size, invites = selected && shareMailConfigured && byId("shareNotify").checked && count;
  byId("createShareButton").textContent = shareBusy ? "Saving…"
    : invites ? `Share and send ${count} ${count === 1 ? "invitation" : "invitations"}`
    : shareCurrent ? "Save access" : "Create link";
  const hasLink = Boolean(byId("createdShareLink").value) && !shareChanged;
  byId("shareLinkResult").hidden = !hasLink;
  byId("copyCreatedShare").disabled = waiting;
  byId("revokeShareButton").hidden = !shareCurrent;
}
function markShareChanged() {
  shareChanged = true;
  updateShareControls();
  shareDialog.querySelector(".feature-status").textContent = shareCurrent
    ? "Save access to apply your changes. The previous link will stop working." : "";
}
// The options Enter and the arrow keys move through: a typed full address comes first.
function shareOptions(query) {
  if (!query) return [];
  // An exact address match outranks people whose name merely contains the text.
  const matches = shareUsers.filter(person => !shareRecipients.has(person.email) &&
    `${person.name} ${person.email}`.toLowerCase().includes(query))
    .sort((a, b) => (b.email === query) - (a.email === query)).slice(0, 6);
  const typed = validShareEmail(query) && !shareRecipients.has(query) && !shareUsers.some(person => person.email === query);
  return [...(typed ? [{email: query, typed: true}] : []), ...matches];
}
function renderSharePeople() {
  const input = byId("sharePeopleSearch"), list = byId("sharePeopleList"), chips = byId("shareSelectedPeople");
  const query = input.value.trim().toLowerCase();
  chips.replaceChildren();
  for (const email of shareRecipients) {
    const person = sharePerson(email), chip = document.createElement("span");
    chip.className = `share-chip${person.external ? " is-external" : ""}`;
    const avatar = document.createElement("span"); avatar.className = "share-avatar"; avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = shareInitials(person.name || email);
    const text = document.createElement("span"), name = document.createElement("strong"), meta = document.createElement("small");
    name.textContent = person.name || email; name.title = email;
    meta.textContent = person.external ? "Code by email" : "Microsoft sign-in";
    text.append(name, meta);
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "share-chip-remove";
    remove.setAttribute("aria-label", `Remove ${person.name || email}`); remove.innerHTML = shareIcon('<path d="M6 6l12 12M18 6L6 18"/>');
    remove.onclick = () => {shareRecipients.delete(email); markShareChanged(); renderSharePeople(); input.focus();};
    chip.append(avatar, text, remove); chips.append(chip);
  }
  list.replaceChildren();
  const options = shareOptions(query);
  shareActive = Math.min(shareActive, Math.max(0, options.length - 1));
  options.forEach((person, index) => {
    const option = document.createElement("li"); option.id = `shareOption${index}`;
    option.setAttribute("role", "option"); option.setAttribute("aria-selected", String(index === shareActive));
    option.onmousedown = event => event.preventDefault();
    if (person.typed) {
      option.className = "share-suggestion share-add-row";
      option.innerHTML = shareIcon('<path d="M12 5v14M5 12h14"/>');
      const label = document.createElement("span"); label.textContent = `Invite ${person.email}`; option.append(label);
      option.onclick = () => addSharePerson(person.email);
      list.append(option);
      return;
    }
    const external = person.external ?? isExternalEmail(person.email), blocked = person.canSelect === false;
    option.className = "share-suggestion"; option.dataset.email = person.email;
    if (blocked) {option.setAttribute("aria-disabled", "true"); option.title = "Email delivery is not set up, so external people cannot get a sign-in code. Use an anyone-with-the-link share for this person.";}
    const avatar = document.createElement("span"); avatar.className = `share-avatar${external ? " is-external" : ""}`; avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = shareInitials(person.name || person.email);
    const text = document.createElement("span"), name = document.createElement("strong"), email = document.createElement("small");
    name.textContent = person.name || person.email; email.textContent = person.email; text.append(name, email);
    const tag = document.createElement("span"); tag.className = `share-tag${external ? " is-external" : ""}`;
    tag.textContent = blocked ? "Needs email setup" : external ? "External" : "Colleague";
    option.append(avatar, text, tag);
    option.onclick = () => {if (!blocked) addSharePerson(person.email);};
    list.append(option);
  });
  const open = Boolean(list.children.length) && document.activeElement === input;
  list.hidden = !open;
  input.setAttribute("aria-expanded", String(open));
  const active = list.querySelector('[aria-selected="true"]');
  if (active) input.setAttribute("aria-activedescendant", active.id); else input.removeAttribute("aria-activedescendant");
  input.placeholder = shareRecipients.size ? "Add more people" : "Type a name or email";
  byId("shareSelectedCount").textContent = shareRecipients.size
    ? `${shareRecipients.size} ${shareRecipients.size === 1 ? "person" : "people"} selected` : "No people selected";
  updateShareControls();
}
function addSharePerson(value) {
  const input = byId("sharePeopleSearch"), email = String(value ?? input.value).trim().toLowerCase();
  input.setCustomValidity("");
  if (!validShareEmail(email)) input.setCustomValidity("Enter a valid email address.");
  else if (!shareMailConfigured && isExternalEmail(email))
    input.setCustomValidity(`Email delivery is not set up, so people outside ${shareDomain} cannot get a sign-in code. Use an anyone-with-the-link share for them.`);
  if (!input.reportValidity()) return;
  shareRecipients.add(email); input.value = ""; shareActive = 0;
  markShareChanged(); renderSharePeople(); input.focus();
}
// Enter adds the highlighted option; with nothing to pick it validates what was typed.
function pickSharePerson() {
  const input = byId("sharePeopleSearch"), query = input.value.trim().toLowerCase();
  if (!query) return;
  const option = shareOptions(query)[shareActive];
  addSharePerson(option ? option.email : query);
}
function onSharePeopleKey(event) {
  const input = byId("sharePeopleSearch"), count = shareOptions(input.value.trim().toLowerCase()).length;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    shareActive = Math.max(0, Math.min(count - 1, shareActive + (event.key === "ArrowDown" ? 1 : -1)));
    renderSharePeople();
  } else if (event.key === "Enter") {
    event.preventDefault(); pickSharePerson();
  } else if (event.key === "Escape" && !byId("sharePeopleList").hidden) {
    event.preventDefault(); event.stopPropagation(); byId("sharePeopleList").hidden = true; input.setAttribute("aria-expanded", "false");
  } else if (event.key === "Backspace" && !input.value && shareRecipients.size) {
    shareRecipients.delete([...shareRecipients].at(-1)); markShareChanged(); renderSharePeople();
  }
}
function setShareResult(data) {
  shareCurrent = data; shareChanged = false;
  byId("createdShareLink").value = data?.shareUrl || "";
  if (data?.shareUrl) byId("openCreatedShare").href = data.shareUrl;
  else byId("openCreatedShare").removeAttribute("href");
  if (state.lastRecording?.filename === shareFilename) {
    state.lastShareUrl = data?.shareUrl || ""; state.lastRecording.shareUrl = data?.shareUrl || null;
    els.shareLinkInput.value = data?.shareUrl || ""; els.shareBox.hidden = !data?.shareUrl;
  }
  updateShareControls();
}
// Saves the dialog's settings as a new link. Copy link never sends invitations.
async function saveShare({invite = true} = {}) {
  if (shareBusy || shareLoading) return null;
  const currentVersion = shareOpenVersion, status = shareDialog.querySelector(".feature-status"), access = shareAccess();
  if (access === "selected" && !shareRecipients.size) {status.textContent = "Add at least one person to give access."; byId("sharePeopleSearch").focus(); return null;}
  if (access === "anyone" && !byId("newSharePassword").reportValidity()) return null;
  const notify = invite && access === "selected" && shareMailConfigured && byId("shareNotify").checked;
  const payload = {access, recipients: access === "selected" ? [...shareRecipients] : [], replace: true,
    password: access === "anyone" && byId("sharePasswordToggle").checked ? byId("newSharePassword").value : "",
    expiresAt: new Date(Date.now() + shareExpiryDays() * 86400000).toISOString(), includeTranscript: byId("shareTranscript").checked,
    blockDownload: byId("shareBlockDownload").checked, ...(notify ? {notify, message: byId("shareMessage").value.trim()} : {})};
  shareBusy = true; updateShareControls(); status.textContent = "Saving access…";
  try {
    const data = await featureRequest(`/api/recordings/${shareFilename}/share`, jsonRequest(payload));
    if (shareOpenVersion !== currentVersion) return null;
    setShareResult(data);
    for (const email of data.recipients || [])
      if (!shareUsers.some(person => person.email === email))
        shareUsers.push({email, name: email, savedContact: true, canSelect: true, external: isExternalEmail(email)});
    const invited = notify ? (data.notified === payload.recipients.length
      ? ` Invitations sent to ${data.notified} ${data.notified === 1 ? "person" : "people"}.`
      : ` ${payload.recipients.length - (data.notified || 0)} of ${payload.recipients.length} invitations could not be sent. Copy the link and send it yourself.`) : "";
    if (notify) {byId("shareNotify").checked = false; byId("shareMessage").value = "";}
    status.textContent = (data.access === "selected"
      ? "Access saved. Only the people you added can open this link."
      : data.access === "organization" ? `Link ready. Everyone with a ${shareDomain || "company"} account can open it after signing in.`
      : data.passwordProtected ? "Link ready. Recipients need the link and password."
      : "Link ready. Anyone who receives it can open the video.") + invited;
    loadRecordings({silent: true});
    return data;
  } catch (e) {if (shareOpenVersion === currentVersion) status.textContent = e.message; return null;}
  finally {if (shareOpenVersion === currentVersion) {shareBusy = false; renderSharePeople();}}
}
async function copyDialogShareLink() {
  if (shareBusy || shareLoading) return;
  const status = shareDialog.querySelector(".feature-status");
  const report = (made) => {status.textContent = made ? "Link created and copied. You can paste it anywhere." : "Link copied. You can paste it anywhere.";};
  const failed = () => {status.textContent = "Copy failed. Select the link and copy it manually.";};
  if (shareCurrent?.shareUrl && !shareChanged) {
    try {await copyText(shareCurrent.shareUrl); report(false);} catch {failed();}
    return;
  }
  // Safari only allows the clipboard inside the click, so it gets the link as a promise.
  let deliver, refuse;
  const link = new Promise((resolve, reject) => {deliver = resolve; refuse = reject;});
  const clipboard = typeof ClipboardItem === "function" && navigator.clipboard?.write
    ? navigator.clipboard.write([new ClipboardItem({"text/plain": link.then(url => new Blob([url], {type: "text/plain"}))})]).then(() => true, () => false)
    : null;
  const data = await saveShare({invite: false});
  if (!data) {refuse(new Error("No link")); return;}
  deliver(data.shareUrl);
  try {
    if (!(clipboard && await clipboard)) await copyText(data.shareUrl);
    report(true);
  } catch {failed();}
}
window.openShare = async (filename) => {
  shareFilename = filename;
  const version = ++shareOpenVersion;
  if (!shareDialog) {
    shareDialog = featureDialog("shareDialog", "Share video", `
      <p class="share-intro" id="shareSubtitle">Choose who can watch, then copy the link.</p>
      <fieldset class="share-access-options"><legend>Who can open it</legend>
        <label class="share-access-card"><input type="radio" name="shareAccess" value="anyone" checked><span class="share-access-icon">${shareIcon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>')}</span><strong>Anyone with the link</strong><small>No sign-in</small></label>
        <label class="share-access-card"><input type="radio" name="shareAccess" value="organization"><span class="share-access-icon">${shareIcon('<path d="M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M3 21h18M8 8h3M8 12h3M8 16h3"/>')}</span><strong>My organization</strong><small>Colleagues sign in</small></label>
        <label class="share-access-card"><input type="radio" name="shareAccess" value="selected"><span class="share-access-icon">${shareIcon('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>')}</span><strong>Selected people</strong><small>Microsoft or email code</small></label>
      </fieldset><p id="shareAccessHint" class="share-hint"></p>
      <section id="sharePeoplePanel" class="share-people-panel" aria-label="People with access" hidden>
        <label class="share-label" for="sharePeopleSearch">Add people</label>
        <div class="share-combo">
          <div class="share-token-field"><div id="shareSelectedPeople" class="share-chips"></div>
            <input id="sharePeopleSearch" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="sharePeopleList" aria-describedby="sharePeopleHint" placeholder="Type a name or email" autocomplete="off" enterkeyhint="done"></div>
          <ul id="sharePeopleList" class="share-suggestions" role="listbox" aria-label="Suggestions" hidden></ul>
        </div>
        <p id="sharePeopleHint" class="share-hint"></p>
        <p id="shareSelectedCount" class="sr-only" aria-live="polite"></p>
        <button id="manageShareContacts" type="button" class="button button-quiet button-small">Manage saved contacts</button>
        <div id="shareNotifyOptions" class="share-notify" hidden>
          <label class="toggle-row compact"><span><strong>Notify by email</strong><small>Sends the link. External people learn they get a code.</small></span><input id="shareNotify" type="checkbox" role="switch"></label>
          <label id="shareMessageField" class="field" hidden><span>Message (optional)</span><textarea id="shareMessage" rows="2" maxlength="1000" placeholder="Add a note for the people you invite"></textarea></label>
        </div>
      </section>
      <div class="share-settings">
        <div class="share-setting-row"><strong id="shareExpiryLabel">Link expires</strong>
          <div class="share-seg" role="radiogroup" aria-labelledby="shareExpiryLabel">
            <label><input type="radio" name="shareExpiry" value="1"><span>1 day</span></label>
            <label><input type="radio" name="shareExpiry" value="7" checked><span>7 days</span></label>
            <label><input type="radio" name="shareExpiry" value="30"><span>30 days</span></label>
          </div></div>
        <div id="sharePasswordOptions"><label class="toggle-row compact"><span><strong>Password</strong></span><input id="sharePasswordToggle" type="checkbox" role="switch"></label>
          <label id="sharePasswordField" class="field" hidden><span>Password</span><input id="newSharePassword" type="password" autocomplete="new-password" minlength="8" maxlength="200" placeholder="At least 8 characters"></label></div>
        <label class="toggle-row compact"><span><strong>Block downloads</strong><small>Hides download and transcript files. Screen recording stays possible.</small></span><input id="shareBlockDownload" type="checkbox" role="switch"></label>
        <label class="toggle-row compact"><span><strong>Include completed transcript</strong></span><input id="shareTranscript" type="checkbox" role="switch" checked></label>
      </div>
      <div class="share-footer">
        <div id="shareLinkResult" class="share-link-result" hidden><input id="createdShareLink" aria-label="Share link" readonly><a id="openCreatedShare" class="button button-secondary" target="_blank" rel="noopener">Open</a></div>
        <div class="share-primary-actions"><button id="copyCreatedShare" type="button" class="button button-secondary">Copy link</button><button id="createShareButton" type="button" class="button button-primary">Create link</button></div>
        <button id="revokeShareButton" type="button" class="button button-quiet button-small" hidden>Stop sharing</button>
      </div>`);
    for (const control of shareDialog.querySelectorAll('input[name="shareAccess"], input[name="shareExpiry"], #sharePasswordToggle, #shareTranscript, #shareBlockDownload'))
      control.addEventListener("change", markShareChanged);
    byId("newSharePassword").addEventListener("input", markShareChanged);
    const people = byId("sharePeopleSearch");
    people.oninput = () => {people.setCustomValidity(""); shareActive = 0; renderSharePeople();};
    people.onkeydown = onSharePeopleKey;
    people.onfocus = renderSharePeople;
    people.onblur = () => {byId("sharePeopleList").hidden = true; people.setAttribute("aria-expanded", "false");};
    shareDialog.querySelector(".share-token-field").onclick = (event) => {if (event.target.closest(".share-token-field") && !event.target.closest("button")) people.focus();};
    byId("shareNotify").onchange = updateShareControls;
    byId("manageShareContacts").onclick = async () => {
      await window.openContactSettings();
      byId("contactsTitle").closest("section").scrollIntoView({ block: "start" });
      byId("contactName").focus({ preventScroll: true });
    };
    byId("createShareButton").onclick = () => saveShare();
    byId("copyCreatedShare").onclick = copyDialogShareLink;
    byId("revokeShareButton").onclick = async () => {
      if (shareBusy || shareLoading) return;
      const currentFilename = shareFilename, currentVersion = shareOpenVersion;
      shareBusy = true; updateShareControls();
      try {
        await featureRequest(`/api/recordings/${currentFilename}/share`, {method: "DELETE"});
        if (shareOpenVersion !== currentVersion) return;
        setShareResult(null);
        shareDialog.querySelector(".feature-status").textContent = "Sharing stopped. Previous links no longer work.";
        await loadRecordings({silent: true});
      } catch (e) {if (shareOpenVersion === currentVersion) shareDialog.querySelector(".feature-status").textContent = e.message;}
      finally {if (shareOpenVersion === currentVersion) {shareBusy = false; updateShareControls();}}
    };
  }
  const recording = [state.lastRecording, ...(state.recordings || [])].find(item => item?.filename === filename);
  byId("shareDialogTitle").textContent = recording?.displayName ? `Share “${recording.displayName}”` : "Share video";
  shareCurrent = null; shareRecipients = new Set(); shareUsers = []; shareDomain = ""; shareMailConfigured = false; shareActive = 0;
  shareBusy = false; shareLoading = true; shareChanged = false;
  shareDialog.querySelector('input[name="shareAccess"][value="anyone"]').checked = true;
  shareDialog.querySelector('input[name="shareExpiry"][value="7"]').checked = true;
  byId("sharePeopleSearch").value = ""; byId("sharePeopleSearch").setCustomValidity("");
  byId("shareBlockDownload").checked = false; byId("shareNotify").checked = false; byId("shareMessage").value = "";
  byId("newSharePassword").value = ""; byId("sharePasswordToggle").checked = false;
  byId("shareTranscript").checked = true;
  byId("createdShareLink").value = ""; byId("openCreatedShare").removeAttribute("href");
  shareDialog.querySelector(".feature-status").textContent = "Loading sharing settings…";
  renderSharePeople(); showFeatureDialog(shareDialog);
  const [directory, settings] = await Promise.allSettled([featureRequest("/api/users"), featureRequest(`/api/recordings/${filename}/share`)]);
  if (version !== shareOpenVersion) return;
  if (directory.status === "fulfilled") {shareUsers = directory.value.users || []; shareDomain = directory.value.allowedDomain || "";}
  if (settings.status === "fulfilled") {
    const current = settings.value.share;
    shareMailConfigured = settings.value.mailConfigured === true;
    if (current) {
      shareDialog.querySelector(`input[name="shareAccess"][value="${["selected", "organization"].includes(current.access) ? current.access : "anyone"}"]`).checked = true;
      byId("shareBlockDownload").checked = current.blockDownload === true;
      shareRecipients = new Set(current.recipients || []); byId("shareTranscript").checked = current.includeTranscript !== false;
      byId("sharePasswordToggle").checked = Boolean(current.passwordProtected);
      const remaining = (Date.parse(current.expiresAt) - Date.now()) / 86400000;
      shareDialog.querySelector(`input[name="shareExpiry"][value="${remaining <= 1 ? "1" : remaining <= 7 ? "7" : "30"}"]`).checked = true;
    }
    setShareResult(current || null);
    shareDialog.querySelector(".feature-status").textContent = current ? `Link expires ${new Date(current.expiresAt).toLocaleDateString()}.` : "";
    shareLoading = false;
  } else shareDialog.querySelector(".feature-status").textContent = settings.reason.message || "Sharing settings could not be loaded. Close this panel and try again.";
  renderSharePeople();
};
function snapshotShot() {
  shotUndo.push({ base: shotBase, shapes: structuredClone(shotShapes) });
  if (shotUndo.length > 15) shotUndo.shift();
}
function paintShot() {
  const ctx = shotCanvas.getContext("2d");
  ctx.clearRect(0, 0, shotCanvas.width, shotCanvas.height);
  ctx.drawImage(shotBase, 0, 0);
  for (const s of [...shotShapes, ...(shotDraft ? [shotDraft] : [])]) {
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#ef4444";
    ctx.fillStyle = s.tool === "redact" ? "#000" : "#ef4444";
    ctx.lineWidth = Math.max(3, shotCanvas.width / 400);
    const x = Math.min(s.x, s.endX),
      y = Math.min(s.y, s.endY),
      w = Math.abs(s.endX - s.x),
      h = Math.abs(s.endY - s.y);
    if (s.tool === "redact")
      ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(w), Math.ceil(h));
    else if (s.tool === "rectangle" || s.tool === "crop")
      ctx.strokeRect(x, y, w, h);
    else if (s.tool === "arrow") {
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.endX, s.endY);
      ctx.stroke();
      const a = Math.atan2(s.endY - s.y, s.endX - s.x),
        length = Math.max(16, shotCanvas.width / 60);
      ctx.beginPath();
      ctx.moveTo(s.endX, s.endY);
      ctx.lineTo(
        s.endX - length * Math.cos(a - 0.5),
        s.endY - length * Math.sin(a - 0.5),
      );
      ctx.lineTo(
        s.endX - length * Math.cos(a + 0.5),
        s.endY - length * Math.sin(a + 0.5),
      );
      ctx.closePath();
      ctx.fill();
    } else if (s.tool === "text") {
      ctx.font = `bold ${Math.max(24, Math.round(shotCanvas.width / 45))}px sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillText(s.text, s.x, s.y);
    }
    ctx.restore();
  }
}
function shotPoint(e) {
  const r = shotCanvas.getBoundingClientRect();
  return {
    x: Math.max(
      0,
      Math.min(
        shotCanvas.width,
        ((e.clientX - r.left) * shotCanvas.width) / r.width,
      ),
    ),
    y: Math.max(
      0,
      Math.min(
        shotCanvas.height,
        ((e.clientY - r.top) * shotCanvas.height) / r.height,
      ),
    ),
  };
}
window.takeScreenshot = () => {
  if (!state.sourceReady) return;
  drawCurrentFrame();
  shotBase = document.createElement("canvas");
  shotBase.width = state.drawCanvas.width;
  shotBase.height = state.drawCanvas.height;
  shotBase.getContext("2d").drawImage(state.drawCanvas, 0, 0);
  shotShapes = [];
  shotUndo = [];
  if (!screenshotDialog) {
    screenshotDialog = featureDialog(
      "screenshotDialog",
      "Edit screenshot",
      `<div class="feature-actions"><label class="field"><span>Tool</span><select id="shotTool"><option value="arrow">Arrow</option><option value="rectangle">Rectangle</option><option value="text">Text</option><option value="redact">Opaque redaction</option><option value="crop">Crop</option></select></label><label class="field"><span>Text</span><input id="shotText" value="Note" maxlength="200"></label><button id="shotUndo" class="button button-secondary">Undo</button></div><canvas id="shotCanvas" aria-label="Screenshot annotation canvas"></canvas><div class="feature-actions"><label class="field"><span>Export format</span><select id="shotFormat"><option value="png">PNG</option><option value="jpeg">JPEG</option></select></label><button id="exportShot" class="button button-primary">Download image</button><button id="saveShot" class="button button-secondary">Save privately online</button></div>`,
    );
    shotCanvas = byId("shotCanvas");
    shotCanvas.onpointerdown = (e) => {
      e.preventDefault();
      const p = shotPoint(e),
        tool = byId("shotTool").value;
      snapshotShot();
      if (tool === "text") {
        shotShapes.push({
          ...p,
          endX: p.x,
          endY: p.y,
          tool,
          text: byId("shotText").value,
        });
        paintShot();
        return;
      }
      shotDraft = { ...p, endX: p.x, endY: p.y, tool };
      shotCanvas.setPointerCapture(e.pointerId);
    };
    shotCanvas.onpointermove = (e) => {
      if (!shotDraft) return;
      const p = shotPoint(e);
      shotDraft.endX = p.x;
      shotDraft.endY = p.y;
      paintShot();
    };
    shotCanvas.onpointerup = () => {
      if (!shotDraft) return;
      const s = shotDraft;
      shotDraft = null;
      if (s.tool === "crop") {
        paintShot();
        const x = Math.floor(Math.min(s.x, s.endX)),
          y = Math.floor(Math.min(s.y, s.endY)),
          w = Math.floor(Math.abs(s.endX - s.x)),
          h = Math.floor(Math.abs(s.endY - s.y));
        if (w >= 2 && h >= 2) {
          const cropped = document.createElement("canvas");
          cropped.width = w;
          cropped.height = h;
          cropped
            .getContext("2d")
            .drawImage(shotCanvas, x, y, w, h, 0, 0, w, h);
          shotBase = cropped;
          shotShapes = [];
          shotCanvas.width = w;
          shotCanvas.height = h;
        }
      } else shotShapes.push(s);
      paintShot();
    };
    byId("shotUndo").onclick = () => {
      const prior = shotUndo.pop();
      if (prior) {
        shotBase = prior.base;
        shotShapes = prior.shapes;
        shotCanvas.width = shotBase.width;
        shotCanvas.height = shotBase.height;
        paintShot();
      }
    };
    byId("exportShot").onclick = async () => {
      paintShot();
      const blob = await new Promise((r) =>
        shotCanvas.toBlob(r, "image/" + byId("shotFormat").value, 0.92),
      );
      const url = URL.createObjectURL(blob),
        a = document.createElement("a");
      a.href = url;
      a.download = `screenshot.${byId("shotFormat").value === "jpeg" ? "jpg" : "png"}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    };
    byId("saveShot").onclick = async () => {
      const status = screenshotDialog.querySelector(".feature-status");
      try {
        paintShot();
        const blob = await new Promise((r) =>
          shotCanvas.toBlob(r, "image/" + byId("shotFormat").value, 0.92),
        );
        status.textContent = "Saving image…";
        const r = await fetch("/api/screenshots", {
          method: "POST",
          headers: {
            "X-Recording-Extension":
              byId("shotFormat").value === "jpeg" ? "jpg" : "png",
            "X-Recording-Name":
              els.recordingNameInput.value.trim() || "Screenshot",
          },
          body: blob,
        });
        const data = await r.json();
        if (!r.ok) throw new Error(data.error);
        status.textContent = "Image saved privately in History.";
        await loadRecordings({ silent: true });
      } catch (e) {
        status.textContent = e.message;
      }
    };
  }
  shotCanvas.width = shotBase.width;
  shotCanvas.height = shotBase.height;
  screenshotDialog.querySelector(".feature-status").textContent =
    "Draw on the image. Redaction fills the selected pixels with solid black.";
  paintShot();
  showFeatureDialog(screenshotDialog);
};
window.openVideoEditor = async (filename) => {
  editFilename = filename;
  editRedactions = [];
  editCuts = [];
  if (!editDialog) {
    editDialog = featureDialog(
      "editDialog",
      "Edit video",
      `<p>Times are seconds in the original video. Each edit creates a separate version.</p><div class="edit-preview"><video id="editVideo" controls playsinline></video><canvas id="editMask" aria-label="Select redaction region"></canvas></div><label class="toggle-row"><span>Draw a redaction region</span><input id="drawMaskToggle" type="checkbox"></label><div class="time-row"><label class="field"><span>Keep from (seconds)</span><input id="trimStart" type="number" min="0" step="0.1" value="0"></label><label class="field"><span>Keep until (seconds)</span><input id="trimEnd" type="number" min="0" step="0.1"></label></div><div class="feature-actions"><button id="addCut" class="button button-secondary">Remove a section</button><button id="submitEdit" class="button button-primary">Create edited version</button></div><div id="editSections"></div>`,
    );
    const mask = byId("editMask");
    let draft;
    byId("drawMaskToggle").onchange = () => {
      mask.style.pointerEvents = byId("drawMaskToggle").checked
        ? "auto"
        : "none";
    };
    const point = (e) => {
      const r = mask.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
        y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
      };
    };
    mask.onpointerdown = (e) => {
      draft = point(e);
      mask.setPointerCapture(e.pointerId);
    };
    mask.onpointermove = (e) => {
      if (!draft) return;
      const p = point(e);
      paintMasks({ ...draft, endX: p.x, endY: p.y });
    };
    mask.onpointerup = (e) => {
      if (!draft) return;
      const p = point(e);
      const width = Math.abs(p.x - draft.x),
        height = Math.abs(p.y - draft.y);
      if (width > 0.005 && height > 0.005)
        editRedactions.push({
          x: Math.min(draft.x, p.x),
          y: Math.min(draft.y, p.y),
          width,
          height,
          start: 0,
          end: editDuration,
        });
      draft = null;
      renderEditSections();
      paintMasks();
    };
    byId("addCut").onclick = () => {
      editCuts.push({ start: 0, end: Math.min(1, editDuration) });
      renderEditSections();
    };
    byId("submitEdit").onclick = async () => {
      const status = editDialog.querySelector(".feature-status");
      byId("submitEdit").disabled = true;
      try {
        let job = await featureRequest(
          `/api/recordings/${editFilename}/edits`,
          jsonRequest({
            start: Number(byId("trimStart").value),
            end: Number(byId("trimEnd").value),
            cuts: editCuts,
            redactions: editRedactions,
          }),
        );
        status.textContent = "Edit queued. You can close this panel.";
        do {
          await new Promise((r) => setTimeout(r, 1000));
          job = await featureRequest("/api/jobs/" + job.id);
          status.textContent =
            job.status === "processing"
              ? "Creating edited version…"
              : "Edit queued…";
        } while (["queued", "processing"].includes(job.status));
        if (job.status !== "ready") throw new Error(job.error);
        status.textContent = "Edited version saved in History.";
        await loadRecordings({ silent: true });
      } catch (e) {
        status.textContent = e.message;
      } finally {
        byId("submitEdit").disabled = false;
      }
    };
  }
  byId("editVideo").src = `/api/recordings/${filename}/media`;
  byId("trimStart").value = "0";
  byId("trimEnd").value = "";
  byId("submitEdit").disabled = true;
  editDialog.querySelector(".feature-status").textContent = "Inspecting video…";
  byId("drawMaskToggle").checked = false;
  byId("editMask").style.pointerEvents = "none";
  showFeatureDialog(editDialog);
  const v = byId("editVideo");
  try {
    const [info] = await Promise.all([
      featureRequest(`/api/recordings/${filename}/info`),
      new Promise((r, no) => {
        v.onloadedmetadata = r;
        v.onerror = () => no(new Error("Video unavailable"));
        if (v.readyState >= 1) r();
      }),
    ]);
    editDuration = info.duration;
    byId("trimEnd").value = editDuration.toFixed(3);
    byId("editMask").width = v.videoWidth;
    byId("editMask").height = v.videoHeight;
    renderEditSections();
    paintMasks();
    byId("submitEdit").disabled = false;
    editDialog.querySelector(".feature-status").textContent = "";
  } catch (e) {
    editDialog.querySelector(".feature-status").textContent = e.message;
  }
};
function paintMasks(draft) {
  const canvas = byId("editMask"),
    ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  for (const r of [
    ...editRedactions,
    ...(draft
      ? [
          {
            x: Math.min(draft.x, draft.endX),
            y: Math.min(draft.y, draft.endY),
            width: Math.abs(draft.endX - draft.x),
            height: Math.abs(draft.endY - draft.y),
          },
        ]
      : []),
  ])
    ctx.fillRect(
      r.x * canvas.width,
      r.y * canvas.height,
      r.width * canvas.width,
      r.height * canvas.height,
    );
}
function renderEditSections() {
  const host = byId("editSections");
  host.replaceChildren();
  for (const [label, items] of [
    ["Remove section", editCuts],
    ["Redaction", editRedactions],
  ])
    items.forEach((item, i) => {
      const row = document.createElement("div");
      row.className = "time-row";
      const title = document.createElement("strong");
      title.textContent = `${label} ${i + 1}`;
      row.append(title);
      for (const key of ["start", "end"]) {
        const label = document.createElement("label");
        label.className = "field";
        label.textContent =
          key === "start" ? "From (seconds)" : "Until (seconds)";
        const input = document.createElement("input");
        input.type = "number";
        input.step = ".1";
        input.min = "0";
        input.max = editDuration;
        input.value = item[key];
        input.oninput = () => (item[key] = Number(input.value));
        label.append(input);
        row.append(label);
      }
      const button = document.createElement("button");
      button.className = "icon-button";
      button.textContent = "×";
      button.setAttribute("aria-label", "Remove " + label.toLowerCase());
      button.onclick = () => {
        items.splice(i, 1);
        renderEditSections();
        paintMasks();
      };
      row.append(button);
      host.append(row);
    });
}
window.showTranscript = async (filename) => {
  if (!transcriptDialog) {
    transcriptDialog = featureDialog(
      "transcriptDialog",
      "Search transcript",
      `<video id="transcriptVideo" controls playsinline class="shared-media"></video><label class="field"><span>Find words</span><input id="transcriptSearch" type="search"></label><div class="feature-actions" id="transcriptFormats"></div><button id="regenerateTranscript" class="button button-secondary">Regenerate transcript</button><div id="transcriptSegments"></div>`,
    );
  }
  showFeatureDialog(transcriptDialog);
  byId("transcriptVideo").src = `/api/recordings/${filename}/media`;
  const r = await featureRequest(`/api/recordings/${filename}/transcript.json`);
  const render = () => {
    const host = byId("transcriptSegments");
    host.replaceChildren();
    const query = byId("transcriptSearch").value.toLowerCase();
    for (const s of r.segments.filter((s) =>
      s.text.toLowerCase().includes(query),
    )) {
      const button = document.createElement("button");
      button.className = "transcript-segment";
      button.textContent = `${formatDuration(s.start * 1000)}  ${s.text}`;
      button.onclick = () => {
        byId("transcriptVideo").currentTime = s.start;
        byId("transcriptVideo").play();
      };
      host.append(button);
    }
    if (!r.segments.length) host.textContent = r.text;
  };
  byId("transcriptSearch").value = "";
  byId("transcriptSearch").oninput = render;
  render();
  byId("transcriptFormats").replaceChildren();
  for (const fmt of ["docx", "srt", "vtt", "md"]) {
    const a = document.createElement("a");
    a.className = "button button-secondary";
    a.href = `/api/recordings/${filename}/transcript.${fmt}`;
    a.textContent = fmt === "docx" ? "Word" : fmt.toUpperCase();
    a.download = "";
    byId("transcriptFormats").append(a);
  }
  byId("regenerateTranscript").onclick = async () => {
    if (
      !confirm(
        "Regenerate this transcript? This sends the video to the transcription provider again.",
      )
    )
      return;
    try {
      await featureRequest(
        `/api/recordings/${filename}/transcript?regenerate=1`,
        { method: "POST" },
      );
      await loadRecordings({ silent: true });
      transcriptDialog.close();
      await showTranscript(filename);
    } catch (e) {
      transcriptDialog.querySelector(".feature-status").textContent = e.message;
    }
  };
};
window.updateFeatureControls = () => {
  if (!window.RecordingStore || !byId("resultShareButton")) return;
  const busy = !!(state.recorder || state.isPreparing || state.isUploading || state.isChoosingSource || state.isImporting),
    mode = byId("captureMode").value;
  for (const id of [
    "captureMode",
    "presetSelect",
    "resolutionSelect",
    "saveDestination",
  ])
    byId(id).disabled = busy;
  byId("screenshotButton").disabled = !state.sourceReady || busy;
  byId("testRecordingButton").disabled =
    !state.sourceReady || busy || mode === "screenshot";
  els.recordButton.hidden = mode === "screenshot";
  byId("desktopControlsButton").hidden = mode === "screenshot";
  els.pauseButton.hidden = mode === "screenshot";
  els.stopButton.hidden = mode === "screenshot";
  byId("resultShareButton").disabled =
    !state.lastRecording || busy || state.isUploading;
  if (byId("resultAIButton")) {
    byId("resultAIButton").disabled = !state.lastRecording || busy;
    byId("resultAIButton").title = state.lastRecording ? "Open AI Assistant" : "Save online to use the AI assistant";
  }
  byId("resultEditButton").disabled =
    !state.lastRecording || busy || state.lastRecording.mediaType === "image";
  byId("resultTranscriptButton").hidden =
    state.lastRecording?.transcript?.status !== "ready";
  if (!byId("controlBarToggle").checked) els.floatingRecorder.hidden = true;
  byId("recoveryNotice").hidden = busy || !byId("recoverySelect").options.length;
  for (const id of ["recoverButton", "discardRecoveryButton", "recoverySelect"])
    byId(id).disabled = busy;
};
document.addEventListener("DOMContentLoaded", async () => {
  if (byId("settingsButton")) byId("settingsButton").onclick = openContactSettings;
  byId("resultShareButton").onclick = () =>
    state.lastRecording && openShare(state.lastRecording.filename);
  byId("resultEditButton").onclick = () =>
    state.lastRecording && openVideoEditor(state.lastRecording.filename);
  byId("resultTranscriptButton").onclick = () =>
    state.lastRecording && showTranscript(state.lastRecording.filename);
  byId("screenshotButton").onclick = takeScreenshot;
  byId("captureMode").onchange = () => {
    resetAll();
    els.cameraToggle.checked = false;
    els.systemAudioToggle.checked = byId("captureMode").value !== "camera";
    setControls();
  };
  const estimate = () => {
    byId("sizeEstimate").textContent =
      `Estimated ${(((Number(els.bitrateSelect.value) + 128000) * 60) / 8 / 1024 ** 2).toFixed(1)} MB/min · source aspect ratio preserved`;
  };
  byId("presetSelect").onchange = () => {
    const p = {
      documents: [24, 2500000],
      demo: [30, 4000000],
      motion: [60, 8000000],
    }[byId("presetSelect").value];
    if (p) {
      els.frameRateSelect.value = p[0];
      els.bitrateSelect.value = p[1];
      byId("resolutionSelect").value = "1080";
      estimate();
    }
  };
  for (const el of [els.frameRateSelect, els.bitrateSelect])
    el.addEventListener("change", () => {
      byId("presetSelect").value = "custom";
      estimate();
    });
  estimate();
  byId("controlBarToggle").onchange = setControls;
  for (const kind of ["mic", "system"])
    byId(kind + "Volume").oninput = () => {
      for (const node of state.audioNodes || [])
        if (node.kind === kind)
          node.gain.gain.value = Number(byId(kind + "Volume").value);
    };
  setInterval(() => {
    for (const kind of ["mic", "system"]) byId(kind + "Meter").value = 0;
    for (const node of state.audioNodes || []) {
      if (state.audioContext?.state !== "running") continue;
      node.analyser.getByteTimeDomainData(node.data);
      const rms = Math.sqrt(
        node.data.reduce((sum, x) => sum + ((x - 128) / 128) ** 2, 0) /
          node.data.length,
      );
      byId(node.kind + "Meter").value = Math.min(1, rms * 4);
    }
  }, 200);
  byId("testRecordingButton").onclick = async () => {
    const countdown = els.countdownSelect.value;
    els.countdownSelect.value = "0";
    await startRecording();
    els.countdownSelect.value = countdown;
    if (state.recorder) setTimeout(stopRecording, 3000);
  };
  const search = document.createElement("input");
  search.id = "historySearch";
  search.type = "search";
  search.placeholder = "Search by name or transcript";
  search.setAttribute("aria-label", "Search History");
  let searchTimer;
  search.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadRecordings(), 250);
  };
  (byId("librarySearchSlot") || els.recordingsList.parentElement).append(search);
  const more = document.createElement("button");
  more.id = "loadMoreHistory";
  more.className = "button button-secondary";
  more.textContent = "Load more";
  more.hidden = true;
  more.onclick = async () => {
    const data = await featureRequest(
      `/api/recordings?limit=30&cursor=${encodeURIComponent(state.nextCursor)}&q=${encodeURIComponent(search.value)}`,
    );
    state.recordings.push(...data.recordings);
    state.nextCursor = data.nextCursor;
    more.hidden = !data.nextCursor;
    renderRecordings();
  };
  els.recordingsList.after(more);
  window.addEventListener("beforeunload", (e) => {
    if (state.recorder || state.isUploading || state.isImporting) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  try {
    navigator.storage?.persist?.();
    const session = await featureRequest("/api/auth/session");
    const owner = session.user?.email || "local@localhost";
    const saved = await RecordingStore.list(owner, { recoverableOnly: true });
    if (saved.length) {
      let latest = saved[0];
      const select = byId("recoverySelect");
      for (const s of saved) {
        const option = document.createElement("option");
        option.value = s.id;
        option.textContent = `${s.name} · ${new Date(s.createdAt).toLocaleString()}`;
        select.append(option);
      }
      select.onchange = () => {
        latest = saved.find((s) => s.id === select.value);
        byId("recoveryText").textContent =
          `${formatBytes(latest.bytes)} · Local browser copy. Recover to download or save online.`;
      };
      byId("recoveryNotice").hidden = false;
      select.onchange();
      const removeOption = (id) => {
        const at = saved.findIndex((s) => s.id === id);
        if (at === -1) return;
        saved.splice(at, 1);
        [...select.options].find(option => option.value === id)?.remove();
        if (saved.length) {
          latest = saved[0];
          select.value = latest.id;
          select.onchange();
        } else byId("recoveryNotice").hidden = true;
      };
      window.onRecordingSaved = removeOption;
      byId("recoverButton").onclick = async () => {
        state.lastRecording = null;
        state.lastShareUrl = "";
        els.shareBox.hidden = true;
        els.shareLinkInput.value = "";
        els.uploadStatus.textContent = "";
        els.transcriptStatus.textContent = "";
        state.recoveryId = latest.id;
        if (state.lastObjectUrl) URL.revokeObjectURL(state.lastObjectUrl);
        state.lastBlob = await finalizeBrowserBlob(
          await RecordingStore.blob(latest.id),
          latest.durationMs,
        );
        state.lastDisplayName = latest.name;
        state.lastExtension = latest.extension;
        state.lastFilename =
          sanitizeFilenamePart(latest.name) + "." + latest.extension;
        state.lastObjectUrl = URL.createObjectURL(state.lastBlob);
        els.downloadLink.href = state.lastObjectUrl;
        els.downloadLink.download = state.lastFilename;
        els.downloadLink.removeAttribute("aria-disabled");
        state.lastMediaType = latest.mediaType === "image" || latest.mimeType?.startsWith("image/") ? "image" : "video";
        renderRecordedMedia(state.lastObjectUrl, state.lastMediaType);
        els.resultPanel.hidden = false;
        els.resultMeta.textContent = `Recovered ${formatBytes(state.lastBlob.size)} · ${latest.width} x ${latest.height}`;
        removeOption(latest.id);
        byId("recoveryNotice").hidden = true;
        setStatus("Recording recovered");
        setControls();
      };
      byId("discardRecoveryButton").onclick = async () => {
        await RecordingStore.remove(latest.id);
        removeOption(latest.id);
      };
    }
  } catch (e) {
    setStatus(
      "Browser recovery storage unavailable. Recording requires browser storage.",
    );
  }
  updateFeatureControls();
});
