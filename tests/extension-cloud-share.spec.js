import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
const BUSINESS = { account: "business", domain: "firma.de", organization: true, link: { expiry: true, blockDownload: true }, people: { expiry: false, blockDownload: false } };
const PERSONAL = { account: "personal", domain: "", organization: false, link: { expiry: false, blockDownload: false }, people: { expiry: false, blockDownload: false } };
const WORKSPACE = { account: "workspace", domain: "firma.de", organization: true, link: { expiry: false, blockDownload: true }, people: { expiry: true, blockDownload: true } };
const KLAUS = { name: "Klaus Berater", email: "klaus@gmail.com" };
const PAT = { name: "Pat Kollege", email: "pat@firma.de" };

// The share panel on its own page; the service worker and chrome.storage are simulated.
// features: what CLOUD_SHARING_FEATURES answers; invite: extra fields for CLOUD_INVITE.
// recording: the stored recording; with a share link the panel opens without uploading.
// both: offer OneDrive and Google Drive; featureGates: hold each provider's account check until window.__open(provider).
async function sharePanel(page, { provider = "onedrive", features = BUSINESS, contacts = [KLAUS, PAT], invite = {}, theme = "light", recording = { id: "rec1" }, slowFeatures = false, both = false, inviteError = "" } = {}) {
  await page.route("**/share-ui/**", async route => {
    const name = new URL(route.request().url()).pathname.slice("/share-ui/".length);
    if (name === "host.html") return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="de" data-theme="${theme}"><head><meta charset="utf-8">
      <link rel="stylesheet" href="editor.css"><link rel="stylesheet" href="cloud-share.css"></head>
      <body><main id="host" style="max-width:560px;margin:24px auto;padding:0 16px"></main>
      <script type="module">
        import { createCloudShare } from "./cloud-share.js";
        const providers = ${both ? '[{ id: "onedrive", name: "OneDrive" }, { id: "gdrive", name: "Google Drive" }]' : `[{ id: "${provider}", name: "${provider === "gdrive" ? "Google Drive" : "OneDrive"}" }]`};
        // The menu keeps one recording object and makes a new panel when "Online teilen" opens again.
        const recording = ${JSON.stringify(recording)};
        window.__reopen = () => document.getElementById("host").replaceChildren(createCloudShare({ recording, providers, api: window.fakeApi }));
        window.__reopen();
      </script></body></html>` });
    const type = { js: "text/javascript", css: "text/css", png: "image/png", svg: "image/svg+xml", woff2: "font/woff2" }[name.split(".").pop()];
    if (!type || !/^[a-z\d./-]+$/i.test(name) || name.includes("..")) return route.abort();
    await route.fulfill({ contentType: type, body: await readFile(new URL(name, extension)) });
  });
  await page.addInitScript(({ provider, features, contacts, invite, slowFeatures, both, inviteError }) => {
    if (slowFeatures) window.__featuresLoaded = new Promise(resolve => { window.__loadFeatures = resolve; });
    const gates = {}, release = {};
    if (both) for (const id of ["onedrive", "gdrive"]) gates[id] = new Promise(resolve => { release[id] = resolve; });
    window.__open = id => release[id]();
    const store = { shareContacts: contacts };
    window.__store = store;
    window.__messages = [];
    window.__clipboard = [];
    let links = 0;
    const item = { itemId: "item1", webUrl: "https://files.example/item1" };
    const handlers = {
      CLOUD_STATUS: () => ({ providers: Object.fromEntries(["onedrive", "gdrive"].map(id => [id, { connected: true, folder: { id: "f1", name: "Videos" } }])) }),
      UPLOAD_TO_CLOUD: () => ({ item }),
      // window.__featuresLoaded can hold the answer back, like a slow account check.
      CLOUD_SHARING_FEATURES: async ({ provider: id }) => {
        await window.__featuresLoaded; await gates[id];
        return { features: both ? (id === "gdrive" ? { account: "workspace", domain: "firma.de", organization: true, link: { expiry: false, blockDownload: true }, people: { expiry: true, blockDownload: true } }
          : { account: "personal", domain: "", organization: false, link: { expiry: false, blockDownload: false }, people: { expiry: false, blockDownload: false } }) : features };
      },
      CREATE_CLOUD_LINK: () => ({ url: `https://files.example/link${++links}`, item }),
      CLOUD_INVITE: ({ recipients }) => { if (inviteError) throw new Error(inviteError); return { url: item.webUrl, item, invited: recipients, failed: [], ...invite }; },
    };
    window.fakeApi = async (type, values = {}) => {
      window.__messages.push({ type, ...values });
      if (!handlers[type]) throw new Error(`Unerwartet: ${type}`);
      return structuredClone(await handlers[type](values));
    };
    // window.__setLanguage switches the interface language, as the settings do.
    const storageListeners = [];
    window.__setLanguage = value => {
      store.captureDeskLanguage = value;
      for (const listener of storageListeners) listener({ captureDeskLanguage: { newValue: value } }, "local");
    };
    window.chrome = { permissions: { request: async () => true }, storage: { local: {
      get: async key => ({ [key]: structuredClone(store[key]) }),
      set: async values => { Object.assign(store, structuredClone(values)); },
    }, onChanged: { addListener: listener => storageListeners.push(listener) } } };
    // Records both clipboard paths; Safari only accepts the ClipboardItem one inside the click.
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async text => { window.__clipboard.push({ via: "writeText", text }); },
      write: async items => { window.__clipboard.push({ via: "write", text: await (await items[0].getType("text/plain")).text() }); },
    } });
  }, { provider, features, contacts, invite, slowFeatures, both, inviteError });
  await page.goto("/share-ui/host.html");
  if (!recording.cloud?.[provider]?.shareUrl) await page.getByRole("button", { name: provider === "gdrive" ? "In Google Drive speichern" : "In OneDrive speichern" }).click();
  await expect(page.getByRole("radiogroup", { name: "Wer darf es öffnen?" })).toBeVisible();
}
const messages = (page, type) => page.evaluate(type => window.__messages.filter(message => message.type === type), type);
const people = page => page.getByRole("combobox", { name: "Personen hinzufügen" });
const suggestions = page => page.getByRole("listbox", { name: "Vorschläge" }).getByRole("option");

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== "chromium", "The Chrome extension runs in Chromium.");
});

