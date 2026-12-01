// Sharing a whole collection: one share link per recording, made with the same
// service worker request as sharing a single recording (it saves the recording
// online first when needed), and a text with all links to copy and send.

const nameOf = recording => recording.name || recording.displayName || "";
const PUBLIC_LINK = "Hat schon einen Link für jeden. Ändere ihn einzeln unter „Online teilen…“.";

// A link made before is used again when it has the same access and has not expired.
export function reusableLink(recording, provider, scope, now = Date.now()) {
  const copy = recording.cloud?.[provider];
  if (!copy?.shareUrl || copy.scope !== scope) return "";
  if (copy.expiresAt && Date.parse(copy.expiresAt) <= now) return "";
  return copy.shareUrl;
}

// One after another, so a large collection does not upload everything at once.
// `current` returns the recording as it is now, or nothing when it was deleted or
// moved out of the collection meanwhile; such recordings are skipped.
export async function shareCollection({ api, recordings, provider, scope, now = Date.now(), onProgress = () => {}, current = async recording => recording }) {
  const links = [], failures = [], skipped = [];
  let done = 0;
  for (const recording of recordings) {
    const latest = await current(recording);
    if (!latest) skipped.push(recording.id);
    else {
      const entry = { id: latest.id, name: nameOf(latest) };
      try {
        // Asking for organization access does not take back a link that anyone can open.
        const copy = latest.cloud?.[provider];
        if (scope === "organization" && copy?.shareUrl && copy.scope === "anyone") throw new Error(PUBLIC_LINK);
        const url = reusableLink(latest, provider, scope, now) || (await api("CREATE_CLOUD_LINK", { id: latest.id, provider, scope })).url;
        if (!url) throw new Error("Kein Link erhalten.");
        links.push({ ...entry, url });
      } catch (error) {
        failures.push({ ...entry, error: error.message });
      }
    }
    onProgress(++done, recordings.length);
  }
  return { links, failures, skipped };
}

export const collectionShareText = (name, links) =>
  `${name}\n\n${links.map(link => `${link.name || "Aufnahme"}: ${link.url}`).join("\n")}`;

const count = n => n === 1 ? "1 Aufnahme" : `${n} Aufnahmen`;