test("two letters suggest a saved contact with name and address, Enter adds it as a chip marked external", async ({ page }) => {
  await sharePanel(page);
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await people(page).fill("kl");
  await expect(suggestions(page)).toHaveCount(1);
  await expect(suggestions(page).first()).toContainText("Klaus Berater");
  await expect(suggestions(page).first()).toContainText("klaus@gmail.com");
  await expect(suggestions(page).first()).toContainText("Extern");
  await people(page).press("Enter");
  const chip = page.locator(".share-chip");
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText("Klaus Berater");
  await expect(chip).toContainText("Extern");
  await expect(people(page)).toHaveValue("");
  await people(page).fill("pat");
  await expect(suggestions(page).first()).toContainText("Pat Kollege");
  await expect(suggestions(page).first()).not.toContainText("Extern");
});

test("a new full address is offered first as an invitation, a saved one comes before names that only contain it", async ({ page }) => {
  await sharePanel(page, { contacts: [{ name: "Vertretung für klaus@gmail.com", email: "vertretung@firma.de" }, KLAUS] });
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await people(page).fill("neu@example.org");
  await expect(suggestions(page).first()).toHaveText(/neu@example\.org einladen/);
  await people(page).fill("klaus@gmail.com");
  await expect(suggestions(page)).toHaveCount(2);
  await expect(suggestions(page).first()).toContainText("Klaus Berater");
  await expect(suggestions(page).first()).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("option", { name: /einladen/ })).toHaveCount(0);
  await people(page).press("Enter");
  await expect(page.locator(".share-chip")).toContainText("Klaus Berater");
});

test("arrow keys move the highlight, Escape closes the list, Backspace removes the last chip", async ({ page }) => {
  await sharePanel(page, { contacts: [KLAUS, { name: "Klara Neumann", email: "klara@firma.de" }] });
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await people(page).fill("kl");
  await expect(suggestions(page)).toHaveCount(2);
  await people(page).press("ArrowDown");
  await expect(suggestions(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(people(page)).toHaveAttribute("aria-activedescendant", await suggestions(page).nth(1).getAttribute("id"));
  await people(page).press("ArrowUp");
  await expect(suggestions(page).first()).toHaveAttribute("aria-selected", "true");
  await people(page).press("ArrowDown");
  // Contacts are sorted by name: Klara, then Klaus.
  await people(page).press("Enter");
  await expect(page.locator(".share-chip")).toContainText("Klaus Berater");
  await people(page).fill("kl");
  await people(page).press("Escape");
  await expect(page.getByRole("listbox", { name: "Vorschläge" })).toBeHidden();
  await expect(people(page)).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("radiogroup", { name: "Wer darf es öffnen?" })).toBeVisible();
  await people(page).fill("");
  await people(page).press("Backspace");
  await expect(page.locator(".share-chip")).toHaveCount(0);
});

test("after Escape, Enter takes the typed text instead of the hidden suggestion", async ({ page }) => {
  await sharePanel(page);
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await people(page).fill("kl");
  await people(page).press("ArrowDown");
  await people(page).press("Escape");
  await expect(people(page)).not.toHaveAttribute("aria-activedescendant", /.+/);
  await people(page).press("Enter");
  await expect(page.locator(".share-chip")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("„kl“ ist keine gültige E-Mail-Adresse.");
});

test("an invalid address is refused and a chip can be removed with its button", async ({ page }) => {
  await sharePanel(page);
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await people(page).fill("klaus@web");
  await people(page).press("Enter");
  await expect(page.locator(".share-chip")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("„klaus@web“ ist keine gültige E-Mail-Adresse.");
  await people(page).fill("klaus@gmail.com");
  await people(page).press("Enter");
  await page.getByRole("button", { name: "Klaus Berater entfernen" }).click();
  await expect(page.locator(".share-chip")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Einladen" })).toBeDisabled();
});

test("inviting sends the people and the message to the provider and saves new addresses without renaming contacts", async ({ page }) => {
  await sharePanel(page);
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await people(page).fill("kl");
  await people(page).press("Enter");
  await people(page).fill("neu@example.org");
  await people(page).press("Enter");
  await page.getByLabel("Nachricht (optional)").fill("Bitte bis Freitag ansehen.");
  await page.getByRole("button", { name: "2 Personen einladen" }).click();
  await expect(page.getByRole("status")).toHaveText("Microsoft hat 2 Personen eine Einladung geschickt. Nur sie können den Link öffnen.");
  expect(await messages(page, "CLOUD_INVITE")).toEqual([{ type: "CLOUD_INVITE", id: "rec1", provider: "onedrive",
    recipients: ["klaus@gmail.com", "neu@example.org"], message: "Bitte bis Freitag ansehen." }]);
  await expect(page.getByLabel("Freigabelink")).toHaveValue("https://files.example/item1");
  expect(await page.evaluate(() => window.__store.shareContacts)).toEqual([KLAUS, PAT, { name: "", email: "neu@example.org" }]);
  await expect(page.locator(".share-chip")).toHaveCount(0);
  await expect(page.getByLabel("Nachricht (optional)")).toHaveValue("");
});

test("a provider that refuses some invitations names the people who got none", async ({ page }) => {
  await sharePanel(page, { provider: "gdrive", features: WORKSPACE, invite: { invited: ["klaus@gmail.com"], failed: ["petra@example.org"] } });
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  for (const email of ["klaus@gmail.com", "petra@example.org"]) { await people(page).fill(email); await people(page).press("Enter"); }
  await page.getByRole("button", { name: "2 Personen einladen" }).click();
  await expect(page.getByRole("status")).toHaveText("Google hat 1 Person eine Einladung geschickt. Nicht eingeladen: petra@example.org.");
  expect(await page.evaluate(() => window.__store.shareContacts.map(contact => contact.email))).toEqual(["klaus@gmail.com", "pat@firma.de"]);
});

test("Copy link creates a link with the current settings and copies it in one click", async ({ page }) => {
  await sharePanel(page);
  await expect(page.getByLabel("Freigabelink")).toBeHidden();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).toHaveText("Link erstellt und kopiert.");
  expect(await page.evaluate(() => window.__clipboard)).toEqual([{ via: "write", text: "https://files.example/link1" }]);
  expect(await messages(page, "CREATE_CLOUD_LINK")).toEqual([{ type: "CREATE_CLOUD_LINK", id: "rec1", provider: "onedrive", scope: "anyone" }]);
  await expect(page.getByLabel("Freigabelink")).toHaveValue("https://files.example/link1");
  // The same settings reuse the link; a changed setting makes a new one.
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).toHaveText("Link kopiert.");
  expect(await messages(page, "CREATE_CLOUD_LINK")).toHaveLength(1);
  await page.getByRole("radio", { name: "7 Tage" }).check();
  await page.getByRole("switch", { name: "Downloads sperren" }).check();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByLabel("Freigabelink")).toHaveValue("https://files.example/link2");
  const [, changed] = await messages(page, "CREATE_CLOUD_LINK");
  expect(changed).toMatchObject({ scope: "anyone", blockDownload: true });
  expect(Date.parse(changed.expiresAt) - Date.now()).toBeGreaterThan(6.9 * 86400000);
  await expect.poll(() => page.evaluate(() => window.__clipboard.at(-1).text)).toBe("https://files.example/link2");
});

test("for selected people Copy link copies the file link without sending invitations", async ({ page }) => {
  await sharePanel(page);
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).toHaveText("Link kopiert. Nur Personen, die du eingeladen hast, können ihn öffnen.");
  expect(await page.evaluate(() => window.__clipboard.at(-1).text)).toBe("https://files.example/item1");
  expect(await messages(page, "CLOUD_INVITE")).toHaveLength(0);
  expect(await messages(page, "CREATE_CLOUD_LINK")).toHaveLength(0);
});