// The dialog behind "Sammlung teilen…" on a collection in the sidebar. A running
// share belongs to its collection, not to the dialog: closing and opening again
// shows the same run instead of starting a second one.
export function createCollectionShare({ api, element, icon, showIcons, providers, translate = text => text, errorText = error => error.message,
  collection, members, collectionIdOf, reload, connect }) {
  // Running shares, and the last finished one per collection until its dialog closes.
  const jobs = new Map(), results = new Map();
  let shown = null;

  function radios(name, legend, options, value) {
    const set = element("fieldset", "collection-share-choice");
    set.append(element("legend", "", legend));
    options.forEach(([optionValue, label], index) => {
      const wrap = element("label", "collection-share-option");
      const input = element("input");
      Object.assign(input, { type: "radio", name, value: optionValue, checked: value ? value === optionValue : index === 0 });
      wrap.append(input, element("span", "", label));
      set.append(wrap);
    });
    return set;
  }

  async function run(id, provider, scope, job) {
    const providerName = providers().find(entry => entry.id === provider)?.name || provider;
    try {
      // Signing in must start inside the click, before anything else is awaited.
      await connect(provider).catch(error => { throw new Error(errorText(error, providerName)); });
      const { features } = await api("CLOUD_SHARING_FEATURES", { provider }).catch(() => ({}));
      // Checked before anything is saved online.
      if (scope === "organization" && features?.organization === false)
        throw new Error("Dein Konto kann keine Links nur für die Organisation erstellen. Wähle „Jeder mit dem Link“.");
      job.total = members(id).length;
      job.result = await shareCollection({ api, recordings: members(id), provider, scope,
        onProgress: done => { job.done = done; update(id); },
        current: async recording => {
          if (job.cancelled) return null;
          const { recordings = [] } = await api("GET_RECORDINGS").catch(() => ({}));
          const latest = recordings.find(entry => entry.id === recording.id);
          return latest && collectionIdOf(latest) === id ? latest : null;
        } });
      await reload();
    } catch (error) {
      job.error = translate(error.message);
    } finally {
      jobs.delete(id);
      results.set(id, job);
      job.running = false;
      update(id);
    }
  }

  function update(id) { if (shown?.id === id) shown.render(); }

  function open(id) {
    const dialog = element("dialog", "cleanup-dialog collection-share");
    dialog.setAttribute("aria-labelledby", "collectionShareTitle");
    const head = element("div", "share-dialog-head");
    const title = element("h2", "");
    title.id = "collectionShareTitle";
    const close = element("button", "ib");
    close.type = "button";
    close.setAttribute("aria-label", "Schließen");
    close.title = "Schließen";
    close.append(icon("x", "i18"));
    close.onclick = () => dialog.close();
    head.append(title, close);
    const body = element("div", "collection-share-body");
    const status = element("p", "status");
    status.setAttribute("role", "status");
    dialog.append(head, body);
    function render() {
      const target = collection(id);
      if (!target) { dialog.close(); return; }
      title.textContent = `„${target.name}“ teilen`;
      const job = jobs.get(id) || results.get(id);
      const list = members(id), available = providers();
      if (!job && !list.length) { body.replaceChildren(element("p", "cleanup-intro", "Diese Sammlung ist leer.")); return; }
      if (!available.length) { body.replaceChildren(element("p", "cleanup-intro", "Richte zuerst OneDrive oder Google Drive unter Einstellungen → Online-Speicher ein.")); return; }
      const running = Boolean(job?.running);
      const where = radios("collectionShareProvider", "Speichern in", available.map(provider => [provider.id, provider.name]), job?.provider);
      const who = radios("collectionShareScope", "Wer den Link öffnen kann", [["anyone", "Jeder mit dem Link"], ["organization", "Nur meine Organisation"]], job?.scope);
      for (const input of [...where.querySelectorAll("input"), ...who.querySelectorAll("input")]) input.disabled = running;
      const start = element("button", "button primary", `Links erstellen (${count(list.length)})`);
      start.type = "button";
      start.disabled = running || !list.length;
      start.onclick = () => {
        const next = { provider: where.querySelector("input:checked").value, scope: who.querySelector("input:checked").value, running: true, done: 0, total: list.length };
        jobs.set(id, next);
        results.delete(id);
        render();
        void run(id, next.provider, next.scope, next);
      };
      status.textContent = running ? `${job.done} von ${job.total || list.length}…` : job?.error || "";
      const result = element("div", "collection-share-result");
      const { links = [], failures = [] } = (!running && job?.result) || {};
      if (links.length) {
        const text = element("textarea", "collection-share-links");
        Object.assign(text, { readOnly: true, rows: Math.min(10, links.length + 3), value: collectionShareText(target.name, links) });
        text.setAttribute("aria-label", "Links");
        const copy = element("button", "button secondary", "Kopieren");
        copy.type = "button";
        copy.onclick = async () => {
          try { await navigator.clipboard.writeText(text.value); status.textContent = "Links kopiert."; }
          catch { text.select(); status.textContent = "Kopieren ging nicht. Der Text ist markiert."; }
        };
        result.append(text, copy);
      }
      if (failures.length) {
        const failed = element("ul", "collection-share-failures");
        for (const failure of failures) {
          const item = element("li");
          const name = element("strong", "", failure.name || "Aufnahme");
          if (failure.name) name.dataset.userTitle = "";
          item.append(name, element("span", "", ` – ${translate(failure.error)}`));
          failed.append(item);
        }
        result.append(element("p", "cleanup-warning", "Nicht geteilt:"), failed);
      }
      const focused = body.contains(document.activeElement) && document.activeElement.textContent;
      body.replaceChildren(element("p", "cleanup-intro", `${count(list.length)} · Jede bekommt einen eigenen Link. Was noch nicht online ist, wird dort gespeichert.`),
        where, who, start, status, result);
      showIcons(body);
      if (focused) [...body.querySelectorAll("button")].find(button => button.textContent === focused)?.focus();
    }

    dialog.addEventListener("close", () => {
      dialog.remove();
      if (shown?.dialog === dialog) shown = null;
      results.delete(id);
      // Back to the collection's share button, which may have been drawn again meanwhile.
      document.querySelector(`.collection-item[data-collection-id="${CSS.escape(id)}"] .collection-share-button`)?.focus();
    });
    shown = { id, dialog, render };
    render();
    document.body.append(dialog);
    showIcons(dialog);
    if (dialog.isConnected) dialog.showModal();
  }

  // The sidebar was drawn again: the open dialog follows a renamed collection,
  // closes for a deleted one, and a run for a deleted collection stops.
  function sync() {
    for (const [id, job] of jobs) if (!collection(id)) job.cancelled = true;
    shown?.render();
  }
  return { open, sync };
}