test("a OneDrive work account offers expiry and download block for links and explains why invitations cannot", async ({ page }) => {
  await sharePanel(page);
  await expect(page.getByRole("radio", { name: /Nur meine Organisation/ })).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Ablaufdatum" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Nie" })).toBeChecked();
  await expect(page.getByRole("switch", { name: "Downloads sperren" })).toBeVisible();
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await expect(page.getByRole("radiogroup", { name: "Ablaufdatum" })).toBeHidden();
  await expect(page.getByRole("switch", { name: "Downloads sperren" })).toBeHidden();
  await expect(page.locator(".cloud-share-note")).toHaveText("OneDrive kann bei Einladungen weder ein Ablaufdatum setzen noch Downloads sperren. Wähle dafür einen Link.");
});

test("a personal OneDrive hides the organization choice and explains the missing link settings", async ({ page }) => {
  await sharePanel(page, { features: PERSONAL });
  await expect(page.getByRole("radio", { name: /Nur meine Organisation/ })).toHaveCount(0);
  await expect(page.getByRole("radiogroup", { name: "Ablaufdatum" })).toBeHidden();
  await expect(page.getByRole("switch", { name: "Downloads sperren" })).toBeHidden();
  await expect(page.locator(".cloud-share-note")).toHaveText("Ablaufdatum und Download-Sperre gibt es bei OneDrive nur mit Microsoft 365 Business.");
});

test("Google Drive blocks downloads for the whole file and sets an expiry only for invited people", async ({ page }) => {
  await sharePanel(page, { provider: "gdrive", features: WORKSPACE });
  await expect(page.getByRole("radiogroup", { name: "Ablaufdatum" })).toBeHidden();
  await expect(page.getByRole("switch", { name: "Downloads sperren" })).toBeVisible();
  await expect(page.locator(".cloud-share-note")).toHaveText("Google Drive kennt für Links kein Ablaufdatum, nur für eingeladene Personen. Die Download-Sperre gilt für alle, die die Datei sehen dürfen.");
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await expect(page.getByRole("radiogroup", { name: "Ablaufdatum" })).toBeVisible();
  await page.getByRole("radio", { name: "30 Tage" }).check();
  await page.getByRole("switch", { name: "Downloads sperren" }).check();
  await people(page).fill("klaus@gmail.com");
  await people(page).press("Enter");
  await page.getByRole("button", { name: "1 Person einladen" }).click();
  await expect(page.getByRole("status")).toContainText("Google hat 1 Person eine Einladung geschickt.");
  const [invite] = await messages(page, "CLOUD_INVITE");
  expect(invite).toMatchObject({ provider: "gdrive", recipients: ["klaus@gmail.com"], blockDownload: true });
  expect(Date.parse(invite.expiresAt) - Date.now()).toBeGreaterThan(29.9 * 86400000);
  expect("message" in invite).toBe(false);
});

test("the share panel reads well in light and dark", async ({ page }) => {
  for (const theme of ["light", "dark"]) {
    await sharePanel(page, { theme });
    await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
    await people(page).fill("kl");
    await people(page).press("Enter");
    await people(page).fill("neu@");
    await page.screenshot({ path: `artifacts/Extension-Share-People-${theme === "dark" ? "Dark" : "Light"}.png`, fullPage: true });
    const colors = await page.locator(".share-chip").evaluate(chip => ({ text: getComputedStyle(chip).color, background: getComputedStyle(chip).backgroundColor }));
    expect(colors.text).not.toBe(colors.background);
  }
});

// The contacts live only in chrome.storage of the extension.
async function contactSettings(page, contacts) {
  await page.route("**/share-options/**", async route => {
    const name = new URL(route.request().url()).pathname.slice("/share-options/".length);
    const type = { js: "text/javascript", html: "text/html", css: "text/css", png: "image/png", svg: "image/svg+xml", woff2: "font/woff2" }[name.split(".").pop()];
    if (!type || !/^[a-z\d./-]+$/i.test(name) || name.includes("..")) return route.abort();
    await route.fulfill({ contentType: type, body: await readFile(new URL(name, extension)) });
  });
  await page.addInitScript(contacts => {
    const store = { shareContacts: contacts, captureSettings: { saveDestination: "local", microphone: false } };
    window.__store = store;
    window.chrome = {
      runtime: { id: "test", sendMessage: async message => message.type === "CLOUD_STATUS" ? { ok: true, providers: {} } : { ok: true } },
      permissions: { request: async () => true },
      storage: { local: {
        get: async keys => Object.fromEntries([keys].flat().map(key => [key, structuredClone(store[key])])),
        set: async values => { Object.assign(store, structuredClone(values)); },
      } },
    };
  }, contacts);
  await page.goto("/share-options/options.html");
  await expect(page.locator("#saveButton")).toBeEnabled();
}

test("saved contacts can be renamed and deleted in the settings", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The Chrome extension settings run in Chromium.");
  await contactSettings(page, [PAT, { name: "", email: "neu@example.org" }, KLAUS]);
  const section = page.getByRole("region", { name: "Kontakte" });
  await expect(section.getByRole("listitem")).toHaveCount(3);
  await expect(section.getByRole("listitem").first()).toContainText("klaus@gmail.com");
  const unnamed = section.getByRole("listitem").filter({ hasText: "neu@example.org" });
  await unnamed.getByRole("textbox", { name: "Name für neu@example.org" }).fill("Neue Kundin");
  await unnamed.getByRole("textbox", { name: "Name für neu@example.org" }).press("Enter");
  await expect.poll(() => page.evaluate(() => window.__store.shareContacts.find(contact => contact.email === "neu@example.org").name)).toBe("Neue Kundin");
  await section.getByRole("button", { name: "Pat Kollege löschen" }).click();
  await expect(section.getByRole("listitem")).toHaveCount(2);
  expect(await page.evaluate(() => window.__store.shareContacts.map(contact => contact.email).sort())).toEqual(["klaus@gmail.com", "neu@example.org"]);
});

test("without saved contacts the settings say where contacts come from", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The Chrome extension settings run in Chromium.");
  await contactSettings(page, []);
  await expect(page.getByRole("region", { name: "Kontakte" })).toContainText("Noch keine Kontakte. Adressen, mit denen du teilst, werden hier gespeichert. Sie bleiben nur in diesem Browser.");
});

test("switching to selected people hides the earlier open link and warns that it still works", async ({ page }) => {
  await sharePanel(page, { provider: "gdrive", features: WORKSPACE });
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByLabel("Freigabelink")).toHaveValue("https://files.example/link1");
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await expect(page.getByLabel("Freigabelink")).toBeHidden();
  await people(page).fill("klaus@gmail.com");
  await people(page).press("Enter");
  await page.getByRole("button", { name: "1 Person einladen" }).click();
  await expect(page.getByRole("status")).toHaveText("Google hat 1 Person eine Einladung geschickt. Achtung: Der frühere Link „Jeder mit dem Link“ funktioniert weiterhin.");
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).toHaveText("Link kopiert. Achtung: Der frühere Link „Jeder mit dem Link“ funktioniert weiterhin.");
});

test("the invitation message and the Invite button follow a change of the interface language", async ({ page }) => {
  await sharePanel(page, { provider: "gdrive", features: WORKSPACE });
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await page.evaluate(() => window.__setLanguage("en"));
  await expect(page.getByRole("button", { name: "Invite", exact: true })).toBeVisible();
  const addPeople = page.getByRole("combobox", { name: "Add people" });
  await addPeople.fill("klaus@gmail.com");
  await addPeople.press("Enter");
  await page.getByRole("button", { name: "Invite 1 person" }).click();
  await expect(page.getByRole("status")).toHaveText("Google sent an invitation to 1 person. Note: the earlier link “Anyone with the link” still works.");
  await page.evaluate(() => window.__setLanguage("fr"));
  await expect(page.getByRole("status")).toHaveText("Google a envoyé une invitation à 1 personne. Attention : l’ancien lien « Toute personne disposant du lien » fonctionne toujours.");
  await page.evaluate(() => window.__setLanguage("de"));
  await expect(page.getByRole("status")).toHaveText("Google hat 1 Person eine Einladung geschickt. Achtung: Der frühere Link „Jeder mit dem Link“ funktioniert weiterhin.");
});

test("the Google Drive link note follows the interface language sentence by sentence", async ({ page }) => {
  await sharePanel(page, { provider: "gdrive", features: WORKSPACE });
  await page.evaluate(() => window.__setLanguage("en"));
  await expect(page.locator(".cloud-share-note")).toHaveText("Google Drive has no expiry date for links, only for invited people. The download block applies to everyone who may view the file.");
  await page.evaluate(() => window.__setLanguage("es"));
  await expect(page.locator(".cloud-share-note")).toHaveText("Google Drive no tiene fecha de caducidad para enlaces, solo para personas invitadas. El bloqueo de descarga se aplica a todas las personas que pueden ver el archivo.");
});

test("a stored open link is remembered when the panel opens again", async ({ page }) => {
  await sharePanel(page, { features: BUSINESS, recording: { id: "rec1", cloud: { onedrive: { itemId: "item1", webUrl: "https://files.example/item1",
    shareUrl: "https://files.example/item1", scope: "people", openScope: "organization" } } } });
  await expect(page.getByRole("radio", { name: /Bestimmte Personen/ })).toBeChecked();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).toHaveText("Link kopiert. Achtung: Der frühere Link „Nur meine Organisation“ funktioniert weiterhin.");
});

test("a stored Google download block stays on unless the user turns it off", async ({ page }) => {
  await sharePanel(page, { provider: "gdrive", features: WORKSPACE, recording: { id: "rec1", cloud: { gdrive: { itemId: "item1", webUrl: "https://files.example/item1",
    shareUrl: "https://files.example/link0", scope: "anyone", openScope: "anyone", blockDownload: true } } } });
  await expect(page.getByRole("switch", { name: "Downloads sperren" })).toBeChecked();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).toHaveText("Link kopiert.");
  expect(await messages(page, "CREATE_CLOUD_LINK")).toHaveLength(0);
  // People invited with the block on; turning it off later lifts it.
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await people(page).fill("klaus@gmail.com");
  await people(page).press("Enter");
  await page.getByRole("button", { name: "1 Person einladen" }).click();
  await expect(page.getByRole("status")).toContainText("Google hat 1 Person");
  await page.getByRole("switch", { name: "Downloads sperren" }).uncheck();
  await people(page).fill("pat@firma.de");
  await people(page).press("Enter");
  await page.getByRole("button", { name: "1 Person einladen" }).click();
  await expect.poll(async () => (await messages(page, "CLOUD_INVITE")).map(message => message.blockDownload)).toEqual([true, false]);
});

test("a renamed contact can be renamed back in the same field", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The Chrome extension settings run in Chromium.");
  await contactSettings(page, [KLAUS]);
  const name = page.getByRole("textbox", { name: "Name für klaus@gmail.com" });
  const stored = () => page.evaluate(() => window.__store.shareContacts[0].name);
  await name.fill("Klaus Test");
  await name.press("Enter");
  await expect.poll(stored).toBe("Klaus Test");
  await name.fill("Klaus Berater");
  await name.press("Enter");
  await expect.poll(stored).toBe("Klaus Berater");
});

const STORED_OPEN_LINK = { itemId: "item1", webUrl: "https://files.example/item1", shareUrl: "https://files.example/link0", scope: "anyone", openScope: "anyone" };

test("while the account is checked no link can be copied, and afterwards a changed choice makes a new link", async ({ page }) => {
  await sharePanel(page, { slowFeatures: true, recording: { id: "rec1", cloud: { onedrive: { ...STORED_OPEN_LINK, blockDownload: true } } } });
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeDisabled();
  await page.getByRole("radio", { name: /Nur meine Organisation/ }).check();
  await page.evaluate(() => window.__loadFeatures());
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeEnabled();
  await expect(page.getByLabel("Freigabelink")).toBeHidden();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).toHaveText("Link erstellt und kopiert.");
  expect(await messages(page, "CREATE_CLOUD_LINK")).toEqual([{ type: "CREATE_CLOUD_LINK", id: "rec1", provider: "onedrive", scope: "organization", blockDownload: true }]);
});

test("a stored link is reused only for the sharing it really has", async ({ page }) => {
  await sharePanel(page, { recording: { id: "rec1", cloud: { onedrive: { ...STORED_OPEN_LINK, expiresAt: new Date(Date.now() + 86400000).toISOString() } } } });
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeEnabled();
  // Its expiry is not one of the choices, so it is neither shown next to "Nie" nor reused.
  await expect(page.getByLabel("Freigabelink")).toBeHidden();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByLabel("Freigabelink")).toHaveValue("https://files.example/link1");
  expect(await messages(page, "CREATE_CLOUD_LINK")).toHaveLength(1);
});

test("a Google link is not reused after an invitation lifted the download block the user turns on again", async ({ page }) => {
  await sharePanel(page, { provider: "gdrive", features: WORKSPACE });
  await page.getByRole("switch", { name: "Downloads sperren" }).check();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByLabel("Freigabelink")).toHaveValue("https://files.example/link1");
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await page.getByRole("switch", { name: "Downloads sperren" }).uncheck();
  await people(page).fill("klaus@gmail.com");
  await people(page).press("Enter");
  await page.getByRole("button", { name: "1 Person einladen" }).click();
  await expect(page.getByRole("status")).toContainText("Google hat 1 Person");
  await page.getByRole("radio", { name: /Jeder mit dem Link/ }).check();
  // Neither the file nor the choice blocks downloads now, so the link still fits.
  await expect(page.getByLabel("Freigabelink")).toHaveValue("https://files.example/link1");
  await page.getByRole("switch", { name: "Downloads sperren" }).check();
  await expect(page.getByLabel("Freigabelink")).toBeHidden();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).toHaveText("Link erstellt und kopiert.");
  expect((await messages(page, "CREATE_CLOUD_LINK")).map(message => message.blockDownload)).toEqual([true, true]);
});

test("after a refused Google invitation the download block counts as unknown, so the next link sets it again", async ({ page }) => {
  await sharePanel(page, { provider: "gdrive", features: WORKSPACE, inviteError: "Google Drive konnte die Person nicht einladen.",
    recording: { id: "rec1", cloud: { gdrive: { ...STORED_OPEN_LINK, blockDownload: true } } } });
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await page.getByRole("switch", { name: "Downloads sperren" }).uncheck();
  await people(page).fill("klaus@gmail.com");
  await people(page).press("Enter");
  await page.getByRole("button", { name: "1 Person einladen" }).click();
  await expect(page.getByRole("status")).toHaveText("Google Drive konnte die Person nicht einladen.");
  await page.getByRole("radio", { name: /Jeder mit dem Link/ }).check();
  await page.getByRole("switch", { name: "Downloads sperren" }).check();
  await expect(page.getByLabel("Freigabelink")).toBeHidden();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).toHaveText("Link erstellt und kopiert.");
  expect((await messages(page, "CREATE_CLOUD_LINK")).map(message => message.blockDownload)).toEqual([true]);
});

test("a late account check of the previous provider does not unlock the panel of the next one", async ({ page }) => {
  await sharePanel(page, { both: true });
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeDisabled();
  await page.getByRole("button", { name: "In Google Drive speichern" }).click();
  await expect(page.getByRole("status")).toContainText("In Google Drive gespeichert.");
  await page.evaluate(() => window.__open("onedrive"));
  await expect(page.getByRole("radio", { name: /Nur meine Organisation/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeDisabled();
  await page.evaluate(() => window.__open("gdrive"));
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeEnabled();
  await expect(page.getByRole("switch", { name: "Downloads sperren" })).toBeVisible();
});

test("reopening the panel after a refused Google invitation keeps the download block on", async ({ page }) => {
  await sharePanel(page, { provider: "gdrive", features: WORKSPACE, inviteError: "Google Drive konnte die Person nicht einladen.",
    recording: { id: "rec1", cloud: { gdrive: { ...STORED_OPEN_LINK, blockDownload: true } } } });
  await page.getByRole("radio", { name: /Bestimmte Personen/ }).check();
  await people(page).fill("klaus@gmail.com");
  await people(page).press("Enter");
  await page.getByRole("button", { name: "1 Person einladen" }).click();
  await expect(page.getByRole("status")).toHaveText("Google Drive konnte die Person nicht einladen.");
  await page.evaluate(() => window.__reopen());
  await page.getByRole("radio", { name: /Jeder mit dem Link/ }).check();
  await expect(page.getByRole("switch", { name: "Downloads sperren" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Link kopieren" })).toBeEnabled();
  await page.getByRole("button", { name: "Link kopieren" }).click();
  await expect(page.getByRole("status")).not.toBeEmpty();
  expect((await messages(page, "CREATE_CLOUD_LINK")).map(message => message.blockDownload)).not.toContain(false);
});
